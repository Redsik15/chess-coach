// Servidor HTTP: API REST + eventos SSE + interfaz web estática.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { Watcher } from './agents/watcher.js';
import { Orchestrator, loadDeps } from './agents/orchestrator.js';

const USERNAME_RE = /^[A-Za-z0-9_-]{3,25}$/;
const UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function summarizeGame(a) {
  return {
    id: a.id, url: a.url, endTime: a.endTime, timeClass: a.timeClass, timeControl: a.timeControl, rated: a.rated,
    userColor: a.userColor, userRating: a.userRating, opponent: a.opponent, result: a.result, resultDetail: a.resultDetail,
    opening: a.opening, accuracy: a.summary?.accuracy ?? null, opponentAccuracy: a.summary?.opponentAccuracy ?? null,
    counts: a.summary?.counts || null, plies: a.moves?.length || 0, hasReport: Boolean(a.report),
  };
}

function isDue(ex, now = Date.now()) {
  const due = ex?.srs?.dueAt;
  if (!due) return true;
  const t = typeof due === 'number' ? due : Date.parse(due);
  return Number.isNaN(t) || t <= now;
}

/**
 * Crea la app Express. Devuelve el `app` de Express (se puede hacer `app.listen(0)`)
 * con extras: app.orchestrator, app.watcher, app.ready (Promise), app.shutdown().
 */
