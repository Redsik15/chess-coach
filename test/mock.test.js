import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';
import { startMockServer } from '../mock/chesscom-mock-server.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mock', 'fixtures', 'demo_player');
const monthFiles = fs.readdirSync(FIX).filter((f) => /^\d{4}-\d{2}\.json$/.test(f));
const games = monthFiles.flatMap((f) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')).games);
const pending = JSON.parse(fs.readFileSync(path.join(FIX, 'pending-live.json'), 'utf8')).games;

test('fixtures: cantidad, formato y PGN válidos', () => {
  assert.ok(games.length >= 25, `hay ${games.length} partidas`);
  assert.ok(pending.length >= 2 && pending.length <= 3);
  const now = Date.now() / 1000;
  for (const g of [...games, ...pending]) {
    assert.match(g.url, /^https:\/\/www\.chess\.com\/game\/live\/\d+$/);
    assert.equal(g.rules, 'chess');
    assert.ok(['rapid', 'blitz'].includes(g.time_class));
    assert.ok(g.uuid && g.fen && g.eco.startsWith('https://www.chess.com/openings/'));
    assert.ok([g.white.username, g.black.username].includes('demo_player'));
    const c = new Chess();
    c.loadPgn(g.pgn);
    assert.equal(c.fen(), g.fen);
    const nMoves = c.history().length;
    const clocks = g.pgn.match(/\{\[%clk \d+:\d{2}:\d{2}(\.\d)?\]\}/g) || [];
    assert.equal(clocks.length, nMoves, 'un %clk por jugada');
    const h = c.getHeaders();
    for (const k of ['Event', 'Site', 'Date', 'White', 'Black', 'Result', 'ECO', 'ECOUrl', 'TimeControl', 'Termination', 'WhiteElo', 'BlackElo', 'Link', 'EndTime']) {
      assert.ok(h[k], `header ${k}`);
    }
    assert.equal(h.TimeControl, g.time_control);
    // códigos de resultado coherentes
    const res = [g.white.result, g.black.result];
    if (h.Result === '1-0') assert.equal(g.white.result, 'win');
    else if (h.Result === '0-1') assert.equal(g.black.result, 'win');
    else assert.equal(g.white.result, g.black.result);
    assert.ok(res.every((r) => ['win', 'checkmated', 'resigned', 'timeout', 'agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(r)));
  }
  for (const g of games) assert.ok(g.end_time < now, 'end_time en el pasado');
});

test('fixtures: mezcla de resultados, controles y aperturas', () => {
  const outcome = (g) => {
    const me = g.white.username === 'demo_player' ? g.white : g.black;
    if (me.result === 'win') return 'win';
    return g.white.result === 'win' || g.black.result === 'win' ? 'loss' : 'draw';
  };
  const outs = new Set(games.map(outcome));
  assert.ok(outs.has('win') && outs.has('loss') && outs.has('draw'));
  const reasons = new Set(games.flatMap((g) => [g.white.result, g.black.result]));
  for (const r of ['checkmated', 'resigned', 'timeout']) assert.ok(reasons.has(r), `falta ${r}`);
  const tcs = new Set(games.map((g) => g.time_control));
  assert.ok(tcs.has('600') && tcs.has('180+2'));
  const sicilianBlack = games.filter((g) => g.black.username === 'demo_player' && /Sicilian/.test(g.eco));
  assert.ok(sicilianBlack.length >= 4, 'la Siciliana con negras aparece seguido');
  const sicScore = sicilianBlack.reduce((s, g) => s + (outcome(g) === 'win' ? 1 : outcome(g) === 'draw' ? 0.5 : 0), 0) / sicilianBlack.length;
  assert.ok(sicScore < 0.4, `score en Siciliana ${sicScore}`);
});

let mock;
before(async () => { mock = await startMockServer({ port: 0 }); });
after(async () => { await mock.close(); });

const get = async (p, opts) => {
  const r = await fetch(mock.url + p, opts);
  return { status: r.status, body: await r.json() };
};

test('mock: rutas /pub', async () => {
  const p = await get('/pub/player/DEMO_PLAYER');
  assert.equal(p.status, 200);
  assert.equal(p.body.username, 'demo_player');
  const s = await get('/pub/player/demo_player/stats');
  assert.ok(s.body.chess_rapid);
  const a = await get('/pub/player/demo_player/games/archives');
  assert.ok(a.body.archives.length >= 1);
  assert.ok(a.body.archives.every((u) => u.startsWith(mock.url)));
  const m = await get(new URL(a.body.archives[0]).pathname);
  assert.ok(m.body.games.length > 0);
  const empty = await get('/pub/player/demo_player/games/1999/01');
  assert.deepEqual(empty.body.games, []);
  const ongoing = await get('/pub/player/demo_player/games');
  assert.equal(ongoing.body.games[0].time_class, 'daily');
  const nf = await get('/pub/player/no_existe');
  assert.equal(nf.status, 404);
  assert.ok(nf.body.message);
});

test('mock: finish-live-game y reset', async () => {
  await get('/mock/reset');
  const now = new Date();
  const cur = `/pub/player/demo_player/games/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const before = (await get(cur)).body.games.length;
  const fin = await get('/mock/finish-live-game', { method: 'POST' });
  assert.equal(fin.status, 200);
  assert.ok(Math.abs(fin.body.game.end_time - Date.now() / 1000) < 10);
  const after1 = (await get(cur)).body.games;
  assert.equal(after1.length, before + 1);
  assert.equal(after1.at(-1).url, fin.body.game.url);
  const archives = (await get('/pub/player/demo_player/games/archives')).body.archives;
  assert.ok(archives.some((u) => u.endsWith(cur.split('/games/')[1])));
  for (let i = 0; i < fin.body.remaining; i++) await get('/mock/finish-live-game', { method: 'POST' });
  const none = await get('/mock/finish-live-game', { method: 'POST' });
  assert.equal(none.status, 409);
  await get('/mock/reset');
  assert.equal((await get(cur)).body.games.length, before);
});
