// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The browser test's server: the repository's files, as a host serves the
// kit's dist/ and its @ds-lang/ds from node_modules. WebAssembly goes out as
// application/wasm, which WebAssembly.compileStreaming requires. POST /lsp is
// a host's language-server endpoint (node/ds-lsp.mjs), with the test library
// on the search path. GET /fixture/recording and /fixture/dsc are the test
// recording and its program (fixtures/record.mjs), made here under Node as a
// host makes them, for the views page to read and replay; /fixture/timed/
// recording and /fixture/timed/dsc are the one with timers, and /fixture/
// payload/ the one with a Json slot. POST /dap/launch is a host's debugger
// (node/ds-dap.mjs) launched on the test recording, or with {fixture:
// "payload"} or {fixture: "chain"} on those, written as the files a host
// keeps; POST /dap carries a page's request to it.
//
//   node test/browser/serve.mjs [PORT]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { allowed, createLsp } from '../../src/node/ds-lsp.mjs';
import { allowedDap, createDap } from '../../src/node/ds-dap.mjs';
import { CHAIN, PAYLOAD, record, recordChain, recordPayload, recordTimed, SOURCE } from '../fixtures/record.mjs';

const ROOT = process.cwd();
const lsp = createLsp({ searchPath: [path.join(ROOT, 'test', 'fixtures')], log: t => console.log(`ds lsp: ${t}`) });
const fixtures = { '': record(), 'timed/': recordTimed(), 'payload/': recordPayload(), 'chain/': recordChain() };
for (const f of Object.values(fixtures)) {
    f.catch(err => console.log(`a fixture recording failed: ${err.message}`));
}

function lspEndpoint(req, res) {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', async () => {
        let messages;
        try {
            messages = JSON.parse(body).messages;
        } catch {
            messages = null;
        }
        if (!allowed(messages)) {
            res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":"not an editor message"}');
            return;
        }
        try {
            const r = await lsp.exchange(messages);
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(r));
        } catch (err) {
            res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: String(err.message) }));
        }
    });
}
// The debugger: one ds dap at a time, each launch a new session on the test
// recording, or with {fixture: "payload"} the one with a Json slot, which a
// host keeps as files.
const dapFilesOf = (name, source) =>
    fixtures[name].then(({ dsc, trace }) => {
        const dir = path.join(ROOT, '.tmp', `browser-dap${name ? `-${name.replace('/', '')}` : ''}`);
        fs.mkdirSync(dir, { recursive: true });
        const files = { trace: path.join(dir, 'rules.trace'), program: path.join(dir, 'rules.dsc'), source: path.join(dir, 'rules.ds') };
        fs.writeFileSync(files.trace, trace);
        fs.writeFileSync(files.program, dsc);
        fs.writeFileSync(files.source, source);
        return files;
    });
const dapFiles = { '': dapFilesOf('', SOURCE), payload: dapFilesOf('payload/', PAYLOAD), chain: dapFilesOf('chain/', CHAIN) };
let dap = null;

function dapEndpoint(req, res, launch) {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', async () => {
        const reply = (code, value) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
        try {
            if (launch) {
                let fixture = '';
                let live = false;
                try {
                    const asked = JSON.parse(body || '{}');
                    fixture = asked.fixture === 'payload' || asked.fixture === 'chain' ? asked.fixture : '';
                    live = asked.live === true;
                } catch {
                    fixture = '';
                }
                if (dap) {
                    await dap.stop();
                }
                // {live: true}: as a host debugging its live engine, whose
                // recording so far is the fixture's, written again to catch up.
                const files = await dapFiles[fixture];
                dap = createDap({ log: t => console.log(`ds dap: ${t}`), liveTrace: live ? () => files.trace : null });
                reply(200, await dap.launch(files));
                return;
            }
            let request;
            try {
                request = JSON.parse(body);
            } catch {
                request = null;
            }
            if (!allowedDap(request)) {
                reply(400, { error: 'not a request the editor sends' });
                return;
            }
            if (!dap) {
                reply(409, { error: 'no debugging session' });
                return;
            }
            reply(200, await dap.exchange(request.command, request.arguments));
        } catch (err) {
            reply(503, { error: String(err.message) });
        }
    });
}

const PORT = Number(process.argv[2] || 4178);
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.json': 'application/json',
    '.map': 'application/json',
    '.ds': 'text/plain; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
};

http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/lsp') {
        lspEndpoint(req, res);
        return;
    }
    if (req.method === 'POST' && (url.pathname === '/dap' || url.pathname === '/dap/launch')) {
        dapEndpoint(req, res, url.pathname === '/dap/launch');
        return;
    }
    const fx = /^\/fixture\/(timed\/|payload\/|chain\/)?(recording|dsc)$/.exec(url.pathname);
    if (fx) {
        fixtures[fx[1] || ''].then(
            ({ dsc, trace }) => {
                res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
                res.end(fx[2] === 'dsc' ? dsc : trace);
            },
            err => res.writeHead(500, { 'Content-Type': 'text/plain' }).end(String(err.message)),
        );
        return;
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT + path.sep)) {
        res.writeHead(403).end();
        return;
    }
    fs.readFile(file, (err, data) => {
        if (err) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
    });
}).listen(PORT, '127.0.0.1', () => console.log(`serving ${ROOT} on http://127.0.0.1:${PORT}/`));
