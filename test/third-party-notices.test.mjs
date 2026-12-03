// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The third-party notices (src/node/third-party-notices.mjs) over a made-up
// node_modules: every bundled package with its licence text, DS's own left
// out, and a bundled package with no licence file refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bundledPackages, noticesText, packageDir } from '../src/node/third-party-notices.mjs';

function tree() {
    const root = fs.mkdtempSync(path.join(fs.realpathSync(path.resolve('.')), '.notices-'));
    const pkg = (dir, meta, licence) => {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
        fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(meta));
        if (licence) {
            fs.writeFileSync(path.join(root, dir, licence[0]), licence[1]);
        }
    };
    pkg('node_modules/crelt', { name: 'crelt', version: '1.0.7', license: 'MIT' }, ['LICENSE', 'MIT text\n']);
    pkg('node_modules/@scope/b', { name: '@scope/b', version: '2.0.0', license: 'BSD-3-Clause' }, ['license.md', 'BSD text']);
    pkg('node_modules/@ds-lang/ds', { name: '@ds-lang/ds', version: '1.1.1' }, null);
    pkg('node_modules/bare', { name: 'bare', version: '0.1.0' }, null);
    return root;
}

const meta = inputs => ({ outputs: { 'dist/a.js': { inputs: Object.fromEntries(inputs.map(i => [i, {}])) }, 'dist/a.js.map': { inputs: {} } } });

test('a package directory is read from an input path, scoped or not', () => {
    assert.equal(packageDir('node_modules/crelt/dist/index.js'), 'node_modules/crelt');
    assert.equal(packageDir('../core/node_modules/@scope/b/x.js'), '../core/node_modules/@scope/b');
    assert.equal(packageDir('node_modules/a/node_modules/c/i.js'), 'node_modules/a/node_modules/c');
    assert.equal(packageDir('src/index.mjs'), null);
});

test('every bundled package is listed with its licence text, and DS\'s own is not', () => {
    const root = tree();
    try {
        const got = bundledPackages([meta(['node_modules/crelt/index.js', 'node_modules/@scope/b/x.js',
                                           'node_modules/@ds-lang/ds/lib/browser.js', 'src/index.mjs'])], { root });
        assert.deepEqual(got.map(p => [p.name, p.version, p.license, p.text, p.bundles]), [
            ['@scope/b', '2.0.0', 'BSD-3-Clause', 'BSD text', ['a.js']],
            ['crelt', '1.0.7', 'MIT', 'MIT text', ['a.js']],
        ]);
        const text = noticesText('@ds-lang/x', got);
        assert.match(text, /## crelt 1\.0\.7\n\nLicence: MIT\. In: a\.js\.\n\n~~~~\nMIT text\n~~~~/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('a bundled package with no licence file stops the notices', () => {
    const root = tree();
    try {
        assert.throws(() => bundledPackages([meta(['node_modules/bare/index.js'])], { root }),
                      /bare@0\.1\.0 is bundled from node_modules\/bare and carries no licence file/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
