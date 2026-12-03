// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// ds lsp in the page, for a host that runs none: the page's side of
// lsp-worker.mjs. It answers as node/ds-lsp.mjs's exchange does, and a kit
// takes it as its `lsp`:
//
//   const ds = startBrowserLsp({ worker, dsc, wasm, libraries });
//   createEditor({ ..., lsp: ds.lsp });
//
// The worker starts with the first messages, and again after it fails, with a
// new `generation`.

const TIMEOUT_MS = 30000;

/**
 * @typedef {object} BrowserLsp
 * @property {(messages: {method: string, params: object, request?: boolean}[]) => Promise<{generation: number, results: {result?: any, error?: string}[]}>} exchange
 *   the editor's messages, in order: notifications passed on, requests answered; rejects when the worker fails
 * @property {(messages: object[]) => Promise<{generation: number, results: object[]} | null>} lsp
 *   exchange, with no answer (null) for a failure, as the kits take it
 * @property {() => void} stop ends the worker
 */

/**
 * Starts ds lsp in a worker, on the wasm dsc and the host's libraries.
 *
 * @param {object} options where the worker and the compiler are, and the libraries
 * @param {string | URL} options.worker URL of lsp-worker.js (dist/) or lsp-worker.mjs (src/, bundled)
 * @param {string} options.dsc URL of @ds-lang/ds's build/ds_dsc/ds_dsc.mjs
 * @param {string} options.wasm URL of @ds-lang/ds's build/ds_dsc/dsc_cli.wasm
 * @param {Record<string, string>} [options.libraries] the host's library files, {name.ds: text}
 * @param {number} [options.timeoutMs] how long a request waits for its answer
 * @param {typeof Worker} [options.Worker] the Worker class, for a test's stand-in
 * @returns {BrowserLsp} the language server
 */
export function startBrowserLsp({ worker, dsc, wasm, libraries = {}, timeoutMs = TIMEOUT_MS, Worker: W = globalThis.Worker }) {
    let w = null;
    let ready = null;
    let generation = 0;
    let nextId = 1;
    const waiting = new Map();

    function fail(reason) {
        for (const p of waiting.values()) {
            clearTimeout(p.timer);
            p.reject(new Error(reason));
        }
        waiting.clear();
        if (w) {
            w.terminate();
        }
        w = null;
        ready = null;
    }

    const post = msg => w.postMessage(JSON.stringify({ jsonrpc: '2.0', ...msg }));

    function request(method, params) {
        return new Promise((resolve, reject) => {
            const id = nextId++;
            const timer = setTimeout(() => {
                waiting.delete(id);
                reject(new Error(`ds lsp did not answer ${method} within ${timeoutMs} ms`));
            }, timeoutMs);
            waiting.set(id, { resolve, reject, timer });
            post({ id, method, params });
        });
    }

    function start() {
        generation++;
        const me = new W(worker, { type: 'module' });
        w = me;
        const up = new Promise((resolve, reject) => {
            me.onmessage = ({ data }) => {
                let msg;
                try {
                    msg = typeof data === 'string' ? JSON.parse(data) : data;
                } catch {
                    return;
                }
                if (!msg || typeof msg !== 'object') {
                    return;
                }
                if (msg['ds-editor-core/ready']) {
                    resolve();
                    return;
                }
                if (msg['ds-editor-core/failed']) {
                    reject(new Error(`ds lsp did not start: ${msg['ds-editor-core/failed']}`));
                    return;
                }
                // An answer to a request. The server's own notifications are
                // dropped: the compiler worker gives the diagnostics.
                const p = msg.id !== undefined && msg.method === undefined ? waiting.get(msg.id) : undefined;
                if (p) {
                    waiting.delete(msg.id);
                    clearTimeout(p.timer);
                    p.resolve(msg);
                }
            };
            me.onerror = e => {
                const reason = `the lsp worker failed: ${(e && e.message) || e}`;
                if (w === me) {
                    fail(reason);
                }
                reject(new Error(reason));
            };
            me.postMessage({ op: 'ds-editor-core/init', dsc: String(dsc), wasm: String(wasm), libraries });
        });
        return up
            .then(() => request('initialize', { processId: null, rootUri: null, capabilities: {} }))
            .then(msg => {
                if (msg.error) {
                    throw new Error(`ds lsp refused initialize: ${msg.error.message}`);
                }
                post({ method: 'initialized', params: {} });
            })
            .catch(err => {
                if (w === me) {
                    fail(err.message);
                }
                throw err;
            });
    }

    async function exchange(messages) {
        if (!ready) {
            const starting = start();
            ready = starting;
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
                post({ method: m.method, params: m.params });
                continue;
            }
            const msg = await request(m.method, m.params);
            results.push(msg.error ? { error: msg.error.message } : { result: msg.result === undefined ? null : msg.result });
        }
        return { generation, results };
    }

    return {
        exchange,
        lsp: messages => exchange(messages).catch(() => null),
        stop() {
            if (w) {
                fail('stopped');
            }
        },
    };
}
