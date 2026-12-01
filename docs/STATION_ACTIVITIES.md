# Station activities: garbage collection and carriage watering

Two modules that work the same way and differ only by `activity_type` (`garbage`, `watering`). Train Master
says at which of a train's stations the activity is done; each journey gets that list for both its trains; the
crew photographs the work at each station, offline first; reports show station-wise status.

Rollout: [STATION_ACTIVITIES_ROLLOUT.md](STATION_ACTIVITIES_ROLLOUT.md). Tables: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#station-activities-migration-0032).

## Flow

1. **Office subscription.** `garbage` and `watering` are client modules (`GATEABLE_MODULES`). Migration 0032
   switched them on for every existing office. The Super Admin switches them per office under Clients & Credits.
   An office without the module holds none of its permissions; the server answers `module_disabled`.
2. **Train Master.** Master data → Trains & coaches → a train → **Station activities**. Per activity: on/off,
   *remarks required*, and the stations, chosen from the train's route as read from RailRadar. The device sends
   `{"station_codes": [...]}`; the server keeps them in route order (it sets `seq`). A station taken off the list
   is kept inactive and comes back as it was when chosen again. Every change is audited with before and after.
3. **Journey tasks.** When a journey is created (by hand or by the planner) it gets `journey_station_tasks` for
   each enabled activity from **both** trains: direction 1 is the journey's train, direction 2 the linked return
   train. They carry the station name, the order and the planned date and times from the leg's timetable.
   The list follows Train Master until the journey's **first record for that activity**, then stays as it was. A
   station dropped before then is deactivated, never deleted, so a record captured offline against it still has
   its task (and is accepted).
4. **Journey screen.** A *Garbage* and a *Watering* row appear when the office has the module, the user holds
   the activity's read or submit right in the journey's division, and the journey has stations for it. Users
   who may only read see the status without a capture button.
5. **Station list.** `#/journeys/<id>/activity/<garbage|watering>`: stations in order, grouped Outbound / Return,
   *Pending* or *Done*, an "x/y done" counter, and each record with its sync state (*Not synced*, *On server*,
   *Rejected by server*: the existing `SyncState` component).
6. **Capture.** Tapping a station opens the live camera at once (`components/LiveCamera.jsx`, getUserMedia,
   rear camera; no file input, so no gallery). Each shot is re-encoded to JPEG (longest edge 1600 px, quality
   0.7, under 8 MB, EXIF dropped) and the GPS fix is taken at the shutter. The review holds 1–5 photos (add
   another, retake, delete), the remarks (≤ 500; required when the task's train says so) and the location. Save
   is disabled until the record is valid and is safe against double taps.
7. **Saved on the device.** `operationsQueue.submit()` writes the record, its photo rows, the photo files'
   metadata, the outbox entry and an audit event in **one** SQLite transaction; the photo bytes go to OPFS first.
   Nothing is written before Save, so closing or killing the app mid-capture leaves no partial record.
8. **Sync.** The queue uploads every photo (`POST /media`, `PUT /media/{id}/content`, kind `garbage_photo` or
   `watering_photo`) and then sends `station_activity.create` through `POST /sync/batch`. The record shows
   *On server* only after the server acknowledges it.
9. **Pull.** `GET /sync/changes` brings Train Master configuration, every task of the journeys the device holds
   and **every crew member's** records with their photo links (never photo bytes; photos load on demand when
   online). Done is therefore crew-wide.
