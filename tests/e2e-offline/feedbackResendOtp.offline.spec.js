// Verifies the passenger feedback "Resend" OTP flow on step 3 (Comments): the Resend button opens a
// "Confirm mobile number" dialog with one field, pre-filled with the mobile typed on step 1 (kept in this
// tab's session storage) or empty when the device no longer has it; an invalid number is refused on the
// device, and a corrected number is posted as {"mobile": ...} to .../send-otp and the screen then shows its mask.
import { chromium, devices, expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS, uid } from '../helpers/operationalFixtures.js';
import { FIELD_PERMS, createFakeNetwork, meFor } from './fakeNetwork.js';
import { istDate } from '../../src/utils/businessDate.js';

const BASE = `http://localhost:${process.env.E2E_PORT || '4175'}/`;
const EMAIL = 'feedback-resend.e2e@example.com';
const TODAY = istDate(new Date());
const ME = meFor({
  id: IDS.supervisor,
  name: 'Ravi Kumar',
  email: EMAIL,
  roleId: 4,
  divisionId: IDS.division,
  perms: FIELD_PERMS,
});

const net = createFakeNetwork({ users: { [EMAIL]: ME }, today: TODAY });

// Backend models/feedback.py mobile_masked: first 2 digits + XXXXXX + last 2.
const maskOf = (mobile) => `${mobile.slice(0, 2)}XXXXXX${mobile.slice(-2)}`;
const INVALID = 'Enter a 10-digit Indian mobile number (starts with 6–9).';

// A draft passenger record of the fixture journey (coach B1, AC) collected by the signed-in user: PNR
// valid, OTP sent, so the questions are open and step 3 shows the OTP field with its Resend button.
function draftRecord(id, mobileMasked) {
  const now = new Date().toISOString();
  return {
    id, journey_id: IDS.journey, division_id: IDS.division, bank_id: IDS.passengerBank, coach_code: 'B1', coach_class: 'AC',
    journey_day: 1, round_no: null, feedback_date: TODAY, passenger_name: 'Asha Verma', mobile_masked: mobileMasked,
    pnr: '4512345678', seat_no: '23', status: 'draft', pnr_status: 'valid', otp_status: 'sent', void_reason: null,
    comments: null, voice_media_id: null, ratings: [], collected_by_id: IDS.supervisor, device_timestamp: now,
    server_timestamp: now, verified_at: null, completed_at: null, direction: null, train_no: '12951', coach_source: null,
    coach_verified: false, pnr_journey_date: null, boarding_code: null, alighting_code: null, pnr_train_name: null,
    pnr_class: null, pnr_booking_status: null, pnr_coach: null, pnr_berth_no: null, pnr_berth_code: null,
    pnr_chart_prepared: null, pnr_source: null, pnr_details: null, temp_otp: null, otp_agree_allowed: false,
    sync_status: 'synced',
  };
}

// The active passenger bank's questions for an AC coach (GET /feedback/questions, backend QuestionOut).
const QUESTIONS = net.masters.banks.find((b) => b.id === IDS.passengerBank).questions
  .filter((q) => q.applies_ac)
  .map((q) => ({ applies_gen: true, answer_type: 'rating', options: null, ...q }));

// Answers GET /feedback/passenger/<id>, GET /feedback/questions and POST .../send-otp for one record;
// the server keeps the mobile it was last given and every send-otp body is recorded.
async function serveRecord(context, id) {
  const record = { mask: '91XXXXXX89', sends: [] };
  await context.route('**/api/v1/feedback/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'GET' && path === `/feedback/passenger/${id}`) return json(draftRecord(id, record.mask));
    if (req.method() === 'GET' && path === '/feedback/questions') return json(QUESTIONS);
    if (req.method() === 'POST' && path === `/feedback/passenger/${id}/send-otp`) {
      const raw = req.postData();
      record.sends.push(raw);
      const mobile = raw ? JSON.parse(raw).mobile : null;
      if (mobile) record.mask = maskOf(mobile);
      return json({
        otp_status: 'sent',
        expires_at: new Date(Date.now() + 300_000).toISOString(),
        resend_available_at: new Date(Date.now() + 60_000).toISOString(),
        sends_remaining: 3,
        mobile_masked: record.mask,
      });
    }
    return route.fallback();
  });
  return record;
}

async function withSignedInPhone(run) {
  const dir = mkdtempSync(join(tmpdir(), 'swachh-fb-resend-'));
  const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
  const context = await chromium.launchPersistentContext(dir, {
    ...pixel,
    baseURL: BASE,
    geolocation: { latitude: 28.6139, longitude: 77.209, accuracy: 15 },
    permissions: ['geolocation'],
  });
  try {
    await net.install(context);
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto('/#/login');
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
    await page.getByLabel('Email').fill(EMAIL);
    await page.getByLabel('Password', { exact: true }).fill('E2e-Password-1');
    await page.getByLabel('Security code', { exact: true }).fill('12345');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, Ravi' })).toBeVisible();
    // The first pull has stored the fixture journeys on the device.
    await page.goto('/#/journeys');
    await expect(page.getByText('Mumbai Rajdhani').first()).toBeVisible({ timeout: 60_000 });
    await run(context, page);
    expect(net.server.cspViolations).toEqual([]);
  } finally {
    await context.close();
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch { /* Windows lock */ }
  }
}

