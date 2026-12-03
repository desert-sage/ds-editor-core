// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// replay.mjs over the real recording (fixtures/record.mjs): where a replay can
// stop, a fresh engine replayed to each such point with the working memory
// the recording itself gives there (the same facts by the same ids), the Rete
// network at a point, a fact's match trace and justifiers, refraction, and
// the Replayer's one engine.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { cutAt, memoryAt, pumpsOf, readRecording } from '../src/recording.mjs';
import { engineAt, factsOf, networkAt, refractedOf, Replayer, whyOf } from '../src/replay.mjs';
import { record } from './fixtures/record.mjs';

let api;
let dsc;
let trace;
let rec;

before(async () => {
    ({ api, dsc, trace } = await record());
    rec = readRecording(api, trace);
});

// The fixture's events: 0 clock, 1 assert, 2 pump, 3 fire, 4 emit, 5 call,
// 6 fire-end, 7 clock, 8 retract, 9 withdraw, 10 pump.

test('a replay stops before an input, or at the end', () => {
    const at = n => cutAt(rec, n).events;
    assert.deepEqual(
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(at),
        [0, 1, 2, 7, 7, 7, 7, 7, 8, 10, 10, 11],
    );
    assert.equal(cutAt(rec, 3).bytes, rec.events[7].offset);
    assert.equal(cutAt(rec, 11).bytes, trace.length);
});

test('a recording cut short stops before its last input', () => {
    const cut = readRecording(api, trace.subarray(0, trace.length - 3));
    assert.equal(cut.incomplete, true);
    assert.deepEqual(cutAt(cut, 10), { events: 8, bytes: cut.events[8].offset });
});

test('each point replays, and the engine holds the facts the recording does', { timeout: 60000 }, () => {
    for (let n = 0; n <= rec.events.length; n++) {
        const { engine, cut } = engineAt(api, dsc, trace, rec, n);
        try {
            assert.equal(Number(engine.factCount), memoryAt(rec, cut.events).size, `after ${cut.events} events`);
        } finally {
            engine.close();
        }
    }
});

test('the network after the warm pump, and after the retract', { timeout: 60000 }, () => {
    const warm = networkAt(api, dsc, trace, rec, 3);
    assert.equal(warm.cut.events, 7);
    assert.equal(warm.factCount, 2);
    const { nodes, edges } = warm.network;
    assert.ok(nodes.some(n => n.kind === 'terminal' && n.label === 'warm'), 'the rule warm is a terminal');
    assert.ok(edges.length >= nodes.length - 1, 'the nodes are joined');
    const ids = new Set(nodes.map(n => n.id));
    assert.ok(edges.every(e => ids.has(e.from) && ids.has(e.to)), 'every edge joins two nodes');
    const temp = nodes.filter(n => n.kind === 'alpha' && /Temp/.test(`${n.label} ${n.filter}`));
    assert.ok(temp.length > 0, 'an alpha node for Temp');
    assert.ok(temp.some(n => Number(n.occupancy) === 1), 'the reading is in an alpha memory');

    const after = networkAt(api, dsc, trace, rec, rec.events.length);
    assert.equal(after.factCount, 0);
    const tempAfter = after.network.nodes.filter(n => n.kind === 'alpha' && /Temp/.test(`${n.label} ${n.filter}`));
    assert.ok(tempAfter.every(n => !n.occupancy), 'the alpha memories are empty again');
});

test('another program is refused', async () => {
    const other = await api.compile('use default\n\nschema T scope logical:\n    "t"\n    k: String key "k"\n', { file: 'other.ds' });
    assert.throws(() => engineAt(api, other, trace, rec, 2), err => /DSC|dsc|dialect|mismatch/i.test(`${err.code} ${err.message}`));
});

test('the replayed engine holds the recorded facts, by the recorded ids', { timeout: 60000 }, () => {
    for (let n = 0; n <= rec.events.length; n++) {
        const { engine, cut } = engineAt(api, dsc, trace, rec, n);
        try {
            const recorded = [...memoryAt(rec, cut.events)].sort(([a], [b]) => (a < b ? -1 : 1));
            assert.deepEqual(
                factsOf(engine).map(f => [f.id, f.schema, f.slots]),
                recorded.map(([id, f]) => [id, f.schema, f.slots]),
                `after ${cut.events} events`,
            );
        } finally {
            engine.close();
        }
    }
});

test('why a fact is there, and what refraction blocks', { timeout: 60000 }, () => {
    const { engine } = engineAt(api, dsc, trace, rec, 7);
    try {
        const temp = whyOf(engine, 1n);
        assert.ok(temp.match.length > 0, 'an alpha node saw the reading');
        assert.ok(temp.match.every(s => typeof s.node === 'string' && typeof s.result === 'string'));
        assert.deepEqual(temp.justifiers, [], 'the host asserted the reading');
        const warm = whyOf(engine, 2n);
        assert.deepEqual(
            warm.justifiers.map(j => j.rule),
            ['warm'],
            'the rule warm holds Warm',
        );
        const refracted = refractedOf(engine);
        assert.deepEqual(
            refracted.map(r => [r.rule, r.factIds]),
            [['warm', [1n]]],
        );
    } finally {
        engine.close();
    }
    const end = engineAt(api, dsc, trace, rec, rec.events.length).engine;
    try {
        assert.deepEqual(refractedOf(end), [], 'the reading is gone, and its refraction with it');
    } finally {
        end.close();
    }
});

test('a Replayer replays only when the point moves', { timeout: 60000 }, () => {
    const r = new Replayer(api, dsc, trace, rec);
    try {
        const a = r.at(3);
        const b = r.at(5);
        assert.equal(b.engine, a.engine, 'events 3 and 5 stop at the same point');
        assert.equal(a.cut.events, 7);
        const c = r.at(8);
        assert.notEqual(c.engine, a.engine);
        assert.equal(Number(c.engine.factCount), 2);
    } finally {
        r.close();
    }
    assert.equal(r.current, null);
});

test('each pump knows where it ends', () => {
    assert.deepEqual(
        pumpsOf(rec).map(p => [p.index, p.end]),
        [
            [2, 7],
            [10, 11],
        ],
    );
});
