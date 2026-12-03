// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// DS's debugger, `ds dap` from @ds-lang/tools, for a host that runs Node: one
// process per debugging session, to which the host's endpoint passes the
// editor's requests. An answer is a request's response with its events.
//
// ds dap answers one request at a time, in order, and writes a request's
// events before and after its response, all before it reads the next request.
// Each request is followed by END, a request ds dap does not know: its refusal
// comes after every event of the first, and changes nothing.
//
// ds dap opens any file `launch` and `ds/loadRecording` name. Those two are
// the host's (launch, loadRecording), on files the host chose; a page sends
// DAP_COMMANDS only, with a breakpoint's or target's source path made the
// launched source's.
//
// A host that debugs its live engine launches on the recording so far and
// gives `liveTrace`, which writes the newer recording and names it; the page's
// CATCH_UP request (dap-session.mjs) is answered by replaying that file.
import { spawn } from 'node:child_process';
import { dsEntry } from './ds-lsp.mjs';
import { CATCH_UP } from '../dap-session.mjs';

export { CATCH_UP };

/** The requests a page may send: every DAP and ds/ request of ds dap's but those that name files. */
export const DAP_COMMANDS = Object.freeze([
    'configurationDone',
    'restart',
    'disconnect',
    'setBreakpoints',
    'setFunctionBreakpoints',
    'setExceptionBreakpoints',
    'threads',
    'stackTrace',
    'scopes',
    'variables',
    'evaluate',
    'next',
    'stepBack',
    'stepIn',
    'stepOut',
    'stepInTargets',
    'gotoTargets',
    'goto',
    'continue',
    'reverseContinue',
    'pause',
    'ds/stepGranularity',
    'ds/setFactBreakpoints',
    'ds/setCacheBreakpoints',
    'ds/streamEvents',
    'ds/advanceClock',
    'ds/getWorkingMemory',
    'ds/diffWorkingMemory',
    'ds/getFactLineage',
    'ds/getActivationPath',
    'ds/getJustifiers',
    'ds/getReteNetwork',
    'ds/getMatchTrace',
    'ds/getRefractedActivations',
    'ds/getTimerAgenda',
    'ds/assertFact',
    'ds/retractFact',
    'ds/answerCall',
    'ds/installMock',
    'ds/removeMock',
    'ds/timelines',
    'ds/switchTimeline',
    'ds/dropTimeline',
]);

const PAGE = new Set([...DAP_COMMANDS, CATCH_UP]);

/** A request ds dap does not know: its refusal closes the request before it. */
const END = 'ds-editor-core/end';

/**
 * Whether a page's request is one it may send.
 *
 * @param {unknown} request the request: {command, arguments}
 * @returns {boolean} whether its command is one of DAP_COMMANDS, or CATCH_UP
 */
export function allowedDap(request) {
    return !!request && typeof request === 'object' && PAGE.has(/** @type {any} */ (request).command);
}

/**
 * @typedef {{success: boolean, message?: string, body?: any}} DapResponse
 * @typedef {{event: string, body?: any}} DapEvent
 * @typedef {{generation: number, response: DapResponse, events: DapEvent[]}} DapAnswer
 */

/**
 * One debugging session's `ds dap`, started by its launch.
 *
 * @param {object} [options] where the libraries are, where its lines go, and how long a request may take
 * @param {string[]} [options.searchPath] library directories, each a -L
 * @param {(text: string) => void} [options.log] the process's stderr, and its failures
 * @param {string | null} [options.entry] the ds script, dsEntry() unless given
 * @param {number} [options.timeoutMs] how long one request may run (a continue runs until it stops), 60 s unless given
 * @param {(() => Promise<string> | string) | null} [options.liveTrace] for a session on a live engine: writes its recording so far and gives the path; throws, with a reason, where it cannot (the recording ended)
 */