export function createApp({
  scout, store, engine,
  watcher = null, orchestrator = null, deps = null,
  demo = process.env.DEMO_MODE === '1', mockUrl = process.env.MOCK_URL || null,
  dataDir = store?.dir || config.dataDir, intervalSec = config.watchIntervalSec,
  heartbeatMs = 25000, publicDir = path.join(config.root, 'public'), restore = true,
  fetchImpl = fetch,
} = {}) {
  if (!scout || !store) throw new Error('createApp necesita scout y store.');
  watcher = watcher || new Watcher({ scout, store, intervalSec });
  orchestrator = orchestrator || new Orchestrator({ scout, store, engine, watcher, deps });
  if (!orchestrator.watcher) orchestrator.attachWatcher?.(watcher);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const state = { username: null, watching: false, ongoing: { count: 0, opponents: [] }, lastReady: null };
  const lastUserFile = path.join(dataDir, 'last-user.json');

  // ---------- SSE ----------
  const clients = new Set();
  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  }
  const heartbeat = setInterval(() => {
    for (const res of clients) { try { res.write(`: ping ${Date.now()}\n\n`); } catch { clients.delete(res); } }
  }, heartbeatMs);
  heartbeat.unref?.();

  orchestrator.on('progress', (e) => broadcast('progress', e));
  orchestrator.on('job-done', (j) => broadcast('job-done', j));
  orchestrator.on('game-detected', (e) => broadcast('game-detected', e));
  orchestrator.on('analysis-ready', (e) => { state.lastReady = e; broadcast('analysis-ready', e); });
  orchestrator.on('error', (e) => broadcast('error', { message: e?.message || String(e) }));
  watcher.on('status', (s) => broadcast('watch-status', s));
  // REGLA DE ORO: de las partidas en curso solo pasamos cantidad y rivales.
  watcher.on('ongoing', (o) => {
    state.ongoing = { count: o?.count || 0, opponents: (o?.opponents || []).slice(0, 50) };
    broadcast('ongoing', state.ongoing);
  });
  watcher.on('error', (e) => broadcast('error', { message: `Vigilante: ${e?.message || e}` }));

  // ---------- helpers ----------
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const requireUser = () => {
    if (!state.username) throw new HttpError(400, 'Primero elegí tu usuario de chess.com.');
  };

  async function setUser(username) {
    state.username = username;
    store.setUser(username);
    orchestrator.username = username;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(lastUserFile, JSON.stringify({ username }));
    } catch { /* no es crítico */ }
  }

  async function setWatching(enabled) {
    requireUser();
    state.watching = Boolean(enabled);
    if (state.watching) watcher.start(state.username);
    else watcher.stop();
    const settings = { ...(await store.getSettings()), username: state.username, watch: state.watching };
    await store.saveSettings(settings);
    broadcast('watch-status', watcher.status());
  }

  // Restaurar usuario y vigilancia guardados.
  app.ready = (async () => {
    if (!restore) return;
    try {
      let username = config.username || null;
      try { username = JSON.parse(fs.readFileSync(lastUserFile, 'utf8')).username || username; } catch { /* sin archivo */ }
      if (!username || !USERNAME_RE.test(username)) return;
      await setUser(username);
      const settings = await store.getSettings();
      if (settings?.watch) {
        state.watching = true;
        watcher.start(username);
      }
    } catch (err) {
      console.error('No pude restaurar la configuración:', err.message);
    }
  })();

  // ---------- API ----------
  app.get('/api/state', wrap(async (req, res) => {
    let gamesAnalyzed = 0, exercisesDue = 0, exercisesTotal = 0, hasProfile = false;
    if (state.username) {
      gamesAnalyzed = ((await store.listAnalyses()) || []).length;
      const ex = (await store.getExercises()) || [];
      exercisesTotal = ex.length;
      exercisesDue = ex.filter((e) => isDue(e)).length;
      hasProfile = Boolean(await store.getProfile());
    }
    res.json({
      username: state.username,
      watching: state.watching,
      watch: watcher.status(),
      ongoing: state.ongoing,
      gamesAnalyzed, exercisesDue, exercisesTotal, hasProfile,
      job: orchestrator.getJob(),
      engineReady: Boolean(orchestrator.engineReady),
      lastReady: state.lastReady ? { gameId: state.lastReady.gameId, headline: state.lastReady.headline } : null,
      demo: Boolean(demo),
    });
  }));

  app.post('/api/user', wrap(async (req, res) => {
    const username = String(req.body?.username ?? '').trim();
    if (!USERNAME_RE.test(username)) {
      throw new HttpError(400, 'Usuario inválido: usá entre 3 y 25 letras, números, "_" o "-".');
    }
    let profile = null;
    try {
      profile = await scout.getProfile(username);
    } catch (err) {
      if (err?.status === 404) throw new HttpError(404, `No encontré al usuario "${username}" en chess.com.`);
      throw new HttpError(502, `No pude contactar a chess.com: ${err?.message || err}`);
    }
    const changed = state.username && state.username.toLowerCase() !== username.toLowerCase();
    if (changed) {
      // Lo que mostrábamos era del usuario anterior: no lo mezclemos con el nuevo.
      state.lastReady = null;
      state.ongoing = { count: 0, opponents: [] };
    }
    await setUser(username);
    const settings = await store.getSettings();
    await store.saveSettings({ ...settings, username });
    if (changed && state.watching) watcher.start(username);
    res.json({
      username,
      profile: profile ? { name: profile.name || null, avatar: profile.avatar || null, url: profile.url || null, country: profile.country || null } : null,
    });
  }));

  app.post('/api/sync', wrap(async (req, res) => {
    requireUser();
    const months = req.body?.months == null ? 2 : Number(req.body.months);
    const limit = req.body?.limit == null ? 30 : Number(req.body.limit);
    if (!Number.isInteger(months) || months < 1 || months > 12) throw new HttpError(400, 'Meses inválidos: elegí entre 1 y 12.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new HttpError(400, 'Límite inválido: elegí entre 1 y 200 partidas.');
    const { jobId, alreadyRunning } = orchestrator.startSync(state.username, { months, limit });
    res.status(alreadyRunning ? 200 : 202).json({ jobId, alreadyRunning: Boolean(alreadyRunning) });
  }));

  app.get('/api/games', wrap(async (req, res) => {
    requireUser();
    res.json(((await store.listAnalyses()) || []).map(summarizeGame));
  }));

  app.get('/api/games/:id', wrap(async (req, res) => {
    requireUser();
    const out = await orchestrator.getGame(req.params.id);
    if (!out) throw new HttpError(404, 'No encontré esa partida analizada.');
    res.json(out);
  }));

  app.get('/api/profile', wrap(async (req, res) => {
    requireUser();
    const p = await store.getProfile();
    if (!p) throw new HttpError(404, 'Todavía no hay perfil: analizá tus partidas primero.');
    res.json(p);
  }));

  app.get('/api/exercises', wrap(async (req, res) => {
    requireUser();
    let list = (await store.getExercises()) || [];
    if (req.query.due === '1' || req.query.due === 'true') list = list.filter((e) => isDue(e));
    res.json(list);
  }));

  app.get('/api/exercises/:id', wrap(async (req, res) => {
    requireUser();
    const ex = ((await store.getExercises()) || []).find((e) => e.id === req.params.id);
    if (!ex) throw new HttpError(404, 'No encontré ese ejercicio.');
    res.json(ex);
  }));

  app.post('/api/exercises/:id/attempt', wrap(async (req, res) => {
    requireUser();
    const moves = req.body?.moves;
    if (!Array.isArray(moves) || moves.length < 1 || moves.length > 12 || !moves.every((m) => typeof m === 'string' && UCI_RE.test(m))) {
      throw new HttpError(400, 'Jugadas inválidas: mandá una lista de jugadas en formato UCI (p. ej. "e2e4").');
    }
    const ex = ((await store.getExercises()) || []).find((e) => e.id === req.params.id);
    if (!ex) throw new HttpError(404, 'No encontré ese ejercicio.');
    const d = await orchestrator.deps();
    if (typeof d.checkAttempt !== 'function') throw new HttpError(503, 'El preparador (trainer) no está disponible.');
    let result;
    if (ex.uniqueSolution === false && typeof d.checkAttemptWithEngine === 'function' && orchestrator.engine) {
      // Ejercicio con varias respuestas válidas: el motor juzga la jugada del usuario.
      await orchestrator._ensureEngine();
      result = await d.checkAttemptWithEngine(ex, moves, { engine: orchestrator.engine, depth: orchestrator.engineDepth || 12 });
    } else {
      result = await d.checkAttempt(ex, moves);
    }
    const out = { ...result };
    if (result?.done && typeof d.scheduleNext === 'function') {
      const copy = structuredClone(ex);
      const updated = (await d.scheduleNext(copy, Boolean(result.correct))) || copy;
      await store.updateExercise(updated);
      out.srs = updated.srs;
    }
    res.json(out);
  }));

  app.post('/api/watch', wrap(async (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'Falta "enabled" (true o false).');
    await setWatching(enabled);
    res.json({ watching: state.watching, status: watcher.status() });
  }));

  app.post('/api/watch/check', wrap(async (req, res) => {
    requireUser();
    if (!state.watching) throw new HttpError(409, 'La vigilancia está apagada.');
    await watcher.checkOnce();
    res.json({ status: watcher.status() });
  }));

  if (demo) {
    app.post('/api/demo/finish-live-game', wrap(async (req, res) => {
      if (!mockUrl) throw new HttpError(503, 'No hay servidor simulado configurado (MOCK_URL).');
      // Si la vigilancia recién arrancó, primero registramos las partidas viejas.
      if (state.watching && !watcher._initialized) await watcher.checkOnce();
      const r = await fetchImpl(`${mockUrl.replace(/\/$/, '')}/mock/finish-live-game`, { method: 'POST' });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new HttpError(r.status >= 400 && r.status < 500 ? 409 : 502, body?.error || 'El servidor simulado no tiene más partidas en vivo.');
      // Chequeo inmediato para no esperar al próximo intervalo.
      if (state.watching) watcher.checkOnce().catch(() => {});
      res.json({ ok: true, mock: body, watching: state.watching });
    }));
  }

  app.get('/api/events', (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    res.write('retry: 3000\n\n');
    clients.add(res);
    res.write(`event: watch-status\ndata: ${JSON.stringify(watcher.status())}\n\n`);
    const job = orchestrator.getJob();
    if (job && job.status === 'running') res.write(`event: progress\ndata: ${JSON.stringify({ jobId: job.id, done: job.done, total: job.total, message: job.message, percent: job.percent, status: job.status })}\n\n`);
    req.on('close', () => clients.delete(res));
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta de API inexistente.' }));

  // ---------- estáticos ----------
  const chessEsm = path.join(config.root, 'node_modules', 'chess.js', 'dist', 'esm', 'chess.js');
  app.get('/vendor/chess.js', (req, res) => {
    res.type('application/javascript');
    res.sendFile(chessEsm);
  });
  app.use(express.static(publicDir, { extensions: ['html'] }));

  // ---------- errores ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'El cuerpo no es JSON válido.' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El cuerpo es demasiado grande.' });
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? `Error interno: ${err?.message || err}` : err.message });
  });

  app.orchestrator = orchestrator;
  app.watcher = watcher;
  app.broadcast = broadcast;
  app.appState = state;
  app.shutdown = async () => {
    clearInterval(heartbeat);
    watcher.stop();
    for (const r of clients) { try { r.end(); } catch { /* */ } }
    clients.clear();
    try { await engine?.quit?.(); } catch { /* */ }
  };
  return app;
}

