// Watcher (vigilante): detecta cuándo TERMINASTE una partida.
//
// REGLA DE ORO: nunca da información durante una partida. Solo reacciona a partidas
// que ya aparecen en los archivos mensuales de chess.com (las partidas en vivo solo
// aparecen ahí cuando terminan). De las partidas diarias en curso solo informa
// cuántas hay y contra quién: sin evaluaciones, sin jugadas, sin pistas.
import { EventEmitter } from 'node:events';
import { config } from '../config.js';

const MAX_BACKOFF_SEC = 15 * 60;

/** Claves con las que identificamos una partida cruda de chess.com. */
export function rawGameKeys(raw) {
  return [raw?.uuid, raw?.url].filter(Boolean).map(String);
}

function monthOf(ms) {
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

function prevMonth({ year, month }) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

function playerName(side) {
  if (!side) return null;
  if (typeof side === 'string') return side.split('/').pop() || null; // URL del jugador
  return side.username || (side['@id'] ? String(side['@id']).split('/').pop() : null);
}

function isFinished(raw) {
  // Una partida del archivo mensual está terminada: tiene end_time y resultados.
  if (!raw || !raw.end_time) return false;
  if (raw.rules && raw.rules !== 'chess') return false;
  const w = raw.white?.result, b = raw.black?.result;
  return Boolean(w || b || raw.pgn);
}

export class Watcher extends EventEmitter {
  constructor({ scout, store, intervalSec = config.watchIntervalSec, now = Date.now, maxBackoffSec = MAX_BACKOFF_SEC } = {}) {
    super();
    this.scout = scout;
    this.store = store;
    this.intervalSec = intervalSec;
    this.now = now;
    this.maxBackoffSec = maxBackoffSec;
    this.running = false;
    this.username = null;
    this.lastCheck = null;
    this.lastError = null;
    this.ongoingDaily = 0;
    this.ongoingOpponents = [];
    this.known = new Set();
    this.failures = 0;
    this.nextCheckAt = null;
    this._timer = null;
    this._inFlight = null;
    this._initialized = false; // primer chequeo tras start(): solo registra, no dispara
    this._generation = 0;
    this._lastMonthKey = null;
  }

  start(username) {
    if (!username) throw new Error('Falta el usuario para vigilar.');
    if (this.running && this.username === username) return this.status();
    this.stop();
    this._generation++;
    this.username = username;
    this.running = true;
    this._initialized = false;
    this.failures = 0;
    this.lastError = null;
    this.ongoingDaily = 0;
    this.ongoingOpponents = [];
    this.known = new Set();
    this._emitStatus();
    this._schedule(0);
    return this.status();
  }

  stop() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this.nextCheckAt = null;
    const wasRunning = this.running;
    this.running = false;
    this._generation++;
    if (wasRunning) this._emitStatus();
  }

  status() {
    return {
      running: this.running,
      username: this.username,
      lastCheck: this.lastCheck,
      nextCheckAt: this.nextCheckAt,
      ongoingDaily: this.ongoingDaily,
      knownGames: this.known.size,
      lastError: this.lastError,
      intervalSec: this.intervalSec,
    };
  }

  _emitStatus() {
    this.emit('status', this.status());
  }

  _emitError(err) {
    const message = err?.message || String(err);
    this.lastError = message;
    // EventEmitter lanza si se emite 'error' sin oyentes: lo evitamos.
    if (this.listenerCount('error') > 0) this.emit('error', { message, error: err });
  }

  _schedule(delayMs) {
    if (!this.running) return;
    if (this._timer) clearTimeout(this._timer);
    this.nextCheckAt = new Date(this.now() + delayMs).toISOString();
    this._timer = setTimeout(() => {
      this._timer = null;
      this.checkOnce().catch(() => {}); // errores ya se reportan dentro
    }, delayMs);
    this._timer.unref?.();
  }

  _nextDelayMs() {
    const base = Math.max(10, this.intervalSec * 1000);
    if (!this.failures) return base;
    return Math.min(base * 2 ** this.failures, Math.max(base, this.maxBackoffSec * 1000));
  }

  /** Un chequeo. Si ya hay uno en curso, devuelve ese mismo (nunca se solapan). */
  checkOnce() {
    if (this._inFlight) return this._inFlight;
    this._inFlight = this._check().finally(() => { this._inFlight = null; });
    return this._inFlight;
  }

  async _check() {
    const username = this.username;
    const gen = this._generation;
    if (!username) return { newGames: [] };
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    const newGames = [];
    try {
      if (!this._initialized) {
        const seen = await this.store?.getSeenGameIds?.();
        for (const id of seen || []) this.known.add(String(id));
      }

      const nowMs = this.now();
      const cur = monthOf(nowMs);
      const curKey = `${cur.year}-${cur.month}`;
      const months = [cur];
      // Cambio de mes: una partida que terminó el 31 a las 23:59 queda en el archivo anterior.
      const day = new Date(nowMs).getUTCDate();
      if (day <= 2 || (this._lastMonthKey && this._lastMonthKey !== curKey) || !this._initialized) {
        months.unshift(prevMonth(cur));
      }

      const finished = [];
      for (const m of months) {
        let games;
        try {
          games = await this.scout.getMonth(username, m.year, m.month);
        } catch (err) {
          if (err?.status === 404) games = []; // mes sin partidas todavía
          else throw err;
        }
        for (const g of games || []) if (isFinished(g)) finished.push(g);
      }
      if (gen !== this._generation) return { newGames: [] }; // se detuvo o cambió de usuario

      finished.sort((a, b) => (a.end_time || 0) - (b.end_time || 0));
      const toPersist = [];
      for (const g of finished) {
        const keys = rawGameKeys(g);
        if (!keys.length || keys.some((k) => this.known.has(k))) continue;
        keys.forEach((k) => this.known.add(k));
        toPersist.push(...keys);
        if (this._initialized) newGames.push(g);
      }
      if (toPersist.length) await this.store?.addSeenGameIds?.(toPersist);

      // Partidas diarias en curso: SOLO cantidad y rivales. Nada de evaluar.
      let ongoing = [];
      try {
        ongoing = (await this.scout.getOngoingDailyGames?.(username)) || [];
      } catch (err) {
        ongoing = null;
        this._emitError(err);
      }
      if (gen !== this._generation) return { newGames: [] };
      if (ongoing) {
        const lower = username.toLowerCase();
        const opponents = ongoing.map((g) => {
          const w = playerName(g.white), b = playerName(g.black);
          return w && w.toLowerCase() === lower ? b : w;
        }).filter(Boolean);
        const changed = ongoing.length !== this.ongoingDaily || opponents.join('|') !== this.ongoingOpponents.join('|');
        this.ongoingDaily = ongoing.length;
        this.ongoingOpponents = opponents;
        if (changed || !this._initialized) this.emit('ongoing', { count: ongoing.length, opponents });
      }

      this._initialized = true;
      this._lastMonthKey = curKey;
      this.lastCheck = new Date(this.now()).toISOString();
      this.failures = 0;
      this.lastError = null;

      for (const g of newGames) this.emit('game-finished', g);
    } catch (err) {
      if (gen !== this._generation) return { newGames: [] };
      this.failures++;
      this.lastCheck = new Date(this.now()).toISOString();
      this._emitError(err);
    } finally {
      if (gen === this._generation && this.running) {
        this._schedule(this._nextDelayMs());
        this._emitStatus();
      }
    }
    return { newGames };
  }
}
