// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// A debugging session on the host's `ds dap`, in the page, with no editor in
// it. The host runs ds dap (node/ds-dap.mjs), launches it on its own
// recording, and hands the page one function that carries a request to it:
// send({command, arguments}) answering {generation, response, events}, the
// events being every one ds dap sent for that request.
//
// Requests go one at a time, in order. The session keeps what the views need
// from the events: where it stopped and why, the threads, the breakpoints as
// ds dap last gave them, and the output; and tells each listener every event
// and every answer. A generation other than the launch's means ds dap started
// again without this session, which has then ended.

/**
 * @typedef {{success: boolean, message?: string, body?: any}} DapResponse
 * @typedef {{event: string, body?: any}} DapEvent
 * @typedef {(request: {command: string, arguments?: any}) => Promise<{generation: number, response: DapResponse, events: DapEvent[]} | null>} DapSend
 */

/** How many output lines the session keeps. */
const OUTPUT_KEPT = 500;

/**
 * The page's request to catch up with a live engine. The host answers it, not
 * ds dap: it writes the live engine's recording so far and replays it in the
 * session from its start (node/ds-dap.mjs, liveTrace).
 */
export const CATCH_UP = 'ds-editor-core/catchUp';

/**
 * A session on the host's ds dap, which the host has launched.
 *
 * @param {DapSend} send carries a request to the host's ds dap
 * @param {{generation?: number | null}} [options] the launch's generation, which the host's launch answered; the first answer's unless given
 */
export function dapSession(send, { generation = null } = {}) {
    const state = {
        generation,
        ended: null,
        /** @type {any} the last `stopped` event's body: reason, threadId, description, hitBreakpointIds */
        stopped: null,
        /** @type {Set<number>} the threads ds dap has said are running at the stop */
        threads: new Set(),
        /** @type {Map<number, any>} each breakpoint by id, as ds dap last gave it */
        breakpoints: new Map(),
        /** @type {{category: string, output: string}[]} */
        output: [],
        /** @type {boolean} */
        terminated: false,
    };
    const listeners = new Set();
    const tell = (kind, value) => {
        for (const l of listeners) {
            try {
                l(kind, value);
            } catch {
                // a listener's failure is its own
            }
        }
    };

    const take = e => {
        const b = e.body || {};
        switch (e.event) {
            case 'stopped':
                state.stopped = b;
                break;
            case 'thread':
                if (b.reason === 'started') {
                    state.threads.add(b.threadId);
                } else if (b.reason === 'exited') {
                    state.threads.delete(b.threadId);
                }
                break;
            case 'breakpoint':
                if (b.breakpoint && b.breakpoint.id !== undefined) {
                    if (b.reason === 'removed') {
                        state.breakpoints.delete(b.breakpoint.id);
                    } else {
                        state.breakpoints.set(b.breakpoint.id, b.breakpoint);
                    }
                }
                break;
            case 'output':
                state.output.push({ category: b.category || 'console', output: String(b.output || '') });
                if (state.output.length > OUTPUT_KEPT) {
                    state.output.splice(0, state.output.length - OUTPUT_KEPT);
                }
                break;
            case 'terminated':
                state.terminated = true;
                state.ended = 'the session ended';
                break;
            default:
                break;
        }
        tell('event', e);
    };

    let queue = Promise.resolve();

    async function requestNow(command, args) {
        if (state.ended) {
            return { success: false, message: state.ended };
        }
        let answer = null;
        try {
            answer = await send(args === undefined ? { command } : { command, arguments: args });
        } catch {
            answer = null;
        }
        if (!answer || !answer.response) {
            return { success: false, message: 'the host did not answer' };
        }
        if (state.generation === null) {
            state.generation = answer.generation;
        } else if (answer.generation !== state.generation) {
            state.ended = 'ds dap started again: this session has ended';
            tell('answer', { command, response: { success: false, message: state.ended } });
            return { success: false, message: state.ended };
        }
        for (const e of answer.events || []) {
            take(e);
        }
        // Breakpoints come back in the answer to a set: ds dap's view of them.
        const set = /^(setBreakpoints|setFunctionBreakpoints|ds\/setFactBreakpoints|ds\/setCacheBreakpoints)$/.test(command);
        if (set && answer.response.success && answer.response.body && Array.isArray(answer.response.body.breakpoints)) {
            // A set replaces every breakpoint of its kind.
            for (const [id, bp] of state.breakpoints) {
                if (bp.kind === command) {
                    state.breakpoints.delete(id);
                }
            }
            for (const bp of answer.response.body.breakpoints) {
                if (bp && bp.id !== undefined) {
                    state.breakpoints.set(bp.id, { ...bp, kind: command });
                }
            }
        }
        if (command === 'disconnect' && answer.response.success) {
            state.ended = 'the session was closed';
        }
        tell('answer', { command, response: answer.response });
        return answer.response;
    }

    /**
     * One request to ds dap, after every one before it.
     *
     * @param {string} command a DAP or ds/ request
     * @param {any} [args] its arguments
     * @returns {Promise<DapResponse>} ds dap's response, or a refusal where the session has ended or the host did not answer
     */
    const request = (command, args) => {
        const run = queue.then(() => requestNow(command, args));
        queue = run.catch(() => null);
        return run;
    };

    return {
        request,
        /** @returns {typeof state} what the events have said, for the views */
        get state() {
            return state;
        },
        /**
         * Hears each event, as ('event', {event, body}), and each answer, as
         * ('answer', {command, response}).
         *
         * @param {(kind: 'event' | 'answer', value: any) => void} listener
         * @returns {() => void} what stops it hearing
         */
        listen(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        /**
         * The breakpoints on rule, `after` and `on response` lines: ds dap's
         * answer, each with whether it was verified, and ds dap's message
         * where it was not. The host makes the source the launched one.
         *
         * @param {{line: number, condition?: string, hitCondition?: string, logMessage?: string}[]} breakpoints
         */
        setLineBreakpoints: breakpoints =>
            request('setBreakpoints', { source: { path: 'rules.ds' }, breakpoints }).then(r => (r.success && r.body ? r.body.breakpoints : [])),
        /**
         * The firings the action at the stop caused, earliest first: ds dap's
         * stepInTargets on the focused thread's top frame. Empty where it has
         * not stopped in a firing or the action caused none.
         *
         * @returns {Promise<{id: number, label: string}[]>}
         */
        async stepInTargets() {
            const s = state.stopped;
            if (!s || state.ended || s.threadId === undefined) {
                return [];
            }
            const stack = await request('stackTrace', { threadId: s.threadId, levels: 1 });
            const frame = stack.success && stack.body.stackFrames.length ? stack.body.stackFrames[0] : null;
            if (!frame) {
                return [];
            }
            const r = await request('stepInTargets', { frameId: frame.id });
            return r.success && r.body ? r.body.targets : [];
        },
        /**
         * Steps in to one of stepInTargets' firings.
         *
         * @param {number} targetId
         * @returns {Promise<DapResponse>}
         */
        stepInto: targetId => request('stepIn', { threadId: state.stopped ? state.stopped.threadId : 1, targetId }),
        /**
         * Catches up with the live engine the session debugs: the host
         * replays its recording so far from its start, the breakpoints kept,
         * and the session stops at entry. A session on a saved recording is
         * refused.
         *
         * @returns {Promise<DapResponse>} ds dap's answer to the replay: duration_ns, event_count, ...
         */
        catchUp: () => request(CATCH_UP),
        /** Ends the session on the host. */
        close: () => request('disconnect'),
    };
}
