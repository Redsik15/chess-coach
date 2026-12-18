// Tablero SVG sin dependencias: dibuja una posición FEN, resalta la última jugada,
// dibuja flechas y permite mover con clic o arrastrando.

const SVG_NS = 'http://www.w3.org/2000/svg';
const FILES = 'abcdefgh';
const GLYPHS = { k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };
const VS = '\uFE0E'; // fuerza la versión "texto" (no emoji) del glifo

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

/** FEN → { 'e1': 'K', ... } */
export function parseFen(fen) {
  const map = {};
  const rows = String(fen || '').split(' ')[0].split('/');
  rows.forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else { map[FILES[f] + (8 - r)] = ch; f++; }
    }
  });
  return map;
}

export class Board {
  /**
   * @param {HTMLElement} container
   * @param {{orientation?: 'white'|'black', coordinates?: boolean, onMove?: Function}} opts
   */
  constructor(container, { orientation = 'white', coordinates = true, onMove = null } = {}) {
    this.container = container;
    this.orientation = orientation;
    this.coordinates = coordinates;
    this.onMove = onMove;
    this.pieces = {};
    this.lastMove = null;
    this.arrows = [];
    this.marks = {};         // { square: 'good'|'bad'|'hint' }
    this.checkSquare = null;
    this.movable = null;     // { color: 'w'|'b', dests: Map<from, to[]> }
    this.selected = null;
    this.drag = null;

    container.classList.add('board-wrap');
    this.svg = el('svg', { viewBox: '0 0 800 800', class: 'board', role: 'img', 'aria-label': 'Tablero de ajedrez' });
    container.innerHTML = '';
    container.appendChild(this.svg);
    this.promo = document.createElement('div');
    this.promo.className = 'promo hidden';
    container.appendChild(this.promo);

    this.svg.addEventListener('pointerdown', (e) => this._down(e));
    this.svg.addEventListener('pointermove', (e) => this._move(e));
    this.svg.addEventListener('pointerup', (e) => this._up(e));
    this.svg.addEventListener('pointercancel', () => this._cancelDrag());
    this.render();
  }

  setPosition(fen, { lastMove = null, arrows = [], check = null, marks = {} } = {}) {
    this.fen = fen;
    this.pieces = parseFen(fen);
    this.lastMove = lastMove;
    this.arrows = arrows;
    this.checkSquare = check;
    this.marks = marks;
    this.selected = null;
    this.render();
  }

  setOrientation(o) { this.orientation = o === 'black' ? 'black' : 'white'; this.render(); }
  setArrows(arrows) { this.arrows = arrows || []; this.render(); }
  setMarks(marks) { this.marks = marks || {}; this.render(); }
  setMovable(movable) { this.movable = movable; this.selected = null; this.render(); }

  _xy(square) {
    const f = FILES.indexOf(square[0]);
    const r = Number(square[1]) - 1;
    const col = this.orientation === 'white' ? f : 7 - f;
    const row = this.orientation === 'white' ? 7 - r : r;
    return { x: col * 100, y: row * 100 };
  }

  _squareAt(evt) {
    const pt = this.svg.createSVGPoint();
    pt.x = evt.clientX; pt.y = evt.clientY;
    const p = pt.matrixTransform(this.svg.getScreenCTM().inverse());
    const col = Math.floor(p.x / 100), row = Math.floor(p.y / 100);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const f = this.orientation === 'white' ? col : 7 - col;
    const r = this.orientation === 'white' ? 7 - row : row;
    return { square: FILES[f] + (r + 1), x: p.x, y: p.y };
  }

