// Interfaz de Chess Coach (SPA sin build). Todo en español.
import { Chess } from '/vendor/chess.js';
import { Board, renderEvalGraph } from '/board.js';

// ---------------------------------------------------------------- utilidades
/** Notación algebraica en español: R(ey) D(ama) T(orre) A(lfil) C(aballo). */
const esSan = (san) => String(san ?? '').replace(/[KQRBN]/g, (c) => ({ K: 'R', Q: 'D', R: 'T', B: 'A', N: 'C' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const pct = (x, d = 0) => (x == null || Number.isNaN(x) ? '—' : `${Number(x).toFixed(d)}%`);
const num = (x, d = 1) => (x == null || Number.isNaN(Number(x)) ? '—' : Number(x).toFixed(d).replace(/\.0+$/, ''));
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');

const CLASS_ES = { book: 'teoría', best: 'mejor', excellent: 'excelente', good: 'buena', inaccuracy: 'imprecisión', mistake: 'error', blunder: 'error grave' };
const CLASS_ICON = { book: '📖', best: '★', excellent: '!', good: '✓', inaccuracy: '?!', mistake: '?', blunder: '??' };
const PHASE_ES = { opening: 'Apertura', middlegame: 'Medio juego', endgame: 'Final' };
const RESULT_ES = { win: 'Victoria', loss: 'Derrota', draw: 'Tablas' };
const TC_ES = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rápidas', daily: 'Diarias', classical: 'Clásicas' };
const DETAIL_ES = {
  checkmated: 'por mate', resigned: 'por abandono', timeout: 'por tiempo', agreed: 'de mutuo acuerdo', repetition: 'por repetición',
  stalemate: 'por ahogado', insufficient: 'por material insuficiente', '50move': 'por regla de 50 jugadas',
  timevsinsufficient: 'tiempo vs material insuficiente', abandoned: 'por abandono de la partida', win: '',
};
const TAG_ES = {
  hanging_piece: 'pieza colgada', missed_capture: 'captura perdida', missed_mate: 'mate perdido', allowed_mate: 'permitió mate',
  missed_tactic: 'táctica perdida', time_pressure: 'apuro de tiempo', rushed: 'jugada apurada', endgame_technique: 'técnica de finales',
  opening_mistake: 'error de apertura', threw_advantage: 'ventaja desperdiciada', good_defense: 'buena defensa', converted: 'ventaja convertida',
  found_mate: 'encontró el mate', found_tactic: 'encontró la táctica', punished_error: 'castigó el error', comeback: 'remontada',
  clean_game: 'partida limpia', outplayed_opponent: 'superó al rival', threw_win: 'regaló la victoria', time_loss: 'perdió por tiempo',
  decided_by_blunder: 'decidida por un error grave',
};
const THEME_ES = {
  missed_tactic: 'Táctica', missed_mate: 'Mate', missed_capture: 'Captura', blunder_fix: 'Corregí el error', endgame: 'Final',
  opening: 'Apertura', time_pressure: 'Apuro de tiempo', hanging_piece: 'Pieza colgada',
};
const tagEs = (t) => { const k = String(t).replace(/^game:/, ''); return TAG_ES[k] || k.replace(/_/g, ' '); };

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* sin cuerpo */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Error ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(title, text = '', { type = 'info', timeout = 6000, actions = [] } = {}) {
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.innerHTML = `<b>${esc(title)}</b>${text ? `<div class="small">${esc(text)}</div>` : ''}`;
  if (actions.length) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const a of actions) {
      const b = document.createElement('button');
      b.className = 'btn-sm ' + (a.primary ? 'btn-primary' : '');
      b.textContent = a.label;
      b.onclick = () => { a.onClick(); t.remove(); };
      row.appendChild(b);
    }
    t.appendChild(row);
  }
  $('#toasts').appendChild(t);
  if (timeout) setTimeout(() => t.remove(), timeout);
  return t;
}

function isDue(ex) {
  const d = ex?.srs?.dueAt;
  if (!d) return true;
  const t = typeof d === 'number' ? d : Date.parse(d);
  return Number.isNaN(t) || t <= Date.now();
}

function kingInCheckSquare(fen) {
  try {
    const c = new Chess(fen);
    if (!c.inCheck()) return null;
    const turn = c.turn();
    for (const row of c.board()) for (const sq of row) if (sq && sq.type === 'k' && sq.color === turn) return sq.square;
  } catch { /* fen raro */ }
  return null;
}

/** Texto del narrador sin repetir el titular al principio. */
function narrativeText(report) {
  const n = String(report?.narrative || '');
  const h = String(report?.headline || '').replace(/[.\s]+$/, '');
  return h && n.startsWith(h) ? n.slice(h.length).replace(/^[\s.:—-]+/, '') : n;
}

const uciToMove = (uci) => (uci && uci.length >= 4 ? { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] } : null);

// ---------------------------------------------------------------- estado global
const S = {
  server: null,          // /api/state
  games: null,           // cache /api/games
  job: null,
  liveReports: [],       // informes recibidos en esta sesión (analysis-ready)
  route: null,
  cleanup: null,         // función de limpieza de la vista actual
};

async function refreshState() {
  try {
    S.server = await api('GET', '/api/state');
  } catch (err) {
    S.server = S.server || { username: null };
    toast('No pude hablar con el servidor', err.message, { type: 'error' });
  }
  updateChrome();
  return S.server;
}

function updateChrome() {
  const st = S.server || {};
  const chip = $('#user-chip');
  if (st.username) {
    chip.classList.remove('hidden');
    chip.innerHTML = `<span aria-hidden="true">♟&#xFE0E;</span> <span>${esc(st.username)}</span>`;
  } else chip.classList.add('hidden');
  const badge = $('#due-badge');
  if (st.exercisesDue) { badge.textContent = st.exercisesDue; badge.classList.remove('hidden'); } else badge.classList.add('hidden');
  $('#live-dot').classList.toggle('hidden', !st.watching);
  const job = st.job;
  if (job && job.status === 'running') showJob(job);
}

function showJob(p) {
  S.job = p;
  const bar = $('#job-bar');
  bar.classList.remove('hidden');
  $('#job-text').textContent = p.message || 'Trabajando…';
  const percent = p.percent ?? (p.total ? (p.done / p.total) * 100 : 0);
  $('#job-fill').style.width = `${Math.max(2, Math.min(100, percent))}%`;
  // Progreso también dentro de la vista de inicio, si está.
  const inl = $('#inline-progress');
  if (inl) {
    inl.classList.remove('hidden');
    $('.progress-fill', inl).style.width = `${Math.max(2, Math.min(100, percent))}%`;
    $('.job-text', inl).textContent = p.message || '';
  }
}
function hideJob() { $('#job-bar').classList.add('hidden'); S.job = null; }

