import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Orchestrator, mergeExercises } from '../src/agents/orchestrator.js';

export class MemStore {
  constructor() { this.analyses = new Map(); this.profile = null; this.exercises = []; this.settings = {}; this.seen = new Set(); this.user = null; }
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

export const rawGame = (n) => ({
  uuid: `g${n}`, url: `https://www.chess.com/game/live/${n}`, end_time: 1765000000 + n, rules: 'chess', pgn: '1. e4 e5',
  white: { username: 'me', result: 'win', rating: 1200 }, black: { username: `rival${n}`, result: 'resigned', rating: 1180 },
});

export function fakeDeps(calls = { analyzed: [] }, { delayMs = 0 } = {}) {
  return {
    async analyzeGame(raw, username, { engine, onProgress }) {
      assert.ok(engine, 'recibe el motor');
      calls.analyzed.push(raw.uuid);
      for (let i = 1; i <= 3; i++) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        onProgress?.({ done: i, total: 3 });
      }
      return {
        id: raw.uuid, url: raw.url, endTime: raw.end_time * 1000, username, userColor: 'white', result: 'win',
        opponent: { username: raw.black.username, rating: 1180 }, opening: { eco: 'C50', name: 'Italian Game' },
        moves: [{ ply: 1, isUser: true, san: 'e4', classification: 'best' }], summary: { accuracy: 88, counts: { blunder: 0 } },
      };
    },
    tagMove: () => ['converted'],
    buildGameReport: (a) => ({ gameId: a.id, headline: `Ganaste a ${a.opponent.username}`, summary: 'Bien', keyMoments: [], strengths: [], improvements: [], tips: [] }),
    narrateGame: async () => 'Texto del entrenador',
    buildProfile: (analyses, { username }) => ({ username, gamesAnalyzed: analyses.length, strengths: [], weaknesses: [] }),
    narrateProfile: async (p) => `Carta para ${p.username}`,
    buildExercises: (analyses) => analyses.map((a) => ({ id: `${a.id}-1`, gameId: a.id, srs: { box: 0, dueAt: 0, attempts: 0, solved: 0 } })),
  };
}

const engine = { init: async () => {}, analyse: async () => ({}) };
const scoutWith = (games) => ({ calls: 0, async getRecentGames() { this.calls++; return games; } });

test('sync analiza solo partidas nuevas, arma perfil y ejercicios, marca vistas', async () => {
  const store = new MemStore();
  const calls = { analyzed: [] };
  const games = [rawGame(1), rawGame(2)];
  const orch = new Orchestrator({ scout: scoutWith(games), store, engine, deps: fakeDeps(calls) });
  const progress = [];
  orch.on('progress', (p) => progress.push(p));
  const r1 = await orch.sync('me', { months: 1, limit: 10 });
  assert.equal(r1.analyzed, 2);
  assert.deepEqual(calls.analyzed.sort(), ['g1', 'g2']);
  assert.equal(store.profile.gamesAnalyzed, 2);
  assert.equal(store.profile.message, 'Carta para me');
  assert.equal(store.exercises.length, 2);
  assert.ok(store.seen.has('g1') && store.seen.has(games[1].url));
  assert.deepEqual(store.getAnalysis('g1').moves[0].tags, ['converted'], 'anota motivos con tagMove');
  assert.ok(progress.some((p) => /posición/.test(p.message)), 'progreso por posición');
  assert.ok(progress.every((p) => p.jobId === r1.jobId));
  assert.equal(progress.at(-1).percent, 100);

  games.push(rawGame(3));
  calls.analyzed.length = 0;
  const r2 = await orch.sync('me', { months: 1, limit: 10 });
  assert.equal(r2.analyzed, 1);
  assert.deepEqual(calls.analyzed, ['g3']);
  assert.equal(store.exercises.length, 3);
});

