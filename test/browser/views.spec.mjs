// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The views in a real browser, as a host page embeds them: DS opened in the
// page reads the test recording (fixtures/record.mjs) and replays it. The
// timeline lists its 11 events, picking one shows working memory after it and
// the network where a replay stops, the keys move the pick, a pump picks its
// last event, a picked fact gets the engine's match trace and justifiers,
// refraction shows where the replay stops, and without the program the
// engine's views say what they need.
import { test, expect } from '@playwright/test';

const open = async (page, query = '') => {
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(`/test/browser/views.html${query}`);
    await page.waitForFunction(() => window.dsViews, null, { timeout: 60000 });
    return errors;
};

const rows = page => page.locator('.ds-memory tbody tr:not(.empty)');
const event = (page, n) => page.locator(`.ds-timeline li[data-index="${n - 1}"]`);

test('the timeline, and the end of the recording picked', async ({ page }) => {
    const errors = await open(page);
    await expect(page.locator('.ds-head')).toContainText('11 events · 2 pumps');
    await expect(page.locator('.ds-timeline li')).toHaveCount(11);
    await expect(event(page, 2)).toContainText('assert #1 Temp(room: "kitchen", c: 25)');
    await expect(event(page, 11)).toHaveAttribute('aria-selected', 'true');
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator('.ds-memory tbody')).toContainText('no facts');
    await expect(page.locator('.ds-network-part .ds-note')).toHaveText('The network after event 11, replayed.');
    expect(errors).toEqual([]);
});

test('an event inside a pump: working memory after it, the network once the pump is done', async ({ page }) => {
    const errors = await open(page);
    await event(page, 5).click();
    await expect(event(page, 5)).toHaveAttribute('aria-selected', 'true');
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).nth(1)).toContainText('Warm');
    await expect(rows(page).nth(1)).toContainText('warm');
    await expect(page.locator('.ds-pumps li').first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ds-network-part .ds-note')).toContainText('after event 7, replayed: a replay stops before an input');
    const warm = page.locator('.ds-net .n.terminal', { hasText: 'warm' });
    await expect(warm).toHaveCount(1);
    await expect(page.locator('.ds-net .n.alpha', { hasText: 'occupancy 1' }).first()).toBeVisible();
    await warm.click();
    await expect(page.locator('.ds-net-detail')).toBeVisible();
    await expect(page.locator('.ds-net-detail')).toContainText('terminal');
    expect(errors).toEqual([]);
});

test('the keys move the pick', async ({ page }) => {
    await open(page);
    await page.locator('.ds-timeline').focus();
    await page.keyboard.press('Home');
    await expect(event(page, 1)).toHaveAttribute('aria-selected', 'true');
    await expect(rows(page)).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(event(page, 2)).toHaveAttribute('aria-selected', 'true');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Temp');
    await expect(page.locator('.ds-network-part .ds-note')).toHaveText('The network after event 2, replayed.');
    expect(await page.evaluate(() => window.dsViews.inspector.picked())).toBe(1);
});

