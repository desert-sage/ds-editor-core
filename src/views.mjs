// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The inspect views over a recording, for a host page: the timeline of
// events, working memory after a picked event, the pumps with what each did,
// and, where a replay of the recording stops, the Rete network (network.mjs),
// the refracted activations, and for a picked fact its path through the alpha
// network and what holds it up.
//
// The timers at the picked point come from one re-run of the recording's
// inputs with a listener (timers.mjs), and need the program. What changed
// between a marked point and the picked one comes from the recording.
//
// createInspector puts them on a page and ties them together: picking an
// event in the timeline, or a pump, shows working memory after that event,
// and the engine's own answers at the first point after it that a replay can
// stop at (before the next input; replay.mjs). Working memory comes from the
// recording; the rest from one engine that replays the recording that far
// (Replayer), which needs the program's .dsc. The engine stays open while the
// point stays; the inspector's `close` closes it.
//
// The views style themselves with a stylesheet added to the page once
// (ds-kit-views), coloured by --ds-view-* variables, each with a default.
import { changesBetween, cutAt, memoryAt, pumpsOf, readRecording } from './recording.mjs';
import { eventText, factText, secondsText, slotsText, startOf } from './describe.mjs';
import { factsOf, refractedOf, Replayer, reteOf, whyOf } from './replay.mjs';
import { rerun, timersAt } from './timers.mjs';
import { NetworkView } from './network.mjs';

const INPUT_KINDS = new Set(['clock', 'assert', 'retract', 'external', 'pump']);

const v = (name, fallback) => `var(--ds-view-${name}, ${fallback})`;
const CODE = 'font-family: var(--ds-code-font, monospace); font-size: var(--ds-code-size, 0.85rem);';
const BORDER = v('border', '#d0d7de');

