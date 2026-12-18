// Coach · Motivos. Etiqueta cada jugada del usuario (pieza colgada, mate perdido, apuro de tiempo…)
// a partir de los datos del análisis (fenBefore/fenAfter, mejor línea, evaluaciones y reloj),
// usando chess.js para reproducir líneas y contar material.
import { Chess } from 'chess.js';
import { MATE_CP } from '../lib/evals.js';

export const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
/** |cp| a partir del cual consideramos que la evaluación es un mate forzado. */
export const MATE_THRESHOLD = MATE_CP - 1000;

export const PIECE_ES = { p: 'peón', n: 'caballo', b: 'alfil', r: 'torre', q: 'dama', k: 'rey' };
const PIECE_ART = { p: 'el', n: 'el', b: 'el', r: 'la', q: 'la', k: 'el' };
/** "el caballo", "la dama"… */
export function pieceWithArticle(type) {
  return `${PIECE_ART[type] || 'la'} ${PIECE_ES[type] || 'pieza'}`;
}

const SPANISH_LETTERS = { K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' };
/** Notación algebraica en español: Nf3 → Cf3, Qxd8+ → Dxd8+, e8=Q → e8=D. El enroque queda igual. */
export function toSpanishSan(san) {
  if (!san || typeof san !== 'string') return san ?? '';
  return san.replace(/[KQRBN]/g, (l) => SPANISH_LETTERS[l]);
}

/** "23.Txe5" o "18...Cxe4" (en español), con sufijo opcional ("??", "!"). */
export function moveLabel(move, suffix = '') {
  if (!move) return '';
  const num = move.moveNumber ?? Math.ceil((move.ply || 1) / 2);
  const dots = move.color === 'b' ? '...' : '.';
  return `${num}${dots}${toSpanishSan(move.san)}${suffix}`;
}

/** Etiqueta de una jugada alternativa (mismo número y color que `move`) dada en SAN. */
export function altLabel(move, san) {
  if (!move || !san) return '';
  const num = move.moveNumber ?? Math.ceil((move.ply || 1) / 2);
  return `${num}${move.color === 'b' ? '...' : '.'}${toSpanishSan(san)}`;
}

/** Línea SAN en español con números de jugada, empezando por la jugada `move` (la del usuario). */
export function lineLabel(move, sans, maxPlies = 4) {
  if (!move || !sans?.length) return '';
  let num = move.moveNumber ?? Math.ceil((move.ply || 1) / 2);
  let color = move.color;
  const out = [];
  sans.slice(0, maxPlies).forEach((san, i) => {
    if (color === 'w') out.push(`${num}.${toSpanishSan(san)}`);
    else out.push(i === 0 ? `${num}...${toSpanishSan(san)}` : toSpanishSan(san));
    if (color === 'b') num += 1;
    color = color === 'w' ? 'b' : 'w';
  });
  return out.join(' ');
}

export function safeChess(fen) {
  try {
    return new Chess(fen);
  } catch {
    return null;
  }
}

/** Material de `color` menos el del rival (con peones), en puntos. */
export function materialFor(fen, color) {
  const board = String(fen).split(' ')[0];
  let diff = 0;
  for (const ch of board) {
    const lower = ch.toLowerCase();
    if (!(lower in PIECE_VALUES)) continue;
    const isWhite = ch !== lower;
    const v = PIECE_VALUES[lower];
    diff += (isWhite ? 1 : -1) * v;
  }
  return color === 'w' ? diff : -diff;
}

/** Juega una jugada SAN o UCI sobre una instancia de Chess; devuelve el movimiento verbose o null. */
export function playMove(chess, mv) {
  if (!mv) return null;
  try {
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(mv)) {
      return chess.move({ from: mv.slice(0, 2), to: mv.slice(2, 4), promotion: mv[4] || undefined });
    }
    return chess.move(mv);
  } catch {
    return null;
  }
}

export function moveToUci(m) {
  return m ? `${m.from}${m.to}${m.promotion || ''}` : null;
}

/** Reproduce una línea SAN desde `fen`. Se detiene en la primera jugada ilegal. */
export function replayLine(fen, sans, maxPlies = 6) {
  const chess = safeChess(fen);
  const out = { fens: [fen], moves: [] };
  if (!chess || !Array.isArray(sans)) return out;
  for (const san of sans.slice(0, maxPlies)) {
    const m = playMove(chess, san);
    if (!m) break;
    out.moves.push(m);
    out.fens.push(chess.fen());
  }
  return out;
}

/** Convierte una línea SAN a UCI desde `fen` (corta en la primera ilegal). */
export function sanLineToUci(fen, sans, maxPlies = 6) {
  return replayLine(fen, sans, maxPlies).moves.map(moveToUci);
}

