// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// What the debugger's Variables, Watch, hover and console ask of the real
// `ds dap`, and what it answers, on a recording
// whose firing binds a fact with a Json slot (fixtures/record.mjs,
// recordPayload), stopped at a breakpoint on the rule: the frames and their
// scopes, the variables under them, evaluate, and debug-variables.mjs's
// evaluateAt and hoverText on a dapSession; and expressionAt, which needs no
// ds dap.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDap } from '../src/node/ds-dap.mjs';
import { dapSession } from '../src/dap-session.mjs';
import { evaluateAt, expressionAt, hoverText, topFrame } from '../src/debug-variables.mjs';
import { PAYLOAD, recordPayload } from './fixtures/record.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.tmp', 'dap-variables-test');
const files = { trace: path.join(DIR, 'rules.trace'), program: path.join(DIR, 'rules.dsc'), source: path.join(DIR, 'rules.ds') };
const RULE_LINE = PAYLOAD.split('\n').indexOf('rule hot:') + 1;

const dap = createDap();
after(() => dap.stop());
const ask = async (c, a) => (await dap.exchange(c, a)).response;
const children = async ref => (await ask('variables', { variablesReference: ref })).body.variables.map(v => [v.name, v.value]);
const child = async (ref, name) => (await ask('variables', { variablesReference: ref })).body.variables.find(v => v.name === name);

before(async () => {
    const { dsc, trace } = await recordPayload();
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(files.trace, trace);
    fs.writeFileSync(files.program, dsc);
    fs.writeFileSync(files.source, PAYLOAD);
});

test('expressionAt: the name under a column, with the names it is a slot of', () => {
    const line = '    Reading r where r.data.c > 20.0';
    const at = word => line.indexOf(word);
    assert.deepEqual(expressionAt(line, at('r where')), { expression: 'r', from: at('r where'), to: at('r where') + 1 });
    assert.deepEqual(expressionAt(line, at('data') + 2), { expression: 'r.data', from: at('data'), to: at('data') + 4 });
    assert.deepEqual(expressionAt(line, at('.c') + 1), { expression: 'r.data.c', from: at('.c') + 1, to: at('.c') + 2 });
    assert.equal(expressionAt(line, at('.data')), null, 'the dot itself');
    assert.equal(expressionAt(line, at('20.0')), null, 'a number');
    assert.equal(expressionAt(line, 0), null, 'blank');
});

test('expressionAt and evaluateAt take a DS name as LNAM.2 does, not ASCII alone', async () => {
    // XID_Start or `_`, then XID_Continue: Greek, accented Latin, Han.
    const line = '    Messwert größe where größe.wärme > 20.0 and 温度.値 > 0';
    const at = word => line.indexOf(word);
    assert.deepEqual(expressionAt(line, at('größe where')), { expression: 'größe', from: at('größe where'), to: at('größe where') + 5 });
    assert.deepEqual(expressionAt(line, at('wärme') + 1), { expression: 'größe.wärme', from: at('wärme'), to: at('wärme') + 5 });
    assert.deepEqual(expressionAt(line, at('値')), { expression: '温度.値', from: at('値'), to: at('値') + 1 });
    assert.deepEqual(expressionAt('_intern.x', 1), { expression: '_intern', from: 0, to: 7 });

    // A name, bare or a slot read, goes to evaluate as it is, at the frame.
    const asked = [];
    const stub = {
        request: async (command, args) => {
            asked.push([command, args.expression, args.frameId]);
            return { success: true, body: { result: `evaluated ${args.expression}`, variablesReference: 0 } };
        },
    };
    assert.deepEqual(await evaluateAt(stub, ' größe ', { frameId: 1 }), { result: 'evaluated größe', variablesReference: 0 });
    assert.deepEqual(await evaluateAt(stub, 'größe.wärme', { frameId: 1 }), { result: 'evaluated größe.wärme', variablesReference: 0 });
    assert.deepEqual(asked, [['evaluate', 'größe', 1], ['evaluate', 'größe.wärme', 1]]);
});