const STYLE = `
.ds-inspector { display: grid; grid-template-columns: minmax(18rem, 1fr) minmax(18rem, 1.3fr); gap: 0.75rem 1.25rem; color: ${v('text', 'inherit')}; }
.ds-inspector > .ds-head { grid-column: 1 / -1; margin: 0; color: ${v('soft', '#57606a')}; }
.ds-inspector > .ds-head.bad { color: ${v('bad', '#cf222e')}; }
.ds-inspector > section.ds-timeline-part { grid-row: span 6; }
.ds-inspector .ds-mark { font: inherit; margin: 0 0 0.35rem; }
.ds-inspector h4 { font-size: 1em; margin: 0.75rem 0 0.25rem; }
.ds-inspector h3 { font-size: 1em; margin: 0 0 0.35rem; }
.ds-inspector .ds-note { margin: 0.35rem 0 0; color: ${v('soft', '#57606a')}; font-size: 0.9em; }
.ds-inspector .ds-note.bad { color: ${v('bad', '#cf222e')}; }
.ds-timeline, .ds-pumps { list-style: none; margin: 0; padding: 0; overflow: auto; border: 1px solid ${BORDER}; ${CODE} }
.ds-timeline { max-height: 36rem; }
.ds-pumps { max-height: 14rem; }
.ds-timeline:focus-visible, .ds-pumps:focus-visible { outline: 2px solid ${v('link', '#0969da')}; }
.ds-timeline li { display: grid; grid-template-columns: 3em 6.5em 1fr; gap: 0.5em; padding: 0.1rem 0.4rem; cursor: pointer; }
.ds-timeline li.input { border-top: 1px solid ${BORDER}; }
.ds-timeline li.input:first-child { border-top: none; }
.ds-timeline li .n, .ds-timeline li .t { color: ${v('soft', '#57606a')}; text-align: right; }
.ds-timeline li .what { overflow-wrap: anywhere; }
.ds-timeline li.fault .what { color: ${v('bad', '#cf222e')}; }
.ds-timeline li.sel, .ds-pumps li.sel { background: ${v('pick', '#ddf4ff')}; }
.ds-pumps li { padding: 0.2rem 0.4rem; cursor: pointer; border-top: 1px solid ${BORDER}; }
.ds-pumps li:first-child { border-top: none; }
.ds-pumps li .t { color: ${v('soft', '#57606a')}; }
.ds-pumps li .faults { color: ${v('bad', '#cf222e')}; }
.ds-memory, .ds-table { border-collapse: collapse; width: 100%; ${CODE} }
.ds-memory caption { text-align: left; caption-side: bottom; padding-top: 0.35rem; color: ${v('soft', '#57606a')}; font-family: inherit; }
.ds-memory th, .ds-memory td, .ds-table th, .ds-table td { text-align: left; vertical-align: top; padding: 0.1rem 0.5rem; border-bottom: 1px solid ${BORDER}; }
.ds-memory td.slots, .ds-table td { overflow-wrap: anywhere; }
.ds-memory tbody tr[data-fact] { cursor: pointer; }
.ds-memory tbody tr.sel { background: ${v('pick', '#ddf4ff')}; }
.ds-memory tbody tr[data-fact]:focus-visible { outline: 2px solid ${v('link', '#0969da')}; }
.ds-net-wrap { overflow: auto; border: 1px solid ${BORDER}; }
.ds-net { display: block; font-family: var(--ds-code-font, monospace); font-size: 12px; }
.ds-net .n { cursor: pointer; outline: none; }
.ds-net .n rect { fill: ${v('surface', '#ffffff')}; stroke: ${BORDER}; stroke-width: 1.5; }
.ds-net .n.terminal rect { stroke: ${v('link', '#0969da')}; }
.ds-net .n.negative rect { stroke-dasharray: 4 3; }
.ds-net .n text { fill: ${v('text', '#1f2328')}; }
.ds-net .n text.head { font-weight: 600; }
.ds-net .n text.sub { fill: ${v('soft', '#57606a')}; }
.ds-net .n:hover rect, .ds-net .n:focus-visible rect { stroke: ${v('link', '#0969da')}; stroke-width: 2.5; }
.ds-net .n.sel rect { stroke: ${v('link', '#0969da')}; stroke-width: 3; }
.ds-net .e { fill: none; stroke: ${v('soft', '#57606a')}; stroke-width: 1.2; }
.ds-net .e.on { stroke: ${v('link', '#0969da')}; stroke-width: 2; }
.ds-net marker path { fill: ${v('soft', '#57606a')}; }
.ds-net.picked .n:not(.on), .ds-net.picked .e:not(.on) { opacity: 0.25; }
.ds-net-detail { display: grid; grid-template-columns: max-content 1fr; gap: 0.1rem 0.75rem; margin: 0.5rem 0 0; }
.ds-net-detail dt { color: ${v('soft', '#57606a')}; }
.ds-net-detail dd { margin: 0; ${CODE} }
.ds-vars { list-style: none; margin: 0; padding: 0 0 0 1.1em; ${CODE} }
.ds-scopes, .ds-watches, .ds-console .ds-vars { padding-left: 0; }
.ds-var-row { display: flex; gap: 0.25em; align-items: baseline; }
.ds-twisty { flex: none; width: 1em; padding: 0; border: none; background: none; font: inherit; color: ${v('soft', '#57606a')}; cursor: pointer; text-align: center; }
span.ds-twisty { cursor: default; }
.ds-var-name { color: ${v('link', '#0969da')}; }
.ds-scope > .ds-var-row .ds-var-name { color: inherit; font-weight: 600; }
.ds-var-value { overflow-wrap: anywhere; }
.ds-var.bad, .ds-out.bad, .ds-watch .bad .ds-var-value { color: ${v('bad', '#cf222e')}; }
.ds-more button, .ds-unwatch { font: inherit; }
.ds-watch { display: flex; gap: 0.25em; align-items: baseline; }
.ds-watch > .ds-vars { flex: 1; }
.ds-unwatch { padding: 0 0.3em; }
.ds-stack, .ds-frames { list-style: none; margin: 0; padding: 0; ${CODE} }
.ds-frames { padding-left: 1.1em; }
.ds-thread-name { color: ${v('soft', '#57606a')}; }
.ds-frame { cursor: pointer; padding: 0 0.3em; }
.ds-frame.sel { background: ${v('pick', '#ddf4ff')}; }
.ds-frame:focus-visible { outline: 2px solid ${v('link', '#0969da')}; }
.ds-console { list-style: none; margin: 0.5rem 0 0.25rem; padding: 0.2rem 0.4rem; max-height: 14rem; overflow: auto; border: 1px solid ${BORDER}; ${CODE} }
.ds-console .ds-in { color: ${v('soft', '#57606a')}; }
.ds-console-input, .ds-watch-add { display: flex; gap: 0.35em; margin: 0 0 0.35rem; }
.ds-console-input input, .ds-watch-add input { flex: 1; font: inherit; }
.ds-event-kinds { display: flex; flex-wrap: wrap; gap: 0 0.75em; align-items: baseline; }
.ds-event-kinds button { font: inherit; }
.ds-events { list-style: none; margin: 0.35rem 0 0; padding: 0.2rem 0.4rem; max-height: 14rem; overflow: auto; border: 1px solid ${BORDER}; ${CODE} }
.ds-events:empty { display: none; }
.ds-event { display: grid; grid-template-columns: 6.5em 1fr; gap: 0.5em; }
.ds-event .t { color: ${v('soft', '#57606a')}; text-align: right; }
.ds-event .what { overflow-wrap: anywhere; }
.ds-inspector > .ds-live { grid-column: 1 / -1; display: flex; gap: 0.75em; align-items: baseline; }
.ds-live button { font: inherit; }
`;

