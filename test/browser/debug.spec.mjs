// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The inspector on a debugging session in a real browser, against the real
// ds dap the test server launches on the test recording (debug-page.mjs): at
// a breakpoint, the stop, the firing and working memory, and ds dap's refusal
// of the network mid-cascade; after a pump step, the network, refraction, and
// a fact's lineage and justifiers; the changes from a marked stop; and an
// assert from "What if", its message and output.
//
// Then its call stack, Variables, Watch and console, on the recording whose
// firings bind a Json slot (?fixture=payload):
// at the first firing the frames and the picked frame's scopes, a binding
// opened down to its Json slot, and the rule's frame with Bindings alone; at
// the second, what was opened still open; a watch and one that fails to
// compile; and the console's values, errors and history.
//
// Then the event log, on the recording where
// warm's emit causes fan and tell (?fixture=chain): each kind ticked as the
// session steps in to tell and on, an untick, and a restart that keeps the
// choice.
//
// The tests share the server's one ds dap, so they stay in this one file,
// which Playwright runs in one worker.
import { test, expect } from '@playwright/test';
import { CHAIN, PAYLOAD, SOURCE } from '../fixtures/record.mjs';

const RULE_LINE = SOURCE.split('\n').indexOf('rule warm:') + 1;
const HOT_LINE = PAYLOAD.split('\n').indexOf('rule hot:') + 1;

const open = async page => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('/test/browser/debug.html');
    await page.waitForFunction(() => window.dsDebug, null, { timeout: 60000 });
    return errors;
};

/** Breakpoint on the rule, configurationDone, continue: stopped at the breakpoint. */
const toBreakpoint = page =>
    page.evaluate(async line => {
        const { session } = window.dsDebug;
        await session.setLineBreakpoints([{ line }]);
        await session.request('configurationDone');
        await session.request('continue');
    }, RULE_LINE);

const settle = page =>
    page.evaluate(async () => {
        const { session } = window.dsDebug;
        await session.request('ds/stepGranularity', { granularity: 'pump' });
        await session.request('next');
    });

