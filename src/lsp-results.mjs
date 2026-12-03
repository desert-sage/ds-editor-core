// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The answers of `ds lsp` to the outline, semantic token, reference and rename
// requests, kept to the editor's one document, with no editor in them: each
// kit turns them into its own.
//
// A reference in another document is left out, and a rename that would edit
// another document is refused whole.

/** ds lsp's semantic token legend. */
export const SEMANTIC_LEGEND = Object.freeze({
    tokenTypes: Object.freeze([
        'namespace',
        'type',
        'struct',
        'interface',
        'function',
        'variable',
        'property',
        'keyword',
        'operator',
        'string',
        'number',
        'comment',
    ]),
    tokenModifiers: Object.freeze(['declaration', 'readonly', 'defaultLibrary', 'action', 'clause', 'constant']),
});

/**
 * @typedef {{start: {line: number, character: number}, end: {line: number, character: number}}} Range LSP's: 0-based lines, UTF-16 code units
 */

/**
 * A semanticTokens/full answer as tokens: LSP's relative five-number groups
 * made absolute, each type and modifier by name.
 *
 * @param {{data?: number[]} | null} result the answer
 * @param {{tokenTypes: readonly string[], tokenModifiers: readonly string[]}} [legend] the server's legend, ds lsp's unless given
 * @returns {{line: number, character: number, length: number, type: string, modifiers: string[]}[]} the tokens, in order
 */
export function semanticTokens(result, legend = SEMANTIC_LEGEND) {
    const data = (result && result.data) || [];
    const out = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i + 4 < data.length; i += 5) {
        const [dLine, dChar, length, type, mods] = data.slice(i, i + 5);
        line += dLine;
        character = dLine === 0 ? character + dChar : dChar;
        const modifiers = legend.tokenModifiers.filter((_, bit) => mods & (1 << bit));
        out.push({ line, character, length, type: legend.tokenTypes[type] || 'unknown', modifiers });
    }
    return out;
}

/**
 * The document's outline: a documentSymbol answer as DocumentSymbols. A flat
 * SymbolInformation list keeps the symbols in this document, each with its
 * location's range as both ranges.
 *
 * @param {any[] | null} result the answer
 * @param {string} uri the document's URI
 * @returns {{name: string, detail: string, kind: number, range: Range, selectionRange: Range, children: any[]}[]} the symbols, LSP's SymbolKind numbers
 */
export function documentSymbols(result, uri) {
    const list = Array.isArray(result) ? result : [];
    const tree = s => ({
        name: s.name,
        detail: s.detail || '',
        kind: s.kind,
        range: s.range,
        selectionRange: s.selectionRange || s.range,
        children: (s.children || []).map(tree),
    });
    return list
        .filter(s => s && (s.range || (s.location && s.location.uri === uri)))
        .map(s =>
            s.range
                ? tree(s)
                : { name: s.name, detail: s.containerName || '', kind: s.kind, range: s.location.range, selectionRange: s.location.range, children: [] },
        );
}

/**
 * A references (or definition) answer's ranges in this document: Locations
 * and LocationLinks elsewhere are left out.
 *
 * @param {any} result the answer: a Location, a list of Locations or LocationLinks, or null
 * @param {string} uri the document's URI
 * @returns {Range[]} the ranges, in the server's order
 */
export function localRanges(result, uri) {
    const list = Array.isArray(result) ? result : result ? [result] : [];
    return list
        .map(l => (l && l.targetUri ? { uri: l.targetUri, range: l.targetSelectionRange || l.targetRange } : l))
        .filter(l => l && l.uri === uri && l.range)
        .map(l => l.range);
}

/**
 * A rename's WorkspaceEdit as edits to this document, or why it is refused:
 * a rename that edits another document is refused whole.
 *
 * @param {any} edit the answer: a WorkspaceEdit, or null
 * @param {string} uri the document's URI
 * @returns {{edits: {range: Range, newText: string}[]} | {error: string}} the edits, or the refusal
 */
export function localRename(edit, uri) {
    if (!edit) {
        return { error: 'nothing to rename here' };
    }
    /** @type {Map<string, any[]>} */
    const byUri = new Map();
    for (const [u, edits] of Object.entries(edit.changes || {})) {
        byUri.set(u, [...(byUri.get(u) || []), ...edits]);
    }
    for (const change of edit.documentChanges || []) {
        if (!change || !change.textDocument) {
            return { error: 'the rename creates, renames or deletes a file' };
        }
        const u = change.textDocument.uri;
        byUri.set(u, [...(byUri.get(u) || []), ...(change.edits || [])]);
    }
    const others = [...byUri.keys()].filter(u => u !== uri && byUri.get(u).length);
    if (others.length) {
        return { error: `the rename also edits ${others.join(', ')}, outside this document` };
    }
    return { edits: byUri.get(uri) || [] };
}
