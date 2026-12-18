import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { buildProfile } from '../src/agents/coach.js';
import { buildExercises, checkAttempt, scheduleNext, isDue, SRS_INTERVALS_DAYS } from '../src/agents/trainer.js';
import { makeProfileSet, makeMissedMate2, MATE2_FEN } from './fixtures/synthetic-analyses.js';

const DAY = 86400000;
const THEMES = ['missed_tactic', 'missed_mate', 'missed_capture', 'blunder_fix', 'endgame', 'opening', 'time_pressure'];

const games = [...makeProfileSet(), makeMissedMate2()];
const profile = buildProfile(games, { username: 'demo_player' });
const exercises = buildExercises(games, profile);
const byGamePly = (gameId, ply) => exercises.find((e) => e.gameId === gameId && e.ply === ply);

function playLine(fen, ucis) {
  const c = new Chess(fen);
  for (const u of ucis) {
    const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    assert.ok(m, `ilegal ${u} en ${c.fen()}`);
  }
  return c;
}

describe('trainer: buildExercises', () => {
  test('crea ejercicios válidos desde tus propias posiciones', () => {
    assert.ok(exercises.length >= 5, `solo ${exercises.length} ejercicios`);
    const ids = new Set();
    for (const e of exercises) {
      assert.equal(e.id, `${e.gameId}-${e.ply}`);
      assert.ok(!ids.has(e.id)); ids.add(e.id);
      assert.ok(THEMES.includes(e.theme), e.theme);
      const g = games.find((x) => x.id === e.gameId);
      const m = g.moves[e.ply - 1];
      assert.equal(e.fen, m.fenBefore);
      assert.equal(e.sideToMove, m.color);
      assert.ok(m.isUser);
      assert.equal(e.playedSan, m.san);
      assert.ok(e.solutionUci.length >= 1 && e.solutionUci.length <= 5 && e.solutionUci.length % 2 === 1);
      assert.equal(e.solutionUci[0], m.bestMoveUci);
      assert.notEqual(e.solutionUci[0], m.uci, 'la solución no puede ser lo que jugaste');
      assert.ok(e.acceptableFirstUci.includes(e.solutionUci[0]));
      // La línea es legal en secuencia y el SAN coincide.
      const c = new Chess(e.fen);
      e.solutionUci.forEach((u, i) => {
        const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        assert.ok(mv, `${e.id}: ${u} ilegal`);
        assert.equal(mv.san, e.solutionSan[i]);
      });
      for (const k of ['title', 'prompt', 'hint', 'explanation']) {
        assert.ok(typeof e[k] === 'string' && e[k].length > 3, `${e.id}.${k}`);
        assert.doesNotMatch(e[k], /undefined|null|NaN/, `${e.id}.${k}: ${e[k]}`);
      }
      assert.match(e.prompt, /En tu partida contra/);
      assert.ok([1, 2, 3].includes(e.difficulty));
      assert.deepEqual({ ...e.srs, dueAt: undefined }, { box: 0, dueAt: undefined, attempts: 0, solved: 0 });
      assert.ok(!Number.isNaN(Date.parse(e.srs.dueAt)));
    }
    // Sin posiciones repetidas.
    const fens = exercises.map((e) => e.fen.split(' ').slice(0, 4).join(' '));
    assert.equal(new Set(fens).size, fens.length);
  });

  test('mate en una perdido → ejercicio de mate con Dxh7#', () => {
    const mate = byGamePly('g-mate', 23);
    assert.ok(mate);
    assert.equal(mate.theme, 'missed_mate');
    assert.deepEqual(mate.solutionSan, ['Qxh7#']);
    assert.deepEqual(mate.solutionUci, ['h5h7']);
    assert.ok(playLine(mate.fen, mate.solutionUci).isCheckmate());
    assert.match(mate.prompt, /12\.a3\?\?/);
    assert.match(mate.explanation, /Dxh7#/);
  });

  test('mate en 2 → solución de 3 medias jugadas que termina en mate', () => {
    const e = byGamePly('g-mate2', 1);
    assert.ok(e);
    assert.equal(e.fen, new Chess(MATE2_FEN).fen());
    assert.deepEqual(e.solutionSan, ['Rd8+', 'Rxd8', 'Rxd8#']);
    assert.ok(playLine(e.fen, e.solutionUci).isCheckmate());
    assert.equal(e.difficulty, 2);
  });

  test('piezas colgadas en el final → ejercicios de final/reloj priorizados por el perfil', () => {
    const hangs = games.filter((g) => g.meta?.hangPly).map((g) => byGamePly(g.id, g.meta.hangPly));
    assert.ok(hangs.every(Boolean), 'cada pieza colgada genera un ejercicio');
    for (const e of hangs) {
      assert.ok(['endgame', 'time_pressure'].includes(e.theme), e.theme);
      assert.equal(e.solutionUci.length, 1);
      // La jugada segura del ejercicio no deja piezas colgadas (era la "safeSan" del guion).
      const g = games.find((x) => x.id === e.gameId);
      assert.equal(e.solutionSan[0], g.meta.safeSan);
    }
    // Ordenados por prioridad.
    for (let i = 1; i < exercises.length; i++) assert.ok(exercises[i - 1].priority >= exercises[i].priority);
    // Los temas de las debilidades principales aparecen entre los primeros ejercicios.
    const topThemes = new Set(exercises.slice(0, 6).map((e) => e.theme));
    assert.ok(topThemes.has('endgame') || topThemes.has('time_pressure'));
  });

  test('sin solución única (2ª mejor a menos de 150 cp) el ejercicio es "abierto"', () => {
    // En las sicilianas la 2ª mejor está cerca: el ejercicio existe, pero acepta cualquier jugada sana (lo juzga el motor).
    for (const ex of exercises.filter((e) => /^g-sic/.test(e.gameId))) {
      assert.equal(ex.uniqueSolution, false, ex.id);
      assert.equal(ex.solutionUci.length, 1, 'una sola jugada');
      assert.equal(typeof ex.bestCp, 'number');
    }
    assert.ok(exercises.some((e) => e.uniqueSolution === true), 'también hay ejercicios de solución única');
  });

  test('respeta max y conserva el progreso de ejercicios existentes', () => {
    assert.equal(buildExercises(games, profile, { max: 3 }).length, 3);
    const prev = exercises.map((e) => ({ ...e, srs: { box: 2, dueAt: '2030-01-01T00:00:00.000Z', attempts: 4, solved: 3 }, createdAt: '2026-01-01T00:00:00.000Z' }));
    const again = buildExercises(games, profile, { existing: prev });
    for (const e of again) {
      assert.equal(e.srs.box, 2);
      assert.equal(e.createdAt, '2026-01-01T00:00:00.000Z');
    }
    assert.deepEqual(buildExercises([], profile), []);
    assert.deepEqual(buildExercises(null, null), []);
  });
});

describe('trainer: checkAttempt', () => {
  const mate1 = () => byGamePly('g-mate', 23);
  const mate2 = () => byGamePly('g-mate2', 1);

  test('mate en una: correcto, incorrecto e ilegal', () => {
    const ok = checkAttempt(mate1(), ['h5h7']);
    assert.deepEqual([ok.correct, ok.done, ok.expectedReply], [true, true, null]);
    assert.match(ok.feedback, /mate/i);
    const bad = checkAttempt(mate1(), ['a2a3']);
    assert.deepEqual([bad.correct, bad.done], [false, true]);
    assert.match(bad.feedback, /Dxh7#/);
    const illegal = checkAttempt(mate1(), ['e1e8']);
    assert.equal(illegal.correct, false);
    assert.match(illegal.feedback, /legal/);
    const empty = checkAttempt(mate1(), []);
    assert.deepEqual([empty.correct, empty.done], [false, false]);
  });

  test('mate en 2: intento parcial, completo (solo usuario o línea completa) y desvío', () => {
    const e = mate2();
    const [u1, reply, u2] = e.solutionUci;
    const partial = checkAttempt(e, [u1]);
    assert.deepEqual([partial.correct, partial.done, partial.expectedReply], [true, false, reply]);
    assert.match(partial.feedback, /Txd8/);
    const full = checkAttempt(e, [u1, u2]);
    assert.deepEqual([full.correct, full.done], [true, true]);
    const fullLine = checkAttempt(e, [u1, reply, u2]);
    assert.deepEqual([fullLine.correct, fullLine.done], [true, true]);
    const wrongSecond = checkAttempt(e, [u1, 'g1h1']);
    assert.deepEqual([wrongSecond.correct, wrongSecond.done], [false, true]);
    const wrongFirst = checkAttempt(e, ['h2h3']);
    assert.equal(wrongFirst.correct, false);
  });

  test('en ejercicios de mate se acepta cualquier jugada que dé mate', () => {
    // Ejercicio a mano: dos mates en una posibles; la "solución" registra uno solo.
    const ex = {
      theme: 'missed_mate', fen: '6k1/5ppp/8/8/8/8/5PPP/R3R1K1 w - - 0 1',
      solutionUci: ['a1a8'], solutionSan: ['Ra8#'], acceptableFirstUci: ['a1a8'], explanation: 'Mate en la última fila.',
    };
    assert.equal(checkAttempt(ex, ['e1e8']).correct, true);
    assert.equal(checkAttempt(ex, ['a1a8']).correct, true);
    assert.equal(checkAttempt(ex, ['a1a7']).correct, false);
  });

  test('jugada alternativa aceptable', () => {
    const e = { ...byGamePly('g-end1', games.find((g) => g.id === 'g-end1').meta.hangPly) };
    const c = new Chess(e.fen);
    const alt = c.moves({ verbose: true }).find((m) => `${m.from}${m.to}` !== e.solutionUci[0]);
    e.acceptableFirstUci = [e.solutionUci[0], `${alt.from}${alt.to}${alt.promotion || ''}`];
    const r = checkAttempt(e, [e.acceptableFirstUci[1]]);
    assert.deepEqual([r.correct, r.done], [true, true]);
    assert.equal(checkAttempt(e, [e.solutionUci[0]]).correct, true);
  });
});

describe('trainer: scheduleNext (Leitner)', () => {
  test('los aciertos suben de caja y los fallos vuelven a 0', () => {
    const now = Date.UTC(2026, 11, 1);
    const e = { id: 'x', srs: { box: 0, dueAt: new Date(now).toISOString(), attempts: 0, solved: 0 } };
    assert.ok(isDue(e, now));
    scheduleNext(e, true, now);
    assert.equal(e.srs.box, 1);
    assert.equal(Date.parse(e.srs.dueAt), now + SRS_INTERVALS_DAYS[1] * DAY);
    assert.ok(!isDue(e, now));
    scheduleNext(e, true, now);
    assert.equal(e.srs.box, 2);
    assert.equal(Date.parse(e.srs.dueAt), now + 3 * DAY);
    scheduleNext(e, true, now); scheduleNext(e, true, now); scheduleNext(e, true, now);
    assert.equal(e.srs.box, SRS_INTERVALS_DAYS.length - 1, 'no pasa de la última caja');
    assert.equal(Date.parse(e.srs.dueAt), now + 14 * DAY);
    assert.deepEqual([e.srs.attempts, e.srs.solved], [5, 5]);
    const r = scheduleNext(e, false, now);
    assert.equal(r, e);
    assert.equal(e.srs.box, 0);
    assert.equal(Date.parse(e.srs.dueAt), now);
    assert.deepEqual([e.srs.attempts, e.srs.solved, e.srs.lastResult], [6, 5, 'failed']);
    // Sin srs previo también funciona.
    const fresh = scheduleNext({ id: 'y' }, true, now);
    assert.deepEqual([fresh.srs.box, fresh.srs.attempts, fresh.srs.solved], [1, 1, 1]);
  });
});

// --- Ejercicios "abiertos": el motor decide si una alternativa sirve ---
import { checkAttemptWithEngine } from '../src/agents/trainer.js';
test('checkAttemptWithEngine acepta alternativas sanas y rechaza las malas en ejercicios abiertos', async () => {
  const ex = {
    id: 'open-1', theme: 'blunder_fix', uniqueSolution: false, bestCp: 40,
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    solutionUci: ['e2e4'], solutionSan: ['e4'], acceptableFirstUci: ['e2e4'], explanation: 'x',
  };
  // El motor devuelve la evaluación desde el bando que mueve tras la jugada (el rival).
  const fakeEngine = (oppCp) => ({ analyse: async () => ({ bestMove: 'e7e5', lines: [{ multipv: 1, scoreCp: oppCp, mate: null, pvUci: [] }] }) });
  const good = await checkAttemptWithEngine(ex, ['d2d4'], { engine: fakeEngine(-30) });
  assert.equal(good.correct, true);
  assert.equal(good.done, true);
  assert.match(good.feedback, /también/);
  const bad = await checkAttemptWithEngine(ex, ['f2f3'], { engine: fakeEngine(250) });
  assert.equal(bad.correct, false);
  assert.match(bad.feedback, /no alcanza/);
  const exact = await checkAttemptWithEngine(ex, ['e2e4'], { engine: fakeEngine(999) });
  assert.equal(exact.correct, true, 'la jugada del motor siempre vale');
  const unique = await checkAttemptWithEngine({ ...ex, uniqueSolution: true }, ['d2d4'], { engine: fakeEngine(-30) });
  assert.equal(unique.correct, false, 'en ejercicios de solución única no se consulta al motor');
});
