// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The page's side of the compiler worker: a call with an id, answered by a
// promise. `ready` settles once the worker has loaded the host's dsc, with its
// version line; a call made earlier waits for it.

/**
 * @typedef {object} Compiler
 * @property {Promise<string>} ready dsc's version, once loaded
 * @property {(source: string) => Promise<{diagnostics: any[], failure?: string}>} diagnose the source's diagnostics
 * @property {(source: string) => Promise<any>} compile a whole compilation
 * @property {() => void} terminate stops the worker
 */

/**
 * Starts the compiler worker.
 *
 * @param {object} options where the worker and the host's files are
 * @param {string | URL} options.worker URL of compiler-worker.js (dist/) or compiler-worker.mjs (src/)
 * @param {string} options.runner URL of @ds-lang/ds's lib/dsc-wasm.js
 * @param {string} options.dsc URL of @ds-lang/ds's build/ds_dsc/ds_dsc.mjs
 * @param {string} options.wasm URL of @ds-lang/ds's build/ds_dsc/dsc_cli.wasm
 * @param {string} [options.file] the source's name in diagnostics
 * @param {Record<string, string>} [options.libraries] the host's library files, {name.ds: text}
 * @returns {Compiler} the compiler
 */
export function startCompiler({ worker, runner, dsc, wasm, file = 'rules.ds', libraries = {} }) {
    const w = new Worker(worker, { type: 'module' });
    const pending = new Map();
    let next = 1;
    let broken = null;

    w.onmessage = ({ data }) => {
        const p = pending.get(data.id);
        if (!p) {
            return;
        }
        pending.delete(data.id);
        if (data.ok) {
            p.resolve(data.value);
        } else {
            p.reject(new Error(data.error));
        }
    };
    w.onerror = e => {
        broken = new Error(`the compiler worker failed: ${e.message || e}`);
        for (const p of pending.values()) {
            p.reject(broken);
        }
        pending.clear();
    };

    const call = (op, ...args) =>
        broken
            ? Promise.reject(broken)
            : new Promise((resolve, reject) => {
                  const id = next++;
                  pending.set(id, { resolve, reject });
                  w.postMessage({ id, op, args });
              });

    const ready = call('init', { runner, dsc, wasm, file, libraries });
    return {
        ready,
        diagnose: source => ready.then(() => call('diagnose', source)),
        compile: source => ready.then(() => call('compile', source)),
        terminate: () => w.terminate(),
    };
}
