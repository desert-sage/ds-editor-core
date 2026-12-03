// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The inspector on a debugging session (dap-session.mjs): the same questions
// the recording inspector (views.mjs) answers, asked of the host's `ds dap`
// where the session has stopped, and its "what if": asserting, retracting,
// answering a call and installing a mock, and the timelines they open.
//
// At each stop it asks ds dap for the firing (ds/getActivationPath), working
// memory, the timer agenda, the Rete network and refraction, and for a picked
// fact its justifiers, lineage and match trace. Mid-cascade, ds dap refuses
// the network, refraction and a match trace until a settled point; a refusal
// is shown as ds dap gives it. The changes are working memory now against
// working memory at a marked stop, by fact id. The call stack, Variables,
// Watch and the console are debug-variables.mjs's. The Events part logs ds
// dap's custom events of the kinds ticked (ds/streamEvents).
import { NetworkView } from './network.mjs';
import { createDebugVariables } from './debug-variables.mjs';
import { factText, slotsText } from './describe.mjs';
import { addViewStyle, fill, h, table } from './views.mjs';

const ns = n => (n === null || n === undefined ? '' : `${(Number(n) / 1e9).toFixed(3)} s`);

/** ds dap's custom events (ds/streamEvents), by kind, as the Events part offers them. */
export const EVENT_KINDS = [
    ['factAsserted', 'asserted'],
    ['factRetracted', 'retracted'],
    ['logicalFactFlipped', 'logical flips'],
    ['callMade', 'calls'],
    ['callAnswered', 'answers'],
];
const EVENT_NAMES = new Set(EVENT_KINDS.map(([k]) => `ds/${k}`));
/** How many events the log keeps. */
const EVENTS_KEPT = 500;

/** Who asserted or retracted a fact, as ds/getFactLineage gives it. */
const byText = x => (!x ? '' : x.kind === 'rule' ? `rule ${x.rule_name} (${x.firing})` : x.kind.replace(/_/g, ' '));

/**
 * One custom event as a line.
 *
 * @param {string} kind its name without `ds/`
 * @param {any} b its body
 * @returns {string}
 */
export function dapEventText(kind, b) {
    switch (kind) {
        case 'factAsserted':
            return `+ ${b.fact_id} ${factText(b.schema, b.slots || {})}, by ${byText(b.asserter)}`;
        case 'factRetracted':
            return `− ${b.fact_id} ${b.schema}, by ${byText(b.retractor)}`;
        case 'logicalFactFlipped':
            return `${b.fact_id} ${b.schema} ${b.direction === 'assert' ? 'holds' : 'no longer holds'} (${b.justifier_count} justifier(s))`;
        case 'callMade':
            return `call ${b.service} ${b.corr} ${slotsText(b.kwargs || {})}, from ${b.firing}`;
        case 'callAnswered':
            return `answer ${b.service} ${b.corr}: ${'error' in b ? `error ${JSON.stringify(b.error)}` : slotsText(b.response || {})}`;
        default:
            return JSON.stringify(b);
    }
}

/** A form row: a label and its control. */
function field(parent, label, control) {
    const l = h('label', { class: 'ds-field' }, parent, `${label} `);
    l.appendChild(control);
    return control;
}

/**
 * The inspector on a debugging session, in `parent`. It follows each stop.
 *
 * @param {object} o
 * @param {HTMLElement} o.parent where it goes
 * @param {ReturnType<typeof import('./dap-session.mjs').dapSession>} o.session the session
 * @param {boolean} [o.live] whether the session debugs a live engine's recording, which it can catch up with
 * @returns {{element: HTMLElement, refresh: () => Promise<void>, why: (factId: string) => Promise<void>, mark: () => void, variables: ReturnType<typeof createDebugVariables>, events: (kinds: string[]) => Promise<any>, close: () => void}} the inspector, with its call stack, Variables, Watch, console and event log
 */