/**
 * Cambio de material para `color` al seguir `sans` hasta `maxPlies` medias jugadas.
 * Si la última jugada evaluada es una captura sobre una casilla defendida, se asume la recaptura.
 */
export function lineMaterialSwing(fen, sans, color, maxPlies = 4) {
  const { fens, moves } = replayLine(fen, sans, maxPlies);
  if (!moves.length) return { swing: 0, plies: 0, moves };
  const finalFen = fens[fens.length - 1];
  let swing = materialFor(finalFen, color) - materialFor(fen, color);
  const last = moves[moves.length - 1];
  if (last.captured) {
    const c = safeChess(finalFen);
    const other = last.color === 'w' ? 'b' : 'w';
    if (c && c.isAttacked(last.to, other) && !c.isCheckmate()) {
      const recapture = PIECE_VALUES[last.promotion || last.piece] || 0;
      swing += last.color === color ? -recapture : recapture;
    }
  }
  return { swing, plies: moves.length, moves };
}

/** Mejor captura "barata" del bando que mueve en `fen` (análisis estático de 1 jugada con recaptura). */
export function bestStaticCapture(fen) {
  const chess = safeChess(fen);
  if (!chess) return null;
  let best = null;
  for (const m of chess.moves({ verbose: true })) {
    if (!m.captured) continue;
    const victim = PIECE_VALUES[m.captured] || 0;
    const attacker = PIECE_VALUES[m.piece] || 0;
    chess.move(m);
    const defended = chess.isAttacked(m.to, chess.turn());
    chess.undo();
    const gain = defended ? victim - attacker : victim;
    if (!best || gain > best.gain) best = { gain, san: m.san, square: m.to, piece: m.captured };
  }
  return best;
}

/** Tiempo base en segundos desde "600", "180+2"; null para diarias ("1/86400") o desconocido. */
export function parseBaseTime(timeControl) {
  if (!timeControl || typeof timeControl !== 'string' || timeControl.includes('/')) return null;
  const base = Number(timeControl.split('+')[0]);
  return Number.isFinite(base) && base > 0 ? base : null;
}

export const isMateScore = (cp) => typeof cp === 'number' && Math.abs(cp) >= MATE_THRESHOLD;
export const mateDistance = (cp) => (isMateScore(cp) ? Math.max(1, Math.round((MATE_CP - Math.abs(cp)) / 10)) : null);

const ERRORS = new Set(['mistake', 'blunder']);
const INACC_PLUS = new Set(['inaccuracy', 'mistake', 'blunder']);
const GOOD = new Set(['best', 'excellent', 'book']);

function findMove(game, ply) {
  const moves = game?.moves || [];
  const guess = moves[ply - 1];
  if (guess && guess.ply === ply) return guess;
  return moves.find((m) => m.ply === ply) || null;
}

function bestFirstSan(move) {
  return move.bestMoveSan || move.bestLineSan?.[0] || null;
}

/**
 * Detalles calculados de una jugada (los usan tagMove, el informe y el Trainer para redactar textos).
 */
