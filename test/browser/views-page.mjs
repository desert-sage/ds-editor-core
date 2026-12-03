// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The views test page, as a host embeds them: the built dist/ file, the
// host's @ds-lang/ds served from node_modules and opened in the page, and a
// recording with its program from the host (serve.mjs, /fixture/*). ?dsc=0
// leaves the program out, and ?rec=timed takes the recording with timers. It
// leaves the inspector on window.dsViews.
import { createInspector, openDs } from '/dist/ds-editor-core.js';

const DS = '/node_modules/@ds-lang/ds';
const params = new URLSearchParams(location.search);

const api = await openDs({
    module: `${DS}/lib/browser.js`,
    glue: `${DS}/build/ds_wasm.mjs`,
    runtime: `${DS}/node_modules/@emnapi/runtime/dist/emnapi.mjs`,
});
const get = async p => new Uint8Array(await (await fetch(p)).arrayBuffer());
const at = params.get('rec') === 'timed' ? '/fixture/timed' : '/fixture';
const [bytes, dsc] = await Promise.all([get(`${at}/recording`), get(`${at}/dsc`)]);

const inspector = createInspector({
    parent: document.getElementById('inspector'),
    api,
    bytes,
    dsc: params.get('dsc') === '0' ? null : dsc,
});

window.dsViews = { inspector };
