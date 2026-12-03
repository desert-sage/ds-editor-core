// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// ds lsp in a worker, for a host that runs no ds lsp of its own (browser-lsp.mjs
// is the page's side): @ds-lang/tools's language server for a page, on the
// wasm dsc through @ds-lang/ds's browser binding, with the host's libraries
// in its file set under /ds-libraries/.
//
// The page's first message sets it up: {op: 'ds-editor-core/init', dsc, wasm,
// libraries}, the URLs of @ds-lang/ds's build/ds_dsc/ds_dsc.mjs and its
// dsc_cli.wasm, and the libraries as {name.ds: text}. The worker answers
// {"ds-editor-core/ready": true}, or {"ds-editor-core/failed": why}, as JSON
// text; after that every message either way is one of the protocol's, as JSON
// text, as @ds-lang/tools's startLspWorker speaks it.
import * as binding from '@ds-lang/ds/browser';
import { browserHost, startLspWorker } from '@ds-lang/tools/lsp/browser';
import { LIBRARIES, libraryFiles } from './lsp-files.mjs';

async function init({ dsc, wasm, libraries }) {
    const files = libraryFiles(libraries);
    const compilerWasm = new Uint8Array(await (await fetch(wasm)).arrayBuffer());
    const host = await browserHost({ binding, compiler: dsc, compilerWasm, files });
    startLspWorker({ host, scope: self, libs: files.size ? [LIBRARIES] : [] });
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function' && typeof document === 'undefined') {
    const first = ({ data }) => {
        if (!data || data.op !== 'ds-editor-core/init') {
            return;
        }
        self.removeEventListener('message', first);
        init(data).then(
            () => self.postMessage(JSON.stringify({ 'ds-editor-core/ready': true })),
            err => self.postMessage(JSON.stringify({ 'ds-editor-core/failed': String((err && err.message) || err) })),
        );
    };
    self.addEventListener('message', first);
}
