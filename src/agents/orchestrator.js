// Orchestrator (director): coordina al equipo de agentes.
//   Scout → Analyst → (Motifs) → Coach + Narrator → Trainer
// Mantiene un solo trabajo de sincronización a la vez y serializa el uso del motor.
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { rawGameKeys } from './watcher.js';

/**
 * Carga perezosa de los módulos de los otros agentes (así este archivo puede importarse
 * aunque alguno falte, y los tests pueden inyectar dobles).
 */
export async function loadDeps(overrides = {}) {
  const tryImport = async (p) => {
    try { return await import(p); } catch (err) {
      // Solo toleramos que falte el propio módulo, no errores dentro de él.
      if (err?.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes(`'${fileURLToPath(new URL(p, import.meta.url))}'`)) return {};
      throw err;
    }
  };
  const need = (name) => !(name in overrides);
  const analyst = need('analyzeGame') ? await tryImport('./analyst.js') : {};
  const coach = need('buildGameReport') || need('buildProfile') ? await tryImport('./coach.js') : {};
  const trainer = need('buildExercises') || need('checkAttempt') || need('scheduleNext') ? await tryImport('./trainer.js') : {};
  const narrator = need('narrateProfile') || need('narrateGame') ? await tryImport('./narrator.js') : {};
  const motifs = need('annotateAnalysis') && need('tagMove') ? await tryImport('./motifs.js') : {};
  return {
    analyzeGame: analyst.analyzeGame,
    buildGameReport: coach.buildGameReport,
    buildProfile: coach.buildProfile,
    buildExercises: trainer.buildExercises,
    checkAttempt: trainer.checkAttempt,
    checkAttemptWithEngine: trainer.checkAttemptWithEngine,
    scheduleNext: trainer.scheduleNext,
    narrateProfile: narrator.narrateProfile,
    narrateGame: narrator.narrateGame,
    annotateAnalysis: motifs.annotateAnalysis,
    tagMove: motifs.tagMove,
    ...overrides,
  };
}

function opponentOf(raw, username) {
  const lower = String(username || '').toLowerCase();
  const w = raw?.white?.username, b = raw?.black?.username;
  if (w && w.toLowerCase() === lower) return b;
  if (b && b.toLowerCase() === lower) return w;
  return b || w || 'rival';
}

/** Combina ejercicios nuevos con los existentes conservando el progreso (srs) del usuario. */
export function mergeExercises(existing = [], fresh = []) {
  const byId = new Map((existing || []).map((e) => [e.id, e]));
  const out = [];
  const used = new Set();
  for (const ex of fresh || []) {
    const old = byId.get(ex.id);
    if (old) {
      out.push({ ...ex, srs: old.srs || ex.srs, createdAt: old.createdAt || ex.createdAt });
    } else {
      out.push(ex);
    }
    used.add(ex.id);
  }
  // Conservamos los ejercicios que ya practicaste aunque hoy no salgan en la lista nueva.
  for (const old of existing || []) {
    if (!used.has(old.id) && (old.srs?.attempts || 0) > 0) out.push(old);
  }
  return out;
}

export class Orchestrator extends EventEmitter {
  constructor({ scout, store, engine, watcher = null, deps = null, engineDepth } = {}) {
    super();
    this.scout = scout;
    this.store = store;
    this.engine = engine;
    this.watcher = watcher;
    this.engineDepth = engineDepth;
    this._depsOverride = deps || {};
    this._deps = null;
    this.engineReady = false;
    this._engineInit = null;
    this.job = null;        // trabajo en curso
    this.lastJob = null;    // último trabajo terminado
    this._jobSeq = 0;
    this._engineLock = Promise.resolve();
    this.username = null;
    this.lastReady = null;  // último 'analysis-ready'
    if (watcher) this.attachWatcher(watcher);
  }

  attachWatcher(watcher) {
    this.watcher = watcher;
    watcher.on('game-finished', (raw) => {
      this.onGameFinished(raw).catch((err) => this._error(err, 'No pude analizar la partida que terminaste'));
    });
  }

