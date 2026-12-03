// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The Rete network as a clickable SVG, from replay.mjs's reteOf.
//
// libds gives the nodes alphas first, then betas, then terminals, and every
// edge runs from an alpha towards a terminal (libds.h, ds_engine_rete_network).
// A node sits one layer below the lowest node that feeds it, and within a
// layer nodes are ordered by where their feeders are.
//
// Picking a node lights what feeds it and what it feeds, dims the rest, and
// describes the node below the drawing.

const NS = 'http://www.w3.org/2000/svg';
const CH = 7.3;          // px per character of the 12px code face
const LINE = 16;         // px per line of text in a node
const PADX = 10;
const PADY = 6;
const GAPX = 22;         // between nodes in a layer
const GAPY = 46;         // between layers
const MARGIN = 12;
const MAXCH = 38;        // a longer test is cut, and whole in the tooltip

function el(name, attrs = {}, parent = null) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
}

const cut = (s) => (s.length > MAXCH ? s.slice(0, MAXCH - 1) + '…' : s);

function kindName(n) {
  if (n.kind === 'beta') return n.negative ? 'beta (not)' : 'beta';
  return n.kind;
}

function title(n) {
  if (n.kind === 'beta' && n.negative) return 'not';
  return n.label || n.kind;
}

// The lines a node shows: what it is, its test, and its count when the engine
// reported one.
function lines(n) {
  const out = [title(n)];
  if (n.filter && n.filter !== n.label) out.push(cut(n.filter));
  if (n.occupancy !== null && n.occupancy !== undefined) out.push(`occupancy ${n.occupancy}`);
  return out;
}

