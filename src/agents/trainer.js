// Trainer · Preparador. Ejercicios personalizados con posiciones de TUS partidas,
// corrección de intentos y repetición espaciada (cajas de Leitner).
import { Chess } from 'chess.js';
import { winChance, THRESHOLDS } from '../lib/evals.js';
import {
  annotateAnalysis, moveDetails, moveLabel, altLabel, toSpanishSan, pieceWithArticle,
  replayLine, moveToUci, playMove, safeChess, PIECE_ES,
} from './motifs.js';

/** Intervalos (días) de cada caja de Leitner. */
export const SRS_INTERVALS_DAYS = [0, 1, 3, 7, 14];
const DAY = 24 * 3600 * 1000;
const COLOR_ES = { white: 'blancas', black: 'negras' };
const ERRORS = new Set(['mistake', 'blunder']);
const TACTICAL = new Set(['missed_mate', 'missed_capture', 'missed_tactic']);

/** Tema más específico primero (si el perfil no prioriza otro). */
const THEME_ORDER = ['missed_mate', 'missed_capture', 'missed_tactic', 'endgame', 'time_pressure', 'opening', 'blunder_fix'];

function candidateThemes(m) {
  const t = m.tags || [];
  const out = [];
  if (t.includes('missed_mate')) out.push('missed_mate');
  if (t.includes('missed_capture')) out.push('missed_capture');
  if (t.includes('missed_tactic')) out.push('missed_tactic');
  if (m.phase === 'endgame') out.push('endgame');
  if (t.includes('time_pressure')) out.push('time_pressure');
  if (m.phase === 'opening' && m.ply <= 20) out.push('opening');
  if (ERRORS.has(m.classification) || t.includes('hanging_piece') || t.includes('allowed_mate')) out.push('blunder_fix');
  return out;
}

/** Peso por tema según las debilidades del perfil (severidad máxima de las que lo piden). */
function themeWeights(profile) {
  const w = {};
  for (const weak of profile?.weaknesses || []) {
    (weak.exerciseThemes || []).forEach((theme, i) => {
      const val = (weak.severity || 0) * (i === 0 ? 1 : 0.7);
      w[theme] = Math.max(w[theme] || 0, val);
    });
  }
  return w;
}

/**
 * Tipo de solución:
 *  - 'unique': una sola jugada buena (best ≥150cp mejor que la 2ª, o mate). Se corrige contra la línea.
 *  - 'open':   el error perdió ≥150cp pero había varias jugadas sanas ("encontrá una jugada que no pierda").
 *              Cualquier jugada se acepta si el motor la evalúa casi igual que la mejor (checkAttemptWithEngine).
 *  - false:    no sirve como ejercicio.
 */
function solutionKind(m, d) {
  if (!m.bestMoveUci || m.uci === m.bestMoveUci) return false;
  if (d.mateAvailable) return 'unique';
  if (typeof m.secondBestCp === 'number' && d.cpBefore - m.secondBestCp >= 150) return 'unique';
  if (typeof m.secondBestCp !== 'number' && (m.cpLoss ?? 0) >= 200) return 'unique';
  if ((m.cpLoss ?? 0) >= 150) return 'open';
  return false;
}

/**
 * Línea de solución en UCI/SAN desde fen (índices pares = usuario).
 * Mate: toda la línea hasta 3 jugadas del usuario. Si no, se extiende solo mientras sea forzante
 * (la jugada del usuario es jaque o captura) y se corta siempre en una jugada del usuario.
 */
