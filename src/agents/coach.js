// Coach · Entrenador. Convierte análisis de partidas en un informe post-partida y en un perfil
// de errores y virtudes con plan de entrenamiento. Todo sale de los datos, con umbrales y
// tamaños mínimos de muestra explícitos (ver THRESHOLDS_COACH).
import { gameAccuracy, PHASE_ES, CLASS_ES } from '../lib/evals.js';
import {
  annotateAnalysis, moveDetails, moveLabel, altLabel, lineLabel, toSpanishSan, pieceWithArticle,
  userWinCurve, parseBaseTime, PROBLEM_TAGS, VIRTUE_TAGS, GAME_VIRTUES, GAME_ISSUES,
} from './motifs.js';
import { templateProfileLetter } from './narrator.js';

export { toSpanishSan };

export const THRESHOLDS_COACH = {
  minGamesForProfile: 3,
  minPhaseMoves: 15,
  phaseWorseRatio: 1.4,
  phaseWorseAbsCp: 20,
  minErrorsUnderPressure: 2,
  pctErrorsUnderPressure: 30,
  minOpeningGames: 3,
  badOpeningScore: 40,
  goodOpeningScore: 60,
  colorGap: 25,
  minGamesTrend: 6,
};

const PHASES = ['opening', 'middlegame', 'endgame'];
const PHASE_ART = { opening: 'la apertura', middlegame: 'el medio juego', endgame: 'el final' };
const COLOR_ES = { white: 'blancas', black: 'negras' };
const SUFFIX = { blunder: '??', mistake: '?', inaccuracy: '?!' };

const clamp = (x, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, x));
const r1 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const r0 = (x) => (x == null || Number.isNaN(x) ? null : Math.round(x));
const mean = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && !Number.isNaN(x));
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
};
const fmt = (x) => (x == null ? '–' : String(r1(x)).replace('.', ','));
const pawns = (cp) => (Math.round((cp ?? 0) / 10) / 10).toString().replace('.', ',');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const evidenceOf = (moves, n = 5) =>
  [...moves]
    .sort((a, b) => (b.winChanceLoss ?? 0) - (a.winChanceLoss ?? 0) || (b.cpLoss ?? 0) - (a.cpLoss ?? 0))
    .slice(0, n)
    .map((m) => ({ gameId: m.gameId, ply: m.ply }));

// ---------------------------------------------------------------------------
// Informe de una partida
// ---------------------------------------------------------------------------

function describeError(m, game) {
  const d = moveDetails(m, game);
  const tags = m.tags || [];
  const label = moveLabel(m, SUFFIX[m.classification] || '');
  const best = m.bestMoveSan ? altLabel(m, m.bestMoveSan) : null;
  const bestLine = d.bestLine.length > 1 ? lineLabel(m, d.bestLine, 3) : null;
  let text;

  if (tags.includes('missed_mate')) {
    const mate = d.mateIn === 1 ? 'mate en una' : d.mateIn ? `mate en ${d.mateIn}` : 'un mate forzado';
    text = `Jugaste ${label} pero tenías ${mate}: ${bestLine || best}. Cuando el rey rival está expuesto, buscá primero los jaques.`;
  } else if (tags.includes('allowed_mate')) {
    const threat = d.next?.bestMoveSan ? ` con ${toSpanishSan(d.next.bestMoveSan)}` : '';
    text = `Con ${label} dejaste a tu rey sin defensa: el rival tenía mate${threat}. Lo correcto era ${best}.`;
  } else if (tags.includes('hanging_piece') && d.hanging) {
    const what = d.hanging.piece && d.hanging.piece !== 'p'
      ? `${pieceWithArticle(d.hanging.piece)}${d.hanging.square ? ` de ${d.hanging.square}` : ''} colgad${['r', 'q'].includes(d.hanging.piece) ? 'a' : 'o'}`
      : `material colgado (${plural(d.hanging.loss, 'punto', 'puntos')})`;
    const how = d.hanging.captureSan ? `; el rival lo podía ganar con ${toSpanishSan(d.hanging.captureSan)}` : '';
    text = `Jugaste ${label} y dejaste ${what}${how}. Lo correcto era ${best}, que mantenía todo defendido.`;
  } else if (tags.includes('missed_capture')) {
    const cap = d.bestMove?.captured ? ` ${pieceWithArticle(d.bestMove.captured)} que el rival dejó sin defensa` : ' material gratis';
    text = `Con ${label} dejaste pasar${cap}: ${best} ganaba ${plural(Math.round(d.gain2), 'punto', 'puntos')} de material.`;
  } else if (tags.includes('missed_tactic')) {
    const gain = d.gain4 >= 2 ? `ganaba ${plural(Math.round(d.gain4), 'punto', 'puntos')} de material` : 'daba una ventaja decisiva';
    text = `Había una táctica: ${bestLine || best} ${gain}. Jugaste ${label} y la oportunidad se fue.`;
  } else if (tags.includes('threw_advantage')) {
    text = `Con ${label} se te escapó la ventaja: tus chances pasaron de ${r0(m.winChanceBefore)}% a ${r0(m.winChanceAfter)}%. Lo correcto era ${best}.`;
  } else {
    const kind = CLASS_ES[m.classification] || 'una imprecisión';
    text = `${label} fue ${m.classification === 'inaccuracy' ? 'una' : 'un'} ${kind}: perdiste ${pawns(m.cpLoss)} peones de ventaja. Lo correcto era ${bestLine || best}.`;
  }
  const extras = [];
  if (tags.includes('time_pressure') && typeof m.clockSec === 'number') {
    extras.push(`Te quedaban ${Math.round(m.clockSec)} s en el reloj: el apuro de tiempo pesó.`);
  } else if (tags.includes('rushed') && typeof m.timeSpentSec === 'number') {
    extras.push(`La jugaste en ${Math.max(0, Math.round(m.timeSpentSec * 10) / 10).toString().replace('.', ',')} s teniendo tiempo: en posiciones críticas, frená y revisá.`);
  }
  if (tags.includes('endgame_technique') && !tags.includes('missed_mate')) extras.push('En el final cada tiempo cuenta: activá el rey y calculá antes de mover.');
  return [text, ...extras].join(' ');
}

