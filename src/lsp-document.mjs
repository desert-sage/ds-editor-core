// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// One editor's document on DS's language server, `ds lsp`, with no editor in
// it. The host runs the server (node/ds-lsp.mjs) and hands the editor one
// function that carries messages to it: send(messages) answering
// {generation, results}.
//
// Before each request the document's text goes first. `generation` changes
// when the server starts again without the document, which is then opened
// anew. Positions are LSP's default UTF-16 code units.

let documents = 0;

// One server serves every page of a host, so a document's URI carries a random
// part. getRandomValues works on a plain-http page; randomUUID does not.
const pageId = (() => {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
})();

/**
 * @typedef {(messages: {method: string, params: object, request?: boolean}[])
 *   => Promise<{generation: number, results: {result?: any, error?: string}[]} | null>} LspSend
 */

/**
 * One editor's document on the server.
 *
 * @param {LspSend} send carries messages to the host's ds lsp
 * @param {{uri?: string, editor?: string}} [options] the document's URI, or
 *   else an untitled: one under `editor`'s name (ds-editor unless given)
 */
export function lspDocument(send, { uri, editor = 'ds-editor' } = {}) {
    const doc = {
        uri: uri || `untitled:${editor}/${pageId}/${++documents}.ds`,
        opened: false,
        text: null,
        version: 0,
        sent: -1,
        generation: null,
    };

    // A document's exchanges run one at a time, in order: a host's requests
    // can reach the server out of order.
    let queue = Promise.resolve();
    const exchange = (text, request) => {
        const run = queue.then(() => exchangeNow(text, request));
        queue = run.catch(() => null);
        return run;
    };

    async function exchangeNow(text, request) {
        if (text !== doc.text) {
            doc.text = text;
            doc.version++;
        }
        const version = doc.version;
        const messages = [];
        if (!doc.opened) {
            messages.push({
                method: 'textDocument/didOpen',
                params: { textDocument: { uri: doc.uri, languageId: 'ds', version, text } },
            });
        } else if (doc.sent !== version) {
            messages.push({
                method: 'textDocument/didChange',
                params: { textDocument: { uri: doc.uri, version }, contentChanges: [{ text }] },
            });
        }
        if (request) {
            messages.push(request);
        } else if (messages.length) {
            // A sync: analysed now, not once typing settles.
            messages.push({ method: 'textDocument/didSave', params: { textDocument: { uri: doc.uri } } });
        }
        if (!messages.length) {
            return null;
        }
        let r = null;
        try {
            r = await send(messages);
        } catch {
            r = null;
        }
        if (!r || !Array.isArray(r.results)) {
            doc.opened = false;
            return null;
        }
        if (doc.opened && r.generation !== doc.generation) {
            // The server started again, without this document: open it anew next time.
            doc.opened = false;
            return null;
        }
        doc.opened = true;
        doc.sent = version;
        doc.generation = r.generation;
        return request ? r.results[r.results.length - 1] || null : null;
    }

    const request = (text, method, params) =>
        exchange(text, { method, params: { textDocument: { uri: doc.uri }, ...params }, request: true });

    return {
        uri: doc.uri,
        /** @returns {boolean} whether the server holds the document */
        get opened() {
            return doc.opened;
        },
        /**
         * The server's answer to one request about the document, or null.
         *
         * @param {string} text the document's text now
         * @param {string} method an LSP request method
         * @param {object} params its parameters, but the document
         */
        ask: (text, method, params) => request(text, method, params).then(r => (r && r.result !== undefined ? r.result : null)),
        /**
         * The server's answer to one request, with its refusal: `{result}`,
         * `{error}` where the server refused, or null where none came.
         *
         * @param {string} text the document's text now
         * @param {string} method an LSP request method
         * @param {object} params its parameters, but the document
         * @returns {Promise<{result?: any, error?: string} | null>} the answer
         */
        request,
        /** @param {string} text the document's text, given to the server now */
        sync: text => exchange(text, null),
        /** Closes the document on the server, after any exchange still running. */
        close() {
            const run = queue.then(() => {
                if (!doc.opened) {
                    return null;
                }
                doc.opened = false;
                return send([{ method: 'textDocument/didClose', params: { textDocument: { uri: doc.uri } } }]).catch(
                    () => null,
                );
            });
            queue = run.catch(() => null);
            return run;
        },
    };
}
