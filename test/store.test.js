import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/storage/store.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chess-coach-store-'));

test('valores por defecto cuando no hay archivos', () => {
  const s = new Store({ dir: tmpDir() }).setUser('Demo_Player');
  assert.deepEqual(s.listAnalyses(), []);
  assert.equal(s.getAnalysis('nope'), null);
  assert.equal(s.hasAnalysis('nope'), false);
  assert.equal(s.getProfile(), null);
  assert.deepEqual(s.getExercises(), []);
  assert.deepEqual(s.getSeenGameIds(), []);
  assert.equal(s.getSettings().watch, false);
});

test('análisis: guardar, leer y listar por endTime desc', () => {
  const dir = tmpDir();
  const s = new Store({ dir });
  s.setUser('Demo_Player');
  s.saveAnalysis({ id: 'g1', endTime: 1000, moves: [] });
  s.saveAnalysis({ id: 'g/3', endTime: 3000, moves: [] });
  s.saveAnalysis({ id: 'g2', endTime: 2000, moves: [] });
  assert.ok(fs.existsSync(path.join(dir, 'demo_player')), 'carpeta en minúsculas');
  assert.equal(s.hasAnalysis('g2'), true);
  assert.equal(s.getAnalysis('g/3').endTime, 3000);
  assert.deepEqual(s.listAnalyses().map((a) => a.id), ['g/3', 'g2', 'g1']);
  // sobrescribir
  s.saveAnalysis({ id: 'g1', endTime: 5000 });
  assert.equal(s.listAnalyses()[0].id, 'g1');
  // sin temporales sueltos
  const leftovers = fs.readdirSync(path.join(dir, 'demo_player', 'analyses')).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('perfil, ejercicios, ajustes y partidas vistas', () => {
  const s = new Store({ dir: tmpDir() }).setUser('x');
  s.saveProfile({ username: 'x', gamesAnalyzed: 3 });
  assert.equal(s.getProfile().gamesAnalyzed, 3);

  s.saveExercises([{ id: 'a', srs: { box: 0 } }, { id: 'b', srs: { box: 0 } }]);
  s.updateExercise({ id: 'b', srs: { box: 2 } });
  s.updateExercise({ id: 'c', srs: { box: 0 } });
  const ex = s.getExercises();
  assert.deepEqual(ex.map((e) => e.id), ['a', 'b', 'c']);
  assert.equal(ex[1].srs.box, 2);

  s.saveSettings({ username: 'x', watch: true });
  assert.deepEqual(s.getSettings(), { username: 'x', watch: true });

  s.addSeenGameIds(['1', '2']);
  s.addSeenGameIds(['2', '3']);
  assert.deepEqual(s.getSeenGameIds(), ['1', '2', '3']);
});

test('usuarios separados', () => {
  const dir = tmpDir();
  const s = new Store({ dir });
  s.setUser('a').saveProfile({ who: 'a' });
  s.setUser('b');
  assert.equal(s.getProfile(), null);
  s.setUser('A');
  assert.equal(s.getProfile().who, 'a');
});
