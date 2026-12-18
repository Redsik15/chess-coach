<div align="center">

# ♞ Chess Coach

**Tu entrenador personal de ajedrez para chess.com, organizado como un equipo de agentes.**
Analiza tus partidas con Stockfish en tu propia computadora, encuentra tus errores y tus virtudes, arma ejercicios con posiciones de **tus** partidas y vigila tus partidas en vivo… pero solo opina **cuando terminan**.

[![CI](https://github.com/Redsik15/chess-coach/actions/workflows/ci.yml/badge.svg)](https://github.com/Redsik15/chess-coach/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Stockfish](https://img.shields.io/badge/Stockfish-19%20(WASM)-6f9a35)
![chess.js](https://img.shields.io/badge/chess.js-1.4-555555)
![Tests](https://img.shields.io/badge/tests-node%3Atest-339933)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[Demo en video](#-demo-en-video) · [Funciones](#-qué-hace) · [Arquitectura](#-arquitectura-un-equipo-de-agentes) · [Instalación](#-instalación) · [English summary](#-english-summary)

</div>

---

## 🎬 Demo en video

<div align="center">

[![Ver el video de Chess Coach](docs/media/chess-coach-poster.jpg)](docs/media/chess-coach-720p.mp4)

*Hacé clic en la imagen para ver el video (MP4, 720p).*

</div>

## 📸 Capturas

| Inicio | Mis partidas |
|---|---|
| ![Pantalla de inicio](docs/screenshots/1-inicio.png) | ![Lista de partidas analizadas](docs/screenshots/3-partidas.png) |

| Partida analizada | Entrenamiento |
|---|---|
| ![Partida con tablero, gráfico y jugadas clasificadas](docs/screenshots/4-partida.png) | ![Ejercicio sacado de una partida propia](docs/screenshots/5-entrenamiento.png) |

| En vivo | Móvil |
|---|---|
| ![Vigilancia de partidas en vivo](docs/screenshots/6-envivo.png) | <img src="docs/screenshots/7-movil.png" alt="Vista en el celular" width="260"> |

<details>
<summary>Ver el perfil completo (captura larga)</summary>

![Perfil completo](docs/screenshots/2-perfil.png)

</details>

## ✨ Qué hace

| Sección | Qué vas a ver |
|---|---|
| **Mi perfil** | Una carta del entrenador, la precisión por fase (apertura, medio juego, final), tus resultados por color y por ritmo, la evolución del rating, **lo que más te cuesta** y **tus virtudes**. Cada punto trae ejemplos que te llevan a la jugada exacta. También tus aperturas y un plan de entrenamiento. |
| **Partidas** | Tablero con gráfico de evaluación y cada jugada clasificada (mejor, imprecisión, error, error grave). Una flecha marca la jugada del motor y un informe explica los momentos clave. |
| **Entrenamiento** | Ejercicios sacados de **tus** errores y de las oportunidades que se te pasaron. Si hay más de una jugada buena, Stockfish evalúa la tuya. Lo que fallás vuelve a aparecer (repetición espaciada, sistema de cajas). |
| **En vivo** | El vigilante revisa cada 60 s si terminaste una partida y te manda el informe ni bien termina. **Durante la partida no te dice nada**: es la *regla de oro* del proyecto. |

Detalles que lo hacen distinto:

- 🔒 **Local y gratis**: Stockfish 19 corre en WebAssembly dentro de Node. No hace falta instalar nada nativo ni pagar una API.
- 🧠 **Detecta patrones, no solo errores**: piezas colgadas, tácticas y mates perdidos, capturas que se escaparon, apuros de reloj (cruza el `%clk` del PGN con cada jugada), finales flojos y aperturas problemáticas.
- 🗣️ **Textos en español** generados con plantillas; si configurás `ANTHROPIC_API_KEY`, Claude redacta cartas más ricas (opcional).
- ⚡ **Tiempo real con SSE**: barra de progreso del análisis y avisos del vigilante sin recargar la página.
- 🧪 **80 tests** de unidad e integración + una prueba de punta a punta con un chess.com simulado y Stockfish real, en CI con Node 20 y 22.

## 🧩 Arquitectura: un equipo de agentes

Cada agente tiene una sola responsabilidad y se comunican a través del **Orchestrator**. Los contratos detallados de cada uno están en [`ARCHITECTURE.md`](ARCHITECTURE.md).

```mermaid
flowchart LR
    UI["🖥️ Interfaz web<br/>public/"] <-->|REST + SSE| SRV["Servidor Express<br/>src/server.js"]
    SRV --> ORC{{"🎬 Orchestrator<br/>coordina y encola trabajos"}}
    W["👀 Watcher<br/>vigila partidas terminadas"] -->|partida terminada| ORC
    ORC --> SC["🔭 Scout<br/>API pública de chess.com"]
    ORC --> AN["🔬 Analyst<br/>Stockfish 19 · precisión · reloj"]
    ORC --> CO["🧑‍🏫 Coach<br/>motivos · perfil · informes"]
    ORC --> TR["🎯 Trainer<br/>ejercicios · repetición espaciada"]
    CO --> NA["✍️ Narrator<br/>textos en español<br/>(Claude opcional)"]
    AN --> SF[("Stockfish WASM")]
    SC --> CC[("api.chess.com")]
    W --> SC
    ORC <--> ST[("💾 Store<br/>JSON en data/")]
```

Flujo de un análisis:

```mermaid
sequenceDiagram
    participant U as Usuario
    participant S as Servidor
    participant O as Orchestrator
    participant Sc as Scout
    participant A as Analyst
    participant C as Coach / Trainer / Narrator
    U->>S: POST /api/sync
    S->>O: startSync(usuario)
    O->>Sc: getRecentGames()
    Sc-->>O: partidas (PGN + reloj)
    loop cada partida nueva
        O->>A: analyzeGame()
        A-->>O: evaluación por jugada
        O-->>U: SSE "progress"
    end
    O->>C: perfil, ejercicios e informes
    O-->>U: SSE "job-done"
```

| Agente | Archivo | Responsabilidad |
|---|---|---|
| **Scout** | `src/agents/scout.js` | Baja perfil, archivos mensuales y partidas de la API pública de chess.com, con reintentos y *backoff*. |
| **Analyst** | `src/agents/analyst.js`, `src/engine/stockfish.js` | Evalúa cada jugada con Stockfish (MultiPV 2 en tus turnos): pérdida, clasificación, precisión y reloj. |
| **Coach** | `src/agents/coach.js`, `src/agents/motifs.js` | Detecta motivos, arma el perfil de errores y virtudes, los informes por partida y el plan de entrenamiento. |
| **Trainer** | `src/agents/trainer.js` | Crea ejercicios con tus posiciones, corrige intentos (con el motor cuando hay varias jugadas válidas) y programa repeticiones. |
| **Narrator** | `src/agents/narrator.js` | Redacta los textos en español; usa Claude si hay clave. |
| **Watcher** | `src/agents/watcher.js` | Consulta periódicamente si terminaste una partida. De las partidas en curso solo cuenta cuántas hay y contra quién. |
| **Orchestrator** | `src/agents/orchestrator.js` | Coordina todo, mantiene un solo trabajo a la vez y emite eventos. |

## 🛠️ Tecnologías

| Tecnología | Versión | Uso |
|---|---|---|
| [Node.js](https://nodejs.org/) | ≥ 20 (probado en 20 y 22) | Runtime, módulos ES, `node:test`, `fetch` nativo |
| [Express](https://expressjs.com/) | 5.3 | API REST, Server-Sent Events y archivos estáticos |
| [Stockfish](https://www.npmjs.com/package/stockfish) | 19.0 (WASM) | Motor de análisis, protocolo UCI |
| [chess.js](https://github.com/jhlywa/chess.js) | 1.4 | Reglas, PGN, FEN y jugadas legales (servidor y navegador) |
| HTML + CSS + JavaScript | — | Interfaz web sin frameworks, tablero propio en `public/board.js` |
| API pública de chess.com | — | Fuente de las partidas |
| Claude API (opcional) | — | Redacción de las cartas del entrenador |
| GitHub Actions | — | CI: tests en Node 20 y 22 |

## 🚀 Instalación

Requisitos: **Node.js 20 o más nuevo** (no hace falta instalar Stockfish aparte).

```bash
git clone https://github.com/Redsik15/chess-coach.git
cd chess-coach
npm install
npm start
```

Abrí <http://localhost:3000>, escribí tu usuario de chess.com y tocá **"Analizar mis partidas"**. Unas 30 partidas se analizan en 1 o 2 minutos.

### Probarlo sin cuenta de chess.com (modo demo)

```bash
npm run demo
```

Levanta un **chess.com simulado** con 30 partidas de ejemplo del usuario `demo_player`, con debilidades sembradas a propósito: finales flojos, errores con poco reloj y la Siciliana con negras. En **En vivo**, activá la vigilancia y tocá **"Simular fin de partida (demo)"**. Con `DEMO_RESET=1 npm run demo` empezás de cero.

## ⚙️ Configuración

Todo se configura con variables de entorno (ver [`src/config.js`](src/config.js)):

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | `3000` | Puerto de la app |
| `ENGINE_DEPTH` | `12` | Profundidad de Stockfish (más alto: más preciso y más lento) |
| `WATCH_INTERVAL_SEC` | `60` | Cada cuánto el vigilante revisa si terminaste una partida |
| `CHESS_USERNAME` | (vacío) | Usuario que se carga al arrancar |
| `DATA_DIR` | `./data` | Dónde se guardan los análisis (JSON por usuario) |
| `ANTHROPIC_API_KEY` | (vacía) | Opcional: Claude redacta las cartas del entrenador. Sin clave se usan plantillas. |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Modelo de Claude a usar |
| `CHESSCOM_BASE_URL` | `https://api.chess.com` | Solo para pruebas (apunta al servidor simulado) |

## 🔌 API

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/api/state` | Estado general: usuario, vigilancia, trabajo en curso, pendientes |
| `POST` | `/api/user` | Elige el usuario de chess.com `{ username }` |
| `POST` | `/api/sync` | Descarga y analiza partidas `{ months, limit }` → `202 { jobId }` |
| `GET` | `/api/games` · `/api/games/:id` | Resumen de partidas · análisis + informe de una |
| `GET` | `/api/profile` | Perfil de errores y virtudes |
| `GET` | `/api/exercises?due=1` | Ejercicios (pendientes) |
| `POST` | `/api/exercises/:id/attempt` | Corrige un intento `{ moves: ["e2e4"] }` |
| `POST` | `/api/watch` · `/api/watch/check` | Enciende/apaga la vigilancia · chequeo inmediato |
| `GET` | `/api/events` | Server-Sent Events: `progress`, `job-done`, `analysis-ready`, `watch-status`, `ongoing`, `error` |

## 🧪 Tests

```bash
npm test                    # unidad e integración de todos los agentes (node:test)
node scripts/e2e-check.js   # punta a punta: chess.com simulado + Stockfish real
```

La prueba de punta a punta verifica que el entrenador detecta las debilidades sembradas (finales, reloj, Siciliana), que genera ejercicios y los corrige, y que el vigilante solo reacciona cuando una partida termina.

## 📁 Estructura

```
chess-coach/
├── src/
│   ├── agents/        # scout, analyst, coach, motifs, trainer, narrator, watcher, orchestrator
│   ├── engine/        # adaptador UCI para Stockfish WASM
│   ├── lib/evals.js   # precisión, probabilidad de ganar, clasificación de jugadas
│   ├── storage/       # persistencia en JSON
│   ├── config.js
│   └── server.js      # API REST + SSE + estáticos
├── public/            # interfaz web (HTML, CSS, JS, tablero)
├── mock/              # chess.com simulado + generador de partidas de ejemplo
├── scripts/           # demo y prueba de punta a punta
├── test/              # tests con node:test
└── docs/              # capturas y video
```

## 🗺️ Próximos pasos

- [ ] Importar partidas de Lichess además de chess.com.
- [ ] Exportar los ejercicios a PGN / Anki.
- [ ] Estadísticas de progreso por semana en los ejercicios.
- [ ] Imagen Docker para correrlo con un solo comando.

## 🇬🇧 English summary

**Chess Coach** is a local, free personal chess trainer for chess.com players. It downloads your games from the public chess.com API, analyses every move with **Stockfish 19 (WebAssembly)**, detects recurring patterns (hanging pieces, missed tactics and mates, time-trouble blunders, weak endgames, problematic openings), builds a profile of your weaknesses and strengths, and turns **your own mistakes into spaced-repetition puzzles**. A watcher polls for finished games and sends a post-game report — but it **never** comments on a game in progress. Built with **Node.js, Express 5, chess.js and Server-Sent Events**, organised as a team of single-purpose agents (Scout, Analyst, Coach, Trainer, Narrator, Watcher, Orchestrator), with 80 tests plus an end-to-end check running in GitHub Actions. The UI is in Spanish. Try it with `npm install && npm run demo` and the user `demo_player`.

## 📄 Licencia

[MIT](LICENSE) © 2026 Giuliano Crotti

## 👤 Autor

**Giuliano Crotti** — estudiante de Desarrollo de Software.
GitHub: [@Redsik15](https://github.com/Redsik15) · Portfolio: [redsik15.github.io/giulianocrottis-portfolio](https://redsik15.github.io/giulianocrottis-portfolio/)
