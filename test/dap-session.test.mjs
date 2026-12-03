// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The page's debugging session (dap-session.mjs) against a host that answers
// as node/ds-dap.mjs does: requests one at a time and in order, the stop,
// threads, breakpoints and output kept from the events, listeners told, a set
// of breakpoints replacing its kind's, and the session ended by a new
// generation, a `terminated`, a disconnect, or a host that does not answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dapSession } from '../src/dap-session.mjs';

/** A host that answers each request from a script, recording the order they came in. */
function host(script) {
    const seen = [];
    let generation = 1;
    return {
        seen,
        set generation(g) {
            generation = g;
        },
        send: async ({ command, arguments: args }) => {
            seen.push(command);
            await new Promise(r => setTimeout(r, command === 'continue' ? 20 : 1));
            const s = script[command] || { response: { success: true } };
            return { generation, ...(typeof s === 'function' ? s(args) : s) };
        },
    };
}

const SCRIPT = {
    configurationDone: { response: { success: true }, events: [{ event: 'thread', body: { reason: 'started', threadId: 1 } }, { event: 'stopped', body: { reason: 'entry', threadId: 1 } }] },
    continue: {
        response: { success: true, body: { allThreadsContinued: true } },
        events: [
            { event: 'output', body: { category: 'important', output: 'level=95\n' } },
            { event: 'thread', body: { reason: 'exited', threadId: 1 } },
            { event: 'thread', body: { reason: 'started', threadId: 2 } },
            { event: 'stopped', body: { reason: 'breakpoint', threadId: 2, hitBreakpointIds: [1] } },
        ],
    },
    setBreakpoints: args => ({
        response: { success: true, body: { breakpoints: args.breakpoints.map((b, i) => ({ id: i + 1, verified: b.line !== 99, line: b.line, ...(b.line === 99 ? { message: 'DS breakpoints must be on rule lines' } : {}) })) } },
    }),
};

test('requests go one at a time, in order; the stop, threads, output and listeners follow the events', async () => {
    const h = host(SCRIPT);
    const s = dapSession(h.send);
    const heard = [];
    s.listen((kind, v) => heard.push(kind === 'event' ? v.event : `answer:${v.command}`));
    const both = [s.request('configurationDone'), s.request('continue'), s.request('threads')];
    const [ready, cont] = await Promise.all(both);
    assert.deepEqual(h.seen, ['configurationDone', 'continue', 'threads']);
    assert.equal(ready.success, true);
    assert.equal(cont.body.allThreadsContinued, true);
    assert.equal(s.state.stopped.reason, 'breakpoint');
    assert.deepEqual(s.state.stopped.hitBreakpointIds, [1]);
    assert.deepEqual([...s.state.threads], [2]);
    assert.deepEqual(s.state.output, [{ category: 'important', output: 'level=95\n' }]);
    assert.equal(s.state.generation, 1);
    assert.deepEqual(heard, [
        'thread', 'stopped', 'answer:configurationDone',
        'output', 'thread', 'thread', 'stopped', 'answer:continue',
        'answer:threads',
    ]);
});

test("breakpoints are ds dap's answer, a set replacing its kind's, an unverified one with its message", async () => {
    const s = dapSession(host(SCRIPT).send);
    const first = await s.setLineBreakpoints([{ line: 21 }, { line: 99 }]);
    assert.deepEqual(first.map(b => [b.line, b.verified]), [[21, true], [99, false]]);
    assert.equal(s.state.breakpoints.get(2).message, 'DS breakpoints must be on rule lines');
    await s.setLineBreakpoints([{ line: 30 }]);
    assert.deepEqual([...s.state.breakpoints.values()].map(b => b.line), [30]);
});

test('a new generation, a terminated, a disconnect, or no answer: the session says so', async () => {
    const h = host({ ...SCRIPT, 'ds/getWorkingMemory': { response: { success: true }, events: [{ event: 'terminated' }] } });
    const s = dapSession(h.send, { generation: 1 });
    h.generation = 2;
    const r = await s.request('threads');
    assert.equal(r.success, false);
    assert.match(r.message, /ds dap started again: this session has ended/);
    assert.match((await s.request('continue')).message, /started again/);
    assert.deepEqual(h.seen, ['threads'], 'nothing more is sent once it has ended');

    const t = dapSession(host({ 'ds/getWorkingMemory': { response: { success: true }, events: [{ event: 'terminated' }] } }).send);
    await t.request('ds/getWorkingMemory');
    assert.equal(t.state.terminated, true);
    assert.match((await t.request('threads')).message, /ended/);

    const d = dapSession(host({}).send);
    await d.close();
    assert.match((await d.request('threads')).message, /closed/);

    const none = dapSession(async () => null);
    assert.match((await none.request('threads')).message, /did not answer/);
});
