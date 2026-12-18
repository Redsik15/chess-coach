// Partidas SINTÉTICAS con posiciones reales: las jugadas se juegan con chess.js (todas legales)
// y las evaluaciones del "motor" se cargan a mano para sembrar errores y virtudes concretos.
import { Chess } from 'chess.js';
import {
  winChance, moveAccuracy, gameAccuracy, classifyMove, detectPhase, MATE_CP,
} from '../../src/lib/evals.js';

const V = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const DAY = 24 * 3600 * 1000;
export const BASE_TIME = Date.UTC(2026, 10, 1, 18, 0, 0);

/** Guion de una partida: se juegan jugadas reales y se anotan evaluaciones desde el punto de vista del USUARIO. */
export class GameScript {
  constructor({ userColor = 'white', initialFen, startEval = 20 } = {}) {
    this.userColor = userColor;
    this.userSide = userColor === 'white' ? 'w' : 'b';
    this.chess = initialFen ? new Chess(initialFen) : new Chess();
    this.initialFen = this.chess.fen();
    this.startEval = startEval; // desde el usuario
    this.ue = startEval;
    this.plies = [];
  }

  get turnIsUser() {
    return this.chess.turn() === this.userSide;
  }

  /** opts: { ue, best, bestLine, secondBestCp (desde el que mueve), clockSec, spent } */
  play(san, opts = {}) {
    const fenBefore = this.chess.fen();
    const mv = this.chess.move(san);
    if (opts.ue != null) this.ue = opts.ue;
    this.plies.push({ san: mv.san, fenBefore, ue: this.ue, opts });
    return mv;
  }

  /** Juega n medias jugadas con una política determinista. */
  auto(n, policy = 'quiet', perPly = () => ({})) {
    for (let i = 0; i < n; i++) {
      if (this.chess.isGameOver()) break;
      const mv = pickMove(this.chess, policy, this.plies.length);
      this.play(mv.san, perPly(this.plies.length + 1, this.turnIsUser) || {});
    }
    return this;
  }

  /** Juega hasta que `pred()` sea verdadero (máx. maxPlies). */
  autoUntil(pred, policy = 'trade', maxPlies = 120, perPly = () => ({})) {
    for (let i = 0; i < maxPlies && !pred(); i++) {
      if (this.chess.isGameOver()) break;
      const mv = pickMove(this.chess, policy, this.plies.length);
      this.play(mv.san, perPly(this.plies.length + 1, this.turnIsUser) || {});
    }
    if (!pred()) throw new Error('autoUntil: condición no alcanzada');
    return this;
  }

  get ply() {
    return this.plies.length;
  }

  build(meta) {
    return buildSyntheticAnalysis({ ...meta, userColor: this.userColor, initialFen: this.initialFen, startEval: this.startEval, plies: this.plies });
  }
}

function staticGain(chess, m) {
  chess.move(m);
  const defended = chess.isAttacked(m.to, chess.turn());
  chess.undo();
  return V[m.captured] - (defended ? V[m.piece] : 0);
}