test('at a breakpoint: frames, scopes, variables, evaluate, and the session helpers', { timeout: 120000 }, async () => {
    // A page's session over the host's ds dap, which hears the stop.
    const launched = await dap.launch(files);
    const session = dapSession(req => dap.exchange(req.command, req.arguments), { generation: launched.generation });
    await session.setLineBreakpoints([{ line: RULE_LINE }]);
    await session.request('configurationDone');
    await session.request('continue');
    assert.equal(session.state.stopped.reason, 'breakpoint');

    const [thread] = (await ask('threads')).body.threads;
    assert.equal(thread.name, 'hot(r=s1)');
    const frames = (await ask('stackTrace', { threadId: thread.id })).body.stackFrames;
    assert.deepEqual(frames.map(f => f.name), ['emit Hot', 'rule hot']);

    // The top frame has five scopes, the rule's frame Bindings alone.
    const top = (await ask('scopes', { frameId: frames[0].id })).body.scopes;
    assert.deepEqual(top.map(s => s.name), ['Bindings', 'Working Memory', 'Agenda', 'Cache', 'Calls']);
    assert.deepEqual((await ask('scopes', { frameId: frames[1].id })).body.scopes.map(s => s.name), ['Bindings']);

    // A binding, its slots, and a Json slot as a tree.
    const r = await child(top[0].variablesReference, 'r');
    assert.equal(r.value, 'Reading #1');
    const slots = await children(r.variablesReference);
    assert.deepEqual(slots.slice(0, 3), [['sensor', '"s1"'], ['data', '{2}'], ['_id', '#1']]);
    const data = await child(r.variablesReference, 'data');
    assert.deepEqual(await children(data.variablesReference), [['c', '25.5'], ['tags', '[2]']]);
    const tags = await child(data.variablesReference, 'tags');
    assert.deepEqual(await children(tags.variablesReference), [['[0]', '"roof"'], ['[1]', '"north"']]);
    assert.deepEqual(await children((await child(top[1].variablesReference, 'Reading')).variablesReference), [['#1', 'Reading #1']]);

    // evaluate, for each context alike; an error is ds dap's message.
    const ev = (expression, context = 'repl', frameId = frames[0].id) => ask('evaluate', { expression, context, frameId });
    assert.deepEqual((await ev('r.sensor', 'watch')).body, { result: '"s1"', variablesReference: 0 });
    assert.equal((await ev('r.data', 'hover')).body.result, '{2}');
    assert.equal((await ev('1 + 2')).body.result, '3');
    assert.match((await ev('r.nope')).message, /DS_VALIDATE_UNKNOWN_SLOT/);
    assert.match((await ev('r', 'clipboard')).message, /`watch`, a `hover` or a `repl`/);
    // A bare fact binding answers as Bindings writes it, for each context;
    // its reference opens its slots.
    for (const context of ['watch', 'hover', 'repl']) {
        const b = (await ev('r', context)).body;
        assert.equal(b.result, 'Reading #1', context);
        assert.ok(b.variablesReference > 0, context);
    }
    const rv = (await ev('r')).body.variablesReference;
    assert.deepEqual((await children(rv)).slice(0, 3), [['sensor', '"s1"'], ['data', '{2}'], ['_id', '#1']]);

    // The helpers, on the session.
    const frame = await topFrame(session);
    assert.equal(frame.name, 'emit Hot');
    const bound = await evaluateAt(session, 'r', { frameId: frame.id, context: 'watch' });
    assert.equal(bound.result, 'Reading #1');
    assert.ok(bound.variablesReference > 0);
    assert.deepEqual(await evaluateAt(session, 'r.sensor == "s1"', { frameId: frame.id }), { result: 'true', variablesReference: 0 });
    assert.match((await evaluateAt(session, '(', { frameId: frame.id, context: 'watch' })).error, /unclosed bracket/);
    // With no frame, the engine's thread: no bindings.
    assert.match((await evaluateAt(session, 'r.sensor')).error, /binds nothing/);
    assert.equal(await hoverText(session, 'r.data'), ['r.data = {2}', '  c: 25.5', '  tags: [2]', '    [0]: "roof"', '    [1]: "north"'].join('\n'));
    assert.match(await hoverText(session, 'r'), /^r = Reading #1\n {2}sensor: "s1"\n {2}data: \{2\}\n {4}c: 25\.5/);
    assert.equal(await hoverText(session, 'r.nope'), null);

    // On to the second reading's firing: the same names, new values.
    await session.request('continue');
    const next = await topFrame(session);
    assert.deepEqual(await evaluateAt(session, 'r.sensor', { frameId: next.id, context: 'watch' }), { result: '"s2"', variablesReference: 0 });
    assert.equal(await hoverText(session, 'r.data'), ['r.data = {2}', '  c: 19', '  tags: [0]'].join('\n'));
});
