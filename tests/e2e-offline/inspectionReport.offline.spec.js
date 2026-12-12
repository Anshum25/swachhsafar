// The inspection report in the real app: every round with the phases ticked in Train Master, one row per coach with
// its photos together, a photo opening large, the status Done, and a PDF with the photos in it.
import { chromium, expect, test } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS, uid } from '../helpers/operationalFixtures.js';
import { FIELD_PERMS, createFakeNetwork, meFor } from './fakeNetwork.js';
import { istDate } from '../../src/utils/businessDate.js';

const EMAIL = 'inspection-report.e2e@example.com';
const TODAY = istDate(new Date());
const ADDRESS = '49200, Shivanand Nagar Rd, Saptgiri Colony, Shivanand Nagar, Raipur, Chhattisgarh 492008, India';
const ME = meFor({ id: IDS.supervisor, name: 'Ravi Kumar', email: EMAIL, roleId: 2, divisionId: IDS.division,
  perms: [...new Set([...FIELD_PERMS, 'reports.read', 'reports.inspection_list'])] });

const slots = ['A1', 'A2', 'B1'].flatMap((coach) => [1, 2].flatMap((day) => [1, 2].map((round) => ({ coach, day, round }))));
const REPORT = {
  train: null, truncated: false,
  items: slots.map((s, i) => ({
    id: uid(700 + i), at: `${TODAY}T16:25:06+05:30`, train_no: '18237', train_name: 'CHHATTISGARH EXP', journey_date: TODAY, journey_id: IDS.journey,
    coach_code: s.coach, comments: null, phase: 'A', day: s.day, round: s.round, photo_media_id: uid(800 + i), video_media_id: null, inspector: 'Kalesh Kumar',
    verification_status: i ? 'verified' : 'rejected', latitude: 21.268871, longitude: 81.632751, location_name: ADDRESS,
  })),
  journeys: [{ id: IDS.journey, train_no: '18237', train_name: 'CHHATTISGARH EXP', linked_train_no: null, linked_train_name: null, journey_date: TODAY, end_date: TODAY,
    days: 4, inspection_columns: 4, before_inspection_enabled: false, after_inspection_enabled: true, coaches: ['A1', 'A2', 'B1'] }],
};

test('inspection report: every round, a coach per row, photos open large, Done', async ({}, testInfo) => {
  const dir = mkdtempSync(join(tmpdir(), 'swachh-insp-report-'));
  const context = await chromium.launchPersistentContext(dir, {
    viewport: { width: 1366, height: 900 }, baseURL: `http://localhost:${process.env.E2E_PORT || '4175'}/`, acceptDownloads: true,
    geolocation: { latitude: 28.6139, longitude: 77.209, accuracy: 15 }, permissions: ['geolocation'],
  });
  try {
    await createFakeNetwork({ users: { [EMAIL]: ME }, today: TODAY }).install(context);
    await context.route('**/api/v1/reports/inspection-list**', (route) => route.fulfill({ json: REPORT }));
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto('/#/login');
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
    // A portrait phone photo, drawn in the browser (or the file named in E2E_PHOTO).
    const photo = process.env.E2E_PHOTO ? readFileSync(process.env.E2E_PHOTO) : Buffer.from(await page.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 960, height: 1280 });
      c.getContext('2d').fillRect(0, 0, 960, 1280);
      return c.toDataURL('image/jpeg').split(',')[1];
    }), 'base64');
    await context.route('**/api/v1/media/**', (route) => {
      const link = new URL(route.request().url()).pathname;
      return route.fulfill(link.endsWith('/download') ? { json: { url: link.replace(/download$/, 'file') } } : { contentType: 'image/jpeg', body: photo });
    });
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('E2e-Password-1');
    await page.getByLabel('Security code', { exact: true }).fill('12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi' })).toBeVisible();
    await page.goto('/#/reports');
    const tab = page.getByRole('tab', { name: 'Inspection list' });
    if (await tab.count()) await tab.click();

    const sheet = page.getByTestId('inspection-sheet');
    await expect(sheet.getByRole('columnheader')).toHaveText(['Coach', 'Round 1', 'Round 2', 'Round 3', 'Round 4', 'A', 'A', 'A', 'A']);
    const image = sheet.getByRole('img', { name: 'Photo' }).first();
    await expect(image).toBeVisible();
    await expect(sheet.getByRole('row', { name: /^A1/ }).getByRole('img', { name: 'Photo' })).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath('sheet.png') });

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PDF', exact: true }).click();
    const pdf = testInfo.outputPath('sheet.pdf');
    await (await download).saveAs(pdf);
    expect(readFileSync(pdf).toString('latin1').match(/\/Subtype \/Image/g)?.length).toBeGreaterThan(0);

    await image.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Done', { exact: true })).toBeVisible();
    await expect(dialog.getByText(ADDRESS)).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'Inspection photo' })).toBeVisible();
    await expect.poll(async () => (await dialog.getByRole('img', { name: 'Inspection photo' }).boundingBox()).height).toBeGreaterThan(500);
    await page.screenshot({ path: testInfo.outputPath('photo.png') });
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Done', exact: true })).toHaveCount(slots.length);
    await expect(page.getByText(/^(Verified|Rejected)$/)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('list.png') });
  } finally {
    await context.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
});