export function createDebugInspector({ parent, session, live = false }) {
    const doc = parent.ownerDocument;
    addViewStyle(doc);
    const root = h('div', { class: 'ds-inspector ds-debug' }, parent);
    const head = h('p', { class: 'ds-head' }, root, 'Not stopped yet.');

    // A session on a live engine's recording catches up with it: the host
    // replays the recording so far from its start, the breakpoints kept.
    let liveNote = null;
    if (live) {
        const livePart = h('div', { class: 'ds-live' }, root);
        const catchUp = h('button', { type: 'button', class: 'ds-catch-up' }, livePart, 'Catch up with the live engine');
        liveNote = h('span', { class: 'ds-note' }, livePart, 'The recording so far, from the engine\'s start.');
        catchUp.addEventListener('click', async () => {
            catchUp.disabled = true;
            const r = await session.catchUp();
            catchUp.disabled = false;
            liveNote.className = r.success ? 'ds-note' : 'ds-note bad';
            liveNote.textContent = r.success
                ? `Caught up: ${r.body.event_count} events, to ${ns(r.body.duration_ns)}. The replay starts over, the breakpoints kept.`
                : r.message || 'ds dap refused';
        });
    }

    const part = (cls, title) => {
        const s = h('section', { class: cls }, root);
        h('h3', {}, s, title);
        return s;
    };
    const note = into => h('p', { class: 'ds-note' }, into);
    const say = (p, text, bad = false) => {
        p.className = bad ? 'ds-note bad' : 'ds-note';
        p.textContent = text;
    };

    const firingPart = part('ds-firing-part', 'Firing');
    const firingNote = note(firingPart);
    const firingBody = table(firingPart, ['pattern', 'binding', 'fact', 'slots', 'join']);

    const memPart = part('ds-memory-part', 'Working memory');
    const memNote = note(memPart);
    const memBody = table(memPart, ['fact', 'schema', 'slots', 'logical', 'ttl left']);
    const whyBox = h('div', { class: 'ds-why', hidden: '' }, memPart);
    const whyHead = h('h4', {}, whyBox);
    const lineageNote = note(whyBox);
    const justNote = note(whyBox);
    const justBody = table(whyBox, ['firing', 'rule', 'at']);
    const matchNote = note(whyBox);
    const matchBody = table(whyBox, ['node', 'kind', 'result', 'why']);
    const retractButton = h('button', { type: 'button', class: 'ds-retract' }, whyBox, 'Retract (what if)');

    const netPart = part('ds-network-part', 'Network');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ds-net');
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', 'Rete network');
    h('div', { class: 'ds-net-wrap' }, netPart).appendChild(svg);
    const detail = h('dl', { class: 'ds-net-detail', hidden: '' }, netPart);
    const netNote = note(netPart);
    const network = new NetworkView(svg, detail);

    const refractPart = part('ds-refract-part', 'Refracted');
    const refractNote = note(refractPart);
    const refractBody = table(refractPart, ['rule', 'reason', 'detail', 'bindings']);

    const timersPart = part('ds-timers-part', 'Timers');
    const timersNote = note(timersPart);
    const timersBody = table(timersPart, ['kind', 'for', 'ends', 'remaining']);

    const changesPart = part('ds-changes-part', 'Changes');
    const markButton = h('button', { type: 'button', class: 'ds-mark' }, changesPart, 'Mark this stop');
    const changesNote = note(changesPart);
    h('h4', {}, changesPart, 'In');
    const inBody = table(changesPart, ['fact', 'schema', 'slots']);
    h('h4', {}, changesPart, 'Out');
    const outBody = table(changesPart, ['fact', 'schema', 'slots']);

    const timelinesPart = part('ds-timelines-part', 'Timelines');
    const timelinesNote = note(timelinesPart);
    const timelinesList = h('ul', { class: 'ds-timelines' }, timelinesPart);

    const whatIfPart = part('ds-whatif-part', 'What if');
    const whatIfNote = note(whatIfPart);
    const assertForm = h('form', { class: 'ds-assert' }, whatIfPart);
    const assertSchema = field(assertForm, 'Assert', h('input', { name: 'schema', placeholder: 'schema', size: 12 }));
    const assertSlots = field(assertForm, 'slots', h('input', { name: 'slots', placeholder: '{"slot": "value"}', size: 28 }));
    h('button', { type: 'submit' }, assertForm, 'Assert');
    const answerForm = h('form', { class: 'ds-answer' }, whatIfPart);
    const answerCorr = field(answerForm, 'Answer call', h('input', { name: 'corr', placeholder: 'corr', size: 12 }));
    const answerBody = field(answerForm, 'response', h('input', { name: 'response', placeholder: '{"slot": "value"}', size: 28 }));
    h('button', { type: 'submit' }, answerForm, 'Answer');
    const mockForm = h('form', { class: 'ds-mock' }, whatIfPart);
    const mockService = field(mockForm, 'Mock service', h('input', { name: 'service', placeholder: 'service', size: 12 }));
    const mockBody = field(mockForm, 'response', h('input', { name: 'response', placeholder: '{"slot": "value"}', size: 28 }));
    const mockTimes = field(mockForm, 'times', h('input', { name: 'times', type: 'number', min: 0, value: 1, size: 3 }));
    h('button', { type: 'submit' }, mockForm, 'Install');
    const mocksList = h('ul', { class: 'ds-mocks' }, whatIfPart);

    // ds dap's custom events, chosen by kind (ds/streamEvents); they go out
    // only while the session moves forward.
    const eventsPart = part('ds-events-part', 'Events');
    const eventsNote = note(eventsPart);
    const eventsKinds = h('div', { class: 'ds-event-kinds' }, eventsPart);
    const kindBoxes = new Map();
    for (const [kind, label] of EVENT_KINDS) {
        const l = h('label', { class: 'ds-field' }, eventsKinds);
        const box = h('input', { type: 'checkbox', name: kind }, l);
        l.append(` ${label} `);
        kindBoxes.set(kind, box);
        box.addEventListener('change', () => stream());
    }
    h('button', { type: 'button', class: 'ds-events-clear' }, eventsKinds, 'Clear').addEventListener('click', () => {
        eventsList.textContent = '';
    });
    const eventsList = h('ol', { class: 'ds-events', 'aria-label': 'events' }, eventsPart);

    const outPart = part('ds-output-part', 'Output');
    const outList = h('ol', { class: 'ds-output' }, outPart);

    // The call stack, Variables and Watch first, and the console with the output.
    const variables = createDebugVariables({ parent: root, session, before: firingPart, consoleParent: outPart });

    /** The facts at the stop, by id, and those at the mark. */
    let facts = new Map();
    let marked = null;
    let picked = null;
    /** Installed mocks, by id: ds dap has no request that lists them. */
    const mocks = new Map();
    let closed = false;
    /** How many times the session has moved: a "what if" that moved it refreshes from the stop. */
    let stops = 0;

    const ask = (command, args) => session.request(command, args);
    const refusal = r => r.message || 'ds dap refused';

    const showChanges = () => {
        if (!marked) {
            say(changesNote, 'Mark a stop, then step: what entered and left working memory between them.');
            fill(inBody, []);
            fill(outBody, []);
            return;
        }
        const row = f => [f.fact_id, f.schema, slotsText(f.slots)];
        const came = [...facts.values()].filter(f => !marked.facts.has(f.fact_id));
        const went = [...marked.facts.values()].filter(f => !facts.has(f.fact_id));
        fill(inBody, came.map(row));
        fill(outBody, went.map(row));
        say(changesNote, `From the stop marked (${marked.where}) to this one: ${came.length} in, ${went.length} out.`);
    };

    const where = () => {
        const s = session.state.stopped;
        return s ? s.reason : 'no stop';
    };

    /** A fact's answers: lineage, justifiers and its match trace. */
    async function why(factId) {
        picked = factId;
        whyBox.hidden = false;
        const f = facts.get(factId);
        whyHead.textContent = f ? `Fact ${factId} ${factText(f.schema, f.slots)}` : `Fact ${factId}`;
        for (const tr of memBody.querySelectorAll('tr')) {
            tr.classList.toggle('sel', tr.getAttribute('data-fact') === factId);
        }
        const [lineage, just, match] = await Promise.all([
            ask('ds/getFactLineage', { fact_id: factId }),
            ask('ds/getJustifiers', { fact_id: factId }),
            ask('ds/getMatchTrace', { fact_id: factId }),
        ]);
        if (lineage.success) {
            const a = lineage.body.asserter;
            const r = lineage.body.retractor;
            const by = x => (x.kind === 'rule' ? `rule ${x.rule_name} (${x.firing})` : x.kind);
            say(lineageNote, `Asserted by ${by(a)} at ${ns(a.clock_ns)}${r ? `; retracted by ${by(r)} at ${ns(r.clock_ns)}` : '; still in working memory'}.`);
        } else {
            say(lineageNote, refusal(lineage), true);
        }
        if (just.success) {
            const list = just.body.justifiers;
            say(justNote, list.length ? `${list.length} activation(s) hold this fact.` : 'No rule holds it: it was asserted, not derived logically.');
            fill(justBody, list.map(j => [j.firing, j.display_name || j.rule_name, ns(j.clock_ns)]));
        } else {
            say(justNote, refusal(just), true);
            fill(justBody, []);
        }
        if (match.success) {
            say(matchNote, `${match.body.path.length} alpha node(s) saw this fact.`);
            fill(matchBody, match.body.path.map(s => [s.node_id, s.node_kind, s.result, s.detail || '']));
        } else {
            say(matchNote, refusal(match), true);
            fill(matchBody, []);
        }
    }

    // Refreshes run one after another: each asks ds dap at the stop it finds.
    let refreshing = Promise.resolve();
    const refresh = () => {
        refreshing = refreshing.then(refreshNow, refreshNow);
        return refreshing;
    };

    /** Asks ds dap for every view where the session has stopped. */
    async function refreshNow() {
        if (closed) {
            return;
        }
        const st = session.state;
        if (st.ended) {
            head.className = 'ds-head bad';
            head.textContent = st.ended;
            return;
        }
        const threads = await ask('threads');
        const thread = threads.success && threads.body.threads.length ? threads.body.threads.find(t => t.id === (st.stopped && st.stopped.threadId)) || threads.body.threads[0] : null;
        let frame = null;
        if (thread) {
            const stack = await ask('stackTrace', { threadId: thread.id, levels: 1 });
            frame = stack.success && stack.body.stackFrames.length ? stack.body.stackFrames[0] : null;
        }
        const s = st.stopped;
        head.className = 'ds-head';
        head.textContent = s
            ? `Stopped: ${s.reason}${s.description ? `, ${s.description}` : ''}${thread ? `, in ${thread.name}` : ''}${frame && frame.line ? ` at line ${frame.line} (${frame.name})` : ''}.`
            : 'Not stopped yet.';

        const firing = thread ? await ask('ds/getActivationPath', { threadId: thread.id }) : null;
        if (firing && firing.success) {
            say(firingNote, `${firing.body.display_name}: the facts each pattern matched.`);
            fill(firingBody, firing.body.steps.map(p => [String(p.pattern_index + 1), p.binding || '', p.fact_id || '', p.slots ? slotsText(p.slots) : '', p.join_result]));
        } else {
            say(firingNote, firing ? refusal(firing) : 'No firing at this stop.', !!firing);
            fill(firingBody, []);
        }

        const [memory, timers, net, refracted, timelines] = await Promise.all([
            ask('ds/getWorkingMemory', {}),
            ask('ds/getTimerAgenda', {}),
            ask('ds/getReteNetwork', { include_occupancy: true }),
            ask('ds/getRefractedActivations', { rule_name: '' }),
            ask('ds/timelines'),
        ]);

        facts = new Map();
        memBody.textContent = '';
        if (memory.success) {
            for (const f of memory.body.facts) {
                facts.set(f.fact_id, f);
                const tr = h('tr', { tabindex: 0, 'data-fact': f.fact_id }, memBody);
                for (const cell of [f.fact_id, f.schema, slotsText(f.slots), f.logical ? 'yes' : 'no', ns(f.ttl_remaining_ns)]) {
                    h('td', {}, tr, cell);
                }
                const pick = () => why(f.fact_id);
                tr.addEventListener('click', pick);
                tr.addEventListener('keydown', e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        pick();
                    }
                });
            }
            say(memNote, `${memory.body.total} fact(s) at this stop.`);
        } else {
            say(memNote, refusal(memory), true);
        }

        if (timers.success) {
            say(timersNote, timers.body.timers.length ? `${timers.body.timers.length} timer(s) run. Pending after timers are not listed.` : 'No cooldown or TTL runs.');
            fill(timersBody, timers.body.timers.map(t => [t.kind, t.kind === 'ttl' ? t.fact_id : t.rule_name, ns(t.ends_at_ns), ns(t.remaining_ns)]));
        } else {
            say(timersNote, refusal(timers), true);
            fill(timersBody, []);
        }

        if (net.success) {
            network.render({
                nodes: net.body.nodes.map(n => ({
                    id: n.id,
                    kind: n.kind,
                    label: n.label,
                    filter: n.filter || '',
                    occupancy: n.occupancy ?? n.pending_activations ?? null,
                    negative: false,
                })),
                edges: net.body.edges.map(e => ({ from: e.from, to: e.to })),
            });
            say(netNote, net.body.truncated ? `The first nodes of ${net.body.node_count}.` : 'The network at this stop.');
        } else {
            network.render(null);
            say(netNote, refusal(net), true);
        }

        if (refracted.success) {
            const list = refracted.body.refracted;
            say(refractNote, list.length ? `${list.length} activation(s) have fired and do not fire again for the same facts.` : 'No activation is refracted.');
            fill(refractBody, list.map(r => [r.display_name || r.rule_name, r.reason, r.detail || '', slotsText(r.bindings || {})]));
        } else {
            say(refractNote, refusal(refracted), true);
            fill(refractBody, []);
        }

        timelinesList.textContent = '';
        if (timelines.success) {
            for (const t of timelines.body.timelines) {
                const li = h('li', { 'data-timeline': t.timeline, class: t.current ? 'sel' : '' }, timelinesList);
                h('span', {}, li, t.timeline === '%0' ? '%0, the run' : `${t.timeline}, from ${t.from} at ${ns(t.at_ns)}: ${t.change || ''}`);
                if (!t.current) {
                    h('button', { type: 'button', class: 'ds-switch' }, li, 'Follow').addEventListener('click', () => act('ds/switchTimeline', { timeline: t.timeline }));
                    if (t.timeline !== '%0') {
                        h('button', { type: 'button', class: 'ds-drop' }, li, 'Drop').addEventListener('click', () => act('ds/dropTimeline', { timeline: t.timeline }));
                    }
                }
            }
            say(timelinesNote, timelines.body.timelines.length > 1 ? 'The run and its forks.' : 'The run alone: a change in "What if" opens a fork.');
        } else {
            say(timelinesNote, refusal(timelines), true);
        }

        outList.textContent = '';
        for (const line of st.output.slice(-50)) {
            h('li', { class: line.category }, outList, line.output.replace(/\n$/, ''));
        }
        showChanges();
        if (picked && facts.has(picked)) {
            await why(picked);
        } else {
            picked = null;
            whyBox.hidden = true;
        }
    }

    /** A "what if" request: its answer said, then the views where it landed. */
    async function act(command, args) {
        const before = stops;
        const r = await ask(command, args);
        say(whatIfNote, r.success ? (r.body && r.body.message) || `${command} done.` : refusal(r), !r.success);
        if (r.success && command === 'ds/installMock' && r.body && r.body.mock_id) {
            mocks.set(r.body.mock_id, `${args.service || args.corr}: ${JSON.stringify(args.response)}`);
        }
        if (r.success && command === 'ds/removeMock') {
            mocks.delete(args.mock_id);
        }
        mocksList.textContent = '';
        for (const [id, text] of mocks) {
            const li = h('li', { 'data-mock': id }, mocksList, `${id} ${text} `);
            h('button', { type: 'button' }, li, 'Remove').addEventListener('click', () => act('ds/removeMock', { mock_id: id }));
        }
        // A request that moved the session refreshes from its stop; one that did not, here.
        if (stops === before) {
            await refresh();
        }
        return r;
    }

    const json = (input, what) => {
        try {
            return JSON.parse(input.value || '{}');
        } catch {
            say(whatIfNote, `${what}: ${input.value} is not JSON.`, true);
            return null;
        }
    };
    assertForm.addEventListener('submit', e => {
        e.preventDefault();
        const slots = json(assertSlots, 'Slots');
        if (slots) {
            act('ds/assertFact', { schema: assertSchema.value, slots });
        }
    });
    answerForm.addEventListener('submit', e => {
        e.preventDefault();
        const response = json(answerBody, 'Response');
        if (response) {
            act('ds/answerCall', { corr: answerCorr.value, response });
        }
    });
    mockForm.addEventListener('submit', e => {
        e.preventDefault();
        const response = json(mockBody, 'Response');
        if (response) {
            act('ds/installMock', { service: mockService.value, response, times: Number(mockTimes.value) });
        }
    });
    retractButton.addEventListener('click', () => {
        if (picked) {
            act('ds/retractFact', { fact_id: picked });
        }
    });
    markButton.addEventListener('click', () => mark());

    /** Asks ds dap for the kinds ticked; its refusal, if any, is said. */
    async function stream() {
        const kinds = [...kindBoxes].filter(([, box]) => box.checked).map(([kind]) => kind);
        const r = await ask('ds/streamEvents', { kinds });
        say(eventsNote, r.success ? (kinds.length ? 'Each goes out while the session moves forward.' : 'No events chosen.') : refusal(r), !r.success);
        return r;
    }

    function logEvent(e) {
        const kind = e.event.slice(3);
        const li = h('li', { class: `ds-event ${kind}`, 'data-kind': kind }, eventsList);
        h('span', { class: 't' }, li, ns(e.body && e.body.clock_ns));
        h('span', { class: 'what' }, li, dapEventText(kind, e.body || {}));
        while (eventsList.childElementCount > EVENTS_KEPT) {
            eventsList.firstElementChild.remove();
        }
        li.scrollIntoView?.({ block: 'nearest' });
    }

    function mark() {
        marked = { facts: new Map(facts), where: where() };
        markButton.textContent = 'Marked: mark again';
        showChanges();
    }

    // Each answer that moved the session brings the views up to its stop.
    let moved = false;
    const stop = session.listen((kind, v) => {
        if (kind === 'event' && EVENT_NAMES.has(v.event)) {
            logEvent(v);
        }
        if (kind === 'event' && (v.event === 'stopped' || v.event === 'terminated')) {
            moved = true;
            stops++;
        }
        if (kind === 'answer' && moved) {
            moved = false;
            refresh();
        }
    });

    showChanges();
    say(eventsNote, 'Choose the events to log: they go out while the session moves forward.');
    return {
        element: root,
        refresh,
        why,
        mark,
        variables,
        /**
         * Chooses the events to log, as ticking their boxes does.
         *
         * @param {string[]} kinds of EVENT_KINDS
         */
        events(kinds) {
            for (const [kind, box] of kindBoxes) {
                box.checked = kinds.includes(kind);
            }
            return stream();
        },
        close() {
            closed = true;
            stop();
            variables.close();
        },
    };
}