function describeHighlight(m, game) {
  const tags = m.tags || [];
  const label = moveLabel(m, '!');
  if (tags.includes('found_mate')) {
    return moveDetails(m, game).deliveredMate
      ? `¡${moveLabel(m)} y jaque mate! Bien encontrado.`
      : `Encontraste ${label}, el camino al mate. Muy bien calculado.`;
  }
  if (tags.includes('found_tactic')) return `Encontraste ${label}: era la única jugada que ganaba ventaja clara. Buen ojo táctico.`;
  if (tags.includes('good_defense')) return `Defensa precisa: ${label} era la jugada que te mantenía en partido en una posición difícil.`;
  if (tags.includes('punished_error')) return `Castigaste el error del rival con ${label}. Así se aprovechan los regalos.`;
  return `${label} fue una gran jugada.`;
}

function describeTurningPoint(opp, game) {
  const userNext = game.moves.find((x) => x.ply === opp.ply + 1);
  const curve = userWinCurve(game);
  const before = r0(curve[opp.ply - 1]);
  const after = r0(curve[opp.ply]);
  let text = `${moveLabel(opp, SUFFIX[opp.classification] || '')} del rival fue un ${CLASS_ES[opp.classification] || 'error'}: tus chances subieron de ${before}% a ${after}%.`;
  if (userNext) {
    if (['best', 'excellent', 'good'].includes(userNext.classification)) text += ` Y lo aprovechaste con ${moveLabel(userNext)}.`;
    else if (userNext.bestMoveSan) text += ` Pero no lo aprovechaste: lo mejor era ${altLabel(userNext, userNext.bestMoveSan)}.`;
  }
  return text;
}

function moment(m, kind, text) {
  return {
    ply: m.ply,
    moveNumber: m.moveNumber,
    color: m.color,
    san: m.san,
    sanEs: toSpanishSan(m.san),
    bestMoveSan: m.bestMoveSan || null,
    bestMoveSanEs: m.bestMoveSan ? toSpanishSan(m.bestMoveSan) : null,
    classification: m.classification,
    tags: m.tags || [],
    kind, // 'error' | 'turning_point' | 'highlight'
    fenBefore: m.fenBefore,
    text,
  };
}

function phaseStatsOf(userMoves) {
  const out = {};
  for (const p of PHASES) {
    const ms = userMoves.filter((m) => m.phase === p);
    out[p] = ms.length
      ? { moves: ms.length, acpl: r1(mean(ms.map((m) => m.cpLoss ?? 0))), accuracy: gameAccuracy(ms.map((m) => m.accuracy ?? 0)) }
      : null;
  }
  return out;
}

const TIP_BY_TAG = {
  hanging_piece: 'Antes de soltar la pieza, preguntate: ¿qué puede capturar mi rival después de esta jugada?',
  missed_capture: 'Después de cada jugada del rival, mirá qué dejó sin defensa: a veces el regalo está ahí.',
  missed_mate: 'Cuando el rey rival está expuesto, revisá TODOS los jaques antes de jugar otra cosa.',
  allowed_mate: 'Si tu rey tiene pocas casillas, revisá qué jaques tiene el rival antes de mover.',
  missed_tactic: 'Rutina de cada jugada: jaques, capturas y amenazas — primero las tuyas, después las del rival.',
  time_pressure: 'Guardá al menos un tercio del reloj para el final; con menos de 20 s jugá simple y seguro.',
  rushed: 'En posiciones tensas tomate 10 segundos extra: los errores graves rápidos son los más caros.',
  endgame_technique: 'En los finales: rey activo, peones pasados adelante y torres detrás de los peones.',
  opening_mistake: 'En la apertura: desarrollá piezas, controlá el centro y enrocá antes de atacar.',
  threw_advantage: 'Con ventaja, simplificá: cambiá piezas, eliminá el contrajuego y no te apures.',
};

