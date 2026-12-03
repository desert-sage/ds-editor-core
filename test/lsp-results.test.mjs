// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// lsp-results.mjs on its own: semantic tokens decoded against the legend,
// symbols in either of LSP's shapes, references and renames kept to the
// document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentSymbols, localRanges, localRename, SEMANTIC_LEGEND, semanticTokens } from '../src/lsp-results.mjs';

const URI = 'untitled:ds-editor/x/1.ds';
const OTHER = 'file:///lib/house.ds';
const range = (line, from, to) => ({ start: { line, character: from }, end: { line, character: to } });

test('semantic tokens: relative groups made absolute, types and modifiers by name', () => {
    // `use` at 0:0, `default` at 0:4; `Temp` at 2:7, a struct declared.
    const data = [0, 0, 3, 7, 0, 0, 4, 7, 7, 0, 2, 7, 4, 2, 1];
    assert.deepEqual(semanticTokens({ data }), [
        { line: 0, character: 0, length: 3, type: 'keyword', modifiers: [] },
        { line: 0, character: 4, length: 7, type: 'keyword', modifiers: [] },
        { line: 2, character: 7, length: 4, type: 'struct', modifiers: ['declaration'] },
    ]);
    assert.deepEqual(semanticTokens({ data: [0, 0, 1, 11, 0b100101] })[0].modifiers, ['declaration', 'defaultLibrary', 'constant']);
    assert.deepEqual(semanticTokens(null), []);
    assert.equal(SEMANTIC_LEGEND.tokenTypes.length, 12);
});

test('symbols: DocumentSymbols as given, SymbolInformation in this document only', () => {
    const doc = [{ name: 'Temp', kind: 23, range: range(2, 0, 30), selectionRange: range(2, 7, 11), children: [{ name: 'c', kind: 8, range: range(4, 4, 9) }] }];
    assert.deepEqual(documentSymbols(doc, URI), [
        {
            name: 'Temp',
            detail: '',
            kind: 23,
            range: range(2, 0, 30),
            selectionRange: range(2, 7, 11),
            children: [{ name: 'c', detail: '', kind: 8, range: range(4, 4, 9), selectionRange: range(4, 4, 9), children: [] }],
        },
    ]);
    const flat = [
        { name: 'warm', kind: 12, location: { uri: URI, range: range(7, 0, 9) }, containerName: '' },
        { name: 'House', kind: 23, location: { uri: OTHER, range: range(0, 0, 5) } },
    ];
    assert.deepEqual(
        documentSymbols(flat, URI).map(s => s.name),
        ['warm'],
    );
    assert.deepEqual(documentSymbols(null, URI), []);
});

test('references: the ranges in this document, Locations and LocationLinks', () => {
    const answer = [
        { uri: URI, range: range(2, 7, 11) },
        { uri: OTHER, range: range(1, 0, 4) },
        { targetUri: URI, targetRange: range(8, 0, 20), targetSelectionRange: range(8, 4, 8) },
    ];
    assert.deepEqual(localRanges(answer, URI), [range(2, 7, 11), range(8, 4, 8)]);
    assert.deepEqual(localRanges({ uri: URI, range: range(1, 1, 2) }, URI), [range(1, 1, 2)]);
    assert.deepEqual(localRanges(null, URI), []);
});

test("a rename: this document's edits, or refused whole where it reaches past it", () => {
    const here = [{ range: range(2, 7, 11), newText: 'Heat' }];
    assert.deepEqual(localRename({ changes: { [URI]: here } }, URI), { edits: here });
    assert.deepEqual(localRename({ documentChanges: [{ textDocument: { uri: URI, version: 3 }, edits: here }] }, URI), { edits: here });
    assert.match(localRename({ changes: { [URI]: here, [OTHER]: here } }, URI).error, /also edits file:\/\/\/lib\/house\.ds/);
    assert.match(localRename({ documentChanges: [{ kind: 'rename', oldUri: URI, newUri: OTHER }] }, URI).error, /creates, renames or deletes/);
    assert.equal(localRename(null, URI).error, 'nothing to rename here');
});
