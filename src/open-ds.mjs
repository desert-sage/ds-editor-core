// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The host's @ds-lang/ds opened in a page, for the views (views.mjs): libds as
// WebAssembly, with the same Engine and atom readers as under Node. The host
// says where its files are.
//
// emnapi's browser runtime makes each byte array libds hands JavaScript a Node
// Buffer, and throws without `globalThis.Buffer`. A page without one gets the
// `buffer` package's before DS opens.
import { Buffer } from 'buffer';

/**
 * Opens the host's @ds-lang/ds in the page. A realm loads libds once: a
 * second call gets the first one's binding.
 *
 * @param {object} o
 * @param {string | object} o.module @ds-lang/ds's lib/browser.js: its URL, or the module
 * @param {string | object} o.glue its build/ds_wasm.mjs: the URL, or the module
 * @param {string | object} o.runtime its @emnapi/runtime (dist/emnapi.mjs): the URL, or the module
 * @param {Uint8Array | ArrayBuffer} [o.wasmBinary] the .wasm itself, rather than the glue fetching it beside itself
 * @returns {Promise<any>} the binding: Engine, readAtoms, decodeAnnouncedFactBodyHandles and the rest
 */
export async function openDs({ module, glue, runtime, wasmBinary }) {
    if (typeof globalThis.Buffer !== 'function') {
        globalThis.Buffer = Buffer;
    }
    const ds = typeof module === 'string' || module instanceof URL ? await import(/* the host's own file */ String(module)) : module;
    return ds.open(wasmBinary === undefined ? { glue, runtime } : { glue, runtime, wasmBinary });
}