10. **Reports.** Reports → *Station activities* (users holding an activity's read right): one row per journey
    station with Done/Pending, records, photos, capturers, first/last capture, server receipt, and location flags.
    Offline it is calculated on the device and says so.

## Emergency stations

When the work is needed somewhere Train Master did not list (the coaches ran out of water before the next
watering station, the bins filled up early), the crew adds the station on the spot.

- **Screen:** the station list shows **Add emergency station** (amber) to anyone who may capture, while the
  journey is under way. It lists every station of the journey's route, Outbound / Return, with a search. A station
  already on the list is marked *On list* and opens its own capture. Picking a new one opens the camera at once;
  the remarks hint asks why it was needed.
- **Saved together:** nothing is added until Save. Then the new task (`is_emergency`, `sync_status 'pending'`,
  the device-made id, `seq` after the last one) and its record go into the same SQLite transaction. The record's
  payload carries `emergency_station: {station_code, direction}` (sent with every record of an emergency
  station, so a later record still works if the first was rejected).
- **Server:** if `task_id` is unknown and `emergency_station` is given, it uses the journey's task for that
  station and direction if one exists (another crew member added it, or Train Master lists it), else creates the
  task with the device's id, `is_emergency = true`, in the record's transaction, audited as
  `journey.station_task.{type}.emergency`. The station must be a halt of that leg or on its train's route
  (`station_not_on_route`). The list is frozen from then on (it has a record), so Train Master never drops it.
- **Shown:** an amber marker and an *Emergency* badge on the list, *Emergency* in the station-wise report. No
  alert is set for it (it is added at the station).
- **Route on the device:** offline, the choices come from the trains' `route_stations`; online, from the server
  (`route` in `GET /journeys/{id}/activities/{type}`: the leg's timetable halts, else the train's route). A train
  whose route was never loaded shows "Route not known" offline.

Migrations: backend 0035 (`journey_station_tasks.is_emergency`), device v27.

## Permissions

| Code | Super Admin | Admin | Manager | Supervisor/EHK | Janitor | Contractor |
|---|---|---|---|---|---|---|
| `garbage.config.manage`, `watering.config.manage` | ✓ | ✓ | ✓ | | | |
| `garbage.submit`, `watering.submit` | ✓ | ✓ | | ✓ | ✓ | |
| `garbage.read`, `watering.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

Capturing also requires being the journey's supervisor or allocated staff; there is no reviewer override.
Reading a journey's stations accepts either read or submit. Offline, the device uses the permissions cached from
`/auth/me` (no lease change). Divisions and offices can override grants under Role rights as for any permission.

## API

| Method | Path | Right |
|---|---|---|
| GET | `/trains/{id}/activities` | the activity's read or config right (lists only those) |
| PUT | `/trains/{id}/activities` | `{type}.config.manage` for every activity in the body |
| GET | `/trains/{id}/activities/{type}/stations` | read or config right; also returns the route to choose from |
| PUT | `/trains/{id}/activities/{type}/stations` | `{type}.config.manage`; body `{"station_codes": [...]}` |
| GET | `/journeys/{id}/activities/{type}` | journey visible, then `{type}.read` or `{type}.submit` |
| GET | `/reports/station-activities` | `{type}.read`; filters `activity_type` (required), `division_id`, `train_id`, `journey_id`, `date_from`, `date_to` (journey date), `status`, `station_code`, `location_flagged`, `page`, `page_size` |
| POST | `/sync/batch` op `station_activity.create` | see below |

### Sync operation `station_activity.create`

Payload (exactly these fields; anything else is refused with `validation_error`):
`id` (device UUID), `journey_id`, `task_id`, `activity_type`, `remarks`, `device_timestamp` (with offset),
`latitude`, `longitude`, `gps_accuracy_m`, `gps_timestamp`, `location_status` (`ok` | `denied` |
`unavailable`), `photo_media_ids` (1–5, distinct), optional `emergency_station` `{station_code, direction}` (see Emergency stations). The server sets `created_by_id`, `division_id`, `station_code`,
`server_timestamp`, `device_id` (from the session), `risk_flags` and `station_distance_m`.

Checked in this order: idempotent replay (same id and payload → acknowledged, `replayed`; same id, other payload →
`conflict` `idempotency_mismatch`) · journey exists and is in the caller's divisions · office module · the
activity's submit right · journey staff (`not_journey_staff`) · captured during the journey and within the late
grace (`journey_cancelled`, `outside_journey`, `clock_skew`, `journey_closed`) · the task is the journey's
(`task_not_found`) and of this activity (`task_activity_mismatch`); an inactive task is accepted · remarks
(`remarks_required`) · each photo uploaded, the caller's own, of the activity's kind and division
(`media_pending` → retry, `media_not_found`, `media_mismatch`) and not used by another record (`media_in_use`).
Record and photo rows are written in one transaction.

## Rules and limits

- 1–5 photos per record, images only (JPEG/PNG/WebP), 8 MB each. No video.
- Remarks ≤ 500 characters; optional unless the task's train has *remarks required*.
- Several records per station are allowed (a re-do); the station is Done when at least one live record exists.
  Records the server rejected do not count.
- Location never blocks a record. Without a fix it is saved as `denied`/`unavailable` and flagged. With a fix
  the distance from the station (app/data/station_locations.json) is stored; when `STATION_GEOFENCE_M` is set
  (default unset = off), a record farther than that is flagged `far_from_station`.
- Capture happens while the journey is active (the device); the server judges the capture time, so a record taken
  offline on the last day still syncs the next morning within the division's late grace
  (`attendance_late_grace_days`, as for inspections).
- No per-coach watering, no SKIPPED status (v2). Extra stations are added as emergency stations (above).

## Alerts: one station before

The crew's phones alert one halt before each garbage/watering station, so they are ready when the train stops.

- **Who:** everyone on the journey's crew (supervisor/EHK and allocated staff) who may capture that activity
  (`garbage.submit` / `watering.submit`, office subscribed), for stations not yet Done. Done anywhere on the crew
  removes the alert at the next sync. Garbage and watering at the same station give one alert.
- **Where:** each task carries the halt before it on its leg (`prev_station_*`, migration 0033): the stop just
  before the station in the leg's timetable snapshot (halts only), with its planned date and times and its
  coordinates (`app/data/station_locations.json`). A leg's first halt has none and gets no alert.
- **When:** GPS within **2 km** of that halt. When that halt is itself a station of the same activity
  (`prev_is_task`), the alert waits until the train **leaves** it (was inside 2 km, then outside), so the crew
  is not told about the next station while working this one.
- **Timetable fallback:** the halt's planned time (arrival; departure for a "leaves" alert) is used only when GPS
  cannot decide: the halt has no coordinates, or no usable fix (accuracy ≤ 1.5 km) for 10 minutes. While GPS
  works it is trusted, so a late train never gets an early alert. GPS is watched from 3 h before to 12 h after
  the planned time; then the alert lapses. A halt with no planned time is watched by GPS until the journey ends.
- **Each alert fires once.** Tapping it opens the station list.

Platforms:

- **Android app:** works with the app closed. Needs notifications and location **"Allow all the time"**; the
  station list shows what is missing and asks (`components/StationAlertsNotice.jsx`). A foreground service
  (notification "Station alerts on") runs while any alert is pending and uses GPS only inside an alert's window;
  one alarm carries the timetable fallback; alarms are set again after a reboot or an app update. Native code:
  `android/.../stationalerts/` (rules in `AlertLogic.kt`, mirrored from `src/services/stationAlerts.js`).
- **Browser (PWA):** only while the app is open (a browser cannot watch GPS or alert when closed); it says so.
- **APKs from before this feature** run the new bundle without alerts (no plugin): nothing breaks, nothing is
  watched. Alerts need the new APK.

Code: `src/services/stationAlerts.js` (who/where/when, pure), `src/services/stationAlertsRuntime.js` (native or
browser delivery; recomputed after every sync, on returning to the app and every 15 minutes; cleared on sign-out),
`backend/app/services/station_activities.py` (`_previous_halt`).

## Device data

Local SQLite migration v24 mirrors the tables, and v25 adds the tasks' previous-halt columns (`src/database/operationalMigrations.js`). The device:

- stores pulled configuration, tasks and crew records, skipping rows whose train or journey it does not hold;
- never overwrites a record it has not delivered: a pulled row is inserted only if absent, and only a synced row
  takes the server's findings (`risk_flags`, `station_distance_m`, `server_timestamp`); captured facts are
  immutable (trigger);
- clears synced records a day after their journey ends, like every module (`database/localCleanup.js`);
- cleared its pull cursor once when upgrading to v24, so the first pull is a full one and brings configuration made
  before its old cursor. Pending outbox entries and records are untouched.

Code: `database/stationActivityRepository.js` (rules, ingest, derived status), `services/localStore.js`
(`station_activity.create`), `services/authorization.js` (`CAPTURE_RULES`, `stationActivityAccess`),
`services/localApi.js` / `localFirstApi.js` / `localReports.js` (offline reads), `pages/ops/StationActivity.jsx`,
`pages/ops/masters/StationActivities.jsx`, `pages/ops/StationActivityReport.jsx`. Server:
`app/services/station_activities.py`, `app/api/v1/station_activities.py`.

## Tests

```bash
npm test                                                     # tests/unit/stationActivity*.test.js
npx playwright test -c playwright.offline.config.js tests/e2e-offline/stationActivity.offline.spec.js
cd backend && python -m pytest -q tests/test_station_activities.py                 # PostgreSQL (pgserver)
cd backend && TEST_DB=sqlite python -m pytest -q tests/test_station_activities.py  # SQLite deployment
```