function layout(net) {
  const nodes = net.nodes.map((n, i) => ({ ...n, order: i, preds: [], succs: [] }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = net.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
  for (const e of edges) {
    byId.get(e.from).succs.push(e.to);
    byId.get(e.to).preds.push(e.from);
  }

  // A node's layer is one below its deepest feeder. `visiting` stops at a
  // cycle.
  const visiting = new Set();
  const depth = (n) => {
    if (n.layer !== undefined) return n.layer;
    if (visiting.has(n.id)) return 0;
    visiting.add(n.id);
    n.layer = n.preds.length ? 1 + Math.max(...n.preds.map((p) => depth(byId.get(p)))) : 0;
    visiting.delete(n.id);
    return n.layer;
  };
  nodes.forEach(depth);

  const layers = [];
  for (const n of nodes) (layers[n.layer] ||= []).push(n);
  layers.forEach((layer, k) => {
    if (k > 0) {
      const at = (n) => (n.preds.length
        ? n.preds.reduce((s, p) => s + byId.get(p).slot, 0) / n.preds.length
        : Infinity);
      layer.sort((a, b) => (at(a) - at(b)) || (a.order - b.order));
    }
    layer.forEach((n, i) => { n.slot = i; });
  });

  for (const n of nodes) {
    n.text = lines(n);
    n.w = Math.max(56, Math.max(...n.text.map((t) => t.length)) * CH + 2 * PADX);
    n.h = n.text.length * LINE + 2 * PADY;
  }
  const widths = layers.map((l) => l.reduce((s, n) => s + n.w, 0) + GAPX * (l.length - 1));
  const width = Math.max(0, ...widths) + 2 * MARGIN;
  let y = MARGIN;
  layers.forEach((layer, k) => {
    let x = MARGIN + (width - 2 * MARGIN - widths[k]) / 2;
    const h = Math.max(...layer.map((n) => n.h));
    for (const n of layer) {
      n.x = x; n.y = y + (h - n.h) / 2;
      x += n.w + GAPX;
    }
    y += h + GAPY;
  });
  return { nodes, edges, byId, width, height: y - GAPY + MARGIN };
}

// Everything upstream of a node, or everything downstream.
function reach(byId, id, dir) {
  const seen = new Set();
  const stack = [id];
  while (stack.length) {
    for (const next of byId.get(stack.pop())[dir]) {
      if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
  }
  return seen;
}

export class NetworkView {
  constructor(svg, detail) {
    this.svg = svg;
    this.detail = detail;
    this.picked = null;
    this.g = null;
    svg.addEventListener('click', (e) => { if (e.target === svg) this.pick(null); });
  }

  render(net) {
    const svg = this.svg;
    svg.textContent = '';
    this.g = layout(net || { nodes: [], edges: [] });
    const { nodes, edges, byId, width, height } = this.g;
    if (!nodes.length) {
      svg.setAttribute('width', 0); svg.setAttribute('height', 0);
      this.pick(null);
      return;
    }
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const marker = el('marker', { id: 'pg-net-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4,
      markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, el('defs', {}, svg));
    el('path', { d: 'M0,0 L8,4 L0,8 z' }, marker);

    const lineLayer = el('g', {}, svg);
    this.edgeEls = edges.map((e) => {
      const a = byId.get(e.from); const b = byId.get(e.to);
      const sx = a.x + a.w / 2; const sy = a.y + a.h;
      const tx = b.x + b.w / 2; const ty = b.y;
      const bend = Math.max(GAPY / 2, (ty - sy) / 2);
      const p = el('path', { class: 'e', 'marker-end': 'url(#pg-net-arrow)',
        d: `M${sx},${sy} C${sx},${sy + bend} ${tx},${ty - bend} ${tx},${ty}` }, lineLayer);
      return { e, p };
    });

    this.nodeEls = new Map();
    for (const n of nodes) {
      const cls = ['n', n.kind, n.negative ? 'negative' : ''].filter(Boolean).join(' ');
      const g = el('g', { class: cls, tabindex: 0, role: 'button', 'aria-pressed': 'false',
        'aria-label': `${kindName(n)} ${title(n)}${n.filter ? ': ' + n.filter : ''}` }, svg);
      el('title', {}, g).textContent = `${kindName(n)} ${n.id}${n.filter ? '\n' + n.filter : ''}`;
      el('rect', { x: n.x, y: n.y, width: n.w, height: n.h,
        rx: n.kind === 'terminal' ? n.h / 2 : (n.kind === 'alpha' ? 6 : 1) }, g);
      n.text.forEach((t, i) => {
        const tx = el('text', { x: n.x + n.w / 2, y: n.y + PADY + LINE * i + 12,
          'text-anchor': 'middle', class: i === 0 ? 'head' : 'sub' }, g);
        tx.textContent = t;
      });
      g.addEventListener('click', () => this.pick(n.id === this.picked ? null : n.id));
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.pick(n.id === this.picked ? null : n.id);
        }
      });
      this.nodeEls.set(n.id, g);
    }
    // The same node, if it is still in the network, stays picked across a pump.
    this.pick(byId.has(this.picked) ? this.picked : null);
  }

  pick(id) {
    this.picked = id;
    const g = this.g;
    if (!g || !this.nodeEls) return;
    this.svg.classList.toggle('picked', id !== null);
    const up = id === null ? new Set() : reach(g.byId, id, 'preds');
    const down = id === null ? new Set() : reach(g.byId, id, 'succs');
    for (const [nid, node] of this.nodeEls) {
      node.classList.toggle('sel', nid === id);
      node.classList.toggle('on', nid === id || up.has(nid) || down.has(nid));
      node.setAttribute('aria-pressed', String(nid === id));
    }
    for (const { e, p } of this.edgeEls) {
      const feeds = (up.has(e.from) && (up.has(e.to) || e.to === id));
      const fed = ((e.from === id || down.has(e.from)) && down.has(e.to));
      p.classList.toggle('on', feeds || fed);
    }
    this.describe(id, up, down);
  }

  describe(id, up, down) {
    const d = this.detail;
    d.textContent = '';
    if (id === null) { d.hidden = true; return; }
    d.hidden = false;
    const n = this.g.byId.get(id);
    const rules = [...down].map((x) => this.g.byId.get(x))
      .filter((x) => x.kind === 'terminal').map((x) => x.label);
    const schemas = [...up].map((x) => this.g.byId.get(x))
      .filter((x) => x.kind === 'alpha').map((x) => x.label);
    const rows = [
      ['node', n.id],
      ['kind', kindName(n)],
      ['label', n.label || '—'],
      ['test', n.filter || 'none'],
      ['occupancy', n.occupancy === null || n.occupancy === undefined ? 'not reported' : String(n.occupancy)],
    ];
    if (n.kind !== 'alpha') rows.push(['fed by', [...new Set(schemas)].join(', ') || '—']);
    if (n.kind !== 'terminal') rows.push(['feeds rules', [...new Set(rules)].join(', ') || '—']);
    for (const [k, v] of rows) {
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      d.append(dt, dd);
    }
  }
}
