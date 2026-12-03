// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// DS's language server for a host that runs Node: `ds lsp` from
// @ds-lang/tools, one process started on first use, to which the host's
// endpoint passes the editor's messages. The editor's documents are untitled:
// URIs, so an import resolves through the -L directories alone.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LSP_METHODS } from '../lsp-methods.mjs';

export const METHODS = new Set(LSP_METHODS);
const TIMEOUT_MS = 10000;

/** @returns {string | null} the `ds` command's script in @ds-lang/tools, or null where it isn't installed */
export function dsEntry() {
    try {
        return path.join(path.dirname(fileURLToPath(import.meta.resolve('@ds-lang/tools'))), 'cli', 'main.js');
    } catch {
        return null;
    }
}

/**
 * A language server, started on the first exchange.
 *
 * @param {object} [options] where the libraries are, and where its lines go
 * @param {string[]} [options.searchPath] library directories, each a -L
 * @param {(text: string) => void} [options.log] the server's stderr, and its failures
 * @param {string | null} [options.entry] the ds script, dsEntry() unless given
 */
export function createLsp({ searchPath = [], log = () => {}, entry = dsEntry() } = {}) {
    let child = null;
    let ready = null;
    let generation = 0;
    let nextId = 1;
    let input = Buffer.alloc(0);
    const waiting = new Map();

    function fail(reason) {
        for (const w of waiting.values()) {
            clearTimeout(w.timer);
            w.reject(new Error(reason));
        }
        waiting.clear();
        child = null;
        ready = null;
        input = Buffer.alloc(0);
    }

    function send(msg) {
        const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
        child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
        child.stdin.write(body);
    }

    function request(method, params) {
        return new Promise((resolve, reject) => {
            const id = nextId++;
            const timer = setTimeout(() => {
                waiting.delete(id);
                reject(new Error(`ds lsp did not answer ${method} within ${TIMEOUT_MS} ms`));
            }, TIMEOUT_MS);
            waiting.set(id, { resolve, reject, timer });
            send({ id, method, params });
        });
    }

    // Content-Length framed JSON-RPC. The server's notifications are dropped:
    // the compiler worker gives the diagnostics.
    function onData(chunk) {
        input = Buffer.concat([input, chunk]);
        for (;;) {
            const end = input.indexOf('\r\n\r\n');
            if (end < 0) {
                return;
            }
            const length = /Content-Length:\s*(\d+)/i.exec(input.subarray(0, end).toString('ascii'));
            if (!length) {
                log('ds lsp: a message with no Content-Length');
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
                log('ds lsp: a message that is not JSON');
                continue;
            }
            const w = msg && msg.id !== undefined && msg.method === undefined ? waiting.get(msg.id) : undefined;
            if (!w) {
                continue;
            }
            waiting.delete(msg.id);
            clearTimeout(w.timer);
            w.resolve(msg);
        }
    }

    function start() {
        if (!entry) {
            return Promise.reject(new Error('@ds-lang/tools is not installed'));
        }
        generation++;
        const args = [entry, 'lsp', ...searchPath.flatMap(dir => ['-L', dir])];
        const proc = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        child = proc;
        proc.stdout.on('data', onData);
        proc.stderr.on('data', d => log(String(d).trim()));
        proc.on('error', err => {
            if (child === proc) {
                fail(`ds lsp: ${err.message}`);
            }
        });
        proc.on('exit', code => {
            if (child === proc) {
                fail(`ds lsp exited with ${code}`);
            }
        });
        proc.stdin.on('error', () => {
            // the exit says why
        });
        return request('initialize', { processId: process.pid, rootUri: null, capabilities: {} })
            .then(msg => {
                if (msg.error) {
                    throw new Error(`ds lsp refused initialize: ${msg.error.message}`);
                }
                send({ method: 'initialized', params: {} });
            })
            .catch(err => {
                // A server that did not start properly is not left running.
                if (child === proc) {
                    fail(err.message);
                    proc.kill();
                }
                throw err;
            });
    }

    return {
        METHODS,

        /**
         * The editor's messages, in order: notifications passed on, requests
         * answered. `generation` changes when the server starts again, and
         * with it the documents it holds, which the editor then opens anew.
         * A host refuses any method outside METHODS before it calls this.
         *
         * @param {{method: string, params: object, request?: boolean}[]} messages the messages
         * @returns {Promise<{generation: number, results: {result?: any, error?: string}[]}>} the answers
         */
        async exchange(messages) {
            if (!ready) {
                const starting = start();
                ready = starting;
                // A start that failed is tried again by the next exchange.
                starting.catch(() => {
                    if (ready === starting) {
                        ready = null;
                    }
                });
            }
            await ready;
            const results = [];
            for (const m of messages) {
                if (!m.request) {
                    send({ method: m.method, params: m.params });
                    continue;
                }
                const msg = await request(m.method, m.params);
                results.push(msg.error ? { error: msg.error.message } : { result: msg.result === undefined ? null : msg.result });
            }
            return { generation, results };
        },

        stop() {
            if (child) {
                const proc = child;
                fail('stopped');
                proc.kill();
            }
        },
    };
}

/**
 * Whether a body is a list of messages the editor may send.
 *
 * @param {unknown} messages the request's messages
 * @returns {boolean} whether each is one of METHODS
 */
export function allowed(messages) {
    return Array.isArray(messages) && messages.length > 0 && messages.every(m => m && METHODS.has(m.method));
}
