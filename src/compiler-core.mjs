// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// What the editor asks of `dsc`, as operations over one function that runs it:
// `runDsc` from `@ds-lang/ds`, on its WebAssembly build of dsc, in the
// compiler worker (compiler-worker.mjs) and in Node. The host's libraries, given
// as text, are written under LIBRARY_DIR, which is on the search path (`-L`).

export const LIBRARY_DIR = '/ds-libraries';

/**
 * @typedef {(argv: string[], io: {stdin?: Uint8Array, files?: Record<string, string | Uint8Array>})
 *   => Promise<{status: number, stdout: Uint8Array, stderr: string}>} RunDsc
 */

const withNewline = s => (s.endsWith('\n') ? s : `${s}\n`);

/**
 * The editor's operations on dsc.
 *
 * @param {RunDsc} run runs dsc with an argv, standard input and files
 * @param {object} [options] the source's name and the host's libraries
 * @param {string} [options.file] what diagnostics call the source, rules.ds unless given
 * @param {Record<string, string>} [options.libraries] each library file's name and text, such as {'house.ds': '...'}
 */
export function compilerOps(run, { file = 'rules.ds', libraries = {} } = {}) {
    const files = {};
    for (const [name, text] of Object.entries(libraries)) {
        if (!/^[A-Za-z0-9_.-]+\.ds$/.test(name)) {
            throw new Error(`a library is a .ds file name, not ${JSON.stringify(name)}`);
        }
        files[`${LIBRARY_DIR}/${name}`] = withNewline(text);
    }
    const search = Object.keys(files).length ? ['-L', LIBRARY_DIR] : [];
    const enc = s => new TextEncoder().encode(withNewline(s));

    return {
        /** @returns {Promise<string>} dsc's version line */
        async version() {
            const r = await run(['--version'], {});
            return (new TextDecoder().decode(r.stdout) || r.stderr).trim();
        },

        /**
         * The source's diagnostics as data (`dsc check --diagnostics json`):
         * code, severity, message, hint and a span. `failure` holds the
         * compiler's own words where it gives no diagnostic: usage (exit 2),
         * or its own failure (exit 3).
         *
         * @param {string} source the ruleset's text
         * @returns {Promise<{diagnostics: any[], failure?: string}>} the diagnostics
         */
        async diagnose(source) {
            const r = await run(['check', '-', '--filename', file, '--diagnostics', 'json', ...search], {
                stdin: enc(source),
                files,
            });
            if (r.status === 0 && !r.stderr.trim()) {
                return { diagnostics: [] };
            }
            try {
                const doc = JSON.parse(r.stderr);
                return { diagnostics: (doc && doc.diagnostics) || [] };
            } catch {
                return { diagnostics: [], failure: r.stderr.trim() || `dsc exited ${r.status}` };
            }
        },

        /**
         * A whole compilation: the .dsc, or the compiler's report as text.
         *
         * @param {string} source the ruleset's text
         * @returns {Promise<{ok: true, bytes: Uint8Array, log: string} | {ok: false, status: number, log: string}>} the result
         */
        async compile(source) {
            const r = await run(['compile', '-', '-o', '-', '--filename', file, ...search], {
                stdin: enc(source),
                files,
            });
            return r.status === 0
                ? { ok: true, bytes: r.stdout, log: r.stderr.trim() }
                : { ok: false, status: r.status, log: r.stderr.trim() };
        },
    };
}
