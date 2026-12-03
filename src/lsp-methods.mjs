// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// What the editor sends to `ds lsp`: its document and the requests it makes
// about it. workspace/symbol reaches past the document and is not sent. A
// reference or rename can reach a library the document imports; the editor
// keeps their answers to the document (lsp-results.mjs). The browser's
// client (lsp-document.mjs) and the host's server (node/ds-lsp.mjs) share it.
export const LSP_METHODS = Object.freeze([
    'textDocument/didOpen',
    'textDocument/didChange',
    'textDocument/didSave',
    'textDocument/didClose',
    'textDocument/completion',
    'textDocument/hover',
    'textDocument/signatureHelp',
    'textDocument/definition',
    'textDocument/documentSymbol',
    'textDocument/semanticTokens/full',
    'textDocument/references',
    'textDocument/rename',
]);
