import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Engine } from '../src/engine/stockfish.js';
import { analyzeGame, openingNameFromUrl, parseClock, parseTimeControl } from '../src/agents/analyst.js';

const engine = new Engine();
after(() => engine.quit());
const DEPTH = 10;

function fmtClock(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(1).padStart(4, '0');
  return `${h}:${String(m).padStart(2, '0')}:${sec}`;
}

/** Arma una RawGame estilo chess.com con PGN, headers y %clk. spent[i] = segundos usados en la jugada i. */
function makeRawGame({ sans, white, black, result, tc, base, inc = 0, spent, ecoUrl, eco, timeClass, uuid, termination }) {
  const c = new Chess();
  const clocks = { w: base, b: base };
  let movetext = '';
  sans.forEach((san, i) => {
    const mv = c.move(san);
    const used = spent ? spent(i) : 3;
    clocks[mv.color] = clocks[mv.color] - used + inc;
    const num = Math.floor(i / 2) + 1;
    movetext += mv.color === 'w' ? `${num}. ${mv.san} ` : `${num}... ${mv.san} `;
    movetext += `{[%clk ${fmtClock(clocks[mv.color])}]} `;
  });
  const pgnResult = white.result === 'win' ? '1-0' : black.result === 'win' ? '0-1' : '1/2-1/2';
  const pgn = [
    '[Event "Live Chess"]', '[Site "Chess.com"]', '[Date "2026.11.20"]', '[Round "-"]',
    `[White "${white.username}"]`, `[Black "${black.username}"]`, `[Result "${pgnResult}"]`,
    '[CurrentPosition "x"]', '[Timezone "UTC"]', `[ECO "${eco}"]`, `[ECOUrl "${ecoUrl}"]`,
    `[WhiteElo "${white.rating}"]`, `[BlackElo "${black.rating}"]`, `[TimeControl "${tc}"]`,
    `[Termination "${termination}"]`, '[StartTime "18:00:00"]', '[EndDate "2026.11.20"]',
    '', `${movetext}${pgnResult}`, '',
  ].join('\n');
  return {
    url: `https://www.chess.com/game/live/${uuid}`, pgn, time_control: tc, end_time: 1763661600,
    rated: true, uuid, fen: c.fen(), time_class: timeClass, rules: 'chess',
    white, black, eco: ecoUrl,
  };
}

// Usuario con blancas: cuelga la dama en la jugada 8 (8.Qg4?? Bxg4).
const BLUNDER_SANS = 'e4 e5 Nf3 Nc6 Bc4 d6 Nc3 Nf6 d3 Be7 O-O O-O Nh4 a6 Qg4 Bxg4 Nf5 Bxf5 exf5 Nd4 Be3 Nxf5 Bg5 h6 Bxf6 Bxf6 Nd5 c6 Nxf6+ Qxf6 Rae1 Rae8 c3 Nh4 g3 Nf3+ Kg2 Nxe1+ Rxe1'.split(' ');

test('utilidades de parseo', () => {
  assert.equal(parseClock('[%clk 0:09:57.3]'), 597.3);
  assert.equal(parseClock('[%clk 1:00:00]'), 3600);
  assert.equal(parseClock('sin reloj'), null);
  assert.deepEqual(parseTimeControl('180+2'), { base: 180, inc: 2 });
  assert.deepEqual(parseTimeControl('600'), { base: 600, inc: 0 });
  assert.equal(parseTimeControl('1/86400'), null);
  assert.equal(openingNameFromUrl('https://www.chess.com/openings/Italian-Game-Two-Knights-Defense-4.d3'), 'Italian Game Two Knights Defense');
  assert.equal(openingNameFromUrl('https://www.chess.com/openings/Philidor-Defense...3.Bc4'), 'Philidor Defense');
});

