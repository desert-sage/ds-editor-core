// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// node/ds-lsp.mjs over the real `ds lsp` from @ds-lang/tools, with the test
// library on its search path: it starts on the first exchange, answers
// completion and hover about a ruleset importing the library, the outline,
// semantic tokens, references and rename of an untitled document, and a
// host's allow-list refuses what reaches past the document.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowed, createLsp, dsEntry } from '../src/node/ds-lsp.mjs';
import { documentSymbols, localRanges, localRename, semanticTokens } from '../src/lsp-results.mjs';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const lines = [];
const lsp = createLsp({ searchPath: [fixtures], log: t => lines.push(t) });
after(() => lsp.stop());

const URI = 'untitled:test/kitchen.ds';
// ds lsp completes and hovers the schemas the document declares, not those of
// an imported library, so the schema is declared here.
const LOCAL =
    'use default\n\nschema Temp scope logical:\n    "A room\'s temperature."\n    room: String key "the room"\n' +
    '    c: Float mutable "degrees Celsius"\n\nrule warm:\n    Temp t where t.c > 20.0\n->\n    log info "{t.room} is warm"\n';
const at = (line, character) => ({ textDocument: { uri: URI }, position: { line, character } });

test('@ds-lang/tools provides the ds script', () => {
    assert.ok(dsEntry(), 'dsEntry found @ds-lang/tools');
});

test("completion of a binding's slots, and hover on a schema the document declares", { timeout: 60000 }, async () => {
    const r = await lsp.exchange([
        { method: 'textDocument/didOpen', params: { textDocument: { uri: URI, languageId: 'ds', version: 1, text: LOCAL } } },
        { method: 'textDocument/didSave', params: { textDocument: { uri: URI } } },
        // After `t.` in `t.c` on line 9 (0-based 8): Temp's slots.
        { method: 'textDocument/completion', params: at(8, 20), request: true },
        // On `Temp` in the pattern.
        { method: 'textDocument/hover', params: at(8, 5), request: true },
    ]);
    assert.equal(r.generation, 1);
    assert.equal(r.results.length, 2, JSON.stringify(r) + lines.join('\n'));
    const [completion, hover] = r.results;
    assert.equal(completion.error, undefined, completion.error);
    const items = Array.isArray(completion.result) ? completion.result : completion.result.items;
    assert.deepEqual(items.map(i => i.label).sort(), ['c', 'room'], JSON.stringify(items));
    assert.equal(hover.error, undefined, hover.error);
    assert.ok(hover.result, 'a hover on Temp');
    const value = typeof hover.result.contents === 'string' ? hover.result.contents : hover.result.contents.value;
    assert.match(value, /Temp/);
});

test("the outline, semantic tokens, references and rename of an untitled document", { timeout: 60000 }, async () => {
    const r = await lsp.exchange([
        { method: 'textDocument/didSave', params: { textDocument: { uri: URI } } },
        { method: 'textDocument/documentSymbol', params: { textDocument: { uri: URI } }, request: true },
        { method: 'textDocument/semanticTokens/full', params: { textDocument: { uri: URI } }, request: true },
        // On `Temp` in the pattern.
        { method: 'textDocument/references', params: { ...at(8, 5), context: { includeDeclaration: true } }, request: true },
        { method: 'textDocument/rename', params: { ...at(8, 5), newName: 'Heat' }, request: true },
        // On `rule`, a reserved word.
        { method: 'textDocument/rename', params: { ...at(7, 1), newName: 'Heat' }, request: true },
    ]);
    const [symbols, tokens, refs, rename, refused] = r.results;
    const outline = documentSymbols(symbols.result, URI);
    assert.deepEqual(
        outline.map(s => [s.name, s.kind, s.children.map(c => c.name)]),
        [
            ['Temp', 23, ['room', 'c']],
            ['warm', 12, []],
        ],
    );
    const decoded = semanticTokens(tokens.result);
    assert.ok(decoded.length > 10, 'the document is coloured');
    const word = t => LOCAL.split('\n')[t.line].slice(t.character, t.character + t.length);
    assert.deepEqual(
        decoded.filter(t => word(t) === 'Temp').map(t => [t.line, t.type, t.modifiers.includes('declaration')]),
        [
            [2, 'struct', true],
            [8, 'struct', false],
        ],
    );
    assert.ok(decoded.some(t => word(t) === 'rule' && t.type === 'keyword'));
    const sites = { start: { line: 2, character: 7 }, end: { line: 2, character: 11 } };
    assert.deepEqual(localRanges(refs.result, URI), [sites, { start: { line: 8, character: 4 }, end: { line: 8, character: 8 } }]);
    const edits = localRename(rename.result, URI);
    assert.deepEqual(
        edits.edits.map(e => [e.range.start.line, e.newText]),
        [
            [2, 'Heat'],
            [8, 'Heat'],
        ],
    );
    assert.ok(refused.error || refused.result === null, `a reserved word is not renamed: ${JSON.stringify(refused)}`);
});

test('the allow-list: the document and its requests, nothing past them', () => {
    assert.equal(allowed([{ method: 'textDocument/hover' }]), true);
    assert.equal(allowed([{ method: 'textDocument/rename' }, { method: 'textDocument/references' }]), true);
    assert.equal(allowed([{ method: 'textDocument/documentSymbol' }, { method: 'textDocument/semanticTokens/full' }]), true);
    assert.equal(allowed([{ method: 'workspace/symbol' }]), false);
    assert.equal(allowed([]), false);
    assert.equal(allowed('textDocument/hover'), false);
});
