# Chess Coach — Arquitectura y contratos

App local (Node 20 o más nuevo —probado en 20 y 22—, ESM, Express) que analiza tus partidas de chess.com con Stockfish y actúa como entrenador.
Internamente está organizada como un **equipo de agentes**, cada uno con una responsabilidad:

| Agente | Archivo | Qué hace |
|---|---|---|
| **Scout** (explorador) | `src/agents/scout.js` | Habla con la API pública de chess.com: perfil, archivos mensuales, partidas. |
| **Analyst** (analista) | `src/agents/analyst.js` + `src/engine/stockfish.js` | Pasa cada jugada por Stockfish: evaluación, mejor jugada, pérdida, clasificación, precisión, reloj. |
| **Coach** (entrenador) | `src/agents/coach.js` + `src/agents/motifs.js` | Detecta motivos (pieza colgada, táctica perdida, apuros de tiempo…), arma el perfil de errores y virtudes, informe por partida y plan de entrenamiento. |
| **Trainer** (preparador) | `src/agents/trainer.js` | Crea ejercicios personalizados con posiciones de TUS partidas, corrige intentos y repite los fallados (repetición espaciada). |
| **Narrator** (narrador) | `src/agents/narrator.js` | Redacta los textos en español. Plantillas por defecto; si hay `ANTHROPIC_API_KEY`, usa Claude para un texto más rico. |
| **Watcher** (vigilante) | `src/agents/watcher.js` | Vigila si terminaste una partida. **Nunca** analiza ni da pistas de una partida en curso: solo cuando ya terminó. |
| **Orchestrator** (director) | `src/agents/orchestrator.js` | Coordina: Scout → Analyst → Coach/Trainer/Narrator; cola de trabajos y eventos. |

Otros: `src/storage/store.js` (persistencia JSON en `data/`), `src/server.js` (API REST + SSE), `public/` (interfaz web),
`mock/` (servidor que imita chess.com + generador de datos de ejemplo), `test/` (tests con `node:test`).

Utilidades compartidas obligatorias: `src/lib/evals.js` (winChance, moveAccuracy, gameAccuracy, classifyMove, detectPhase, textos ES)
y `src/config.js`. **No dupliques esa lógica.**

Convenciones: ESM (`import`), sin TypeScript, sin dependencias nativas. Dependencias instaladas: `express`, `chess.js` (v1, `import { Chess } from 'chess.js'`), `stockfish` (v19, CommonJS: `createRequire(import.meta.url)('stockfish')`).
Textos de usuario en **español** (rioplatense neutro, tuteo: "jugaste", "fijate" está bien). Código y nombres en inglés.

---

## 1. Datos de chess.com (Scout)

Endpoints públicos (base `config.chessComBaseUrl`, por defecto `https://api.chess.com`):
- `GET /pub/player/{user}` → perfil
- `GET /pub/player/{user}/stats` → ratings
- `GET /pub/player/{user}/games/archives` → `{ archives: [".../games/2026/11", ...] }` (URLs absolutas; el Scout debe re-basarlas sobre `chessComBaseUrl` usando solo el path)
- `GET /pub/player/{user}/games/{YYYY}/{MM}` → `{ games: [RawGame] }`
- `GET /pub/player/{user}/games` → `{ games: [...] }` partidas **diarias en curso** (no tienen `pgn` final ni resultado)

`RawGame` (formato chess.com):
```js
{ url, pgn, time_control: "600" | "180+2" | "1/86400", end_time /*unix s*/, rated, uuid, fen,
  time_class: "bullet"|"blitz"|"rapid"|"daily", rules: "chess",
  white: { username, rating, result /*"win","checkmated","resigned","timeout","agreed","repetition","stalemate","insufficient","50move","timevsinsufficient","abandoned"*/ },
  black: { ... }, eco /*url*/, accuracies? }
```
El PGN trae headers (`[White "x"] [Black "y"] [Result "1-0"] [ECO "C50"] [ECOUrl "https://www.chess.com/openings/Italian-Game..."] [TimeControl "600"] [Termination "x won by checkmate"]`) y comentarios de reloj `{[%clk 0:09:57.3]}` tras cada jugada.

