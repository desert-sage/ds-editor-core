// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// compiler-core.mjs over the real dsc: @ds-lang/ds's WebAssembly build, run by
// its runDsc under Node, as the browser worker runs it. A ruleset importing a
// host library checks clean and compiles; a refused one is a diagnostic with
// its line and code; a library's own refusal names its file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runDsc } from '@ds-lang/ds';
import { compilerOps, LIBRARY_DIR } from '../src/compiler-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dscModule = pathToFileURL(
    path.join(path.dirname(fileURLToPath(import.meta.resolve('@ds-lang/ds'))), '..', 'build', 'ds_dsc', 'ds_dsc.mjs'),
).href;
const house = fs.readFileSync(path.join(here, 'fixtures', 'house.ds'), 'utf8');
const run = (argv, io) => runDsc(dscModule, argv, io);

const GOOD = `use default

import house

rule warm:
    house.Temp t where t.c > 20.0
->
    log info "{t.room} is warm"
`;

const BROKEN = `use default

rule r:
    Nothing n
->
    log info "x"
`;

test('dsc has a version', { timeout: 120000 }, async () => {
    const ops = compilerOps(run);
    assert.match(await ops.version(), /\d+\.\d+\.\d+/);
});

test('a ruleset importing the host library checks clean and compiles', { timeout: 120000 }, async () => {
    const ops = compilerOps(run, { libraries: { 'house.ds': house } });
    assert.deepEqual(await ops.diagnose(GOOD), { diagnostics: [] });
    const r = await ops.compile(GOOD);
    assert.equal(r.ok, true, r.log);
    assert.ok(r.bytes.length > 0);
});

test('a refused ruleset is a diagnostic with its line and code', { timeout: 120000 }, async () => {
    const ops = compilerOps(run, { file: 'kitchen.ds' });
    const { diagnostics, failure } = await ops.diagnose(BROKEN);
    assert.equal(failure, undefined);
    assert.ok(diagnostics.length >= 1);
    const [d] = diagnostics;
    assert.match(d.code, /^DS_/);
    assert.equal(d.span.start.line, 4);
    assert.equal(d.span.file, 'kitchen.ds');
    const r = await ops.compile(BROKEN);
    assert.equal(r.ok, false);
});

test("without the library, the import is refused; a library's refusal names its file", { timeout: 120000 }, async () => {
    const without = await compilerOps(run).diagnose(GOOD);
    assert.ok(without.diagnostics.length >= 1);
    const bad = await compilerOps(run, { libraries: { 'house.ds': `${house}\nschema Broken scope logical:\n    x: Nope key\n` } }).diagnose(GOOD);
    assert.ok(bad.diagnostics.some(d => d.span && d.span.file && d.span.file.includes(`${LIBRARY_DIR}/house.ds`)), JSON.stringify(bad));
});

test('a library name is a .ds file name', () => {
    assert.throws(() => compilerOps(run, { libraries: { '../x.ds': '' } }), /library is a \.ds file name/);
});
