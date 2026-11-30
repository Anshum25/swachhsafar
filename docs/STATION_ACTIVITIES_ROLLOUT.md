# Station activities: rollout notes

For whoever deploys garbage collection and carriage watering ([STATION_ACTIVITIES.md](STATION_ACTIVITIES.md)).
Commands are those of [DEPLOYMENT.md](DEPLOYMENT.md) and [OTA_UPDATES.md](OTA_UPDATES.md).

## What changes where

| Part | Change | Reversible by |
|---|---|---|
| PostgreSQL | migration **0032**: five new tables, six permissions with role grants, `garbage` + `watering` added to every client's `enabled_modules` | `alembic downgrade 0031` (see Rollback) |
| API | new endpoints under `/trains/{id}/activities…`, `/journeys/{id}/activities/{type}`, `/reports/station-activities`; sync op `station_activity.create`; five new keys in `/sync/changes`; setting `STATION_GEOFENCE_M` (unset = off) | previous commit |
| Web/OTA bundle | screens, device migration **v24** (new tables, wider media kind check, one-time cursor reset) | channel pointer (the schema stays: it is additive) |
| PostgreSQL (alerts) | migration **0033**: previous-halt columns on `journey_station_tasks`, filled by the next refresh (daily timetable sync, or any Train Master change) | `alembic downgrade 0032` |
| Web/OTA bundle (alerts) | device migration **v25** (columns), alert planner, permission notice on the station list | channel pointer |
| APK (alerts) | new native plugin `SwachhStationAlerts`: notifications, background location, a location foreground service, alarms, boot receiver | older APKs run the bundle without alerts |
| nginx, storage | nothing | — |

## Deploy order

The server must know the operation before any phone can send it. Do these in order, one at a time:

1. **Back up and prove the backup restores.** On the server:
   ```bash
   sudo systemctl start swachhsafar-db-backup
   # restore into a scratch database and check it, then drop it
   docker exec swachhsafar_db createdb -U swachh swachh_restore_check
   docker exec -i swachhsafar_db pg_restore -U swachh -d swachh_restore_check < /var/backups/swachhsafar/db/<newest>.dump
   docker exec swachhsafar_db psql -U swachh -d swachh_restore_check -c "SELECT version_num FROM alembic_version; SELECT count(*) FROM journeys;"
   docker exec swachhsafar_db dropdb -U swachh swachh_restore_check
   ```
   Do not continue unless the restore printed revision `0031` and a plausible journey count.
2. **Deploy the backend** (its service runs `alembic upgrade head` before starting, which applies 0032):
   ```bash
   backend/.venv/bin/pip install -e backend && sudo systemctl restart swachhsafar-api
   journalctl -u swachhsafar-api -n 50      # expect: Running upgrade 0031 -> 0032
   ```
   Check: `GET /api/v1/trains/<id>/activities` as an administrator answers `200` with both activities off.
3. **Then publish the OTA bundle**, staged:
   ```bash
   node scripts/publish-bundle.mjs --dir bundle-web --build <n> --release --rollout 10
   ```
   CI already runs `deploy` before `publish-bundle`, so a push to `main` keeps this order; if `PUBLISH_BUNDLE` is
   on, make sure the backend job succeeded before the bundle job is allowed to point the channel. Set
   `RELEASE_CHANNEL_ROLLOUT=10` for the first release if CI publishes it.
4. The PWA (`deploy-frontend.sh`) can go with step 3; the browser build is the same code.

Nothing appears to anyone until an administrator switches an activity on for a train: 0032 enables the modules
for every office, but no train has any configuration.

### Station alerts

5. Deploy the backend with 0033 (`Running upgrade 0032 -> 0033`). Existing journeys get their previous halts at
   the next timetable sync (`swachhsafar-sync-timetables`); run it once by hand to have them at once.
6. Build and publish the **new APK** (`BUILD_APK`). Alerts reach Android phones only once they install it; the
   OTA bundle alone does not add them. `MIN_NATIVE_VERSION` does **not** need raising: the bundle checks for the
   plugin and does nothing without it.
7. On a pilot phone: open a journey's Garbage list, tap *Turn on station alerts*, allow notifications and location
   "Allow all the time". Check the "Station alerts on" notification appears while the journey has pending stations.