API del Scout:
```js
export class Scout {
  constructor({ baseUrl = config.chessComBaseUrl, fetchImpl = fetch } = {})
  async getProfile(username)               // objeto perfil o lanza ScoutError(404)
  async getStats(username)
  async listArchives(username)             // ["https://.../games/2026/11", ...] ya re-basadas, orden cronológico
  async getMonth(username, year, month)    // RawGame[]
  async getRecentGames(username, { months = 3, limit = 50 } = {})  // RawGame[] terminadas, más recientes primero, solo rules==="chess"
  async getOngoingDailyGames(username)     // [] o lista (sin evaluar nada)
}
```
Con reintentos (429/5xx, backoff), `User-Agent: chess-coach/1.0`, y errores claros en español.

## 2. Análisis (Analyst)

```js
export class Engine {                         // src/engine/stockfish.js
  constructor({ flavor = 'lite-single' } = {})
  async init()
  async analyse(fen, { depth = config.engineDepth, multiPv = 1 } = {})
    // → { bestMove: 'e2e4', lines: [{ multipv, scoreCp /*desde el bando que mueve*/, mate /*o null*/, pvUci: [...] }] }
  async quit()
}
export async function analyzeGame(rawGame, username, { engine, depth, onProgress } = {}) // → GameAnalysis
```
Evaluar cada posición una vez (N+1 posiciones para N jugadas). Pedir `multiPv: 2` en posiciones antes de jugadas del USUARIO (sirve al Trainer para saber si había una única jugada buena).

`GameAnalysis`:
```js
{
  id,                    // rawGame.uuid o hash de la url
  url, endTime /*ms*/, timeClass, timeControl, rated,
  username, userColor: 'white'|'black',
  userRating, opponent: { username, rating },
  result: 'win'|'loss'|'draw', resultDetail /*el result del perdedor o del usuario, p.ej. 'checkmated','timeout','resigned','agreed'*/,
  opening: { eco: 'C50', name: 'Italian Game' /*del ECOUrl, guiones→espacios*/ },
  initialFen,
  moves: [{
    ply /*1..N*/, moveNumber, color: 'w'|'b', isUser,
    san, uci, fenBefore, fenAfter,
    evalBefore, evalAfter,   // cp desde BLANCAS (mates via scoreToCp)
    bestMoveUci, bestMoveSan, bestLineSan /*hasta 6 jugadas*/,
    secondBestCp /*cp desde el que mueve de la 2ª línea, o null*/,
    cpLoss /*>=0, desde el que mueve, recortado a 1000*/,
    winChanceBefore, winChanceAfter /*desde el que mueve, 0-100*/, winChanceLoss /*>=0*/,
    accuracy /*moveAccuracy*/, classification /*classifyMove; 'book' solo para ply<=8 si cpLoss<=30*/,
    phase /*detectPhase(fenBefore, ply)*/,
    clockSec /*reloj restante tras la jugada o null*/, timeSpentSec /*o null*/,
  }],
  summary: {
    accuracy, opponentAccuracy,
    counts: { book, best, excellent, good, inaccuracy, mistake, blunder },   // del usuario
    opponentCounts: { ... },
    acplByPhase: { opening, middlegame, endgame },                          // ACPL del usuario (null si no hay jugadas)
    accuracyByPhase: { opening, middlegame, endgame },
  },
  engineDepth, analyzedAt /*ISO*/
}
```

## 3. Motivos, perfil e informes (Coach)

`src/agents/motifs.js`:
```js
export function tagMove(move, game) // → string[] de etiquetas para UNA jugada del usuario
```
Etiquetas (deben poder calcularse con chess.js a partir de fenBefore/fenAfter/bestLine/evals):
- `hanging_piece`: tras la jugada del usuario, el rival puede capturar material sin compensación (la mejor respuesta del rival gana ≥2 puntos de material) y fue error/grave.
- `missed_capture`: el rival había dejado material colgando y el usuario no lo tomó (la mejor jugada era captura que gana material).
- `missed_mate`: había mate (eval mate a favor) y el usuario no lo jugó.
- `allowed_mate`: después de la jugada el rival tiene mate.
- `missed_tactic`: la mejor jugada ganaba ≥ ~2 puntos (≥200cp) sobre lo jugado y no es captura simple (jaque, horquilla, clavada…).
- `time_pressure`: clockSec < 10% del tiempo inicial o < 20 s, en jugada que fue imprecisión o peor.
- `rushed`: timeSpentSec < 2 s en un error/grave con reloj holgado.
- `endgame_technique`: error/grave en fase final.
- `opening_mistake`: error/grave con ply <= 20 en fase apertura.
- `threw_advantage`: winChanceBefore ≥ 70 y winChanceAfter ≤ 55.
- `good_defense`/`converted` (virtudes, a nivel jugada/partida): mejor jugada en posición difícil, o ganar desde ventaja sin dejarla escapar.

