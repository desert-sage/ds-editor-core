// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// node/ds-dap.mjs over the real `ds dap` from @ds-lang/tools, on the test
// recording (fixtures/record.mjs) written as the files a host keeps: launched
// on them, a breakpoint on the rule's line, continue to it, a step back, the
// working memory there, an assert that opens a fork, one in the fork, and the
// timelines; each answer
// with its events, a page's request that names files refused, a request past
// its time ending the session, and a stop.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowedDap, createDap, DAP_COMMANDS } from '../src/node/ds-dap.mjs';
import { record, SOURCE } from './fixtures/record.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.tmp', 'dap-test');
const files = { trace: path.join(DIR, 'rules.trace'), program: path.join(DIR, 'rules.dsc'), source: path.join(DIR, 'rules.ds') };
const RULE_LINE = SOURCE.split('\n').indexOf('rule warm:') + 1;
const kinds = answer => answer.events.map(e => (e.event === 'stopped' ? `stopped:${e.body.reason}` : e.event));

const dap = createDap();
after(() => dap.stop());

before(async () => {
    const { dsc, trace } = await record();
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(files.trace, trace);
    fs.writeFileSync(files.program, dsc);
    fs.writeFileSync(files.source, SOURCE);
});

test('a session on the recording: launch, a breakpoint, continue, a step back, a fork', { timeout: 120000 }, async () => {
    const launched = await dap.launch(files);
    assert.equal(launched.response.success, true, JSON.stringify(launched));
    assert.equal(launched.generation, 1);
    assert.equal(launched.capabilities.supportsStepBack, true);
    assert.ok(kinds(launched).includes('initialized'), kinds(launched).join(' '));

    // The page's path is not the one used: the launched source is.
    const bp = await dap.exchange('setBreakpoints', { source: { path: '/elsewhere/rules.ds' }, breakpoints: [{ line: RULE_LINE }] });
    assert.equal(bp.response.success, true, JSON.stringify(bp));
    assert.equal(bp.response.body.breakpoints[0].verified, true, JSON.stringify(bp.response.body));

    // configurationDone is answered, then `stopped` follows it: both in one answer.
    const ready = await dap.exchange('configurationDone');
    assert.equal(ready.response.success, true);
    assert.deepEqual(kinds(ready).filter(k => k.startsWith('stopped')), ['stopped:entry']);

    const hit = await dap.exchange('continue');
    assert.equal(hit.response.success, true);
    assert.ok(kinds(hit).includes('stopped:breakpoint'), kinds(hit).join(' '));

    const back = await dap.exchange('stepBack');
    assert.equal(back.response.success, true);
    assert.ok(kinds(back).some(k => k.startsWith('stopped:')), kinds(back).join(' '));

    const memory = await dap.exchange('ds/getWorkingMemory', {});
    assert.equal(memory.response.success, true, JSON.stringify(memory));
    assert.ok(memory.response.body.facts.some(f => f.schema === 'Temp'), JSON.stringify(memory.response.body));

    // An assert in replay opens a fork: its response, then its message as
    // output and the stop it moved to, all in one answer, and the session
    // follows the fork.
    const asserted = await dap.exchange('ds/assertFact', { schema: 'Temp', slots: { room: 'hall', c: '30.0' } });
    assert.equal(asserted.response.success, true, JSON.stringify(asserted));
    assert.match(asserted.response.body.message, /^opened fork %1 at T=1\.000s with Temp #\d+ asserted$/);
    assert.ok(kinds(asserted).includes('output') && kinds(asserted).some(k => k.startsWith('stopped:')), kinds(asserted).join(' '));
    const timelines = (await dap.exchange('ds/timelines')).response;
    assert.equal(timelines.success, true);
    const byName = Object.fromEntries(timelines.body.timelines.map(t => [t.timeline, t]));
    assert.ok(byName['%0'] && byName['%1'], JSON.stringify(timelines.body));
    assert.equal(byName['%1'].current, true, 'the session follows the fork');
    // An assert in the fork goes into it, and opens no other.
    const inFork = await dap.exchange('ds/assertFact', { schema: 'Temp', slots: { room: 'loft', c: '31.0' } });
    assert.equal(inFork.response.success, true, JSON.stringify(inFork));
    assert.match(inFork.response.body.message, /^asserted Temp #\d+ into %1$/);
    const after = (await dap.exchange('ds/timelines')).response.body.timelines.map(t => [t.timeline, t.current]);
    assert.deepEqual(after, [['%0', false], ['%1', true]]);

    // A refusal is ds dap's own, as a response.
    const refused = await dap.exchange('ds/retractFact', { fact_id: '#999' });
    assert.equal(refused.response.success, false);
    assert.match(refused.response.message, /not in working memory/);
});

// What the inspector asks at a stop, and what ds dap answers: at a breakpoint,
// mid-cascade, the firing and working memory, and a refusal of the engine's
// own views; at a settled point, those too.
test('at a breakpoint the engine views are refused mid-cascade; at a settled point they answer', { timeout: 120000 }, async () => {
    const d = createDap();
    const ask = async (c, a) => (await d.exchange(c, a)).response;
    try {
        await d.launch(files);
        await d.exchange('setBreakpoints', { source: { path: 'x' }, breakpoints: [{ line: RULE_LINE }] });
        await d.exchange('configurationDone');
        await d.exchange('continue');
        const [thread] = (await ask('threads')).body.threads;
        assert.equal(thread.name, 'warm(t=kitchen)');
        const [frame] = (await ask('stackTrace', { threadId: thread.id })).body.stackFrames;
        assert.deepEqual([frame.name, frame.line], ['emit Warm', RULE_LINE]);
        const path = (await ask('ds/getActivationPath', { threadId: thread.id })).body;
        assert.deepEqual(path.steps.map(s => [s.binding, s.fact_id, s.join_result]), [['t', '#1', 'passed']]);
        const memory = (await ask('ds/getWorkingMemory', {})).body;
        assert.deepEqual(memory.facts.map(f => [f.fact_id, f.schema]), [['#1', 'Temp']]);
        for (const c of ['ds/getReteNetwork', 'ds/getRefractedActivations', 'ds/getMatchTrace']) {
            const r = await ask(c, { include_occupancy: true, rule_name: '', fact_id: '#1' });
            assert.equal(r.success, false, c);
            assert.match(r.message, /mid-cascade/, c);
        }
        assert.deepEqual((await ask('ds/getTimerAgenda', {})).body, { timers: [], after_listed: false });

        await d.exchange('ds/stepGranularity', { granularity: 'pump' });
        await d.exchange('next');
        const net = (await ask('ds/getReteNetwork', { include_occupancy: true })).body;
        assert.deepEqual(net.nodes.map(n => [n.kind, n.label]), [['alpha', 'Temp'], ['beta', 'join'], ['terminal', 'warm']]);
        assert.deepEqual(net.edges, [{ from: '1', to: '2' }, { from: '2', to: '3' }]);
        const refracted = (await ask('ds/getRefractedActivations', { rule_name: '' })).body.refracted;
        assert.deepEqual(refracted.map(r => [r.rule_name, r.reason]), [['warm', 'refraction']]);
        assert.deepEqual((await ask('ds/getMatchTrace', { fact_id: '#1' })).body.path.map(s => s.result), ['passed']);
        assert.deepEqual((await ask('ds/getJustifiers', { fact_id: '#2' })).body.justifiers.map(j => j.rule_name), ['warm']);
        assert.deepEqual((await ask('ds/getFactLineage', { fact_id: '#2' })).body.asserter, {
            kind: 'rule', rule_name: 'warm', firing: '!1', clock_ns: 1000000000,
        });
    } finally {
        await d.stop();
    }
});

test("a page's request that names files, or is not ds dap's, never reaches it", async () => {
    for (const command of ['launch', 'ds/loadRecording', 'initialize', 'attach', 'ds-editor-core/end']) {
        assert.equal(allowedDap({ command }), false, command);
        const r = await dap.exchange(command, { program: '/etc/passwd' });
        assert.equal(r.response.success, false);
        assert.match(r.response.message, /not a request the editor sends/);
    }
    assert.equal(allowedDap({ command: 'continue' }), true);
    assert.ok(DAP_COMMANDS.includes('ds/assertFact'));
});

test('a request past its time ends the session; the next launch starts ds dap again', { timeout: 120000 }, async () => {
    const slow = createDap({ timeoutMs: 1 });
    try {
        await assert.rejects(slow.launch(files), /did not answer initialize within 1 ms; the session is ended/);
        const none = await slow.exchange('threads');
        assert.match(none.response.message, /no debugging session/);
    } finally {
        await slow.stop();
    }
});

test('stop ends the session', { timeout: 60000 }, async () => {
    const d = createDap();
    const launched = await d.launch(files);
    assert.equal(launched.response.success, true);
    await d.stop();
    const after = await d.exchange('threads');
    assert.equal(after.response.success, false);
    assert.match(after.response.message, /no debugging session/);
});
