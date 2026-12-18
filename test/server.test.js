import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../src/server.js';

class MemStore {
  constructor(dir) { this.dir = dir; this.analyses = new Map(); this.profile = null; this.exercises = []; this.settings = {}; this.seen = new Set(); this.user = null; }
  setUser(u) { this.user = u; }
  getAnalysis(id) { return this.analyses.get(id) || null; }
  saveAnalysis(a) { this.analyses.set(a.id, structuredClone(a)); return a; }
  hasAnalysis(id) { return this.analyses.has(id); }
  listAnalyses() { return [...this.analyses.values()].sort((a, b) => b.endTime - a.endTime); }
  getProfile() { return this.profile; }
  saveProfile(p) { this.profile = p; return p; }
  getExercises() { return structuredClone(this.exercises); }
  saveExercises(l) { this.exercises = structuredClone(l); return l; }
  updateExercise(ex) { const i = this.exercises.findIndex((e) => e.id === ex.id); if (i >= 0) this.exercises[i] = ex; else this.exercises.push(ex); return ex; }
  getSettings() { return { username: this.user, watch: false, ...this.settings }; }
  saveSettings(s) { this.settings = s; return s; }
  getSeenGameIds() { return [...this.seen]; }
  addSeenGameIds(ids) { ids.forEach((i) => this.seen.add(i)); return [...this.seen]; }
}

const rawGame = (n) => ({
  uuid: `g${n}`, url: `https://www.chess.com/game/live/${n}`, end_time: Math.floor(Date.now() / 1000) - 100 + n, rules: 'chess', pgn: '1. e4 e5',
  white: { username: 'demo_player', result: 'win', rating: 1200 }, black: { username: `rival${n}`, result: 'resigned', rating: 1180 },
});

const deps = {
  async analyzeGame(raw, username, { onProgress }) {
    await new Promise((r) => setTimeout(r, 30));
    onProgress?.({ done: 1, total: 1 });
    return {
      id: raw.uuid, url: raw.url, endTime: raw.end_time * 1000, username, userColor: 'white', result: 'win', timeClass: 'blitz',
      opponent: { username: raw.black.username, rating: 1180 }, opening: { eco: 'C50', name: 'Italian Game' },
      moves: [{ ply: 1, isUser: true, san: 'e4' }], summary: { accuracy: 90, opponentAccuracy: 70, counts: { blunder: 0, mistake: 1 } },
    };
  },
  buildGameReport: (a) => ({ gameId: a.id, headline: `Ganaste a ${a.opponent.username}`, keyMoments: [] }),
  narrateGame: async () => 'texto',
  buildProfile: (as, { username }) => ({ username, gamesAnalyzed: as.length }),
  narrateProfile: async () => 'carta',
  buildExercises: (as) => as.map((a) => ({ id: `${a.id}-1`, gameId: a.id, fen: 'x', srs: { box: 0, dueAt: new Date(0).toISOString(), attempts: 0, solved: 0 } })),
  checkAttempt: (ex, moves) => (moves[0] === 'e2e4' ? { correct: true, done: true, feedback: '¡Bien!' } : { correct: false, done: true, feedback: 'No' }),
  scheduleNext: (ex, solved) => ({ ...ex, srs: { ...ex.srs, attempts: ex.srs.attempts + 1, solved: ex.srs.solved + (solved ? 1 : 0), box: solved ? 1 : 0, dueAt: new Date(Date.now() + 864e5).toISOString() } }),
};

let tmp, app, server, base, store, scout, mock, mockUrl;
const games = [rawGame(1), rawGame(2)];

async function api(method, p, body) {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text(), ct };
}

/** Abre el SSE y junta eventos. */
function openSse() {
  const events = [];
  const waiters = [];
  const req = http.get(base + '/api/events');
  req.on('response', (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (ev) {
          const e = { event: ev, data: data ? JSON.parse(data) : null };
          events.push(e);
          for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); }
        }
      }
    });
  });
  return {
    events, close: () => req.destroy(),
    waitFor: (pred, ms = 3000) => {
      const found = events.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('timeout esperando evento SSE')), ms).unref();
      });
    },
  };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-server-'));
  store = new MemStore(tmp);
  // Servidor "mock" mínimo para el endpoint de demo.
  mock = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/mock/finish-live-game') {
      games.push(rawGame(50));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, game: 'g50' }));
    } else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise((r) => mock.listen(0, r));
  mockUrl = `http://127.0.0.1:${mock.address().port}`;
  scout = {
    async getProfile(u) { if (u === 'nadie_aqui') { const e = new Error('404'); e.status = 404; throw e; } return { username: u, name: 'Demo' }; },
    async getRecentGames() { return games.filter((g) => g.uuid !== 'g50'); },
    async getMonth() { return games; },
    async getOngoingDailyGames() { return [{ white: 'https://x/pub/player/demo_player', black: 'https://x/pub/player/ana', fen: 'secret' }]; },
  };
  app = createApp({ scout, store, engine: { init: async () => {} }, deps, demo: true, mockUrl, dataDir: tmp, intervalSec: 3600, heartbeatMs: 50 });
  await app.ready;
  server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await app.shutdown();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await new Promise((r) => mock.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('estado inicial, estáticos y vendor', async () => {
  const s = await api('GET', '/api/state');
  assert.equal(s.status, 200);
  assert.equal(s.body.username, null);
  assert.equal(s.body.demo, true);
  const v = await fetch(base + '/vendor/chess.js');
  assert.equal(v.status, 200);
  assert.match(v.headers.get('content-type'), /javascript/);
  assert.match(await v.text(), /class Chess/);
  const idx = await fetch(base + '/');
  assert.ok([200, 404].includes(idx.status));
});

test('validación de entradas con errores JSON en español', async () => {
  assert.equal((await api('POST', '/api/sync', {})).status, 400, 'sin usuario');
  const bad = await api('POST', '/api/user', { username: 'a b' });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Usuario inválido/);
  const nf = await api('POST', '/api/user', { username: 'nadie_aqui' });
  assert.equal(nf.status, 404);
  assert.match(nf.body.error, /No encontré/);
  const badJson = await api('POST', '/api/user', '{nope');
  assert.equal(badJson.status, 400);
  assert.match(badJson.body.error, /JSON/);
  assert.equal((await api('GET', '/api/nada')).status, 404);
});