`src/agents/coach.js`:
```js
export function buildGameReport(analysis)            // → GameReport (post-partida)
export function buildProfile(analyses, { username }) // → CoachProfile
```
`GameReport`: `{ gameId, headline, summary, keyMoments: [{ ply, san, bestMoveSan, classification, tags, text }], strengths: [string], improvements: [string], tips: [string] }` (todo texto en español, generado por el Narrator con plantillas).

`CoachProfile`:
```js
{
  username, generatedAt, gamesAnalyzed,
  overview: { wins, losses, draws, winRate, avgAccuracy, byColor: { white:{games,winRate,avgAccuracy}, black:{...} },
              byTimeClass: { blitz:{...}, ... }, ratingHistory: [{ endTime, rating, timeClass }] },
  phases: { opening:{ acpl, accuracy, blundersPer100 }, middlegame:{...}, endgame:{...} },
  motifs: { [tag]: { count, perGame, examples: [{ gameId, ply }] } },
  timeManagement: { avgTimePerMove, blundersUnderPressure, pctErrorsUnderPressure, timeoutLosses },
  openings: [{ eco, name, color, games, wins, draws, losses, score, avgAccuracy }],   // ordenado por games
  strengths:  [{ id, title, detail, score /*0-100*/, evidence: [{ gameId, ply }] }],
  weaknesses: [{ id, title, detail, severity /*0-100*/, evidence: [...], recommendation, exerciseThemes: [theme] }],
  trainingPlan: [{ priority, focus, text, exerciseTheme }],
  message,   // carta del entrenador en español
}
```
Debilidades y virtudes deben salir de **datos** comparados con umbrales razonables (p.ej. acpl por fase vs media propia, % de errores con apuro de tiempo, aperturas con score < 40% con ≥3 partidas, etc.).

`src/agents/narrator.js`:
```js
export async function narrateProfile(profile)   // → string (carta). Plantilla; si config.anthropicApiKey, intenta Claude y cae a plantilla si falla.
export async function narrateGame(report, analysis) // → string
```

## 4. Ejercicios (Trainer)

```js
export function buildExercises(analyses, profile, { max = 30 } = {}) // → Exercise[] priorizados por debilidades del perfil
export function checkAttempt(exercise, uciMoves)  // → { correct, done, expectedReply /*uci del rival a auto-jugar*/, feedback /*ES*/ }
export function scheduleNext(exercise, solved)    // repetición espaciada: actualiza exercise.srs { box, dueAt, attempts, solved }
```
`Exercise`:
```js
{ id /*`${gameId}-${ply}`*/, gameId, gameUrl, ply, theme /*'missed_tactic'|'missed_mate'|'missed_capture'|'blunder_fix'|'endgame'|'opening'|'time_pressure'*/,
  fen /*fenBefore de la jugada del usuario*/, sideToMove: 'w'|'b',
  title, prompt, hint, explanation,          // ES
  playedSan /*lo que jugaste*/, solutionUci: [...], solutionSan: [...] /*línea; índices pares = usuario*/,
  acceptableFirstUci: [...]  /*jugadas iniciales igual de buenas (≤ 30cp de la mejor)*/,
  difficulty: 1|2|3, createdAt, srs: { box: 0, dueAt, attempts: 0, solved: 0 } }
```
Fuentes de ejercicios: jugadas del usuario `mistake`/`blunder` (encontrar lo que debías jugar) y oportunidades perdidas (`missed_*`). Solo posiciones con solución clara (mejor jugada ≥ 150cp mejor que la 2ª, o mate). Longitud de solución: 1-3 jugadas del usuario.

## 5. Vigilante (Watcher) — REGLA DE ORO