export function createDap({ searchPath = [], log = () => {}, entry = dsEntry(), timeoutMs = 60000, liveTrace = null } = {}) {
    let child = null;
    let generation = 0;
    let seq = 1;
    let input = Buffer.alloc(0);
    /** The request being answered: its seq, END's, what came, and how to finish. */
    let current = null;
    /** The launched files: a breakpoint's source path is made this one's. */
    let source = null;
    let initialized = null;
    // One request at a time, in order: ds dap answers them so, and an answer
    // is everything up to the next request's.
    let queue = Promise.resolve();

    function finish(err, answer) {
        const c = current;
        if (!c) {
            return;
        }
        current = null;
        clearTimeout(c.timer);
        if (err) {
            c.reject(err);
        } else {
            c.resolve(answer);
        }
    }

    function fail(reason) {
        finish(new Error(reason));
        child = null;
        input = Buffer.alloc(0);
        initialized = null;
    }

    function write(msg) {
        const body = Buffer.from(JSON.stringify(msg), 'utf8');
        child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
        child.stdin.write(body);
    }

    function onMessage(msg) {
        const c = current;
        if (!c) {
            log(`ds dap: a ${msg.type} outside a request`);
            return;
        }
        if (msg.type === 'event') {
            c.events.push(msg.body === undefined ? { event: msg.event } : { event: msg.event, body: msg.body });
        } else if (msg.type === 'response' && msg.request_seq === c.seq) {
            c.response = { success: !!msg.success };
            if (msg.message !== undefined) {
                c.response.message = msg.message;
            }
            if (msg.body !== undefined) {
                c.response.body = msg.body;
            }
        } else if (msg.type === 'response' && msg.request_seq === c.end) {
            finish(null, { generation, response: c.response || { success: false, message: 'no response' }, events: c.events });
        }
    }

    // DAP's base protocol frames messages as LSP's does: Content-Length.
    function onData(chunk) {
        input = Buffer.concat([input, chunk]);
        for (;;) {
            const end = input.indexOf('\r\n\r\n');
            if (end < 0) {
                return;
            }
            const length = /Content-Length:\s*(\d+)/i.exec(input.subarray(0, end).toString('ascii'));
            if (!length) {
                log('ds dap: a message with no Content-Length');
                child.kill();
                return;
            }
            const start = end + 4;
            const size = Number(length[1]);
            if (input.length < start + size) {
                return;
            }
            const body = input.subarray(start, start + size).toString('utf8');
            input = input.subarray(start + size);
            let msg;
            try {
                msg = JSON.parse(body);
            } catch {
                log('ds dap: a message that is not JSON');
                continue;
            }
            if (msg && typeof msg === 'object') {
                onMessage(msg);
            }
        }
    }

    function start() {
        if (!entry) {
            throw new Error('@ds-lang/tools is not installed');
        }
        generation++;
        const args = [entry, 'dap', ...searchPath.flatMap(dir => ['-L', dir])];
        const proc = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        child = proc;
        proc.stdout.on('data', onData);
        proc.stderr.on('data', d => log(String(d).trim()));
        proc.on('error', err => {
            if (child === proc) {
                fail(`ds dap: ${err.message}`);
            }
        });
        proc.on('exit', code => {
            if (child === proc) {
                // A disconnect is answered, then ds dap exits: that ends its request.
                const c = current;
                if (c && c.command === 'disconnect' && c.response) {
                    finish(null, { generation, response: c.response, events: c.events });
                }
                fail(`ds dap exited with ${code}`);
            }
        });
        proc.stdin.on('error', () => {
            // the exit says why
        });
    }

    /** Sends one request and END, and answers with what came up to END's refusal. */
    function requestNow(command, args) {
        if (!child) {
            start();
        }
        return new Promise((resolve, reject) => {
            const s = seq++;
            const e = seq++;
            current = {
                command,
                seq: s,
                end: e,
                events: [],
                response: null,
                resolve,
                reject,
                timer: setTimeout(() => {
                    // ds dap answers each request whole: one that runs past the
                    // limit cannot be cut short, so the session ends with it.
                    const proc = child;
                    fail(`ds dap did not answer ${command} within ${timeoutMs} ms; the session is ended`);
                    if (proc) {
                        proc.kill();
                    }
                }, timeoutMs),
            };
            write({ seq: s, type: 'request', command, ...(args === undefined ? {} : { arguments: args }) });
            if (command !== 'disconnect') {
                write({ seq: e, type: 'request', command: END });
            }
        });
    }

    const request = (command, args) => {
        const run = queue.then(() => requestNow(command, args));
        queue = run.catch(() => null);
        return run;
    };

    // A page names no file: the source it gives is the launched one.
    const sourced = (command, args) => {
        if ((command === 'setBreakpoints' || command === 'gotoTargets') && args && typeof args === 'object' && source) {
            return { ...args, source: { ...(args.source || {}), path: source } };
        }
        return args;
    };

    return {
        /** @returns {number} the process's generation: it changes each time ds dap starts again, and its session with it */
        get generation() {
            return generation;
        },

        /**
         * Opens the session on the host's own files: `initialize`, the first
         * time, then `launch`. The page sends its breakpoints and
         * `configurationDone` after.
         *
         * @param {{trace?: string, program: string, source?: string, events?: string[]}} files the trace, program and source, paths the host chose
         * @returns {Promise<{generation: number, capabilities: any, response: DapResponse, events: DapEvent[]}>} the launch's answer, and ds dap's capabilities
         */
        async launch({ trace, program, source: ds, events } = /** @type {any} */ ({})) {
            // `initialized` comes with initialize's answer, the first time.
            let first = [];
            if (!initialized) {
                const init = await request('initialize', { clientID: 'ds-editor-core', adapterID: 'ds', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' });
                if (!init.response.success) {
                    return { ...init, capabilities: null };
                }
                initialized = init;
                first = init.events;
            }
            source = ds || null;
            const args = { program };
            if (trace) {
                args.trace = trace;
            }
            if (ds) {
                args.source = ds;
            }
            if (events) {
                args.events = events;
            }
            const answer = await request('launch', args);
            return { ...answer, events: [...first, ...answer.events], capabilities: initialized.response.body };
        },

        /**
         * Replays a newer recording in the session, from its start
         * (`ds/loadRecording`), on a file the host chose.
         *
         * @param {string} trace the recording's path
         * @returns {Promise<DapAnswer>} the answer
         */
        loadRecording: trace => request('ds/loadRecording', { path: trace }),

        /**
         * A page's request: one of DAP_COMMANDS, answered with ds dap's
         * response and its events; or CATCH_UP, which replays liveTrace's
         * file. Any other is refused without reaching ds dap.
         *
         * @param {string} command the request's command
         * @param {any} [args] its arguments
         * @returns {Promise<DapAnswer>} the answer
         */
        async exchange(command, args) {
            if (!PAGE.has(command)) {
                return { generation, response: { success: false, message: `${command} is not a request the editor sends` }, events: [] };
            }
            if (!child) {
                return { generation, response: { success: false, message: 'no debugging session: the host launches one first' }, events: [] };
            }
            if (command === CATCH_UP) {
                if (!liveTrace) {
                    return { generation, response: { success: false, message: 'this session debugs a saved recording: there is no live engine to catch up with' }, events: [] };
                }
                let trace;
                try {
                    trace = await liveTrace();
                } catch (err) {
                    return { generation, response: { success: false, message: String((err && err.message) || err) }, events: [] };
                }
                return request('ds/loadRecording', { path: trace });
            }
            return request(command, sourced(command, args));
        },

        /** Ends the session: `disconnect`, or the process killed where it does not answer. */
        async stop() {
            if (!child) {
                return;
            }
            const proc = child;
            try {
                await Promise.race([request('disconnect'), new Promise(r => setTimeout(r, 2000))]);
            } catch {
                // ended either way
            }
            if (child === proc) {
                fail('stopped');
                proc.kill();
            }
        },
    };
}