/** Informe post-partida (español). */
export function buildGameReport(analysis) {
  const game = annotateAnalysis(analysis);
  const userMoves = game.moves.filter((m) => m.isUser);
  const oppName = game.opponent?.username || 'tu rival';
  const acc = game.summary?.accuracy;
  const oppAcc = game.summary?.opponentAccuracy;
  const gameTags = game.gameTags || [];
  const counts = { blunder: 0, mistake: 0, inaccuracy: 0 };
  for (const m of userMoves) if (m.classification in counts) counts[m.classification] += 1;

  // --- Momentos clave ---
  const used = new Set();
  const errors = userMoves
    .filter((m) => ['blunder', 'mistake'].includes(m.classification) || (m.tags || []).some((t) => ['missed_mate', 'allowed_mate', 'hanging_piece'].includes(t)))
    .sort((a, b) => (b.winChanceLoss ?? 0) - (a.winChanceLoss ?? 0) || (b.cpLoss ?? 0) - (a.cpLoss ?? 0))
    .slice(0, 4);
  // Si no hubo errores serios, mostrar la peor imprecisión.
  if (!errors.length) {
    const worst = userMoves.filter((m) => m.classification === 'inaccuracy').sort((a, b) => (b.cpLoss ?? 0) - (a.cpLoss ?? 0))[0];
    if (worst) errors.push(worst);
  }
  const moments = [];
  for (const m of errors) {
    used.add(m.ply);
    moments.push(moment(m, 'error', describeError(m, game)));
  }
  const curve = userWinCurve(game);
  const turning = game.moves
    .filter((m) => !m.isUser && ['blunder', 'mistake'].includes(m.classification))
    .filter((m) => (curve[m.ply] ?? 50) - (curve[m.ply - 1] ?? 50) >= 15)
    .sort((a, b) => ((curve[b.ply] - curve[b.ply - 1]) - (curve[a.ply] - curve[a.ply - 1])))
    .slice(0, 2);
  for (const m of turning) {
    if (used.has(m.ply)) continue;
    used.add(m.ply);
    moments.push(moment(m, 'turning_point', describeTurningPoint(m, game)));
  }
  const rank = (m) => ((m.tags || []).includes('found_mate') ? 4 : (m.tags || []).includes('found_tactic') ? 3 : (m.tags || []).includes('good_defense') ? 2 : 1);
  const highlights = userMoves
    .filter((m) => (m.tags || []).some((t) => VIRTUE_TAGS.includes(t)))
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, 2);
  for (const m of highlights) {
    if (used.has(m.ply)) continue;
    used.add(m.ply);
    moments.push(moment(m, 'highlight', describeHighlight(m, game)));
  }
  moments.sort((a, b) => a.ply - b.ply);

  // --- Fases ---
  const phases = phaseStatsOf(userMoves);
  const present = PHASES.filter((p) => phases[p] && phases[p].moves >= 3);
  const bestPhase = present.length ? present.reduce((a, b) => (phases[a].acpl <= phases[b].acpl ? a : b)) : null;
  const worstPhase = present.length > 1 ? present.reduce((a, b) => (phases[a].acpl >= phases[b].acpl ? a : b)) : null;

  // --- Titular ---
  const worstBlunder = userMoves.filter((m) => m.classification === 'blunder').sort((a, b) => (b.winChanceLoss ?? 0) - (a.winChanceLoss ?? 0))[0];
  let headline;
  if (game.result === 'win') {
    if (gameTags.includes('comeback')) headline = `¡Remontada ante ${oppName}! No te rendiste y diste vuelta la partida`;
    else if (gameTags.includes('converted') && gameTags.includes('clean_game')) headline = `Victoria limpia ante ${oppName}: convertiste la ventaja sin dudar`;
    else if (gameTags.includes('converted')) headline = `Victoria ante ${oppName}: tomaste ventaja y la llevaste hasta el final`;
    else headline = `Victoria ante ${oppName}${acc != null ? ` con ${fmt(acc)}% de precisión` : ''}`;
  } else if (game.result === 'loss') {
    if (gameTags.includes('time_loss')) headline = `Derrota por tiempo ante ${oppName}`;
    else if (gameTags.includes('threw_win')) headline = `Derrota ante ${oppName}: tuviste la partida ganada y se escapó`;
    else if (worstBlunder) headline = `Derrota ante ${oppName}: un error grave en ${PHASE_ART[worstBlunder.phase] || 'la partida'} decidió todo`;
    else headline = `Derrota ante ${oppName}: el rival jugó más preciso`;
  } else {
    headline = gameTags.includes('threw_win')
      ? `Tablas con ${oppName}, pero tuviste chances de ganar`
      : gameTags.includes('comeback') || gameTags.includes('good_defense')
        ? `Tablas con ${oppName}: buena defensa en una posición difícil`
        : `Tablas con ${oppName}`;
  }

  // --- Resumen ---
  const colorEs = COLOR_ES[game.userColor] || game.userColor;
  const opening = game.opening?.name ? ` en la ${game.opening.name}` : '';
  const parts = [`Jugaste con ${colorEs}${opening}${game.timeClass ? ` (${game.timeClass})` : ''}.`];
  if (acc != null) parts.push(`Tu precisión fue de ${fmt(acc)}%${oppAcc != null ? ` contra ${fmt(oppAcc)}% de ${oppName}` : ''}.`);
  const errBits = [];
  if (counts.blunder) errBits.push(plural(counts.blunder, 'error grave', 'errores graves'));
  if (counts.mistake) errBits.push(plural(counts.mistake, 'error', 'errores'));
  if (counts.inaccuracy) errBits.push(plural(counts.inaccuracy, 'imprecisión', 'imprecisiones'));
  parts.push(errBits.length ? `Cometiste ${errBits.join(', ')}.` : 'No cometiste errores importantes.');
  if (bestPhase && worstPhase && bestPhase !== worstPhase) {
    parts.push(`Tu mejor fase fue ${PHASE_ART[bestPhase]} y la más floja, ${PHASE_ART[worstPhase]}.`);
  }
  const summary = parts.join(' ');

  // --- Virtudes ---
  const strengths = [];
  const allTags = new Set(userMoves.flatMap((m) => m.tags || []));
  if (phases.opening && phases.opening.moves >= 4 && phases.opening.acpl <= 25) strengths.push(phases.opening.acpl < 5 ? 'Apertura impecable: jugaste las primeras jugadas prácticamente sin imprecisiones.' : `Apertura sólida: perdiste en promedio solo ${r0(phases.opening.acpl)} centipeones por jugada.`);
  if (gameTags.includes('converted')) strengths.push('Convertiste la ventaja sin dejar escapar la partida.');
  if (gameTags.includes('comeback')) strengths.push('No te rendiste en una posición perdida y diste vuelta la partida.');
  if (gameTags.includes('good_defense') && !gameTags.includes('comeback')) strengths.push('Defendiste con precisión cuando la posición se puso difícil.');
  if (gameTags.includes('clean_game')) strengths.push('Partida limpia: sin errores graves.');
  if (allTags.has('found_mate')) strengths.push('Viste el mate cuando estuvo.');
  if (allTags.has('found_tactic')) strengths.push('Encontraste una táctica que no era fácil de ver.');
  if (allTags.has('punished_error')) strengths.push('Aprovechaste los errores de tu rival.');
  if (acc != null && oppAcc != null && acc - oppAcc >= 5) strengths.push(`Jugaste más preciso que tu rival (${fmt(acc)}% contra ${fmt(oppAcc)}%).`);
  if (!strengths.length && bestPhase) strengths.push(`Lo mejor de tu partida fue ${PHASE_ART[bestPhase]}.`);
  if (!strengths.length) strengths.push('Llegaste al final de la partida peleando: eso también cuenta.');

  // --- A mejorar ---
  const improvements = [];
  const tagCount = (t) => userMoves.filter((m) => (m.tags || []).includes(t)).length;
  const IMPROVE = {
    missed_mate: (n) => `Se te ${n === 1 ? 'escapó un mate' : `escaparon ${n} mates`}: revisá los jaques cuando el rey rival está expuesto.`,
    allowed_mate: () => 'Dejaste a tu rey en peligro de mate: cuidá la seguridad del rey.',
    hanging_piece: (n) => `Dejaste ${n === 1 ? 'una pieza colgada' : `${n} veces piezas colgadas`}: hacé el chequeo de seguridad antes de mover.`,
    missed_capture: (n) => `${n === 1 ? 'No tomaste material que' : `${n} veces no tomaste material que`} el rival había dejado sin defensa.`,
    missed_tactic: (n) => `${n === 1 ? 'Se te pasó una táctica' : `Se te pasaron ${n} tácticas`} que ganaban material.`,
    time_pressure: (n) => `${n === 1 ? 'Un error llegó' : `${n} errores llegaron`} con poco tiempo en el reloj.`,
    rushed: () => 'Jugaste rápido una jugada crítica teniendo tiempo de sobra.',
    endgame_technique: (n) => `En el final cometiste ${plural(n, 'error', 'errores')}: es la fase para practicar.`,
    opening_mistake: () => 'Te equivocaste temprano en la apertura.',
    threw_advantage: () => 'Tuviste ventaja y se te escapó.',
  };
  for (const t of PROBLEM_TAGS) {
    const n = tagCount(t);
    if (n && IMPROVE[t]) improvements.push(IMPROVE[t](n));
  }
  if (gameTags.includes('time_loss') && !tagCount('time_pressure')) improvements.push('Perdiste por tiempo: administrá mejor el reloj.');
  if (!improvements.length && worstPhase && phases[worstPhase].acpl > 40) improvements.push(`Lo más flojo fue ${PHASE_ART[worstPhase]} (pérdida media de ${r0(phases[worstPhase].acpl)} cp por jugada).`);
  if (!improvements.length) improvements.push('Pocas cosas para corregir: seguí así y buscá rivales más fuertes.');

  // --- Consejos ---
  const tips = [];
  for (const t of PROBLEM_TAGS) if (tagCount(t) && TIP_BY_TAG[t] && tips.length < 3) tips.push(TIP_BY_TAG[t]);
  if (gameTags.includes('time_loss') && tips.length < 3 && !tips.includes(TIP_BY_TAG.time_pressure)) tips.push(TIP_BY_TAG.time_pressure);
  if (!tips.length) tips.push('Repasá esta partida con calma y buscá dónde pudiste haber jugado más activo.');

  return {
    gameId: game.id,
    headline,
    summary,
    keyMoments: moments,
    strengths,
    improvements,
    tips,
    result: game.result,
    accuracy: acc ?? null,
    opponentAccuracy: oppAcc ?? null,
    gameTags,
    phases,
  };
}

