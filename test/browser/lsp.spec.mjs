// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// ds lsp in a worker, in Chromium (lsp-page.mjs): what the kit asks of a
// host's ds lsp, answered by the page's own, on libraries the page gives.
import { expect, test } from '@playwright/test';

test('ds lsp in a worker: completion, hover and the outline, on libraries the page gives', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => {
        if (m.type() === 'error') {
            errors.push(m.text());
        }
    });
    await page.goto('/test/browser/lsp.html');
    await page.waitForFunction(() => window.dsLsp, null, { timeout: 110000 });
    const r = await page.evaluate(() => window.dsLsp);
    expect(r.error, JSON.stringify(r)).toBeUndefined();

    // test/fixtures/house.ds: Temp's slots after `t.`, a hover on it, the outline.
    expect(r.house.generation).toBe(1);
    expect(r.house.completion.sort()).toEqual(['c', 'room']);
    expect(r.house.hover).toMatch(/Temp/);
    expect(r.house.outline).toEqual(['warm']);

    // A library of 400 schemas, 77 KB: the last of them, its slots after `t.`.
    expect(r.manyBytes).toBeGreaterThan(75000);
    expect(r.many.completion.sort()).toEqual(['level', 'name', 'seen']);
    expect(r.many.hover).toMatch(/Thing399/);
    expect(errors).toEqual([]);
});

// A known failure: past about 100 KB of library, the wasm dsc overflows its
// heap, and ds lsp answers nothing that needs the compile. This fails once
// that is fixed, to be made an ordinary check.
test('a library of 3000 schemas, 583 KB: no completion while the wasm dsc overflows', async ({ page }) => {
    const overflow = [];
    page.on('console', m => {
        if (m.type() === 'error' && /Mercury runtime: heap overflow/.test(m.text())) {
            overflow.push(m.text());
        }
    });
    await page.goto('/test/browser/lsp.html?big=1');
    await page.waitForFunction(() => window.dsLsp, null, { timeout: 110000 });
    const r = await page.evaluate(() => window.dsLsp);
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(r.bigBytes).toBeGreaterThan(580000);
    expect(r.big.completion, 'the wasm dsc compiled the library: make this an ordinary check').toEqual([]);
    expect(overflow.length, 'the reason is the wasm dsc\'s heap overflow').toBeGreaterThan(0);
});
