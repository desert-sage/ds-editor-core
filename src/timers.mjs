// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The timers of a recorded run, at a point: the cooldown windows armed and
// still open, and each live fact's TTL deadline, in clock order, as `ds dap`'s
// ds/getTimerAgenda gives them. Pending `after` timers are not listed: the
// engine does not report them.
//
// A recording does not hold the timers, and a replay (replay.mjs) tells
// listeners nothing. `rerun` feeds the recording's inputs to a fresh engine on
// the program, as libds's replayer applies them, with a listener on
// `timer_armed`: a clock record sets the mock clock, an assert asserts, a
// retract retracts, an external delivery is applied as recorded, and a pump
// pumps. The re-run only listens; it checks nothing.
//
// A TTL deadline needs no engine: a live fact's own recorded TTL, else its
// schema's (a recorded 0 is the schema's own), from when it was asserted.

/**
 * The recording's inputs, re-run with a listener: each timer armed, by the
 * event whose input armed it, and each schema's TTL. An input the engine
 * refuses stops the re-run; the timers armed before it stand, and `error`
 * says where it stopped.
 *
 * @param {any} api the binding (`await ds.open()`)
 * @param {Uint8Array} dsc the program the recording was made with
 * @param {Uint8Array} bytes the recording
 * @param {{events: any[]}} recording `bytes`, read (readRecording)
 * @returns {{timers: {at: number, rule: string, kind: string, windowNs: bigint, fireAtNs: bigint}[], ttls: Map<string, bigint>, error: {at: number, message: string} | null}} what the re-run heard
 */
export function rerun(api, dsc, bytes, recording) {
    const timers = [];
    /** @type {Map<string, bigint>} */
    const ttls = new Map();
    let error = null;
    let at = 0;
    const engine = new api.Engine();
    try {
        engine.clock.mode = 'mock';
        engine.loadDsc(dsc);
        for (const [name, schema] of engine.schemas) {
            ttls.set(name, BigInt(schema.ttlNs ?? 0n));
        }
        // A call is recorded; its answer, where there was one, is a later input.
        engine.setCallCallback(() => {});
        engine.addEventListener('timer_armed', ev => {
            timers.push({ at, rule: ev.ruleName, kind: ev.timerKind, windowNs: ev.windowNs, fireAtNs: ev.fireAtNs });
        });
        /** @type {Map<bigint, bigint>} a recorded fact id -> the engine's, where they differ */
        const ids = new Map();
        for (; at < recording.events.length; at++) {
            const e = recording.events[at];
            switch (e.kind) {
                case 'clock':
                    if (e.clockNs !== null && BigInt(e.clockNs) > engine.clock.now) {
                        engine.clock.set(BigInt(e.clockNs));
                    }
                    if (e.wallNs !== null && e.wallNs !== undefined) {
                        engine.clock.setWall(BigInt(e.wallNs));
                    }
                    break;
                case 'assert':
                    if (!e.slots) {
                        throw new Error(e.problem || 'an assert whose slots were not decoded');
                    }
                    ids.set(e.factId, engine.assert(e.schema, e.slots).id);
                    break;
                case 'external': {
                    const got = engine.applyExternalAssert(bytes.subarray(e.body.offset, e.body.offset + e.body.length));
                    got.recordedIds.forEach((id, k) => ids.set(id, got.factIds[k]));
                    break;
                }
                case 'retract': {
                    const f = engine.factById(ids.get(e.factId) ?? e.factId);
                    if (f !== null) {
                        engine.retract(f);
                    }
                    break;
                }
                case 'pump':
                    engine.pump();
                    break;
                default:
                    break;
            }
        }
    } catch (err) {
        error = { at, message: String((err && err.message) || err) };
    } finally {
        engine.close();
    }
    return { timers, ttls, error };
}

/**
 * The timers after the first `upTo` events: the cooldown windows armed before
 * then and still open, and each live fact's TTL deadline, by when each ends.
 *
 * @param {{events: any[]}} recording a read recording
 * @param {{timers: any[], ttls: Map<string, bigint>}} heard what `rerun` heard over it
 * @param {number} upTo how many events
 * @returns {{nowNs: bigint | null, timers: {kind: string, rule: string | null, factId: bigint | null, schema: string | null, endsNs: bigint, remainingNs: bigint | null}[]}} the clock there, and the timers
 */
export function timersAt(recording, heard, upTo) {
    let now = null;
    /** @type {Map<bigint, {schema: string, ttlNs: bigint | null, sinceNs: bigint | null}>} */
    const live = new Map();
    for (const e of recording.events.slice(0, upTo)) {
        if (e.clockNs !== null && e.clockNs !== undefined && (now === null || BigInt(e.clockNs) > now)) {
            now = BigInt(e.clockNs);
        }
        if (e.kind === 'assert' || e.kind === 'emit') {
            live.set(e.factId, { schema: e.schema, ttlNs: e.ttlNs === null ? null : BigInt(e.ttlNs), sinceNs: now });
        } else if (e.kind === 'retract' || e.kind === 'withdraw') {
            live.delete(e.factId);
        }
    }
    const rows = [];
    for (const t of heard.timers) {
        const ends = BigInt(t.fireAtNs);
        if (t.at < upTo && (now === null || ends > now)) {
            rows.push({ kind: t.kind, rule: t.rule, factId: null, schema: null, endsNs: ends, remainingNs: now === null ? null : ends - now });
        }
    }
    for (const [id, f] of live) {
        const ttl = f.ttlNs !== null && f.ttlNs > 0n ? f.ttlNs : heard.ttls.get(f.schema) ?? 0n;
        if (ttl > 0n && f.sinceNs !== null) {
            const ends = f.sinceNs + ttl;
            rows.push({ kind: 'ttl', rule: null, factId: id, schema: f.schema, endsNs: ends, remainingNs: now === null ? null : ends - now });
        }
    }
    rows.sort((x, y) => (x.endsNs < y.endsNs ? -1 : x.endsNs > y.endsNs ? 1 : 0));
    return { nowNs: now, timers: rows };
}
