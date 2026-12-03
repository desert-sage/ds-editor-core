// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The core holds no editor: bundled, nothing of CodeMirror's, Lezer's or
// Monaco's is in it. And its diagnostics and lsp document, which each editor
// kit places for itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import * as core from '../src/index.mjs';

const EDITOR = /node_modules\/(@codemirror|codemirror|@lezer|crelt|style-mod|w3c-keyname|monaco-editor)\//;

test('the core bundles without an editor', async () => {
    const r = await build({
        entryPoints: ['src/index.mjs'],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        write: false,
        metafile: true,
        logLevel: 'silent',
    });
    const inputs = Object.keys(r.metafile.inputs);
    assert.ok(inputs.includes('src/views.mjs') && inputs.includes('src/lsp-document.mjs'));
    assert.deepEqual(
        inputs.filter(p => EDITOR.test(p)),
        [],
    );
    for (const name of ['createInspector', 'dsDiagnostics', 'lspDocument', 'startCompiler', 'openDs']) {
        assert.equal(typeof core[name], 'function', name);
    }
});

test('diagnostics as lines and columns, for any editor', () => {
    const result = {
        diagnostics: [
            {
                code: 'DS_X',
                severity: 'error',
                message: 'bad',
                hint: 'fix it',
                span: { file: 'k.ds', start: { line: 2, column: 3 }, end: { line: 2, column: 7 } },
            },
            { code: 'DS_Y', severity: 'warning', message: 'meh', span: { file: '/lib/house.ds', start: { line: 1, column: 1 } } },
            { code: 'DS_Z', severity: 'error', message: 'here', span: { start: { line: 3, column: 1 } } },
        ],
        failure: 'boom',
    };
    assert.deepEqual(core.dsDiagnostics(result, 'k.ds'), [
        {
            start: { line: 2, column: 3 },
            end: { line: 2, column: 7 },
            severity: 'error',
            message: 'bad\n\nhint: fix it',
            code: 'DS_X',
        },
        { start: null, end: null, severity: 'warning', message: 'meh (in /lib/house.ds)', code: 'DS_Y' },
        { start: { line: 3, column: 1 }, end: { line: 3, column: 1 }, severity: 'error', message: 'here', code: 'DS_Z' },
        { start: null, end: null, severity: 'error', message: 'the compiler failed to analyse this file: boom', code: null },
    ]);
    assert.deepEqual(core.dsDiagnostics({}, 'k.ds'), []);
});

test("an lsp document's URI names its editor", () => {
    const send = async () => null;
    assert.match(core.lspDocument(send).uri, /^untitled:ds-editor\/[0-9a-f]{16}\/\d+\.ds$/);
    assert.match(core.lspDocument(send, { editor: 'ds-monaco-editor' }).uri, /^untitled:ds-monaco-editor\/[0-9a-f]{16}\/\d+\.ds$/);
    assert.equal(core.lspDocument(send, { uri: 'file:///x.ds' }).uri, 'file:///x.ds');
});
