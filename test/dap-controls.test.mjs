// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// Restart, step-in targets and the custom events on the real `ds dap`
// on a recording where warm's emit causes fan
// and tell, and tell calls notify.send (fixtures/record.mjs, recordChain):
// the events streamed as the session moves, an unknown kind refused, the
// targets of warm's action and a step in to the second, and a restart that
// keeps the breakpoint, reports it again and stops at entry, with the events
// still streamed after it. The page's session helpers (dapSession
// stepInTargets and stepInto) and the events' text (dapEventText) on the same.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDap } from '../src/node/ds-dap.mjs';
import { dapSession } from '../src/dap-session.mjs';
import { dapEventText, EVENT_KINDS } from '../src/debug-views.mjs';
import { CHAIN, recordChain } from './fixtures/record.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.tmp', 'dap-controls-test');
const files = { trace: path.join(DIR, 'rules.trace'), program: path.join(DIR, 'rules.dsc'), source: path.join(DIR, 'rules.ds') };
const WARM = CHAIN.split('\n').indexOf('rule warm:') + 1;
const ALL = EVENT_KINDS.map(([k]) => k);

const dap = createDap();
after(() => dap.stop());
const custom = answer => answer.events.filter(e => e.event.startsWith('ds/')).map(e => e.event.slice(3));
const stops = answer => answer.events.filter(e => e.event === 'stopped').map(e => e.body.reason);

before(async () => {
    const { dsc, trace } = await recordChain();
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(files.trace, trace);
    fs.writeFileSync(files.program, dsc);
    fs.writeFileSync(files.source, CHAIN);
});

test('events streamed, step-in targets, and a restart that keeps the breakpoint', { timeout: 120000 }, async () => {
    await dap.launch(files);
    const bp = await dap.exchange('setBreakpoints', { source: { path: 'rules.ds' }, breakpoints: [{ line: WARM }] });
    const id = bp.response.body.breakpoints[0].id;
    assert.equal((await dap.exchange('ds/streamEvents', { kinds: ALL })).response.success, true);
    const bad = (await dap.exchange('ds/streamEvents', { kinds: ['nope'] })).response;
    assert.equal(bad.success, false);
    assert.match(bad.message, /no event `nope`: factAsserted, factRetracted, logicalFactFlipped, callMade, callAnswered/);
    // The refusal left the choice as it was.
    await dap.exchange('configurationDone');
    const hit = await dap.exchange('continue');
    assert.deepEqual(custom(hit), ['factAsserted', 'logicalFactFlipped']);
    assert.deepEqual(stops(hit), ['breakpoint']);

    const [warm] = (await dap.exchange('threads')).response.body.threads;
    const [frame] = (await dap.exchange('stackTrace', { threadId: warm.id })).response.body.stackFrames;
    const targets = (await dap.exchange('stepInTargets', { frameId: frame.id })).response.body.targets;
    assert.deepEqual(targets.map(t => t.label), ['!2 fan(w=kitchen)', '!3 tell(w=kitchen)']);
    const into = await dap.exchange('stepIn', { threadId: warm.id, targetId: targets[1].id });
    assert.deepEqual(stops(into), ['step']);
    assert.equal(into.events.find(e => e.event === 'stopped').body.threadId, targets[1].id);
    // Passing fan's firing on the way: Warm and Fan asserted.
    assert.deepEqual(custom(into), ['factAsserted', 'logicalFactFlipped', 'factAsserted', 'logicalFactFlipped']);
    const on = await dap.exchange('next', { threadId: targets[1].id });
    assert.deepEqual(custom(on), ['callMade', 'factRetracted', 'factRetracted', 'logicalFactFlipped', 'factRetracted', 'logicalFactFlipped']);

    const restarted = await dap.exchange('restart');
    assert.equal(restarted.response.success, true);
    const again = restarted.events.filter(e => e.event === 'breakpoint').map(e => [e.body.reason, e.body.breakpoint.id, e.body.breakpoint.verified]);
    assert.deepEqual(again, [['changed', id, true]]);
    assert.deepEqual(stops(restarted), ['entry']);
    const rehit = await dap.exchange('continue');
    assert.deepEqual(stops(rehit), ['breakpoint']);
    assert.deepEqual(custom(rehit), ['factAsserted', 'logicalFactFlipped'], 'the events are still streamed after a restart');
});

test("a page's session: stepInTargets and stepInto", { timeout: 120000 }, async () => {
    const d = createDap();
    try {
        const launched = await d.launch(files);
        const session = dapSession(req => d.exchange(req.command, req.arguments), { generation: launched.generation });
        assert.deepEqual(await session.stepInTargets(), [], 'not stopped yet');
        await session.setLineBreakpoints([{ line: WARM }]);
        await session.request('configurationDone');
        await session.request('continue');
        const targets = await session.stepInTargets();
        assert.deepEqual(targets.map(t => t.label), ['!2 fan(w=kitchen)', '!3 tell(w=kitchen)']);
        const r = await session.stepInto(targets[0].id);
        assert.equal(r.success, true);
        assert.equal(session.state.stopped.threadId, targets[0].id);
        // fan's action caused no firing.
        assert.deepEqual(await session.stepInTargets(), []);
    } finally {
        await d.stop();
    }
});

test('the events as lines', () => {
    assert.equal(
        dapEventText('factAsserted', { schema: 'Warm', fact_id: '#2', slots: { room: 'kitchen' }, asserter: { kind: 'rule', rule_name: 'warm', firing: '!1' } }),
        '+ #2 Warm(room: "kitchen"), by rule warm (!1)',
    );
    assert.equal(dapEventText('factAsserted', { schema: 'Temp', fact_id: '#1', slots: { room: 'kitchen', c: 25 }, asserter: { kind: 'input' } }), '+ #1 Temp(room: "kitchen", c: 25), by input');
    assert.equal(dapEventText('factRetracted', { schema: 'Fan', fact_id: '#3', retractor: { kind: 'support_lost' } }), '− #3 Fan, by support lost');
    assert.equal(dapEventText('logicalFactFlipped', { schema: 'Warm', fact_id: '#2', direction: 'retract', justifier_count: 0 }), '#2 Warm no longer holds (0 justifier(s))');
    assert.equal(dapEventText('callMade', { service: 'notify.send', corr: 'n', kwargs: { text: 'kitchen' }, firing: '!3' }), 'call notify.send n text: "kitchen", from !3');
    assert.equal(dapEventText('callAnswered', { service: 'notify.send', corr: 'n', response: { corr: 'n' } }), 'answer notify.send n: corr: "n"');
});