test('at a breakpoint: the stop, the firing, working memory, and the network refused mid-cascade', async ({ page }) => {
    const errors = await open(page);
    await toBreakpoint(page);
    await expect(page.locator('.ds-head')).toHaveText(`Stopped: breakpoint, in warm(t=kitchen) at line ${RULE_LINE} (emit Warm).`, { timeout: 30000 });
    await expect(page.locator('.ds-firing-part tbody tr')).toHaveText([/1\s*t\s*#1\s*room: "kitchen", c: 25\s*passed/]);
    await expect(page.locator('.ds-memory-part tbody tr')).toHaveText([/#1\s*Temp/]);
    await expect(page.locator('.ds-network-part .ds-note')).toHaveText(/mid-cascade: step to a settled point/);
    await expect(page.locator('.ds-network-part .ds-note')).toHaveClass(/bad/);
    await expect(page.locator('.ds-timers-part .ds-note')).toHaveText('No cooldown or TTL runs.');
    expect(errors).toEqual([]);
});

test('at a settled point: the network, refraction, and a fact picked', async ({ page }) => {
    const errors = await open(page);
    await toBreakpoint(page);
    await expect(page.locator('.ds-head')).toContainText('Stopped: breakpoint', { timeout: 30000 });
    await settle(page);
    await expect(page.locator('.ds-head')).toContainText('Stopped: step', { timeout: 30000 });
    await expect(page.locator('.ds-net .n')).toHaveCount(3);
    await expect(page.locator('.ds-net .n.terminal', { hasText: 'warm' })).toHaveCount(1);
    await expect(page.locator('.ds-refract-part tbody tr')).toHaveText([/warm\s*refraction/]);
    await expect(page.locator('.ds-memory-part tbody tr')).toHaveCount(2);

    await page.locator('.ds-memory-part tbody tr[data-fact="#2"]').click();
    const why = page.locator('.ds-why');
    await expect(why.locator('h4')).toHaveText('Fact #2 Warm(room: "kitchen")');
    await expect(why).toContainText('Asserted by rule warm (!1) at 1.000 s; still in working memory.');
    await expect(why).toContainText('1 activation(s) hold this fact.');
    await expect(why.locator('.ds-table').first().locator('tbody tr')).toHaveText([/!1\s*warm\(t=kitchen\)\s*1\.000 s/]);
    expect(errors).toEqual([]);
});

test('the changes from a marked stop', async ({ page }) => {
    const errors = await open(page);
    await toBreakpoint(page);
    await expect(page.locator('.ds-memory-part tbody tr')).toHaveCount(1, { timeout: 30000 });
    await page.locator('.ds-changes-part .ds-mark').click();
    await expect(page.locator('.ds-changes-part .ds-note')).toHaveText('From the stop marked (breakpoint) to this one: 0 in, 0 out.');
    await settle(page);
    await expect(page.locator('.ds-changes-part .ds-note')).toHaveText('From the stop marked (breakpoint) to this one: 1 in, 0 out.', { timeout: 30000 });
    await expect(page.locator('.ds-changes-part .ds-table').first().locator('tbody tr')).toHaveText([/#2\s*Warm\s*room: "kitchen"/]);
    expect(errors).toEqual([]);
});

test('an assert from "What if": its message, its output, and the views where it landed', async ({ page }) => {
    const errors = await open(page);
    await toBreakpoint(page);
    await expect(page.locator('.ds-head')).toContainText('Stopped: breakpoint', { timeout: 30000 });
    await page.locator('.ds-assert input[name="schema"]').fill('Temp');
    await page.locator('.ds-assert input[name="slots"]').fill('{"room": "hall", "c": "30.0"}');
    await page.locator('.ds-assert button').click();
    // An assert in replay opens a fork, which the session follows.
    await expect(page.locator('.ds-whatif-part .ds-note')).toHaveText(/^opened fork %1 at T=1\.000s with Temp #\d+ asserted$/, { timeout: 30000 });
    await expect(page.locator('.ds-output li', { hasText: 'opened fork %1' })).toHaveCount(1);
    await expect(page.locator('.ds-timelines li[data-timeline="%1"]')).toHaveClass(/sel/);
    await expect(page.locator('.ds-timelines li[data-timeline="%0"] .ds-switch')).toHaveCount(1);
    // Slots that are not JSON are refused in the page, with nothing sent.
    await page.locator('.ds-assert input[name="slots"]').fill('{room');
    await page.locator('.ds-assert button').click();
    await expect(page.locator('.ds-whatif-part .ds-note')).toHaveText('Slots: {room is not JSON.');
    expect(errors).toEqual([]);
});

// ---- the call stack, Variables, Watch and console ----

/** The payload recording, stopped at the rule's first firing (s1). */
const openPayload = async page => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('/test/browser/debug.html?fixture=payload');
    await page.waitForFunction(() => window.dsDebug, null, { timeout: 60000 });
    await page.evaluate(async line => {
        const { session } = window.dsDebug;
        await session.setLineBreakpoints([{ line }]);
        await session.request('configurationDone');
        await session.request('continue');
    }, HOT_LINE);
    await expect(page.locator('.ds-stack-part .ds-thread-name')).toHaveText(['hot(r=s1)'], { timeout: 30000 });
    return errors;
};

/** On to the second firing (s2). */
const toSecond = async page => {
    await page.evaluate(() => window.dsDebug.session.request('continue'));
    await expect(page.locator('.ds-stack-part .ds-thread-name')).toHaveText(['hot(r=s2)'], { timeout: 30000 });
};

/** The value item named `name` directly in the list `within`. */
const item = (within, name) => within.locator(`:scope > li.ds-var[data-name="${name}"]`);
const row = li => li.locator(':scope > .ds-var-row');
const kids = li => li.locator(':scope > ul.ds-vars');

test("the call stack, and the picked frame's scopes opened down to a Json slot", async ({ page }) => {
    const errors = await openPayload(page);
    const stack = page.locator('.ds-stack-part');
    await expect(stack.locator('.ds-frame')).toHaveText([`emit Hot, line ${HOT_LINE}`, `rule hot, line ${HOT_LINE}`]);
    await expect(stack.locator('.ds-frame.sel')).toHaveText(`emit Hot, line ${HOT_LINE}`);

    const scopes = page.locator('.ds-variables-part ul.ds-scopes');
    await expect(scopes.locator(':scope > li.ds-scope > .ds-var-row .ds-var-name')).toHaveText(['Bindings', 'Working Memory', 'Agenda', 'Cache', 'Calls']);
    // Bindings opens by itself.
    const r = item(kids(item(scopes, 'Bindings')), 'r');
    await expect(row(r)).toHaveText(/r\s*:\s*Reading #1/);
    await row(r).locator('.ds-twisty').click();
    await expect(row(item(kids(r), 'sensor'))).toHaveText(/sensor\s*:\s*"s1"/);
    const data = item(kids(r), 'data');
    await expect(row(data)).toHaveText(/data\s*:\s*\{2\}/);
    await row(data).locator('.ds-twisty').click();
    await expect(kids(data).locator(':scope > li > .ds-var-row')).toHaveText([/c\s*:\s*25\.5/, /tags\s*:\s*\[2\]/]);
    await expect(row(data).locator('.ds-twisty')).toHaveAttribute('aria-expanded', 'true');

    // The rule's frame: Bindings alone.
    await stack.locator('.ds-frame', { hasText: 'rule hot' }).click();
    await expect(stack.locator('.ds-frame.sel')).toHaveText(`rule hot, line ${HOT_LINE}`);
    await expect(scopes.locator(':scope > li.ds-scope > .ds-var-row .ds-var-name')).toHaveText(['Bindings']);
    expect(errors).toEqual([]);
});

test('what was opened stays open at the next stop, with its new values', async ({ page }) => {
    const errors = await openPayload(page);
    const scopes = page.locator('.ds-variables-part ul.ds-scopes');
    const r = () => item(kids(item(scopes, 'Bindings')), 'r');
    await row(r()).locator('.ds-twisty').click();
    await row(item(kids(r()), 'data')).locator('.ds-twisty').click();
    await expect(kids(item(kids(r()), 'data')).locator(':scope > li > .ds-var-row').first()).toHaveText(/c\s*:\s*25\.5/);
    await toSecond(page);
    await expect(row(item(kids(r()), 'sensor'))).toHaveText(/sensor\s*:\s*"s2"/);
    await expect(kids(item(kids(r()), 'data')).locator(':scope > li > .ds-var-row')).toHaveText([/c\s*:\s*19/, /tags\s*:\s*\[0\]/]);
    expect(errors).toEqual([]);
});

test('a watch, a watch that fails to compile, each again at the next stop, and one removed', async ({ page }) => {
    const errors = await openPayload(page);
    const watch = page.locator('.ds-watch-part');
    for (const expression of ['r.sensor', '(']) {
        await watch.locator('input[name="expression"]').fill(expression);
        await watch.locator('button[type="submit"]').click();
    }
    await expect(watch.locator('li.ds-watch')).toHaveCount(2);
    const sensor = watch.locator('li.ds-watch[data-expression="r.sensor"] .ds-var-row');
    await expect(sensor).toHaveText(/r\.sensor\s*:\s*"s1"/);
    const bad = watch.locator('li.ds-watch[data-expression="("] li.ds-var');
    await expect(bad).toHaveClass(/bad/);
    await expect(bad).toContainText('unclosed bracket');

    await toSecond(page);
    await expect(sensor).toHaveText(/r\.sensor\s*:\s*"s2"/);
    await expect(bad).toHaveClass(/bad/);

    await watch.locator('li.ds-watch[data-expression="("] .ds-unwatch').click();
    await expect(watch.locator('li.ds-watch')).toHaveCount(1);
    expect(errors).toEqual([]);
});

test('the console: a value with its parts, an error, and the history', async ({ page }) => {
    const errors = await openPayload(page);
    const part = page.locator('.ds-output-part .ds-console-part');
    const input = part.locator('input[name="expression"]');
    await input.fill('r.data');
    await input.press('Enter');
    await expect(part.locator('.ds-console > li.ds-in')).toHaveText(['› r.data']);
    const out = part.locator('.ds-console > li.ds-out').first();
    await expect(out.locator('.ds-var-value').first()).toHaveText('{2}');
    await out.locator('.ds-twisty').first().click();
    await expect(out.locator('li.ds-var[data-name="c"] .ds-var-row')).toHaveText(/c\s*:\s*25\.5/);

    await input.fill('r.nope');
    await input.press('Enter');
    await expect(part.locator('.ds-console > li.ds-out').nth(1)).toHaveClass(/bad/);
    await expect(part.locator('.ds-console > li.ds-out').nth(1)).toContainText('DS_VALIDATE_UNKNOWN_SLOT');

    await input.press('ArrowUp');
    await expect(input).toHaveValue('r.nope');
    await input.press('ArrowUp');
    await expect(input).toHaveValue('r.data');
    await input.press('ArrowDown');
    await input.press('ArrowDown');
    await expect(input).toHaveValue('');
    expect(errors).toEqual([]);
});

// ---- a live engine's recording ----

test('a live session catches up: the replay starts over at entry, the breakpoint kept; a saved one has no control', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('/test/browser/debug.html?live=1');
    await page.waitForFunction(() => window.dsDebug, null, { timeout: 60000 });
    await page.evaluate(async line => {
        const { session } = window.dsDebug;
        await session.setLineBreakpoints([{ line }]);
        await session.request('configurationDone');
        await session.request('continue');
    }, RULE_LINE);
    await expect(page.locator('.ds-head')).toContainText('Stopped: breakpoint', { timeout: 30000 });
    await page.locator('.ds-catch-up').click();
    await expect(page.locator('.ds-live .ds-note')).toHaveText(/^Caught up: \d+ events, to 61\.000 s\. The replay starts over, the breakpoints kept\.$/, { timeout: 30000 });
    await expect(page.locator('.ds-head')).toHaveText(/^Stopped: entry/, { timeout: 30000 });
    await page.evaluate(() => window.dsDebug.session.request('continue'));
    await expect(page.locator('.ds-head')).toContainText('Stopped: breakpoint', { timeout: 30000 });
    // A session on a saved recording shows no catch-up.
    await page.goto('/test/browser/debug.html');
    await page.waitForFunction(() => window.dsDebug, null, { timeout: 60000 });
    await expect(page.locator('.ds-catch-up')).toHaveCount(0);
    expect(errors).toEqual([]);
});

// ---- the event log, step-in targets and restart ----

const WARM_LINE = CHAIN.split('\n').indexOf('rule warm:') + 1;

test('the event log: each kind ticked as the session moves, an untick, and a restart that keeps it', async ({ page }) => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('/test/browser/debug.html?fixture=chain');
    await page.waitForFunction(() => window.dsDebug, null, { timeout: 60000 });
    const part = page.locator('.ds-events-part');
    for (const kind of ['factAsserted', 'factRetracted', 'logicalFactFlipped', 'callMade']) {
        await part.locator(`input[name="${kind}"]`).check();
    }
    await expect(part.locator('.ds-note')).toHaveText('Each goes out while the session moves forward.');
    await page.evaluate(async line => {
        const { session } = window.dsDebug;
        await session.setLineBreakpoints([{ line }]);
        await session.request('configurationDone');
        await session.request('continue');
    }, WARM_LINE);
    const log = part.locator('.ds-events li');
    await expect(log).toHaveText([/1\.000 s\s*\+ #1 Temp\(room: "kitchen", c: 25\), by input/, /#1 Temp holds \(1 justifier\(s\)\)/], { timeout: 30000 });

    // Into tell, passing fan: Warm and Fan come in; then on, past tell's call and the retract.
    await page.evaluate(async () => {
        const { session } = window.dsDebug;
        const [, tell] = await session.stepInTargets();
        await session.stepInto(tell.id);
        await session.request('next');
    });
    await expect(log.filter({ hasText: 'call notify.send n text: "kitchen", from !3' })).toHaveCount(1, { timeout: 30000 });
    await expect(log.filter({ hasText: '− #3 Fan, by support lost' })).toHaveCount(1);
    await expect(page.locator('.ds-events li[data-kind="factAsserted"]')).toHaveCount(3);

    // Unticked, a kind goes no more; a restart keeps the choice.
    await part.locator('input[name="logicalFactFlipped"]').uncheck();
    await part.locator('.ds-events-clear').click();
    await expect(log).toHaveCount(0);
    await page.evaluate(async () => {
        const { session } = window.dsDebug;
        await session.request('restart');
        await session.request('continue');
    });
    await expect(page.locator('.ds-head')).toContainText('Stopped: breakpoint', { timeout: 30000 });
    await expect(log).toHaveText([/\+ #1 Temp/]);
    expect(errors).toEqual([]);
});
