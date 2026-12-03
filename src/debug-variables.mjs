// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The debugger's call stack, Variables, Watch and console on a debugging
// session (dap-session.mjs), and what an editor's debug hover asks.
//
// In ds dap a thread is a firing; the focused one has two frames, the action
// and the rule, and any other one frame. `scopes` on the focused thread's top
// frame gives Bindings, Working Memory, Agenda, Cache and Calls, and on any
// other frame Bindings alone. `variables` gives a reference's children by
// `start` and `count`. `evaluate` reads a DS expression against a frame's
// bindings, and changes nothing.
//
// References hold for one stop. At each stop the views ask again; what was
// expanded stays expanded, by its path of names.
import { h } from './views.mjs';

/** How many children one `variables` request asks for. */
const PAGE = 100;
/** How deep, and how many children to a level, a hover's text goes. */
const HOVER_DEPTH = 3;
const HOVER_CHILDREN = 20;

// A DS name and its dotted slots: XID_Start or `_`, then XID_Continue
// ([LNAM.2]). The compiler's further restrictions do not matter here.
const NAME = /[\p{XID_Start}_]\p{XID_Continue}*(?:\.[\p{XID_Start}_]\p{XID_Continue}*)*/gu;

/**
 * The expression under a column of a line, as a debug hover reads it: the
 * name there, with the names it is a slot of. In `r.data.c`, `data` gives
 * `r.data`.
 *
 * @param {string} text the line
 * @param {number} column an offset in it, from 0
 * @returns {{expression: string, from: number, to: number} | null} the expression, and the name under the column as offsets in the line
 */
export function expressionAt(text, column) {
    for (const m of text.matchAll(NAME)) {
        const start = m.index ?? 0;
        const at = column - start;
        if (at < 0 || at >= m[0].length) {
            continue;
        }
        if (m[0][at] === '.') {
            return null;
        }
        const dot = m[0].indexOf('.', at);
        const end = dot === -1 ? m[0].length : dot;
        const from = m[0].lastIndexOf('.', at) + 1;
        return { expression: m[0].slice(0, end), from: start + from, to: start + end };
    }
    return null;
}

/**
 * The focused thread's top frame where the session has stopped.
 *
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} session
 * @returns {Promise<any | null>} the frame, or null where it has not stopped
 */
export async function topFrame(session) {
    const st = session.state;
    if (!st.stopped || st.ended) {
        return null;
    }
    const threads = await session.request('threads');
    if (!threads.success || !threads.body.threads.length) {
        return null;
    }
    const thread = threads.body.threads.find(t => t.id === st.stopped.threadId) || threads.body.threads[0];
    const stack = await session.request('stackTrace', { threadId: thread.id, levels: 1 });
    return stack.success && stack.body.stackFrames.length ? stack.body.stackFrames[0] : null;
}

/**
 * An expression's value at a frame, from ds dap's `evaluate`.
 *
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} session
 * @param {string} expression a DS expression, as a `where` clause writes one
 * @param {{frameId?: number | null, context?: 'watch' | 'hover' | 'repl'}} [options] the frame, none for the engine's; and what asks
 * @returns {Promise<{result: string, variablesReference: number} | {error: string}>} the value, or ds dap's refusal
 */
export async function evaluateAt(session, expression, { frameId = null, context = 'repl' } = {}) {
    const text = expression.trim();
    const r = await session.request('evaluate', { expression: text, context, ...(frameId === null ? {} : { frameId }) });
    if (!r.success) {
        return { error: r.message || 'ds dap refused' };
    }
    return { result: r.body.result, variablesReference: r.body.variablesReference || 0 };
}

/** A value's children as indented lines, to a depth. */
async function childLines(session, ref, depth, indent, lines) {
    const r = await session.request('variables', { variablesReference: ref, start: 0, count: HOVER_CHILDREN });
    if (!r.success) {
        lines.push(`${indent}(${r.message || 'ds dap refused'})`);
        return;
    }
    for (const c of r.body.variables) {
        lines.push(`${indent}${c.name}: ${c.value}`);
        if (c.variablesReference && depth > 1) {
            await childLines(session, c.variablesReference, depth - 1, `${indent}  `, lines);
        }
    }
    if (r.body.variables.length === HOVER_CHILDREN) {
        lines.push(`${indent}…`);
    }
}

/**
 * What a debug hover shows for an expression where the session has stopped:
 * its value at the top frame, and a structured value's children to three
 * levels, as text. Null where it has not stopped or ds dap refuses the
 * expression: a hover then shows nothing.
 *
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} session
 * @param {string} expression
 * @returns {Promise<string | null>} the hover's text
 */
