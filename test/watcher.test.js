import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Watcher } from '../src/agents/watcher.js';

class FakeStore {
  constructor(seen = []) { this.seen = new Set(seen); }
  getSeenGameIds() { return [...this.seen]; }
  addSeenGameIds(ids) { ids.forEach((i) => this.seen.add(i)); return [...this.seen]; }
}

class FakeScout {
  constructor() { this.months = {}; this.ongoing = []; this.calls = []; this.failNext = 0; }
  key(y, m) { return `${y}-${m}`; }
  add(y, m, game) { (this.months[this.key(y, m)] ||= []).push(game); }
  async getMonth(user, y, m) {
    this.calls.push(this.key(y, m));
    if (this.failNext > 0) { this.failNext--; throw new Error('chess.com caído'); }
    const g = this.months[this.key(y, m)];
    if (!g) { const e = new Error('404'); e.status = 404; throw e; }
    return g;
  }
  async getOngoingDailyGames() { return this.ongoing; }
}

const game = (n, endSec = 1765000000 + n) => ({
  uuid: `g${n}`, url: `https://www.chess.com/game/live/${n}`, end_time: endSec, rules: 'chess', pgn: '1. e4 e5',
  white: { username: 'me', result: 'win' }, black: { username: `rival${n}`, result: 'resigned' },
});

const DEC_15 = Date.UTC(2026, 11, 15, 12);
const JAN_1 = Date.UTC(2027, 0, 1, 0, 5);

function collect(w) {
  const finished = [], ongoing = [], errors = [];
  w.on('game-finished', (g) => finished.push(g));
  w.on('ongoing', (o) => ongoing.push(o));
  w.on('error', (e) => errors.push(e));
  return { finished, ongoing, errors };
}

test('no dispara por partidas que ya existían al empezar', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  scout.add(2026, 11, game(2));
  const store = new FakeStore();
  const w = new Watcher({ scout, store, intervalSec: 3600, now: () => DEC_15 });
  const ev = collect(w);
  w.start('me');
  await w.checkOnce();
  await w.checkOnce();
  assert.equal(ev.finished.length, 0);
  assert.ok(store.seen.has('g1') && store.seen.has('g2'), 'persistió las conocidas');
  assert.equal(w.status().running, true);
  w.stop();
  assert.equal(w.status().running, false);
});

test('dispara exactamente una vez por una partida nueva terminada', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 3600, now: () => DEC_15 });
  const ev = collect(w);
  w.start('me');
  await w.checkOnce();
  scout.add(2026, 12, game(3));
  await w.checkOnce();
  await w.checkOnce();
  assert.equal(ev.finished.length, 1);
  assert.equal(ev.finished[0].uuid, 'g3');
  w.stop();
});

test('las partidas vistas persisten entre reinicios (no re-dispara)', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const store = new FakeStore();
  const w1 = new Watcher({ scout, store, intervalSec: 3600, now: () => DEC_15 });
  w1.start('me'); await w1.checkOnce(); w1.stop();
  const w2 = new Watcher({ scout, store, intervalSec: 3600, now: () => DEC_15 });
  const ev = collect(w2);
  w2.start('me'); await w2.checkOnce();
  scout.add(2026, 12, game(4));
  await w2.checkOnce();
  assert.deepEqual(ev.finished.map((g) => g.uuid), ['g4']);
  w2.stop();
});

test('nunca emite game-finished por partidas diarias en curso; solo cantidad y rivales', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 3600, now: () => DEC_15 });
  const ev = collect(w);
  w.start('me');
  await w.checkOnce();
  scout.ongoing = [
    { url: 'd1', fen: 'x', pgn: '1. e4', white: 'https://api.chess.com/pub/player/me', black: 'https://api.chess.com/pub/player/ana', turn: 'white' },
    { url: 'd2', fen: 'y', pgn: '1. d4', white: 'https://api.chess.com/pub/player/beto', black: 'https://api.chess.com/pub/player/me' },
  ];
  await w.checkOnce();
  assert.equal(ev.finished.length, 0);
  const last = ev.ongoing.at(-1);
  assert.deepEqual(last, { count: 2, opponents: ['ana', 'beto'] });
  assert.deepEqual(Object.keys(last).sort(), ['count', 'opponents'], 'sin evaluaciones ni jugadas');
  assert.equal(w.status().ongoingDaily, 2);
  w.stop();
});

test('cambio de mes: detecta la partida que terminó en el mes anterior', async () => {
  let now = Date.UTC(2026, 11, 31, 23, 50);
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 3600, now: () => now });
  const ev = collect(w);
  w.start('me');
  await w.checkOnce();
  // Termina a las 23:59 del 31/12, pero el siguiente chequeo es el 1/1 (archivo 2027/01 aún no existe).
  scout.add(2026, 12, game(5));
  now = JAN_1;
  await w.checkOnce();
  assert.deepEqual(ev.finished.map((g) => g.uuid), ['g5']);
  assert.ok(scout.calls.includes('2027-1') && scout.calls.includes('2026-12'));
  assert.equal(ev.errors.length, 0, 'un mes sin archivo (404) no es error');
  w.stop();
});

test('errores: emite error, aplica backoff y sigue vigilando', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 10, now: () => DEC_15 });
  const ev = collect(w);
  w.start('me');
  await w.checkOnce();
  scout.failNext = 1;
  await w.checkOnce();
  assert.equal(ev.errors.length, 1);
  assert.match(ev.errors[0].message, /caído/);
  assert.equal(w.failures, 1);
  assert.equal(w._nextDelayMs(), 20000, 'backoff exponencial');
  assert.ok(w._timer, 'sigue programado');
  scout.add(2026, 12, game(6));
  await w.checkOnce();
  assert.deepEqual(ev.finished.map((g) => g.uuid), ['g6']);
  assert.equal(w.failures, 0);
  w.stop();
  assert.equal(w._timer, null, 'stop() limpia el temporizador');
});

test('sin oyente de error no explota', async () => {
  const scout = new FakeScout();
  scout.failNext = 5;
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 10, now: () => DEC_15 });
  w.start('me');
  await w.checkOnce();
  assert.match(w.status().lastError, /caído/);
  w.stop();
});

test('los chequeos no se solapan', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  let inflight = 0, maxInflight = 0;
  const orig = scout.getMonth.bind(scout);
  scout.getMonth = async (...a) => {
    inflight++; maxInflight = Math.max(maxInflight, inflight);
    await new Promise((r) => setTimeout(r, 20));
    inflight--;
    return orig(...a);
  };
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 3600, now: () => DEC_15 });
  w.start('me');
  const p1 = w.checkOnce(), p2 = w.checkOnce();
  assert.equal(p1, p2);
  await Promise.all([p1, p2]);
  assert.equal(maxInflight, 1);
  w.stop();
});

test('el temporizador vuelve a consultar solo', async () => {
  const scout = new FakeScout();
  scout.add(2026, 12, game(1));
  const w = new Watcher({ scout, store: new FakeStore(), intervalSec: 0.02, now: () => DEC_15 });
  const ev = collect(w);
  w.start('me');
  await new Promise((r) => setTimeout(r, 30));
  scout.add(2026, 12, game(7));
  await new Promise((r) => setTimeout(r, 80));
  w.stop();
  assert.deepEqual(ev.finished.map((g) => g.uuid), ['g7']);
});
