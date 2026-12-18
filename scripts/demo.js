// Demo en un solo comando: servidor simulado de chess.com + la app con datos de ejemplo.
//   npm run demo
// Usuario: demo_player
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function main() {
  // 1) Fijamos las variables ANTES de importar cualquier módulo que lea config.js.
  const mockPort = Number(process.env.MOCK_PORT || 0) || await freePort();
  const mockUrl = `http://127.0.0.1:${mockPort}`;
  process.env.CHESSCOM_BASE_URL = mockUrl;
  process.env.DATA_DIR = process.env.DATA_DIR || path.join(root, 'data', 'demo');
  process.env.DEMO_MODE = '1';
  process.env.MOCK_URL = mockUrl;
  process.env.WATCH_INTERVAL_SEC = process.env.WATCH_INTERVAL_SEC || '5';
  process.env.ENGINE_DEPTH = process.env.ENGINE_DEPTH || '10';
  if (process.env.DEMO_RESET === '1') fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });

  // 2) Datos de ejemplo (si faltan, los generamos).
  const fixtures = path.join(root, 'mock', 'fixtures', 'demo_player');
  const hasFixtures = fs.existsSync(fixtures) && fs.readdirSync(fixtures).some((f) => /^\d{4}-\d{2}\.json$/.test(f));
  if (!hasFixtures) {
    console.log('⏳ Generando partidas de ejemplo (solo la primera vez, tarda un poco)…');
    const gen = await import('../mock/generate-sample-data.js');
    const fn = gen.generate || gen.generateSampleData || gen.default;
    if (typeof fn === 'function') await fn();
  }

  // 3) Servidor simulado de chess.com.
  const { startMockServer } = await import('../mock/chesscom-mock-server.js');
  const mock = await startMockServer({ port: mockPort });

  // 4) La app, apuntando al simulador.
  const { startServer } = await import('../src/server.js');
  const opts = {
    demo: true, mockUrl, chessComBaseUrl: mockUrl, dataDir: process.env.DATA_DIR,
    intervalSec: Number(process.env.WATCH_INTERVAL_SEC), engineDepth: Number(process.env.ENGINE_DEPTH),
  };
  let started;
  try {
    started = await startServer({ ...opts, port: Number(process.env.PORT || 3000) });
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err;
    started = await startServer({ ...opts, port: 0 }); // el 3000 está ocupado: usamos uno libre
  }
  const { url, close } = started;

  console.log(`
♞  Chess Coach — DEMO

   App:               ${url}
   chess.com simulado: ${mockUrl}
   Datos:             ${process.env.DATA_DIR}

   1. Abrí ${url} y escribí el usuario:  demo_player
   2. "Analizar mis partidas" → mirá la barra de progreso, después "Mi perfil", "Partidas" y "Entrenamiento".
   3. En "En vivo" activá "Vigilar mis partidas" y tocá "Simular fin de partida (demo)",
      o desde otra terminal:
        curl -X POST ${mockUrl}/mock/finish-live-game
      A los pocos segundos te llega el informe post-partida (nunca antes de que termine).

   Ctrl+C para salir.  (DEMO_RESET=1 npm run demo empieza de cero)
`);

  const bye = async () => {
    console.log('\nCerrando…');
    try { await close(); } catch { /* */ }
    try { await mock.close(); } catch { /* */ }
    process.exit(0);
  };
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
}

main().catch((err) => {
  console.error('No pude arrancar la demo:', err);
  process.exit(1);
});
