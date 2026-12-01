// Station activities (garbage collection, carriage watering) end to end, in Chromium, against the production
// build. The camera is Chromium's fake device (--use-fake-device-for-media-stream), so the real getUserMedia
// path runs; there is no file input to cheat with.
//
// Scenario: sign in and pull online -> airplane mode -> Garbage: capture a station (remarks, saved on the
// device, station Done) -> Watering: capture a station, add an emergency station, Garbage unchanged -> GPS denied: a station is saved and
// flagged -> reconnect with the first acknowledgement lost (the app "dies" mid-sync) -> photos upload, the rest
// is acknowledged -> relaunch -> the lost one is resent and the server keeps exactly one record per capture ->
// a crew mate's record pulled from the server makes another station Done -> a user without the rights sees
// neither module.
import { chromium, devices, expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IDS, changesFixture, uid } from '../helpers/operationalFixtures.js';
import { FIELD_PERMS, createFakeNetwork, meFor } from './fakeNetwork.js';
import { istDate } from '../../src/utils/businessDate.js';

const BASE = `http://localhost:${process.env.E2E_PORT || '4175'}/`;
const TODAY = istDate(new Date());
const SUP_EMAIL = 'supervisor.stations@example.com';
const JAN_EMAIL = 'janitor.stations@example.com';
const STATION_PERMS = ['garbage.submit', 'garbage.read', 'watering.submit', 'watering.read'];
const SUP = meFor({ id: IDS.supervisor, name: 'Ravi Kumar', email: SUP_EMAIL, roleId: 4, divisionId: IDS.division, perms: [...FIELD_PERMS, ...STATION_PERMS] });
const JAN = meFor({ id: IDS.janitor1, name: 'Sunita Devi', email: JAN_EMAIL, roleId: 5, divisionId: IDS.division, perms: FIELD_PERMS });
const TASK = { adi: uid(6101), brc: uid(6102), brcBack: uid(6103), nd: uid(6104) };
const T = new Date().toISOString();

const task = (id, code, name, extra = {}) => ({
  id, journey_id: IDS.journey, activity_type: 'garbage', direction: 1, train_id: IDS.train, train_no: '12951', station_code: code,
  station_name: name, seq: 1, planned_date: TODAY, planned_arrival: '07:30', planned_departure: '07:35', is_active: true, updated_at: T, ...extra,
});
// The trains' route: what an emergency station is chosen from on the device.
const ROUTE = [{ code: 'ADI', name: 'Ahmedabad Jn' }, { code: 'ND', name: 'Nadiad Jn' }, { code: 'BRC', name: 'Vadodara Jn' }, { code: 'BCT', name: 'Mumbai Central' }];
const STATION_CHANGES = {
  trains: changesFixture(TODAY).trains.map((t) => ({ ...t, route_stations: ROUTE, attendance_station_count: null })),
  train_activities: [
    { train_id: IDS.train, activity_type: 'garbage', enabled: true, remarks_required: false, updated_at: T },
    { train_id: IDS.linkedTrain, activity_type: 'garbage', enabled: true, remarks_required: false, updated_at: T },
    { train_id: IDS.train, activity_type: 'watering', enabled: true, remarks_required: false, updated_at: T },
  ],
  train_activity_stations: [],
  journey_station_tasks: [
    task(TASK.brc, 'BRC', 'Vadodara Jn', { seq: 1 }), task(TASK.adi, 'ADI', 'Ahmedabad Jn', { seq: 2 }), // done in this order
    task(TASK.brcBack, 'BRC', 'Vadodara Jn', { seq: 3, direction: 2, train_id: IDS.linkedTrain, train_no: '12952' }),
    task(TASK.nd, 'ND', 'Nadiad Jn', { activity_type: 'watering', seq: 1 }),
  ],
};

const net = createFakeNetwork({ users: { [SUP_EMAIL]: SUP, [JAN_EMAIL]: JAN }, today: TODAY, stationActivities: STATION_CHANGES });
const { server } = net;

async function launch(dir, { offline = false } = {}) {
  const { defaultBrowserType, ...pixel } = devices['Pixel 7'];
  const context = await chromium.launchPersistentContext(dir, {
    ...pixel, baseURL: BASE, offline, geolocation: { latitude: 22.3108, longitude: 73.1811, accuracy: 12 },
    permissions: ['geolocation', 'camera'],
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  await net.install(context);
  return context;
}

async function signIn(page, email) {
  await page.goto('/#/login');
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 30_000 });
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('E2e-Password-1');
  await page.getByLabel('Security code', { exact: true }).fill('12345');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.goto('/#/journeys');
  await expect(page.getByText('Mumbai Rajdhani').first()).toBeVisible({ timeout: 60_000 });
}