function buildSolution(m, d) {
  let line = d.bestLine?.length ? d.bestLine : [m.bestMoveSan].filter(Boolean);
  const { moves } = replayLine(m.fenBefore, line, 5);
  let uci = moves.map(moveToUci);
  let san = moves.map((x) => x.san);
  if (!uci.length || uci[0] !== m.bestMoveUci) {
    // La línea no coincide con la mejor jugada: usar solo bestMoveUci.
    const c = safeChess(m.fenBefore);
    const mv = c && playMove(c, m.bestMoveUci);
    if (!mv) return null;
    return { uci: [moveToUci(mv)], san: [mv.san] };
  }
  let keep = 1;
  if (d.mateAvailable) {
    keep = Math.min(uci.length, 5);
  } else {
    // Extender u,o,u solo si la 1ª y la 3ª jugada del usuario son forzantes.
    const forcing = (x) => !!x && (x.captured || /[+#]$/.test(x.san));
    if (uci.length >= 3 && forcing(moves[0]) && forcing(moves[2])) keep = 3;
    if (keep === 3 && uci.length >= 5 && forcing(moves[4])) keep = 5;
  }
  if (keep % 2 === 0) keep -= 1;
  return { uci: uci.slice(0, keep), san: san.slice(0, keep) };
}

function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;
}

function buildTexts(theme, m, d, game, solution, kind = 'unique') {
  const opp = game.opponent?.username || 'tu rival';
  const played = moveLabel(m, m.classification === 'blunder' ? '??' : m.classification === 'mistake' ? '?' : '');
  const bestLbl = altLabel(m, solution.san[0]);
  const date = fmtDate(game.endTime);
  const intro = `En tu partida contra ${opp}${date ? ` (${date})` : ''}, con ${COLOR_ES[game.userColor] || 'tus piezas'}, jugaste ${played}`;
  const piece = d.bestMove ? PIECE_ES[d.bestMove.piece] : null;
  const userMoves = Math.ceil(solution.uci.length / 2);
  let title, prompt, hint, why;

  switch (theme) {
    case 'missed_mate': {
      const n = d.mateIn && d.mateIn <= 3 ? d.mateIn : userMoves;
      title = n === 1 ? 'Mate en una' : `Mate en ${n}`;
      prompt = `${intro}. Tenías mate${n ? ` en ${n}` : ''}. Encontralo.`;
      hint = d.bestIsCheck ? 'Empezá con un jaque: el rey rival tiene muy pocas casillas.' : 'Mirá las casillas de escape del rey rival antes de mover.';
      why = `${solution.san.length > 1 ? 'La secuencia' : 'La jugada'} ${solution.san.map(toSpanishSan).join(' ')} da mate.`;
      break;
    }
    case 'missed_capture': {
      const cap = d.bestMove?.captured ? pieceWithArticle(d.bestMove.captured) : 'material';
      title = 'Material gratis';
      prompt = `${intro}. El rival había dejado ${cap} sin defensa. Encontrá la jugada que lo ganaba.`;
      hint = `Revisá qué piezas del rival no están defendidas${piece ? `; la jugada es con tu ${piece}` : ''}.`;
      why = `${bestLbl} ganaba ${cap} sin compensación.`;
      break;
    }
    case 'missed_tactic': {
      title = d.bestIsCheck ? 'Táctica con jaque' : 'Golpe táctico';
      prompt = `${intro}. Había una jugada que ${d.gain4 >= 2 ? 'ganaba material' : 'daba ventaja decisiva'}. Encontrala.`;
      hint = d.bestIsCheck ? 'Empezá por los jaques.' : d.bestIsCapture ? 'Empezá por las capturas y fijate qué queda atacado después.' : `Buscá una amenaza doble${piece ? ` con tu ${piece}` : ''}.`;
      why = `${bestLbl}${solution.san.length > 1 ? ` (${solution.san.map(toSpanishSan).join(' ')})` : ''} ${d.gain4 >= 2 ? `ganaba unos ${Math.round(d.gain4)} puntos de material` : 'dejaba al rival sin buenas defensas'}.`;
      break;
    }
    default: {
      const hang = (m.tags || []).includes('hanging_piece') && d.hanging?.piece;
      const labels = { endgame: 'Final', time_pressure: 'Decisión con poco reloj', opening: 'Apertura', blunder_fix: 'Corregí el error' };
      title = labels[theme] || 'Corregí el error';
      const goal = kind === 'open'
        ? (d.cpBefore >= 150 ? 'Encontrá una jugada que mantenga la ventaja (hay más de una).' : 'Encontrá una jugada que no empeore tu posición (hay más de una).')
        : d.gain4 >= 2 ? 'Encontrá la jugada que ganaba material.' : d.cpBefore >= 150 ? 'Encontrá la jugada que mantenía la ventaja.' : 'Encontrá la jugada que mantenía la posición.';
      const clock = theme === 'time_pressure' && typeof m.clockSec === 'number' ? ` con ${Math.round(m.clockSec)} s en el reloj` : '';
      prompt = `${intro}${clock}. ${goal}`;
      hint = hang
        ? `Ojo con ${pieceWithArticle(d.hanging.piece)}${d.hanging.square ? ` (en la partida terminó ${['r', 'q'].includes(d.hanging.piece) ? 'capturada' : 'capturado'} en ${d.hanging.square})` : ''}: no ${['r', 'q'].includes(d.hanging.piece) ? 'la' : 'lo'} dejes sin defensa.`
        : piece ? `La jugada correcta es con tu ${piece}.` : 'Revisá jaques, capturas y amenazas de ambos bandos.';
      why = hang
        ? `${bestLbl} evitaba perder ${pieceWithArticle(d.hanging.piece)}, que el rival podía ganar con ${toSpanishSan(d.hanging.captureSan)}.`
        : `${bestLbl} era lo mejor.`;
    }
  }
  const explanation = `${why} En la partida jugaste ${toSpanishSan(m.san)}${theme === 'missed_mate' ? '' : ` y perdiste ${((m.cpLoss ?? 0) / 100).toFixed(1).replace('.', ',')} peones de ventaja`}.`;
  return { title, prompt, hint, explanation };
}

function difficultyOf(theme, d, solution) {
  if (solution.uci.length >= 5) return 3;
  if (solution.uci.length === 3) return 2;
  if (theme === 'missed_mate' || theme === 'missed_capture' || d.bestIsCapture) return 1;
  return 2;
}

/**
 * Ejercicios priorizados por las debilidades del perfil.
 * opts.existing: ejercicios previos (se conserva su srs/createdAt por id).
 */
export function buildExercises(analyses, profile, { max = 30, existing = [], now = Date.now() } = {}) {
  const weights = themeWeights(profile);
  const prev = new Map((existing || []).map((e) => [e.id, e]));
  const candidates = [];
  for (const raw of analyses || []) {
    if (!raw?.moves?.length) continue;
    const game = annotateAnalysis(raw);
    for (const m of game.moves) {
      if (!m.isUser || !m.fenBefore) continue;
      const themes = candidateThemes(m);
      const isSource = ERRORS.has(m.classification) || (m.tags || []).some((t) => t.startsWith('missed_'));
      if (!isSource || !themes.length) continue;
      const d = moveDetails(m, game);
      const kind = solutionKind(m, d);
      if (!kind) continue;
      let solution = buildSolution(m, d);
      if (solution && kind === 'open') solution = { uci: solution.uci.slice(0, 1), san: solution.san.slice(0, 1) };
      if (!solution?.uci.length) continue;
      // Tema: el que más pesa en el perfil; empate → el más específico.
      // Los temas tácticos (mate, material gratis, táctica) mandan siempre: son el "qué" del ejercicio.
      const tactical = themes.filter((t) => TACTICAL.has(t));
      const theme = tactical.length
        ? tactical.sort((a, b) => THEME_ORDER.indexOf(a) - THEME_ORDER.indexOf(b))[0]
        : [...themes].sort((a, b) => (weights[b] || 0) - (weights[a] || 0) || THEME_ORDER.indexOf(a) - THEME_ORDER.indexOf(b))[0];
      const texts = buildTexts(theme, m, d, game, solution, kind);
      const id = `${game.id}-${m.ply}`;
      const old = prev.get(id);
      const base = m.classification === 'blunder' ? 3 : m.classification === 'mistake' ? 2 : 1.5;
      const priority = base + Math.min(m.cpLoss ?? 0, 1000) / 400 + Math.max(...themes.map((t) => weights[t] || 0)) / 20 + (theme === 'missed_mate' ? 1 : 0);
      candidates.push({
        id,
        gameId: game.id,
        gameUrl: game.url || null,
        ply: m.ply,
        theme,
        themes,
        fen: m.fenBefore,
        sideToMove: m.color,
        ...texts,
        playedSan: m.san,
        solutionUci: solution.uci,
        solutionSan: solution.san,
        acceptableFirstUci: [solution.uci[0]],
        uniqueSolution: kind === 'unique',
        bestCp: Math.round(d.cpBefore), // evaluación de la mejor jugada, desde el bando que mueve
        difficulty: difficultyOf(theme, d, solution),
        createdAt: old?.createdAt || new Date(now).toISOString(),
        srs: old?.srs ? { ...old.srs } : { box: 0, dueAt: new Date(now).toISOString(), attempts: 0, solved: 0 },
        priority: Math.round(priority * 100) / 100,
        endTime: game.endTime || 0,
      });
    }
  }
  candidates.sort((a, b) => b.priority - a.priority || b.endTime - a.endTime);
  // Dedupe por posición (mismas piezas, turno, enroques y al paso) y máximo 3 por partida.
  const seenFen = new Set();
  const perGame = new Map();
  const out = [];
  for (const c of candidates) {
    const key = c.fen.split(' ').slice(0, 4).join(' ');
    if (seenFen.has(key)) continue;
    if ((perGame.get(c.gameId) || 0) >= 3) continue;
    seenFen.add(key);
    perGame.set(c.gameId, (perGame.get(c.gameId) || 0) + 1);
    const { endTime, ...ex } = c;
    out.push(ex);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Corrige un intento. `uciMoves` puede traer solo las jugadas del usuario o la línea completa
 * (usuario + respuestas del rival auto-jugadas).
 */
export function checkAttempt(exercise, uciMoves) {
  const sol = (exercise?.solutionUci || []).map((x) => String(x).toLowerCase());
  const solSan = exercise?.solutionSan || [];
  let moves = (Array.isArray(uciMoves) ? uciMoves : [uciMoves]).filter(Boolean).map((x) => String(x).toLowerCase().trim());
  const solUser = sol.filter((_, i) => i % 2 === 0);
  const solutionText = solSan.length ? solSan.map(toSpanishSan).join(' ') : sol.join(' ');
  const fail = (feedback) => ({ correct: false, done: true, expectedReply: null, feedback, solutionSan: solSan, solutionUci: sol });

  if (!moves.length) {
    return { correct: false, done: false, expectedReply: null, feedback: 'Hacé tu jugada.' };
  }
  // ¿Vino la línea completa (con respuestas del rival)?
  const fullLine = moves.length >= 2 && sol.length >= 2 && moves[1] === sol[1];
  const userMoves = fullLine ? moves.filter((_, i) => i % 2 === 0) : moves;

  const chess = safeChess(exercise.fen);
  if (!chess) return fail('No pude cargar la posición del ejercicio.');
  const mateTheme = exercise.theme === 'missed_mate';
  const acceptable = new Set([...(exercise.acceptableFirstUci || []), sol[0]].filter(Boolean).map((x) => x.toLowerCase()));

  for (let i = 0; i < userMoves.length; i++) {
    const mv = playMove(chess, userMoves[i]);
    if (!mv) return fail(`${userMoves[i]} no es una jugada legal en esta posición.`);
    if (chess.isCheckmate()) {
      return {
        correct: true, done: true, expectedReply: null,
        feedback: `¡Jaque mate! ${toSpanishSan(mv.san)} resuelve el ejercicio. ${exercise.explanation || ''}`.trim(),
        solutionSan: solSan, solutionUci: sol,
      };
    }
    const expected = solUser[i];
    const ok = i === 0 ? acceptable.has(moveToUci(mv)) : moveToUci(mv) === expected;
    if (!ok) {
      const hint = mateTheme ? ' Había mate: buscá los jaques.' : '';
      return fail(`${toSpanishSan(mv.san)} no es la jugada. La solución era ${solutionText}.${hint} ${exercise.explanation || ''}`.trim());
    }
    // Jugada alternativa igual de buena: la línea ya no es conocida, damos por resuelto.
    if (i === 0 && moveToUci(mv) !== sol[0]) {
      return { correct: true, done: true, expectedReply: null, feedback: `¡Bien! ${toSpanishSan(mv.san)} también funciona. La línea principal era ${solutionText}.`, solutionSan: solSan, solutionUci: sol };
    }
    const reply = sol[2 * i + 1];
    if (i === userMoves.length - 1) {
      if (i + 1 >= solUser.length || !reply) {
        return {
          correct: true, done: true, expectedReply: null,
          feedback: `¡Correcto! ${toSpanishSan(mv.san)} era la jugada. ${exercise.explanation || ''}`.trim(),
          solutionSan: solSan, solutionUci: sol,
        };
      }
      const replyMove = playMove(new Chess(chess.fen()), reply);
      return {
        correct: true, done: false, expectedReply: reply,
        feedback: `¡Bien! ${toSpanishSan(mv.san)}. El rival responde ${replyMove ? toSpanishSan(replyMove.san) : reply}: seguí.`,
      };
    }
    // Avanzar la respuesta del rival para la siguiente jugada del usuario.
    if (!reply || !playMove(chess, reply)) return fail('La línea del ejercicio no es válida.');
  }
  return fail('Intento incompleto.');
}

/** Repetición espaciada (Leitner). Acierto → sube de caja; fallo → caja 0. Muta y devuelve el ejercicio. */
export function scheduleNext(exercise, solved, now = Date.now()) {
  const srs = { box: 0, dueAt: null, attempts: 0, solved: 0, ...(exercise.srs || {}) };
  srs.attempts += 1;
  if (solved) {
    srs.solved += 1;
    srs.box = Math.min((srs.box || 0) + 1, SRS_INTERVALS_DAYS.length - 1);
  } else {
    srs.box = 0;
  }
  srs.dueAt = new Date(now + SRS_INTERVALS_DAYS[srs.box] * DAY).toISOString();
  srs.lastResult = solved ? 'solved' : 'failed';
  srs.lastAttemptAt = new Date(now).toISOString();
  exercise.srs = srs;
  return exercise;
}

/** ¿Le toca repasar este ejercicio? */
export function isDue(exercise, now = Date.now()) {
  const due = exercise?.srs?.dueAt ? Date.parse(exercise.srs.dueAt) : 0;
  return !due || due <= now;
}

/**
 * Igual que checkAttempt, pero en ejercicios "abiertos" (uniqueSolution === false) consulta al motor:
 * una primera jugada distinta de la del motor se acepta si pierde menos de THRESHOLDS.inaccuracy
 * puntos de probabilidad de ganar respecto de la mejor (o sea, no sería ni una imprecisión).
 */
export async function checkAttemptWithEngine(exercise, uciMoves, { engine, depth = 12 } = {}) {
  const base = checkAttempt(exercise, uciMoves);
  const moves = (Array.isArray(uciMoves) ? uciMoves : [uciMoves]).filter(Boolean);
  if (base.correct || !engine || exercise?.uniqueSolution !== false || moves.length !== 1) return base;
  const chess = safeChess(exercise.fen);
  const mv = chess && playMove(chess, String(moves[0]).toLowerCase());
  if (!mv) return base; // ilegal: ya lo explica checkAttempt
  let userCp;
  if (chess.isCheckmate()) userCp = 10000;
  else if (chess.isDraw()) userCp = 0;
  else {
    const r = await engine.analyse(chess.fen(), { depth, multiPv: 1 });
    const line = r?.lines?.[0];
    if (!line) return base;
    const oppCp = line.mate != null ? Math.sign(line.mate || -1) * (10000 - Math.abs(line.mate) * 10) : line.scoreCp;
    userCp = -oppCp;
  }
  const bestCp = typeof exercise.bestCp === 'number' ? exercise.bestCp : userCp;
  const loss = Math.max(0, winChance(bestCp) - winChance(userCp));
  const san = toSpanishSan(mv.san);
  const best = (exercise.solutionSan || []).map(toSpanishSan).join(' ');
  const fmt = (cp) => (Math.abs(cp) >= 9000 ? (cp > 0 ? 'mate a favor' : 'mate en contra') : `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1).replace('.', ',')}`);
  if (loss < THRESHOLDS.inaccuracy) {
    return {
      correct: true, done: true, expectedReply: null,
      feedback: `¡Bien! ${san} también mantiene la posición (${fmt(userCp)}). La jugada del motor era ${best}. ${exercise.explanation || ''}`.trim(),
      solutionSan: exercise.solutionSan, solutionUci: exercise.solutionUci, engineCp: userCp,
    };
  }
  return {
    ...base,
    feedback: `${san} no alcanza: deja la posición en ${fmt(userCp)} y con lo mejor era ${fmt(bestCp)}. La jugada era ${best}. ${exercise.explanation || ''}`.trim(),
    engineCp: userCp,
  };
}