// Step 2 (every required question answered) to step 3 (Comments), where the OTP field and Resend are.
async function openComments(page) {
  await expect(page.getByText('Verification code sent to 91XXXXXX89.')).toBeVisible();
  for (const q of QUESTIONS.filter((x) => x.required)) {
    await page.getByRole('radiogroup', { name: `Answer for question ${q.position}` }).getByRole('radio', { name: '4' }).click();
  }
  await page.getByRole('button', { name: 'Next: Comments' }).click();
  await expect(page.getByRole('heading', { name: 'Comments' })).toBeVisible();
  await expect(page.getByText('The 6-digit code sent to 91XXXXXX89')).toBeVisible();
}

test('Resend asks to confirm the mobile, pre-filled from step 1, and sends the code to the corrected number', async () => {
  const id = uid(90);
  await withSignedInPhone(async (context, page) => {
    const record = await serveRecord(context, id);
    // What PassengerStart keeps after step 1 for this record.
    await page.evaluate(([key, mobile]) => sessionStorage.setItem(key, mobile), [`swachh.feedback.mobile:${id}`, '9123456789']);
    await page.goto(`/#/feedback/passenger/${id}`);
    await openComments(page);

    await page.getByRole('button', { name: 'Resend', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm mobile number' });
    await expect(dialog).toBeVisible();
    const field = dialog.getByTestId('confirm-mobile');
    await expect(field).toHaveCount(1); // one field
    await expect(dialog.locator('input')).toHaveCount(1);
    await expect(field).toHaveValue('9123456789');
    expect(record.sends).toEqual([]); // opening the dialog sends nothing

    // An invalid number is refused on the device; nothing goes to the server.
    await field.fill('5123456789');
    await dialog.getByRole('button', { name: 'Resend OTP' }).click();
    await expect(dialog.getByText(INVALID)).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(record.sends).toEqual([]);

    // A corrected number: the hint says the record's mobile changes, and the code goes to it.
    await field.fill('9876543210');
    await expect(dialog.getByText(INVALID)).toHaveCount(0);
    await expect(dialog.getByText('The feedback\'s mobile changes from 91XXXXXX89 to this number.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Resend OTP' }).click();
    await expect(dialog).toBeHidden();
    expect(record.sends).toHaveLength(1);
    expect(JSON.parse(record.sends[0])).toEqual({ mobile: '9876543210' });

    // The page now shows the new number's mask (from the reloaded record) and no longer the old one.
    await expect(page.getByText('The 6-digit code sent to 98XXXXXX10')).toBeVisible();
    await expect(page.getByText(/Seat 23 · PNR 4512345678 · 98XXXXXX10/)).toBeVisible();
    await expect(page.getByText(/91XXXXXX89/)).toHaveCount(0);
    await expect(page.getByText('3 resends left', { exact: false })).toBeVisible();
    // The confirmed number is remembered for the next resend.
    expect(await page.evaluate((key) => sessionStorage.getItem(key), `swachh.feedback.mobile:${id}`)).toBe('9876543210');
    await page.getByRole('button', { name: 'Resend', exact: true }).click();
    await expect(dialog.getByTestId('confirm-mobile')).toHaveValue('9876543210');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(record.sends).toHaveLength(1);
  });
});

test('Resend with no mobile kept on this device opens the field empty and names the masked number on record', async () => {
  const id = uid(91);
  await withSignedInPhone(async (context, page) => {
    const record = await serveRecord(context, id);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), `swachh.feedback.mobile:${id}`)).toBeNull();
    await page.goto(`/#/feedback/passenger/${id}`);
    await openComments(page);

    await page.getByRole('button', { name: 'Resend', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm mobile number' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('confirm-mobile')).toHaveValue('');
    await expect(dialog.getByText(/On record: 91XXXXXX89\./)).toBeVisible();
    // Typed with nothing pre-filled: a number that fits the mask is a plain confirmation; one that does not
    // is flagged as a change.
    const field = dialog.getByTestId('confirm-mobile');
    await field.fill('9123456789');
    await expect(dialog.getByText(/On record: 91XXXXXX89\./)).toBeVisible();
    await field.fill('9876543210');
    await expect(dialog.getByText('The feedback\'s mobile changes from 91XXXXXX89 to this number.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(record.sends).toEqual([]);
  });
});