// ---------------------------------------------------------------------------
// Perfil del jugador
// ---------------------------------------------------------------------------

function resultStats(games) {
  const wins = games.filter((g) => g.result === 'win').length;
  const losses = games.filter((g) => g.result === 'loss').length;
  const draws = games.filter((g) => g.result === 'draw').length;
  const n = games.length;
  return {
    games: n, wins, draws, losses,
    winRate: n ? r1((wins / n) * 100) : null,
    score: n ? r1(((wins + draws * 0.5) / n) * 100) : null,
    avgAccuracy: r1(mean(games.map((g) => g.summary?.accuracy))),
  };
}

function emptyProfile(username) {
  return {
    username: username || '', generatedAt: new Date().toISOString(), gamesAnalyzed: 0,
    overview: { wins: 0, losses: 0, draws: 0, winRate: null, avgAccuracy: null, byColor: {}, byTimeClass: {}, ratingHistory: [] },
    phases: { opening: null, middlegame: null, endgame: null },
    motifs: {}, timeManagement: { avgTimePerMove: null, blundersUnderPressure: 0, pctErrorsUnderPressure: null, timeoutLosses: 0 },
    openings: [], strengths: [], weaknesses: [], trainingPlan: [],
  };
}

/** Perfil de errores y virtudes a partir de varias partidas analizadas. */
export function buildProfile(analyses, { username } = {}) {
  const games = (analyses || [])
    .filter((a) => a && Array.isArray(a.moves) && a.moves.length)
    .map(annotateAnalysis)
    .sort((a, b) => (a.endTime || 0) - (b.endTime || 0));
  const uname = username || games[0]?.username || '';
  if (!games.length) {
    const p = emptyProfile(uname);
    p.message = templateProfileLetter(p);
    return p;
  }
  const T = THRESHOLDS_COACH;
  const nGames = games.length;
  const enoughGames = nGames >= T.minGamesForProfile;
  const userMoves = games.flatMap((g) => g.moves.filter((m) => m.isUser).map((m) => ({ ...m, gameId: g.id })));
  const totalMoves = userMoves.length;

  // --- Resumen general ---
  const all = resultStats(games);
  const byColor = {};
  for (const c of ['white', 'black']) {
    const gs = games.filter((g) => g.userColor === c);
    if (gs.length) byColor[c] = resultStats(gs);
  }
  const byTimeClass = {};
  for (const tc of [...new Set(games.map((g) => g.timeClass).filter(Boolean))]) byTimeClass[tc] = resultStats(games.filter((g) => g.timeClass === tc));
  const overview = {
    wins: all.wins, losses: all.losses, draws: all.draws, winRate: all.winRate, score: all.score, avgAccuracy: all.avgAccuracy,
    avgOpponentAccuracy: r1(mean(games.map((g) => g.summary?.opponentAccuracy))),
    byColor, byTimeClass,
    ratingHistory: games.filter((g) => g.userRating != null).map((g) => ({ endTime: g.endTime, rating: g.userRating, timeClass: g.timeClass })),
  };

  // --- Fases ---
  const phases = {};
  for (const p of PHASES) {
    const ms = userMoves.filter((m) => m.phase === p);
    const blunders = ms.filter((m) => m.classification === 'blunder').length;
    const errors = ms.filter((m) => ['blunder', 'mistake'].includes(m.classification)).length;
    phases[p] = ms.length
      ? {
          moves: ms.length,
          games: new Set(ms.map((m) => m.gameId)).size,
          acpl: r1(mean(ms.map((m) => m.cpLoss ?? 0))),
          accuracy: gameAccuracy(ms.map((m) => m.accuracy ?? 0)),
          blundersPer100: r1((blunders / ms.length) * 100),
          errorsPer100: r1((errors / ms.length) * 100),
        }
      : { moves: 0, games: 0, acpl: null, accuracy: null, blundersPer100: null, errorsPer100: null };
  }

  // --- Motivos ---
  const motifs = {};
  for (const t of [...PROBLEM_TAGS, ...VIRTUE_TAGS]) {
    const ms = userMoves.filter((m) => m.tags.includes(t));
    if (!ms.length) continue;
    motifs[t] = { count: ms.length, perGame: Math.round((ms.length / nGames) * 100) / 100, examples: evidenceOf(ms, 5) };
  }
  for (const t of [...GAME_VIRTUES, ...GAME_ISSUES]) {
    const gs = games.filter((g) => g.gameTags.includes(t));
    if (!gs.length) continue;
    motifs[`game:${t}`] = {
      count: gs.length, perGame: Math.round((gs.length / nGames) * 100) / 100,
      examples: gs.slice(-5).reverse().map((g) => ({ gameId: g.id, ply: g.moves[g.moves.length - 1].ply })),
    };
  }
  const tagged = (t) => userMoves.filter((m) => m.tags.includes(t));

  // --- Reloj ---
  const errorsAll = userMoves.filter((m) => ['blunder', 'mistake'].includes(m.classification));
  const errorsPressure = errorsAll.filter((m) => m.tags.includes('time_pressure'));
  const gameOf = new Map(games.map((g) => [g.id, g]));
  const isLowClock = (m) => {
    if (typeof m.clockSec !== 'number') return false;
    const base = parseBaseTime(gameOf.get(m.gameId)?.timeControl);
    return m.clockSec < 20 || (base && m.clockSec < 0.1 * base);
  };
  const clockMoves = userMoves.filter((m) => typeof m.clockSec === 'number');
  const lowMoves = clockMoves.filter(isLowClock);
  const normalMoves = clockMoves.filter((m) => !isLowClock(m));
  const errRate = (ms) => (ms.length ? (ms.filter((m) => ['blunder', 'mistake'].includes(m.classification)).length / ms.length) * 100 : null);
  const timeoutLosses = games.filter((g) => g.result === 'loss' && g.resultDetail === 'timeout').length;
  const timeManagement = {
    avgTimePerMove: r1(mean(userMoves.map((m) => m.timeSpentSec))),
    blundersUnderPressure: errorsPressure.filter((m) => m.classification === 'blunder').length,
    errorsUnderPressure: errorsPressure.length,
    pctErrorsUnderPressure: errorsAll.length ? r1((errorsPressure.length / errorsAll.length) * 100) : null,
    errorRateLowClock: r1(errRate(lowMoves)),
    errorRateNormal: r1(errRate(normalMoves)),
    movesLowClock: lowMoves.length,
    timeoutLosses,
    gamesWithClock: new Set(clockMoves.map((m) => m.gameId)).size,
  };

  // --- Aperturas ---
  const openingMap = new Map();
  for (const g of games) {
    const key = `${g.opening?.eco || '?'}|${g.opening?.name || 'Desconocida'}|${g.userColor}`;
    if (!openingMap.has(key)) openingMap.set(key, { eco: g.opening?.eco || null, name: g.opening?.name || 'Apertura desconocida', color: g.userColor, list: [] });
    openingMap.get(key).list.push(g);
  }
  const openings = [...openingMap.values()].map((o) => {
    const s = resultStats(o.list);
    return { eco: o.eco, name: o.name, color: o.color, games: s.games, wins: s.wins, draws: s.draws, losses: s.losses, score: s.score, avgAccuracy: s.avgAccuracy, gameIds: o.list.map((g) => g.id) };
  }).sort((a, b) => b.games - a.games || b.score - a.score);

  // --- Detectores ---
  const weaknesses = [];
  const strengths = [];
  const W = (w) => weaknesses.push({ ...w, severity: r0(clamp(w.severity, 5, 100)) });
  const S = (s) => strengths.push({ ...s, score: r0(clamp(s.score, 5, 100)) });

  // 1) Fases
  const PHASE_W = {
    opening: {
      title: 'La apertura', themes: ['opening'],
      rec: 'Armá un repertorio corto (una defensa contra 1.e4 y otra contra 1.d4) y repasá las primeras 10 jugadas de tus partidas perdidas. Priorizá desarrollo, centro y enroque.',
    },
    middlegame: {
      title: 'El medio juego', themes: ['missed_tactic', 'blunder_fix'],
      rec: 'Antes de cada jugada hacé la rutina "jaques, capturas y amenazas" para los dos bandos. Resolvé 10 ejercicios tácticos por día, empezando por los de tus propias partidas.',
    },
    endgame: {
      title: 'Los finales', themes: ['endgame', 'blunder_fix'],
      rec: 'Dedicá 15 minutos por día a finales: rey activo, peones pasados y finales de torres (Lucena y Philidor). Resolvé los ejercicios de final que salieron de tus propias partidas.',
    },
  };
  const PHASE_S = {
    opening: { title: 'Aperturas sólidas', id: 'phase_opening' },
    middlegame: { title: 'Buen medio juego', id: 'phase_middlegame' },
    endgame: { title: 'Buena técnica de finales', id: 'phase_endgame' },
  };
  for (const p of PHASES) {
    const st = phases[p];
    if (!st || st.moves < T.minPhaseMoves) continue;
    const others = userMoves.filter((m) => m.phase !== p);
    if (others.length < T.minPhaseMoves) continue;
    const othersAcpl = mean(others.map((m) => m.cpLoss ?? 0));
    const othersAcc = gameAccuracy(others.map((m) => m.accuracy ?? 0));
    const ms = userMoves.filter((m) => m.phase === p);
    const errs = ms.filter((m) => ['blunder', 'mistake'].includes(m.classification));
    if (st.acpl >= othersAcpl * T.phaseWorseRatio && st.acpl - othersAcpl >= T.phaseWorseAbsCp && errs.length >= 2) {
      W({
        id: `phase_${p}`,
        title: PHASE_W[p].title,
        detail: `En ${PHASE_ART[p]} perdés en promedio ${r0(st.acpl)} centipeones por jugada, contra ${r0(othersAcpl)} en el resto de la partida (${fmt(st.blundersPer100)} errores graves cada 100 jugadas, precisión ${fmt(st.accuracy)}%).`,
        severity: 25 + (st.acpl - othersAcpl) * 0.5 + (st.blundersPer100 || 0) * 2,
        evidence: evidenceOf(errs),
        recommendation: PHASE_W[p].rec,
        exerciseThemes: PHASE_W[p].themes,
      });
    } else if (enoughGames && ((st.accuracy >= 80 && st.acpl <= othersAcpl * 0.8) || st.accuracy >= 90) && st.blundersPer100 <= 2) {
      const goodMoves = ms.filter((m) => (m.tags || []).some((t) => VIRTUE_TAGS.includes(t)) || m.classification === 'best');
      S({
        id: PHASE_S[p].id,
        title: PHASE_S[p].title,
        detail: `En ${PHASE_ART[p]} tu precisión es de ${fmt(st.accuracy)}% (pérdida media de ${r0(st.acpl)} cp por jugada), mejor que en el resto de la partida (${fmt(othersAcc)}%).`,
        score: st.accuracy,
        evidence: goodMoves.slice(0, 5).map((m) => ({ gameId: m.gameId, ply: m.ply })),
      });
    }
  }

  // 2) Reloj
  const pctP = timeManagement.pctErrorsUnderPressure ?? 0;
  const lossCount = all.losses;
  const pressureByRate = timeManagement.errorRateLowClock != null && timeManagement.errorRateNormal != null &&
    lowMoves.length >= 5 && timeManagement.errorRateLowClock >= 2 * timeManagement.errorRateNormal + 5;
  const pressureProblem = (errorsPressure.length >= T.minErrorsUnderPressure && (pctP >= T.pctErrorsUnderPressure || pressureByRate)) ||
    timeoutLosses >= 2 || (timeoutLosses >= 1 && lossCount >= 2 && timeoutLosses / lossCount >= 0.3 && errorsPressure.length >= 1);
  if (pressureProblem) {
    const bits = [];
    if (errorsAll.length) bits.push(`${r0(pctP)}% de tus errores (${errorsPressure.length} de ${errorsAll.length}) llegan con poco tiempo en el reloj`);
    if (timeManagement.errorRateLowClock != null && lowMoves.length >= 5) bits.push(`con menos de 20 s te equivocás en el ${r0(timeManagement.errorRateLowClock)}% de las jugadas, contra ${r0(timeManagement.errorRateNormal)}% con tiempo`);
    if (timeoutLosses) bits.push(`perdiste ${plural(timeoutLosses, 'partida', 'partidas')} por tiempo`);
    W({
      id: 'time_pressure',
      title: 'Manejo del reloj',
      detail: `${bits.join('; ')}.`.replace(/^./, (c) => c.toUpperCase()),
      severity: 20 + pctP * 0.6 + timeoutLosses * 8 + Math.min(errorsPressure.length, 10) * 2,
      evidence: evidenceOf(errorsPressure.length ? errorsPressure : tagged('time_pressure')),
      recommendation: 'Repartí tu tiempo: jugá rápido las jugadas de apertura que conocés y guardá al menos un tercio del reloj para el final. Probá ritmos con incremento (3+2, 10+5) y, con menos de 20 segundos, priorizá jugadas seguras y simples.',
      exerciseThemes: ['time_pressure', 'endgame'],
    });
  } else if (enoughGames && timeManagement.gamesWithClock >= 3 && timeoutLosses === 0 && pctP <= 10) {
    S({
      id: 'time_management', title: 'Buen manejo del reloj',
      detail: `Casi no cometés errores por apuro de tiempo${errorsAll.length ? ` (${r0(pctP)}% de tus errores)` : ''} y no perdiste partidas por tiempo.`,
      score: 75, evidence: [],
    });
  }

  // 3) Piezas colgadas y errores graves
  const hanging = tagged('hanging_piece');
  if (hanging.length >= 2 && hanging.length / nGames >= 0.25) {
    W({
      id: 'hanging_pieces', title: 'Piezas colgadas',
      detail: `Dejaste material sin defensa ${plural(hanging.length, 'vez', 'veces')} en ${nGames} partidas (${fmt(hanging.length / nGames)} por partida).`,
      severity: 30 + (hanging.length / nGames) * 50 + hanging.length * 3,
      evidence: evidenceOf(hanging),
      recommendation: 'Antes de soltar la pieza, hacé el chequeo de seguridad: ¿qué deja de defender esta jugada? ¿Qué puede capturar el rival? Mirá cada pieza tuya atacada y contá atacantes contra defensores.',
      exerciseThemes: ['blunder_fix'],
    });
  }
  const blunders = userMoves.filter((m) => m.classification === 'blunder');
  const bp100 = totalMoves ? (blunders.length / totalMoves) * 100 : 0;
  if (blunders.length >= 3 && bp100 >= 3) {
    W({
      id: 'blunder_rate', title: 'Errores graves frecuentes',
      detail: `Cometés ${fmt(bp100)} errores graves cada 100 jugadas (${blunders.length} en ${nGames} partidas).`,
      severity: 20 + bp100 * 5,
      evidence: evidenceOf(blunders),
      recommendation: 'Bajá la cantidad de errores graves con una rutina fija antes de cada jugada: ¿qué amenaza el rival? ¿Mi jugada deja algo colgado? Jugá algunas partidas de ritmo más lento para instalar el hábito.',
      exerciseThemes: ['blunder_fix'],
    });
  } else if (enoughGames && totalMoves >= 60 && bp100 <= 1) {
    S({ id: 'few_blunders', title: 'Juego sólido', detail: `Casi no cometés errores graves: ${fmt(bp100)} cada 100 jugadas.`, score: 85 - bp100 * 10, evidence: [] });
  }

  // 4) Táctica
  const missedT = [...tagged('missed_tactic'), ...tagged('missed_capture')];
  const foundT = tagged('found_tactic');
  if (missedT.length >= 2 && missedT.length / nGames >= 0.3) {
    W({
      id: 'missed_tactics', title: 'Tácticas que se te escapan',
      detail: `En ${plural(missedT.length, 'ocasión', 'ocasiones')} había una jugada que ganaba material y no la viste${foundT.length ? ` (sí encontraste ${foundT.length})` : ''}.`,
      severity: 25 + (missedT.length / nGames) * 40 + missedT.length * 3,
      evidence: evidenceOf(missedT),
      recommendation: 'Después de cada jugada del rival preguntate: ¿qué dejó sin defensa? ¿Tengo algún jaque o captura que gane algo? Resolvé ejercicios tácticos todos los días, empezando por las posiciones de tus partidas.',
      exerciseThemes: ['missed_tactic', 'missed_capture'],
    });
  } else if (enoughGames && foundT.length >= 3 && foundT.length / (foundT.length + missedT.length) >= 0.6) {
    S({ id: 'tactical_eye', title: 'Buen ojo táctico', detail: `Encontraste ${foundT.length} jugadas tácticas únicas en tus partidas.`, score: 60 + foundT.length * 5, evidence: evidenceOf(foundT) });
  }
  const missedM = tagged('missed_mate');
  if (missedM.length >= 2 || (missedM.length >= 1 && missedM.length / nGames >= 0.2)) {
    W({
      id: 'missed_mates', title: 'Mates que no viste',
      detail: `Tuviste mate y no lo jugaste ${plural(missedM.length, 'vez', 'veces')}.`,
      severity: 40 + missedM.length * 10,
      evidence: evidenceOf(missedM),
      recommendation: 'Cuando el rey rival tiene pocas casillas, revisá TODOS los jaques antes de jugar otra cosa. Practicá patrones de mate (pasillo, Dh7, mate de la coz) con los ejercicios de tus partidas.',
      exerciseThemes: ['missed_mate'],
    });
  }
  const foundM = tagged('found_mate');
  const allowedM = tagged('allowed_mate');
  if (allowedM.length >= 2) {
    W({
      id: 'king_safety', title: 'Seguridad del rey',
      detail: `Dejaste a tu rey expuesto a un mate ${plural(allowedM.length, 'vez', 'veces')}.`,
      severity: 40 + allowedM.length * 10,
      evidence: evidenceOf(allowedM),
      recommendation: 'Antes de cada jugada mirá los jaques que tiene el rival. Dale "aire" a tu rey (una casilla de escape) y no saques los defensores del enroque sin motivo.',
      exerciseThemes: ['blunder_fix'],
    });
  }

  // 5) Conversión de ventajas
  const advGames = games.filter((g) => Math.max(...userWinCurve(g)) >= 75);
  const advWins = advGames.filter((g) => g.result === 'win');
  const thrown = advGames.filter((g) => g.result !== 'win');
  if (advGames.length >= 3 && thrown.length >= 2 && advWins.length / advGames.length < 0.6) {
    const ev = thrown.flatMap((g) => g.moves.filter((m) => m.isUser && m.tags.includes('threw_advantage')).map((m) => ({ ...m, gameId: g.id })));
    W({
      id: 'conversion', title: 'Te cuesta ganar las partidas ganadas',
      detail: `Llegaste a una posición ganadora en ${advGames.length} partidas pero ganaste solo ${advWins.length}.`,
      severity: 30 + (1 - advWins.length / advGames.length) * 50,
      evidence: ev.length ? evidenceOf(ev) : thrown.slice(0, 5).map((g) => ({ gameId: g.id, ply: g.moves.length })),
      recommendation: 'Con ventaja, simplificá: cambiá piezas (no peones), eliminá el contrajuego del rival antes de atacar y no te apures. Si vas ganando material, buscá cambiar damas.',
      exerciseThemes: ['endgame', 'blunder_fix'],
    });
  } else if (enoughGames && advGames.length >= 3 && advWins.length / advGames.length >= 0.8) {
    S({
      id: 'converts_advantages', title: 'Convertís tus ventajas',
      detail: `Ganaste ${advWins.length} de las ${advGames.length} partidas en las que llegaste a una posición ganadora.`,
      score: (advWins.length / advGames.length) * 100,
      evidence: advWins.slice(-5).map((g) => ({ gameId: g.id, ply: g.moves[g.moves.length - 1].ply })),
    });
  }

  // 6) Aperturas por color
  for (const o of openings) {
    if (o.games < T.minOpeningGames) continue;
    const og = o.gameIds.map((id) => gameOf.get(id));
    const ev = og.map((g) => {
      const early = g.moves.filter((m) => m.isUser && m.ply <= 30).sort((a, b) => (b.cpLoss ?? 0) - (a.cpLoss ?? 0))[0];
      return { gameId: g.id, ply: early?.ply ?? 1 };
    });
    const label = `${o.name} con ${COLOR_ES[o.color]}`;
    if (o.score < T.badOpeningScore) {
      W({
        id: `opening_${o.eco || 'x'}_${o.color}`, title: label,
        detail: `Con ${COLOR_ES[o.color]} en la ${o.name} sacaste ${r0(o.score)}% de los puntos (${o.wins} ganadas, ${o.draws} tablas, ${o.losses} perdidas en ${o.games} partidas).`,
        severity: 25 + (T.badOpeningScore - o.score) * 0.8 + o.games * 2,
        evidence: ev,
        recommendation: `Revisá las primeras 12 jugadas de tus partidas en la ${o.name} y anotá dónde te sale la posición incómoda. Aprendé el plan típico de esa estructura o probá una alternativa más simple con ${COLOR_ES[o.color]}.`,
        exerciseThemes: ['opening'],
      });
    } else if (o.score >= T.goodOpeningScore) {
      S({
        id: `opening_${o.eco || 'x'}_${o.color}`, title: `${label}: tu arma`,
        detail: `En la ${o.name} con ${COLOR_ES[o.color]} sacaste ${r0(o.score)}% de los puntos en ${o.games} partidas.`,
        score: o.score, evidence: ev,
      });
    }
  }

  // 7) Asimetría de color
  if (byColor.white?.games >= 3 && byColor.black?.games >= 3) {
    const diff = byColor.white.score - byColor.black.score;
    if (Math.abs(diff) >= T.colorGap) {
      const weak = diff > 0 ? 'black' : 'white';
      const strong = diff > 0 ? 'white' : 'black';
      const wGames = games.filter((g) => g.userColor === weak && g.result === 'loss');
      W({
        id: `color_${weak}`, title: `Rendimiento con ${COLOR_ES[weak]}`,
        detail: `Con ${COLOR_ES[weak]} sacás ${r0(byColor[weak].score)}% de los puntos y con ${COLOR_ES[strong]} ${r0(byColor[strong].score)}%.`,
        severity: 20 + Math.abs(diff) * 0.6,
        evidence: wGames.slice(-5).map((g) => ({ gameId: g.id, ply: 1 })),
        recommendation: `Elegí un sistema sólido con ${COLOR_ES[weak]} y quedate con él varias semanas para conocer sus planes. Revisá tus derrotas con ${COLOR_ES[weak]} buscando el momento en que la posición se torció.`,
        exerciseThemes: ['opening', 'blunder_fix'],
      });
      if (byColor[strong].score >= 55) {
        S({
          id: `color_${strong}`, title: `Fuerte con ${COLOR_ES[strong]}`,
          detail: `Con ${COLOR_ES[strong]} sacás ${r0(byColor[strong].score)}% de los puntos (${byColor[strong].games} partidas).`,
          score: byColor[strong].score, evidence: [],
        });
      }
    }
  }

  // 8) Tendencia de precisión
  const accSeries = games.map((g) => g.summary?.accuracy).filter((x) => typeof x === 'number');
  let trend = null;
  if (accSeries.length >= T.minGamesTrend) {
    const half = Math.floor(accSeries.length / 2);
    const first = mean(accSeries.slice(0, half));
    const last = mean(accSeries.slice(accSeries.length - half));
    trend = { firstHalf: r1(first), secondHalf: r1(last), delta: r1(last - first) };
    if (last - first >= 4) {
      S({ id: 'improving', title: 'Estás mejorando', detail: `Tu precisión media pasó de ${fmt(first)}% a ${fmt(last)}% en tus partidas más recientes.`, score: 60 + (last - first) * 3, evidence: [] });
    } else if (first - last >= 5) {
      W({
        id: 'declining', title: 'Tu precisión viene bajando',
        detail: `Tu precisión media bajó de ${fmt(first)}% a ${fmt(last)}% en tus partidas más recientes.`,
        severity: 25 + (first - last) * 2, evidence: [],
        recommendation: 'Puede ser cansancio o tilt: jugá menos partidas seguidas, descansá después de dos derrotas y repasá cada partida antes de jugar la siguiente.',
        exerciseThemes: ['blunder_fix'],
      });
    }
  }

  // 9) Jugadas apuradas, errores tempranos
  const rushed = tagged('rushed');
  if (rushed.length >= 3 && rushed.length / nGames >= 0.25) {
    W({
      id: 'rushed', title: 'Jugadas apuradas',
      detail: `${plural(rushed.length, 'error importante', 'errores importantes')} los jugaste en menos de 2 segundos teniendo tiempo de sobra.`,
      severity: 30 + rushed.length * 4,
      evidence: evidenceOf(rushed),
      recommendation: 'Cuando la posición cambia (capturas, jaques, amenazas), frená 10 segundos aunque el reloj sobre. Jugar rápido solo conviene en posiciones tranquilas que ya conocés.',
      exerciseThemes: ['blunder_fix'],
    });
  }
  const openingErr = tagged('opening_mistake');
  if (openingErr.length >= 3 && openingErr.length / nGames >= 0.3 && !weaknesses.some((w) => w.id === 'phase_opening')) {
    W({
      id: 'opening_mistakes', title: 'Errores tempranos',
      detail: `Cometiste ${plural(openingErr.length, 'error', 'errores')} en las primeras 10 jugadas.`,
      severity: 25 + openingErr.length * 4,
      evidence: evidenceOf(openingErr),
      recommendation: 'Respetá los principios de apertura (desarrollo, centro, enroque) y repasá las primeras jugadas de tus partidas con los ejercicios de apertura.',
      exerciseThemes: ['opening'],
    });
  }

  // 10) Otras virtudes
  const comebacks = games.filter((g) => g.gameTags.includes('comeback'));
  const defenses = tagged('good_defense');
  if (comebacks.length >= 2 || defenses.length >= 3) {
    S({
      id: 'resilience', title: 'Defensa tenaz',
      detail: `${comebacks.length ? `Remontaste ${plural(comebacks.length, 'partida', 'partidas')} que estaban perdidas` : 'Encontrás jugadas precisas cuando la posición se complica'}${defenses.length ? ` y encontraste ${plural(defenses.length, 'defensa única', 'defensas únicas')}` : ''}.`,
      score: 55 + comebacks.length * 8 + defenses.length * 4,
      evidence: evidenceOf(defenses).concat(comebacks.slice(-3).map((g) => ({ gameId: g.id, ply: g.moves.length }))).slice(0, 5),
    });
  }
  const clean = games.filter((g) => g.gameTags.includes('clean_game'));
  if (enoughGames && clean.length >= 2 && clean.length / nGames >= 0.3) {
    S({ id: 'clean_games', title: 'Partidas limpias', detail: `${clean.length} de tus ${nGames} partidas fueron sin errores graves.`, score: 50 + (clean.length / nGames) * 50, evidence: clean.slice(-5).map((g) => ({ gameId: g.id, ply: 1 })) });
  }
  const punished = tagged('punished_error');
  const oppErrors = games.flatMap((g) => g.moves.filter((m) => !m.isUser && ['blunder', 'mistake'].includes(m.classification))).length;
  if (punished.length >= 3 && oppErrors && punished.length / oppErrors >= 0.5) {
    S({ id: 'punishes_errors', title: 'Castigás los errores', detail: `Aprovechaste ${punished.length} de los ${oppErrors} errores de tus rivales.`, score: (punished.length / oppErrors) * 100, evidence: evidenceOf(punished) });
  }
  if (enoughGames && foundM.length >= 2) {
    S({ id: 'sees_mates', title: 'Ves los mates', detail: `Encontraste ${plural(foundM.length, 'mate', 'mates')} en tus partidas.`, score: 60 + foundM.length * 5, evidence: evidenceOf(foundM) });
  }
  if (enoughGames && overview.avgAccuracy != null && overview.avgOpponentAccuracy != null && overview.avgAccuracy - overview.avgOpponentAccuracy >= 5) {
    S({ id: 'more_accurate', title: 'Más preciso que tus rivales', detail: `Tu precisión media (${fmt(overview.avgAccuracy)}%) supera la de tus rivales (${fmt(overview.avgOpponentAccuracy)}%).`, score: 60 + (overview.avgAccuracy - overview.avgOpponentAccuracy) * 2, evidence: [] });
  }

  weaknesses.sort((a, b) => b.severity - a.severity);
  strengths.sort((a, b) => b.score - a.score);

  // --- Plan de entrenamiento ---
  const trainingPlan = [];
  const usedThemes = new Set();
  for (const w of weaknesses) {
    if (trainingPlan.length >= 5) break;
    const theme = w.exerciseThemes.find((t) => !usedThemes.has(t)) || w.exerciseThemes[0];
    if (usedThemes.has(theme) && trainingPlan.length >= 3) continue;
    usedThemes.add(theme);
    trainingPlan.push({
      priority: trainingPlan.length + 1,
      focus: w.title,
      text: `${w.recommendation} Tenés ejercicios de "${THEME_ES[theme] || theme}" armados con tus propias posiciones.`,
      exerciseTheme: theme,
      weaknessId: w.id,
    });
  }
  const GENERIC = [
    { focus: 'Táctica diaria', exerciseTheme: 'missed_tactic', text: 'Resolvé 10 ejercicios tácticos por día. La táctica es lo que más puntos da en tu nivel.' },
    { focus: 'Finales básicos', exerciseTheme: 'endgame', text: 'Practicá finales de rey y peón y de torres: son la base para convertir ventajas.' },
    { focus: 'Chequeo de seguridad', exerciseTheme: 'blunder_fix', text: 'Antes de cada jugada, revisá qué puede capturar el rival. Repetí los ejercicios de tus propios errores.' },
  ];
  for (const g of GENERIC) {
    if (trainingPlan.length >= 3) break;
    if (usedThemes.has(g.exerciseTheme)) continue;
    usedThemes.add(g.exerciseTheme);
    trainingPlan.push({ priority: trainingPlan.length + 1, ...g });
  }

  const profile = {
    username: uname,
    generatedAt: new Date().toISOString(),
    gamesAnalyzed: nGames,
    overview,
    phases,
    motifs,
    timeManagement,
    openings,
    accuracyTrend: trend,
    strengths,
    weaknesses,
    trainingPlan,
  };
  profile.message = templateProfileLetter(profile);
  return profile;
}

export const THEME_ES = {
  missed_tactic: 'táctica',
  missed_mate: 'mates',
  missed_capture: 'material gratis',
  blunder_fix: 'corregí tus errores',
  endgame: 'finales',
  opening: 'apertura',
  time_pressure: 'decisiones con poco reloj',
};
