// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// timers.mjs over a real recording with a cooldown and a TTL, and
// changesBetween over the shared fixture: the timers a re-run hears, the
// agenda at a point, and what changed between two points.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { changesBetween, readRecording } from '../src/recording.mjs';
import { rerun, timersAt } from '../src/timers.mjs';
import { record, recordTimed } from './fixtures/record.mjs';

const S = 1_000_000_000n;

let api;
let dsc;
let trace;
let rec;

before(async () => {
    ({ api, dsc, trace } = await recordTimed());
    rec = readRecording(api, trace);
});

/** How many events there are up to the `k`th clock record (from 0): the run up to that input. */
const untilClock = k => rec.events.map((e, i) => [e.kind, i]).filter(([kind]) => kind === 'clock')[k][1];

test('a re-run hears the cooldown the rule armed, and the schemas\' TTLs', () => {
    const heard = rerun(api, dsc, trace, rec);
    assert.equal(heard.error, null);
    assert.equal(heard.ttls.get('Motion'), 30n * S);
    assert.ok(heard.timers.length >= 1, 'a timer was armed');
    const first = heard.timers[0];
    assert.equal(first.rule, 'alarm');
    assert.equal(first.kind, 'cooldown');
    assert.equal(BigInt(first.fireAtNs), S + 300n * S);
    assert.equal(rec.events[first.at].kind, 'pump', 'armed by a pump');
});

test('the agenda after the first pump: the cooldown and the reading\'s TTL', () => {
    const heard = rerun(api, dsc, trace, rec);
    const firstPump = rec.events.findIndex(e => e.kind === 'pump');
    // Up to the clock record after the first pump: the first pump has run.
    const at = timersAt(rec, heard, untilClock(1));
    assert.ok(at.nowNs !== null && at.nowNs >= S);
    const kinds = at.timers.map(t => [t.kind, t.rule || t.schema, t.endsNs]);
    assert.deepEqual(kinds, [
        ['ttl', 'Motion', S + 30n * S],
        ['cooldown', 'alarm', S + 300n * S],
    ]);
    assert.ok(firstPump < untilClock(1));
    const before = timersAt(rec, heard, firstPump);
    assert.deepEqual(before.timers.map(t => t.kind), ['ttl'], 'before the pump, only the TTL');
});

test('at the end, the kitchen reading has expired and the cooldown runs on', () => {
    const heard = rerun(api, dsc, trace, rec);
    const end = timersAt(rec, heard, rec.events.length);
    assert.equal(end.nowNs, S + 70n * S);
    assert.ok(!end.timers.some(t => t.kind === 'ttl'), 'both readings are 30 s old or more: gone');
    const cooldown = end.timers.find(t => t.kind === 'cooldown');
    assert.ok(cooldown, 'the cooldown is open');
    assert.equal(cooldown.remainingNs, S + 300n * S - (S + 70n * S));
});

test('a re-run on another program stops, and says where', async () => {
    const other = await api.compile('use default\n\nschema T scope logical:\n    "t"\n    k: String key "k"\n', { file: 'other.ds' });
    const heard = rerun(api, other, trace, rec);
    assert.ok(heard.error, 'the assert of Motion is refused');
    assert.equal(rec.events[heard.error.at].kind, 'assert');
    assert.deepEqual(heard.timers, []);
});

test('what changed between two points of the shared fixture', async () => {
    // The fixture's events: 0 clock, 1 assert, 2 pump, 3 fire, 4 emit, 5 call,
    // 6 fire-end, 7 clock, 8 retract, 9 withdraw, 10 pump.
    const f = await record();
    const r = readRecording(f.api, f.trace);
    const warm = changesBetween(r, 0, 7);
    assert.deepEqual(warm.asserted.map(c => [c.index, c.factId, c.schema]), [
        [1, 1n, 'Temp'],
        [4, 2n, 'Warm'],
    ]);
    assert.deepEqual(warm.retracted, []);
    const after = changesBetween(r, 11, 7);
    assert.deepEqual([after.from, after.to], [7, 11], 'taken the other way round');
    assert.deepEqual(after.asserted, []);
    assert.deepEqual(after.retracted.map(c => [c.index, c.factId, c.schema, c.slots]), [
        [8, 1n, 'Temp', { room: 'kitchen', c: 25 }],
        [9, 2n, 'Warm', { room: 'kitchen' }],
    ]);
    assert.deepEqual(changesBetween(r, 3, 3).asserted, [], 'no events, no changes');
});