  _error(err, prefix) {
    const message = prefix ? `${prefix}: ${err?.message || err}` : (err?.message || String(err));
    if (this.listenerCount('error') > 0) this.emit('error', { message });
  }

  async deps() {
    if (!this._deps) this._deps = await loadDeps(this._depsOverride);
    return this._deps;
  }

  async _ensureEngine() {
    if (this.engineReady || !this.engine) return;
    if (!this._engineInit) {
      // El build WASM de stockfish pisa globalThis.fetch al iniciar: lo restauramos
      // para que el Scout/Narrador sigan pudiendo hacer pedidos HTTP.
      const realFetch = globalThis.fetch;
      this._engineInit = Promise.resolve(this.engine.init?.()).then(
        () => {
          if (realFetch && globalThis.fetch !== realFetch) globalThis.fetch = realFetch;
          this.engineReady = true;
        },
        (err) => { this._engineInit = null; throw err; },
      );
    }
    await this._engineInit;
  }

  /** Ejecuta fn con el motor en exclusiva (análisis de a uno). */
  _exclusive(fn) {
    const run = this._engineLock.then(fn, fn);
    this._engineLock = run.catch(() => {});
    return run;
  }

  getJob() {
    return this.job ? this._publicJob(this.job) : (this.lastJob ? this._publicJob(this.lastJob) : null);
  }

  _publicJob(j) {
    const { promise, ...rest } = j;
    return rest;
  }

  _progress(job, patch) {
    Object.assign(job, patch);
    const evt = {
      jobId: job.id, done: job.done, total: job.total, message: job.message,
      percent: job.percent, status: job.status,
    };
    this.emit('progress', evt);
  }

  /** Empieza una sincronización (o devuelve la que ya está en marcha). */
  startSync(username, { months = 2, limit = 30 } = {}) {
    if (this.job && this.job.status === 'running') {
      return { jobId: this.job.id, promise: this.job.promise, alreadyRunning: true };
    }
    const job = {
      id: `job-${Date.now().toString(36)}-${++this._jobSeq}`,
      kind: 'sync', username, status: 'running', done: 0, total: 0, percent: 0,
      message: 'Preparando…', startedAt: new Date().toISOString(), finishedAt: null,
      analyzed: 0, failed: 0, errors: [],
    };
    this.job = job;
    job.promise = this._runSync(job, username, { months, limit }).then(
      (res) => {
        job.status = 'done'; job.finishedAt = new Date().toISOString();
        this._progress(job, { percent: 100, done: job.total, message: res.message });
        this.emit('job-done', this._publicJob(job));
        return { jobId: job.id, ...res };
      },
      (err) => {
        job.status = 'error'; job.finishedAt = new Date().toISOString(); job.error = err?.message || String(err);
        this._progress(job, { message: `Error: ${job.error}` });
        this._error(err, 'La sincronización falló');
        this.emit('job-done', this._publicJob(job));
        return { jobId: job.id, error: job.error };
      },
    ).finally(() => {
      this.lastJob = job;
      if (this.job === job) this.job = null;
    });
    return { jobId: job.id, promise: job.promise, alreadyRunning: false };
  }

  /** Sincroniza y espera a que termine. Si ya hay un trabajo, devuelve el resultado de ese mismo. */
  async sync(username, opts = {}) {
    return this.startSync(username, opts).promise;
  }

  async _knownAnalysisKeys() {
    const set = new Set();
    for (const a of (await this.store.listAnalyses()) || []) {
      if (a.id) set.add(String(a.id));
      if (a.url) set.add(String(a.url));
    }
    return set;
  }

  async _isAnalyzed(raw, knownSet) {
    const keys = rawGameKeys(raw);
    if (keys.some((k) => knownSet?.has(k))) return true;
    for (const k of keys) if (await this.store.hasAnalysis?.(k)) return true;
    return false;
  }

