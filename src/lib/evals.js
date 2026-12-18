// Utilidades compartidas de evaluación. TODOS los agentes usan estas funciones
// para que los números (precisión, clasificación, fase) sean coherentes.

export const MATE_CP = 10000;

/** Convierte una puntuación UCI ({cp} o {mate}) a centipeones. Mate en N → ±(MATE_CP - N*10). */
export function scoreToCp(score) {
  if (score == null) return 0;
  if (typeof score === 'number') return score;
  if (score.mate != null) {
    if (score.mate === 0) return -MATE_CP; // el bando que mueve está mateado
    return Math.sign(score.mate) * (MATE_CP - Math.abs(score.mate) * 10);
  }
  return score.cp ?? 0;
}

/** Probabilidad de ganar (0-100) para una evaluación en cp desde el punto de vista del bando. Fórmula de Lichess. */
export function winChance(cp) {
  const c = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * c)) - 1);
}

/** Precisión de una jugada (0-100) dada la pérdida de probabilidad de ganar (puntos 0-100). */
export function moveAccuracy(winChanceLoss) {
  const a = 103.1668 * Math.exp(-0.04354 * Math.max(0, winChanceLoss)) - 3.1669;
  return Math.max(0, Math.min(100, a));
}

/** Precisión de partida: media armónica-aritmética como Lichess (simplificada). */
export function gameAccuracy(moveAccuracies) {
  if (!moveAccuracies.length) return null;
  const mean = moveAccuracies.reduce((s, x) => s + x, 0) / moveAccuracies.length;
  const harm = moveAccuracies.length / moveAccuracies.reduce((s, x) => s + 1 / Math.max(x, 1), 0);
  return Math.round(((mean + harm) / 2) * 10) / 10;
}

/**
 * Clasifica una jugada según la pérdida de probabilidad de ganar (puntos 0-100).
 * isBest: la jugada coincide con la mejor del motor.
 */
export const THRESHOLDS = { inaccuracy: 5, mistake: 10, blunder: 15 };
export function classifyMove({ winChanceLoss, isBest, isBook = false }) {
  if (isBook) return 'book';
  if (isBest) return 'best';
  if (winChanceLoss >= THRESHOLDS.blunder) return 'blunder';
  if (winChanceLoss >= THRESHOLDS.mistake) return 'mistake';
  if (winChanceLoss >= THRESHOLDS.inaccuracy) return 'inaccuracy';
  if (winChanceLoss < 1.5) return 'excellent';
  return 'good';
}

const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Material (sin peones ni reyes) en un FEN, sumando ambos bandos. */
export function nonPawnMaterial(fen) {
  const board = fen.split(' ')[0];
  let m = 0;
  for (const ch of board) {
    const p = ch.toLowerCase();
    if ('nbrq'.includes(p)) m += PIECE_VALUES[p];
  }
  return m;
}

/** Fase de la partida en una posición. ply = medio-movimiento (1 = primera jugada de blancas). */
export function detectPhase(fen, ply) {
  const npm = nonPawnMaterial(fen);
  const queens = (fen.split(' ')[0].match(/q/gi) || []).length;
  if (npm <= 13 || (queens === 0 && npm <= 20)) return 'endgame';
  if (ply <= 20) return 'opening';
  return 'middlegame';
}

export const PHASE_ES = { opening: 'apertura', middlegame: 'medio juego', endgame: 'final' };
export const CLASS_ES = {
  book: 'teoría', best: 'mejor', excellent: 'excelente', good: 'buena',
  inaccuracy: 'imprecisión', mistake: 'error', blunder: 'error grave',
};
