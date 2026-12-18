import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { config } from '../src/config.js';
import { MATE_CP } from '../src/lib/evals.js';
import {
  tagMove, tagGame, annotateAnalysis, toSpanishSan, materialFor, lineMaterialSwing, parseBaseTime,
} from '../src/agents/motifs.js';
import { buildGameReport, buildProfile } from '../src/agents/coach.js';
import { narrateProfile, narrateGame, templateProfileLetter } from '../src/agents/narrator.js';
import {
  GameScript, makeEndgameCollapse, makeMissedMate, makeConvertedWin, makeProfileSet,
} from './fixtures/synthetic-analyses.js';

const ITALIAN = ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd3', 'd6', 'O-O', 'O-O', 'Re1', 'a6', 'Bb3', 'Ba7'];

/** Texto de usuario válido: string no vacío, sin restos de plantilla, con pinta de español. */
function assertSpanish(text, where = '') {
  assert.equal(typeof text, 'string', `${where}: no es string`);
  assert.ok(text.trim().length > 0, `${where}: vacío`);
  assert.doesNotMatch(text, /undefined|null|NaN|\[object/, `${where}: restos de plantilla → ${text}`);
  assert.match(text, /[áéíóúñ¿¡]|\b(el|la|de|del|que|tu|con|en|los|las|ante|por|un|una|y)\b/i, `${where}: no parece español → ${text}`);
}

function assertText(text, where = '') {
  assert.equal(typeof text, 'string', `${where}: no es string`);
  assert.ok(text.trim().length > 0, `${where}: vacío`);
  assert.doesNotMatch(text, /undefined|null|NaN|\[object/, `${where}: restos de plantilla → ${text}`);
}

const profileSet = makeProfileSet();
const byId = (id) => profileSet.find((g) => g.id === id);

describe('motifs: utilidades', () => {
  test('toSpanishSan traduce letras de piezas', () => {
    assert.equal(toSpanishSan('Nxe5+'), 'Cxe5+');
    assert.equal(toSpanishSan('Qh7#'), 'Dh7#');
    assert.equal(toSpanishSan('Kxf2'), 'Rxf2');
    assert.equal(toSpanishSan('Rad1'), 'Tad1');
    assert.equal(toSpanishSan('Bb5'), 'Ab5');
    assert.equal(toSpanishSan('e8=Q+'), 'e8=D+');
    assert.equal(toSpanishSan('O-O-O'), 'O-O-O');
    assert.equal(toSpanishSan('exd5'), 'exd5');
  });

  test('material y líneas', () => {
    const start = new Chess().fen();
    assert.equal(materialFor(start, 'w'), 0);
    // 1.e4 d5 2.exd5: las blancas ganan un peón si nadie recaptura
    const fen = new Chess('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2').fen();
    assert.equal(lineMaterialSwing(fen, ['exd5', 'Qxd5'], 'w', 2).swing, 0);
    // Si la línea corta en la captura y la casilla está defendida, se asume la recaptura.
    assert.equal(lineMaterialSwing(fen, ['exd5'], 'w', 1).swing, 0);
    assert.equal(parseBaseTime('180+2'), 180);
    assert.equal(parseBaseTime('1/86400'), null);
  });
});

describe('motifs: etiquetas sembradas', () => {
  test('pieza colgada en el final con 15 s: hanging_piece + time_pressure + endgame_technique', () => {
    const g = makeEndgameCollapse({ id: 't-hang', opening: { eco: 'C50', name: 'Italian Game' }, openingMoves: ITALIAN });
    const a = annotateAnalysis(g);
    const m = a.moves[g.meta.hangPly - 1];
    assert.equal(m.ply, g.meta.hangPly);
    assert.ok(m.isUser);
    assert.equal(m.clockSec, 15);
    for (const t of ['hanging_piece', 'time_pressure', 'endgame_technique']) assert.ok(m.tags.includes(t), `falta ${t}: ${m.tags}`);
    assert.ok(!m.tags.includes('rushed'));
    // Las jugadas de apertura (todas las mejores) no tienen problemas.
    const openingProblems = a.moves.filter((x) => x.isUser && x.ply <= 16 && x.tags.some((t) => !['found_tactic', 'found_mate', 'good_defense', 'punished_error'].includes(t)));
    assert.deepEqual(openingProblems, []);
    // Las jugadas del rival no se etiquetan.
    assert.ok(a.moves.filter((x) => !x.isUser).every((x) => x.tags.length === 0));
  });

  test('mate en una perdido (Dxh7#): missed_mate', () => {
    const g = makeMissedMate();
    const a = annotateAnalysis(g);
    const m = a.moves[g.meta.missPly - 1];
    assert.equal(m.bestMoveSan, 'Qxh7#');
    assert.ok(new Chess(m.fenBefore).moves().includes('Qxh7#'), 'la posición real tiene Dxh7#');
    assert.ok(m.tags.includes('missed_mate'), m.tags.join(','));
    assert.ok(a.gameTags.includes('threw_win'));
  });

  test('victoria convertida: converted + clean_game + punished_error', () => {
    const a = annotateAnalysis(makeConvertedWin({ id: 't-conv' }));
    assert.ok(a.gameTags.includes('converted'), a.gameTags.join(','));
    assert.ok(a.gameTags.includes('clean_game'));
    assert.ok(a.moves.some((m) => m.isUser && m.tags.includes('punished_error')));
    const problems = a.moves.filter((m) => m.isUser).flatMap((m) => m.tags).filter((t) => !['punished_error', 'found_tactic', 'found_mate', 'good_defense'].includes(t));
    assert.deepEqual(problems, []);
  });

  test('material gratis no tomado: missed_capture', () => {
    const s = new GameScript({ userColor: 'white', startEval: 30 });
    s.play('e4', { ue: 30 }); s.play('e5', { ue: 30 }); s.play('Nf3', { ue: 30 });
    s.play('Qg5', { ue: 900 }); // la dama negra queda colgada
    s.play('a3', { ue: 40, best: 'Nxg5', bestLine: ['Nxg5'], secondBestCp: 40 });
    const g = s.build({ id: 't-cap', result: 'draw', resultDetail: 'agreed' });
    const m = annotateAnalysis(g).moves[4];
    assert.ok(m.tags.includes('missed_capture'), m.tags.join(','));
    assert.ok(!m.tags.includes('missed_tactic'));
  });

  test('horquilla no vista (Cc7+): missed_tactic; y encontrada: found_tactic', () => {
    const fen = 'r3k3/8/8/1N6/8/8/8/4K3 w - - 0 40';
    const miss = new GameScript({ userColor: 'white', initialFen: fen, startEval: 500 });
    miss.play('Kd2', { ue: 0, best: 'Nc7+', bestLine: ['Nc7+', 'Kd7', 'Nxa8'], secondBestCp: 0 });
    const m1 = annotateAnalysis(miss.build({ id: 't-fork1', result: 'draw', resultDetail: 'agreed' })).moves[0];
    assert.ok(m1.tags.includes('missed_tactic'), m1.tags.join(','));

    const found = new GameScript({ userColor: 'white', initialFen: fen, startEval: 500 });
    found.play('Nc7+', { ue: 500, bestLine: ['Nc7+', 'Kd7', 'Nxa8'], secondBestCp: 0 });
    const m2 = annotateAnalysis(found.build({ id: 't-fork2', result: 'win', resultDetail: 'resigned' })).moves[0];
    assert.ok(m2.tags.includes('found_tactic'), m2.tags.join(','));
  });

  test('allowed_mate, rushed, opening_mistake, threw_advantage y good_defense', () => {
    const s = new GameScript({ userColor: 'white', startEval: 400 });
    s.play('e4', { ue: 400, spent: 3 });
    s.play('e5', { ue: 400 });
    // Error grave rapidísimo con reloj holgado, en la apertura, tirando una ventaja.
    s.play('Qh5', { ue: -300, spent: 1 });
    s.play('Nc6', { ue: -300 });
    s.play('Qxf7+', { ue: -(MATE_CP - 30), spent: 10 }); // después de esto el rival tiene mate
    const a = annotateAnalysis(s.build({ id: 't-misc', result: 'loss', resultDetail: 'checkmated', timeControl: '600' }));
    const q = a.moves[2];
    for (const t of ['rushed', 'opening_mistake', 'threw_advantage']) assert.ok(q.tags.includes(t), `falta ${t}: ${q.tags}`);
    assert.ok(a.moves[4].tags.includes('allowed_mate'), a.moves[4].tags.join(','));

    const d = new GameScript({ userColor: 'black', startEval: -300 });
    ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd3'].forEach((san) => d.play(san, { ue: -300 }));
    d.play('d6', { ue: -300, secondBestCp: -450 }); // única jugada en posición difícil (ply 10, ya no es teoría)
    const dm = annotateAnalysis(d.build({ id: 't-def', result: 'draw', resultDetail: 'agreed' })).moves[9];
    assert.equal(dm.classification, 'best');
    assert.ok(dm.tags.includes('good_defense'), dm.tags.join(','));
  });

  test('tagGame en partida sin jugadas del usuario devuelve []', () => {
    assert.deepEqual(tagGame({ moves: [] }), []);
    assert.deepEqual(tagMove({}, {}), []);
  });
});

describe('coach: informe de partida', () => {
  test('pieza colgada: momento clave con texto en español y notación española', () => {
    const g = byId('g-end1');
    const r = buildGameReport(g);
    assert.equal(r.gameId, 'g-end1');
    assertSpanish(r.headline, 'headline');
    assertSpanish(r.summary, 'summary');
    const km = r.keyMoments.find((k) => k.ply === g.meta.hangPly);
    assert.ok(km, 'la pieza colgada es un momento clave');
    assert.equal(km.kind, 'error');
    assert.match(km.text, /Jugaste \d+\.\S+\?\?/);
    assert.match(km.text, /colgad/);
    assert.match(km.text, /Lo correcto era/);
    assert.match(km.text, /15 s/);
    assert.ok(km.tags.includes('hanging_piece'));
    assert.ok(!/[NBRQK][a-h1-8x]/.test(km.text.replace(/rival_\S+/g, '')), `SAN sin traducir: ${km.text}`);
    assert.ok(r.keyMoments.length >= 1 && r.keyMoments.length <= 8);
    for (const k of r.keyMoments) assertSpanish(k.text, `momento ${k.ply}`);
    for (const list of [r.strengths, r.improvements, r.tips]) {
      assert.ok(list.length > 0);
      list.forEach((t) => assertSpanish(t, 'lista'));
    }
    assert.ok(r.improvements.some((t) => /colgad/.test(t)));
  });

  test('mate perdido: el texto muestra Dxh7# y el error del rival como punto de inflexión', () => {
    const r = buildGameReport(byId('g-mate'));
    const err = r.keyMoments.find((k) => k.kind === 'error');
    assert.match(err.text, /Dxh7#/);
    assert.match(err.text, /mate en una/);
    assert.ok(r.keyMoments.some((k) => k.kind === 'turning_point' && k.ply === 22));
    assert.match(r.headline, /Tablas/);
  });

  test('victoria limpia: titular y virtudes', () => {
    const r = buildGameReport(byId('g-qgd1'));
    assert.match(r.headline, /Victoria limpia/);
    assert.ok(r.strengths.some((s) => /Convertiste/.test(s)));
    assert.ok(r.keyMoments.some((k) => k.kind === 'highlight'));
    r.keyMoments.forEach((k) => assertSpanish(k.text));
  });
});

describe('coach: perfil', () => {
  const profile = buildProfile(profileSet, { username: 'demo_player' });

  test('estructura y resumen', () => {
    assert.equal(profile.username, 'demo_player');
    assert.equal(profile.gamesAnalyzed, profileSet.length);
    assert.equal(profile.overview.wins + profile.overview.losses + profile.overview.draws, profileSet.length);
    assert.ok(profile.overview.byColor.white.games > 0 && profile.overview.byColor.black.games > 0);
    assert.ok(profile.overview.byTimeClass.blitz);
    assert.equal(profile.overview.ratingHistory.length, profileSet.length);
    for (const p of ['opening', 'middlegame', 'endgame']) assert.ok(profile.phases[p].moves > 0);
    assert.ok(profile.phases.endgame.acpl > profile.phases.opening.acpl * 3);
    assert.ok(profile.motifs.hanging_piece.count >= 4);
    assert.ok(profile.motifs.time_pressure.count >= 4);
    assert.ok(profile.motifs.missed_mate.examples.some((e) => e.gameId === 'g-mate'));
    assert.equal(profile.timeManagement.timeoutLosses, 2);
    assert.ok(profile.timeManagement.pctErrorsUnderPressure >= 50);
    const sic = profile.openings.find((o) => o.eco === 'B90');
    assert.deepEqual([sic.color, sic.games, sic.losses], ['black', 3, 3]);
  });

  test('las debilidades principales son el final y el reloj', () => {
    const top2 = profile.weaknesses.slice(0, 2).map((w) => w.id).sort();
    assert.deepEqual(top2, ['phase_endgame', 'time_pressure']);
    const ids = profile.weaknesses.map((w) => w.id);
    assert.ok(ids.includes('opening_B90_black'), 'Siciliana con negras (0/3) es debilidad');
    assert.ok(ids.includes('hanging_pieces'));
    // ordenadas por severidad
    for (let i = 1; i < profile.weaknesses.length; i++) assert.ok(profile.weaknesses[i - 1].severity >= profile.weaknesses[i].severity);
    for (const w of profile.weaknesses) {
      assertText(w.title, w.id); assertSpanish(w.detail, w.id); assertSpanish(w.recommendation, w.id);
      assert.ok(w.severity >= 0 && w.severity <= 100);
      assert.ok(Array.isArray(w.exerciseThemes) && w.exerciseThemes.length > 0);
      assert.ok(Array.isArray(w.evidence));
      for (const e of w.evidence) assert.ok(profileSet.some((g) => g.id === e.gameId), `evidencia inválida ${e.gameId}`);
    }
    const endgame = profile.weaknesses.find((w) => w.id === 'phase_endgame');
    assert.ok(endgame.evidence.length >= 3);
    assert.ok(endgame.exerciseThemes.includes('endgame'));
    assert.ok(profile.weaknesses.find((w) => w.id === 'time_pressure').exerciseThemes.includes('time_pressure'));
  });

  test('virtudes: apertura sólida y el Gambito de Dama', () => {
    const ids = profile.strengths.map((s) => s.id);
    assert.ok(ids.includes('phase_opening'), ids.join(','));
    assert.ok(ids.includes('opening_D53_white'), ids.join(','));
    for (const s of profile.strengths) {
      assertText(s.title, s.id); assertSpanish(s.detail, s.id);
      assert.ok(s.score >= 0 && s.score <= 100);
    }
    assert.ok(!profile.weaknesses.some((w) => w.id === 'phase_opening'));
  });

  test('plan de entrenamiento y carta', () => {
    assert.ok(profile.trainingPlan.length >= 3 && profile.trainingPlan.length <= 5);
    profile.trainingPlan.forEach((p, i) => {
      assert.equal(p.priority, i + 1);
      assertSpanish(p.text); assertText(p.focus);
      assert.ok(['missed_tactic', 'missed_mate', 'missed_capture', 'blunder_fix', 'endgame', 'opening', 'time_pressure'].includes(p.exerciseTheme));
    });
    assert.deepEqual(profile.trainingPlan.slice(0, 2).map((p) => p.exerciseTheme).sort(), ['endgame', 'time_pressure']);
    assertSpanish(profile.message, 'message');
    assert.match(profile.message, /Los finales|Manejo del reloj/);
  });

  test('tendencia y casos borde', () => {
    const empty = buildProfile([], { username: 'nadie' });
    assert.equal(empty.gamesAnalyzed, 0);
    assert.deepEqual(empty.weaknesses, []);
    assertSpanish(empty.message);
    const one = buildProfile([byId('g-end1')], { username: 'demo_player' });
    assert.equal(one.gamesAnalyzed, 1);
    assert.ok(one.trainingPlan.length >= 3);
    // Con una sola partida no se declaran virtudes de repertorio.
    assert.ok(!one.strengths.some((s) => s.id.startsWith('opening_')));
  });

  test('la mejora en precisión se detecta como virtud', () => {
    const t = (d) => Date.UTC(2026, 9, 1) + d * 86400000;
    const early = ['g-end1', 'g-end2', 'g-end3'].map((id, i) => ({ ...byId(id), id: `tr-${i}`, endTime: t(i) }));
    const late = ['g-qgd1', 'g-qgd2', 'g-qgd3'].map((id, i) => ({ ...byId(id), id: `tr-${i + 3}`, endTime: t(i + 3) }));
    const p = buildProfile([...late, ...early], { username: 'demo_player' });
    assert.ok(p.accuracyTrend.delta > 0);
    assert.ok(p.strengths.some((s) => s.id === 'improving'), p.strengths.map((s) => s.id).join(','));
  });
});

describe('narrator', () => {
  const profile = buildProfile(profileSet, { username: 'demo_player' });

  test('sin API key usa la plantilla', async () => {
    const saved = config.anthropicApiKey;
    config.anthropicApiKey = '';
    try {
      const letter = await narrateProfile(profile);
      assert.equal(letter, templateProfileLetter(profile));
      assertSpanish(letter);
      const g = byId('g-end1');
      const text = await narrateGame(buildGameReport(g), g);
      assertSpanish(text);
      assert.match(text, /momento clave/i);
    } finally {
      config.anthropicApiKey = saved;
    }
  });

  test('con API key: usa Claude y cae a plantilla si falla', async () => {
    const saved = config.anthropicApiKey;
    config.anthropicApiKey = 'test-key';
    try {
      let req;
      const okFetch = async (url, opts) => {
        req = { url, opts };
        return { ok: true, json: async () => ({ content: [{ type: 'text', text: '¡Hola! Carta de Claude.' }] }) };
      };
      assert.equal(await narrateProfile(profile, { fetchImpl: okFetch }), '¡Hola! Carta de Claude.');
      assert.equal(req.url, 'https://api.anthropic.com/v1/messages');
      assert.equal(req.opts.headers['x-api-key'], 'test-key');
      assert.equal(req.opts.headers['anthropic-version'], '2023-06-01');
      const body = JSON.parse(req.opts.body);
      assert.equal(body.model, config.anthropicModel);
      assert.ok(body.max_tokens >= 500);

      const failFetch = async () => { throw new Error('sin red'); };
      assert.equal(await narrateProfile(profile, { fetchImpl: failFetch }), templateProfileLetter(profile));
      const badStatus = async () => ({ ok: false, status: 500, json: async () => ({}) });
      const g = byId('g-mate');
      const r = buildGameReport(g);
      assertSpanish(await narrateGame(r, g, { fetchImpl: badStatus }));
      // Nunca lanza, ni con datos rotos.
      assertSpanish(await narrateGame(null, null, { fetchImpl: failFetch }));
      assertSpanish(await narrateProfile(null, { fetchImpl: failFetch }));
    } finally {
      config.anthropicApiKey = saved;
    }
  });
});