test('merge de ejercicios conserva el progreso srs', async () => {
  const store = new MemStore();
  const orch = new Orchestrator({ scout: scoutWith([rawGame(1)]), store, engine, deps: fakeDeps() });
  await orch.sync('me');
  store.exercises[0].srs = { box: 3, dueAt: 123, attempts: 4, solved: 3 };
  store.exercises.push({ id: 'old-practiced', srs: { box: 1, attempts: 2, solved: 1 } });
  store.exercises.push({ id: 'old-unused', srs: { box: 0, attempts: 0, solved: 0 } });
  await orch.sync('me');
  const byId = Object.fromEntries(store.exercises.map((e) => [e.id, e]));
  assert.deepEqual(byId['g1-1'].srs, { box: 3, dueAt: 123, attempts: 4, solved: 3 });
  assert.ok(byId['old-practiced'], 'conserva los practicados');
  assert.ok(!byId['old-unused'], 'descarta los viejos sin uso');
  assert.equal(mergeExercises([], [{ id: 'x' }]).length, 1);
});

test('un solo trabajo a la vez: la segunda llamada devuelve el mismo jobId', async () => {
  const store = new MemStore();
  const scout = scoutWith([rawGame(1), rawGame(2)]);
  const orch = new Orchestrator({ scout, store, engine, deps: fakeDeps({ analyzed: [] }, { delayMs: 5 }) });
  const a = orch.startSync('me');
  const b = orch.startSync('me');
  assert.equal(a.jobId, b.jobId);
  assert.equal(b.alreadyRunning, true);
  assert.equal(orch.getJob().status, 'running');
  await a.promise;
  assert.equal(scout.calls, 1);
  assert.equal(orch.getJob().status, 'done');
  const c = orch.startSync('me');
  assert.notEqual(c.jobId, a.jobId);
  await c.promise;
});

test('un error en una partida no frena el trabajo', async () => {
  const store = new MemStore();
  const deps = fakeDeps();
  const orig = deps.analyzeGame;
  deps.analyzeGame = async (raw, ...rest) => { if (raw.uuid === 'g1') throw new Error('PGN roto'); return orig(raw, ...rest); };
  const orch = new Orchestrator({ scout: scoutWith([rawGame(1), rawGame(2)]), store, engine, deps });
  const errors = [];
  orch.on('error', (e) => errors.push(e));
  const r = await orch.sync('me');
  assert.equal(r.analyzed, 1);
  assert.equal(r.failed, 1);
  assert.match(errors[0].message, /PGN roto/);
});

test('onGameFinished analiza, guarda informe y emite analysis-ready', async () => {
  const store = new MemStore();
  const watcher = new EventEmitter();
  watcher.username = 'me';
  const orch = new Orchestrator({ scout: scoutWith([]), store, engine, watcher, deps: fakeDeps() });
  const ready = new Promise((resolve) => orch.once('analysis-ready', resolve));
  watcher.emit('game-finished', rawGame(9));
  const evt = await ready;
  assert.equal(evt.gameId, 'g9');
  assert.equal(evt.headline, 'Ganaste a rival9');
  assert.equal(evt.report.narrative, 'Texto del entrenador');
  assert.ok(store.hasAnalysis('g9'));
  assert.ok(store.seen.has('g9'));
  assert.equal(store.profile.gamesAnalyzed, 1);
  const got = await orch.getGame('g9');
  assert.equal(got.report.headline, 'Ganaste a rival9');
  assert.equal(got.analysis.report, undefined, 'el informe va aparte');
});

test('getGame calcula el informe al vuelo si no estaba guardado', async () => {
  const store = new MemStore();
  const orch = new Orchestrator({ scout: scoutWith([rawGame(1)]), store, engine, deps: fakeDeps() });
  await orch.sync('me');
  const got = await orch.getGame('g1');
  assert.equal(got.report.gameId, 'g1');
  assert.equal(await orch.getGame('nope'), null);
});
