// Motor Stockfish (WASM, vía el paquete npm `stockfish`) con cola de comandos serializada.
// Una sola búsqueda a la vez: las llamadas concurrentes a analyse() esperan su turno.
import { createRequire } from 'node:module';
import { Chess } from 'chess.js';
import { config } from '../config.js';
import { MATE_CP, scoreToCp } from '../lib/evals.js';

const require = createRequire(import.meta.url);

export class Engine {
  constructor({ flavor = 'lite-single' } = {}) {
    this.flavor = flavor;
    this.sf = null;
    this.ready = false;
    this._initPromise = null;
    this._queue = Promise.resolve();
    this._listener = null; // handler de líneas de la tarea actual
    this._multiPv = 1;
    this._quit = false;
  }

  _onLine(line) {
    if (typeof line !== 'string') line = String(line);
    for (const l of line.split('\n')) {
      if (l && this._listener) this._listener(l.trim());
    }
  }

  _send(cmd) {
    this.sf.processCommand(cmd);
  }

  /** Envía `cmd` y espera la primera línea que cumpla `predicate`. */
  _waitFor(cmd, predicate, onLine) {
    return new Promise((resolve) => {
      this._listener = (l) => {
        if (onLine) onLine(l);
        if (predicate(l)) {
          this._listener = null;
          resolve(l);
        }
      };
      this._send(cmd);
    });
  }

  /** Encola una tarea; se ejecuta cuando terminaron las anteriores. */
  _enqueue(task) {
    const run = this._queue.then(task, task);
    this._queue = run.catch(() => {});
    return run;
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      // Cargamos una copia NUEVA del módulo del motor: el build de stockfish.js guarda su
      // estado a nivel de módulo, así que dos instancias del mismo módulo se pisarían.
      // El build WASM pisa globalThis.fetch (lo pone en null); lo guardamos y restauramos.
      const savedFetch = globalThis.fetch;
      try {
        const enginePath = require('stockfish').findEngine(this.flavor);
        delete require.cache[require.resolve(enginePath)];
        this.sf = require(enginePath)();
        delete require.cache[require.resolve(enginePath)];
        if (globalThis.fetch !== savedFetch) globalThis.fetch = savedFetch; // restaurar en el acto
        this.sf.listener = (line) => this._onLine(line);
        await this._waitFor('uci', (l) => l === 'uciok');
        await this._waitFor('isready', (l) => l === 'readyok');
      } finally {
        if (globalThis.fetch !== savedFetch) globalThis.fetch = savedFetch;
      }
      this.ready = true;
    })();
    return this._initPromise;
  }

  /** Avisa al motor que empieza otra partida (limpia tablas hash). */
  newGame() {
    return this._enqueue(async () => {
      await this.init();
      this._send('ucinewgame');
      await this._waitFor('isready', (l) => l === 'readyok');
    });
  }

  /**
   * Analiza una posición.
   * → { bestMove, lines: [{ multipv, scoreCp, mate, pvUci, depth }] }  (scores desde el bando que mueve)
   */
  analyse(fen, { depth = config.engineDepth, multiPv = 1 } = {}) {
    // Posiciones terminales: no hace falta consultar al motor.
    let chess;
    try {
      chess = new Chess(fen);
    } catch (err) {
      return Promise.reject(new Error(`FEN inválido: ${fen} (${err.message})`));
    }
    if (chess.isGameOver()) {
      const mated = chess.isCheckmate();
      return Promise.resolve({
        bestMove: null,
        terminal: mated ? 'checkmate' : 'draw',
        lines: [{ multipv: 1, scoreCp: mated ? -MATE_CP : 0, mate: mated ? 0 : null, pvUci: [], depth: 0 }],
      });
    }
    const legalCount = chess.moves().length;
    const pv = Math.max(1, Math.min(multiPv, legalCount));

    return this._enqueue(async () => {
      if (this._quit) throw new Error('El motor está cerrado');
      await this.init();
      if (pv !== this._multiPv) {
        this._send(`setoption name MultiPV value ${pv}`);
        this._multiPv = pv;
      }
      this._send(`position fen ${fen}`);
      const lines = new Map();
      const bestLine = await this._waitFor(
        `go depth ${depth}`,
        (l) => l.startsWith('bestmove'),
        (l) => {
          if (!l.startsWith('info ') || !l.includes(' pv ')) return;
          const parsed = parseInfo(l);
          if (!parsed) return;
          const prev = lines.get(parsed.multipv);
          if (!prev || parsed.depth >= prev.depth) lines.set(parsed.multipv, parsed);
        },
      );
      const bm = bestLine.split(/\s+/)[1];
      const bestMove = bm && bm !== '(none)' ? bm : null;
      const sorted = [...lines.values()].sort((a, b) => a.multipv - b.multipv);
      if (!sorted.length) sorted.push({ multipv: 1, scoreCp: 0, mate: null, pvUci: bestMove ? [bestMove] : [], depth: 0 });
      // La línea 1 debe empezar con la bestmove reportada.
      if (bestMove && sorted[0].pvUci[0] !== bestMove) sorted[0].pvUci = [bestMove];
      return { bestMove, lines: sorted.slice(0, pv) };
    });
  }

  async quit() {
    if (this._quit) return;
    this._quit = true;
    try {
      await this._queue;
    } catch { /* ignorar */ }
    if (this.sf) {
      // OJO: no mandar 'quit': el build de stockfish.js llama a process.exit() con ese comando.
      this._send('stop');
      try { this.sf.terminate?.(); } catch { /* ignorar */ }
    }
    this.sf = null;
    this.ready = false;
    if (sharedEngine === this) sharedEngine = null;
  }
}

/** Parsea una línea `info ... multipv N score cp X|mate Y ... pv ...`. */
export function parseInfo(line) {
  const t = line.split(/\s+/);
  let depth = 0, multipv = 1, cp = null, mate = null, pvIdx = -1, bound = null;
  for (let i = 1; i < t.length; i++) {
    switch (t[i]) {
      case 'depth': depth = Number(t[++i]); break;
      case 'multipv': multipv = Number(t[++i]); break;
      case 'score':
        if (t[i + 1] === 'cp') cp = Number(t[i + 2]);
        else if (t[i + 1] === 'mate') mate = Number(t[i + 2]);
        i += 2;
        if (t[i + 1] === 'lowerbound' || t[i + 1] === 'upperbound') bound = t[++i];
        break;
      case 'pv': pvIdx = i + 1; i = t.length; break;
      default: break;
    }
  }
  if (pvIdx < 0 || (cp == null && mate == null) || bound) return null;
  const scoreCp = scoreToCp(mate != null ? { mate } : { cp });
  return { multipv, depth, scoreCp, mate, pvUci: t.slice(pvIdx).filter(Boolean) };
}

let sharedEngine = null;
/** Motor compartido por toda la app (un solo proceso WASM). */
export function getSharedEngine() {
  if (!sharedEngine) sharedEngine = new Engine();
  return sharedEngine;
}