test('partida con blancas: detecta la dama colgada', async () => {
  const raw = makeRawGame({
    sans: BLUNDER_SANS,
    white: { username: 'Demo_Player', rating: 1200, result: 'resigned' },
    black: { username: 'rival1', rating: 1250, result: 'win' },
    tc: '600', base: 600, timeClass: 'rapid', uuid: 'game-white-1', eco: 'C50',
    ecoUrl: 'https://www.chess.com/openings/Italian-Game-Paris-Defense...5.d3',
    termination: 'rival1 won by resignation',
    spent: (i) => (i === 14 ? 1.5 : 5 + (i % 3)),
  });
  const progress = [];
  const a = await analyzeGame(raw, 'demo_player', { engine, depth: DEPTH, onProgress: (p) => progress.push(p) });

  assert.equal(a.id, 'game-white-1');
  assert.equal(a.userColor, 'white');
  assert.equal(a.username, 'Demo_Player');
  assert.equal(a.userRating, 1200);
  assert.deepEqual(a.opponent, { username: 'rival1', rating: 1250 });
  assert.equal(a.result, 'loss');
  assert.equal(a.resultDetail, 'resigned');
  assert.equal(a.endTime, 1763661600000);
  assert.deepEqual(a.opening, { eco: 'C50', name: 'Italian Game Paris Defense' });
  assert.equal(a.moves.length, BLUNDER_SANS.length);
  assert.equal(progress.length, BLUNDER_SANS.length + 1);
  assert.deepEqual(progress.at(-1), { done: BLUNDER_SANS.length + 1, total: BLUNDER_SANS.length + 1 });

  // Relojes: base 600, sin incremento
  const m1 = a.moves[0];
  assert.equal(m1.clockSec, 595);
  assert.equal(m1.timeSpentSec, 5);
  assert.equal(a.moves[1].clockSec, 594);
  const qg4 = a.moves[14];
  assert.equal(qg4.san, 'Qg4');
  assert.equal(qg4.timeSpentSec, 1.5);

  // El error grave
  assert.equal(qg4.ply, 15);
  assert.equal(qg4.moveNumber, 8);
  assert.equal(qg4.isUser, true);
  assert.equal(qg4.classification, 'blunder');
  assert.ok(qg4.cpLoss >= 500, `cpLoss ${qg4.cpLoss}`);
  assert.ok(qg4.winChanceLoss >= 30);
  assert.ok(qg4.evalAfter < -400, `evalAfter ${qg4.evalAfter}`);
  assert.notEqual(qg4.bestMoveSan, 'Qg4');
  assert.ok(qg4.bestLineSan.length >= 1 && qg4.bestLineSan.length <= 6);
  assert.equal(qg4.bestLineSan[0], qg4.bestMoveSan);
  assert.ok(qg4.secondBestCp != null, 'secondBestCp en jugada del usuario');
  // La respuesta del rival (Bxg4) es la mejor jugada
  assert.equal(a.moves[15].isUser, false);
  assert.equal(a.moves[15].bestMoveSan, 'Bxg4');
  assert.equal(a.moves[15].secondBestCp, null);

  for (const m of a.moves) {
    assert.ok(m.cpLoss >= 0 && m.cpLoss <= 1000);
    assert.ok(m.accuracy >= 0 && m.accuracy <= 100);
    assert.ok(['opening', 'middlegame', 'endgame'].includes(m.phase));
    assert.equal(typeof m.evalBefore, 'number');
  }
  for (let i = 1; i < a.moves.length; i++) assert.equal(a.moves[i].evalBefore, a.moves[i - 1].evalAfter);

  const s = a.summary;
  assert.ok(s.accuracy > 0 && s.accuracy < 100, `accuracy ${s.accuracy}`);
  assert.ok(s.opponentAccuracy > s.accuracy);
  assert.ok(s.counts.blunder >= 1);
  const userMoves = a.moves.filter((m) => m.isUser).length;
  assert.equal(Object.values(s.counts).reduce((x, y) => x + y, 0), userMoves);
  assert.ok(s.acplByPhase.opening != null);
  assert.equal(a.engineDepth, DEPTH);
  assert.ok(!Number.isNaN(Date.parse(a.analyzedAt)));
});

test('partida con negras (mate del pastor), diaria sin reloj', async () => {
  const sans = 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#'.split(' ');
  const raw = makeRawGame({
    sans,
    white: { username: 'Pastor', rating: 900, result: 'win' },
    black: { username: 'DEMO_PLAYER', rating: 1200, result: 'checkmated' },
    tc: '1/86400', base: 86400, timeClass: 'daily', uuid: 'game-black-1', eco: 'C23',
    ecoUrl: 'https://www.chess.com/openings/Bishops-Opening-2...Nc6-3.Qh5',
    termination: 'Pastor won by checkmate',
  });
  const a = await analyzeGame(raw, 'demo_player', { engine, depth: DEPTH });
  assert.equal(a.userColor, 'black');
  assert.equal(a.result, 'loss');
  assert.equal(a.resultDetail, 'checkmated');
  assert.equal(a.opening.name, 'Bishops Opening');
  assert.equal(a.moves.length, 7);
  assert.ok(a.moves.every((m) => m.clockSec === null && m.timeSpentSec === null));
  const nf6 = a.moves[5];
  assert.equal(nf6.san, 'Nf6');
  assert.equal(nf6.isUser, true);
  assert.equal(nf6.classification, 'blunder');
  assert.equal(nf6.cpLoss, 1000);
  const mate = a.moves[6];
  assert.equal(mate.isUser, false);
  assert.ok(mate.evalAfter >= 9000, 'mate desde blancas');
  assert.ok(['best', 'book'].includes(mate.classification));
  assert.equal(a.moves[0].classification, 'book');
  assert.ok(a.summary.accuracy > 0 && a.summary.accuracy <= 100);
  assert.equal(a.summary.acplByPhase.endgame, null);
  assert.equal(a.summary.accuracyByPhase.endgame, null);
});

test('rechaza un usuario que no jugó la partida', async () => {
  const raw = makeRawGame({
    sans: ['e4'], white: { username: 'a', rating: 1, result: 'win' }, black: { username: 'b', rating: 1, result: 'resigned' },
    tc: '600', base: 600, timeClass: 'rapid', uuid: 'x', eco: 'B00', ecoUrl: '', termination: '',
  });
  await assert.rejects(analyzeGame(raw, 'zzz', { engine, depth: 6 }), /no jugó/);
});
