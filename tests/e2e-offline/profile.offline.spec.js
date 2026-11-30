// A person edits their own profile: name and personal details save straight away; changing the sign-in email
// asks for the current password, and a wrong one is refused with nothing changed.
import { chromium, devices, expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS } from '../helpers/operationalFixtures.js';
import { FIELD_PERMS, createFakeNetwork, meFor } from './fakeNetwork.js';
import { istDate } from '../../src/utils/businessDate.js';

const BASE = `http://localhost:${process.env.E2E_PORT || '4175'}/`;
const EMAIL = 'profile.e2e@example.com';
const net = createFakeNetwork({
  users: { [EMAIL]: meFor({ id: IDS.supervisor, name: 'Ravi Kumar', email: EMAIL, roleId: 4, divisionId: IDS.division, perms: FIELD_PERMS }) },
  today: istDate(new Date()),
});

let dir;
test.beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'swachh-profile-')); });
test.afterAll(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* Windows lock */ } });

test('edit your own profile; the sign-in email needs the current password', async () => {
  const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
  const context = await chromium.launchPersistentContext(dir, { ...pixel, baseURL: BASE });
  await net.install(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/#/login');
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('E2e-Password-1');
  await page.getByLabel('Security code', { exact: true }).fill('12345');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Ravi' })).toBeVisible({ timeout: 60_000 });

  await page.goto('/#/profile/edit');
  const save = page.getByRole('button', { name: 'Save profile' });
  await expect(save).toBeDisabled(); // nothing changed yet
  await page.getByLabel('Name', { exact: true }).fill('Ravi K. Sharma');
  await page.getByLabel('Address').fill('12 Station Road, Jabalpur');
  await expect(page.getByLabel('Current password')).toHaveCount(0); // no credential changed
  await save.click();
  await expect(page.getByText('Profile saved.')).toBeVisible();

  // The sign-in email is a credential: the current password is asked for, and a wrong one is refused.
  await page.getByLabel('Email').fill('ravi.new@example.com');
  await expect(page.getByLabel('Current password')).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByLabel('Current password').fill('not-my-password');
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Your current password is not correct.' }).first()).toBeVisible();
  await page.getByLabel('Current password').fill('E2e-Password-1');
  await save.click();
  await expect(page.getByText('Profile saved.')).toBeVisible();

  // The profile shows the new details.
  await page.goto('/#/profile');
  const main = page.getByRole('main');
  await expect(main.getByText('Ravi K. Sharma')).toBeVisible();
  await expect(main.getByText('ravi.new@example.com')).toBeVisible();
  await expect(main.getByText('12 Station Road, Jabalpur')).toBeVisible();
  await context.close();
});