// ---------------------------------------------------------------- SSE
function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('progress', (e) => {
    const p = JSON.parse(e.data);
    if (p.status === 'running' || p.status == null) showJob(p);
  });
  es.addEventListener('job-done', async (e) => {
    const j = JSON.parse(e.data);
    hideJob();
    S.games = null;
    await refreshState();
    if (j.status === 'error') toast('El análisis falló', j.error || '', { type: 'error', timeout: 10000 });
    else {
      toast('¡Análisis listo!', j.message || `${j.analyzed ?? ''} partidas analizadas`, {
        type: 'success', actions: [{ label: 'Ver mi perfil', primary: true, onClick: () => (location.hash = '#/perfil') }],
      });
      if (['inicio', 'perfil', 'partidas', 'entrenamiento'].includes(S.route?.name)) render();
    }
  });
  es.addEventListener('game-detected', (e) => {
    const d = JSON.parse(e.data);
    toast('Terminaste una partida', `Ahora sí: analizando tu partida vs ${d.opponent || 'tu rival'}…`, { timeout: 5000 });
  });
  es.addEventListener('analysis-ready', async (e) => {
    const d = JSON.parse(e.data);
    S.liveReports = [d, ...S.liveReports.filter((r) => r.gameId !== d.gameId)].slice(0, 10);
    S.games = null;
    hideJob();
    await refreshState();
    toast('Tu informe post-partida está listo', d.headline || '', {
      type: 'success', timeout: 15000,
      actions: [{ label: 'Ver informe', primary: true, onClick: () => (location.hash = `#/partida/${encodeURIComponent(d.gameId)}`) }],
    });
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification('Chess Coach: partida analizada', { body: d.headline || 'Tu informe está listo.', tag: d.gameId });
        n.onclick = () => { window.focus(); location.hash = `#/partida/${encodeURIComponent(d.gameId)}`; };
      } catch { /* algunos navegadores no permiten */ }
    }
    if (S.route?.name === 'envivo') render();
  });
  es.addEventListener('watch-status', (e) => {
    const w = JSON.parse(e.data);
    if (S.server) { S.server.watch = w; S.server.watching = w.running; }
    updateChrome();
    if (S.route?.name === 'envivo') updateLiveStatus();
  });
  es.addEventListener('ongoing', (e) => {
    const o = JSON.parse(e.data);
    if (S.server) S.server.ongoing = o;
    if (S.route?.name === 'envivo') updateLiveStatus();
  });
  es.addEventListener('error', (e) => {
    if (!e.data) return; // error de conexión: EventSource reintenta solo
    const d = JSON.parse(e.data);
    toast('Aviso', d.message || 'Algo salió mal', { type: 'error', timeout: 8000 });
  });
}

// ---------------------------------------------------------------- router
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '') || 'inicio';
  const [pathPart, query = ''] = h.split('?');
  const parts = pathPart.split('/').map(decodeURIComponent);
  const params = Object.fromEntries(new URLSearchParams(query));
  return { name: parts[0] || 'inicio', arg: parts[1], params };
}

async function render() {
  if (S.cleanup) { try { S.cleanup(); } catch { /* */ } S.cleanup = null; }
  const route = parseRoute();
  S.route = route;
  const tab = route.name === 'partida' ? 'partidas' : route.name;
  document.querySelectorAll('.tabs a').forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const needsUser = ['perfil', 'partidas', 'partida', 'entrenamiento', 'envivo'];
  if (needsUser.includes(route.name) && !S.server?.username) {
    main.innerHTML = emptyState('👋', 'Primero contame quién sos', 'Elegí tu usuario de chess.com en Inicio para empezar.', '#/inicio', 'Ir a Inicio');
    return;
  }
  const views = { inicio: viewHome, perfil: viewProfile, partidas: viewGames, partida: viewGame, entrenamiento: viewTraining, envivo: viewLive };
  const fn = views[route.name] || viewHome;
  main.innerHTML = '<div class="empty"><span class="spinner"></span></div>';
  try {
    await fn(route);
  } catch (err) {
    main.innerHTML = emptyState('⚠️', 'Algo salió mal', err.message, '#/inicio', 'Volver al inicio');
  }
}

function emptyState(icon, title, text, href, label) {
  return `<div class="card empty"><span class="big" aria-hidden="true">${icon}</span><h2>${esc(title)}</h2><p>${esc(text)}</p>${href ? `<a class="btn btn-primary" href="${href}">${esc(label)}</a>` : ''}</div>`;
}

