// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A host's "Debug live" on the real `ds dap`: a
// live engine records from its start and keeps recording; the host writes the
// stream so far, never stopped, and launches ds dap on it with the program and
// its source; later the page asks to catch up (CATCH_UP, dapSession catchUp),
// and the host's liveTrace writes the longer stream, which ds/loadRecording
// replays from its start with the breakpoints kept; where liveTrace cannot,
// its reason is the answer, and a session on a saved recording is refused.
// The session is a replay of the recorded run, so ds/advanceClock, which
// moves a live run's clock, is refused.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ds from '@ds-lang/ds';
import { allowedDap, CATCH_UP, createDap } from '../src/node/ds-dap.mjs';
import { dapSession } from '../src/dap-session.mjs';
import { SOURCE } from './fixtures/record.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.tmp', 'dap-live-test');
const S = 1_000_000_000n;
const RULE_LINE = SOURCE.split('\n').indexOf('rule warm:') + 1;
const joined = chunks => Buffer.concat(chunks.map(c => Buffer.from(c)));
const stopOf = answer => {
    const s = answer.events.find(ev => ev.event === 'stopped');
    return s ? s.body : null;
};

// The host's liveTrace: writes the live engine's recording so far, and names it.
let writeLive = null;
const dap = createDap({ liveTrace: () => writeLive() });
after(() => dap.stop());

test('a recording still being made: launched on the stream so far, then caught up', { timeout: 120000 }, async () => {
    const api = await ds.open({ target: 'wasm' });
    const dsc = await api.compile(SOURCE, { file: 'rules.ds' });
    const e = new api.Engine();
    const chunks = [];
    fs.mkdirSync(DIR, { recursive: true });
    const files = { trace: path.join(DIR, 'rules.trace'), program: path.join(DIR, 'rules.dsc'), source: path.join(DIR, 'rules.ds') };
    fs.writeFileSync(files.program, dsc);
    fs.writeFileSync(files.source, SOURCE);
    const memory = async () => (await dap.exchange('ds/getWorkingMemory', {})).response.body.facts.map(f => `${f.fact_id} ${f.schema}`);
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        e.recordTo(c => chunks.push(Uint8Array.from(c)));
        e.setCallCallback(() => {});
        e.clock.set(S);
        e.assert('Temp', { room: 'kitchen', c: 25.0 });
        e.pump();

        // The stream so far, the engine still recording: ds dap replays it to its end.
        fs.writeFileSync(files.trace, joined(chunks));
        const launched = await dap.launch(files);
        assert.equal(launched.response.success, true, JSON.stringify(launched));
        await dap.exchange('setBreakpoints', { source: { path: 'rules.ds' }, breakpoints: [{ line: RULE_LINE }] });
        await dap.exchange('configurationDone');
        assert.equal(stopOf(await dap.exchange('continue')).reason, 'breakpoint');
        const end = stopOf(await dap.exchange('continue'));
        assert.deepEqual([end.reason, end.description], ['pause', 'the end of the trace']);
        assert.deepEqual(await memory(), ['#1 Temp', '#2 Warm']);
        const advance = (await dap.exchange('ds/advanceClock', { by: '5_s' })).response;
        assert.equal(advance.success, false);
        assert.match(advance.message, /the clock here is the recorded run's/);

        // The live engine goes on; the page asks to catch up, and the host
        // writes the longer stream (liveTrace) and replays it.
        e.clock.set(2n * S);
        e.assert('Temp', { room: 'hall', c: 30.0 });
        e.pump();
        writeLive = () => {
            fs.writeFileSync(files.trace, joined(chunks));
            return files.trace;
        };
        assert.equal(allowedDap({ command: CATCH_UP }), true);
        const session = dapSession(req => dap.exchange(req.command, req.arguments));
        const caught = await dap.exchange(CATCH_UP);
        assert.equal(caught.response.success, true, JSON.stringify(caught.response));
        assert.equal(caught.response.body.event_count > 0, true);
        assert.equal(caught.response.body.duration_ns, 2_000_000_000);
        assert.equal(stopOf(caught).reason, 'entry', 'it replays from its start');
        // The breakpoint holds: the kitchen's firing, then the hall's, then the end.
        const kitchen = stopOf(await dap.exchange('continue'));
        assert.equal(kitchen.reason, 'breakpoint');
        const hall = stopOf(await dap.exchange('continue'));
        assert.equal(hall.reason, 'breakpoint');
        const [thread] = (await dap.exchange('threads')).response.body.threads;
        assert.equal(thread.name, 'warm(t=hall)');
        assert.equal(stopOf(await dap.exchange('continue')).description, 'the end of the trace');
        assert.deepEqual(await memory(), ['#1 Temp', '#2 Warm', '#3 Temp', '#4 Warm']);

        // The page's session catches up the same way; where the host cannot
        // (the recording ended), its reason is the answer.
        assert.equal((await session.catchUp()).success, true);
        writeLive = () => {
            throw new Error('the live recording has ended: it reached its size bound');
        };
        const ended = await session.catchUp();
        assert.equal(ended.success, false);
        assert.match(ended.message, /the live recording has ended/);
    } finally {
        e.close();
    }
});

test('a session on a saved recording has no live engine to catch up with', { timeout: 60000 }, async () => {
    const d = createDap();
    try {
        await d.launch({ trace: path.join(DIR, 'rules.trace'), program: path.join(DIR, 'rules.dsc'), source: path.join(DIR, 'rules.ds') });
        const r = await d.exchange(CATCH_UP);
        assert.equal(r.response.success, false);
        assert.match(r.response.message, /saved recording: there is no live engine/);
    } finally {
        await d.stop();
    }
});
