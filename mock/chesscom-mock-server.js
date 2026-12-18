#!/usr/bin/env node
// Servidor que imita la API pública de chess.com a partir de los fixtures de mock/fixtures/<usuario>/.
//
//   GET  /pub/player/:user                    perfil
//   GET  /pub/player/:user/stats              ratings
//   GET  /pub/player/:user/games/archives     { archives: [URLs absolutas de ESTE servidor] }
//   GET  /pub/player/:user/games/:y/:m        { games: [RawGame] }
//   GET  /pub/player/:user/games              partidas diarias EN CURSO (sin resultado)
//   POST /mock/finish-live-game[?user=x]      "termina" la siguiente partida en vivo pendiente
//   GET  /mock/reset                          vuelve al estado inicial de los fixtures
//
// Uso: node mock/chesscom-mock-server.js   (puerto MOCK_PORT o 3001)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURES = path.join(HERE, 'fixtures');

const pad = (n) => String(n).padStart(2, '0');
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

/** Carga todos los fixtures en memoria: Map<usuarioMinúsculas, UserData>. */
function loadFixtures(fixturesDir) {
  const users = new Map();
  if (!fs.existsSync(fixturesDir)) return users;
  for (const entry of fs.readdirSync(fixturesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(fixturesDir, entry.name);
    const months = new Map(); // 'YYYY/MM' → games[]
    for (const f of fs.readdirSync(dir)) {
      const m = /^(\d{4})-(\d{2})\.json$/.exec(f);
      if (m) months.set(`${m[1]}/${m[2]}`, readJson(path.join(dir, f), { games: [] }).games || []);
    }
    const profile = readJson(path.join(dir, 'profile.json'), null) || { username: entry.name, '@id': null };
    users.set(entry.name.toLowerCase(), {
      username: profile.username || entry.name,
      profile,
      stats: readJson(path.join(dir, 'stats.json'), {}),
      months,
      pending: readJson(path.join(dir, 'pending-live.json'), { games: [] }).games || [],
    });
  }
  return users;
}

function ongoingDailyGame(base, user) {
  const opp = 'daily_rival_22';
  return {
    url: 'https://www.chess.com/game/daily/700000001',
    move_by: Math.floor(Date.now() / 1000) + 86400,
    time_control: '1/86400',
    last_activity: Math.floor(Date.now() / 1000) - 3600,
    rated: true,
    turn: 'white',
    fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
    start_time: Math.floor(Date.now() / 1000) - 3 * 86400,
    time_class: 'daily',
    rules: 'chess',
    white: `${base}/pub/player/${user.username.toLowerCase()}`,
    black: `${base}/pub/player/${opp}`,
  };
}

export function createMockApp({ fixturesDir = DEFAULT_FIXTURES, getBaseUrl = () => '' } = {}) {
  let users = loadFixtures(fixturesDir);
  const app = express();
  app.use(express.json());

  const userOf = (req, res) => {
    const u = users.get(String(req.params.user || '').toLowerCase());
    if (!u) {
      res.status(404).json({ code: 0, message: `User "${req.params.user}" not found.` });
      return null;
    }
    return u;
  };
  const base = (req) => getBaseUrl() || `${req.protocol}://${req.get('host')}`;

  app.get('/pub/player/:user', (req, res) => {
    const u = userOf(req, res);
    if (u) res.json(u.profile);
  });

  app.get('/pub/player/:user/stats', (req, res) => {
    const u = userOf(req, res);
    if (u) res.json(u.stats);
  });

  app.get('/pub/player/:user/games/archives', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const keys = [...u.months.keys()].filter((k) => u.months.get(k).length).sort();
    res.json({ archives: keys.map((k) => `${base(req)}/pub/player/${u.username.toLowerCase()}/games/${k}`) });
  });

  app.get('/pub/player/:user/games/:y/:m', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const key = `${req.params.y}/${pad(Number(req.params.m))}`;
    res.json({ games: u.months.get(key) || [] });
  });

  app.get('/pub/player/:user/games', (req, res) => {
    const u = userOf(req, res);
    if (u) res.json({ games: [ongoingDailyGame(base(req), u)] });
  });

  // --- control del simulador
  app.post('/mock/finish-live-game', (req, res) => {
    const name = String(req.query.user || req.body?.user || 'demo_player').toLowerCase();
    const u = users.get(name);
    if (!u) return res.status(404).json({ error: `Usuario ${name} sin fixtures` });
    if (!u.pending.length) return res.status(409).json({ error: 'No quedan partidas en vivo pendientes. Usá GET /mock/reset.' });
    const game = structuredClone(u.pending.shift());
    const now = Math.floor(Date.now() / 1000);
    game.end_time = now;
    const d = new Date(now * 1000);
    const key = `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}`;
    const ymd = `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`;
    const hms = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    game.pgn = game.pgn
      .replace(/\[EndDate "[^"]*"\]/, `[EndDate "${ymd}"]`)
      .replace(/\[EndTime "[^"]*"\]/, `[EndTime "${hms}"]`);
    if (!u.months.has(key)) u.months.set(key, []);
    u.months.get(key).push(game);
    res.json({ game, remaining: u.pending.length });
  });

  const reset = (req, res) => {
    users = loadFixtures(fixturesDir);
    res.json({ ok: true, users: [...users.keys()] });
  };
  app.get('/mock/reset', reset);
  app.post('/mock/reset', reset);

  app.use((req, res) => res.status(404).json({ code: 0, message: 'Not found' }));
  return app;
}

/** Arranca el servidor simulado. → { url, close() } */
export function startMockServer({ port = 0, fixturesDir = DEFAULT_FIXTURES, host = '127.0.0.1' } = {}) {
  let url = '';
  const app = createMockApp({ fixturesDir, getBaseUrl: () => url });
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      url = `http://${host}:${server.address().port}`;
      resolve({
        url,
        server,
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
    server.on('error', reject);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.MOCK_PORT || 3001);
  startMockServer({ port }).then(({ url }) => {
    console.log(`Servidor simulado de chess.com en ${url}`);
    console.log(`  Probá: ${url}/pub/player/demo_player/games/archives`);
    console.log(`  Simular fin de partida en vivo: curl -X POST ${url}/mock/finish-live-game`);
    console.log(`  Usalo con: CHESSCOM_BASE_URL=${url} npm start`);
  });
}
