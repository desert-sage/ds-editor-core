// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The compiler's diagnostics: `dsc --diagnostics json` gives each refusal as
// data (code, severity, message, hint, and a span of 1-based lines and
// columns). Each editor kit turns the lines and columns into its own.

/**
 * The compiler's answer as diagnostics any editor places: each with its
 * span's 1-based start and end lines and columns (columns in characters, as
 * dsc counts them), or null for both where it has no place in this document:
 * a diagnostic in an imported library, its message naming the file, and a
 * compiler that failed to analyse the file.
 *
 * @param {{diagnostics?: any[], failure?: string}} result the compiler's answer
 * @param {string} file the document's file name, as the compiler names it
 * @returns {{start: {line: number, column: number} | null, end: {line: number, column: number} | null, severity: 'error' | 'warning', message: string, code: string | null}[]} the diagnostics
 */
export function dsDiagnostics(result, file) {
    const found = (result.diagnostics || []).map(d => {
        const span = d.span || {};
        const here = !span.file || span.file === file;
        return {
            start: here ? span.start || null : null,
            end: here ? span.end || span.start || null : null,
            severity: d.severity === 'warning' ? 'warning' : 'error',
            message: (d.hint ? `${d.message}\n\nhint: ${d.hint}` : d.message) + (here ? '' : ` (in ${span.file})`),
            code: d.code || null,
        };
    });
    if (result.failure) {
        found.push({
            start: null,
            end: null,
            severity: 'error',
            message: `the compiler failed to analyse this file: ${result.failure}`,
            code: null,
        });
    }
    return found;
}

