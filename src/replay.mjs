// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A recording replayed to a point: a fresh engine on a mock clock, the
// program's .dsc loaded, and the recording's bytes up to a cut (recording.mjs,
// cutAt) replayed into it. DS re-runs the rules and checks every re-derived
// atom against the record, so the engine at the cut is the recorded run's
// engine at that point, and its own debugger surface answers for it: the Rete
// network with each node's occupancy. Listeners and the call callback hear
// nothing during a replay.
//
// The .dsc has to be the one the recording was made with: the stream's header
// names its hash, and DS refuses another (DS_ERR_BND_DSC_MISMATCH).
import { cutAt } from './recording.mjs';

/**
 * A fresh engine, replayed to the first point a replay can stop at or after
 * `n` events. The caller closes it.
 *
 * @param {any} api the binding (`await ds.open()`)
 * @param {Uint8Array} dsc the program the recording was made with
 * @param {Uint8Array} bytes the recording
 * @param {{events: any[], end: number, error: any, incomplete: boolean}} recording `bytes`, read (readRecording)
 * @param {number} n how many events, at least
 * @returns {{engine: any, cut: {events: number, bytes: number}, counts: any}} the engine, where it stopped, and the replay's counts
 */
export function engineAt(api, dsc, bytes, recording, n) {
    const cut = cutAt(recording, n);
    const engine = new api.Engine();
    try {
        engine.clock.mode = 'mock';
        engine.loadDsc(dsc);
        const counts = engine.replayStream(bytes.subarray(0, cut.bytes));
        return { engine, cut, counts };
    } catch (err) {
        engine.close();
        throw err;
    }
}

/**
 * An engine's Rete network as the network view draws it. `occupancy` is null
 * where the engine did not report it, which is not 0.
 *
 * @param {any} engine an open engine
 * @param {string} [ruleFilter] one rule's part of the network, or all of it
 * @returns {{nodes: any[], edges: {from: any, to: any}[]}} the network
 */
export function reteOf(engine, ruleFilter = '') {
    const net = engine.reteNetwork({ ruleFilter: ruleFilter || null, includeOccupancy: true });
    return {
        nodes: net.nodes.map(n => ({
            id: n.id,
            kind: n.kind,
            label: n.label,
            filter: n.filter,
            occupancy: n.occupancy,
            negative: n.isNegative,
        })),
        edges: net.edges.map(e => ({ from: e.fromId, to: e.toId })),
    };
}

/**
 * Working memory as the engine holds it: each live fact, by id.
 *
 * @param {any} engine an open engine
 * @returns {{id: bigint, schema: string, slots: Record<string, any>}[]} the facts, by id
 */
export function factsOf(engine) {
    return [...engine.facts()]
        .map(f => f.read())
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map(r => ({ id: r.id, schema: r.schema, slots: r.slots }));
}

/**
 * The activations refraction blocks: each fired once over its facts and
 * does not fire again for them.
 *
 * @param {any} engine an open engine
 * @param {string} [ruleFilter] one rule's, or all
 * @returns {{rule: string, reason: string, detail: string, factIds: bigint[]}[]} the activations
 */
export function refractedOf(engine, ruleFilter = '') {
    return engine.refractedActivations(ruleFilter || null).map(r => ({
        rule: r.ruleName,
        reason: r.reason,
        detail: r.detail,
        factIds: r.factIds,
    }));
}

/**
 * Why a fact is where it is, as the engine answers between pumps: its path
 * through the alpha network, and the activations that hold it up (none for
 * a fact nothing derived logically).
 *
 * @param {any} engine an open engine
 * @param {bigint} factId a live fact's id
 * @returns {{match: {node: string, kind: string, result: string, detail: string}[], justifiers: {timetag: bigint, rule: string}[]}} the answers
 */
export function whyOf(engine, factId) {
    return {
        match: engine.reteMatchTrace(factId).map(s => ({
            node: s.nodeId,
            kind: s.nodeKind,
            result: s.result,
            detail: s.detail,
        })),
        justifiers: engine.justifiers(factId).map(j => ({ timetag: j.timetag, rule: j.ruleName })),
    };
}

/**
 * One replayed engine at a time over a recording: `at(n)` gives the engine
 * at the first point a replay can stop at or after `n` events, and replays
 * only when that point moves. `close` closes the engine.
 */
export class Replayer {
    /**
     * @param {any} api the binding
     * @param {Uint8Array} dsc the program the recording was made with
     * @param {Uint8Array} bytes the recording
     * @param {{events: any[], end: number, error: any, incomplete: boolean}} recording `bytes`, read
     */
    constructor(api, dsc, bytes, recording) {
        this.api = api;
        this.dsc = dsc;
        this.bytes = bytes;
        this.recording = recording;
        /** @type {{engine: any, cut: {events: number, bytes: number}} | null} */
        this.current = null;
    }

    /**
     * @param {number} n how many events, at least
     * @returns {{engine: any, cut: {events: number, bytes: number}}} the engine there, open until the point moves or `close`
     */
    at(n) {
        const cut = cutAt(this.recording, n);
        if (this.current && this.current.cut.events === cut.events) {
            return this.current;
        }
        this.close();
        const { engine } = engineAt(this.api, this.dsc, this.bytes, this.recording, n);
        this.current = { engine, cut };
        return this.current;
    }

    close() {
        if (this.current) {
            this.current.engine.close();
            this.current = null;
        }
    }
}

/**
 * The Rete network at the first point a replay can stop at or after `n`
 * events.
 *
 * @param {any} api the binding
 * @param {Uint8Array} dsc the program the recording was made with
 * @param {Uint8Array} bytes the recording
 * @param {{events: any[], end: number, error: any, incomplete: boolean}} recording `bytes`, read
 * @param {number} n how many events, at least
 * @param {{ruleFilter?: string}} [options] one rule's part of the network
 * @returns {{cut: {events: number, bytes: number}, network: {nodes: any[], edges: any[]}, factCount: number}} where the replay stopped, and the network there
 */
export function networkAt(api, dsc, bytes, recording, n, { ruleFilter = '' } = {}) {
    const { engine, cut } = engineAt(api, dsc, bytes, recording, n);
    try {
        return { cut, network: reteOf(engine, ruleFilter), factCount: Number(engine.factCount) };
    } finally {
        engine.close();
    }
}
