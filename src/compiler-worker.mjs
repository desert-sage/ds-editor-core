// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The compiler's thread: dsc compiled to WebAssembly, off the main thread. The
// module is compiled once and instantiated afresh for each run, as the Mercury
// runtime keeps global state.
//
// The compiler is the host's own `@ds-lang/ds`'s. The first message names where
// the host serves its files:
//
//   {op: 'init', args: [{runner, dsc, wasm, file, libraries}]}
//     runner     URL of @ds-lang/ds's lib/dsc-wasm.js
//     dsc        URL of its build/ds_dsc/ds_dsc.mjs
//     wasm       URL of its build/ds_dsc/dsc_cli.wasm
//     file       the source's name in diagnostics
//     libraries  {name.ds: text}, on the search path
//
// Then each message is {id, op, args}, answered {id, ok, value} or {id, ok:
// false, error}: compiler-core.mjs's operations.
import { compilerOps } from './compiler-core.mjs';

let ops = null;

const handlers = {
    async init({ runner, dsc, wasm, file, libraries }) {
        const { runDsc } = await import(/* the host's own file */ runner);
        const wasmModule = await WebAssembly.compileStreaming(fetch(wasm));
        ops = compilerOps((argv, io) => runDsc(dsc, argv, { ...io, wasmModule }), { file, libraries });
        return ops.version();
    },
};

self.onmessage = async e => {
    const { id, op, args } = e.data || {};
    try {
        let value;
        if (op === 'init') {
            value = await handlers.init(...(args || []));
        } else if (!ops) {
            throw new Error('the compiler is not initialised');
        } else if (!Object.prototype.hasOwnProperty.call(ops, op)) {
            throw new Error(`no such op: ${op}`);
        } else {
            value = await ops[op](...(args || []));
        }
        // A .dsc's bytes move rather than copy.
        const transfer = value && value.bytes ? [value.bytes.buffer] : [];
        self.postMessage({ id, ok: true, value }, transfer);
    } catch (err) {
        self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
    }
};
