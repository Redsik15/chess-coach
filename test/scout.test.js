import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Scout, ScoutError } from '../src/agents/scout.js';
import { startMockServer } from '../mock/chesscom-mock-server.js';

let mock;
let scout;
before(async () => {
  mock = await startMockServer({ port: 0 });
  scout = new Scout({ baseUrl: mock.url, backoffMs: 1 });
});
after(async () => {
  await mock.close();
});

test('getProfile y getStats (usuario sin distinguir mayúsculas)', async () => {
  const p = await scout.getProfile('Demo_Player');
  assert.equal(p.username, 'demo_player');
  const s = await scout.getStats('demo_player');
  assert.ok(s.chess_rapid?.last?.rating > 1000);
});

test('usuario inexistente → ScoutError 404 con mensaje en español', async () => {
  await assert.rejects(scout.getProfile('nadie_existe_123'), (err) => {
    assert.ok(err instanceof ScoutError);
    assert.equal(err.status, 404);
    assert.match(err.message, /No se encontró/);
    return true;
  });
});

test('listArchives re-basa sobre baseUrl y ordena cronológicamente', async () => {
  const fakeFetch = async (url) => {
    if (url.endsWith('/games/archives')) {
      return new Response(JSON.stringify({ archives: [
        'https://api.chess.com/pub/player/x/games/2026/11',
        'https://api.chess.com/pub/player/x/games/2025/12',
        'https://api.chess.com/pub/player/x/games/2026/02',
      ] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  const s = new Scout({ baseUrl: 'http://localhost:9999/', fetchImpl: fakeFetch });
  const list = await s.listArchives('x');
  assert.deepEqual(list, [
    'http://localhost:9999/pub/player/x/games/2025/12',
    'http://localhost:9999/pub/player/x/games/2026/02',
    'http://localhost:9999/pub/player/x/games/2026/11',
  ]);

  const real = await scout.listArchives('demo_player');
  assert.ok(real.length >= 1);
  for (const a of real) assert.ok(a.startsWith(mock.url + '/pub/player/demo_player/games/'), a);
});

test('getMonth devuelve partidas del mes', async () => {
  const archives = await scout.listArchives('demo_player');
  const m = /(\d{4})\/(\d{2})$/.exec(archives.at(-1));
  const games = await scout.getMonth('demo_player', Number(m[1]), Number(m[2]));
  assert.ok(games.length > 0);
  assert.ok(games.every((g) => g.pgn && g.end_time));
});

test('getRecentGames: más recientes primero, respeta limit y filtra rules/pgn', async () => {
  const games = await scout.getRecentGames('demo_player', { months: 3, limit: 50 });
  assert.ok(games.length >= 25);
  for (let i = 1; i < games.length; i++) assert.ok(games[i - 1].end_time >= games[i].end_time);
  const few = await scout.getRecentGames('demo_player', { months: 3, limit: 5 });
  assert.equal(few.length, 5);
  assert.equal(few[0].url, games[0].url);
  const oneMonth = await scout.getRecentGames('demo_player', { months: 1, limit: 100 });
  assert.ok(oneMonth.length < games.length);

  // filtro de variantes / partidas sin pgn
  const fakeFetch = async (url) => {
    const body = url.endsWith('/archives')
      ? { archives: ['https://api.chess.com/pub/player/x/games/2026/11'] }
      : { games: [
        { url: 'a', pgn: '1. e4', rules: 'chess', end_time: 10 },
        { url: 'b', pgn: '1. e4', rules: 'chess960', end_time: 30 },
        { url: 'c', rules: 'chess', end_time: 40 },
        { url: 'd', pgn: '1. d4', rules: 'chess', end_time: 20 },
      ] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const s = new Scout({ baseUrl: 'http://x', fetchImpl: fakeFetch });
  const out = await s.getRecentGames('x');
  assert.deepEqual(out.map((g) => g.url), ['d', 'a']);
});

test('getOngoingDailyGames no trae resultados', async () => {
  const games = await scout.getOngoingDailyGames('demo_player');
  assert.ok(Array.isArray(games));
  for (const g of games) {
    assert.equal(g.time_class, 'daily');
    assert.equal(g.pgn, undefined);
  }
});

test('reintenta en 429/5xx/errores de red y luego tiene éxito', async () => {
  let calls = 0;
  const seen = [];
  const fakeFetch = async (url, opts) => {
    calls++;
    seen.push(opts?.headers?.['User-Agent']);
    if (calls === 1) return new Response('busy', { status: 429 });
    if (calls === 2) throw new TypeError('fetch failed');
    if (calls === 3) return new Response('oops', { status: 503 });
    return new Response(JSON.stringify({ username: 'x' }), { status: 200 });
  };
  const s = new Scout({ baseUrl: 'http://x', fetchImpl: fakeFetch, backoffMs: 1, retries: 3 });
  const p = await s.getProfile('x');
  assert.equal(p.username, 'x');
  assert.equal(calls, 4);
  assert.ok(seen.every((ua) => ua === 'chess-coach/1.0'));
});

test('agota reintentos → ScoutError con status', async () => {
  let calls = 0;
  const s = new Scout({ baseUrl: 'http://x', backoffMs: 1, retries: 2, fetchImpl: async () => { calls++; return new Response('x', { status: 500 }); } });
  await assert.rejects(s.getStats('x'), (err) => err instanceof ScoutError && err.status === 500 && /chess\.com/.test(err.message));
  assert.equal(calls, 3);

  const s2 = new Scout({ baseUrl: 'http://x', backoffMs: 1, retries: 1, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(s2.getStats('x'), (err) => err instanceof ScoutError && err.status === null && /conectar/.test(err.message));
});

test('no reintenta en 404', async () => {
  let calls = 0;
  const s = new Scout({ baseUrl: 'http://x', backoffMs: 1, fetchImpl: async () => { calls++; return new Response('{}', { status: 404 }); } });
  await assert.rejects(s.getProfile('x'), (err) => err.status === 404);
  assert.equal(calls, 1);
});