/** Adds the views' stylesheet to a document, once. */
export function addViewStyle(doc = document) {
    if (!doc.getElementById('ds-kit-views')) {
        const style = doc.createElement('style');
        style.id = 'ds-kit-views';
        style.textContent = STYLE;
        doc.head.appendChild(style);
    }
}

/** An element: its attributes, its parent (appended to), its text. Shared with debug-views.mjs. */
export function h(name, attrs = {}, parent = null, text = null) {
    const e = (parent ? parent.ownerDocument : document).createElement(name);
    for (const [k, val] of Object.entries(attrs)) {
        e.setAttribute(k, String(val));
    }
    if (text !== null) {
        e.textContent = text;
    }
    if (parent) {
        parent.appendChild(e);
    }
    return e;
}

/** Moves a pick in a list by a key: arrows, Page Up and Down, Home and End. */
function keyStep(key, at, count) {
    const last = count - 1;
    switch (key) {
        case 'ArrowDown':
            return Math.min(last, at + 1);
        case 'ArrowUp':
            return Math.max(0, at - 1);
        case 'PageDown':
            return Math.min(last, at + 10);
        case 'PageUp':
            return Math.max(0, at - 10);
        case 'Home':
            return 0;
        case 'End':
            return last;
        default:
            return null;
    }
}

/**
 * The events of a recording, one line each, an input's line ruled off above.
 * A click or the keys pick an event; `onPick` hears its index.
 */
export class TimelineView {
    /**
     * @param {HTMLElement} parent where the list goes
     * @param {{onPick?: (index: number) => void}} [options] what hears a pick
     */
    constructor(parent, { onPick = () => {} } = {}) {
        this.list = h('ol', { class: 'ds-timeline', role: 'listbox', tabindex: 0, 'aria-label': 'events' }, parent);
        this.onPick = onPick;
        this.items = [];
        this.picked = -1;
        this.list.addEventListener('click', e => {
            const li = e.target instanceof Element ? e.target.closest('li[data-index]') : null;
            if (li) {
                this.choose(Number(li.getAttribute('data-index')));
            }
        });
        this.list.addEventListener('keydown', e => {
            const next = keyStep(e.key, Math.max(0, this.picked), this.items.length);
            if (next !== null && this.items.length) {
                e.preventDefault();
                this.choose(next);
            }
        });
    }

