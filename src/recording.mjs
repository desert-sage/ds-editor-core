// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A recording, read: DS's fact stream (an engine's recordTo, in JavaScript or
// Python) as a timeline the inspect views show. No engine runs: the binding's
// readAtoms frames the atoms, and decodeAnnouncedFactBodyHandles types each
// fact by the stream's own Slot announcements, so the reader needs neither the
// program nor its .dsc.
//
// The events keep the stream's order (`seq`). A pump is a PumpBoundary and
// the compare atoms after it, up to the next input; a retract's consequences
// (a logical fact withdrawn) are recorded at the retract, not in a pump.
//
// Each event keeps its atom's byte offset, so a replay can take the recording
// up to a point (cutAt): DS replays a prefix that ends before an input, and
// refuses one that ends inside a pump, whose re-derived atoms then have no
// recorded twin.

/**
 * @typedef {object} Api the binding's atom readers (`await ds.open()` gives them)
 * @property {(bytes: Uint8Array, options?: {incremental?: boolean}) => any} readAtoms
 * @property {(slots: any[], body: Uint8Array) => {slots: Record<string, any>, refs: Record<string, bigint | null>}} decodeAnnouncedFactBodyHandles
 */

/** The atoms that are inputs: what a replay delivers, and where a pump's outputs end. */
const INPUTS = new Set(['clock', 'assert', 'retract', 'external', 'pump']);

const hex = b => (b instanceof Uint8Array ? [...b].map(x => x.toString(16).padStart(2, '0')).join('') : '');
const enumName = e => (e && typeof e === 'object' ? e.name || e.number : e);

/** An Arg's value: whichever *_value field it carries. */
function argValue(arg) {
    for (const [k, v] of Object.entries(arg || {})) {
        if (k.endsWith('_value')) {
            return v;
        }
    }
    return null;
}

/**
 * Reads a recording.
 *
 * @param {Api} api the binding's atom readers
 * @param {Uint8Array} bytes the recording, whole or as far as written
 * @returns {{header: any, schemas: Map<string, any[]>, events: any[], end: number, error: any, incomplete: boolean}} the timeline; `end` is where reading stopped
 */
