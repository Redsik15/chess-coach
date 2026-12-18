// Configuración central. Todo se puede cambiar con variables de entorno.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const config = {
  root,
  port: Number(process.env.PORT || 3000),
  // URL base de la API pública de chess.com. En pruebas apunta al servidor simulado (mock/).
  chessComBaseUrl: (process.env.CHESSCOM_BASE_URL || 'https://api.chess.com').replace(/\/$/, ''),
  // Usuario por defecto (se puede cambiar desde la interfaz).
  username: process.env.CHESS_USERNAME || '',
  dataDir: process.env.DATA_DIR || path.join(root, 'data'),
  // Profundidad del motor por posición (12 ≈ 0,2-0,4 s por posición).
  engineDepth: Number(process.env.ENGINE_DEPTH || 12),
  // Cada cuántos segundos el vigilante consulta si terminaste una partida.
  watchIntervalSec: Number(process.env.WATCH_INTERVAL_SEC || 60),
  // Opcional: si existe, el narrador usa Claude para redactar los informes del entrenador.
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
};