    /** @param {{events: any[]}} recording a read recording */
    render(recording) {
        this.list.textContent = '';
        const start = startOf(recording);
        this.items = recording.events.map((e, i) => {
            const cls = ['ev', e.kind, INPUT_KINDS.has(e.kind) ? 'input' : ''].filter(Boolean).join(' ');
            const li = h('li', { class: cls, role: 'option', 'aria-selected': 'false', 'data-index': i }, this.list);
            h('span', { class: 'n' }, li, String(i + 1));
            h('span', { class: 't', title: e.clockNs === null ? '' : `${e.clockNs} ns` }, li, secondsText(e.clockNs, start));
            h('span', { class: 'what' }, li, eventText(e, start));
            return li;
        });
        this.picked = -1;
    }

    /** Shows event `i` as picked, without telling `onPick`. */
    pick(i) {
        if (this.items[this.picked]) {
            this.items[this.picked].classList.remove('sel');
            this.items[this.picked].setAttribute('aria-selected', 'false');
        }
        this.picked = i;
        const li = this.items[i];
        if (li) {
            li.classList.add('sel');
            li.setAttribute('aria-selected', 'true');
            li.scrollIntoView({ block: 'nearest' });
        }
    }

    /** Picks event `i` and tells `onPick`. */
    choose(i) {
        this.pick(i);
        this.onPick(i);
    }
}

/**
 * Working memory as a table: each live fact's id, schema, slots, and what put
 * it there. A click, Enter or Space on a fact tells `onFact` its id.
 */
export class MemoryView {
    /**
     * @param {HTMLElement} parent where the table goes
     * @param {{onFact?: (id: bigint) => void}} [options] what hears a fact picked
     */
    constructor(parent, { onFact = () => {} } = {}) {
        this.table = h('table', { class: 'ds-memory' }, parent);
        this.caption = h('caption', {}, this.table);
        const head = h('tr', {}, h('thead', {}, this.table));
        for (const name of ['fact', 'schema', 'slots', 'since', 'by']) {
            h('th', { scope: 'col' }, head, name);
        }
        this.body = h('tbody', {}, this.table);
        this.onFact = onFact;
        /** @type {Map<bigint, HTMLElement>} */
        this.rows = new Map();
    }

    /**
     * @param {Map<bigint, {schema: string | null, slots: any, since: bigint | null, rule: string | null}>} memory the live facts (recording.mjs, memoryAt)
     * @param {string} [caption] what point it is
     */
    render(memory, caption = '') {
        this.caption.textContent = caption;
        this.body.textContent = '';
        this.rows = new Map();
        if (!memory.size) {
            h('td', { colspan: 5 }, h('tr', { class: 'empty' }, this.body), 'no facts');
            return;
        }
        for (const [id, f] of memory) {
            const tr = h('tr', { tabindex: 0, 'data-fact': id, 'aria-label': `fact #${id}` }, this.body);
            h('td', {}, tr, `#${id}`);
            h('td', {}, tr, f.schema || '(external)');
            h('td', { class: 'slots' }, tr, f.slots ? slotsText(f.slots) : '');
            h('td', {}, tr, f.since === null ? '' : `seq ${f.since}`);
            h('td', {}, tr, f.rule || 'host');
            tr.addEventListener('click', () => this.onFact(id));
            tr.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.onFact(id);
                }
            });
            this.rows.set(id, tr);
        }
    }

    /** Shows fact `id` as picked, or none. */
    mark(id) {
        for (const [fid, tr] of this.rows) {
            tr.classList.toggle('sel', fid === id);
        }
    }
}

