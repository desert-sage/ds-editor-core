// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The debugger test page, as a host embeds it: the built dist/ file, the
// host's ds dap launched on the test recording (serve.mjs POST /dap/launch),
// a session carrying the page's requests to it (POST /dap), and the inspector
// on that session, with its call stack, Variables, Watch and console. It
// leaves the session, the inspector and the rule's line on window.dsDebug, and
// stops nowhere: the tests set breakpoints and step.
import { createDebugInspector, dapSession } from '/dist/ds-editor-core.js';

const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.ok ? r.json() : null;
};

// ?fixture=payload: the recording whose firing binds a Json slot. ?live=1: as
// a host debugging its live engine, which the inspector can catch up with.
const params = new URLSearchParams(location.search);
const fixture = params.get('fixture');
const live = params.get('live') === '1';
const launched = await post('/dap/launch', { ...(fixture ? { fixture } : {}), ...(live ? { live } : {}) });
const session = dapSession(request => post('/dap', request), { generation: launched.generation });
const inspector = createDebugInspector({ parent: document.getElementById('inspector'), session, live });

window.dsDebug = { launched, session, inspector };