  render() {
    const svg = this.svg;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const defs = el('defs', {}, svg);
    for (const [name, color] of [['best', '#3fb950'], ['played', '#f85149'], ['hint', '#58a6ff']]) {
      const m = el('marker', { id: `ah-${name}-${this._uid()}`, viewBox: '0 0 10 10', refX: 5, refY: 5, markerWidth: 3.2, markerHeight: 3.2, orient: 'auto-start-reverse' }, defs);
      el('path', { d: 'M0,0 L10,5 L0,10 z', fill: color }, m);
    }
    // casillas
    for (let r = 1; r <= 8; r++) {
      for (let f = 0; f < 8; f++) {
        const sq = FILES[f] + r;
        const { x, y } = this._xy(sq);
        const light = (f + r) % 2 === 1;
        el('rect', { x, y, width: 100, height: 100, class: light ? 'sq-light' : 'sq-dark' }, svg);
        if (this.lastMove && (this.lastMove.from === sq || this.lastMove.to === sq)) el('rect', { x, y, width: 100, height: 100, class: 'sq-last' }, svg);
        if (this.selected === sq) el('rect', { x, y, width: 100, height: 100, class: 'sq-selected' }, svg);
        if (this.marks[sq]) el('rect', { x, y, width: 100, height: 100, class: `sq-mark-${this.marks[sq]}` }, svg);
        if (this.checkSquare === sq) el('circle', { cx: x + 50, cy: y + 50, r: 48, class: 'sq-check' }, svg);
      }
    }
    // coordenadas
    if (this.coordinates) {
      for (let i = 0; i < 8; i++) {
        const file = this.orientation === 'white' ? FILES[i] : FILES[7 - i];
        const rank = this.orientation === 'white' ? 8 - i : i + 1;
        const t1 = el('text', { x: i * 100 + 92, y: 794, class: `coord ${(i % 2) ? 'on-light' : 'on-dark'}`, 'text-anchor': 'end' }, svg);
        t1.textContent = file;
        const t2 = el('text', { x: 5, y: i * 100 + 20, class: `coord ${(i % 2) ? 'on-dark' : 'on-light'}` }, svg);
        t2.textContent = rank;
      }
    }
    // destinos posibles
    if (this.selected && this.movable?.dests?.get(this.selected)) {
      for (const to of this.movable.dests.get(this.selected)) {
        const { x, y } = this._xy(to);
        if (this.pieces[to]) el('circle', { cx: x + 50, cy: y + 50, r: 44, class: 'dest-capture' }, svg);
        else el('circle', { cx: x + 50, cy: y + 50, r: 14, class: 'dest' }, svg);
      }
    }
    // piezas
    for (const [sq, p] of Object.entries(this.pieces)) {
      if (this.drag && this.drag.from === sq && this.drag.moved) continue;
      const { x, y } = this._xy(sq);
      this._piece(p, x + 50, y + 50, svg);
    }
    // flechas
    for (const a of this.arrows) this._arrow(a, svg);
    // pieza arrastrada
    if (this.drag?.moved) {
      const g = this._piece(this.pieces[this.drag.from], this.drag.x, this.drag.y, svg);
      g.setAttribute('class', `${g.getAttribute('class')} dragging`);
    }
  }

  _uid() {
    if (!this.__uid) this.__uid = Math.random().toString(36).slice(2, 8);
    return this.__uid;
  }