export function pickMove(chess, policy, salt) {
  const moves = chess.moves({ verbose: true }).sort((a, b) => a.san.localeCompare(b.san));
  const notOver = (m) => {
    chess.move(m);
    const over = chess.isGameOver();
    chess.undo();
    return !over;
  };
  // Recorre en orden rotado (determinista) y devuelve la primera jugada que cumpla `pred`.
  const firstFrom = (list, offset, pred) => {
    for (let k = 0; k < list.length; k++) {
      const m = list[(offset + k) % list.length];
      if (pred(m) && notOver(m)) return m;
    }
    return null;
  };
  if (policy === 'trade') {
    const caps = moves
      .filter((m) => m.captured)
      .map((m) => ({ m, g: staticGain(chess, m) }))
      .filter((x) => x.g >= 0)
      .sort((a, b) => b.g - a.g || V[b.m.captured] - V[a.m.captured] || a.m.san.localeCompare(b.m.san));
    const cap = caps.find((x) => notOver(x.m));
    if (cap) return cap.m;
    // Ofrecer cambios: llevar una pieza a una casilla donde el rival puede cambiarla en igualdad.
    const offer = firstFrom(moves, salt * 5 + 1, (m) => !m.captured && m.piece !== 'k' && m.piece !== 'p' && offersTrade(chess, m) && !leavesHanging(chess, m));
    if (offer) return offer;
  }
  // Jugadas "tranquilas" que no dejan nada en prise.
  return firstFrom(moves, salt * 7 + 3, (m) => !m.captured && !/[+#]/.test(m.san) && !leavesHanging(chess, m))
    || firstFrom(moves, salt * 7 + 3, () => true)
    || moves[0];
}

/** ¿Tras la jugada m, el rival tiene una captura que gana ≥ 2 puntos? */
export function leavesHanging(chess, m, min = 2) {
  chess.move(m);
  let worst = 0;
  for (const r of chess.moves({ verbose: true })) {
    if (!r.captured) continue;
    worst = Math.max(worst, staticGain(chess, r));
  }
  chess.undo();
  return worst >= min;
}

function offersTrade(chess, m) {
  chess.move(m);
  const ok = chess.moves({ verbose: true }).some((r) => r.captured && r.to === m.to && staticGain(chess, r) === 0);
  chess.undo();
  return ok;
}

/** Captura del rival que más gana tras la jugada (SAN) o null. */
export function bestReplyCapture(chess) {
  let best = null;
  for (const r of chess.moves({ verbose: true })) {
    if (!r.captured) continue;
    const g = staticGain(chess, r);
    if (!best || g > best.g) best = { g, san: r.san, piece: r.captured, to: r.to };
  }
  return best;
}

/**
 * Construye un GameAnalysis completo (contrato §2) a partir de jugadas y evaluaciones del usuario.
 */
export function buildSyntheticAnalysis({
  id, username = 'demo_player', userColor = 'white', userRating = 1200,
  opponent = { username: 'rival', rating: 1210 }, result, resultDetail,
  opening = { eco: 'C50', name: 'Italian Game' }, timeClass = 'blitz', timeControl = '300',
  endTime = BASE_TIME, rated = true, initialFen, startEval = 20, plies,
}) {
  const userSide = userColor === 'white' ? 'w' : 'b';
  const toWhite = (ue) => (userSide === 'w' ? ue : -ue);
  const base = Number(String(timeControl).split('+')[0]) || 300;
  const clock = { w: base, b: base };
  const chess = new Chess(initialFen);
  let prevWhite = toWhite(startEval);
  const moves = [];

  // Para la línea "del motor" por defecto: la continuación de la partida, cortada en la primera
  // jugada que NO fue la mejor (un motor no jugaría los errores sembrados).
  const deviates = plies.map((p, i) => {
    if (p.opts?.best) return true;
    const prevUe = i === 0 ? startEval : plies[i - 1].ue;
    return Math.abs(p.ue - prevUe) > 30 && isUserPly(i);
  });
  function isUserPly(i) {
    const first = new Chess(initialFen).turn();
    return ((i % 2 === 0) ? first : first === 'w' ? 'b' : 'w') === userSide;
  }
  const continuation = (i) => {
    const out = [plies[i].san];
    for (let j = i + 1; j < Math.min(plies.length, i + 6) && !deviates[j]; j++) out.push(plies[j].san);
    return out;
  };

  plies.forEach((p, i) => {
    const ply = i + 1;
    const color = chess.turn();
    const isUser = color === userSide;
    const sign = color === 'w' ? 1 : -1;
    const fenBefore = chess.fen();
    const moveNumber = chess.moveNumber();
    const o = p.opts || {};
    const evalBefore = prevWhite;
    const evalAfter = toWhite(p.ue);

    const played = chess.move(p.san);
    const fenAfter = chess.fen();
    chess.undo();

    // Mejor jugada: la indicada, o la jugada misma, o (si se perdió mucho) otra jugada legal cualquiera.
    let bestSan = o.best;
    const loss = sign * (evalBefore - evalAfter);
    if (!bestSan) {
      if (loss > 30) {
        const alt = chess.moves().filter((s) => s !== played.san).sort();
        bestSan = alt[0] || played.san;
      } else bestSan = played.san;
    }
    const probe = new Chess(fenBefore);
    const bestMv = probe.move(bestSan);
    const bestLineSan = o.bestLine
      || (bestMv.san === played.san ? continuation(i) : [bestMv.san]);
    const secondBestCp = o.secondBestCp !== undefined
      ? o.secondBestCp
      : isUser ? sign * evalBefore - 20 : null;

    const cpLoss = Math.max(0, Math.min(1000, sign * (evalBefore - evalAfter)));
    const winChanceBefore = winChance(sign * evalBefore);
    const winChanceAfter = winChance(sign * evalAfter);
    const winChanceLoss = Math.max(0, winChanceBefore - winChanceAfter);
    const uci = `${played.from}${played.to}${played.promotion || ''}`;
    const bestMoveUci = `${bestMv.from}${bestMv.to}${bestMv.promotion || ''}`;
    const classification = classifyMove({ winChanceLoss, isBest: uci === bestMoveUci, isBook: ply <= 8 && cpLoss <= 30 && uci === bestMoveUci });

    let clockSec;
    if (o.clockSec != null) clockSec = o.clockSec;
    else clockSec = Math.max(1, clock[color] - (o.spent ?? (isUser ? 6 : 5)));
    const timeSpentSec = Math.round((clock[color] - clockSec) * 10) / 10;
    clock[color] = clockSec;

    moves.push({
      ply, moveNumber, color, isUser, san: played.san, uci, fenBefore, fenAfter,
      evalBefore, evalAfter, bestMoveUci, bestMoveSan: bestMv.san, bestLineSan, secondBestCp,
      cpLoss, winChanceBefore, winChanceAfter, winChanceLoss,
      accuracy: moveAccuracy(winChanceLoss), classification,
      phase: detectPhase(fenBefore, ply), clockSec, timeSpentSec: Math.max(0, timeSpentSec),
    });
    chess.move(p.san);
    prevWhite = evalAfter;
  });

  const summarize = (ms) => {
    const counts = { book: 0, best: 0, excellent: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0 };
    for (const m of ms) counts[m.classification] += 1;
    return counts;
  };
  const user = moves.filter((m) => m.isUser);
  const opp = moves.filter((m) => !m.isUser);
  const byPhase = (fn) => Object.fromEntries(['opening', 'middlegame', 'endgame'].map((ph) => {
    const ms = user.filter((m) => m.phase === ph);
    return [ph, ms.length ? fn(ms) : null];
  }));

  return {
    id, url: `https://www.chess.com/game/live/${id}`, endTime, timeClass, timeControl, rated,
    username, userColor, userRating, opponent, result, resultDetail, opening,
    initialFen: new Chess(initialFen).fen(),
    moves,
    summary: {
      accuracy: gameAccuracy(user.map((m) => m.accuracy)),
      opponentAccuracy: gameAccuracy(opp.map((m) => m.accuracy)),
      counts: summarize(user), opponentCounts: summarize(opp),
      acplByPhase: byPhase((ms) => Math.round(ms.reduce((s, m) => s + m.cpLoss, 0) / ms.length)),
      accuracyByPhase: byPhase((ms) => gameAccuracy(ms.map((m) => m.accuracy))),
    },
    engineDepth: 12, analyzedAt: new Date(endTime + 60000).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Partidas concretas
// ---------------------------------------------------------------------------

const ITALIAN = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd3', 'd6', 'O-O', 'O-O', 'Re1', 'a6', 'Bb3', 'Ba7'];
const FRENCH_BLACK = ['e4', 'e6', 'd4', 'd5', 'Nc3', 'Nf6', 'e5', 'Nfd7', 'f4', 'c5', 'Nf3', 'Nc6', 'Be3', 'cxd4', 'Nxd4', 'Bc5'];
const QGD = ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Bg5', 'Be7', 'e3', 'O-O', 'Nf3', 'h6', 'Bh4', 'b6'];
const SICILIAN_BLACK = ['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'a6', 'Be3', 'e5', 'Nb3', 'Be6'];

const isEndgame = (s) => detectPhase(s.chess.fen(), s.ply + 1) === 'endgame';

/** Busca (jugando de a una jugada completa) una jugada del usuario que cuelgue una pieza y otra segura. */
function findHang(s) {
  for (let tries = 0; tries < 40; tries++) {
    if (s.turnIsUser) {
      const moves = s.chess.moves({ verbose: true }).filter((m) => !m.captured && !/[+#]/.test(m.san)).sort((a, b) => a.san.localeCompare(b.san));
      let hang = null;
      let safe = null;
      for (const m of moves) {
        s.chess.move(m);
        const cap = bestReplyCapture(s.chess);
        s.chess.undo();
        const g = cap?.g ?? 0;
        if (!hang && cap && g >= 3 && cap.piece !== 'p' && m.piece !== 'k') hang = { m, cap };
        if (!safe && g <= 0) safe = m;
      }
      if (hang && safe) return { hang, safe };
    }
    s.auto(1, 'trade');
  }
  throw new Error('findHang: no encontré una jugada que cuelgue una pieza');
}

/**
 * Partida con colapso en el final: apertura muy precisa, final con un error bajo apuro de tiempo
 * y luego una pieza colgada con 15 s en el reloj.
 */
export function makeEndgameCollapse({ id, userColor = 'white', opening, openingMoves, endTime, result = 'loss', resultDetail = 'resigned', salt = 0 }) {
  const s = new GameScript({ userColor, startEval: 25 });
  // Apertura: todas las jugadas del usuario son las mejores; el rival pierde algo de terreno.
  openingMoves.forEach((san, i) => s.play(san, { ue: 25 + (i % 4 === 3 ? 15 : 0) + Math.floor(i / 4) * 5, spent: 3 }));
  // Medio juego: algún desliz chico (imprecisión de 25-40 cp).
  let ue = s.ue;
  s.auto(4 + salt, 'quiet', (ply, user) => {
    if (user && ply % 6 === 1) { ue -= 35; return { ue, spent: 8 }; }
    return { ue, spent: 7 };
  });
  // Cambios hasta el final.
  s.autoUntil(() => isEndgame(s) && s.ply >= 30, 'trade', 160, () => ({ ue, spent: 4 }));
  // Unas jugadas de final con pequeñas pérdidas (técnica floja).
  s.auto(8, 'quiet', (ply, user) => {
    if (user) ue -= 25;
    return { ue, spent: 5 };
  });
  // Error de final con poco reloj (cpLoss 180).
  if (!s.turnIsUser) s.auto(1, 'trade', () => ({ ue }));
  const mv = pickMove(s.chess, 'quiet', s.ply);
  ue -= 180;
  s.play(mv.san, { ue, clockSec: 25 });
  s.auto(1, 'quiet', () => ({ ue }));
  // La pieza colgada.
  const { hang, safe } = findHang(s);
  const uePrev = s.ue;
  s.play(hang.m.san, { ue: uePrev - 400, best: safe.san, secondBestCp: null, clockSec: 15 });
  s.play(hang.cap.san, { ue: uePrev - 400 });
  const analysis = s.build({
    id, userColor, result, resultDetail, opening, endTime,
    opponent: { username: `rival_${id}`, rating: 1230 },
  });
  analysis.meta = { hangPly: s.ply - 1, hangPiece: hang.cap.piece, hangSquare: hang.cap.to, safeSan: safe.san };
  return analysis;
}

/** Victoria limpia: el rival se equivoca, el usuario castiga y convierte sin dejar escapar la ventaja. */
export function makeConvertedWin({ id, endTime, salt = 0 }) {
  const s = new GameScript({ userColor: 'white', startEval: 30 });
  QGD.forEach((san) => s.play(san, { ue: 30, spent: 3 }));
  s.auto(4 + (salt % 2) * 2, 'quiet', () => ({ ue: 40, spent: 5 }));
  // Error del rival.
  if (s.turnIsUser) s.auto(1, 'quiet', () => ({ ue: 40 }));
  const oppMv = pickMove(s.chess, 'quiet', s.ply);
  s.play(oppMv.san, { ue: 450 });
  // El usuario castiga (mejor jugada) y sigue preciso.
  s.auto(1, 'quiet', () => ({ ue: 480, spent: 10 }));
  s.auto(20, 'quiet', (ply, user) => ({ ue: 480 + Math.floor(ply / 4) * 20, spent: user ? 6 : 5 }));
  return s.build({
    id, result: 'win', resultDetail: 'resigned', endTime,
    opening: { eco: 'D53', name: "Queen's Gambit Declined" },
    opponent: { username: `rival_${id}`, rating: 1190 },
  });
}

/** Siciliana con negras: un error de medio juego (sin apuro de tiempo) y derrota. */
export function makeSicilianLoss({ id, endTime, salt = 0 }) {
  const s = new GameScript({ userColor: 'black', startEval: -20 });
  SICILIAN_BLACK.forEach((san, i) => s.play(san, { ue: -20 - Math.floor(i / 4) * 5, spent: 3 }));
  let ue = s.ue;
  s.auto(8 + salt, 'quiet', (ply, user) => {
    if (user && ply % 8 === 0) { ue -= 60; return { ue, spent: 15 }; }
    return { ue, spent: 10 };
  });
  if (!s.turnIsUser) s.auto(1, 'quiet', () => ({ ue }));
  const mv = pickMove(s.chess, 'quiet', s.ply);
  ue -= 260;
  s.play(mv.san, { ue, spent: 40 }); // error con reloj holgado
  s.auto(6, 'quiet', () => ({ ue: ue - 50, spent: 10 }));
  return s.build({
    id, userColor: 'black', result: 'loss', resultDetail: 'resigned', endTime,
    opening: { eco: 'B90', name: 'Sicilian Defense Najdorf Variation' },
    opponent: { username: `rival_${id}`, rating: 1250 },
  });
}

export const MATE_LINE = ['e4', 'e6', 'd4', 'd5', 'e5', 'c5', 'Nf3', 'Nc6', 'Bd3', 'Nh6', 'O-O', 'Nf5', 'c3', 'cxd4', 'cxd4', 'Bb4', 'Nc3', 'O-O', 'Ng5', 'a6', 'Qh5', 'b5'];

/** Mate en una perdido: tras ...b5 las blancas tienen Dxh7#, pero el usuario juega a3. */
export function makeMissedMate({ id = 'g-mate', endTime = BASE_TIME + 20 * DAY } = {}) {
  const s = new GameScript({ userColor: 'white', startEval: 25 });
  MATE_LINE.slice(0, 21).forEach((san) => s.play(san, { ue: 60, spent: 4 }));
  s.play('b5', { ue: MATE_CP - 10 }); // error grave del rival: permite el mate
  s.play('a3', { ue: 150, best: 'Qxh7#', bestLine: ['Qxh7#'], secondBestCp: 150, spent: 5 });
  const missPly = s.ply;
  s.play('g6', { ue: 150 });
  s.auto(10, 'quiet', () => ({ ue: 120 }));
  const a = s.build({
    id, result: 'draw', resultDetail: 'agreed', endTime,
    opening: { eco: 'C02', name: 'French Defense Advance Variation' },
    opponent: { username: 'rival_mate', rating: 1220 },
  });
  a.meta = { missPly };
  return a;
}

/** Mate en 2 perdido (con torres) desde una posición de final: sirve para soluciones de 3 medias jugadas. */
export const MATE2_FEN = '2r3k1/5ppp/8/8/8/8/3R1PPP/3R2K1 w - - 0 30';
export function makeMissedMate2({ id = 'g-mate2', endTime = BASE_TIME + 21 * DAY } = {}) {
  const s = new GameScript({ userColor: 'white', initialFen: MATE2_FEN, startEval: MATE_CP - 20 });
  s.play('h3', { ue: 500, best: 'Rd8+', bestLine: ['Rd8+', 'Rxd8', 'Rxd8#'], secondBestCp: 500, clockSec: 120 });
  s.play('Rc2', { ue: 500 });
  s.play('Kh2', { ue: 500 });
  const a = s.build({
    id, result: 'win', resultDetail: 'resigned', endTime,
    opening: { eco: 'A00', name: 'Endgame Study' }, timeControl: '600', timeClass: 'rapid',
  });
  a.meta = { missPly: 1 };
  return a;
}

/** Conjunto para el perfil: problemas sembrados en FINALES y con POCO RELOJ; aperturas muy precisas. */
export function makeProfileSet() {
  const t = (d) => BASE_TIME + d * DAY;
  return [
    makeEndgameCollapse({ id: 'g-end1', userColor: 'white', opening: { eco: 'C50', name: 'Italian Game' }, openingMoves: ITALIAN, endTime: t(1), resultDetail: 'timeout', salt: 0 }),
    makeSicilianLoss({ id: 'g-sic1', endTime: t(2), salt: 0 }),
    makeConvertedWin({ id: 'g-qgd1', endTime: t(3), salt: 0 }),
    makeEndgameCollapse({ id: 'g-end2', userColor: 'black', opening: { eco: 'C11', name: 'French Defense' }, openingMoves: FRENCH_BLACK, endTime: t(4), salt: 1 }),
    makeSicilianLoss({ id: 'g-sic2', endTime: t(5), salt: 1 }),
    makeConvertedWin({ id: 'g-qgd2', endTime: t(6), salt: 1 }),
    makeEndgameCollapse({ id: 'g-end3', userColor: 'white', opening: { eco: 'C50', name: 'Italian Game' }, openingMoves: ITALIAN, endTime: t(7), salt: 2 }),
    makeSicilianLoss({ id: 'g-sic3', endTime: t(8), salt: 2 }),
    makeConvertedWin({ id: 'g-qgd3', endTime: t(9), salt: 2 }),
    makeEndgameCollapse({ id: 'g-end4', userColor: 'black', opening: { eco: 'C11', name: 'French Defense' }, openingMoves: FRENCH_BLACK, endTime: t(10), resultDetail: 'timeout', salt: 3 }),
    makeMissedMate({ id: 'g-mate', endTime: t(11) }),
  ];
}