const toast = (page, text) => expect(page.getByTestId('toast').filter({ hasText: text }).first()).toBeVisible();
const counter = (page) => page.getByTestId('station-counter');

// Tap a station, take a photo with the live camera, add remarks, save.
async function captureStation(page, station, { remarks = null, expectNoLocation = false } = {}) {
  await page.getByRole('button', { name: `Capture ${station} pending` }).first().click();
  const camera = page.getByRole('dialog', { name: station });
  await expect(camera).toBeVisible();
  await expect(camera.getByRole('button', { name: 'Take photo' })).toBeEnabled({ timeout: 30_000 }); // the stream is live
  await camera.getByRole('button', { name: 'Take photo' }).click();
  const review = page.getByTestId('station-review');
  await expect(review.getByAltText('Photo 1')).toBeVisible();
  if (remarks) await review.getByLabel('Remarks').fill(remarks);
  if (expectNoLocation) await expect(review.getByText(/saved without a location and flagged/)).toBeVisible({ timeout: 20_000 });
  else await expect(review.getByTestId('station-location')).toHaveText(/22\.310\d+, 73\.181\d+/, { timeout: 20_000 });
  await review.getByRole('button', { name: 'Save' }).click();
}

test.describe.configure({ mode: 'serial' });
let profileDir;
let otherDir;
test.beforeAll(() => {
  profileDir = mkdtempSync(join(tmpdir(), 'swachh-stations-'));
  otherDir = mkdtempSync(join(tmpdir(), 'swachh-stations-jan-'));
});
test.afterAll(() => {
  for (const dir of [profileDir, otherDir]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* Windows may hold it briefly */ }
  }
});
test.afterAll(() => expect(net.server.cspViolations).toEqual([]));