export function moveDetails(move, game) {
  const sign = move.color === 'w' ? 1 : -1;
  const cpBefore = typeof move.evalBefore === 'number' ? move.evalBefore * sign : 0;
  const cpAfter = typeof move.evalAfter === 'number' ? move.evalAfter * sign : 0;
  const cls = move.classification;
  const playedBest = !!move.bestMoveUci && move.uci === move.bestMoveUci;
  const bestLine = move.bestLineSan?.length ? move.bestLineSan : bestFirstSan(move) ? [bestFirstSan(move)] : [];

  // Primera jugada de la mejor línea.
  let bestMove = null;
  if (bestLine.length) {
    const c = safeChess(move.fenBefore);
    if (c) bestMove = playMove(c, bestLine[0]);
  }
  const bestIsCapture = !!bestMove?.captured;
  const bestIsCheck = !!bestMove && /[+#]$/.test(bestMove.san);
  const bestIsMateIn1 = !!bestMove && bestMove.san.endsWith('#');

  const mateAvailable = cpBefore >= MATE_THRESHOLD || bestIsMateIn1;
  const mateIn = bestIsMateIn1 ? 1 : mateDistance(cpBefore);
  const mateAfterForMe = cpAfter >= MATE_THRESHOLD;
  const mateAgainstAfter = cpAfter <= -MATE_THRESHOLD;
  const mateAgainstBefore = cpBefore <= -MATE_THRESHOLD;

  const afterChess = safeChess(move.fenAfter);
  const deliveredMate = !!afterChess?.isCheckmate();

  const gain2 = bestLine.length ? lineMaterialSwing(move.fenBefore, bestLine, move.color, 2).swing : 0;
  const gain4 = bestLine.length ? lineMaterialSwing(move.fenBefore, bestLine, move.color, 4).swing : 0;

  // ¿Dejó material colgado? Mirar la mejor respuesta del rival (la línea de la jugada siguiente).
  let hanging = null;
  const next = findMove(game, move.ply + 1);
  const replyLine = next ? (next.bestLineSan?.length ? next.bestLineSan : [next.bestMoveSan || next.san].filter(Boolean)) : null;
  if (move.fenAfter && !deliveredMate) {
    if (replyLine?.length) {
      const res = lineMaterialSwing(move.fenAfter, replyLine, move.color, 4);
      const loss = -res.swing;
      if (loss >= 2) {
        const cap = res.moves.find((m) => m.captured && m.color !== move.color);
        hanging = {
          loss,
          piece: cap?.captured || null,
          square: cap?.to || null,
          captureSan: cap?.san || res.moves[0]?.san || null,
        };
      }
    } else {
      const cap = bestStaticCapture(move.fenAfter);
      if (cap && cap.gain >= 2) hanging = { loss: cap.gain, piece: cap.piece, square: cap.square, captureSan: cap.san };
    }
  }

  const baseTime = parseBaseTime(game?.timeControl);
  const prev = findMove(game, move.ply - 1);

  return {
    sign, cpBefore, cpAfter, cls, playedBest, bestLine, bestMove,
    bestIsCapture, bestIsCheck, bestIsMateIn1,
    mateAvailable, mateIn, mateAfterForMe, mateAgainstAfter, mateAgainstBefore, deliveredMate,
    gain2, gain4, hanging, baseTime, prev, next,
    isError: ERRORS.has(cls), isInaccPlus: INACC_PLUS.has(cls), isGood: GOOD.has(cls),
    onlyMoveGap: typeof move.secondBestCp === 'number' ? cpBefore - move.secondBestCp : null,
  };
}

/**
 * Etiquetas de UNA jugada del usuario.
 * Problemas: hanging_piece, missed_capture, missed_mate, allowed_mate, missed_tactic, time_pressure,
 * rushed, endgame_technique, opening_mistake, threw_advantage.
 * Virtudes: good_defense, found_tactic, found_mate, punished_error.
 */
export function tagMove(move, game) {
  if (!move || !move.fenBefore) return [];
  const d = moveDetails(move, game);
  const tags = new Set();
  const cpLoss = move.cpLoss ?? 0;
  const wcb = move.winChanceBefore ?? 50;
  const wca = move.winChanceAfter ?? 50;

  // --- Problemas ---
  if (d.mateAvailable && !d.playedBest && !d.deliveredMate && !d.mateAfterForMe) tags.add('missed_mate');
  if (d.mateAgainstAfter && !d.mateAgainstBefore) tags.add('allowed_mate');
  if (d.isError && d.hanging) tags.add('hanging_piece');
  if (!d.playedBest && !tags.has('missed_mate') && d.isInaccPlus && d.bestIsCapture && d.gain2 >= 2 && cpLoss >= 150) {
    tags.add('missed_capture');
  }
  if (
    !d.playedBest && d.isInaccPlus && cpLoss >= 200 && !tags.has('missed_mate') && !tags.has('missed_capture') &&
    (d.bestIsCheck || d.gain4 >= 2)
  ) {
    tags.add('missed_tactic');
  }
  if (d.isInaccPlus && typeof move.clockSec === 'number') {
    const limit = d.baseTime ? Math.max(0.1 * d.baseTime, 0) : 0;
    if (move.clockSec < 20 || (limit && move.clockSec < limit)) tags.add('time_pressure');
  }
  if (d.isError && typeof move.timeSpentSec === 'number' && move.timeSpentSec < 2 && !tags.has('time_pressure')) {
    const relaxed = typeof move.clockSec === 'number'
      ? move.clockSec >= 30 && (!d.baseTime || move.clockSec >= 0.25 * d.baseTime)
      : true;
    if (relaxed) tags.add('rushed');
  }
  if (d.isError && move.phase === 'endgame') tags.add('endgame_technique');
  if (d.isError && move.phase === 'opening' && move.ply <= 20) tags.add('opening_mistake');
  if (wcb >= 70 && wca <= 55) tags.add('threw_advantage');

  // --- Virtudes ---
  if (d.deliveredMate || (d.mateAvailable && d.playedBest)) tags.add('found_mate');
  if (d.playedBest && !tags.has('found_mate') && d.onlyMoveGap != null && d.onlyMoveGap >= 150 && (d.bestIsCheck || d.gain4 >= 2)) {
    tags.add('found_tactic');
  }
  if ((move.classification === 'best' || move.classification === 'excellent') && wcb <= 35 && wcb >= 3 && d.onlyMoveGap != null && d.onlyMoveGap >= 100) {
    tags.add('good_defense');
  }
  if (d.prev && !d.prev.isUser && ERRORS.has(d.prev.classification) && d.isGood && wca >= 60) {
    tags.add('punished_error');
  }
  return [...tags];
}

export const PROBLEM_TAGS = [
  'missed_mate', 'allowed_mate', 'hanging_piece', 'missed_capture', 'missed_tactic',
  'time_pressure', 'rushed', 'endgame_technique', 'opening_mistake', 'threw_advantage',
];
export const VIRTUE_TAGS = ['found_mate', 'found_tactic', 'good_defense', 'punished_error'];
export const GAME_VIRTUES = ['converted', 'comeback', 'good_defense', 'clean_game', 'outplayed_opponent'];
export const GAME_ISSUES = ['threw_win', 'time_loss', 'decided_by_blunder'];

const winChanceFromWhite = (cpWhite, userColor) => {
  const cp = (userColor === 'white' ? 1 : -1) * (cpWhite ?? 0);
  const c = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
};

/** Curva de probabilidad de ganar del USUARIO tras cada media jugada (índice 0 = posición inicial). */
export function userWinCurve(analysis) {
  const moves = analysis?.moves || [];
  if (!moves.length) return [];
  const curve = [winChanceFromWhite(moves[0].evalBefore, analysis.userColor)];
  for (const m of moves) curve.push(winChanceFromWhite(m.evalAfter, analysis.userColor));
  return curve;
}

/**
 * Etiquetas a nivel partida: virtudes ('converted', 'comeback', 'good_defense', 'clean_game', 'outplayed_opponent')
 * y problemas ('threw_win', 'time_loss', 'decided_by_blunder').
 * Usa moves[i].tags si ya están; si no, los calcula.
 */
export function tagGame(analysis) {
  const tags = new Set();
  const moves = analysis?.moves || [];
  const user = moves.filter((m) => m.isUser);
  if (!user.length) return [];
  const curve = userWinCurve(analysis);
  const result = analysis.result;
  const tagsOf = (m) => m.tags || tagMove(m, analysis);

  // Ventaja máxima y "pozo" más profundo.
  const firstWinning = curve.findIndex((w) => w >= 75);
  const minWc = Math.min(...curve);
  const maxWc = Math.max(...curve);

  if (result === 'win' && firstWinning >= 0) {
    const userAfterWinning = user.filter((m) => m.ply >= firstWinning);
    const slipped = userAfterWinning.some((m) => (m.winChanceAfter ?? 100) <= 55);
    if (!slipped && minWc >= 30) tags.add('converted');
  }
  if ((result === 'win' && minWc <= 25) || (result === 'draw' && minWc <= 15)) tags.add('comeback');
  const defenses = user.filter((m) => tagsOf(m).includes('good_defense')).length;
  if (defenses >= 2 || (result === 'draw' && minWc <= 25)) tags.add('good_defense');

  const counts = { blunder: 0, mistake: 0 };
  for (const m of user) if (m.classification in counts) counts[m.classification] += 1;
  if (user.length >= 10 && counts.blunder === 0 && counts.mistake <= 1) tags.add('clean_game');
  const acc = analysis.summary?.accuracy;
  const oppAcc = analysis.summary?.opponentAccuracy;
  if (typeof acc === 'number' && typeof oppAcc === 'number' && acc - oppAcc >= 10 && result !== 'loss') tags.add('outplayed_opponent');

  if (result !== 'win' && maxWc >= 75) tags.add('threw_win');
  if (result === 'loss' && analysis.resultDetail === 'timeout') tags.add('time_loss');
  if (result !== 'win' && user.some((m) => m.classification === 'blunder' && (m.winChanceLoss ?? 0) >= 25)) {
    tags.add('decided_by_blunder');
  }
  return [...tags];
}

/** Copia del análisis con `moves[i].tags` (solo jugadas del usuario; las del rival quedan []) y `gameTags`. */
export function annotateAnalysis(analysis) {
  if (!analysis) return analysis;
  const copy = { ...analysis, moves: (analysis.moves || []).map((m) => ({ ...m })) };
  for (const m of copy.moves) m.tags = m.isUser ? tagMove(m, copy) : [];
  copy.gameTags = tagGame(copy);
  return copy;
}