export async function hoverText(session, expression) {
    const frame = await topFrame(session);
    if (!frame) {
        return null;
    }
    const v = await evaluateAt(session, expression, { frameId: frame.id, context: 'hover' });
    if ('error' in v) {
        return null;
    }
    const lines = [`${expression} = ${v.result}`];
    if (v.variablesReference) {
        await childLines(session, v.variablesReference, HOVER_DEPTH, '  ', lines);
    }
    return lines.join('\n');
}

/**
 * A value as a tree item: its name and value, and where it has children, a
 * toggle that asks ds dap for them, a page at a time.
 *
 * @param {HTMLElement} list the list it goes in
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} session
 * @param {{name: string, value: string, variablesReference?: number}} v
 * @param {{path: string, open: Set<string>}} at its path of names, and the paths kept open
 * @returns {HTMLElement} the item
 */
function valueItem(list, session, v, at) {
    const li = h('li', { class: 'ds-var', 'data-name': v.name }, list);
    const row = h('div', { class: 'ds-var-row' }, li);
    const ref = v.variablesReference || 0;
    const twisty = ref ? h('button', { type: 'button', class: 'ds-twisty', 'aria-expanded': 'false', 'aria-label': `${v.name}: show its parts` }, row, '▸') : h('span', { class: 'ds-twisty' }, row, '');
    if (v.name !== '') {
        h('span', { class: 'ds-var-name' }, row, v.name);
    }
    if (v.name !== '' && v.value !== '') {
        h('span', { class: 'ds-var-sep' }, row, ': ');
    }
    if (v.value !== '') {
        h('span', { class: 'ds-var-value' }, row, v.value);
    }
    if (!ref) {
        return li;
    }
    let kids = null;
    const show = async open => {
        twisty.setAttribute('aria-expanded', String(open));
        twisty.textContent = open ? '▾' : '▸';
        if (open) {
            at.open.add(at.path);
        } else {
            at.open.delete(at.path);
        }
        if (open && !kids) {
            kids = h('ul', { class: 'ds-vars' }, li);
            await childItems(kids, session, ref, 0, at);
        } else if (kids) {
            kids.hidden = !open;
        }
    };
    twisty.addEventListener('click', () => show(twisty.getAttribute('aria-expanded') !== 'true'));
    li.dsOpen = show;
    if (at.open.has(at.path)) {
        li.dsOpening = show(true);
    }
    return li;
}

/** A reference's children, from `start`, and a "More" item where a page came back full. */
async function childItems(list, session, ref, start, at) {
    const r = await session.request('variables', { variablesReference: ref, start, count: PAGE });
    if (!r.success) {
        h('li', { class: 'ds-var bad' }, list, r.message || 'ds dap refused');
        return;
    }
    const opening = [];
    for (const v of r.body.variables) {
        const li = valueItem(list, session, v, { path: `${at.path}/${v.name}`, open: at.open });
        if (li.dsOpening) {
            opening.push(li.dsOpening);
        }
    }
    if (r.body.variables.length === PAGE) {
        const more = h('li', { class: 'ds-var ds-more' }, list);
        h('button', { type: 'button' }, more, 'More…').addEventListener('click', async () => {
            more.remove();
            await childItems(list, session, ref, start + PAGE, at);
        });
    }
    await Promise.all(opening);
}

/**
 * The call stack, Variables, Watch and console on a debugging session. Each
 * follows the stop; the frame picked in the call stack is the one Variables,
 * Watch and the console read, the focused thread's top frame at each stop.
 *
 * @param {object} o
 * @param {HTMLElement} o.parent where the call stack, Variables and Watch go
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} o.session the session
 * @param {Node | null} [o.before] the node in `parent` they go before; the end unless given
 * @param {HTMLElement | null} [o.consoleParent] where the console goes; after Watch unless given
 * @param {string[]} [o.watches] the watch expressions to start with
 * @returns {{refresh: (newStop?: boolean) => Promise<void>, select: (frameId: number) => Promise<void>, frame: () => number | null, evaluate: (expression: string) => Promise<any>, watch: (expression: string) => Promise<void>, unwatch: (expression: string) => Promise<void>, watches: () => string[], close: () => void}} the views
 */