test('garbage and watering are captured offline, delivered once, and done crew-wide', async () => {
  test.setTimeout(480_000);
  let context = await launch(profileDir);
  let page = context.pages()[0] ?? (await context.newPage());
  await signIn(page, SUP_EMAIL);

  // ---- airplane mode ----
  server.connected = false;
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

  await page.goto(`/#/journeys/${IDS.journey}`);
  await expect(page.getByRole('link', { name: /Garbage.*0\/3 stations done/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: /Watering.*0\/1 stations done/ })).toBeVisible();

  // Garbage at Vadodara (outbound)
  await page.getByRole('link', { name: /Garbage/ }).click();
  await expect(counter(page)).toHaveText('0/3 done');
  await expect(page.getByText('Offline — showing data stored on this device.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Return 12952' })).toBeVisible(); // the return leg, grouped
  await captureStation(page, 'Vadodara Jn', { remarks: 'Collected 4 bags at platform 2' });
  await toast(page, 'Garbage collection saved on this device');
  await expect(counter(page)).toHaveText('1/3 done');
  await page.getByRole('button', { name: '1 record' }).click();
  await expect(page.getByTestId('station-record').getByText('Not synced')).toBeVisible();

  // Watering at Nadiad: its own list; garbage is not touched
  await page.goto(`/#/journeys/${IDS.journey}/activity/watering`);
  await expect(counter(page)).toHaveText('0/1 done');
  await captureStation(page, 'Nadiad Jn');
  await toast(page, 'Carriage watering saved on this device');
  await expect(counter(page)).toHaveText('1/1 done');
  // The water ran out before the next watering station: Vadodara is added as an emergency station.
  await page.getByRole('button', { name: 'Add emergency station' }).click();
  const picker = page.getByTestId('emergency-picker');
  await picker.getByLabel('Search station').fill('vado');
  await picker.getByRole('button', { name: /Vadodara Jn \(BRC\)/ }).click();
  const camera = page.getByRole('dialog', { name: 'Vadodara Jn' });
  await expect(camera.getByRole('button', { name: 'Take photo' })).toBeEnabled({ timeout: 30_000 });
  await camera.getByRole('button', { name: 'Take photo' }).click();
  const review = page.getByTestId('station-review');
  await expect(review.getByText('Emergency station')).toBeVisible();
  await review.getByLabel('Remarks').fill('Water ran out in B3');
  await expect(review.getByTestId('station-location')).toHaveText(/22\.310\d+, 73\.181\d+/, { timeout: 20_000 });
  await review.getByRole('button', { name: 'Save' }).click();
  await toast(page, 'Carriage watering saved on this device');
  await expect(counter(page)).toHaveText('2/2 done');
  await expect(page.getByText('Emergency', { exact: true })).toBeVisible();
  await page.goto(`/#/journeys/${IDS.journey}/activity/garbage`);
  await expect(counter(page)).toHaveText('1/3 done');

  // GPS denied: still saved, and flagged
  await context.clearPermissions();
  await context.grantPermissions(['camera']);
  await captureStation(page, 'Ahmedabad Jn', { expectNoLocation: true });
  await toast(page, 'Garbage collection saved on this device');
  await expect(counter(page)).toHaveText('2/3 done');
  expect(server.batches).toEqual([]); // nothing left the device while offline

  // ---- reconnect; the first acknowledgement is lost, as if the app died mid-sync ----
  await context.grantPermissions(['geolocation', 'camera']);
  server.dropNextStationAck = true;
  server.connected = true;
  await context.setOffline(false);
  await expect.poll(() => server.stationRecords.size, { timeout: 60_000 }).toBe(4);
  const stationOps = () => server.batches.filter((o) => o.type === 'station_activity.create');
  // Photos went up first, each under its activity's kind.
  for (const op of stationOps()) {
    for (const id of op.payload.photo_media_ids) {
      expect(server.uploads.has(id)).toBe(true);
      expect(server.mediaInit.find((m) => m.id === id).kind).toBe(`${op.payload.activity_type}_photo`);
    }
    expect(op.payload).not.toHaveProperty('created_by_id');
    expect(op.payload).not.toHaveProperty('division_id');
  }
  const emergency = [...server.stationRecords.values()].find((r) => r.emergency_station);
  expect(emergency).toMatchObject({ activity_type: 'watering', emergency_station: { station_code: 'BRC', direction: 1 }, remarks: 'Water ran out in B3' });
  const flagged = [...server.stationRecords.values()].find((r) => r.task_id === TASK.adi);
  expect(flagged).toMatchObject({ latitude: null, longitude: null });
  expect(['denied', 'unavailable']).toContain(flagged.location_status);

  // A crew mate recorded the return-leg station on their own phone; it reaches this one at the next pull.
  const crew = uid(6201);
  server.crewRecords.push({
    id: crew, division_id: IDS.division, journey_id: IDS.journey, task_id: TASK.brcBack, activity_type: 'garbage', station_code: 'BRC',
    remarks: 'Done by Mohan', device_timestamp: new Date().toISOString(), server_timestamp: new Date().toISOString(), latitude: 22.31,
    longitude: 73.18, gps_accuracy_m: 9, gps_timestamp: null, location_status: 'ok', station_distance_m: 30, risk_flags: null,
    created_by_id: IDS.janitor2, created_by_name: 'Mohan Lal', updated_at: new Date().toISOString(),
  });
  server.crewPhotos.push({ record_id: crew, media_id: uid(6301), position: 1 });

  // ---- the app is killed and started again: the unacknowledged record is resent and replayed ----
  await context.close();
  context = await launch(profileDir);
  page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`/#/journeys/${IDS.journey}/activity/garbage`);
  await expect(counter(page)).toHaveText('3/3 done', { timeout: 60_000 });
  await expect(page.getByText('Not synced')).toHaveCount(0, { timeout: 60_000 });
  const ids = stationOps().map((o) => o.payload.id);
  expect(new Set(ids).size).toBe(4);
  expect(ids.length).toBe(5); // one record went twice: its first answer was lost
  expect(server.stationRecords.size).toBe(4); // ...and the server kept it once
  await context.close();

  // ---- a user without the rights sees neither module ----
  context = await launch(otherDir);
  page = context.pages()[0] ?? (await context.newPage());
  await signIn(page, JAN_EMAIL);
  await page.goto(`/#/journeys/${IDS.journey}`);
  await expect(page.getByRole('link', { name: /Attendance/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: /Garbage/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Watering/ })).toHaveCount(0);
  await page.goto(`/#/journeys/${IDS.journey}/activity/garbage`);
  await expect(page.getByText('This screen is not available for your role.')).toBeVisible();
  await context.close();
});
