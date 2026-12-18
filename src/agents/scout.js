// Scout (explorador): habla con la API pública de chess.com.
// Solo descarga datos; nunca evalúa partidas.
import { config } from '../config.js';

export class ScoutError extends Error {
  constructor(message, { status = null, url = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'ScoutError';
    this.status = status;
    this.url = url;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Scout {
  constructor({ baseUrl = config.chessComBaseUrl, fetchImpl = fetch, retries = 3, backoffMs = 500, timeoutMs = 15000 } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.retries = retries;
    this.backoffMs = backoffMs;
    this.timeoutMs = timeoutMs;
  }

  /** Re-basa una URL absoluta (p.ej. de /games/archives) sobre baseUrl usando solo el path. */
  rebase(url) {
    try {
      const u = new URL(url);
      return this.baseUrl + u.pathname;
    } catch {
      return this.baseUrl + (url.startsWith('/') ? url : '/' + url);
    }
  }

  async _get(pathOrUrl, { allow404 = false } = {}) {
    const url = /^https?:\/\//.test(pathOrUrl) ? pathOrUrl : this.baseUrl + pathOrUrl;
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await sleep(this.backoffMs * 2 ** (attempt - 1));
      let res;
      try {
        const opts = { headers: { 'User-Agent': 'chess-coach/1.0', Accept: 'application/json' } };
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) opts.signal = AbortSignal.timeout(this.timeoutMs);
        res = await this.fetchImpl(url, opts);
      } catch (err) {
        lastErr = new ScoutError(`No se pudo conectar con chess.com (${err.message || err}).`, { status: null, url, cause: err });
        continue;
      }
      if (res.ok) {
        try {
          return await res.json();
        } catch (err) {
          throw new ScoutError('chess.com devolvió una respuesta que no se pudo leer.', { status: res.status, url, cause: err });
        }
      }
      if (res.status === 404) {
        if (allow404) return null;
        throw new ScoutError('No se encontró el jugador o el recurso en chess.com. Revisá el nombre de usuario.', { status: 404, url });
      }
      if (res.status === 429 || res.status >= 500) {
        lastErr = new ScoutError(
          res.status === 429
            ? 'chess.com está limitando las consultas (demasiadas peticiones). Probá de nuevo en un rato.'
            : `chess.com respondió con un error del servidor (${res.status}). Probá de nuevo más tarde.`,
          { status: res.status, url },
        );
        const ra = Number(res.headers?.get?.('retry-after'));
        if (res.status === 429 && ra > 0 && ra < 30) await sleep(ra * 1000);
        continue;
      }
      throw new ScoutError(`chess.com respondió con un error inesperado (${res.status}).`, { status: res.status, url });
    }
    throw lastErr;
  }

  _user(username) {
    const u = String(username || '').trim().toLowerCase();
    if (!u) throw new ScoutError('Falta el nombre de usuario de chess.com.', { status: 400 });
    return encodeURIComponent(u);
  }

  async getProfile(username) {
    return this._get(`/pub/player/${this._user(username)}`);
  }

  async getStats(username) {
    return this._get(`/pub/player/${this._user(username)}/stats`);
  }

  async listArchives(username) {
    const data = await this._get(`/pub/player/${this._user(username)}/games/archives`);
    const list = (data?.archives || []).map((a) => this.rebase(a));
    const key = (u) => {
      const m = u.match(/\/(\d{4})\/(\d{1,2})\/?$/);
      return m ? Number(m[1]) * 100 + Number(m[2]) : 0;
    };
    return list.sort((a, b) => key(a) - key(b));
  }

  async getMonth(username, year, month) {
    const mm = String(month).padStart(2, '0');
    const data = await this._get(`/pub/player/${this._user(username)}/games/${year}/${mm}`);
    return data?.games || [];
  }

  async _getArchiveUrl(url) {
    const data = await this._get(this.rebase(url));
    return data?.games || [];
  }

  async getRecentGames(username, { months = 3, limit = 50 } = {}) {
    const archives = await this.listArchives(username);
    const picked = archives.slice(-Math.max(1, months)).reverse();
    const out = [];
    for (const url of picked) {
      const games = await this._getArchiveUrl(url);
      const ok = games
        .filter((g) => (g.rules || 'chess') === 'chess' && g.pgn)
        .sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
      out.push(...ok);
      if (out.length >= limit) break;
    }
    out.sort((a, b) => (b.end_time || 0) - (a.end_time || 0));
    return out.slice(0, limit);
  }

  async getOngoingDailyGames(username) {
    const data = await this._get(`/pub/player/${this._user(username)}/games`, { allow404: true });
    return data?.games || [];
  }
}

export default Scout;