  async _annotate(analysis) {
    const d = await this.deps();
    if (typeof d.annotateAnalysis === 'function') {
      const res = await d.annotateAnalysis(analysis);
      return res || analysis;
    }
    if (typeof d.tagMove === 'function') {
      for (const m of analysis.moves || []) {
        if (m.isUser && !m.tags) {
          try { m.tags = d.tagMove(m, analysis) || []; } catch { m.tags = []; }
        }
      }
    }
    return analysis;
  }

  async _analyzeRaw(raw, username, onProgress) {
    const d = await this.deps();
    if (typeof d.analyzeGame !== 'function') throw new Error('El analista (analyst.js) no está disponible.');
    return this._exclusive(async () => {
      await this._ensureEngine();
      const opts = { engine: this.engine, onProgress };
      if (this.engineDepth) opts.depth = this.engineDepth;
      const analysis = await d.analyzeGame(raw, username, opts);
      return this._annotate(analysis);
    });
  }

  async _runSync(job, username, { months, limit }) {
    this.username = username;
    if (this.store.setUser) await this.store.setUser(username);
    this._progress(job, { message: 'Buscando tus partidas en chess.com…' });
    const raws = (await this.scout.getRecentGames(username, { months, limit })) || [];
    const known = await this._knownAnalysisKeys();
    const pending = [];
    for (const r of raws) if (!(await this._isAnalyzed(r, known))) pending.push(r);
    // Analizamos de la más vieja a la más nueva para que el perfil crezca en orden.
    pending.sort((a, b) => (a.end_time || 0) - (b.end_time || 0));
    const total = pending.length;
    this._progress(job, {
      total, done: 0,
      message: total
        ? `Encontré ${raws.length} partidas; ${total} nuevas para analizar.`
        : `Encontré ${raws.length} partidas; no hay nuevas para analizar.`,
    });

    const seen = [];
    for (const r of raws) seen.push(...rawGameKeys(r));

    for (let i = 0; i < pending.length; i++) {
      const raw = pending[i];
      const opp = opponentOf(raw, username);
      const label = `Partida ${i + 1}/${total} vs ${opp}`;
      this._progress(job, { done: i, percent: Math.round((i / total) * 95), message: `Analizando ${label}…` });
      let lastEmit = 0;
      const onProgress = (a, b) => {
        const d = typeof a === 'object' && a ? (a.done ?? a.ply ?? a.index ?? 0) : Number(a) || 0;
        const t = typeof a === 'object' && a ? (a.total ?? b ?? 0) : Number(b) || 0;
        const now = Date.now();
        if (now - lastEmit < 100 && d < t) return; // no inundar el SSE
        lastEmit = now;
        const frac = t ? Math.min(1, d / t) : 0;
        this._progress(job, {
          done: i,
          percent: Math.round(((i + frac) / total) * 95),
          message: `Analizando ${label} — posición ${d}/${t}`,
          positionDone: d, positionTotal: t,
        });
      };
      try {
        const analysis = await this._analyzeRaw(raw, username, onProgress);
        await this.store.saveAnalysis(analysis);
        if (analysis.id) seen.push(String(analysis.id));
        job.analyzed++;
      } catch (err) {
        job.failed++;
        job.errors.push({ url: raw.url, message: err?.message || String(err) });
        this._error(err, `No pude analizar la partida vs ${opp}`);
      }
      this._progress(job, { done: i + 1, percent: Math.round(((i + 1) / total) * 95) });
    }

    if (seen.length) await this.store.addSeenGameIds?.(seen);

    this._progress(job, { message: 'Armando tu perfil de entrenamiento…', percent: 96 });
    const refreshed = await this._refreshProfileAndExercises(username);
    const parts = [`Listo: ${job.analyzed} partida${job.analyzed === 1 ? '' : 's'} analizada${job.analyzed === 1 ? '' : 's'}`];
    if (job.failed) parts.push(`${job.failed} con error`);
    if (refreshed.exercises != null) parts.push(`${refreshed.exercises} ejercicios`);
    return { analyzed: job.analyzed, failed: job.failed, total, message: parts.join(' · ') + '.' };
  }

