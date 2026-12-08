// Verifies that navigating to a specific journey's feedback (#/feedback/journey/<id>) shows only
// that journey and hides the Journey selector dropdown across Passenger, Railway official and Records tabs,
// even when multiple active journeys exist on the device.
import { chromium, devices, expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS, changesFixture, journeyOut, uid } from '../helpers/operationalFixtures.js';
import { FIELD_PERMS, createFakeNetwork, meFor } from './fakeNetwork.js';
import { addDays, istDate } from '../../src/utils/businessDate.js';

const BASE = `http://localhost:${process.env.E2E_PORT || '4175'}/`;
const EMAIL = 'feedback-scope.e2e@example.com';
const TODAY = istDate(new Date());
const SECOND_JOURNEY_ID = uid(29);
const ME = meFor({
  id: IDS.supervisor,
  name: 'Ravi Kumar',
  email: EMAIL,
  roleId: 4,
  divisionId: IDS.division,
  perms: FIELD_PERMS,
});

const net = createFakeNetwork({ users: { [EMAIL]: ME }, today: TODAY });

test('feedback for a selected journey hides the journey dropdown across all tabs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'swachh-fb-scope-'));
  const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
  const context = await chromium.launchPersistentContext(dir, {
    ...pixel,
    baseURL: BASE,
    geolocation: { latitude: 28.6139, longitude: 77.209, accuracy: 15 },
    permissions: ['geolocation'],
  });
  try {
    await net.install(context);
    // Add a second active journey via /sync/changes override so list.length > 1.
    const secondJourney = journeyOut(SECOND_JOURNEY_ID, TODAY, addDays(TODAY, 3), {
      train_no: '20847',
      train_name: 'MCTM Udhampur SF Express',
      linked_train_no: '20848',
      operational_days: 4,
      railway_feedback_target: 2,
    });
    // Its plan: 2 railway feedbacks up (days 1-2) and 2 down (days 3-4).
    const leg = (direction, train_no, first_day, last_day) => ({ direction, train_no, first_day, last_day, origin_code: 'A', destination_code: 'B' });
    await context.route(`**/api/v1/journeys/${SECOND_JOURNEY_ID}/feedback-plan`, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        feedback_enabled: true, feedback_from_day: 1, feedback_to_day: null, targets_active: false, railway_target: 2,
        legs: [leg(1, '20847', 1, 2), leg(2, '20848', 3, 4)],
        days: [1, 1, 2, 2].map((direction, i) => ({ journey_day: i + 1, direction })),
      }),
    }));
    await context.route('**/api/v1/sync/changes**', async (route) => {
      const base = changesFixture(TODAY);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...base, journeys: [...base.journeys, secondJourney] }),
      });
    });

    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto('/#/login');
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('E2e-Password-1');
    await page.getByLabel('Security code', { exact: true }).fill('12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi' })).toBeVisible();

    await page.goto('/#/journeys');
    await expect(page.getByText('MCTM Udhampur SF Express').first()).toBeVisible({ timeout: 60_000 });

    // Unscoped /#/feedback shows the Journey dropdowns when multiple active journeys exist.
    await page.goto('/#/feedback');
    await expect(page.getByRole('combobox', { name: 'Journey', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Railway official' }).click();
    await expect(page.getByRole('combobox', { name: 'Journey', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'Records' }).click();
    await expect(page.getByRole('combobox', { name: 'Journey filter', exact: true })).toBeVisible();

    // Selecting a specific journey (#/feedback/journey/<id>) hides the dropdown and shows only that journey.
    await page.goto(`/#/feedback/journey/${SECOND_JOURNEY_ID}`);
    await expect(page.getByText('MCTM Udhampur SF Express · 20847')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Journey', exact: true })).toHaveCount(0);

    await page.getByRole('tab', { name: 'Railway official' }).click();
    await expect(page.getByText('MCTM Udhampur SF Express · 20847')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Journey', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Railway feedback F1, / })).toBeVisible();
    // Train Master asks for 2: two on the up train, two on the down train (locked until it runs).
    for (const name of ['F1, open', 'F2, open', 'F3, not open yet', 'F4, not open yet']) {
      await expect(page.getByRole('button', { name: `Railway feedback ${name}` })).toBeVisible();
    }
    await expect(page.getByTestId('railway-target')).toHaveText('Completed 0 of 4');
    await page.screenshot({ path: test.info().outputPath('railway-target.png') });

    await page.getByRole('tab', { name: 'Records' }).click();
    await expect(page.getByRole('combobox', { name: 'Journey filter', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Railway official' }).click();
    await expect(page.getByRole('combobox', { name: 'Journey filter', exact: true })).toHaveCount(0);

    expect(net.server.cspViolations).toEqual([]);
  } finally {
    await context.close();
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch { /* Windows lock */ }
  }
});