/** The pumps, each with what its rules did. A click or the keys pick a pump's event. */
export class PumpsView {
    /**
     * @param {HTMLElement} parent where the list goes
     * @param {{onPick?: (index: number) => void}} [options] what hears a pick, with the pump's event index
     */
    constructor(parent, { onPick = () => {} } = {}) {
        this.list = h('ol', { class: 'ds-pumps', role: 'listbox', tabindex: 0, 'aria-label': 'pumps' }, parent);
        this.onPick = onPick;
        this.pumps = [];
        this.items = [];
        this.picked = -1;
        this.list.addEventListener('click', e => {
            const li = e.target instanceof Element ? e.target.closest('li[data-pump]') : null;
            if (li) {
                this.choose(Number(li.getAttribute('data-pump')));
            }
        });
        this.list.addEventListener('keydown', e => {
            const next = keyStep(e.key, Math.max(0, this.picked), this.items.length);
            if (next !== null && this.items.length) {
                e.preventDefault();
                this.choose(next);
            }
        });
    }

    /**
     * @param {{events: any[]}} recording a read recording
     * @param {any[]} [pumps] its pumps (recording.mjs, pumpsOf)
     */
    render(recording, pumps = pumpsOf(recording)) {
        this.list.textContent = '';
        this.pumps = pumps;
        const start = startOf(recording);
        this.items = pumps.map((p, k) => {
            const li = h('li', { role: 'option', 'aria-selected': 'false', 'data-pump': k, 'data-index': p.index }, this.list);
            h('span', { class: 't' }, li, `pump ${k + 1} at ${secondsText(p.clockNs, start)}`);
            const lines = [];
            if (p.fires.length) {
                lines.push(['fires', `fires ${p.fires.join(', ')}`]);
            }
            for (const e of p.emits) {
                lines.push(['emits', `emits #${e.factId} ${factText(e.schema, e.slots)}`]);
            }
            for (const c of p.calls) {
                lines.push(['calls', `calls ${c.service}(${slotsText(c.args)})`]);
            }
            if (p.withdrawals.length) {
                lines.push(['withdraws', `withdraws ${p.withdrawals.map(w => `#${w.factId}`).join(', ')}`]);
            }
            if (p.publishes.length) {
                lines.push(['publishes', `publishes ${p.publishes.map(x => x.schema).join(', ')}`]);
            }
            if (p.faults.length) {
                lines.push(['faults', `faults: ${p.faults.map(f => eventText(f)).join('; ')}`]);
            }
            if (!lines.length) {
                lines.push(['quiet', 'no rule fired']);
            }
            for (const [cls, text] of lines) {
                h('div', { class: cls }, li, text);
            }
            return li;
        });
        this.picked = -1;
    }

    /** Shows as picked the pump event `i` belongs to, if any, without telling `onPick`. */
    show(i) {
        const k = this.pumps.findIndex(p => p.index <= i && i < p.end);
        if (this.items[this.picked]) {
            this.items[this.picked].classList.remove('sel');
            this.items[this.picked].setAttribute('aria-selected', 'false');
        }
        this.picked = k;
        if (this.items[k]) {
            this.items[k].classList.add('sel');
            this.items[k].setAttribute('aria-selected', 'true');
            this.items[k].scrollIntoView({ block: 'nearest' });
        }
    }

    /** Picks pump `k` and tells `onPick` its last event. */
    choose(k) {
        const p = this.pumps[k];
        if (p) {
            this.onPick(p.end - 1);
        }
    }
}

/**
 * The timers at a point as a table: each one's kind, what it is for (a rule's
 * cooldown, or a fact's TTL), when it ends, and how long that is from the
 * point (timers.mjs, timersAt).
 */
export class TimersView {
    /** @param {HTMLElement} parent where the table goes */
    constructor(parent) {
        this.body = table(parent, ['kind', 'for', 'ends', 'remaining']);
    }

    /**
     * @param {{kind: string, rule: string | null, factId: bigint | null, schema: string | null, endsNs: bigint, remainingNs: bigint | null}[]} timers the timers
     * @param {bigint | null} [start] the recording's first clock reading
     */
    render(timers, start = null) {
        fill(
            this.body,
            timers.map(t => [
                t.kind,
                t.kind === 'ttl' ? `#${t.factId} ${t.schema}` : t.rule || '',
                secondsText(t.endsNs, start),
                t.remainingNs === null ? '' : secondsText(t.remainingNs),
            ]),
        );
    }
}

/**
 * What entered and left working memory between two points, as two tables:
 * each change's event, the fact, and the rule that emitted it, if one did
 * (recording.mjs, changesBetween).
 */
export class ChangesView {
    /** @param {HTMLElement} parent where the tables go */
    constructor(parent) {
        h('h4', {}, parent, 'In');
        this.in = table(parent, ['event', 'fact', 'by']);
        h('h4', {}, parent, 'Out');
        this.out = table(parent, ['event', 'fact']);
    }

    /** @param {{asserted: any[], retracted: any[]} | null} changes the changes, none for null */
    render(changes) {
        const fact = c => `#${c.factId} ${factText(c.schema, c.slots)}`;
        fill(this.in, changes ? changes.asserted.map(c => [String(c.index + 1), fact(c), c.rule || 'host']) : []);
        fill(this.out, changes ? changes.retracted.map(c => [String(c.index + 1), fact(c)]) : []);
    }
}

const short = hex => (hex ? hex.slice(0, 12) : 'none');

/** The recording in one line: DS's version, the program, how much there is. */
function headText(rec, pumps) {
    const h0 = rec.header;
    const parts = [
        h0 ? `DS ${h0.dsVersion || '?'}` : 'no stream header',
        h0 ? `program ${short(h0.dscHash)}` : null,
        `${rec.events.length} events`,
        `${pumps.length} pumps`,
    ].filter(Boolean);
    let text = parts.join(' · ');
    if (rec.incomplete) {
        text += ' · cut short, read as far as it goes';
    }
    if (rec.error) {
        text += ` · unreadable from byte ${rec.error.offset}: ${rec.error.detail}`;
    }
    return text;
}

/** A table with these column heads in `parent`; returns its body. */
export function table(parent, heads) {
    const t = h('table', { class: 'ds-table' }, parent);
    const tr = h('tr', {}, h('thead', {}, t));
    for (const name of heads) {
        h('th', { scope: 'col' }, tr, name);
    }
    return h('tbody', {}, t);
}

/** Fills a table body with rows of text. */
export function fill(body, rows) {
    body.textContent = '';
    for (const row of rows) {
        const tr = h('tr', {}, body);
        for (const cell of row) {
            h('td', {}, tr, cell);
        }
    }
}

const NEEDS_PROGRAM = 'This needs the program the recording was made with.';
const where = cut => (cut.events === 0 ? 'before the first event' : `after event ${cut.events}`);
const message = err => String((err && err.message) || err);

/**
 * The views over one recording, tied together, in `parent`.
 *
 * @param {object} o
 * @param {HTMLElement} o.parent where the inspector goes
 * @param {any} o.api the binding (`await ds.open()`), which reads the recording and replays it
 * @param {Uint8Array} o.bytes the recording
 * @param {Uint8Array | null} [o.dsc] the program it was made with, for the engine's answers
 * @param {(index: number) => void} [o.onPick] hears each picked event's index
 * @returns {{element: HTMLElement, recording: any, pick: (index: number) => void, picked: () => number, why: (id: bigint) => void, mark: (n?: number) => void, close: () => void}} the inspector
 */
export function createInspector({ parent, api, bytes, dsc = null, onPick = () => {} }) {
    addViewStyle(parent.ownerDocument);
    const rec = readRecording(api, bytes);
    const pumps = pumpsOf(rec);
    const root = h('div', { class: 'ds-inspector' }, parent);
    h('p', { class: rec.error ? 'ds-head bad' : 'ds-head' }, root, headText(rec, pumps));

    const part = (cls, title) => {
        const s = h('section', { class: cls }, root);
        h('h3', {}, s, title);
        return s;
    };
    const note = (into, text = '') => h('p', { class: 'ds-note' }, into, text);
    const say = (p, text, bad = false) => {
        p.className = bad ? 'ds-note bad' : 'ds-note';
        p.textContent = text;
    };

    const timeline = new TimelineView(part('ds-timeline-part', 'Timeline'), { onPick: i => pick(i) });

    const memPart = part('ds-memory-part', 'Working memory');
    const memory = new MemoryView(memPart, { onFact: id => why(id) });
    const whyBox = h('div', { class: 'ds-why', hidden: '' }, memPart);
    const whyHead = h('h4', {}, whyBox);
    const whyNote = note(whyBox);
    const matchNote = note(whyBox);
    const matchBody = table(whyBox, ['node', 'kind', 'result', 'why']);
    const justNote = note(whyBox);
    const justBody = table(whyBox, ['timetag', 'rule']);

    const pumpsView = new PumpsView(part('ds-pumps-part', 'Pumps'), { onPick: i => pick(i) });

    const netPart = part('ds-network-part', 'Network');
    const svg = netPart.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ds-net');
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', 'Rete network');
    h('div', { class: 'ds-net-wrap' }, netPart).appendChild(svg);
    const detail = h('dl', { class: 'ds-net-detail', hidden: '' }, netPart);
    const netNote = note(netPart);
    const network = new NetworkView(svg, detail);

    const refractPart = part('ds-refract-part', 'Refracted');
    const refractNote = note(refractPart);
    const refractBody = table(refractPart, ['rule', 'reason', 'over facts', 'detail']);

    const timersPart = part('ds-timers-part', 'Timers');
    const timersNote = note(timersPart);
    const timersView = new TimersView(timersPart);

    const changesPart = part('ds-changes-part', 'Changes');
    const markButton = h('button', { type: 'button', class: 'ds-mark' }, changesPart, 'Mark this point');
    const changesNote = note(changesPart);
    const changesView = new ChangesView(changesPart);

    timeline.render(rec);
    pumpsView.render(rec, pumps);

    const start = startOf(rec);
    const replayer = dsc ? new Replayer(api, dsc, bytes, rec) : null;
    // The timers the run armed, heard once from a re-run of its inputs.
    const heard = dsc ? rerun(api, dsc, bytes, rec) : null;
    /** The marked point, as a count of events, or null. */
    let marked = null;
    /** The replay point shown: its cut, and the engine's answers there or why there are none. */
    let point = null;
    let current = -1;
    let fact = null;

    // The engine at the first point a replay can stop at or after n events,
    // and its network and refracted activations there. Replays only when the
    // point moves.
    const replayTo = n => {
        if (!replayer) {
            network.render(null);
            say(netNote, NEEDS_PROGRAM);
            say(refractNote, NEEDS_PROGRAM);
            fill(refractBody, []);
            return;
        }
        const cut = cutAt(rec, n);
        if (!point || point.cut.events !== cut.events) {
            try {
                const { engine } = replayer.at(n);
                point = {
                    cut,
                    engine,
                    network: reteOf(engine),
                    refracted: refractedOf(engine),
                    ids: new Set(factsOf(engine).map(f => f.id)),
                };
            } catch (err) {
                replayer.close();
                point = { cut, error: message(err) };
            }
            network.render(point.error ? null : point.network);
            fill(
                refractBody,
                point.error
                    ? []
                    : point.refracted.map(r => [r.rule, r.reason, r.factIds.map(id => `#${id}`).join(' '), r.detail || '']),
            );
        }
        if (point.error) {
            say(netNote, `The replay stopped: ${point.error}`, true);
            say(refractNote, `The replay stopped: ${point.error}`, true);
            return;
        }
        const at = where(cut);
        say(
            netNote,
            cut.events === n
                ? `The network ${at}, replayed.`
                : `The network ${at}, replayed: a replay stops before an input, once a pump's rules have run.`,
        );
        say(
            refractNote,
            point.refracted.length
                ? `${at}: ${point.refracted.length} activation(s) have fired and do not fire again for the same facts.`
                : `${at}: no activation is refracted.`,
        );
    };

    // A fact's answers from the engine where the replay stops: its path
    // through the alpha network, and the activations that hold it up.
    function why(id) {
        fact = id;
        memory.mark(id);
        whyBox.hidden = false;
        whyHead.textContent = `Fact #${id}`;
        fill(matchBody, []);
        fill(justBody, []);
        say(matchNote, '');
        say(justNote, '');
        if (!point || point.error) {
            say(whyNote, point ? `The replay stopped: ${point.error}` : NEEDS_PROGRAM, !!point);
            return;
        }
        const at = where(point.cut);
        if (!point.ids.has(id)) {
            say(whyNote, `Fact #${id} has left working memory ${at}, where the replay stops.`);
            return;
        }
        let answers;
        try {
            answers = whyOf(point.engine, id);
        } catch (err) {
            say(whyNote, `The engine could not answer: ${message(err)}`, true);
            return;
        }
        say(whyNote, `The engine's answers ${at}.`);
        say(
            matchNote,
            answers.match.length
                ? `${answers.match.length} alpha node(s) saw this fact.`
                : "No alpha node tests this fact's schema.",
        );
        fill(
            matchBody,
            answers.match.map(s => [s.node, s.kind, s.result, s.detail || '']),
        );
        say(
            justNote,
            answers.justifiers.length
                ? `${answers.justifiers.length} activation(s) hold this fact.`
                : 'No rule holds it: it was asserted, not derived logically.',
        );
        fill(
            justBody,
            answers.justifiers.map(j => [String(j.timetag), j.rule]),
        );
    }

    const after = n => (n === 0 ? 'before the first event' : `after event ${n}`);

    // The timers after n events: from the recording and the re-run.
    const showTimers = n => {
        if (!heard) {
            timersView.render([]);
            say(timersNote, NEEDS_PROGRAM);
            return;
        }
        const agenda = timersAt(rec, heard, n);
        timersView.render(agenda.timers, start);
        const at = `${after(n)}${agenda.nowNs === null ? '' : `, at ${secondsText(agenda.nowNs, start)}`}`;
        let text = agenda.timers.length
            ? `${at}: ${agenda.timers.length} timer(s) run. Pending after timers are not listed: the engine does not report them.`
            : `${at}: no cooldown or TTL runs.`;
        if (heard.error && heard.error.at < n) {
            text += ` The re-run stopped at event ${heard.error.at + 1} (${heard.error.message}): no timer armed after it is shown.`;
        }
        say(timersNote, text, !!(heard.error && heard.error.at < n));
    };

    // What changed between the marked point and n events.
    const showChanges = n => {
        if (marked === null) {
            changesView.render(null);
            say(changesNote, 'Mark a point, then pick another: what entered and left working memory between them.');
            return;
        }
        const changes = changesBetween(rec, marked, n);
        changesView.render(changes);
        say(
            changesNote,
            `From ${after(changes.from)} to ${after(changes.to)}: ${changes.asserted.length} in, ${changes.retracted.length} out.`,
        );
    };

    /** Marks the picked point (or `n` events), and shows the changes from there. */
    function mark(n = current + 1) {
        marked = Math.max(0, Math.min(rec.events.length, n));
        markButton.textContent = `Marked ${after(marked)}: mark again`;
        showChanges(current + 1);
    }
    markButton.addEventListener('click', () => mark());

    function pick(i) {
        if (i < 0 || i >= rec.events.length) {
            return;
        }
        current = i;
        timeline.pick(i);
        pumpsView.show(i);
        const live = memoryAt(rec, i + 1);
        memory.render(live, `after event ${i + 1}: ${eventText(rec.events[i], startOf(rec))}`);
        replayTo(i + 1);
        showTimers(i + 1);
        showChanges(i + 1);
        if (fact !== null && live.has(fact)) {
            why(fact);
        } else {
            fact = null;
            whyBox.hidden = true;
        }
        onPick(i);
    }

    if (rec.events.length) {
        pick(rec.events.length - 1);
    } else {
        memory.render(new Map(), 'no events');
        replayTo(0);
        showTimers(0);
        showChanges(0);
    }
    return {
        element: root,
        recording: rec,
        pick,
        picked: () => current,
        why,
        mark,
        close: () => {
            if (replayer) {
                replayer.close();
            }
            point = null;
        },
    };
}
