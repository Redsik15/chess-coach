// Persistencia simple en archivos JSON: <dir>/<usuario>/...
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    if (err instanceof SyntaxError) return fallback;
    throw err;
  }
}

let tmpCounter = 0;
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${tmpCounter++}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const safeId = (id) => String(id).replace(/[^a-zA-Z0-9_.-]/g, '_');

export class Store {
  constructor({ dir = config.dataDir } = {}) {
    this.dir = dir;
    this.username = null;
  }

  setUser(username) {
    const u = String(username || '').trim().toLowerCase();
    if (!u) throw new Error('Falta el nombre de usuario.');
    this.username = u;
    return this;
  }

  get userDir() {
    if (!this.username) throw new Error('Store: no hay usuario seleccionado (llamá a setUser).');
    return path.join(this.dir, this.username.replace(/[^a-z0-9_.-]/g, '_'));
  }

  _file(name) {
    return path.join(this.userDir, name);
  }

  get analysesDir() {
    return path.join(this.userDir, 'analyses');
  }

  // --- Análisis ---
  getAnalysis(id) {
    return readJson(path.join(this.analysesDir, `${safeId(id)}.json`), null);
  }

  saveAnalysis(a) {
    if (!a || a.id == null) throw new Error('Store.saveAnalysis: falta id.');
    writeJsonAtomic(path.join(this.analysesDir, `${safeId(a.id)}.json`), a);
    return a;
  }

  hasAnalysis(id) {
    return fs.existsSync(path.join(this.analysesDir, `${safeId(id)}.json`));
  }

  listAnalyses() {
    let files = [];
    try {
      files = fs.readdirSync(this.analysesDir).filter((f) => f.endsWith('.json'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    return files
      .map((f) => readJson(path.join(this.analysesDir, f), null))
      .filter(Boolean)
      .sort((a, b) => (b.endTime || 0) - (a.endTime || 0));
  }

  // --- Perfil ---
  getProfile() {
    return readJson(this._file('profile.json'), null);
  }

  saveProfile(p) {
    writeJsonAtomic(this._file('profile.json'), p);
    return p;
  }

  // --- Ejercicios ---
  getExercises() {
    return readJson(this._file('exercises.json'), []);
  }

  saveExercises(list) {
    writeJsonAtomic(this._file('exercises.json'), list || []);
    return list;
  }

  updateExercise(ex) {
    const list = this.getExercises();
    const i = list.findIndex((e) => e.id === ex.id);
    if (i >= 0) list[i] = ex;
    else list.push(ex);
    this.saveExercises(list);
    return ex;
  }

  // --- Ajustes ---
  getSettings() {
    return readJson(this._file('settings.json'), { username: this.username, watch: false });
  }

  saveSettings(s) {
    writeJsonAtomic(this._file('settings.json'), s);
    return s;
  }

  // --- Partidas vistas (para el Vigilante) ---
  getSeenGameIds() {
    return readJson(this._file('seen.json'), []);
  }

  addSeenGameIds(ids) {
    const set = new Set(this.getSeenGameIds());
    for (const id of ids || []) set.add(id);
    const list = [...set];
    writeJsonAtomic(this._file('seen.json'), list);
    return list;
  }
}

export default Store;