export function readRecording(api, bytes) {
    const read = api.readAtoms(bytes, { incremental: true });
    /** @type {Map<string, any[]>} each schema's slots, as the stream announced them */
    const schemas = new Map();
    let header = null;
    const events = [];

    const decode = (schema, body) => {
        const slots = schemas.get(schema);
        if (!slots) {
            return { slots: null, problem: `schema ${schema} was not announced` };
        }
        try {
            const { slots: values, refs } = api.decodeAnnouncedFactBodyHandles(slots, body);
            for (const [name, id] of Object.entries(refs || {})) {
                values[name] = id === null ? null : { factId: id };
            }
            return { slots: values };
        } catch (err) {
            return { slots: null, problem: String((err && err.message) || err) };
        }
    };

    for (const atom of read.atoms) {
        const b = atom.body || {};
        const at = { seq: b.seq ?? null, clockNs: b.clock_ns ?? null, offset: atom.offset };
        switch (atom.message) {
            case 'StreamHeader':
                header = {
                    dsVersion: b.ds_version || null,
                    dscHash: hex(b.dsc_hash),
                    dialectHash: hex(b.dialect_def_sha256),
                    sessionId: b.session_id || null,
                    tierId: b.tier_id || null,
                    capabilities: (b.capabilities || []).map(enumName),
                };
                break;
            case 'SchemaDef':
                schemas.set(b.schema_name, []);
                break;
            case 'Slot':
                if (schemas.has(b.schema_name)) {
                    schemas.get(b.schema_name).push({
                        name: b.slot_name,
                        kind: b.kind && typeof b.kind === 'object' ? b.kind.number : b.kind,
                        nullable: !!b.nullable,
                        schemaRef: b.schema_ref || null,
                    });
                }
                break;
            case 'ClockAdvance':
                events.push({ kind: 'clock', ...at, wallNs: b.has_wall ? b.wall_ns : null });
                break;
            case 'FactAssert':
            case 'FactEmit':
                events.push({
                    kind: atom.message === 'FactAssert' ? 'assert' : 'emit',
                    ...at,
                    factId: b.fact_id,
                    schema: b.schema_name,
                    ...decode(b.schema_name, b.fact),
                    rule: b.rule_name || null,
                    ttlNs: b.ttl_ns ?? null,
                });
                break;
            case 'FactRetract':
                events.push({ kind: 'retract', ...at, factId: b.fact_id });
                break;
            case 'FactWithdraw':
                events.push({ kind: 'withdraw', ...at, factId: b.fact_id, cause: enumName(b.cause) });
                break;
            case 'RuleFireAnnotation':
                events.push({ kind: b.end ? 'fire-end' : 'fire', ...at, rule: b.rule_name, timetag: b.timetag });
                break;
            case 'CallIssued':
                events.push({
                    kind: 'call',
                    ...at,
                    service: b.service,
                    correlation: b.correlation,
                    rule: b.rule_name,
                    timetag: b.timetag,
                    args: Object.fromEntries((b.args || []).map(a => [a.name, argValue(a)])),
                });
                break;
            case 'FactPublish':
                events.push({ kind: 'publish', ...at, schema: b.schema_name, rule: b.rule_name, timetag: b.timetag });
                break;
            case 'PumpBoundary':
                events.push({ kind: 'pump', ...at });
                break;
            case 'ExternalAssert':
                // Where its body is in the recording: a re-run delivers it as
                // recorded (timers.mjs, applyExternalAssert).
                events.push({
                    kind: 'external',
                    ...at,
                    factIds: b.fact_ids || [],
                    body: { offset: atom.bodyOffset, length: atom.bodyLength },
                });
                break;
            case 'ComputationError':
            case 'TypeError':
            case 'BoundsError':
            case 'EngineError':
                events.push({ kind: 'fault', ...at, fault: atom.message, rule: b.rule_name || null, detail: b });
                break;
            default:
                events.push({ kind: 'other', ...at, message: atom.message, field: atom.field });
        }
    }
    return { header, schemas, events, end: read.end, error: read.error, incomplete: read.incomplete };
}

/**
 * Where a replay can stop, at or after the first `n` events: before the next
 * input, or at the end of a recording read whole. A recording cut short, or
 * stopped by a bad atom, may end inside a pump, so its last point is before
 * its last input.
 *
 * @param {{events: any[], end: number, error: any, incomplete: boolean}} recording a read recording
 * @param {number} n how many events, at least
 * @returns {{events: number, bytes: number}} how many events the replay delivers, and how many bytes of the recording that is
 */
export function cutAt(recording, n) {
    const { events } = recording;
    for (let k = Math.max(0, n); k < events.length; k++) {
        if (INPUTS.has(events[k].kind)) {
            return { events: k, bytes: events[k].offset };
        }
    }
    if (!recording.incomplete && !recording.error) {
        return { events: events.length, bytes: recording.end };
    }
    for (let k = events.length - 1; k >= 0; k--) {
        if (INPUTS.has(events[k].kind)) {
            return { events: k, bytes: events[k].offset };
        }
    }
    return { events: 0, bytes: events.length ? events[0].offset : recording.end };
}

/**
 * Working memory after the first `upTo` events: the facts the host asserted
 * or the rules emitted, less those retracted or withdrawn. An external
 * delivery's facts are listed by id, their bodies not decoded here.
 *
 * @param {{events: any[]}} recording a read recording
 * @param {number} [upTo] how many events, all unless given
 * @returns {Map<bigint, {schema: string | null, slots: any, since: bigint | null, rule: string | null}>} the live facts, by id
 */