## Old app builds keep working

- `/sync/changes` only **adds** keys (`train_activities`, `train_activity_stations`, `journey_station_tasks`,
  `station_activity_records`, `station_activity_photos`). Every existing key keeps its shape. An older build reads
  the keys it knows and ignores the rest (`localStore.ingestChanges`), so it neither fails nor holds its cursor
  back. Covered by `test_a_cursor_from_before_station_activities_still_works`.
- An old build sends no `station_activity.create`, and the existing operations are unchanged.
- The new permissions appear in `/auth/me`. Older builds show unknown permissions worded from their code; nothing
  depends on them there.

## One-time cost on upgrade

Device migration v24 clears the pull cursor once, so the first pull after the update is a **full** pull. Without
this, a phone that pulled on the old build after the server went live would never receive configuration made
before its cursor. A full pull is what a fresh sign-in already does: master data of the user's divisions,
journeys that ended no more than 7 days ago, face and fingerprint profiles. Expect one larger response per phone
(typically a few hundred kB, more where many face profiles are stored), once. Pending outbox entries and unsynced
records are not touched; re-applying the pull is harmless. With a 10 % staged rollout the extra load arrives
gradually as phones open the app.

## Pilot

1. **One office, one train.** Pick a train whose route is loaded (Train Master shows its stations). Switch on
   garbage collection at two or three stations; leave watering off. Brief the supervisor and two janitors.
2. Ride one full round trip. Check:
   - the Garbage row and station list on each crew phone;
   - captures in a no-signal stretch show *Not synced*, then *On server* after reconnecting;
   - Reports → Station activities matches what was done;
   - photos open from the report.
3. **Widen:** watering on the same train, then all trains of that office, then the other offices. Re-point the
   channel to `--rollout 100` once the pilot office has run a week with no rejected station records.
4. Offices that do not want the activities: the Super Admin removes the module under Clients & Credits. The rows
   disappear on the next pull, and the server refuses captures with `module_disabled`.

## Rollback

- **App:** point the channel back (one call; OTA_UPDATES.md "Rolling back"). Phones return to the previous bundle
  on their next open. Device schema v24 stays, which is safe: it only added tables and widened a check. Station
  records still in a phone's outbox are delivered by the older build too (the queue sends whatever is queued). The
  record row on that phone simply stays marked unsynced, because the older code does not know that table.
- **Server code only:** check out the previous commit and restart. Leave 0032 in place: it is additive and the
  older code ignores the tables. Phones on the new bundle would then get `rejected` for station captures, so roll
  the app back first.
- **Migration 0032:** only if no station records exist, or after exporting them, because downgrading drops the
  tables, the photo media rows and the permissions, and removes the modules from every office:
  ```sql
  SELECT count(*) FROM station_activity_records;   -- must be 0, or export first
  ```
  ```bash
  # with the API's environment (DATABASE_URL, as the systemd unit loads it), before checking out the older code
  cd backend && .venv/bin/alembic downgrade 0031
  ```
  Photo files stay in storage under `journeys/<…>/garbage_photo|watering_photo/`.

## Monitoring

| Watch | Where | Healthy |
|---|---|---|
| Rejected / conflicting station ops | `SELECT outcome, result->'error'->>'code' AS code, count(*) FROM sync_operations WHERE op_type = 'station_activity.create' GROUP BY 1, 2;` | only `acknowledged`; a few `conflict` `idempotency_mismatch` would mean a device reusing ids: investigate |
| Photos waiting for bytes | `SELECT count(*) FROM media_objects WHERE kind IN ('garbage_photo','watering_photo') AND status = 'pending' AND created_at < now() - interval '1 day';` | near 0 (`media_pending` answers are retried, not stored) |
| Records without a location | `SELECT location_status, count(*) FROM station_activity_records GROUP BY 1;` | `ok` the large majority; many `denied` points at phones with location switched off |
| Clock skew | `SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM server_timestamp - device_timestamp)) FROM station_activity_records WHERE created_at > now() - interval '1 day';` | minutes to hours (offline capture), never negative beyond 10 minutes |
| API errors | `journalctl -u swachhsafar-api` for `sync op … (station_activity.create) failed` | none |
| Phones | the queue badge ("n pending") and *Retry refused records* | clears after reconnecting |
