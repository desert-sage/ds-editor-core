// SPDX-FileCopyrightText: 2026 Dan Finster and the Desert Sage Contributors
// SPDX-License-Identifier: BSD-4-Clause OR AGPL-3.0-or-later
// The browser tests: Chromium against the repository's own server, after
// `npm run build` (the page loads dist/).
import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: 'test/browser',
    testMatch: '*.spec.mjs',
    timeout: 120000,
    reporter: 'list',
    use: { baseURL: 'http://127.0.0.1:4178', browserName: 'chromium' },
    webServer: {
        command: 'node test/browser/serve.mjs 4178',
        url: 'http://127.0.0.1:4178/test/browser/views.html',
        reuseExistingServer: false,
    },
});
