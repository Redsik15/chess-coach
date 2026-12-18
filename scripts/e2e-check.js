// Prueba integral: mock de chess.com → Scout → Analyst → Coach → Trainer → Watcher.
// Verifica que el entrenador detecte las debilidades sembradas en los datos de ejemplo
// y que el vigilante solo informe partidas TERMINADAS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockServer } from '../mock/chesscom-mock-server.js';

const mock = await startMockServer({ port: 0 });
process.env.CHESSCOM_BASE_URL = mock.url;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-'));
process.env.ENGINE_DEPTH = process.env.ENGINE_DEPTH || '10';
const { startServer } = await import('../src/server.js');
const app = await startServer({ port: 0, intervalSec: 1 });
const api = (p, opts = {}) => fetch(app.url + p, { headers: { 'content-type': 'application/json' }, ...opts }).then(r => r.json());
const ok = (cond, msg) => { console.log(`${cond ? '✅' : '❌'} ${msg}`); if (!cond) process.exitCode = 1; };

const t0 = Date.now();
await api('/api/user', { method: 'POST', body: JSON.stringify({ username: 'demo_player' }) });
await api('/api/sync', { method: 'POST', body: JSON.stringify({ months: 2, limit: 50 }) });
while ((await api('/api/state')).job?.status === 'running') await new Promise(r => setTimeout(r, 1000));
console.log(`Sync en ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const games = await api('/api/games');
ok(games.length === 30, `30 partidas analizadas (${games.length})`);
const p = await api('/api/profile');
console.log('\nDEBILIDADES:'); p.weaknesses.forEach(w => console.log(`  [${w.severity}] ${w.id}: ${w.title}`));
console.log('VIRTUDES:'); p.strengths.forEach(s => console.log(`  [${s.score}] ${s.id}: ${s.title}`));
console.log('FASES:', JSON.stringify(p.phases));
const wIds = p.weaknesses.map(w => w.id).join(' ');
ok(/phase_endgame|endgame/.test(wIds), 'detecta debilidad en finales');
ok(/time_pressure/.test(wIds), 'detecta problemas con poco reloj');
ok(p.weaknesses.some(w => /opening_B\d\d_black|color_black/.test(w.id) || /Sicilian|Siciliana/i.test(w.title + w.detail)), 'detecta la Siciliana con negras');
ok(p.strengths.some(s => /phase_opening/.test(s.id)), 'reconoce la apertura como virtud');
ok(typeof p.message === 'string' && p.message.length > 100, 'carta del entrenador');

const ex = await api('/api/exercises');
ok(ex.length >= 20, `ejercicios generados (${ex.length}; únicos ${ex.filter(e => e.uniqueSolution).length}, abiertos ${ex.filter(e => e.uniqueSolution === false).length})`);
const open = ex.find(e => e.uniqueSolution === false);
if (open) {
  const { Chess } = await import('chess.js');
  const c = new Chess(open.fen);
  // Una jugada floja cualquiera (la jugada que hiciste en la partida) debe ser rechazada por el motor.
  const played = c.move(open.playedSan); const playedUci = played.from + played.to + (played.promotion || '');
  const r1 = await api(`/api/exercises/${open.id}/attempt`, { method: 'POST', body: JSON.stringify({ moves: [playedUci] }) });
  ok(r1.correct === false && /no alcanza/.test(r1.feedback), `ejercicio abierto rechaza tu error original: "${r1.feedback.slice(0, 90)}…"`);
}
console.log('Temas:', [...new Set(ex.map(e => e.theme))].join(', '));
const e0 = ex[0];
const good = await api(`/api/exercises/${e0.id}/attempt`, { method: 'POST', body: JSON.stringify({ moves: [e0.solutionUci[0]] }) });
ok(good.correct, `intento correcto aceptado: "${good.feedback}"`);

const g = await api(`/api/games/${games[0].id}`);
ok(g.report?.keyMoments?.length > 0, `informe de partida: "${g.report.headline}"`);
console.log('  Momento clave:', g.report.keyMoments[0].text);

// Vigilante: activar, simular partida diaria en curso (no debe analizar), terminar una en vivo.
await api('/api/watch', { method: 'POST', body: JSON.stringify({ enabled: true }) });
await new Promise(r => setTimeout(r, 2500));
const before = (await api('/api/games')).length;
ok(before === 30, 'al activar el vigilante no re-analiza partidas viejas ni la diaria en curso');
await fetch(mock.url + '/mock/finish-live-game', { method: 'POST' });
const t1 = Date.now();
let after = before;
while (after === before && Date.now() - t1 < 90000) { await new Promise(r => setTimeout(r, 1000)); after = (await api('/api/games')).length; }
ok(after === before + 1, `partida terminada detectada y analizada en ${((Date.now() - t1) / 1000).toFixed(0)} s`);

await app.close(); await mock.close();
process.exit();
