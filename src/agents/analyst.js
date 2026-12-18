// Agente Analyst: pasa cada jugada de una partida por Stockfish y arma el GameAnalysis
// (evaluación, mejor jugada, pérdida, clasificación, precisión, fase y reloj).
import { createHash } from 'node:crypto';
import { Chess } from 'chess.js';
import { config } from '../config.js';
import {
  scoreToCp, winChance, moveAccuracy, gameAccuracy, classifyMove, detectPhase,
} from '../lib/evals.js';
import { getSharedEngine } from '../engine/stockfish.js';

const DRAW_RESULTS = new Set([
  'agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient',
]);
const CLASSES = ['book', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'blunder'];
const PHASES = ['opening', 'middlegame', 'endgame'];
const round1 = (x) => Math.round(x * 10) / 10;

/** "600" → {base:600, inc:0}; "180+2" → {base:180, inc:2}; diarias ("1/86400") o raras → null. */
export function parseTimeControl(tc) {
  if (tc == null) return null;
  const m = String(tc).trim().match(/^(\d+)(?:\+(\d+))?$/);
  if (!m) return null;
  return { base: Number(m[1]), inc: Number(m[2] || 0) };
}

/** "[%clk 0:09:57.3]" → 597.3 (segundos) o null. */
export function parseClock(comment) {
  if (!comment) return null;
  const m = String(comment).match(/%clk\s+(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Nombre de apertura a partir del ECOUrl de chess.com. */
export function openingNameFromUrl(url) {
  if (!url) return null;
  let slug = String(url).split('/openings/')[1];
  if (!slug) return null;
  slug = slug.split(/[?#]/)[0];
  try { slug = decodeURIComponent(slug); } catch { /* dejar tal cual */ }
  // Quitar la parte de jugadas: "Italian-Game-Two-Knights-Defense-4.d3", "...-3...Nf6", "Ruy-Lopez-Opening-3...a6-4.Ba4"
  slug = slug.replace(/-?\.{0,3}\d+\.{1,3}.*$/, '');
  const name = slug.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim();
  return name || null;
}

function gameId(rawGame) {
  if (rawGame.uuid) return String(rawGame.uuid);
  const src = rawGame.url || rawGame.pgn || JSON.stringify(rawGame);
  return createHash('sha1').update(String(src)).digest('hex').slice(0, 16);
}

function emptyCounts() {
  return Object.fromEntries(CLASSES.map((c) => [c, 0]));
}

function pvToSan(fen, pvUci, max = 6) {
  const out = [];
  try {
    const c = new Chess(fen);
    for (const uci of pvUci.slice(0, max)) {
      const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (!mv) break;
      out.push(mv.san);
    }
  } catch { /* línea inválida: cortamos acá */ }
  return out;
}

/**
 * Analiza una partida de chess.com.
 * @returns {Promise<object>} GameAnalysis (ver ARCHITECTURE.md §2)
 */
export async function analyzeGame(rawGame, username, { engine, depth = config.engineDepth, onProgress } = {}) {
  if (!rawGame || !rawGame.pgn) throw new Error('La partida no tiene PGN: no se puede analizar.');
  engine = engine || getSharedEngine();

  const chess = new Chess();
  try {
    chess.loadPgn(rawGame.pgn);
  } catch (err) {
    throw new Error(`No pude leer el PGN de la partida (${rawGame.url || 'sin url'}): ${err.message}`);
  }
  const headers = chess.getHeaders();
  const history = chess.history({ verbose: true });

  // Relojes: comentarios indexados por FEN (único por ply porque incluye contadores).
  const clockByFen = new Map();
  for (const { fen, comment } of chess.getComments()) {
    const s = parseClock(comment);
    if (s != null) clockByFen.set(fen, s);
  }

  // Bandos
  const white = rawGame.white || { username: headers.White };
  const black = rawGame.black || { username: headers.Black };
  const uname = String(username || '').toLowerCase();
  let userColor;
  if (String(white.username || '').toLowerCase() === uname) userColor = 'white';
  else if (String(black.username || '').toLowerCase() === uname) userColor = 'black';
  else throw new Error(`El usuario "${username}" no jugó esta partida (${white.username} vs ${black.username}).`);
  const me = userColor === 'white' ? white : black;
  const opp = userColor === 'white' ? black : white;
  const userC = userColor === 'white' ? 'w' : 'b';

  // Resultado
  let result;
  let resultDetail;
  if (me.result === 'win') { result = 'win'; resultDetail = opp.result || 'win'; }
  else if (DRAW_RESULTS.has(me.result)) { result = 'draw'; resultDetail = me.result; }
  else if (me.result) { result = 'loss'; resultDetail = me.result; }
  else {
    // Sin datos de la API: usar el header Result.
    const r = headers.Result;
    if (r === '1/2-1/2') result = 'draw';
    else if ((r === '1-0' && userC === 'w') || (r === '0-1' && userC === 'b')) result = 'win';
    else result = 'loss';
    resultDetail = null;
  }

  // Control de tiempo
  const timeControl = rawGame.time_control || headers.TimeControl || null;
  const tc = parseTimeControl(timeControl);

  // Posiciones
  const initialFen = history.length ? history[0].before : chess.fen();
  const fens = [initialFen, ...history.map((m) => m.after)];
  const total = fens.length;

  await engine.newGame?.();
  const evals = []; // { whiteCp, stmCp, secondCp, bestMove, pv }
  for (let i = 0; i < total; i++) {
    const fen = fens[i];
    const stm = fen.split(' ')[1];
    const userToMove = i < history.length && history[i].color === userC;
    const res = await engine.analyse(fen, { depth, multiPv: userToMove ? 2 : 1 });
    const l1 = res.lines[0];
    const stmCp = scoreToCp(l1.mate != null ? { mate: l1.mate } : { cp: l1.scoreCp });
    const l2 = res.lines[1];
    evals.push({
      stmCp,
      whiteCp: stm === 'w' ? stmCp : -stmCp,
      secondCp: l2 ? scoreToCp(l2.mate != null ? { mate: l2.mate } : { cp: l2.scoreCp }) : null,
      bestMove: res.bestMove,
      pv: l1.pvUci || [],
    });
    onProgress?.({ done: i + 1, total });
  }

  // Jugadas
  const lastClock = { w: tc ? tc.base : null, b: tc ? tc.base : null };
  const moves = history.map((m, idx) => {
    const ply = idx + 1;
    const color = m.color;
    const isUser = color === userC;
    const before = evals[idx];
    const after = evals[idx + 1];
    const sign = color === 'w' ? 1 : -1;
    const moverBefore = sign * before.whiteCp;
    const moverAfter = sign * after.whiteCp;
    const cpLoss = Math.min(1000, Math.max(0, moverBefore - moverAfter));
    const wcBefore = winChance(moverBefore);
    const wcAfter = winChance(moverAfter);
    const winChanceLoss = Math.max(0, wcBefore - wcAfter);
    const uci = m.from + m.to + (m.promotion || '');
    const isBest = before.bestMove != null && uci === before.bestMove;
    const isBook = ply <= 8 && cpLoss <= 30;

    let clockSec = null;
    let timeSpentSec = null;
    if (tc) {
      const c = clockByFen.get(m.after);
      if (c != null) {
        clockSec = round1(c);
        if (lastClock[color] != null) timeSpentSec = Math.max(0, round1(lastClock[color] - c + tc.inc));
        lastClock[color] = c;
      }
    }

    return {
      ply,
      moveNumber: Math.ceil(ply / 2),
      color,
      isUser,
      san: m.san,
      uci,
      fenBefore: m.before,
      fenAfter: m.after,
      evalBefore: before.whiteCp,
      evalAfter: after.whiteCp,
      bestMoveUci: before.bestMove,
      bestMoveSan: before.bestMove ? (pvToSan(m.before, [before.bestMove], 1)[0] || null) : null,
      bestLineSan: pvToSan(m.before, before.pv, 6),
      secondBestCp: before.secondCp,
      cpLoss,
      winChanceBefore: round1(wcBefore),
      winChanceAfter: round1(wcAfter),
      winChanceLoss: round1(winChanceLoss),
      accuracy: round1(moveAccuracy(winChanceLoss)),
      classification: classifyMove({ winChanceLoss, isBest, isBook }),
      phase: detectPhase(m.before, ply),
      clockSec,
      timeSpentSec,
    };
  });

  return {
    id: gameId(rawGame),
    url: rawGame.url || headers.Link || null,
    endTime: rawGame.end_time ? rawGame.end_time * 1000 : null,
    timeClass: rawGame.time_class || null,
    timeControl,
    rated: rawGame.rated ?? null,
    username: me.username || username,
    userColor,
    userRating: me.rating ?? null,
    opponent: { username: opp.username ?? null, rating: opp.rating ?? null },
    result,
    resultDetail,
    opening: {
      eco: headers.ECO || null,
      name: openingNameFromUrl(headers.ECOUrl || rawGame.eco) || headers.Opening || null,
    },
    initialFen,
    moves,
    summary: summarize(moves),
    engineDepth: depth,
    analyzedAt: new Date().toISOString(),
  };
}

function summarize(moves) {
  const user = moves.filter((m) => m.isUser);
  const opp = moves.filter((m) => !m.isUser);
  const count = (list) => {
    const c = emptyCounts();
    for (const m of list) c[m.classification]++;
    return c;
  };
  const acplByPhase = {};
  const accuracyByPhase = {};
  for (const p of PHASES) {
    const ms = user.filter((m) => m.phase === p);
    acplByPhase[p] = ms.length ? Math.round(ms.reduce((s, m) => s + m.cpLoss, 0) / ms.length) : null;
    accuracyByPhase[p] = ms.length ? gameAccuracy(ms.map((m) => m.accuracy)) : null;
  }
  return {
    accuracy: gameAccuracy(user.map((m) => m.accuracy)),
    opponentAccuracy: gameAccuracy(opp.map((m) => m.accuracy)),
    counts: count(user),
    opponentCounts: count(opp),
    acplByPhase,
    accuracyByPhase,
  };
}
