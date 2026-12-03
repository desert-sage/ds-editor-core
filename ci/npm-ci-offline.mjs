// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// `npm ci`, from a store of tarballs and never the registry:
//
//   node ci/npm-ci-offline.mjs <store> <cache>
//
// The store holds each tarball package-lock.json installs, named by its sha512
// in hex with `.tgz`. Each one this machine installs (its os and cpu; not one a
// package bundles) is held to the lockfile's sha512 and added to the npm cache
// <cache>, then `npm ci --offline --cache <cache>` installs from it. A tarball
// the store lacks, or holds with other bytes, stops it before npm runs; so does
// an entry installed from a path or a link.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const OS = { linux: 'linux', darwin: 'darwin', win32: 'win32' }[process.platform] || process.platform;
const CPU = process.arch;

function matches(field, want) {
    if (!field || field.length === 0) {
        return true;
    }
    const denied = field.filter(f => f.startsWith('!')).map(f => f.slice(1));
    const allowed = field.filter(f => !f.startsWith('!'));
    return !denied.includes(want) && (allowed.length === 0 || allowed.includes(want));
}

/**
 * The tarballs a lockfile installs on a machine.
 *
 * @param {string} lockText package-lock.json's text
 * @param {{os?: string, cpu?: string}} [machine] the os and cpu, this machine's unless given
 * @returns {{key: string, url: string, sha512: string}[]} each with its sha512 in hex, by key
 */
export function tarballs(lockText, { os = OS, cpu = CPU } = {}) {
    const lock = JSON.parse(lockText);
    const out = [];
    for (const [key, entry] of Object.entries(lock.packages || {})) {
        if (!key.startsWith('node_modules/') && !key.includes('/node_modules/')) {
            continue;
        }
        if (entry.inBundle || !matches(entry.os, os) || !matches(entry.cpu, cpu)) {
            continue;
        }
        if (entry.link || !String(entry.resolved || '').startsWith('https://')) {
            throw new Error(`${key} is installed from ${entry.resolved || 'a link'}, which no store holds`);
        }
        const sri = String(entry.integrity || '').split(/\s+/).find(s => s.startsWith('sha512-'));
        if (!sri) {
            throw new Error(`${key} has no sha512 integrity in the lockfile`);
        }
        out.push({ key, url: entry.resolved, sha512: Buffer.from(sri.slice('sha512-'.length), 'base64').toString('hex') });
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * Each tarball's file in the store, held to its sha512.
 *
 * @param {ReturnType<typeof tarballs>} wanted the tarballs
 * @param {string} store the store's directory
 * @returns {string[]} the files, in order
 */
export function fromStore(wanted, store) {
    const missing = [];
    const files = [];
    for (const t of wanted) {
        const file = path.join(store, `${t.sha512}.tgz`);
        if (!fs.existsSync(file)) {
            missing.push(`${t.key} (${t.url})`);
            continue;
        }
        if (createHash('sha512').update(fs.readFileSync(file)).digest('hex') !== t.sha512) {
            throw new Error(`${file}, ${t.key}'s tarball in the store, is not its sha512`);
        }
        files.push(file);
    }
    if (missing.length) {
        throw new Error(`the store ${store} lacks ${missing.length} tarball(s) package-lock.json installs:\n  ${missing.join('\n  ')}`);
    }
    return files;
}

function main([store, cache]) {
    if (!store || !cache) {
        throw new Error('usage: node ci/npm-ci-offline.mjs <store> <cache>');
    }
    const files = fromStore(tarballs(fs.readFileSync('package-lock.json', 'utf8')), store);
    const npm = ['--cache', cache, '--no-audit', '--no-fund', '--loglevel=error', '--no-update-notifier'];
    for (let i = 0; i < files.length; i += 50) {
        execFileSync('npm', ['cache', 'add', ...files.slice(i, i + 50), ...npm], { stdio: 'inherit' });
    }
    console.log(`npm-ci-offline: ${files.length} tarball(s) from ${store}`);
    execFileSync('npm', ['ci', '--offline', ...npm], { stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main(process.argv.slice(2));
    } catch (err) {
        console.error(`npm-ci-offline: ${err.message}`);
        process.exit(1);
    }
}
