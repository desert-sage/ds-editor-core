// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The file set ds lsp in a worker reads (lsp-worker.mjs): the host's
// libraries, each at /ds-libraries/<name>, the one directory on its search path.

export const LIBRARIES = '/ds-libraries';
const NAME = /^[A-Za-z0-9_.-]+\.ds$/;

/**
 * The file set: each library at /ds-libraries/<name>.
 *
 * @param {Record<string, string>} libraries the host's libraries, {name.ds: text}
 * @returns {Map<string, string>} the files, by absolute path
 */
export function libraryFiles(libraries = {}) {
    const files = new Map();
    for (const [name, text] of Object.entries(libraries || {})) {
        if (!NAME.test(name)) {
            throw new Error(`a library is a .ds file name, not ${JSON.stringify(name)}`);
        }
        files.set(`${LIBRARIES}/${name}`, String(text));
    }
    return files;
}