  _piece(p, cx, cy, parent) {
    const white = p === p.toUpperCase();
    const t = el('text', { x: cx, y: cy + 4, class: `piece ${white ? 'pw' : 'pb'}`, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, parent);
    t.textContent = GLYPHS[p.toLowerCase()] + VS;
    return t;
  }

  _arrow({ from, to, color = 'best' }, parent) {
    if (!from || !to || from === to) return;
    const a = this._xy(from), b = this._xy(to);
    const x1 = a.x + 50, y1 = a.y + 50, x2 = b.x + 50, y2 = b.y + 50;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const shorten = 28;
    const ex = x2 - ((x2 - x1) / len) * shorten, ey = y2 - ((y2 - y1) / len) * shorten;
    el('line', { x1, y1, x2: ex, y2: ey, class: `arrow arrow-${color}`, 'marker-end': `url(#ah-${color}-${this._uid()})` }, parent);
  }

  _canMoveFrom(sq) {
    const p = this.pieces[sq];
    if (!p || !this.movable) return false;
    const color = p === p.toUpperCase() ? 'w' : 'b';
    return color === this.movable.color && (this.movable.dests.get(sq) || []).length > 0;
  }

  _down(e) {
    if (!this.movable) return;
    const hit = this._squareAt(e);
    if (!hit) return;
    const sq = hit.square;
    if (this.selected && sq !== this.selected && (this.movable.dests.get(this.selected) || []).includes(sq)) {
      this._tryMove(this.selected, sq);
      return;
    }
    if (this._canMoveFrom(sq)) {
      e.preventDefault();
      this.selected = sq;
      this.drag = { from: sq, x: hit.x, y: hit.y, moved: false, startX: hit.x, startY: hit.y };
      this.svg.setPointerCapture?.(e.pointerId);
      this.render();
    } else {
      this.selected = null;
      this.render();
    }
  }

  _move(e) {
    if (!this.drag) return;
    const hit = this._squareAt(e) || { x: this.drag.x, y: this.drag.y };
    const p = this.svg.createSVGPoint();
    p.x = e.clientX; p.y = e.clientY;
    const pt = p.matrixTransform(this.svg.getScreenCTM().inverse());
    this.drag.x = pt.x; this.drag.y = pt.y;
    if (!this.drag.moved && Math.hypot(pt.x - this.drag.startX, pt.y - this.drag.startY) > 12) this.drag.moved = true;
    if (this.drag.moved) this.render();
    void hit;
  }

  _up(e) {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    if (!drag.moved) { this.render(); return; } // fue un clic: queda seleccionada
    const hit = this._squareAt(e);
    if (hit && hit.square !== drag.from && (this.movable?.dests.get(drag.from) || []).includes(hit.square)) {
      this._tryMove(drag.from, hit.square);
    } else {
      this.render();
    }
  }

  _cancelDrag() { this.drag = null; this.render(); }

  async _tryMove(from, to) {
    const p = this.pieces[from];
    let promotion;
    if (p && p.toLowerCase() === 'p' && (to[1] === '8' || to[1] === '1')) {
      promotion = await this._askPromotion(p === 'P' ? 'w' : 'b');
      if (!promotion) { this.selected = null; this.render(); return; }
    }
    this.selected = null;
    this.render();
    this.onMove?.({ from, to, promotion });
  }

  _askPromotion(color) {
    return new Promise((resolve) => {
      this.promo.innerHTML = '';
      this.promo.classList.remove('hidden');
      const label = document.createElement('div');
      label.className = 'promo-label';
      label.textContent = 'Coronar como:';
      this.promo.appendChild(label);
      for (const [k, name] of [['q', 'Dama'], ['r', 'Torre'], ['b', 'Alfil'], ['n', 'Caballo']]) {
        const b = document.createElement('button');
        b.className = `promo-btn ${color === 'w' ? 'pw' : 'pb'}`;
        b.textContent = GLYPHS[k] + VS;
        b.title = name;
        b.setAttribute('aria-label', name);
        b.onclick = () => { this.promo.classList.add('hidden'); resolve(k); };
        this.promo.appendChild(b);
      }
      const c = document.createElement('button');
      c.className = 'promo-cancel';
      c.textContent = '✕';
      c.setAttribute('aria-label', 'Cancelar');
      c.onclick = () => { this.promo.classList.add('hidden'); resolve(null); };
      this.promo.appendChild(c);
    });
  }
}

/** Gráfico de evaluación (SVG). evals: cp desde blancas por ply (índice 0 = posición inicial). */
export function renderEvalGraph(container, evals, { current = 0, marks = [], onSelect, userColor = 'white' } = {}) {
  const W = 600, H = 120, n = Math.max(1, evals.length - 1);
  const clamp = (cp) => Math.max(-1000, Math.min(1000, cp ?? 0));
  const toY = (cp) => {
    const wc = 2 / (1 + Math.exp(-0.00368208 * clamp(cp))) - 1; // -1..1
    return H / 2 - wc * (H / 2 - 4);
  };
  const xs = evals.map((_, i) => (i / n) * W);
  const pts = evals.map((cp, i) => `${xs[i].toFixed(1)},${toY(cp).toFixed(1)}`);
  const area = `M0,${H} L${pts.join(' L')} L${W},${H} Z`;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'eval-graph', preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Gráfico de evaluación' });
  el('rect', { x: 0, y: 0, width: W, height: H, class: 'eg-bg' }, svg);
  el('path', { d: area, class: 'eg-white' }, svg);
  el('line', { x1: 0, y1: H / 2, x2: W, y2: H / 2, class: 'eg-mid' }, svg);
  for (const m of marks) {
    const x = xs[m.ply] ?? 0;
    el('circle', { cx: x, cy: toY(evals[m.ply]), r: 4, class: `eg-mark eg-${m.classification}` }, svg);
  }
  const cx = xs[current] ?? 0;
  el('line', { x1: cx, y1: 0, x2: cx, y2: H, class: 'eg-cursor' }, svg);
  void userColor;
  svg.addEventListener('click', (e) => {
    const r = svg.getBoundingClientRect();
    const ply = Math.round(((e.clientX - r.left) / r.width) * n);
    onSelect?.(Math.max(0, Math.min(n, ply)));
  });
  container.innerHTML = '';
  container.appendChild(svg);
  return svg;
}
