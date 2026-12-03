// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// recording.mjs over a real recording (fixtures/record.mjs): the header, the
// announced schemas, the events in order with their facts typed, working
// memory at each point, and the pumps with what each did. The same bytes
// replay in a fresh engine, so the fixture is a recording DS itself accepts.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { memoryAt, pumpsOf, readRecording } from '../src/recording.mjs';
import { record } from './fixtures/record.mjs';

let api;
let dsc;
let trace;
let rec;

before(async () => {
    ({ api, dsc, trace } = await record());
    rec = readRecording(api, trace);
});

test('DS itself replays the fixture', { timeout: 60000 }, () => {
    const e = new api.Engine();
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        const counts = e.replayStream(trace);
        assert.equal(counts.headerVerified, true);
        assert.equal(counts.ruleFires, 2n);
        assert.equal(counts.calls, 1n);
    } finally {
        e.close();
    }
});

test('the header and the announced schemas', () => {
    assert.equal(rec.error, null);
    assert.equal(rec.incomplete, false);
    assert.match(rec.header.dsVersion, /^1\.1\./);
    assert.match(rec.header.dscHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(
        rec.schemas.get('Temp').map(s => s.name),
        ['room', 'c'],
    );
    assert.ok(rec.schemas.has('Warm') && rec.schemas.has('CallError'));
});

test('the events in order, the facts typed', () => {
    assert.deepEqual(
        rec.events.map(e => e.kind),
        ['clock', 'assert', 'pump', 'fire', 'emit', 'call', 'fire-end', 'clock', 'retract', 'withdraw', 'pump'],
    );
    const assertEv = rec.events[1];
    assert.equal(assertEv.schema, 'Temp');
    assert.deepEqual(assertEv.slots, { room: 'kitchen', c: 25 });
    assert.equal(assertEv.clockNs, 1_000_000_000n);
    const emit = rec.events[4];
    assert.deepEqual([emit.schema, emit.rule, emit.slots], ['Warm', 'warm', { room: 'kitchen' }]);
    const call = rec.events[5];
    assert.deepEqual([call.service, call.correlation, call.rule, call.args], ['notify.send', 'n', 'warm', { text: 'kitchen' }]);
    assert.equal(rec.events[9].cause, 'JUSTIFIER_ENDED');
    assert.equal(rec.events[7].clockNs, 61_000_000_000n);
});

test('working memory at each point', () => {
    const ids = n => [...memoryAt(rec, n).values()].map(f => f.schema);
    assert.deepEqual(ids(1), []);
    assert.deepEqual(ids(2), ['Temp']);
    assert.deepEqual(ids(7), ['Temp', 'Warm']);
    assert.deepEqual(ids(9), ['Warm']);
    assert.deepEqual(ids(), []);
    const warm = memoryAt(rec, 7).get(2n);
    assert.deepEqual([warm.schema, warm.rule, warm.slots], ['Warm', 'warm', { room: 'kitchen' }]);
});

test('the pumps, and what each did', () => {
    const pumps = pumpsOf(rec);
    assert.equal(pumps.length, 2);
    assert.deepEqual(pumps[0].fires, ['warm']);
    assert.deepEqual(pumps[0].emits.map(e => e.schema), ['Warm']);
    assert.deepEqual(pumps[0].calls.map(c => c.service), ['notify.send']);
    assert.equal(pumps[0].clockNs, 1_000_000_000n);
    assert.deepEqual([pumps[1].fires, pumps[1].withdrawals], [[], []]);
});

test('a recording cut short reads as far as it goes', () => {
    const cut = readRecording(api, trace.subarray(0, trace.length - 3));
    assert.equal(cut.incomplete, true);
    assert.equal(cut.events.at(-1).kind, 'withdraw');
});