/** Crea los agentes reales y arranca el servidor. */
export async function startServer({ port = config.port, host, ...opts } = {}) {
  const { Scout } = await import('./agents/scout.js');
  const { Store } = await import('./storage/store.js');
  const { Engine } = await import('./engine/stockfish.js');
  const { chessComBaseUrl = config.chessComBaseUrl, dataDir = config.dataDir, engineDepth = config.engineDepth, ...rest } = opts;
  const scout = rest.scout || new Scout({ baseUrl: chessComBaseUrl });
  const store = rest.store || new Store({ dir: dataDir });
  const engine = rest.engine || new Engine();
  const deps = rest.deps || (await loadDeps());
  const orchestrator = rest.orchestrator || new Orchestrator({ scout, store, engine, deps, engineDepth });
  const app = createApp({ ...rest, scout, store, engine, deps, orchestrator, dataDir });
  await app.ready;
  let server;
  try {
    server = await new Promise((resolve, reject) => {
      const s = app.listen(port, host, () => resolve(s));
      s.on('error', reject);
    });
  } catch (err) {
    await app.shutdown();
    throw err;
  }
  // Calentamos el motor en segundo plano para que el primer análisis arranque rápido.
  app.orchestrator._ensureEngine().catch((err) => console.error('Motor no disponible todavía:', err.message));
  const addr = server.address();
  const url = `http://localhost:${addr.port}`;
  app.server = server;
  app.url = url;
  const close = async () => {
    await app.shutdown();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(() => r()));
  };
  return { app, server, url, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  startServer().then(({ url, close }) => {
    console.log(`♟  Chess Coach listo en ${url}`);
    const bye = async () => { await close(); process.exit(0); };
    process.on('SIGINT', bye);
    process.on('SIGTERM', bye);
  }).catch((err) => {
    if (err?.code === 'EADDRINUSE') console.error(`El puerto ${config.port} está ocupado. Probá con PORT=3001 npm start`);
    else console.error('No pude arrancar el servidor:', err);
    process.exit(1);
  });
}
