// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The page's side of ds lsp in a worker (browser-lsp.mjs), against a stand-in
// worker that speaks lsp-worker.mjs's start and the protocol; and the worker
// bundles for a page with nothing from Node. test/browser/lsp.spec.mjs runs
// the real one in Chromium.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { startBrowserLsp } from '../src/browser-lsp.mjs';
import { LIBRARIES, libraryFiles } from '../src/lsp-files.mjs';

/** A stand-in for lsp-worker.mjs: `answer` gives each request's result, or throws for an error. */
function standIn({ answer = () => null, fail = null } = {}) {
    const made = [];
    class StandIn {
        constructor(url, options) {
            this.url = url;
            this.options = options;
            this.sent = [];
            this.terminated = false;
            made.push(this);
        }
        postMessage(data) {
            this.sent.push(data);
            const reply = msg => queueMicrotask(() => this.onmessage && this.onmessage({ data: JSON.stringify(msg) }));
            if (data && data.op === 'ds-editor-core/init') {
                reply(fail ? { 'ds-editor-core/failed': fail } : { 'ds-editor-core/ready': true });
                return;
            }
            const msg = JSON.parse(data);
            if (msg.id === undefined) {
                return;
            }
            // The server's own notification comes first, and goes nowhere.
            reply({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'x', diagnostics: [] } });
            try {
                reply({ jsonrpc: '2.0', id: msg.id, result: answer(msg) });
            } catch (err) {
                reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err.message } });
            }
        }
        terminate() {
            this.terminated = true;
        }
    }
    return { StandIn, made };
}

const OPTIONS = { worker: '/dist/lsp-worker.js', dsc: '/ds/ds_dsc.mjs', wasm: '/ds/dsc_cli.wasm', libraries: { 'house.ds': 'schema X' } };

test('the worker is started with the compiler and the libraries, and the session initialized', async () => {
    const { StandIn, made } = standIn({ answer: m => (m.method === 'initialize' ? { capabilities: {} } : 'hovered') });
    const lsp = startBrowserLsp({ ...OPTIONS, Worker: StandIn });
    const r = await lsp.exchange([
        { method: 'textDocument/didOpen', params: { textDocument: { uri: 'untitled:a' } } },
        { method: 'textDocument/hover', params: { position: { line: 0, character: 0 } }, request: true },
    ]);
    assert.deepEqual(r, { generation: 1, results: [{ result: 'hovered' }] });
    const [w] = made;
    assert.equal(w.url, '/dist/lsp-worker.js');
    assert.deepEqual(w.options, { type: 'module' });
    assert.deepEqual(w.sent[0], { op: 'ds-editor-core/init', dsc: '/ds/ds_dsc.mjs', wasm: '/ds/dsc_cli.wasm', libraries: { 'house.ds': 'schema X' } });
    const protocol = w.sent.slice(1).map(s => JSON.parse(s));
    assert.deepEqual(
        protocol.map(m => [m.jsonrpc, m.method, m.id !== undefined]),
        [
            ['2.0', 'initialize', true],
            ['2.0', 'initialized', false],
            ['2.0', 'textDocument/didOpen', false],
            ['2.0', 'textDocument/hover', true],
        ],
    );
    assert.equal(made.length, 1, 'one worker for every exchange');
    await lsp.exchange([{ method: 'textDocument/didChange', params: {} }]);
    assert.equal(made.length, 1);
    lsp.stop();
    assert.equal(w.terminated, true);
});

test("a request's error is its answer; the others are still answered", async () => {
    const { StandIn } = standIn({
        answer: m => {
            if (m.method === 'textDocument/rename') {
                throw new Error('not a name');
            }
            return m.method === 'initialize' ? {} : [m.method];
        },
    });
    const lsp = startBrowserLsp({ ...OPTIONS, Worker: StandIn });
    const r = await lsp.exchange([
        { method: 'textDocument/rename', params: {}, request: true },
        { method: 'textDocument/references', params: {}, request: true },
    ]);
    assert.deepEqual(r.results, [{ error: 'not a name' }, { result: ['textDocument/references'] }]);
    lsp.stop();
});

test('a worker that does not start is no answer, and the next exchange starts another, of a new generation', async () => {
    const { StandIn, made } = standIn({ fail: 'no dsc there' });
    const lsp = startBrowserLsp({ ...OPTIONS, Worker: StandIn });
    await assert.rejects(lsp.exchange([{ method: 'textDocument/hover', params: {}, request: true }]), /ds lsp did not start: no dsc there/);
    assert.equal(await lsp.lsp([{ method: 'textDocument/hover', params: {}, request: true }]), null);
    assert.equal(made.length, 2);
    assert.ok(made.every(w => w.terminated), 'a failed worker is ended');
});

test('a worker that fails is no answer; the next exchange starts another, of a new generation', async () => {
    const { StandIn, made } = standIn({ answer: () => ({}) });
    const lsp = startBrowserLsp({ ...OPTIONS, Worker: StandIn });
    assert.equal((await lsp.exchange([{ method: 'textDocument/hover', params: {}, request: true }])).generation, 1);
    made[0].onerror({ message: 'out of memory' });
    assert.equal(made[0].terminated, true);
    const again = await lsp.lsp([{ method: 'textDocument/hover', params: {}, request: true }]);
    assert.equal(again.generation, 2);
    assert.equal(made.length, 2);
    lsp.stop();
});

test('a request with no answer in time is no answer', async () => {
    const { StandIn } = standIn({ answer: () => ({}) });
    const lsp = startBrowserLsp({ ...OPTIONS, Worker: StandIn, timeoutMs: 50 });
    await lsp.exchange([]);
    // From now on the stand-in answers nothing.
    const original = StandIn.prototype.postMessage;
    StandIn.prototype.postMessage = function () {};
    try {
        await assert.rejects(lsp.exchange([{ method: 'textDocument/hover', params: {}, request: true }]), /did not answer textDocument\/hover within 50 ms/);
    } finally {
        StandIn.prototype.postMessage = original;
        lsp.stop();
    }
});

test("the worker's file set: each library under /ds-libraries, by a .ds name alone", () => {
    assert.equal(LIBRARIES, '/ds-libraries');
    assert.deepEqual([...libraryFiles({ 'house.ds': 'a', 'garden.ds': 'b' })], [
        ['/ds-libraries/house.ds', 'a'],
        ['/ds-libraries/garden.ds', 'b'],
    ]);
    assert.equal(libraryFiles(undefined).size, 0);
    for (const name of ['../x.ds', 'x.txt', 'a/b.ds', '']) {
        assert.throws(() => libraryFiles({ [name]: '' }), /a library is a \.ds file name/, name);
    }
});

test('the lsp worker bundles for a page, with nothing from Node', async () => {
    const r = await build({
        entryPoints: ['src/lsp-worker.mjs'],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        write: false,
        metafile: true,
        logLevel: 'silent',
    });
    const inputs = Object.keys(r.metafile.inputs);
    assert.ok(inputs.some(p => p.includes('@ds-lang/tools/lib/lsp/session.js')), 'the language server');
    assert.ok(inputs.some(p => p.includes('@ds-lang/ds/lib/browser.js')), 'the browser binding');
    assert.deepEqual(inputs.filter(p => p.startsWith('node:') || p.includes('/lsp/server.js') || p.includes('/lsp/ports.js')), []);
});