export function memoryAt(recording, upTo = recording.events.length) {
    const live = new Map();
    for (const e of recording.events.slice(0, upTo)) {
        if (e.kind === 'assert' || e.kind === 'emit') {
            live.set(e.factId, { schema: e.schema, slots: e.slots, since: e.seq, rule: e.rule });
        } else if (e.kind === 'external') {
            for (const id of e.factIds) {
                live.set(id, { schema: null, slots: null, since: e.seq, rule: null });
            }
        } else if (e.kind === 'retract' || e.kind === 'withdraw') {
            live.delete(e.factId);
        }
    }
    return live;
}

/**
 * What changed in working memory between two points: the facts asserted or
 * emitted in events `from` to `to` (not included), and those retracted or
 * withdrawn there, each once for each time it happened, in order. `ds dap`'s
 * ds/diffWorkingMemory over one timeline answers the same. Points out of
 * order are taken the other way round.
 *
 * @param {{events: any[]}} recording a read recording
 * @param {number} from the first point, as a count of events
 * @param {number} to the second
 * @returns {{from: number, to: number, asserted: any[], retracted: any[]}} the points, and each change as `{index, factId, schema, slots, clockNs, rule}`
 */
export function changesBetween(recording, from, to) {
    const [a, b] = from <= to ? [from, to] : [to, from];
    /** @type {Map<bigint, {schema: string | null, slots: any}>} every fact asserted before, by id: what a retract names */
    const seen = new Map();
    const asserted = [];
    const retracted = [];
    recording.events.slice(0, b).forEach((e, index) => {
        const inside = index >= a;
        if (e.kind === 'assert' || e.kind === 'emit') {
            seen.set(e.factId, { schema: e.schema, slots: e.slots });
            if (inside) {
                asserted.push({ index, factId: e.factId, schema: e.schema, slots: e.slots, clockNs: e.clockNs, rule: e.rule });
            }
        } else if (e.kind === 'external') {
            for (const id of e.factIds) {
                seen.set(id, { schema: null, slots: null });
                if (inside) {
                    asserted.push({ index, factId: id, schema: null, slots: null, clockNs: e.clockNs, rule: null });
                }
            }
        } else if ((e.kind === 'retract' || e.kind === 'withdraw') && inside) {
            const f = seen.get(e.factId) || { schema: null, slots: null };
            retracted.push({ index, factId: e.factId, schema: f.schema, slots: f.slots, clockNs: e.clockNs, rule: null });
        }
    });
    return { from: a, to: b, asserted, retracted };
}

/**
 * The pumps: each PumpBoundary, with what it did, up to the next input.
 * Events `index` to `end` (not included) are the pump's.
 *
 * @param {{events: any[]}} recording a read recording
 * @returns {{index: number, end: number, seq: bigint | null, clockNs: bigint | null, fires: string[], calls: any[], emits: any[], withdrawals: any[], publishes: any[], faults: any[]}[]} the pumps, in order
 */
export function pumpsOf(recording) {
    const pumps = [];
    let current = null;
    recording.events.forEach((e, index) => {
        if (INPUTS.has(e.kind) && current) {
            current.end = index;
            current = null;
        }
        if (e.kind === 'pump') {
            current = {
                index,
                end: recording.events.length,
                seq: e.seq,
                clockNs: e.clockNs,
                fires: [],
                calls: [],
                emits: [],
                withdrawals: [],
                publishes: [],
                faults: [],
            };
            pumps.push(current);
            return;
        }
        if (INPUTS.has(e.kind)) {
            return;
        }
        if (!current) {
            return;
        }
        if (e.kind === 'fire') {
            current.fires.push(e.rule);
        } else if (e.kind === 'call') {
            current.calls.push(e);
        } else if (e.kind === 'emit') {
            current.emits.push(e);
        } else if (e.kind === 'withdraw') {
            current.withdrawals.push(e);
        } else if (e.kind === 'publish') {
            current.publishes.push(e);
        } else if (e.kind === 'fault') {
            current.faults.push(e);
        }
    });
    return pumps;
}
