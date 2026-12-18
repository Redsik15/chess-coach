import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { Engine, parseInfo } from '../src/engine/stockfish.js';

const engine = new Engine();
after(() => engine.quit());

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

test('parseInfo lee cp, mate, multipv y pv', () => {
  const a = parseInfo('info depth 12 seldepth 18 multipv 2 score cp -35 nodes 1000 nps 1 pv e7e5 g1f3');
  assert.deepEqual({ ...a }, { multipv: 2, depth: 12, scoreCp: -35, mate: null, pvUci: ['e7e5', 'g1f3'] });
  const b = parseInfo('info depth 5 multipv 1 score mate 2 pv a1a8');
  assert.equal(b.mate, 2);
  assert.ok(b.scoreCp > 9000);
  assert.equal(parseInfo('info depth 5 score cp 10 lowerbound pv e2e4'), null);
  assert.equal(parseInfo('info string NNUE enabled'), null);
});

test('posición inicial: bestmove legal y multipv 2', async () => {
  const r = await engine.analyse(START, { depth: 10, multiPv: 2 });
  const legal = new Chess(START).moves({ verbose: true }).map((m) => m.from + m.to);
  assert.ok(legal.includes(r.bestMove), `bestmove ilegal: ${r.bestMove}`);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].pvUci[0], r.bestMove);
  assert.ok(Math.abs(r.lines[0].scoreCp) < 150);
});

test('detecta mate en 1', async () => {
  const fen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  const r = await engine.analyse(fen, { depth: 10 });
  assert.equal(r.bestMove, 'a1a8');
  assert.equal(r.lines[0].mate, 1);
  assert.ok(r.lines[0].scoreCp > 9000);
});

test('posición de jaque mate y ahogado sin consultar al motor', async () => {
  const mated = 'r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4';
  const r = await engine.analyse(mated);
  assert.equal(r.bestMove, null);
  assert.equal(r.lines[0].mate, 0);
  assert.ok(r.lines[0].scoreCp <= -9000);
  const stalemate = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
  const s = await engine.analyse(stalemate);
  assert.equal(s.bestMove, null);
  assert.equal(s.lines[0].scoreCp, 0);
});

test('llamadas concurrentes se encolan y cada una recibe su resultado', async () => {
  const fens = [
    START,
    '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
    'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1',
  ];
  const results = await Promise.all(fens.map((f, i) => engine.analyse(f, { depth: 8, multiPv: (i % 2) + 1 })));
  results.forEach((r, i) => {
    const legal = new Chess(fens[i]).moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion || ''));
    assert.ok(legal.includes(r.bestMove), `resultado ${i} no corresponde a su posición`);
  });
  assert.equal(results[1].bestMove, 'a1a8');
  assert.equal(results[3].bestMove, 'a1a8');
});