test('flujo: usuario → sync (con SSE) → partidas, perfil, ejercicios', async () => {
  const sse = openSse();
  const u = await api('POST', '/api/user', { username: 'demo_player' });
  assert.equal(u.status, 200);
  assert.equal(u.body.username, 'demo_player');
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'last-user.json'), 'utf8')).username, 'demo_player');

  assert.equal((await api('POST', '/api/sync', { months: 99 })).status, 400);
  const s = await api('POST', '/api/sync', { months: 1, limit: 10 });
  assert.equal(s.status, 202);
  assert.ok(s.body.jobId);
  const again = await api('POST', '/api/sync', { months: 1, limit: 10 });
  assert.equal(again.body.jobId, s.body.jobId, 'un trabajo a la vez');
  await sse.waitFor((e) => e.event === 'job-done');
  assert.ok(sse.events.some((e) => e.event === 'progress' && e.data.jobId === s.body.jobId));

  const list = await api('GET', '/api/games');
  assert.equal(list.body.length, 2);
  assert.equal(list.body[0].accuracy, 90);
  const g = await api('GET', '/api/games/g1');
  assert.equal(g.body.analysis.id, 'g1');
  assert.equal(g.body.report.headline, 'Ganaste a rival1');
  assert.equal((await api('GET', '/api/games/zzz')).status, 404);

  const p = await api('GET', '/api/profile');
  assert.equal(p.body.message, 'carta');

  const ex = await api('GET', '/api/exercises?due=1');
  assert.equal(ex.body.length, 2);
  assert.equal((await api('POST', '/api/exercises/g1-1/attempt', { moves: ['zz'] })).status, 400);
  const at = await api('POST', '/api/exercises/g1-1/attempt', { moves: ['e2e4'] });
  assert.equal(at.body.correct, true);
  assert.equal(at.body.srs.attempts, 1);
  const due = await api('GET', '/api/exercises?due=1');
  assert.equal(due.body.length, 1, 'el resuelto ya no está pendiente');
  const st = await api('GET', '/api/state');
  assert.equal(st.body.gamesAnalyzed, 2);
  assert.equal(st.body.exercisesDue, 1);
  sse.close();
});

test('vigilancia + demo: solo avisa al terminar la partida', async () => {
  const sse = openSse();
  assert.equal((await api('POST', '/api/watch', { enabled: 'si' })).status, 400);
  const w = await api('POST', '/api/watch', { enabled: true });
  assert.equal(w.body.watching, true);
  const ongoing = await sse.waitFor((e) => e.event === 'ongoing');
  assert.deepEqual(ongoing.data, { count: 1, opponents: ['ana'] }, 'solo cantidad y rivales, nada de la posición');
  assert.equal(store.settings.watch, true);
  // Ninguna partida vieja dispara un informe.
  await app.watcher.checkOnce();
  assert.ok(!sse.events.some((e) => e.event === 'analysis-ready'));

  const fin = await api('POST', '/api/demo/finish-live-game');
  assert.equal(fin.status, 200);
  const ready = await sse.waitFor((e) => e.event === 'analysis-ready');
  assert.equal(ready.data.gameId, 'g50');
  assert.equal(ready.data.headline, 'Ganaste a rival50');
  await sse.waitFor((e) => e.event === 'watch-status');
  const off = await api('POST', '/api/watch', { enabled: false });
  assert.equal(off.body.watching, false);
  sse.close();
});

test('cambiar de usuario no arrastra el último informe del anterior', async () => {
  const before = await api('GET', '/api/state');
  assert.ok(before.body.lastReady, 'hay un informe del usuario anterior');
  const u = await api('POST', '/api/user', { username: 'otro_jugador' });
  assert.equal(u.status, 200);
  const st = await api('GET', '/api/state');
  assert.equal(st.body.username, 'otro_jugador');
  assert.equal(st.body.lastReady, null);
  assert.deepEqual(st.body.ongoing, { count: 0, opponents: [] });
  await api('POST', '/api/user', { username: 'demo_player' });
});

test('heartbeat del SSE', async () => {
  const chunks = [];
  await new Promise((resolve) => {
    const req = http.get(base + '/api/events', (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => { chunks.push(c); if (chunks.join('').includes(': ping')) { req.destroy(); resolve(); } });
    });
  });
  assert.match(chunks.join(''), /: ping/);
});

test('restaura usuario y vigilancia al arrancar', async () => {
  const app2 = createApp({ scout, store, engine: {}, deps, dataDir: tmp, intervalSec: 3600 });
  store.settings = { username: 'demo_player', watch: true };
  await app2.ready;
  assert.equal(app2.appState.username, 'demo_player');
  assert.equal(app2.watcher.status().running, true);
  await app2.shutdown();
});
