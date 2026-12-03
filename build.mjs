// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The files a host page loads, bundled by esbuild into dist/:
//   ds-editor-core.js    the core's page entry, for a page with no editor kit
//   compiler-worker.js   the compiler's thread
//   lsp-worker.js        ds lsp's thread, for a host that runs no ds lsp: it
//                        bundles @ds-lang/tools's language server for a page
//                        and @ds-lang/ds's browser binding
//   THIRD_PARTY_NOTICES.md  every third-party package the bundles carry, with
//                        its licence text
// The host's DS compiler is not bundled: each worker runs its ds_dsc.mjs and
// dsc_cli.wasm from the URLs the host gives (the compiler worker imports
// @ds-lang/ds's dsc-wasm.js the same way).
// An editor kit bundles the core into its own page entry.
import { build } from 'esbuild';
import { writeNotices } from './src/node/third-party-notices.mjs';

const common = { bundle: true, format: 'esm', target: 'es2022', minify: true, sourcemap: true, legalComments: 'none', metafile: true };

const bundles = [
    await build({ ...common, entryPoints: ['src/index.mjs'], outfile: 'dist/ds-editor-core.js' }),
    await build({ ...common, entryPoints: ['src/compiler-worker.mjs'], outfile: 'dist/compiler-worker.js' }),
    await build({ ...common, entryPoints: ['src/lsp-worker.mjs'], outfile: 'dist/lsp-worker.js' }),
];
writeNotices('dist/THIRD_PARTY_NOTICES.md', '@ds-lang/editor-core', bundles.map(b => b.metafile));
