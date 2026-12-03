// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The editor's document on the server (lsp-document.mjs) against a host
// that records what it is sent: opened with the first exchange, changed only
// when the text is, opened anew after the server starts again or the host
// fails, and closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lspDocument } from '../src/lsp-document.mjs';
import { LSP_METHODS } from '../src/lsp-methods.mjs';

/** A host that records each batch and answers with a scripted generation. */
function host() {
    const batches = [];
    const h = {
        batches,
        generation: 1,
        down: false,
        send: async messages => {
            batches.push(messages.map(m => m.method));
            if (h.down) {
                throw new Error('down');
            }
            return { generation: h.generation, results: messages.filter(m => m.request).map(m => ({ result: `answer to ${m.method}` })) };
        },
    };
    return h;
}

test('the first request opens the document; the same text sends only the request', async () => {
    const h = host();
    const doc = lspDocument(h.send, { uri: 'untitled:t.ds' });
    assert.equal(await doc.ask('a', 'textDocument/hover', { position: { line: 0, character: 0 } }), 'answer to textDocument/hover');
    assert.equal(await doc.ask('a', 'textDocument/completion', {}), 'answer to textDocument/completion');
    assert.deepEqual(h.batches, [['textDocument/didOpen', 'textDocument/hover'], ['textDocument/completion']]);
    assert.equal(doc.opened, true);
});

test("request gives the server's refusal, which ask gives as null", async () => {
    const send = async messages => ({
        generation: 1,
        results: messages.filter(m => m.request).map(() => ({ error: 'a reserved word is not renamed' })),
    });
    const doc = lspDocument(send, { uri: 'untitled:t.ds' });
    assert.deepEqual(await doc.request('rule r:', 'textDocument/rename', { newName: 'x' }), { error: 'a reserved word is not renamed' });
    assert.equal(await doc.ask('rule r:', 'textDocument/rename', { newName: 'x' }), null);
    const down = lspDocument(async () => null, { uri: 'untitled:u.ds' });
    assert.equal(await down.request('a', 'textDocument/hover', {}), null, 'no answer at all');
});

test('a change sends didChange; a sync sends didSave; nothing new sends nothing', async () => {
    const h = host();
    const doc = lspDocument(h.send);
    await doc.sync('a');
    await doc.sync('a');
    await doc.sync('b');
    await doc.ask('b', 'textDocument/definition', {});
    assert.deepEqual(h.batches, [
        ['textDocument/didOpen', 'textDocument/didSave'],
        ['textDocument/didChange', 'textDocument/didSave'],
        ['textDocument/definition'],
    ]);
});

test('a new generation, or a host that fails, opens the document anew', async () => {
    const h = host();
    const doc = lspDocument(h.send);
    await doc.sync('a');
    h.generation = 2;
    assert.equal(await doc.ask('a', 'textDocument/hover', {}), null);
    assert.equal(doc.opened, false);
    await doc.ask('a', 'textDocument/hover', {});
    h.down = true;
    assert.equal(await doc.ask('a', 'textDocument/hover', {}), null);
    h.down = false;
    await doc.ask('a', 'textDocument/hover', {});
    assert.deepEqual(h.batches, [
        ['textDocument/didOpen', 'textDocument/didSave'],
        ['textDocument/hover'],
        ['textDocument/didOpen', 'textDocument/hover'],
        ['textDocument/hover'],
        ['textDocument/didOpen', 'textDocument/hover'],
    ]);
});

test('exchanges run one at a time, in order: two at once open the document once', async () => {
    const h = host();
    const slow = h.send;
    // The first answer comes after the second request is made.
    h.send = async messages => {
        await new Promise(r => setTimeout(r, messages.some(m => m.method === 'textDocument/hover') ? 30 : 0));
        return slow(messages);
    };
    const doc = lspDocument(h.send);
    const [a, b] = await Promise.all([
        doc.ask('a', 'textDocument/hover', {}),
        doc.ask('b', 'textDocument/completion', {}),
    ]);
    assert.equal(a, 'answer to textDocument/hover');
    assert.equal(b, 'answer to textDocument/completion');
    assert.deepEqual(h.batches, [
        ['textDocument/didOpen', 'textDocument/hover'],
        ['textDocument/didChange', 'textDocument/completion'],
    ]);
});

test('close waits for an exchange still running, so the server never keeps a closed document', async () => {
    const h = host();
    const slow = h.send;
    h.send = async messages => {
        await new Promise(r => setTimeout(r, 20));
        return slow(messages);
    };
    const doc = lspDocument(h.send);
    const opening = doc.sync('a');
    await doc.close();
    await opening;
    assert.deepEqual(h.batches, [['textDocument/didOpen', 'textDocument/didSave'], ['textDocument/didClose']]);
});

test('a default URI is unique beyond the page: a random part, then a counter', () => {
    const a = lspDocument(host().send).uri;
    const b = lspDocument(host().send).uri;
    assert.match(a, /^untitled:ds-editor\/[0-9a-f]{16}\/\d+\.ds$/);
    assert.notEqual(a, b);
    // One page shares its random part; another page draws its own.
    assert.equal(a.split('/')[1], b.split('/')[1]);
});

test('close sends didClose once; every method sent is one the server allows', async () => {
    const h = host();
    const doc = lspDocument(h.send);
    await doc.sync('a');
    await doc.close();
    await doc.close();
    assert.deepEqual(h.batches.at(-1), ['textDocument/didClose']);
    assert.equal(h.batches.filter(b => b.includes('textDocument/didClose')).length, 1);
    for (const m of h.batches.flat()) {
        assert.ok(LSP_METHODS.includes(m), m);
    }
});