  async _refreshProfileAndExercises(username) {
    const d = await this.deps();
    const analyses = (await this.store.listAnalyses()) || [];
    if (!analyses.length) return { profile: null, exercises: null };
    let profile = null;
    if (typeof d.buildProfile === 'function') {
      profile = await d.buildProfile(analyses, { username });
      if (profile && typeof d.narrateProfile === 'function') {
        try { profile.message = await d.narrateProfile(profile); } catch (err) {
          this._error(err, 'No pude redactar la carta del entrenador');
        }
      }
      if (profile) await this.store.saveProfile(profile);
    }
    let count = null;
    if (typeof d.buildExercises === 'function') {
      const existing = (await this.store.getExercises()) || [];
      const fresh = (await d.buildExercises(analyses, profile, { existing })) || [];
      const merged = mergeExercises(existing, fresh);
      await this.store.saveExercises(merged);
      count = merged.length;
    }
    return { profile, exercises: count };
  }

  /** Construye (o recupera) el informe post-partida. */
  async buildReport(analysis) {
    const d = await this.deps();
    if (typeof d.buildGameReport !== 'function') return null;
    const report = await d.buildGameReport(analysis);
    if (report && typeof d.narrateGame === 'function') {
      try {
        const text = await d.narrateGame(report, analysis);
        if (text) report.narrative = text;
      } catch (err) { this._error(err, 'No pude redactar el informe'); }
    }
    return report;
  }

  /** { analysis, report } para la API. Calcula el informe al vuelo si no estaba guardado. */
  async getGame(id) {
    const stored = await this.store.getAnalysis(id);
    if (!stored) return null;
    const { report: embedded, ...analysis } = stored;
    let report = embedded || (await this.store.getReport?.(id)) || null;
    if (!report) {
      try { report = await this.buildReport(analysis); } catch (err) {
        this._error(err, 'No pude armar el informe');
      }
    }
    return { analysis, report };
  }

  /** El Watcher avisa que terminó una partida: análisis completo + informe post-partida. */
  async onGameFinished(raw) {
    const username = this.username || this.watcher?.username || (await this.store.getSettings?.())?.username;
    if (!username) throw new Error('No sé de qué usuario es la partida.');
    const opp = opponentOf(raw, username);
    const notice = { stage: 'analyzing', opponent: opp, url: raw.url };
    this.emit('game-detected', notice);

    let analysis = null;
    const known = await this._knownAnalysisKeys();
    if (await this._isAnalyzed(raw, known)) {
      const id = rawGameKeys(raw).find((k) => known.has(k));
      const all = (await this.store.listAnalyses()) || [];
      analysis = all.find((a) => a.id === id || a.url === id) || null;
    }
    if (!analysis) {
      let last = 0;
      analysis = await this._analyzeRaw(raw, username, (a, b) => {
        const now = Date.now();
        if (now - last < 250) return;
        last = now;
        const d = typeof a === 'object' && a ? (a.done ?? a.ply ?? 0) : a;
        const t = typeof a === 'object' && a ? (a.total ?? b) : b;
        this.emit('progress', { jobId: 'live', done: d, total: t, percent: t ? Math.round((d / t) * 100) : 0,
          message: `Analizando tu partida recién terminada vs ${opp} — posición ${d}/${t}`, status: 'running' });
      });
    }
    const report = await this.buildReport(analysis);
    const toSave = report ? { ...analysis, report } : analysis;
    await this.store.saveAnalysis(toSave);
    await this.store.addSeenGameIds?.([...rawGameKeys(raw), analysis.id].filter(Boolean).map(String));
    try { await this._refreshProfileAndExercises(username); } catch (err) {
      this._error(err, 'No pude actualizar tu perfil');
    }
    const evt = {
      gameId: analysis.id,
      headline: report?.headline || `Partida vs ${opp} analizada`,
      report,
      opponent: analysis.opponent || { username: opp },
      result: analysis.result,
      accuracy: analysis.summary?.accuracy ?? null,
      endTime: analysis.endTime,
    };
    this.lastReady = evt;
    this.emit('analysis-ready', evt);
    return evt;
  }
}
