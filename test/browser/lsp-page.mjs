// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// ds lsp in a worker (startBrowserLsp, dist/lsp-worker.js), on @ds-lang/ds's
// wasm dsc and the libraries the page gives: test/fixtures/house.ds, and two
// made here, many.ds (400 schemas, 77 KB) and big.ds (3000, 583 KB). The page
// asks what the kit asks:
// completion after `t.`, hover, the outline. lsp.spec.mjs reads window.dsLsp.
import { startBrowserLsp } from '/dist/ds-editor-core.js';

const DSC = '/node_modules/@ds-lang/ds/build/ds_dsc';
const MANY = 400;
const BIG = 3000;

function library(n) {
    let text = '# A library of many schemas.\n\n';
    for (let i = 0; i < n; i++) {
        text +=
            `schema Thing${i} scope logical:\n    "Thing number ${i}, one of many."\n` +
            `    name: String key "its name"\n    level: Float mutable "how high it is"\n` +
            `    seen: Bool mutable "whether it has been seen"\n\n`;
    }
    return text;
}

const rule = (lib, schema) =>
    `use default\n\nfrom ${lib} import ${schema}\n\nrule warm:\n    ${schema} t where t.c > 20.0\n->\n    log info "x"\n`;
const at = (uri, line, character) => ({ textDocument: { uri }, position: { line, character } });
const items = r => (r && r.result ? (Array.isArray(r.result) ? r.result : r.result.items) : []).map(i => i.label);

async function ask(lsp, uri, text, line, character) {
    return lsp.exchange([
        { method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'ds', version: 1, text } } },
        { method: 'textDocument/didSave', params: { textDocument: { uri } } },
        { method: 'textDocument/completion', params: at(uri, line, character), request: true },
        { method: 'textDocument/hover', params: at(uri, line, 5), request: true },
        { method: 'textDocument/documentSymbol', params: { textDocument: { uri } }, request: true },
    ]);
}

/** Completion after `t.` and a hover, on the last schema of a library made here. */
async function lastOf(lsp, lib, n) {
    const last = `Thing${n - 1}`;
    const text = rule(lib, last).replace('t.c > 20.0', 't.level > 20.0');
    // `    Thing<n-1> t where t.` on line 6 (0-based 5).
    const r = await ask(lsp, `untitled:test/${lib}.ds`, text, 5, 4 + last.length + 11);
    return {
        generation: r.generation,
        completion: items(r.results[0]),
        hover: JSON.stringify(r.results[1].result || r.results[1].error || null),
    };
}

// ?big=1: big.ds alone; otherwise the others.
const bigOnly = new URLSearchParams(location.search).get('big') === '1';
const house = await (await fetch('/test/fixtures/house.ds')).text();
const many = library(MANY);
const big = library(BIG);
const lsp = startBrowserLsp({
    worker: '/dist/lsp-worker.js',
    dsc: `${DSC}/ds_dsc.mjs`,
    wasm: `${DSC}/dsc_cli.wasm`,
    libraries: bigOnly ? { 'big.ds': big } : { 'house.ds': house, 'many.ds': many },
});

async function others() {
    // After `t.` in `t.c` on line 6 (0-based 5): the schema's slots.
    const h = await ask(lsp, 'untitled:test/house.ds', rule('house', 'Temp'), 5, 20);
    out.house = {
        generation: h.generation,
        completion: items(h.results[0]),
        hover: JSON.stringify(h.results[1].result || h.results[1].error || null),
        outline: (h.results[2].result || []).map(s => s.name),
    };
    out.many = await lastOf(lsp, 'many', MANY);
}

const out = { manyBytes: many.length, bigBytes: big.length };
try {
    if (bigOnly) {
        out.big = await lastOf(lsp, 'big', BIG);
    } else {
        await others();
    }
} catch (err) {
    out.error = String(err && err.message ? err.message : err);
}
window.dsLsp = out;
