# ♞ Chess Coach — tu entrenador personal para chess.com

Analiza tus partidas de chess.com con Stockfish (en tu computadora, gratis), te muestra **tus errores y tus virtudes**, te arma **ejercicios con posiciones de tus propias partidas** y **vigila tus partidas en vivo**, pero solo opina **cuando terminan**.

## Cómo usarlo

Requiere Node.js 20 o más nuevo.

```bash
npm install
npm start
```

Abrí http://localhost:3000, escribí tu usuario de chess.com y tocá **"Analizar mis partidas"**. Se analizan unas 30 partidas en 1 o 2 minutos.

### Probarlo con datos de ejemplo (sin chess.com)

```bash
npm run demo
```

Usá el usuario `demo_player`. Son 30 partidas de ejemplo con debilidades metidas a propósito: finales flojos, errores con poco reloj y la Siciliana con negras. En **En vivo**, activá la vigilancia y tocá **"Simular fin de partida (demo)"**.

## Qué hace

| Sección | Qué vas a ver |
|---|---|
| **Mi perfil** | Una carta del entrenador, la precisión por fase, tus resultados por color y por ritmo, la evolución del rating, **lo que más te cuesta** y **tus virtudes**. Cada punto trae ejemplos que te llevan a la jugada exacta. También tus aperturas y un plan de entrenamiento. |
| **Partidas** | Un tablero con gráfico de evaluación y cada jugada clasificada (mejor, imprecisión, error, error grave). La flecha marca la jugada del motor, y hay un informe con los momentos clave explicados. |
| **Entrenamiento** | Ejercicios sacados de TUS errores y de las oportunidades que se te pasaron. Cuando hay más de una jugada buena, Stockfish evalúa la tuya. Lo que fallás vuelve a aparecer (repetición espaciada). |
| **En vivo** | El vigilante revisa cada 60 s si terminaste una partida y te manda el informe ni bien termina. **Durante la partida no te dice nada**: chess.com publica las partidas en vivo recién al terminar, y de las diarias en curso solo cuenta cuántas hay. |

## Equipo de agentes

La app funciona como un equipo, donde cada agente tiene su tarea (ver `ARCHITECTURE.md`):

- **Scout** (`src/agents/scout.js`): baja tus partidas de la API pública de chess.com.
- **Analyst** (`src/agents/analyst.js`, `src/engine/stockfish.js`): analiza cada jugada con Stockfish 19 (evaluación, pérdida, precisión, reloj).
- **Coach** (`src/agents/coach.js`, `motifs.js`): detecta los patrones (piezas colgadas, tácticas perdidas, apuro de tiempo, finales, aperturas…) y arma tu perfil y los informes.
- **Trainer** (`src/agents/trainer.js`): arma los ejercicios, los corrige y decide cuándo repetirlos.
- **Narrator** (`src/agents/narrator.js`): escribe los textos en español.
- **Watcher** (`src/agents/watcher.js`): vigila tus partidas en vivo con la regla de oro: nada durante la partida.
- **Orchestrator** (`src/agents/orchestrator.js`): coordina a los demás.

## Configuración (variables de entorno)

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` | 3000 | Puerto de la app |
| `ENGINE_DEPTH` | 12 | Profundidad de Stockfish (más alto: más preciso y más lento) |
| `WATCH_INTERVAL_SEC` | 60 | Cada cuánto el vigilante revisa si terminaste una partida |
| `ANTHROPIC_API_KEY` | (vacía) | Opcional: con una clave, Claude redacta las cartas del entrenador. Sin clave se usan plantillas. |
| `CHESSCOM_BASE_URL` | https://api.chess.com | Se cambia solo para pruebas |

## Tests

```bash
npm test                      # tests unitarios e integración de todos los agentes
node scripts/e2e-check.js     # prueba de punta a punta con el chess.com simulado y Stockfish real
```