export function createDebugVariables({ parent, session, before = null, consoleParent = null, watches = [] }) {
    const doc = parent.ownerDocument;
    const part = (into, cls, title, at = null) => {
        const s = doc.createElement('section');
        s.className = cls;
        into.insertBefore(s, at);
        h('h3', {}, s, title);
        return s;
    };
    const note = into => h('p', { class: 'ds-note' }, into);
    const say = (p, text, bad = false) => {
        p.className = bad ? 'ds-note bad' : 'ds-note';
        p.textContent = text;
    };

    const stackPart = part(parent, 'ds-stack-part', 'Call stack', before);
    const stackNote = note(stackPart);
    const stackList = h('ol', { class: 'ds-stack' }, stackPart);

    const varsPart = part(parent, 'ds-variables-part', 'Variables', before);
    const varsNote = note(varsPart);
    const varsList = h('ul', { class: 'ds-vars ds-scopes' }, varsPart);

    const watchPart = part(parent, 'ds-watch-part', 'Watch', before);
    const watchForm = h('form', { class: 'ds-watch-add' }, watchPart);
    const watchInput = h('input', { name: 'expression', placeholder: 'expression to watch', size: 24, 'aria-label': 'expression to watch' }, watchForm);
    h('button', { type: 'submit' }, watchForm, 'Watch');
    const watchList = h('ul', { class: 'ds-vars ds-watches' }, watchPart);

    const consolePart = part(consoleParent || parent, 'ds-console-part', 'Console', consoleParent ? null : before);
    const consoleLog = h('ol', { class: 'ds-console', 'aria-label': 'console', 'aria-live': 'polite' }, consolePart);
    const consoleForm = h('form', { class: 'ds-console-input' }, consolePart);
    const consoleInput = h('input', { name: 'expression', placeholder: 'DS expression at the picked frame', size: 36, 'aria-label': 'console expression' }, consoleForm);
    h('button', { type: 'submit' }, consoleForm, 'Evaluate');

    /** The frame Variables, Watch and the console read. */
    let picked = null;
    /** The paths of the values kept open across stops. */
    const open = new Set(['Bindings']);
    const watched = [...watches];
    const history = [];
    let back = 0;
    let closed = false;

    async function showFrame() {
        varsList.textContent = '';
        if (picked === null) {
            return;
        }
        const scopes = await session.request('scopes', { frameId: picked });
        if (!scopes.success) {
            say(varsNote, scopes.message || 'ds dap refused', true);
            return;
        }
        say(varsNote, scopes.body.scopes.some(s => s.name === 'Bindings') ? 'The picked frame\'s scopes.' : 'The engine binds nothing here: pick a firing to read its bindings.');
        const opening = [];
        for (const s of scopes.body.scopes) {
            const li = valueItem(varsList, session, { name: s.name, value: '', variablesReference: s.variablesReference }, { path: s.name, open });
            li.classList.add('ds-scope');
            if (li.dsOpening) {
                opening.push(li.dsOpening);
            }
        }
        await Promise.all(opening);
    }

    async function showWatches() {
        watchList.textContent = '';
        for (const expression of watched) {
            const li = h('li', { class: 'ds-watch', 'data-expression': expression }, watchList);
            const remove = h('button', { type: 'button', class: 'ds-unwatch', 'aria-label': `stop watching ${expression}` }, li, '×');
            remove.addEventListener('click', () => unwatch(expression));
            const inner = h('ul', { class: 'ds-vars' }, li);
            if (picked === null && !session.state.stopped) {
                valueItem(inner, session, { name: expression, value: 'not stopped' }, { path: `watch:${expression}`, open });
                continue;
            }
            const v = await evaluateAt(session, expression, { frameId: picked, context: 'watch' });
            if ('error' in v) {
                const item = valueItem(inner, session, { name: expression, value: v.error }, { path: `watch:${expression}`, open });
                item.classList.add('bad');
            } else {
                const item = valueItem(inner, session, { name: expression, value: v.result, variablesReference: v.variablesReference }, { path: `watch:${expression}`, open });
                if (item.dsOpening) {
                    await item.dsOpening;
                }
            }
        }
    }

    async function showStack() {
        stackList.textContent = '';
        const st = session.state;
        if (st.ended) {
            say(stackNote, st.ended, true);
            picked = null;
            return;
        }
        if (!st.stopped) {
            say(stackNote, 'Not stopped yet.');
            picked = null;
            return;
        }
        const threads = await session.request('threads');
        if (!threads.success) {
            say(stackNote, threads.message || 'ds dap refused', true);
            picked = null;
            return;
        }
        const focused = st.stopped.threadId;
        let top = null;
        let first = null;
        let seen = false;
        for (const t of threads.body.threads) {
            const li = h('li', { class: 'ds-thread', 'data-thread': t.id }, stackList);
            h('span', { class: 'ds-thread-name' }, li, t.name);
            const frames = h('ol', { class: 'ds-frames' }, li);
            const stack = await session.request('stackTrace', { threadId: t.id });
            for (const f of stack.success ? stack.body.stackFrames : []) {
                const fi = h('li', { class: 'ds-frame', 'data-frame': f.id, tabindex: 0 }, frames, `${f.name}${f.line ? `, line ${f.line}` : ''}`);
                const pick = () => select(f.id);
                fi.addEventListener('click', pick);
                fi.addEventListener('keydown', e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        pick();
                    }
                });
                if (f.id === picked) {
                    seen = true;
                }
                if (first === null) {
                    first = f.id;
                }
                if (top === null && t.id === focused) {
                    top = f.id;
                }
            }
        }
        // A frame picked at this stop stays; at a new stop, the focused thread's top frame.
        if (!seen) {
            picked = top ?? first;
        }
        say(stackNote, `${threads.body.threads.length} firing(s) at this stop.`);
        mark();
    }

    function mark() {
        for (const li of stackList.querySelectorAll('.ds-frame')) {
            li.classList.toggle('sel', Number(li.getAttribute('data-frame')) === picked);
        }
    }

    // Refreshes run one after another, each at the stop it finds.
    let refreshing = Promise.resolve();
    const run = fn => {
        refreshing = refreshing.then(fn, fn);
        return refreshing;
    };

    /**
     * Asks ds dap for the call stack, the picked frame's scopes and the
     * watches, where the session has stopped. At a new stop the picked frame
     * is the focused thread's top one: frame ids are ds dap's for one stop.
     *
     * @param {boolean} [newStop] whether the session has moved since the last
     */
    const refresh = (newStop = false) =>
        run(async () => {
            if (closed) {
                return;
            }
            if (newStop) {
                picked = null;
            }
            await showStack();
            await showFrame();
            await showWatches();
        });

    /**
     * Picks a frame: Variables, Watch and the console read it.
     *
     * @param {number} frameId
     */
    const select = frameId =>
        run(async () => {
            picked = frameId;
            mark();
            await showFrame();
            await showWatches();
        });

    /** @param {string} expression watched from now on, at each stop */
    const watch = expression => {
        const e = expression.trim();
        if (e && !watched.includes(e)) {
            watched.push(e);
        }
        return run(showWatches);
    };

    /** @param {string} expression watched no more */
    const unwatch = expression => {
        const i = watched.indexOf(expression);
        if (i !== -1) {
            watched.splice(i, 1);
        }
        return run(showWatches);
    };

    /**
     * Evaluates in the console, at the picked frame, and logs the expression and its value.
     *
     * @param {string} expression
     */
    async function evaluate(expression) {
        const e = expression.trim();
        if (!e) {
            return null;
        }
        history.push(e);
        back = 0;
        h('li', { class: 'ds-in' }, consoleLog, `› ${e}`);
        const v = await evaluateAt(session, e, { frameId: picked, context: 'repl' });
        const out = h('li', { class: 'ds-out' }, consoleLog);
        const inner = h('ul', { class: 'ds-vars' }, out);
        if ('error' in v) {
            out.classList.add('bad');
            h('li', { class: 'ds-var' }, inner, v.error);
        } else {
            valueItem(inner, session, { name: '', value: v.result, variablesReference: v.variablesReference }, { path: `console:${history.length}`, open: new Set() });
        }
        consoleLog.scrollTop = consoleLog.scrollHeight;
        return v;
    }

    watchForm.addEventListener('submit', e => {
        e.preventDefault();
        const value = watchInput.value;
        watchInput.value = '';
        watch(value);
    });
    consoleForm.addEventListener('submit', e => {
        e.preventDefault();
        const value = consoleInput.value;
        consoleInput.value = '';
        evaluate(value);
    });
    consoleInput.addEventListener('keydown', e => {
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && history.length) {
            e.preventDefault();
            back = Math.max(0, Math.min(history.length, back + (e.key === 'ArrowUp' ? 1 : -1)));
            consoleInput.value = back ? history[history.length - back] : '';
        }
    });

    // Each answer that moved the session brings the views up to its stop.
    let moved = false;
    const stop = session.listen((kind, v) => {
        if (kind === 'event' && (v.event === 'stopped' || v.event === 'terminated')) {
            moved = true;
        }
        if (kind === 'answer' && moved) {
            moved = false;
            refresh(true);
        }
    });

    say(stackNote, 'Not stopped yet.');
    return {
        refresh,
        select,
        frame: () => picked,
        evaluate,
        watch,
        unwatch,
        watches: () => [...watched],
        close() {
            closed = true;
            stop();
        },
    };
}