// ---------------------------------------------------------------- 1. Inicio
async function viewHome() {
  const st = S.server || {};
  const running = st.job && st.job.status === 'running';
  main.innerHTML = `
  <section class="hero">
    <div>
      <h1>Tu <span>entrenador de ajedrez</span> personal</h1>
      <p class="muted">Analizo tus partidas de chess.com con Stockfish, encuentro tus errores repetidos y tus virtudes, y te armo ejercicios con posiciones de <strong>tus propias partidas</strong>. Si querés, vigilo cuando jugás y te doy el informe <strong>apenas termina</strong> la partida — nunca durante.</p>
      <div class="card">
        <form id="sync-form" novalidate>
          <div class="form-row">
            <div class="field">
              <label for="username">Tu usuario de chess.com</label>
              <input type="text" id="username" name="username" autocomplete="username" spellcheck="false" placeholder="p. ej. demo_player" value="${esc(st.username || '')}" required>
            </div>
            <div class="field" style="flex:0 1 140px">
              <label for="months">Meses</label>
              <select id="months" name="months">
                <option value="1">Último mes</option>
                <option value="2" selected>2 meses</option>
                <option value="3">3 meses</option>
                <option value="6">6 meses</option>
              </select>
            </div>
            <div class="field" style="flex:0 1 140px">
              <label for="limit">Máx. partidas</label>
              <select id="limit" name="limit">
                <option value="10">10</option>
                <option value="20">20</option>
                <option value="30" selected>30</option>
                <option value="50">50</option>
                <option value="100">100</option>
              </select>
            </div>
          </div>
          <div class="row" style="margin-top:14px">
            <button class="btn-primary" type="submit" id="sync-btn" ${running ? 'disabled' : ''}>♞&#xFE0E; Analizar mis partidas</button>
            <span class="muted small">Cada partida tarda unos segundos (el motor corre en tu compu).</span>
          </div>
          <div id="form-msg"></div>
          <div id="inline-progress" class="${running ? '' : 'hidden'}" style="margin-top:14px">
            <div class="job-text small muted"></div>
            <div class="progress"><div class="progress-fill"></div></div>
          </div>
        </form>
      </div>
      ${st.username && st.gamesAnalyzed ? `
      <div class="row" style="margin-top:14px">
        <a class="btn" href="#/perfil">📊&#xFE0E; Mi perfil</a>
        <a class="btn" href="#/partidas">♟&#xFE0E; ${st.gamesAnalyzed} partidas analizadas</a>
        <a class="btn" href="#/entrenamiento">🎯&#xFE0E; ${st.exercisesDue || 0} ejercicios pendientes</a>
      </div>` : ''}
    </div>
    <div class="hero-board" id="hero-board" aria-hidden="true"></div>
  </section>
  <section class="section">
    <div class="section-title"><h2>Tu equipo de entrenadores</h2><span class="muted small">cada agente tiene un trabajo</span></div>
    <div class="agents">
      <div class="agent"><b>🔭&#xFE0E; Explorador</b>Baja tus partidas públicas de chess.com.</div>
      <div class="agent"><b>🧮&#xFE0E; Analista</b>Pasa cada jugada por Stockfish: precisión, errores, reloj.</div>
      <div class="agent"><b>🧑‍🏫&#xFE0E; Entrenador</b>Encuentra patrones: qué fallás y qué hacés bien.</div>
      <div class="agent"><b>🎯&#xFE0E; Preparador</b>Crea ejercicios con tus posiciones y los repite cuando fallás.</div>
      <div class="agent"><b>✍️&#xFE0E; Narrador</b>Te lo explica en criollo, sin jerga innecesaria.</div>
      <div class="agent"><b>📡&#xFE0E; Vigilante</b>Avisa cuando terminaste. Durante la partida: silencio total.</div>
    </div>
  </section>`;
  const hb = new Board($('#hero-board'), { coordinates: false });
  hb.setPosition('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5', { lastMove: { from: 'f8', to: 'c5' }, arrows: [{ from: 'f3', to: 'g5', color: 'best' }] });
  if (running) showJob(st.job);

  $('#sync-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#form-msg');
    msg.innerHTML = '';
    const username = $('#username').value.trim();
    if (!/^[A-Za-z0-9_-]{3,25}$/.test(username)) {
      msg.innerHTML = '<div class="error-box">Escribí un usuario válido de chess.com (3 a 25 letras, números, "_" o "-").</div>';
      $('#username').focus();
      return;
    }
    const btn = $('#sync-btn');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Buscando…';
    try {
      const u = await api('POST', '/api/user', { username });
      S.games = null;
      const r = await api('POST', '/api/sync', { months: Number($('#months').value), limit: Number($('#limit').value) });
      msg.innerHTML = `<div class="ok-box">¡Hola, ${esc(u.profile?.name || u.username)}! Empecé a analizar tus partidas${r.alreadyRunning ? ' (ya había un análisis en marcha)' : ''}. Podés seguir navegando: te aviso cuando termine.</div>`;
      showJob({ message: 'Preparando…', percent: 1 });
      await refreshState();
    } catch (err) {
      msg.innerHTML = `<div class="error-box">${esc(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.innerHTML = '♞&#xFE0E; Analizar mis partidas';
    }
  });
}

// ---------------------------------------------------------------- 2. Perfil
function sparkline(history) {
  if (!history || history.length < 2) return '<p class="muted small">Necesito más partidas para dibujar tu evolución.</p>';
  const pts = [...history].sort((a, b) => a.endTime - b.endTime);
  const W = 600, H = 90, pad = 6;
  const rs = pts.map((p) => p.rating);
  const min = Math.min(...rs), max = Math.max(...rs);
  const span = Math.max(1, max - min);
  const x = (i) => pad + (i / (pts.length - 1)) * (W - 2 * pad);
  const y = (r) => H - pad - ((r - min) / span) * (H - 2 * pad);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;
  const first = rs[0], last = rs[rs.length - 1], diff = last - first;
  return `
    <svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Evolución del rating de ${first} a ${last}">
      <path class="area" d="${area}"></path><path class="line" d="${line}"></path>
      <circle class="dot" cx="${x(pts.length - 1)}" cy="${y(last)}" r="4"></circle>
    </svg>
    <div class="row small muted"><span>Mín ${min}</span><span>Máx ${max}</span><span class="spacer"></span>
      <span style="color:${diff >= 0 ? 'var(--good)' : 'var(--bad)'}">${diff >= 0 ? '▲' : '▼'} ${Math.abs(diff)} (${first} → ${last})</span></div>`;
}

const accColor = (a) => (a == null ? 'var(--muted)' : a >= 85 ? 'var(--good)' : a >= 70 ? 'var(--accent)' : a >= 55 ? 'var(--warn)' : 'var(--bad)');
const evLink = (ev) => `#/partida/${encodeURIComponent(ev.gameId)}${ev.ply ? `?ply=${ev.ply}` : ''}`;

function evidenceLinks(list, max = 4) {
  if (!list?.length) return '';
  return `<div class="evidence">${list.slice(0, max).map((ev, i) => `<a href="${evLink(ev)}">Ejemplo ${i + 1}${ev.ply ? ` · jugada ${Math.ceil(ev.ply / 2)}` : ''}</a>`).join('')}</div>`;
}

async function viewProfile() {
  let p;
  try { p = await api('GET', '/api/profile'); } catch (err) {
    if (err.status === 404) {
      main.innerHTML = emptyState('📊', 'Todavía no tengo tu perfil', 'Analicemos tus partidas primero.', '#/inicio', 'Analizar mis partidas');
      return;
    }
    throw err;
  }
  const o = p.overview || {};
  const total = (o.wins || 0) + (o.losses || 0) + (o.draws || 0) || 1;
  const byColor = o.byColor || {};
  const byTc = Object.entries(o.byTimeClass || {});
  const phases = p.phases || {};
  const tm = p.timeManagement || {};
  // historial de rating: la cadencia más jugada
  const hist = o.ratingHistory || [];
  const tcCount = {};
  hist.forEach((h) => { tcCount[h.timeClass] = (tcCount[h.timeClass] || 0) + 1; });
  const mainTc = Object.entries(tcCount).sort((a, b) => b[1] - a[1])[0]?.[0];
  const histMain = hist.filter((h) => h.timeClass === mainTc);

  main.innerHTML = `
  <div class="section-title"><h1>Mi perfil</h1><span class="muted">${esc(p.username)} · ${p.gamesAnalyzed || 0} partidas analizadas · ${p.generatedAt ? `actualizado ${fmtDate(Date.parse(p.generatedAt))}` : ''}</span></div>

  ${p.message ? `<div class="card letter-card"><h3>✉️&#xFE0E; Carta de tu entrenador</h3><div class="letter">${esc(p.message)}</div></div>` : ''}

  <div class="grid grid-4 section">
    <div class="card stat"><span class="l">Partidas</span><span class="v">${p.gamesAnalyzed || 0}</span>
      <div class="wld" title="Victorias / tablas / derrotas"><div class="w" style="width:${(o.wins || 0) / total * 100}%"></div><div class="d" style="width:${(o.draws || 0) / total * 100}%"></div><div class="l" style="width:${(o.losses || 0) / total * 100}%"></div></div>
      <span class="l">${o.wins || 0} G · ${o.draws || 0} T · ${o.losses || 0} P</span></div>
    <div class="card stat"><span class="l">% de victorias</span><span class="v">${pct(o.winRate)}</span><span class="l">puntaje global</span></div>
    <div class="card stat"><span class="l">Precisión media</span><span class="v" style="color:${accColor(o.avgAccuracy)}">${pct(o.avgAccuracy, 1)}</span><span class="l">según Stockfish</span></div>
    <div class="card stat"><span class="l">Tiempo por jugada</span><span class="v">${tm.avgTimePerMove != null ? `${num(tm.avgTimePerMove)} s` : '—'}</span><span class="l">${tm.timeoutLosses ? `${tm.timeoutLosses} derrotas por tiempo` : 'sin derrotas por tiempo'}</span></div>
  </div>

  <div class="grid grid-2 section">
    <div class="card">
      <h3>📈&#xFE0E; Evolución del rating ${mainTc ? `<span class="pill">${esc(TC_ES[mainTc] || mainTc)}</span>` : ''}</h3>
      ${sparkline(histMain)}
    </div>
    <div class="card">
      <h3>🧩&#xFE0E; Precisión por fase</h3>
      <div class="bars">
        ${['opening', 'middlegame', 'endgame'].map((ph) => {
          const d = phases[ph] || {};
          return `<div class="bar-row"><span>${PHASE_ES[ph]}</span><div class="bar"><div style="width:${d.accuracy || 0}%;background:${accColor(d.accuracy)}"></div></div><span class="num">${pct(d.accuracy)}</span></div>
          <div class="small muted" style="margin:-6px 0 0 120px">ACPL ${num(d.acpl, 0)} · ${num(d.blundersPer100)} errores graves cada 100 jugadas</div>`;
        }).join('')}
      </div>
    </div>
  </div>

  <div class="grid grid-2 section">
    <div class="card">
      <h3>⚪&#xFE0E;⚫&#xFE0E; Por color</h3>
      <table><thead><tr><th>Color</th><th class="num">Partidas</th><th class="num">% victorias</th><th class="num">Precisión</th></tr></thead><tbody>
        ${['white', 'black'].map((c) => `<tr><td>${c === 'white' ? 'Blancas' : 'Negras'}</td><td class="num">${byColor[c]?.games ?? 0}</td><td class="num">${pct(byColor[c]?.winRate)}</td><td class="num">${pct(byColor[c]?.avgAccuracy, 1)}</td></tr>`).join('')}
      </tbody></table>
    </div>
    <div class="card">
      <h3>⏱&#xFE0E; Por ritmo</h3>
      ${byTc.length ? `<table><thead><tr><th>Ritmo</th><th class="num">Partidas</th><th class="num">% victorias</th><th class="num">Precisión</th></tr></thead><tbody>
        ${byTc.map(([tc, d]) => `<tr><td>${esc(TC_ES[tc] || tc)}</td><td class="num">${d.games ?? 0}</td><td class="num">${pct(d.winRate)}</td><td class="num">${pct(d.avgAccuracy, 1)}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">Sin datos.</p>'}
      ${tm.pctErrorsUnderPressure != null ? `<p class="small muted" style="margin-top:10px">${pct(tm.pctErrorsUnderPressure)} de tus errores fueron con poco reloj (${tm.blundersUnderPressure || 0} errores graves con apuro).</p>` : ''}
    </div>
  </div>

  <div class="grid grid-2 section">
    <div class="card">
      <h3>🩹&#xFE0E; Lo que más te cuesta</h3>
      ${(p.weaknesses || []).length ? (p.weaknesses || []).slice(0, 6).map((w) => `
        <div class="item">
          <div class="row"><strong>${esc(w.title)}</strong><span class="spacer"></span><span class="pill">severidad ${Math.round(w.severity ?? 0)}</span></div>
          <div class="sev"><div style="width:${Math.min(100, w.severity || 0)}%"></div></div>
          <div class="small">${esc(w.detail)}</div>
          ${w.recommendation ? `<div class="small muted" style="margin-top:4px">💡&#xFE0E; ${esc(w.recommendation)}</div>` : ''}
          ${evidenceLinks(w.evidence)}
        </div>`).join('') : '<p class="muted">No encontré debilidades claras. ¡Bien ahí!</p>'}
    </div>
    <div class="card">
      <h3>💪&#xFE0E; Tus virtudes</h3>
      ${(p.strengths || []).length ? (p.strengths || []).slice(0, 6).map((s) => `
        <div class="item">
          <div class="row"><strong>${esc(s.title)}</strong><span class="spacer"></span><span class="pill">${Math.round(s.score ?? 0)}/100</span></div>
          <div class="sev good"><div style="width:${Math.min(100, s.score || 0)}%"></div></div>
          <div class="small">${esc(s.detail)}</div>
          ${evidenceLinks(s.evidence)}
        </div>`).join('') : '<p class="muted">Todavía no tengo suficientes datos para destacar virtudes.</p>'}
    </div>
  </div>

  <div class="card section">
    <div class="row"><h3 style="margin:0">🗓&#xFE0E; Plan de entrenamiento</h3><span class="spacer"></span><a class="btn btn-primary btn-sm" href="#/entrenamiento">Empezar ejercicios</a></div>
    ${(p.trainingPlan || []).length ? `<ol class="plan" style="margin-top:12px">${p.trainingPlan.map((t) => `
      <li><div><strong>${esc(t.focus)}</strong><div class="small muted">${esc(t.text)}</div></div>${t.exerciseTheme ? `<a class="btn btn-sm" href="#/entrenamiento?theme=${encodeURIComponent(t.exerciseTheme)}">Practicar</a>` : '<span></span>'}</li>`).join('')}</ol>` : '<p class="muted">Sin plan todavía.</p>'}
  </div>

  <div class="card section">
    <h3>📚&#xFE0E; Tus aperturas</h3>
    ${(p.openings || []).length ? `<div class="table-wrap"><table>
      <thead><tr><th>Apertura</th><th>Color</th><th class="num">Partidas</th><th class="num">G/T/P</th><th class="num">Puntaje</th><th class="num hide-sm">Precisión</th></tr></thead>
      <tbody>${p.openings.slice(0, 15).map((op) => `<tr data-eco="${esc(op.eco)}"><td class="opening-name" title="${esc(op.name)}"><span class="muted">${esc(op.eco || '')}</span> ${esc(op.name || 'Desconocida')}</td>
        <td>${op.color === 'white' ? '⚪&#xFE0E; Blancas' : '⚫&#xFE0E; Negras'}</td><td class="num">${op.games}</td><td class="num">${op.wins}/${op.draws}/${op.losses}</td>
        <td class="num" style="color:${(op.score ?? 50) < 40 ? 'var(--bad)' : (op.score ?? 50) >= 60 ? 'var(--good)' : 'inherit'}">${pct(op.score)}</td><td class="num hide-sm">${pct(op.avgAccuracy, 1)}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="muted">Sin datos de aperturas.</p>'}
  </div>

  ${Object.keys(p.motifs || {}).length ? `<div class="card section"><h3>🏷&#xFE0E; Patrones detectados</h3><div class="tags">
    ${Object.entries(p.motifs).sort((a, b) => b[1].count - a[1].count).map(([t, m]) => `<span class="pill" title="${num(m.perGame, 2)} por partida">${esc(tagEs(t))} · ${m.count}</span>`).join('')}
  </div></div>` : ''}`;

  main.querySelectorAll('tr[data-eco]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/partidas?eco=${encodeURIComponent(tr.dataset.eco)}`; }));
}

// ---------------------------------------------------------------- 3. Partidas
async function loadGames() {
  if (!S.games) S.games = await api('GET', '/api/games');
  return S.games;
}

async function viewGames(route) {
  const games = await loadGames();
  if (!games.length) {
    main.innerHTML = emptyState('♟', 'No hay partidas analizadas', 'Analizá tus partidas desde Inicio.', '#/inicio', 'Ir a Inicio');
    return;
  }
  const eco = route.params.eco;
  const tcs = [...new Set(games.map((g) => g.timeClass).filter(Boolean))];
  main.innerHTML = `
  <div class="section-title"><h1>Partidas</h1><span class="muted">${games.length} analizadas</span></div>
  <div class="card">
    <div class="row" style="margin-bottom:12px">
      <select id="f-result" aria-label="Filtrar por resultado"><option value="">Todos los resultados</option><option value="win">Victorias</option><option value="loss">Derrotas</option><option value="draw">Tablas</option></select>
      <select id="f-tc" aria-label="Filtrar por ritmo"><option value="">Todos los ritmos</option>${tcs.map((t) => `<option value="${esc(t)}">${esc(TC_ES[t] || t)}</option>`).join('')}</select>
      <select id="f-color" aria-label="Filtrar por color"><option value="">Ambos colores</option><option value="white">Con blancas</option><option value="black">Con negras</option></select>
      ${eco ? `<span class="pill">ECO ${esc(eco)} <a href="#/partidas" aria-label="Quitar filtro">✕</a></span>` : ''}
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Fecha</th><th>Resultado</th><th>Rival</th><th class="hide-sm">Apertura</th><th class="num">Precisión</th><th class="num" title="Errores graves / errores / imprecisiones">?? / ? / ?!</th><th class="hide-sm">Ritmo</th></tr></thead>
      <tbody id="games-body"></tbody>
    </table></div>
  </div>`;
  const body = $('#games-body');
  const draw = () => {
    const fr = $('#f-result').value, ft = $('#f-tc').value, fc = $('#f-color').value;
    const list = games.filter((g) => (!fr || g.result === fr) && (!ft || g.timeClass === ft) && (!fc || g.userColor === fc) && (!eco || g.opening?.eco === eco));
    body.innerHTML = list.map((g) => `
      <tr data-id="${esc(g.id)}" tabindex="0">
        <td>${fmtDate(g.endTime)}</td>
        <td><span class="pill ${esc(g.result)}">${esc(RESULT_ES[g.result] || g.result)}</span> <span class="small muted hide-sm">${esc(DETAIL_ES[g.resultDetail] ?? '')}</span></td>
        <td>${g.userColor === 'white' ? '⚪&#xFE0E;' : '⚫&#xFE0E;'} ${esc(g.opponent?.username)} <span class="muted small">(${esc(g.opponent?.rating ?? '?')})</span></td>
        <td class="hide-sm opening-name" title="${esc(g.opening?.name)}"><span class="muted">${esc(g.opening?.eco || '')}</span> ${esc(g.opening?.name || '')}</td>
        <td class="num" style="color:${accColor(g.accuracy)}">${pct(g.accuracy, 1)}</td>
        <td class="num"><span class="c-blunder">${g.counts?.blunder ?? 0}</span> / <span class="c-mistake">${g.counts?.mistake ?? 0}</span> / <span class="c-inaccuracy">${g.counts?.inaccuracy ?? 0}</span></td>
        <td class="hide-sm">${esc(TC_ES[g.timeClass] || g.timeClass || '')}</td>
      </tr>`).join('') || '<tr><td colspan="7" class="muted">Ninguna partida con esos filtros.</td></tr>';
  };
  ['#f-result', '#f-tc', '#f-color'].forEach((s) => $(s).addEventListener('change', draw));
  body.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) location.hash = `#/partida/${encodeURIComponent(tr.dataset.id)}`; });
  body.addEventListener('keydown', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr && e.key === 'Enter') location.hash = `#/partida/${encodeURIComponent(tr.dataset.id)}`; });
  draw();
}

// ---------------------------------------------------------------- 3b. Visor de partida
async function viewGame(route) {
  const { analysis: a, report } = await api('GET', `/api/games/${encodeURIComponent(route.arg)}`);
  const moves = a.moves || [];
  const N = moves.length;
  const fens = [a.initialFen || moves[0]?.fenBefore || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', ...moves.map((m) => m.fenAfter)];
  const evals = [moves[0]?.evalBefore ?? 0, ...moves.map((m) => m.evalAfter ?? 0)];
  // ?ply=N → posición ANTES de la jugada N (para ver qué había que jugar)
  let cur = route.params.ply ? Math.max(0, Math.min(N, Number(route.params.ply) - 1)) : N;
  const userIsWhite = a.userColor !== 'black';
  // El tablero se orienta desde tu lado: vos abajo, tu rival arriba.
  let top = { name: a.opponent?.username, rating: a.opponent?.rating, color: userIsWhite ? 'black' : 'white' };
  let bottom = { name: a.username, rating: a.userRating, color: userIsWhite ? 'white' : 'black' };
  const sm = a.summary || {};

  main.innerHTML = `
  <div class="row" style="margin-bottom:12px">
    <a class="btn btn-sm btn-ghost" href="#/partidas">← Partidas</a>
    <h2 style="margin:0">${esc(a.username)} vs ${esc(a.opponent?.username)}</h2>
    <span class="pill ${esc(a.result)}">${esc(RESULT_ES[a.result] || a.result)} ${esc(DETAIL_ES[a.resultDetail] ?? '')}</span>
    <span class="muted small">${fmtDate(a.endTime)} · ${esc(TC_ES[a.timeClass] || a.timeClass || '')} ${esc(a.timeControl || '')} · ${esc(a.opening?.eco || '')} ${esc(a.opening?.name || '')}</span>
    <span class="spacer"></span>
    ${a.url ? `<a class="btn btn-sm" href="${esc(a.url)}" target="_blank" rel="noopener">Ver en chess.com ↗</a>` : ''}
  </div>
  <div class="viewer">
    <div class="viewer-left">
      <div class="player-line"><span id="name-top"></span><span class="muted small" id="clock-top"></span></div>
      <div id="board"></div>
      <div class="player-line"><span id="name-bottom"></span><span class="muted small" id="clock-bottom"></span></div>
      <div class="nav-btns">
        <button id="nav-first" aria-label="Inicio">⏮</button><button id="nav-prev" aria-label="Anterior">◀</button>
        <button id="nav-next" aria-label="Siguiente">▶</button><button id="nav-last" aria-label="Final">⏭</button>
        <button id="nav-flip" aria-label="Girar tablero" title="Girar tablero">⇅</button>
      </div>
      <div id="eval-graph"></div>
      <div class="small muted">Usá ← → para moverte. Hacé clic en el gráfico para saltar.</div>
    </div>
    <div class="grid" style="gap:14px">
      <div class="card move-info" id="move-info"></div>
      <div class="grid grid-2">
        <div class="card stat"><span class="l">Tu precisión</span><span class="v" style="color:${accColor(sm.accuracy)}">${pct(sm.accuracy, 1)}</span>
          <span class="l"><span class="c-blunder">${sm.counts?.blunder ?? 0} ??</span> · <span class="c-mistake">${sm.counts?.mistake ?? 0} ?</span> · <span class="c-inaccuracy">${sm.counts?.inaccuracy ?? 0} ?!</span></span></div>
        <div class="card stat"><span class="l">Precisión del rival</span><span class="v">${pct(sm.opponentAccuracy, 1)}</span>
          <span class="l"><span class="c-blunder">${sm.opponentCounts?.blunder ?? 0} ??</span> · <span class="c-mistake">${sm.opponentCounts?.mistake ?? 0} ?</span> · <span class="c-inaccuracy">${sm.opponentCounts?.inaccuracy ?? 0} ?!</span></span></div>
      </div>
      ${report ? `<div class="card report-card">
        <h3>🧑‍🏫&#xFE0E; ${esc(report.headline || 'Informe del entrenador')}</h3>
        ${report.narrative ? `<p class="letter">${esc(narrativeText(report))}</p>` : ''}
        ${report.summary && !String(report.narrative || '').includes(report.summary) ? `<p>${esc(report.summary)}</p>` : ''}
        ${(report.keyMoments || []).length ? `<h4>Momentos clave</h4><div id="key-moments">${report.keyMoments.map((k) => `
          <div class="key-moment" data-ply="${k.ply}" tabindex="0" role="button">
            <div class="km-head"><span class="c-${esc(k.classification)}">${CLASS_ICON[k.classification] || '•'}</span> Jugada ${Math.ceil(k.ply / 2)}${k.ply % 2 ? '.' : '...'} ${esc(esSan(k.san))}
              ${k.bestMoveSan ? `<span class="muted small">→ mejor ${esc(esSan(k.bestMoveSan))}</span>` : ''}</div>
            <div class="small">${esc(k.text)}</div>
            ${(k.tags || []).length ? `<div class="tags">${k.tags.map((t) => `<span class="pill">${esc(tagEs(t))}</span>`).join('')}</div>` : ''}
          </div>`).join('')}</div>` : ''}
        <div class="grid grid-2" style="margin-top:8px">
          ${(report.strengths || []).length ? `<div><h4>👍&#xFE0E; Bien</h4><ul class="clean">${report.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
          ${(report.improvements || []).length ? `<div><h4>🔧&#xFE0E; A mejorar</h4><ul class="clean">${report.improvements.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
        </div>
        ${(report.tips || []).length ? `<h4>💡&#xFE0E; Consejos</h4><ul class="clean">${report.tips.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
      </div>` : ''}
      <div class="card"><h3>Jugadas</h3><div class="moves" id="moves"></div></div>
    </div>
  </div>`;

  // lista de jugadas
  const mv = $('#moves');
  let html = '';
  moves.forEach((m, i) => {
    const ply = i + 1;
    if (m.color === 'w' || i === 0) html += `<div class="num">${m.moveNumber}.</div>`;
    if (i === 0 && m.color === 'b') html += '<div class="mv muted">…</div>';
    const cls = m.classification;
    const bg = ['inaccuracy', 'mistake', 'blunder'].includes(cls) && m.isUser ? `bg-${cls}` : '';
    html += `<div class="mv ${m.isUser ? 'user' : ''} ${bg}" data-ply="${ply}" title="${esc(CLASS_ES[cls] || '')}"><span>${esc(esSan(m.san))}</span><span class="ic c-${esc(cls)}">${['best', 'good', 'excellent'].includes(cls) && !m.isUser ? '' : (CLASS_ICON[cls] || '')}</span></div>`;
  });
  mv.innerHTML = html;
  mv.addEventListener('click', (e) => { const d = e.target.closest('[data-ply]'); if (d) go(Number(d.dataset.ply)); });
  main.querySelectorAll('.key-moment').forEach((k) => {
    const jump = () => { go(Number(k.dataset.ply) - 1); $('#board').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
    k.addEventListener('click', jump);
    k.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(); } });
  });

  const board = new Board($('#board'), { orientation: a.userColor === 'black' ? 'black' : 'white' });
  const marks = moves.map((m, i) => ({ ply: i + 1, classification: m.classification, isUser: m.isUser })).filter((m) => m.isUser && ['inaccuracy', 'mistake', 'blunder'].includes(m.classification));
  const fmtClock = (s) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
  const evalText = (cp) => {
    if (cp == null) return '—';
    if (Math.abs(cp) >= 9000) { const n = Math.max(1, Math.round((10000 - Math.abs(cp)) / 10)); return `${cp > 0 ? '' : '-'}M${n}`; }
    return `${cp > 0 ? '+' : ''}${(cp / 100).toFixed(2)}`;
  };

  const playerHtml = (pl) => `${pl.color === 'white' ? '⚪&#xFE0E;' : '⚫&#xFE0E;'} ${esc(pl.name)} <span class="muted">(${esc(pl.rating ?? '?')})</span>`;
  function go(p) {
    cur = Math.max(0, Math.min(N, p));
    $('#name-top').innerHTML = playerHtml(top);
    $('#name-bottom').innerHTML = playerHtml(bottom);
    const last = moves[cur - 1];
    const next = moves[cur];
    const arrows = [];
    if (next?.bestMoveUci) {
      const b = uciToMove(next.bestMoveUci);
      arrows.push({ ...b, color: 'best' });
      if (next.uci && next.uci !== next.bestMoveUci && ['inaccuracy', 'mistake', 'blunder'].includes(next.classification)) {
        arrows.push({ ...uciToMove(next.uci), color: 'played' });
      }
    }
    board.setPosition(fens[cur], { lastMove: last ? uciToMove(last.uci) : null, arrows, check: kingInCheckSquare(fens[cur]) });
    // relojes
    const clockOf = (color) => { for (let i = cur - 1; i >= 0; i--) if (moves[i].color === color) return moves[i].clockSec; return null; };
    const topC = top.color === 'white' ? 'w' : 'b';
    $('#clock-top').textContent = fmtClock(clockOf(topC)) ? `⏱ ${fmtClock(clockOf(topC))}` : '';
    $('#clock-bottom').textContent = fmtClock(clockOf(topC === 'w' ? 'b' : 'w')) ? `⏱ ${fmtClock(clockOf(topC === 'w' ? 'b' : 'w'))}` : '';
    // info
    const info = $('#move-info');
    let h = '';
    if (last) {
      h += `<div class="row"><strong>${last.moveNumber}${last.color === 'w' ? '.' : '...'} ${esc(esSan(last.san))}</strong>
        <span class="pill c-${esc(last.classification)}">${CLASS_ICON[last.classification] || ''} ${esc(CLASS_ES[last.classification] || '')}</span>
        <span class="muted small">eval ${evalText(last.evalAfter)}${last.timeSpentSec != null ? ` · pensó ${num(last.timeSpentSec)} s` : ''}</span>
        ${(last.tags || []).map((t) => `<span class="pill">${esc(tagEs(t))}</span>`).join('')}</div>`;
      if (['inaccuracy', 'mistake', 'blunder'].includes(last.classification) && last.bestMoveSan) {
        h += `<div class="small" style="margin-top:6px">Mejor era <strong class="c-best">${esc(esSan(last.bestMoveSan))}</strong>${last.bestLineSan?.length ? ` <span class="muted">(${esc(last.bestLineSan.slice(0, 6).map(esSan).join(' '))})</span>` : ''}. ${last.cpLoss ? `Perdiste ${num(last.cpLoss / 100, 1)} peones de ventaja.` : ''}</div>`;
      }
    } else {
      h += '<strong>Posición inicial</strong>';
    }
    if (next) {
      h += `<div class="small muted" style="margin-top:8px">Siguiente: ${next.isUser ? 'jugaste' : 'tu rival jugó'} <strong>${esc(esSan(next.san))}</strong>${next.bestMoveSan && next.bestMoveSan !== next.san ? ` · el motor prefería <span class="c-best">${esc(esSan(next.bestMoveSan))}</span> (flecha verde)` : ' · era la mejor'}</div>`;
    }
    info.innerHTML = h;
    // lista
    mv.querySelectorAll('.mv.current').forEach((x) => x.classList.remove('current'));
    const curEl = mv.querySelector(`[data-ply="${cur}"]`);
    if (curEl) {
      curEl.classList.add('current');
      // desplazar solo la lista de jugadas, no la página
      const top = curEl.offsetTop;
      if (top < mv.scrollTop || top > mv.scrollTop + mv.clientHeight - curEl.offsetHeight) mv.scrollTop = top - mv.clientHeight / 2;
    }
    renderEvalGraph($('#eval-graph'), evals, { current: cur, marks, onSelect: go });
  }

  $('#nav-first').onclick = () => go(0);
  $('#nav-prev').onclick = () => go(cur - 1);
  $('#nav-next').onclick = () => go(cur + 1);
  $('#nav-last').onclick = () => go(N);
  $('#nav-flip').onclick = () => { board.setOrientation(board.orientation === 'white' ? 'black' : 'white'); [top, bottom] = [bottom, top]; go(cur); };
  const onKey = (e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(cur + 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(N); }
  };
  document.addEventListener('keydown', onKey);
  S.cleanup = () => document.removeEventListener('keydown', onKey);
  go(cur);
}

// ---------------------------------------------------------------- 4. Entrenamiento
const session = { solved: 0, failed: 0 };

async function viewTraining(route) {
  const all = await api('GET', '/api/exercises');
  let games = [];
  try { games = await loadGames(); } catch { /* opcional */ }
  const gameById = Object.fromEntries(games.map((g) => [g.id, g]));
  if (!all.length) {
    main.innerHTML = emptyState('🎯', 'Todavía no hay ejercicios', 'Los armo a partir de los errores de tus partidas analizadas.', '#/inicio', 'Analizar mis partidas');
    return;
  }
  const theme = route.params.theme;
  const pool = theme ? all.filter((e) => e.theme === theme) : all;
  const due = pool.filter(isDue);
  let queue = due.length ? due : [];
  const totalSolved = all.reduce((s, e) => s + (e.srs?.solved || 0), 0);
  const totalAttempts = all.reduce((s, e) => s + (e.srs?.attempts || 0), 0);

  main.innerHTML = `
  <div class="section-title"><h1>Entrenamiento</h1><span class="muted">posiciones de tus propias partidas</span></div>
  <div class="counters" style="margin-bottom:16px">
    <div class="counter"><b id="c-due">${due.length}</b><span class="small muted">pendientes</span></div>
    <div class="counter"><b id="c-ok" style="color:var(--good)">${session.solved}</b><span class="small muted">resueltos hoy</span></div>
    <div class="counter"><b id="c-bad" style="color:var(--bad)">${session.failed}</b><span class="small muted">fallados hoy</span></div>
    <div class="counter"><b>${all.length}</b><span class="small muted">en total</span></div>
    <div class="counter"><b>${totalAttempts ? pct((totalSolved / totalAttempts) * 100) : '—'}</b><span class="small muted">acierto histórico</span></div>
    ${theme ? `<span class="pill" style="align-self:center">Tema: ${esc(THEME_ES[theme] || theme)} <a href="#/entrenamiento" aria-label="Quitar filtro">✕</a></span>` : ''}
  </div>
  <div class="trainer">
    <div>
      <div id="tboard"></div>
      <div class="row" style="margin-top:10px">
        <span class="turn-badge" id="turn"></span><span class="spacer"></span>
        <button id="btn-hint" class="btn-sm">💡&#xFE0E; Pista</button>
        <button id="btn-retry" class="btn-sm hidden">↺ Reintentar</button>
        <button id="btn-solution" class="btn-sm hidden">Ver solución</button>
        <button id="btn-next" class="btn-sm btn-primary">Siguiente →</button>
      </div>
    </div>
    <div class="grid" style="gap:14px">
      <div class="card" id="ex-card"></div>
      <div class="card"><h3>Cola</h3><div class="queue" id="queue"></div>
        ${!due.length ? `<p class="small muted" style="margin-top:8px">No tenés ejercicios pendientes ahora 🎉. Podés repasar cualquiera de la lista.</p>` : ''}</div>
    </div>
  </div>`;

  const board = new Board($('#tboard'), {});
  let ex = null, chess = null, line = [], finished = false, hintLevel = 0, busy = false;

  const list = queue.length ? queue : pool;
  function drawQueue() {
    $('#queue').innerHTML = list.slice(0, 40).map((e, i) => `<button data-i="${i}" class="btn-sm ${ex && e.id === ex.id ? 'active' : ''}">
      <span>${esc(THEME_ES[e.theme] || e.theme)}${e.title && e.title !== (THEME_ES[e.theme] || e.theme) ? ` · ${esc(e.title)}` : ''}</span><span class="muted small">${'★'.repeat(e.difficulty || 1)}${isDue(e) ? '' : ' ✓'}</span></button>`).join('');
  }
  $('#queue').addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) load(list[Number(b.dataset.i)]); });

  function setMovable() {
    if (finished || busy) { board.setMovable(null); return; }
    const dests = new Map();
    for (const m of chess.moves({ verbose: true })) {
      if (!dests.has(m.from)) dests.set(m.from, []);
      dests.get(m.from).push(m.to);
    }
    board.setMovable({ color: chess.turn(), dests });
  }

  function turnLabel() {
    const w = chess.turn() === 'w';
    $('#turn').innerHTML = `<i style="background:${w ? '#fff' : '#111'}"></i> Juegan las ${w ? 'blancas' : 'negras'}`;
  }

  function card(extra = '') {
    const g = gameById[ex.gameId];
    $('#ex-card').innerHTML = `
      <div class="row"><span class="pill">${esc(THEME_ES[ex.theme] || ex.theme)}</span><span class="pill">${'★'.repeat(ex.difficulty || 1)}</span><span class="spacer"></span>
        <span class="small muted">${ex.srs?.attempts ? `${ex.srs.solved}/${ex.srs.attempts} resueltos · caja ${ex.srs.box}` : 'nuevo'}</span></div>
      <h3 style="margin-top:10px">${esc(ex.title || 'Encontrá la mejor jugada')}</h3>
      <p>${esc(ex.prompt || '')}</p>
      ${hintLevel > 0 && ex.hint ? `<div class="feedback info small">💡&#xFE0E; ${esc(ex.hint)}</div>` : ''}
      ${extra}
      ${finished ? `<div class="small muted" style="margin-top:10px">${g ? `Lo jugaste en la partida vs <strong>${esc(g.opponent?.username)}</strong> (${fmtDate(g.endTime)}). ` : ''}<a href="#/partida/${encodeURIComponent(ex.gameId)}?ply=${ex.ply}">Ver la partida en ese momento →</a>${ex.playedSan ? ` · Allí jugaste <strong>${esc(ex.playedSan)}</strong>.` : ''}</div>` : ''}`;
  }

  function load(e) {
    ex = e; line = []; finished = false; hintLevel = 0; busy = false;
    chess = new Chess(ex.fen);
    const orient = (ex.sideToMove || chess.turn()) === 'w' ? 'white' : 'black';
    board.setOrientation(orient);
    board.setPosition(ex.fen, { check: kingInCheckSquare(ex.fen) });
    $('#btn-retry').classList.add('hidden');
    $('#btn-solution').classList.add('hidden');
    $('#btn-hint').disabled = false;
    turnLabel();
    setMovable();
    card();
    drawQueue();
  }

  function applyUci(uci) {
    const m = chess.move(uciToMove(uci));
    board.setPosition(chess.fen(), { lastMove: { from: m.from, to: m.to }, check: kingInCheckSquare(chess.fen()) });
    turnLabel();
    return m;
  }

  board.onMove = async ({ from, to, promotion }) => {
    if (busy || finished) return;
    let m;
    try { m = chess.move({ from, to, promotion: promotion || 'q' }); } catch { setMovable(); return; }
    if (!m) { setMovable(); return; }
    const uci = from + to + (m.promotion || '');
    board.setPosition(chess.fen(), { lastMove: { from, to }, check: kingInCheckSquare(chess.fen()) });
    line.push(uci);
    busy = true;
    setMovable();
    let r;
    try {
      r = await api('POST', `/api/exercises/${encodeURIComponent(ex.id)}/attempt`, { moves: line });
    } catch (err) {
      busy = false;
      chess.undo(); line.pop();
      board.setPosition(chess.fen());
      setMovable();
      toast('No pude corregir la jugada', err.message, { type: 'error' });
      return;
    }
    if (r.srs) ex.srs = r.srs;
    if (!r.correct) {
      finished = Boolean(r.done);
      session.failed++;
      $('#c-bad').textContent = session.failed;
      board.setMarks({ [to]: 'bad' });
      card(`<div class="feedback bad">✗ ${esc(r.feedback || 'No es la jugada.')}</div>${ex.explanation && !String(r.feedback || '').includes(ex.explanation) ? `<p class="small" style="margin-top:10px">${esc(ex.explanation)}</p>` : ''}`);
      $('#btn-retry').classList.remove('hidden');
      $('#btn-solution').classList.remove('hidden');
      busy = false;
      finished = true;
      setMovable();
      drawQueue();
      return;
    }
    board.setMarks({ [to]: 'good' });
    if (r.done) {
      finished = true; busy = false;
      session.solved++;
      $('#c-ok').textContent = session.solved;
      const left = list.filter(isDue).length;
      $('#c-due').textContent = left;
      card(`<div class="feedback good">✓ ${esc(r.feedback || '¡Correcto!')}</div>${ex.explanation && !String(r.feedback || '').includes(ex.explanation) ? `<p class="small" style="margin-top:10px">${esc(ex.explanation)}</p>` : ''}`);
      $('#btn-hint').disabled = true;
      setMovable();
      drawQueue();
      refreshState();
      return;
    }
    card(`<div class="feedback good">✓ ${esc(r.feedback || '¡Bien! Seguí.')}</div>`);
    if (r.expectedReply) {
      await new Promise((res) => setTimeout(res, 550));
      if (ex && !finished) {
        try { applyUci(r.expectedReply); line.push(r.expectedReply); } catch { /* respuesta inválida */ }
      }
    }
    busy = false;
    setMovable();
  };

  $('#btn-hint').onclick = () => {
    if (!ex || finished) return;
    hintLevel++;
    const idx = line.length; // índice dentro de la solución
    const next = ex.solutionUci?.[idx];
    if (hintLevel >= 2 && next) board.setMarks({ [next.slice(0, 2)]: 'hint' });
    card(hintLevel >= 2 ? '<div class="small muted">Marqué en azul la pieza que tenés que mover.</div>' : '');
  };
  $('#btn-retry').onclick = () => load(ex);
  $('#btn-solution').onclick = async () => {
    if (!ex?.solutionUci?.length) return;
    chess = new Chess(ex.fen);
    board.setPosition(ex.fen);
    board.setMovable(null);
    for (const u of ex.solutionUci) {
      await new Promise((r) => setTimeout(r, 700));
      try {
        const m = applyUci(u);
        board.setArrows([{ from: m.from, to: m.to, color: 'best' }]);
      } catch { break; }
    }
    card(`<div class="feedback info">Solución: <strong>${esc((ex.solutionSan || []).join(' '))}</strong></div>${ex.explanation ? `<p class="small" style="margin-top:10px">${esc(ex.explanation)}</p>` : ''}`);
  };
  $('#btn-next').onclick = () => {
    const i = list.findIndex((e) => e.id === ex?.id);
    const rest = [...list.slice(i + 1), ...list.slice(0, i + 1)];
    const nxt = rest.find((e) => isDue(e) && e.id !== ex?.id) || rest[0];
    load(nxt);
  };
  load(list[0]);
}

// ---------------------------------------------------------------- 5. En vivo
function updateLiveStatus() {
  const box = $('#live-status');
  if (!box) return;
  const st = S.server || {};
  const w = st.watch || {};
  const on = Boolean(st.watching);
  const ongoing = st.ongoing || { count: 0, opponents: [] };
  const sw = $('#watch-toggle');
  if (sw) sw.checked = on;
  box.innerHTML = on ? `
    <div class="live-status"><span class="radar" aria-hidden="true"></span><span><strong>Vigilando…</strong> te aviso cuando termines; no te voy a decir nada durante la partida.</span></div>
    <div class="small muted" style="margin-top:8px">Último chequeo: ${fmtTime(w.lastCheck)}${w.nextCheckAt ? ` · próximo: ${fmtTime(w.nextCheckAt)}` : ''}${w.lastError ? ` · <span style="color:var(--bad)">último problema: ${esc(w.lastError)}</span>` : ''}</div>`
    : `<div class="live-status"><span class="radar off" aria-hidden="true"></span><span>La vigilancia está apagada.</span></div>`;
  const og = $('#ongoing');
  if (og) {
    og.innerHTML = ongoing.count
      ? `Tenés <strong>${ongoing.count}</strong> partida${ongoing.count === 1 ? '' : 's'} diaria${ongoing.count === 1 ? '' : 's'} en curso${ongoing.opponents?.length ? ` (vs ${ongoing.opponents.map(esc).join(', ')})` : ''}. <span class="muted">No las miro: te las analizo cuando terminen.</span>`
      : '<span class="muted">No tenés partidas diarias en curso.</span>';
  }
}

async function viewLive() {
  const st = await refreshState();
  const notifOk = 'Notification' in window;
  if (st.lastReady && !S.liveReports.length) {
    try {
      const g = await api('GET', `/api/games/${encodeURIComponent(st.lastReady.gameId)}`);
      S.liveReports = [{ gameId: st.lastReady.gameId, headline: st.lastReady.headline, report: g.report, result: g.analysis.result, opponent: g.analysis.opponent, accuracy: g.analysis.summary?.accuracy }];
    } catch { /* */ }
  }
  main.innerHTML = `
  <div class="section-title"><h1>En vivo</h1><span class="muted">tu informe, apenas termina la partida</span></div>
  <div class="grid grid-2">
    <div class="card">
      <label class="switch"><input type="checkbox" id="watch-toggle" ${st.watching ? 'checked' : ''}><span class="track" aria-hidden="true"></span> Vigilar mis partidas</label>
      <div id="live-status" style="margin-top:16px"></div>
      <div id="ongoing" class="small" style="margin-top:12px"></div>
      <div class="row" style="margin-top:16px">
        ${notifOk && Notification.permission !== 'granted' ? '<button id="btn-notif" class="btn-sm">🔔&#xFE0E; Activar notificaciones</button>' : ''}
        ${notifOk && Notification.permission === 'granted' ? '<span class="small muted">🔔&#xFE0E; Notificaciones activadas</span>' : ''}
        ${st.demo ? '<button id="btn-demo" class="btn-sm btn-good">🎬&#xFE0E; Simular fin de partida (demo)</button>' : ''}
      </div>
    </div>
    <div class="card golden">
      <h3>🤐&#xFE0E; La regla de oro</h3>
      <p>Mientras jugás, <strong>no te digo nada</strong>: ni evaluaciones, ni jugadas, ni pistas. Eso sería trampa (y no aprenderías).</p>
      <p class="small muted">Chess.com publica tus partidas en vivo solo cuando terminan. Recién ahí las veo, las analizo con Stockfish y te mando el informe acá (y como notificación, si la activás). De las partidas diarias en curso solo sé cuántas hay.</p>
    </div>
  </div>
  <div class="section">
    <div class="section-title"><h2>Informes post-partida</h2></div>
    <div id="live-reports" class="grid"></div>
  </div>`;
  updateLiveStatus();

  const rep = $('#live-reports');
  rep.innerHTML = S.liveReports.length ? S.liveReports.map((r) => {
    const k = r.report?.keyMoments || [];
    return `<div class="card report-card">
      <div class="row"><h3 style="margin:0">${esc(r.headline || 'Partida analizada')}</h3><span class="spacer"></span>
        ${r.result ? `<span class="pill ${esc(r.result)}">${esc(RESULT_ES[r.result] || r.result)}</span>` : ''}
        ${r.accuracy != null ? `<span class="pill">precisión ${pct(r.accuracy, 1)}</span>` : ''}</div>
      ${r.opponent?.username ? `<div class="small muted">vs ${esc(r.opponent.username)}</div>` : ''}
      ${r.report?.narrative ? `<p class="letter" style="margin-top:8px">${esc(narrativeText(r.report))}</p>` : (r.report?.summary ? `<p style="margin-top:8px">${esc(r.report.summary)}</p>` : '')}
      ${k.length ? `<ul class="clean">${k.slice(0, 3).map((m) => `<li><a href="#/partida/${encodeURIComponent(r.gameId)}?ply=${m.ply}">Jugada ${Math.ceil(m.ply / 2)} ${esc(esSan(m.san))}</a> — ${esc(m.text)}</li>`).join('')}</ul>` : ''}
      <div class="row" style="margin-top:10px"><a class="btn btn-primary btn-sm" href="#/partida/${encodeURIComponent(r.gameId)}">Ver análisis completo</a>
        <a class="btn btn-sm" href="#/entrenamiento">Practicar mis errores</a></div>
    </div>`;
  }).join('') : '<div class="card empty"><span class="big" aria-hidden="true">📡</span>Cuando termines una partida, tu informe aparece acá.</div>';

  $('#watch-toggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    try {
      const r = await api('POST', '/api/watch', { enabled });
      S.server.watching = r.watching;
      S.server.watch = r.status;
      updateChrome();
      updateLiveStatus();
      toast(enabled ? 'Vigilancia activada' : 'Vigilancia apagada', enabled ? 'Jugá tranquilo: te escribo cuando termines.' : '');
      if (enabled && notifOk && Notification.permission === 'default') Notification.requestPermission().then(() => render());
    } catch (err) {
      e.target.checked = !enabled;
      toast('No pude cambiar la vigilancia', err.message, { type: 'error' });
    }
  });
  $('#btn-notif')?.addEventListener('click', async () => {
    const r = await Notification.requestPermission();
    toast(r === 'granted' ? 'Notificaciones activadas' : 'Notificaciones bloqueadas', r === 'granted' ? '' : 'Podés activarlas desde la configuración del navegador.');
    render();
  });
  $('#btn-demo')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      if (!S.server.watching) {
        const r = await api('POST', '/api/watch', { enabled: true });
        S.server.watching = r.watching; S.server.watch = r.status;
        updateChrome(); updateLiveStatus();
        await new Promise((res) => setTimeout(res, 800)); // primer chequeo: registra las existentes
      }
      await api('POST', '/api/demo/finish-live-game');
      toast('Partida simulada terminada', 'El vigilante la va a detectar y analizar en unos segundos.');
    } catch (err) {
      toast('No pude simular la partida', err.message, { type: 'error' });
    } finally { b.disabled = false; }
  });
  // refresco suave del estado mientras esta vista esté abierta
  const t = setInterval(async () => { await refreshState(); updateLiveStatus(); }, 15000);
  S.cleanup = () => clearInterval(t);
}

// ---------------------------------------------------------------- arranque
window.addEventListener('hashchange', render);
(async () => {
  await refreshState();
  if (!location.hash) history.replaceState(null, '', S.server?.username && S.server.hasProfile ? '#/perfil' : '#/inicio');
  connectEvents();
  render();
})();
