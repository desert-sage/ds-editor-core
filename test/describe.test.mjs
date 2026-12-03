// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// describe.mjs: each event of the real recording (fixtures/record.mjs) as the
// views list it, and the values and times as they are written.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readRecording } from '../src/recording.mjs';
import { eventText, secondsText, startOf, valueText } from '../src/describe.mjs';
import { record } from './fixtures/record.mjs';

let rec;

before(async () => {
    const { api, trace } = await record();
    rec = readRecording(api, trace);
});

test('each event as a line', () => {
    const start = startOf(rec);
    assert.equal(start, 1_000_000_000n);
    assert.deepEqual(
        rec.events.map(e => eventText(e, start)),
        [
            'clock to +0.000 s',
            'assert #1 Temp(room: "kitchen", c: 25)',
            'pump',
            'rule warm fires',
            'emit #2 Warm(room: "kitchen") by warm',
            'call notify.send(text: "kitchen") as "n" by warm',
            'rule warm done',
            'clock to +60.000 s',
            'retract #1',
            'withdraw #2, JUSTIFIER_ENDED',
            'pump',
        ],
    );
});

test('values and times', () => {
    assert.equal(valueText('a "b"'), '"a \\"b\\""');
    assert.equal(valueText(5n), '5');
    assert.equal(valueText(null), 'null');
    assert.equal(valueText({ factId: 7n }), '#7');
    assert.equal(valueText({ a: [1, 2n] }), '{"a":[1,"2"]}');
    assert.equal(valueText(new Uint8Array(3)), '<3 bytes>');
    assert.equal(secondsText(1_500_000_000n), '1.500 s');
    assert.equal(secondsText(1_000_000_000n, 1_500_000_000n), '-0.500 s');
    assert.equal(secondsText(null), '');
});