```js
export class Watcher extends EventEmitter {
  constructor({ scout, store, intervalSec = config.watchIntervalSec, now = Date.now })
  start(username) / stop() / status() // { running, username, lastCheck, ongoingDaily: n, knownGames: n }
  async checkOnce()  // consulta el mes actual (y el anterior en el cambio de mes); emite 'game-finished' (RawGame) por cada partida NUEVA terminada
}
```
- Las partidas en vivo de chess.com solo aparecen en el archivo **cuando terminan**, así que el Watcher solo puede reaccionar a partidas finalizadas.
- Para partidas diarias en curso solo emite `'ongoing'` con `{ count, opponents }` — **sin evaluaciones, sin jugadas sugeridas**.
- En el primer `checkOnce` tras `start`, registra las existentes como conocidas (no re-dispara viejas), salvo que el store no las tenga analizadas y se pida backfill explícito.

## 6. Orquestador, almacenamiento y servidor

`src/storage/store.js` (JSON en `config.dataDir/<username>/`):
```js
export class Store {
  constructor({ dir = config.dataDir } = {})
  setUser(username)
  getAnalysis(id) / saveAnalysis(a) / listAnalyses() /*orden endTime desc*/ / hasAnalysis(id)
  getProfile() / saveProfile(p)
  getExercises() / saveExercises(list) / updateExercise(ex)
  getSettings() / saveSettings(s)    // { username, watch: bool }
  getSeenGameIds() / addSeenGameIds(ids)
}
```
`src/agents/orchestrator.js`:
```js
export class Orchestrator extends EventEmitter {
  constructor({ scout, store, engine, watcher })
  async sync(username, { months = 2, limit = 30 }) // descarga, analiza las nuevas (emite 'progress'), recalcula perfil y ejercicios. Un solo trabajo a la vez.
  async onGameFinished(rawGame)                    // analiza, informe post-partida, emite 'analysis-ready' { gameId, report }
}
```
Eventos SSE (`GET /api/events`): `progress {jobId, done, total, message, percent}`, `job-done {...}`, `game-detected {...}`, `analysis-ready {gameId, headline}`, `watch-status {...}`, `ongoing {count, opponents}`, `error {message}`. Latido (`: ping`) cada 25 s.

REST (`src/server.js`):
- `GET /api/state` → `{ username, watching, watch, ongoing, gamesAnalyzed, exercisesDue, exercisesTotal, hasProfile, job, engineReady, lastReady, demo }`
- `POST /api/user {username}`; `POST /api/sync {months, limit}` → `{ jobId }`
- `GET /api/games` → resumen por partida; `GET /api/games/:id` → `{ analysis, report }`
- `GET /api/profile`
- `GET /api/exercises?due=1`; `POST /api/exercises/:id/attempt { moves: [uci...] }` → resultado de `checkAttempt` (+ srs actualizado cuando `done`)
- `POST /api/watch { enabled }`; `POST /api/watch/check` (chequeo inmediato, requiere la vigilancia encendida)
- Solo en modo demo: `POST /api/demo/finish-live-game` (le pide al chess.com simulado que "termine" una partida en vivo)
- `GET /api/exercises/:id` → un ejercicio
- Estáticos: `public/`, y `/vendor/chess.js` servido desde `node_modules/chess.js/dist/esm/`.

## 7. Datos de ejemplo y servidor simulado (mock/)

- `mock/generate-sample-data.js`: genera ~30 partidas realistas de `demo_player` (~1200) jugando Stockfish con debilidades **sembradas a propósito**: comete más errores graves en **finales** y con **poco reloj**, juega bien la apertura, pierde a menudo con negras en la Siciliana. Guarda `mock/fixtures/demo_player/{YYYY}-{MM}.json` en formato chess.com (PGN con `%clk`, headers, ECOUrl) + `pending-live.json` (2-3 partidas que se "juegan en vivo").
- `mock/chesscom-mock-server.js`: sirve las mismas rutas `/pub/...` desde fixtures. `POST /mock/finish-live-game` mueve la siguiente partida de `pending-live.json` al archivo del mes actual (simula que terminaste una partida en vivo). `GET /mock/reset`.
- Exporta `startMockServer({ port })` → `{ url, close() }` para tests.
