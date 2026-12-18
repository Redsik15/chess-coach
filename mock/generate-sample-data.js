#!/usr/bin/env node
// Generador de partidas de ejemplo para `demo_player` en formato chess.com.
//
// Las partidas se juegan con Stockfish (lite-single) a poca profundidad, eligiendo jugadas con
// "ruido" para que ambos bandos jueguen como jugadores de club (~1200). A demo_player se le
// SIEMBRAN debilidades a propósito, para que el entrenador pueda detectarlas:
//   (a) en los FINALES comete muchos más errores graves (jugadas que pierden ≥200cp);
//   (b) con POCO RELOJ (< 15% del tiempo inicial) juega muy rápido y comete errores graves;
//   (c) juega BIEN la apertura (casi siempre 1ª/2ª jugada del motor en las primeras ~10 jugadas);
//   (d) con negras juega a menudo la SICILIANA (1.e4 c5) y pierde la mayoría de esas partidas.
//
// Uso: node mock/generate-sample-data.js [--games 30] [--seed 20261218] [--depth 8] [--out dir]
// Salida: mock/fixtures/demo_player/{YYYY}-{MM}.json, pending-live.json, profile.json, stats.json

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { detectPhase, scoreToCp, nonPawnMaterial } from '../src/lib/evals.js';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const USER = 'demo_player';
const N_GAMES = Number(argVal('games', 30));
const N_PENDING = 3;
const SEED = Number(argVal('seed', 20261218));
const OUT_DIR = path.resolve(argVal('out', path.join(HERE, 'fixtures', USER)));
const DEPTH = Number(argVal('depth', 9));
const MAX_PLIES = 120;

