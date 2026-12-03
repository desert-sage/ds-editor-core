// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The offline install (ci/npm-ci-offline.mjs) over a made-up lockfile and
// store: the machine's tarballs, a bundled one left out, an entry from a link
// or with no sha512 refused, and a tarball missing from the store or held with
// other bytes stopping it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fromStore, tarballs } from '../ci/npm-ci-offline.mjs';

const sri = text => `sha512-${createHash('sha512').update(text).digest('base64')}`;
const hex = text => createHash('sha512').update(text).digest('hex');

function lock(extra = {}) {
    return JSON.stringify({
        lockfileVersion: 3,
        packages: {
            '': { name: 'x' },
            'node_modules/a': { resolved: 'https://r.example/a.tgz', integrity: sri('a') },
            'node_modules/a/node_modules/c': { resolved: 'https://r.example/c.tgz', integrity: sri('c') },
            'node_modules/@esbuild/linux-x64': { resolved: 'https://r.example/x.tgz', integrity: sri('x'), os: ['linux'], cpu: ['x64'] },
            'node_modules/@esbuild/darwin-arm64': { resolved: 'https://r.example/m.tgz', integrity: sri('m'), os: ['darwin'], cpu: ['arm64'] },
            'node_modules/t/node_modules/@ds-lang/ds': { version: '1.1.1', inBundle: true },
            ...extra,
        },
    });
}

test('the tarballs are the machine\'s, and not those a package bundles', () => {
    const got = tarballs(lock(), { os: 'linux', cpu: 'x64' });
    assert.deepEqual(got.map(t => t.key), ['node_modules/@esbuild/linux-x64', 'node_modules/a', 'node_modules/a/node_modules/c']);
    assert.equal(got[1].sha512, hex('a'));
    assert.deepEqual(tarballs(lock(), { os: 'darwin', cpu: 'arm64' }).map(t => t.key)[0], 'node_modules/@esbuild/darwin-arm64');
});

test('an entry from a link, a path or with no sha512 is refused', () => {
    assert.throws(() => tarballs(lock({ 'node_modules/@ds-lang/editor-core': { resolved: '../ds-editor-core', link: true } })),
                  /node_modules\/@ds-lang\/editor-core is installed from \.\.\/ds-editor-core, which no store holds/);
    assert.throws(() => tarballs(lock({ 'node_modules/d': { resolved: 'https://r.example/d.tgz', integrity: 'sha1-AAAA' } })),
                  /node_modules\/d has no sha512 integrity/);
});

test('the store gives each tarball at its sha512, or stops', () => {
    const store = fs.mkdtempSync(path.join(fs.realpathSync(path.resolve('.')), '.store-'));
    try {
        const wanted = tarballs(lock(), { os: 'linux', cpu: 'x64' });
        fs.writeFileSync(path.join(store, `${hex('a')}.tgz`), 'a');
        fs.writeFileSync(path.join(store, `${hex('c')}.tgz`), 'c');
        assert.throws(() => fromStore(wanted, store), /lacks 1 tarball\(s\)[^]*node_modules\/@esbuild\/linux-x64 \(https:\/\/r\.example\/x\.tgz\)/);
        fs.writeFileSync(path.join(store, `${hex('x')}.tgz`), 'not x');
        assert.throws(() => fromStore(wanted, store), /node_modules\/@esbuild\/linux-x64's tarball in the store, is not its sha512/);
        fs.writeFileSync(path.join(store, `${hex('x')}.tgz`), 'x');
        assert.deepEqual(fromStore(wanted, store).map(f => path.basename(f)), [hex('x'), hex('a'), hex('c')].map(h => `${h}.tgz`));
    } finally {
        fs.rmSync(store, { recursive: true, force: true });
    }
});
