// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A recording's events and facts as one line of text each, for the views
// (views.mjs) and for anything else that lists them. No DOM here.

/**
 * A slot's value as DS source writes it: a string quoted, a fact reference
 * as its recorded id, a Json value as JSON.
 *
 * @param {any} v the value
 * @returns {string} the text
 */
export function valueText(v) {
    if (v === null || v === undefined) {
        return 'null';
    }
    if (typeof v === 'string') {
        return JSON.stringify(v);
    }
    if (typeof v === 'bigint' || typeof v === 'number' || typeof v === 'boolean') {
        return String(v);
    }
    if (v instanceof Uint8Array) {
        return `<${v.length} bytes>`;
    }
    if (typeof v === 'object' && 'factId' in v && Object.keys(v).length === 1) {
        return `#${v.factId}`;
    }
    return JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x));
}

/**
 * Slots, or a call's arguments, as `name: value, ...`.
 *
 * @param {Record<string, any>} slots the values by name
 * @returns {string} the text
 */
export function slotsText(slots) {
    return Object.entries(slots || {})
        .map(([k, v]) => `${k}: ${valueText(v)}`)
        .join(', ');
}

/**
 * A fact as `Schema(slot: value, ...)`.
 *
 * @param {string | null} schema its schema, null where the stream did not say
 * @param {Record<string, any> | null} slots its slots, null where they were not decoded
 * @returns {string} the text
 */
export function factText(schema, slots) {
    const name = schema || 'fact';
    return slots ? `${name}(${slotsText(slots)})` : name;
}

/**
 * Nanoseconds as seconds, to the millisecond.
 *
 * @param {bigint | number | null} ns the time
 * @param {bigint | number | null} [from] where the count starts
 * @returns {string} the text, `+` before a time counted from `from`
 */
export function secondsText(ns, from = null) {
    if (ns === null || ns === undefined) {
        return '';
    }
    const rel = from === null || from === undefined ? BigInt(ns) : BigInt(ns) - BigInt(from);
    const sign = rel < 0n ? '-' : from === null || from === undefined ? '' : '+';
    const abs = rel < 0n ? -rel : rel;
    const ms = abs / 1_000_000n;
    return `${sign}${ms / 1000n}.${String(ms % 1000n).padStart(3, '0')} s`;
}

/**
 * The recording's first clock reading, which the views count time from.
 *
 * @param {{events: any[]}} recording a read recording
 * @returns {bigint | null} the time, or null for a recording with none
 */
export function startOf(recording) {
    const e = recording.events.find(x => x.clockNs !== null && x.clockNs !== undefined);
    return e ? e.clockNs : null;
}

const by = rule => (rule ? ` by ${rule}` : '');

/**
 * One event as a line of text.
 *
 * @param {any} e an event of a read recording
 * @param {bigint | null} [start] the recording's first clock reading
 * @returns {string} the text
 */
export function eventText(e, start = null) {
    switch (e.kind) {
        case 'clock':
            return `clock to ${secondsText(e.clockNs, start)}`;
        case 'assert':
            return `assert #${e.factId} ${factText(e.schema, e.slots)}${e.problem ? ` (${e.problem})` : ''}`;
        case 'emit':
            return `emit #${e.factId} ${factText(e.schema, e.slots)}${by(e.rule)}${e.problem ? ` (${e.problem})` : ''}`;
        case 'retract':
            return `retract #${e.factId}`;
        case 'withdraw':
            return `withdraw #${e.factId}${e.cause ? `, ${e.cause}` : ''}`;
        case 'fire':
            return `rule ${e.rule} fires`;
        case 'fire-end':
            return `rule ${e.rule} done`;
        case 'call':
            return `call ${e.service}(${slotsText(e.args)})${e.correlation ? ` as ${JSON.stringify(e.correlation)}` : ''}${by(e.rule)}`;
        case 'publish':
            return `publish ${e.schema}${by(e.rule)}`;
        case 'pump':
            return 'pump';
        case 'external':
            return `external delivery ${e.factIds.map(id => `#${id}`).join(', ')}`;
        case 'fault':
            return `${e.fault}${e.rule ? ` in ${e.rule}` : ''}`;
        default:
            return e.message || `atom ${e.field}`;
    }
}