test('a pump picks its last event', async ({ page }) => {
    await open(page);
    await page.locator('.ds-pumps li').first().click();
    await expect(event(page, 7)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ds-pumps li').first()).toContainText('fires warm');
    await expect(page.locator('.ds-pumps li').first()).toContainText('calls notify.send(text: "kitchen")');
    await expect(page.locator('.ds-pumps li').nth(1)).toContainText('no rule fired');
});

test('a fact picked: its path through the network, and what holds it up', async ({ page }) => {
    const errors = await open(page);
    const why = page.locator('.ds-why');
    await expect(why).toBeHidden();
    await event(page, 5).click();
    await rows(page).nth(1).click();
    await expect(rows(page).nth(1)).toHaveClass(/sel/);
    await expect(why).toBeVisible();
    await expect(why.locator('h4')).toHaveText('Fact #2');
    await expect(why).toContainText("The engine's answers after event 7.");
    await expect(why).toContainText('1 activation(s) hold this fact.');
    await expect(why.locator('.ds-table').nth(1).locator('tbody tr')).toHaveText([/warm/]);
    // No rule matches on Warm, so no alpha node sees it.
    await expect(why).toContainText("No alpha node tests this fact's schema.");

    // The reading, with the keys: the rule's alpha nodes saw it, and the host
    // asserted it, so no rule holds it.
    await rows(page).first().focus();
    await page.keyboard.press('Enter');
    await expect(why.locator('h4')).toHaveText('Fact #1');
    await expect(why).toContainText('alpha node(s) saw this fact.');
    await expect(why.locator('.ds-table').first().locator('tbody tr')).not.toHaveCount(0);
    await expect(why).toContainText('No rule holds it: it was asserted, not derived logically.');

    // After the retract, Warm is still in working memory, and gone where the
    // replay stops, once its withdrawal is through.
    await event(page, 9).click();
    await expect(rows(page)).toHaveCount(1);
    await rows(page).first().click();
    await expect(why).toContainText('Fact #2 has left working memory after event 10, where the replay stops.');
    expect(errors).toEqual([]);
});

test('what refraction blocks where the replay stops', async ({ page }) => {
    await open(page);
    const refract = page.locator('.ds-refract-part');
    await expect(refract.locator('.ds-note')).toHaveText('after event 11: no activation is refracted.');
    await event(page, 5).click();
    await expect(refract.locator('.ds-note')).toHaveText(
        'after event 7: 1 activation(s) have fired and do not fire again for the same facts.',
    );
    await expect(refract.locator('tbody tr')).toHaveCount(1);
    await expect(refract.locator('tbody tr').first()).toContainText('warm');
    await expect(refract.locator('tbody tr').first()).toContainText('#1');
});

test('the timers: the cooldown and the TTLs, by when each ends', async ({ page }) => {
    const errors = await open(page, '?rec=timed');
    const timers = page.locator('.ds-timers-part');
    const at = n => page.locator(`.ds-timeline li[data-index="${n - 1}"]`);
    // The events: 1 clock, 2 assert kitchen, 3 pump, then the rule's firing,
    // up to the clock to 11 s.
    await at(2).click();
    await expect(timers.locator('.ds-note')).toHaveText(
        /^after event 2, at \+0\.000 s: 1 timer\(s\) run\. Pending after timers are not listed/,
    );
    await expect(timers.locator('tbody tr')).toHaveText([/ttl\s*#1 Motion\s*\+30\.000 s\s*30\.000 s/]);
    const second = await page.evaluate(() =>
        window.dsViews.inspector.recording.events.findIndex((e, i) => i > 0 && e.kind === 'clock'),
    );
    await at(second).click();
    await expect(timers.locator('tbody tr')).toHaveText([
        /ttl\s*#1 Motion\s*\+30\.000 s/,
        /cooldown\s*alarm\s*\+300\.000 s\s*300\.000 s/,
    ]);
    // At the end, both readings have expired; the cooldown runs on.
    await at(await page.locator('.ds-timeline li').count()).click();
    await expect(timers.locator('tbody tr')).toHaveText([/cooldown\s*alarm\s*\+300\.000 s\s*230\.000 s/]);
    expect(errors).toEqual([]);
});

test('the changes between a marked point and the picked one', async ({ page }) => {
    const errors = await open(page);
    const changes = page.locator('.ds-changes-part');
    await expect(changes.locator('.ds-note')).toHaveText(
        'Mark a point, then pick another: what entered and left working memory between them.',
    );
    await event(page, 1).click();
    await changes.locator('.ds-mark').click();
    await expect(changes.locator('.ds-mark')).toHaveText('Marked after event 1: mark again');
    await event(page, 7).click();
    await expect(changes.locator('.ds-note')).toHaveText('From after event 1 to after event 7: 2 in, 0 out.');
    await expect(changes.locator('.ds-table').first().locator('tbody tr')).toHaveText([
        /2\s*#1 Temp\(room: "kitchen", c: 25\)\s*host/,
        /5\s*#2 Warm\(room: "kitchen"\)\s*warm/,
    ]);
    // Picked before the mark: the same changes the other way round.
    await event(page, 11).click();
    await changes.locator('.ds-mark').click();
    await event(page, 7).click();
    await expect(changes.locator('.ds-note')).toHaveText('From after event 7 to after event 11: 0 in, 2 out.');
    await expect(changes.locator('.ds-table').nth(1).locator('tbody tr')).toHaveText([
        /9\s*#1 Temp/,
        /10\s*#2 Warm/,
    ]);
    expect(errors).toEqual([]);
});

test('without the program, the engine views say what they need', async ({ page }) => {
    const errors = await open(page, '?dsc=0');
    await expect(page.locator('.ds-timeline li')).toHaveCount(11);
    const needs = 'This needs the program the recording was made with.';
    await expect(page.locator('.ds-network-part .ds-note')).toHaveText(needs);
    await expect(page.locator('.ds-refract-part .ds-note')).toHaveText(needs);
    await expect(page.locator('.ds-timers-part .ds-note')).toHaveText(needs);
    await expect(page.locator('.ds-net .n')).toHaveCount(0);
    await event(page, 5).click();
    await rows(page).first().click();
    await expect(page.locator('.ds-why')).toContainText(needs);
    expect(errors).toEqual([]);
});
