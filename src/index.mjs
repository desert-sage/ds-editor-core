// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The DS editor kit's core: what every editor kit shares, with no editor in
// it.
//
//   the compiler in a worker, and its diagnostics as lines and columns
//   the ds lsp link: one document on the host's server, the method allow-list,
//   and the outline, semantic token, reference and rename answers kept to it;
//   or ds lsp in a worker, for a host that runs none (startBrowserLsp)
//   the ds dap link: a debugging session on the host's ds dap, its inspector,
//   call stack, Variables, Watch, console, and what a debug hover shows
//   recordings: reading, replaying to a point, the timers a re-run hears, the
//   text of an event, the views
export { startCompiler } from './compiler-client.mjs';
export { dsDiagnostics } from './diagnostics.mjs';
export { lspDocument } from './lsp-document.mjs';
export { startBrowserLsp } from './browser-lsp.mjs';
export { CATCH_UP, dapSession } from './dap-session.mjs';
export { LSP_METHODS } from './lsp-methods.mjs';
export { documentSymbols, localRanges, localRename, SEMANTIC_LEGEND, semanticTokens } from './lsp-results.mjs';
export { changesBetween, cutAt, memoryAt, pumpsOf, readRecording } from './recording.mjs';
export { engineAt, factsOf, networkAt, refractedOf, Replayer, reteOf, whyOf } from './replay.mjs';
export { rerun, timersAt } from './timers.mjs';
export { eventText, factText, secondsText, slotsText, startOf, valueText } from './describe.mjs';
export { NetworkView } from './network.mjs';
export { openDs } from './open-ds.mjs';
export { addViewStyle, ChangesView, createInspector, MemoryView, PumpsView, TimelineView, TimersView } from './views.mjs';
export { createDebugInspector, dapEventText, EVENT_KINDS } from './debug-views.mjs';
export { createDebugVariables, evaluateAt, expressionAt, hoverText, topFrame } from './debug-variables.mjs';
