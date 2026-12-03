// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A real recording for the tests, made as a host makes one: @ds-lang/ds's
// engine on a mock clock with recordTo on from the start. A room warms (a
// rule emits Warm and calls notify.send), a minute passes, and the reading is
// retracted (the engine withdraws Warm). A second, recordTimed, has timers: a
// rule's cooldown and readings with a TTL.
import * as ds from '@ds-lang/ds';

export const SOURCE = `use default

schema Temp scope logical:
    "A room's temperature."
    room: String key "the room"
    c: Float mutable "degrees Celsius"

schema Warm scope logical:
    "A warm room."
    room: String key "the room"

schema Sent scope ttl 1_min:
    "The answer to notify.send."
    corr: String

service notify.send:
    "Sends text."
    kwarg text: String required
    response Sent

rule warm:
    Temp t where t.c > 20.0
->
    emit Warm logical room: t.room
    call notify.send text: t.room nocooldown as "n"
`;

/** @returns {Promise<{api: any, dsc: Uint8Array, trace: Uint8Array}>} the binding, the program and its recording */
export async function record() {
    const api = await ds.open({ target: 'wasm' });
    const dsc = await api.compile(SOURCE, { file: 'rules.ds' });
    const e = new api.Engine();
    const chunks = [];
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        e.recordTo(c => chunks.push(Uint8Array.from(c)));
        e.setCallCallback(() => {});
        e.clock.set(1_000_000_000n);
        const t = e.assert('Temp', { room: 'kitchen', c: 25.0 });
        e.pump();
        e.clock.advance(60_000_000_000n);
        e.retract(t);
        e.pump();
        e.stopRecording();
    } finally {
        e.close();
    }
    return { api, dsc, trace: joined(chunks) };
}

/** A recording with a `Json` slot, for the debugger's variables. */
export const PAYLOAD = `use default

schema Reading scope logical:
    "A sensor's reading."
    sensor: String key "the sensor"
    data: Json mutable "the payload"

schema Hot scope logical:
    "A hot sensor."
    sensor: String key "the sensor"

rule hot:
    Reading r
->
    emit Hot logical sensor: r.sensor
`;

/**
 * A reading from s1 with a payload at 1 s, and one from s2 at 2 s: the rule
 * fires for each.
 *
 * @returns {Promise<{api: any, dsc: Uint8Array, trace: Uint8Array}>} the binding, the program and its recording
 */
export async function recordPayload() {
    const api = await ds.open({ target: 'wasm' });
    const dsc = await api.compile(PAYLOAD, { file: 'rules.ds' });
    const e = new api.Engine();
    const chunks = [];
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        e.recordTo(c => chunks.push(Uint8Array.from(c)));
        e.clock.set(1_000_000_000n);
        e.assert('Reading', { sensor: 's1', data: JSON.stringify({ c: 25.5, tags: ['roof', 'north'] }) });
        e.pump();
        e.clock.set(2_000_000_000n);
        e.assert('Reading', { sensor: 's2', data: JSON.stringify({ c: 19, tags: [] }) });
        e.pump();
        e.stopRecording();
    } finally {
        e.close();
    }
    return { api, dsc, trace: joined(chunks) };
}

/** A recording where one action causes two firings, with a call, for step-in targets and the custom events. */
export const CHAIN = `use default

schema Temp scope logical:
    "A room's temperature."
    room: String key "the room"
    c: Float mutable "degrees Celsius"

schema Warm scope logical:
    "A warm room."
    room: String key "the room"

schema Fan scope logical:
    "A fan on."
    room: String key "the room"

schema Sent scope ttl 1_min:
    "The answer to notify.send."
    corr: String

service notify.send:
    "Sends text."
    kwarg text: String required
    response Sent

rule warm:
    Temp t where t.c > 20.0
->
    emit Warm logical room: t.room

rule fan:
    Warm w
->
    emit Fan logical room: w.room

rule tell:
    Warm w
->
    call notify.send text: w.room nocooldown as "n"
`;

/**
 * The kitchen at 25 at 1 s: warm fires, and its emit causes fan and tell;
 * tell calls notify.send. The reading is retracted at 2 s, and the logical
 * facts go with it.
 *
 * @returns {Promise<{api: any, dsc: Uint8Array, trace: Uint8Array}>} the binding, the program and its recording
 */
export async function recordChain() {
    const api = await ds.open({ target: 'wasm' });
    const dsc = await api.compile(CHAIN, { file: 'rules.ds' });
    const e = new api.Engine();
    const chunks = [];
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        e.recordTo(c => chunks.push(Uint8Array.from(c)));
        e.setCallCallback(() => {});
        e.clock.set(1_000_000_000n);
        const t = e.assert('Temp', { room: 'kitchen', c: 25.0 });
        e.pump();
        e.clock.set(2_000_000_000n);
        e.retract(t);
        e.pump();
        e.stopRecording();
    } finally {
        e.close();
    }
    return { api, dsc, trace: joined(chunks) };
}

/** A recording's chunks as one array. */
function joined(chunks) {
    const trace = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) {
        trace.set(c, at);
        at += c.length;
    }
    return trace;
}

const S = 1_000_000_000n;

/** A recording with timers: a rule with a cooldown, and readings with a TTL. */
export const TIMED = `use default

schema Motion scope ttl 30_s:
    "Motion in a zone."
    zone: String "the zone"

rule alarm cooldown 5_min by: none:
    Motion
->
    log info "motion"
`;

/**
 * Motion in the kitchen at 1 s (the rule fires and arms its 5 min cooldown),
 * in the hall at 11 s, then a pump at 71 s, when both readings have expired.
 *
 * @returns {Promise<{api: any, dsc: Uint8Array, trace: Uint8Array}>} the binding, the program and its recording
 */
export async function recordTimed() {
    const api = await ds.open({ target: 'wasm' });
    const dsc = await api.compile(TIMED, { file: 'timed.ds' });
    const e = new api.Engine();
    const chunks = [];
    try {
        e.clock.mode = 'mock';
        e.loadDsc(dsc);
        e.recordTo(c => chunks.push(Uint8Array.from(c)));
        e.clock.set(S);
        e.assert('Motion', { zone: 'kitchen' });
        e.pump();
        e.clock.advance(10n * S);
        e.assert('Motion', { zone: 'hall' });
        e.pump();
        e.clock.advance(60n * S);
        e.pump();
        e.stopRecording();
    } finally {
        e.close();
    }
    return { api, dsc, trace: joined(chunks) };
}
