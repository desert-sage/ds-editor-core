// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The third-party notices a package's bundles need: every package esbuild
// bundled from node_modules, with its version, its licence and the licence
// text it carries, read from the package itself. A bundled package with no
// licence file stops the build. DS's own packages (@ds-lang/*) are under this
// package's licence and LICENSE covers them.
import fs from 'node:fs';
import path from 'node:path';

const LICENCE_FILE = /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i;

/**
 * The node_modules package directory a bundle input is in.
 *
 * @param {string} input an esbuild input path
 * @returns {string | null} the directory, as the input names it, or null outside node_modules
 */
export function packageDir(input) {
    const parts = input.split('/');
    const at = parts.lastIndexOf('node_modules');
    if (at < 0 || at + 1 >= parts.length) {
        return null;
    }
    const length = parts[at + 1].startsWith('@') ? 2 : 1;
    return parts.slice(0, at + 1 + length).join('/');
}

/**
 * Every third-party package the bundles of esbuild's metafiles carry.
 *
 * @param {object[]} metafiles esbuild metafiles
 * @param {{root?: string, own?: (name: string) => boolean}} [options] the directory input paths are relative to; and which packages this package's own licence covers
 * @returns {{name: string, version: string, license: string, text: string, bundles: string[]}[]} by name, then version
 */
export function bundledPackages(metafiles, { root = process.cwd(), own = name => name.startsWith('@ds-lang/') } = {}) {
    const found = new Map();
    for (const meta of metafiles) {
        for (const [output, { inputs }] of Object.entries(meta.outputs)) {
            for (const input of Object.keys(inputs)) {
                const dir = packageDir(input);
                if (!dir) {
                    continue;
                }
                const full = path.resolve(root, dir);
                const pkg = JSON.parse(fs.readFileSync(path.join(full, 'package.json'), 'utf8'));
                if (own(pkg.name)) {
                    continue;
                }
                const key = `${pkg.name}@${pkg.version}`;
                if (!found.has(key)) {
                    const file = fs.readdirSync(full).sort().find(f => LICENCE_FILE.test(f));
                    if (!file) {
                        throw new Error(`${key} is bundled from ${dir} and carries no licence file`);
                    }
                    found.set(key, {
                        name: pkg.name,
                        version: pkg.version,
                        license: typeof pkg.license === 'string' ? pkg.license : '',
                        text: fs.readFileSync(path.join(full, file), 'utf8').trim(),
                        bundles: new Set(),
                    });
                }
                found.get(key).bundles.add(path.basename(output));
            }
        }
    }
    const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1);
    return [...found.values()].map(p => ({ ...p, bundles: [...p.bundles].sort() })).sort(byName);
}

/**
 * The notices document.
 *
 * @param {string} title the package the notices are for
 * @param {ReturnType<typeof bundledPackages>} packages its bundled packages
 * @returns {string} Markdown
 */
export function noticesText(title, packages) {
    const out = [
        '# Third-party notices',
        '',
        `${title}'s bundles in dist/ carry the packages below. Each is listed with its version, its licence, the bundles it is in, and the licence text it carries.`,
        '',
    ];
    for (const p of packages) {
        out.push(`## ${p.name} ${p.version}`, '', `Licence: ${p.license || 'as its text states'}. In: ${p.bundles.join(', ')}.`, '', '~~~~', p.text, '~~~~', '');
    }
    return out.join('\n');
}

/**
 * Writes the notices for the bundles of esbuild's metafiles.
 *
 * @param {string} file where the notices go
 * @param {string} title the package the notices are for
 * @param {object[]} metafiles esbuild metafiles
 * @param {{root?: string, own?: (name: string) => boolean}} [options] as bundledPackages takes them
 * @returns {number} how many packages the notices carry
 */
export function writeNotices(file, title, metafiles, options) {
    const packages = bundledPackages(metafiles, options);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, noticesText(title, packages));
    return packages.length;
}