// ---------------------------------------------------------------------------
// PRNG determinista (mulberry32)
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const uniform = (a, b) => a + (b - a) * rand();
const randInt = (a, b) => Math.floor(uniform(a, b + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const gauss = () => {
  const u = Math.max(rand(), 1e-9);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const lognormal = (sigma) => Math.exp(gauss() * sigma - (sigma * sigma) / 2);
function weightedPick(items, weightOf) {
  const total = items.reduce((s, x) => s + weightOf(x), 0);
  let r = rand() * total;
  for (const it of items) {
    r -= weightOf(it);
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`;

// ---------------------------------------------------------------------------
// Tabla de aperturas (prefijo de jugadas SAN → ECO + nombre de chess.com)
export const OPENINGS = [
  { moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3', eco: 'C54', name: 'Italian-Game-Giuoco-Pianissimo' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5', eco: 'C50', name: 'Italian-Game-Giuoco-Piano' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6', eco: 'C55', name: 'Italian-Game-Two-Knights-Defense' },
  { moves: 'e4 e5 Nf3 Nc6 Bc4', eco: 'C50', name: 'Italian-Game' },
  { moves: 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7', eco: 'C84', name: 'Ruy-Lopez-Opening-Morphy-Defense-Closed-Variation' },
  { moves: 'e4 e5 Nf3 Nc6 Bb5 Nf6', eco: 'C65', name: 'Ruy-Lopez-Opening-Berlin-Defense' },
  { moves: 'e4 e5 Nf3 Nc6 Bb5', eco: 'C60', name: 'Ruy-Lopez-Opening' },
  { moves: 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4', eco: 'C45', name: 'Scotch-Game' },
  { moves: 'e4 e5 Nf3 Nf6', eco: 'C42', name: 'Petrovs-Defense' },
  { moves: 'e4 e5 Nf3 d6', eco: 'C41', name: 'Philidor-Defense' },
  { moves: 'e4 e5 Nc3 Nf6', eco: 'C26', name: 'Vienna-Game-Falkbeer-Variation' },
  { moves: 'e4 e5 f4 exf4', eco: 'C33', name: 'Kings-Gambit-Accepted' },
  { moves: 'e4 e5 Nf3 Nc6', eco: 'C44', name: 'Kings-Pawn-Opening-Kings-Knight-Variation' },
  { moves: 'e4 e5', eco: 'C20', name: 'Kings-Pawn-Opening' },
  { moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', eco: 'B90', name: 'Sicilian-Defense-Najdorf-Variation' },
  { moves: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6', eco: 'B70', name: 'Sicilian-Defense-Dragon-Variation' },
  { moves: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4', eco: 'B32', name: 'Sicilian-Defense-Open' },
  { moves: 'e4 c5 Nf3 e6 d4 cxd4 Nxd4', eco: 'B40', name: 'Sicilian-Defense-Open-French-Variation' },
  { moves: 'e4 c5 c3 Nf6 e5 Nd5', eco: 'B22', name: 'Sicilian-Defense-Alapin-Variation' },
  { moves: 'e4 c5 Nc3 Nc6 g3', eco: 'B24', name: 'Sicilian-Defense-Closed' },
  { moves: 'e4 c5 d4 cxd4 c3', eco: 'B21', name: 'Sicilian-Defense-Smith-Morra-Gambit' },
  { moves: 'e4 c5 Bc4 e6', eco: 'B20', name: 'Sicilian-Defense-Bowdler-Attack' },
  { moves: 'e4 c5 Nf3', eco: 'B27', name: 'Sicilian-Defense' },
  { moves: 'e4 c5', eco: 'B20', name: 'Sicilian-Defense' },
  { moves: 'e4 e6 d4 d5 Nc3 Nf6', eco: 'C11', name: 'French-Defense-Classical-Variation' },
  { moves: 'e4 e6 d4 d5 e5 c5', eco: 'C02', name: 'French-Defense-Advance-Variation' },
  { moves: 'e4 e6', eco: 'C00', name: 'French-Defense' },
  { moves: 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5', eco: 'B18', name: 'Caro-Kann-Defense-Classical-Variation' },
  { moves: 'e4 c6 d4 d5 e5 Bf5', eco: 'B12', name: 'Caro-Kann-Defense-Advance-Variation' },
  { moves: 'e4 c6', eco: 'B10', name: 'Caro-Kann-Defense' },
  { moves: 'e4 d5 exd5 Qxd5 Nc3 Qa5', eco: 'B01', name: 'Scandinavian-Defense-Mieses-Kotroc-Variation' },
  { moves: 'e4 d5', eco: 'B01', name: 'Scandinavian-Defense' },
  { moves: 'e4 d6 d4 Nf6 Nc3 g6', eco: 'B07', name: 'Pirc-Defense' },
  { moves: 'e4 Nf6', eco: 'B02', name: 'Alekhines-Defense' },
  { moves: 'e4', eco: 'B00', name: 'Kings-Pawn-Opening' },
  { moves: 'd4 d5 c4 e6 Nc3 Nf6', eco: 'D35', name: 'Queens-Gambit-Declined' },
  { moves: 'd4 d5 c4 dxc4', eco: 'D20', name: 'Queens-Gambit-Accepted' },
  { moves: 'd4 d5 c4 c6', eco: 'D10', name: 'Slav-Defense' },
  { moves: 'd4 d5 Bf4 Nf6 e3', eco: 'D00', name: 'Queens-Pawn-Opening-Accelerated-London-System' },
  { moves: 'd4 d5 Nf3 Nf6 Bf4', eco: 'D02', name: 'London-System' },
  { moves: 'd4 Nf6 Nf3 e6 Bf4', eco: 'A46', name: 'Indian-Game-London-System' },
  { moves: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6', eco: 'E90', name: 'Kings-Indian-Defense-Normal-Variation' },
  { moves: 'd4 Nf6 c4 e6 Nc3 Bb4', eco: 'E20', name: 'Nimzo-Indian-Defense' },
  { moves: 'd4 Nf6', eco: 'A45', name: 'Indian-Game' },
  { moves: 'd4 d5', eco: 'D00', name: 'Queens-Pawn-Opening' },
  { moves: 'd4', eco: 'A40', name: 'Queens-Pawn-Opening' },
  { moves: 'c4 e5 Nc3 Nf6', eco: 'A22', name: 'English-Opening-Kings-English-Variation' },
  { moves: 'c4 e5', eco: 'A20', name: 'English-Opening-Kings-English-Variation' },
  { moves: 'c4', eco: 'A10', name: 'English-Opening' },
  { moves: 'Nf3 d5 g3 Nf6', eco: 'A06', name: 'Reti-Opening' },
  { moves: 'Nf3', eco: 'A04', name: 'Zukertort-Opening' },
].map((o) => ({ ...o, list: o.moves.split(' ') }));

/** Apertura más específica (prefijo más largo) para una lista de SAN. */
export function classifyOpening(sans) {
  let best = null;
  for (const o of OPENINGS) {
    if (o.list.length > sans.length) continue;
    if (o.list.every((m, i) => m === sans[i]) && (!best || o.list.length > best.list.length)) best = o;
  }
  return best || { eco: 'A00', name: 'Uncommon-Opening', list: [] };
}

const isSicilianLine = (o) => o.list[0] === 'e4' && o.list[1] === 'c5';
const BOOK_LINES = OPENINGS.filter((o) => o.list.length >= 4);

// ---------------------------------------------------------------------------
// Motor (Stockfish lite-single vía WASM). Una sola instancia; nunca enviar 'quit' (hace process.exit).
class SF {
  constructor() {
    this.listener = null;
    this.sf = require('stockfish')('lite-single', (line) => this.listener && this.listener(String(line)));
    this.multiPv = 1;
  }
  _wait(cmd, re) {
    return new Promise((resolve) => {
      const lines = [];
      this.listener = (l) => {
        lines.push(l);
        if (re.test(l)) {
          this.listener = null;
          resolve(lines);
        }
      };
      this.sf.processCommand(cmd);
    });
  }
  async init() {
    await this._wait('uci', /^uciok/);
    this.sf.processCommand('setoption name Hash value 16');
    await this._wait('isready', /^readyok/);
  }
  async newGame() {
    this.sf.processCommand('ucinewgame');
    await this._wait('isready', /^readyok/);
  }
  /** → [{ uci, cp }] ordenado, cp desde el bando que mueve. */
  async analyse(fen, { depth = DEPTH, multiPv = 1 } = {}) {
    if (multiPv !== this.multiPv) {
      this.sf.processCommand(`setoption name MultiPV value ${multiPv}`);
      this.multiPv = multiPv;
    }
    this.sf.processCommand(`position fen ${fen}`);
    const lines = await this._wait(`go depth ${depth}`, /^bestmove/);
    const byPv = new Map();
    for (const l of lines) {
      if (!l.startsWith('info') || !l.includes(' pv ')) continue;
      const d = Number(/ depth (\d+)/.exec(l)?.[1]);
      const mpv = Number(/ multipv (\d+)/.exec(l)?.[1] || 1);
      const cp = / score cp (-?\d+)/.exec(l);
      const mate = / score mate (-?\d+)/.exec(l);
      const pv = / pv (.+)$/.exec(l)[1].trim().split(/\s+/);
      const score = mate ? scoreToCp({ mate: Number(mate[1]) }) : scoreToCp({ cp: Number(cp?.[1] || 0) });
      const prev = byPv.get(mpv);
      if (!prev || d >= prev.depth) byPv.set(mpv, { depth: d, uci: pv[0], cp: score });
    }
    const out = [...byPv.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    if (!out.length) {
      const bm = /^bestmove (\S+)/.exec(lines[lines.length - 1])?.[1];
      if (bm && bm !== '(none)') out.push({ uci: bm, cp: 0 });
    }
    return out;
  }
  quit() {
    try {
      this.sf.terminate?.();
    } catch {}
  }
}

// ---------------------------------------------------------------------------
// Utilidades de ajedrez
const uciOf = (m) => m.from + m.to + (m.promotion || '');
function applyUci(chess, uci) {
  return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
}
function cannotMate(chess, color) {
  // ¿El bando `color` NO puede dar mate (solo rey, o rey + un menor)?
  const pieces = chess.board().flat().filter((p) => p && p.color === color && p.type !== 'k');
  if (pieces.length === 0) return true;
  return pieces.length === 1 && (pieces[0].type === 'n' || pieces[0].type === 'b');
}
function fmtClock(sec) {
  const t = Math.max(0, Math.round(sec * 10));
  const h = Math.floor(t / 36000);
  const m = Math.floor((t % 36000) / 600);
  const s = Math.floor((t % 600) / 10);
  const tenth = t % 10;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${tenth ? `.${tenth}` : ''}`;
}
const pad = (n) => String(n).padStart(2, '0');
const dateStr = (d) => `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`;
const timeStr = (d) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

// ---------------------------------------------------------------------------
// Perfiles de juego (probabilidades de error) — aquí se siembran las debilidades
function moverProfile({ isDemo, phase, ply, lowClock, sicilian }) {
  if (isDemo) {
    if (lowClock) return { pBlunder: 0.4, pMistake: 0.15, weights: [0.35, 0.3, 0.2, 0.15], window: 150 };
    if (phase === 'opening' && ply <= 22) return { pBlunder: 0.0, pMistake: 0.01, weights: [0.75, 0.25, 0, 0], window: 60 };
    if (phase === 'endgame') return { pBlunder: 0.3, pMistake: 0.15, weights: [0.4, 0.3, 0.2, 0.1], window: 150 };
    if (sicilian) return { pBlunder: 0.075, pMistake: 0.1, weights: [0.4, 0.3, 0.2, 0.1], window: 130 };
    return { pBlunder: 0.02, pMistake: 0.05, weights: [0.5, 0.3, 0.13, 0.07], window: 110 };
  }
  // rival
  if (lowClock) return { pBlunder: 0.1, pMistake: 0.12, weights: [0.4, 0.3, 0.2, 0.1], window: 150 };
  if (phase === 'opening' && ply <= 16) return { pBlunder: 0.012, pMistake: 0.04, weights: [0.5, 0.3, 0.15, 0.05], window: 90 };
  if (sicilian) return { pBlunder: 0.015, pMistake: 0.04, weights: [0.6, 0.25, 0.1, 0.05], window: 90 };
  if (phase === 'endgame') return { pBlunder: 0.06, pMistake: 0.08, weights: [0.5, 0.3, 0.15, 0.05], window: 120 };
  return { pBlunder: 0.07, pMistake: 0.09, weights: [0.45, 0.3, 0.15, 0.1], window: 120 };
}

/** Busca una jugada que pierda entre minDrop y maxDrop cp respecto de la mejor. */
async function findBadMove(engine, chess, lines, minDrop, maxDrop) {
  const best = lines[0].cp;
  const top = new Set(lines.map((l) => l.uci));
  for (const l of lines.slice(1)) {
    const drop = best - l.cp;
    if (drop >= minDrop && drop <= maxDrop) return { uci: l.uci, drop };
  }
  const cands = shuffle(chess.moves({ verbose: true }).map(uciOf).filter((u) => !top.has(u))).slice(0, 10);
  let fallback = null;
  for (const u of cands) {
    const c2 = new Chess(chess.fen());
    applyUci(c2, u);
    let cp;
    if (c2.isCheckmate()) cp = -10000;
    else if (c2.isStalemate() || c2.isInsufficientMaterial()) cp = 0;
    else {
      const r = await engine.analyse(c2.fen(), { depth: 6, multiPv: 1 });
      cp = r.length ? r[0].cp : 0;
    }
    const drop = best + cp; // cp es desde el rival
    if (drop >= minDrop && drop <= maxDrop) return { uci: u, drop };
    if (drop >= minDrop * 0.6 && (!fallback || drop < fallback.drop)) fallback = { uci: u, drop };
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Partida
const OPP_NAMES = [
  'TacticalTaco', 'PawnStormer88', 'lucas_mate', 'CaballoLoco', 'knightrider_ar', 'ElAlfilFeliz',
  'sofia_gambit', 'Rookie_Rook77', 'checkmate_juan', 'QueenSac2000', 'martina_ajedrez', 'BlunderBuss',
  'endgame_enjoyer', 'fianchetto_fan', 'TorreFuerte', 'zugzwang_kid', 'pablo_e4', 'NimzoNinja',
  'Doble_Peon', 'castlequeenside', 'valen_chess', 'el_tigre_1200', 'DiagonalDan', 'petrovpanda',
];

const TIME_CONTROLS = {
  '600': { base: 600, inc: 0, timeClass: 'rapid' },
  '180+2': { base: 180, inc: 2, timeClass: 'blitz' },
  '300': { base: 300, inc: 0, timeClass: 'blitz' },
};

function chooseBook(demoColor) {
  if (demoColor === 'b') {
    if (rand() < 0.8) {
      // 1.e4 del rival → demo_player responde casi siempre con la Siciliana
      if (rand() < 0.9) return pick(BOOK_LINES.filter(isSicilianLine));
      return pick(BOOK_LINES.filter((o) => o.list[0] === 'e4' && !isSicilianLine(o)));
    }
    return pick(BOOK_LINES.filter((o) => o.list[0] !== 'e4'));
  }
  // demo_player con blancas: 1.e4 casi siempre (Italiana, Ruy López…), a veces el Londres / Gambito de Dama
  if (rand() < 0.8) return pick(BOOK_LINES.filter((o) => o.list[0] === 'e4' && !isSicilianLine(o)));
  return pick(BOOK_LINES.filter((o) => /London/.test(o.name) || o.name.startsWith('Queens-Gambit') || o.name.startsWith('Slav')));
}

async function playGame(engine, { demoColor, tcKey, stats }) {
  const tc = TIME_CONTROLS[tcKey];
  const chess = new Chess();
  await engine.newGame();
  const book = chooseBook(demoColor);
  const bookPlies = Math.min(book.list.length, randInt(4, book.list.length));
  const clocks = { w: tc.base, b: tc.base };
  const clockLog = [];
  const lowCount = { w: 0, b: 0 };
  let sicilian = false;
  const drawish = rand() < 0.15; // partida tranquila: ambos juegan limpio y se acuerdan tablas si está pareja
  let result = null; // { winner: 'w'|'b'|null, reason }
  let totalSpent = 0;
  const demoMoves = [];

  for (let ply = 1; ; ply++) {
    const color = chess.turn();
    const opp = color === 'w' ? 'b' : 'w';
    const isDemo = color === demoColor;
    const fen = chess.fen();
    const phase = detectPhase(fen, ply);
    const lowClock = clocks[color] < 0.15 * tc.base;
    if (ply === 3) sicilian = demoColor === 'b' && chess.history().join(' ') === 'e4 c5';

    // --- fin por reglas
    if (chess.isCheckmate()) { result = { winner: opp, reason: 'checkmate' }; break; }
    if (chess.isStalemate()) { result = { winner: null, reason: 'stalemate' }; break; }
    if (chess.isInsufficientMaterial()) { result = { winner: null, reason: 'insufficient' }; break; }
    if (chess.isThreefoldRepetition()) { result = { winner: null, reason: 'repetition' }; break; }
    if (chess.isDrawByFiftyMoves()) { result = { winner: null, reason: '50move' }; break; }

    // --- análisis del motor
    const bookSan = ply <= bookPlies ? book.list[ply - 1] : null;
    const lines = await engine.analyse(fen, { multiPv: bookSan ? 1 : 4 });
    const bestCp = lines[0]?.cp ?? 0;

    // --- abandono / tablas acordadas / tope de jugadas
    if (bestCp <= -700) lowCount[color]++;
    else lowCount[color] = 0;
    const resignP = isDemo ? 0.12 : 0.18;
    if ((lowCount[color] >= 4 && bestCp <= -900 && rand() < resignP) || (bestCp <= -9000 && bestCp > -9960 && ply > 30 && rand() < 0.15)) {
      result = { winner: opp, reason: 'resigned' };
      break;
    }
    if (ply > 40 && Math.abs(bestCp) < (drawish ? 130 : 60) && nonPawnMaterial(fen) <= 24 && rand() < (drawish ? 0.15 : 0.07)) {
      result = { winner: null, reason: 'agreed' };
      break;
    }
    if (ply > MAX_PLIES) {
      // adjudicación: tablas si está parejo; si no, abandona el que está peor
      if (Math.abs(bestCp) < 200) result = { winner: null, reason: 'agreed' };
      else result = { winner: bestCp > 0 ? color : opp, reason: 'resigned' };
      break;
    }

    // --- elegir jugada
    let uci;
    let kind = 'normal';
    let drop = 0;
    if (bookSan) {
      const m = chess.move(bookSan);
      chess.undo();
      uci = uciOf(m);
      kind = 'book';
    } else {
      const prof = moverProfile({ isDemo, phase, ply, lowClock, sicilian });
      if (drawish && !sicilian) {
        prof.pBlunder *= 0.15;
        prof.pMistake *= 0.4;
      }
      const r = rand();
      let bad = null;
      if (r < prof.pBlunder) bad = await findBadMove(engine, chess, lines, 200, 3000);
      else if (r < prof.pBlunder + prof.pMistake) bad = await findBadMove(engine, chess, lines, 80, 199);
      if (bad) {
        uci = bad.uci;
        drop = bad.drop;
        kind = drop >= 200 ? 'blunder' : 'mistake';
      } else {
        const ok = lines.slice(0, 4).map((l, i) => ({ ...l, w: prof.weights[i] || 0 }))
          .filter((l, i) => i === 0 || (l.w > 0 && bestCp - l.cp <= prof.window && !(bestCp >= 9000 && l.cp < 9000)));
        const ch = weightedPick(ok, (l) => l.w);
        uci = ch.uci;
        drop = bestCp - ch.cp;
      }
    }

    // --- reloj
    const ownMoveNo = Math.ceil(ply / 2);
    const avgBudget = (tc.base + 40 * tc.inc) / 40;
    let spend;
    if (kind === 'book') spend = uniform(0.3, 2.5) * (tc.base / 300);
    else if (lowClock) spend = isDemo ? uniform(0.3, 1.6) : uniform(0.6, 3.2);
    else {
      const movesLeft = Math.max(10, 38 - ownMoveNo * 0.5);
      const target = clocks[color] / movesLeft + tc.inc * 0.7;
      let factor = 1;
      if (isDemo && phase === 'middlegame') factor = 1.6; // piensa demasiado en el medio juego → apuros de tiempo
      if (isDemo && phase === 'opening') factor = 0.6;
      spend = Math.min(target * factor * lognormal(0.7), clocks[color] * 0.4, avgBudget * 5);
      if (kind === 'blunder' && rand() < 0.5) spend = Math.min(spend, uniform(0.8, 3)); // jugada apurada
    }
    spend = Math.max(0.1, Math.round(spend * 10) / 10);
    // con muy poco reloj, a veces se cae la bandera
    const flagP = lowClock ? (isDemo ? 0.03 : 0.012) : 0;
    if (spend >= clocks[color] || rand() < flagP) {
      totalSpent += clocks[color];
      clocks[color] = 0;
      result = cannotMate(chess, opp) ? { winner: null, reason: 'timevsinsufficient' } : { winner: opp, reason: 'timeout' };
      break;
    }
    clocks[color] = Math.round((clocks[color] - spend + tc.inc) * 10) / 10;
    totalSpent += spend;

    const mv = applyUci(chess, uci);
    if (!mv) throw new Error('jugada ilegal ' + uci);
    clockLog.push(clocks[color]);
    if (isDemo) {
      demoMoves.push({ ply, phase, lowClock, drop, kind, spend, bestRank: lines.findIndex((l) => l.uci === uci) });
    }
  }

  // estadísticas de siembra (pérdida medida a la profundidad del generador)
  for (const m of demoMoves) {
    if (m.kind === 'book') continue;
    const key = m.lowClock ? 'lowClock' : m.phase;
    stats.moves[key] = stats.moves[key] || { n: 0, blunders: 0, spend: 0 };
    stats.moves[key].n++;
    stats.moves[key].spend += m.spend;
    if (m.drop >= 200) stats.moves[key].blunders++;
    if (m.ply <= 20) {
      stats.opening.n++;
      if (m.bestRank === 0 || m.bestRank === 1) stats.opening.top2++;
    }
  }

  return { chess, clockLog, result, totalSpent, sicilian };
}

// ---------------------------------------------------------------------------
// Formato chess.com
const LOSER_CODE = { checkmate: 'checkmated', resigned: 'resigned', timeout: 'timeout' };
function terminationText(result, names) {
  if (result.winner) {
    const w = names[result.winner];
    if (result.reason === 'checkmate') return `${w} won by checkmate`;
    if (result.reason === 'timeout') return `${w} won on time`;
    return `${w} won by resignation`;
  }
  return {
    agreed: 'Game drawn by agreement',
    repetition: 'Game drawn by repetition',
    stalemate: 'Game drawn by stalemate',
    insufficient: 'Game drawn by insufficient material',
    '50move': 'Game drawn by 50-move rule',
    timevsinsufficient: 'Game drawn by timeout vs insufficient material',
  }[result.reason];
}

function buildRawGame({ chess, clockLog, result, totalSpent, tcKey, demoColor, demoRating, oppName, oppRating, endTime, gameId }) {
  const tc = TIME_CONTROLS[tcKey];
  const names = demoColor === 'w' ? { w: USER, b: oppName } : { w: oppName, b: USER };
  const ratings = demoColor === 'w' ? { w: demoRating, b: oppRating } : { w: oppRating, b: demoRating };
  const resultStr = result.winner === 'w' ? '1-0' : result.winner === 'b' ? '0-1' : '1/2-1/2';
  const sans = chess.history();
  const opening = classifyOpening(sans);
  const ecoUrl = `https://www.chess.com/openings/${opening.name}`;
  const end = new Date(endTime * 1000);
  const start = new Date((endTime - Math.max(30, Math.round(totalSpent + sans.length * 0.4))) * 1000);
  const link = `https://www.chess.com/game/live/${gameId}`;
  const headers = [
    ['Event', 'Live Chess'], ['Site', 'Chess.com'], ['Date', dateStr(start)], ['Round', '-'],
    ['White', names.w], ['Black', names.b], ['Result', resultStr], ['CurrentPosition', chess.fen()],
    ['Timezone', 'UTC'], ['ECO', opening.eco], ['ECOUrl', ecoUrl], ['UTCDate', dateStr(start)],
    ['UTCTime', timeStr(start)], ['WhiteElo', String(ratings.w)], ['BlackElo', String(ratings.b)],
    ['TimeControl', tcKey], ['Termination', terminationText(result, names)], ['StartTime', timeStr(start)],
    ['EndDate', dateStr(end)], ['EndTime', timeStr(end)], ['Link', link],
  ];
  const parts = sans.map((san, i) => {
    const num = Math.floor(i / 2) + 1;
    const prefix = i % 2 === 0 ? `${num}.` : `${num}...`;
    return `${prefix} ${san} {[%clk ${fmtClock(clockLog[i])}]}`;
  });
  const pgn = headers.map(([k, v]) => `[${k} "${v}"]`).join('\n') + '\n\n' + parts.join(' ') + (parts.length ? ' ' : '') + resultStr + '\n';

  const side = (c) => {
    let res;
    if (result.winner === c) res = 'win';
    else if (result.winner) res = LOSER_CODE[result.reason];
    else res = result.reason;
    return { rating: ratings[c], result: res, '@id': `https://api.chess.com/pub/player/${names[c].toLowerCase()}`, username: names[c], uuid: uuid() };
  };
  return {
    url: link,
    pgn,
    time_control: tcKey,
    end_time: endTime,
    rated: true,
    uuid: uuid(),
    initial_setup: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    fen: chess.fen(),
    time_class: tc.timeClass,
    rules: 'chess',
    white: side('w'),
    black: side('b'),
    eco: ecoUrl,
  };
}

// ---------------------------------------------------------------------------
export async function generate({ outDir = OUT_DIR, log = console.log } = {}) {
  const t0 = Date.now();
  const now = Math.floor(Date.now() / 1000);
  const nowD = new Date(now * 1000);
  const curStart = Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), 1) / 1000;
  const prevStart = Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth() - 1, 1) / 1000;

  // Momentos de fin: ~45% en el mes anterior, el resto en el actual (siempre en el pasado).
  const nPrev = Math.round(N_GAMES * 0.45);
  const latest = now - 2 * 3600;
  const endTimes = [];
  for (let i = 0; i < N_GAMES; i++) {
    let a;
    let b;
    if (i < nPrev || latest <= curStart + 1800) [a, b] = [prevStart + 3600, curStart - 1800];
    else [a, b] = [curStart + 900, latest];
    endTimes.push(Math.floor(uniform(a, b)));
  }
  endTimes.sort((x, y) => x - y);

  // Controles de tiempo: mezcla rapid / blitz + un par de 300
  const tcPlan = [];
  for (let i = 0; i < N_GAMES + N_PENDING; i++) tcPlan.push(rand() < 0.5 ? '600' : '180+2');
  tcPlan[5] = '300';
  tcPlan[17] = '300';
  const colors = shuffle(Array.from({ length: N_GAMES + N_PENDING }, (_, i) => (i % 2 ? 'w' : 'b')));

  const engine = new SF();
  await engine.init();
  const stats = { moves: {}, opening: { n: 0, top2: 0 }, games: [] };
  const ratingByClass = { rapid: 1205, blitz: 1170 };
  const bestByClass = { ...ratingByClass };
  const record = { rapid: { win: 0, loss: 0, draw: 0 }, blitz: { win: 0, loss: 0, draw: 0 } };
  const archived = [];
  const pending = [];
  let gameId = 128000000000 + randInt(1000000, 9000000);

  try {
    for (let i = 0; i < N_GAMES + N_PENDING; i++) {
      const tcKey = tcPlan[i];
      const tc = TIME_CONTROLS[tcKey];
      const demoColor = colors[i];
      const demoRating = Math.round(ratingByClass[tc.timeClass]);
      const oppRating = demoRating + randInt(-100, 100);
      const oppName = OPP_NAMES[i % OPP_NAMES.length];
      const isPending = i >= N_GAMES;
      const endTime = isPending ? now : endTimes[i];
      gameId += randInt(50000, 900000);
      const g = await playGame(engine, { demoColor, tcKey, stats });
      const raw = buildRawGame({ ...g, tcKey, demoColor, demoRating, oppName, oppRating, endTime, gameId });

      // validar el PGN
      const check = new Chess();
      check.loadPgn(raw.pgn);
      if (check.fen() !== raw.fen) throw new Error(`El PGN no reproduce el FEN final en la partida ${i}`);

      const demoSide = demoColor === 'w' ? raw.white : raw.black;
      const outcome = demoSide.result === 'win' ? 'win' : raw.white.result === 'win' || raw.black.result === 'win' ? 'loss' : 'draw';
      if (!isPending) {
        const delta = (outcome === 'win' ? 8 : outcome === 'loss' ? -8 : 0) + (oppRating - demoRating) / 25;
        ratingByClass[tc.timeClass] += Math.round(delta);
        bestByClass[tc.timeClass] = Math.max(bestByClass[tc.timeClass], ratingByClass[tc.timeClass]);
        record[tc.timeClass][outcome]++;
        archived.push(raw);
      } else pending.push(raw);

      stats.games.push({ pending: isPending, color: demoColor, tc: tcKey, sicilian: g.sicilian, outcome, reason: g.result.reason });
      log(
        `#${String(i + 1).padStart(2)} ${isPending ? '(live) ' : ''}${demoColor === 'w' ? 'W' : 'B'} ${tcKey.padEnd(5)} ${outcome.padEnd(4)} ${g.result.reason.padEnd(18)} ${String(g.chess.history().length).padStart(3)} plies  ${raw.eco.split('/').pop()}`,
      );
    }
  } finally {
    engine.quit();
  }

  // --- escribir fixtures
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (/^\d{4}-\d{2}\.json$/.test(f)) fs.unlinkSync(path.join(outDir, f));
  const byMonth = new Map();
  for (const g of archived) {
    const d = new Date(g.end_time * 1000);
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(g);
  }
  for (const [key, games] of byMonth) {
    games.sort((a, b) => a.end_time - b.end_time); // chess.com: orden cronológico dentro del mes
    fs.writeFileSync(path.join(outDir, `${key}.json`), JSON.stringify({ games }, null, 2));
  }
  fs.writeFileSync(path.join(outDir, 'pending-live.json'), JSON.stringify({ games: pending }, null, 2));

  const lastGame = archived[archived.length - 1];
  const profile = {
    avatar: 'https://images.chesscomfiles.com/uploads/v1/user/demo.jpeg',
    player_id: 314159265,
    '@id': `https://api.chess.com/pub/player/${USER}`,
    url: `https://www.chess.com/member/${USER}`,
    name: 'Demo Player',
    username: USER,
    followers: 12,
    country: 'https://api.chess.com/pub/country/AR',
    location: 'Buenos Aires',
    last_online: lastGame ? lastGame.end_time : now,
    joined: prevStart - 400 * 86400,
    status: 'basic',
    is_streamer: false,
    verified: false,
    league: 'Wood',
  };
  fs.writeFileSync(path.join(outDir, 'profile.json'), JSON.stringify(profile, null, 2));
  const lastDate = (cls) => archived.filter((g) => g.time_class === cls).reduce((m, g) => Math.max(m, g.end_time), 0) || now;
  const statsJson = {
    chess_rapid: {
      last: { rating: ratingByClass.rapid, date: lastDate('rapid'), rd: 45 },
      best: { rating: bestByClass.rapid, date: lastDate('rapid'), game: archived.find((g) => g.time_class === 'rapid')?.url },
      record: record.rapid,
    },
    chess_blitz: {
      last: { rating: ratingByClass.blitz, date: lastDate('blitz'), rd: 52 },
      best: { rating: bestByClass.blitz, date: lastDate('blitz'), game: archived.find((g) => g.time_class === 'blitz')?.url },
      record: record.blitz,
    },
    fide: 0,
    tactics: { highest: { rating: 1342, date: now - 30 * 86400 }, lowest: { rating: 812, date: prevStart - 200 * 86400 } },
    puzzle_rush: { best: { total_attempts: 22, score: 19 } },
  };
  fs.writeFileSync(path.join(outDir, 'stats.json'), JSON.stringify(statsJson, null, 2));

  // --- resumen de debilidades sembradas
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '-');
  log('\nJugadas de demo_player fuera de libro (pérdida ≥200cp a la profundidad del generador):');
  for (const [k, v] of Object.entries(stats.moves)) {
    log(`  ${k.padEnd(11)} ${String(v.n).padStart(4)} jugadas, graves ${String(v.blunders).padStart(3)} (${pct(v.blunders, v.n)}), seg/jugada ${(v.spend / v.n).toFixed(1)}`);
  }
  log(`  apertura (ply≤20, fuera de libro): top-1/2 del motor ${pct(stats.opening.top2, stats.opening.n)} de ${stats.opening.n}`);
  const arch = stats.games.filter((g) => !g.pending);
  const sic = arch.filter((g) => g.sicilian);
  const score = (gs) => gs.reduce((s, g) => s + (g.outcome === 'win' ? 1 : g.outcome === 'draw' ? 0.5 : 0), 0);
  const line = (gs) => `+${gs.filter((g) => g.outcome === 'win').length} =${gs.filter((g) => g.outcome === 'draw').length} -${gs.filter((g) => g.outcome === 'loss').length} (score ${pct(score(gs), gs.length)})`;
  log(`  Siciliana con negras: ${sic.length} partidas ${line(sic)}`);
  log(`  Resto: ${arch.length - sic.length} partidas ${line(arch.filter((g) => !g.sicilian))}`);
  log(`  Derrotas por tiempo: ${arch.filter((g) => g.outcome === 'loss' && g.reason === 'timeout').length}`);
  log(`  Archivos: ${[...byMonth.keys()].join(', ')} + pending-live (${pending.length}) en ${outDir}`);
  log(`  Tiempo total: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return { archived, pending, stats };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generate().then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
