# Changelog

## Unreleased

### Added
- **Question bank answer types, as on a Google Form.** Each question picks how it is answered: rating
  (the emoji faces), multiple choice (one answer, radio), checkboxes (many answers) or a text answer.
  Choice and checkbox questions have their own 2–10 options. Only rating questions count towards PSI.
  Server migration 0034, device v26; existing questions stay ratings.
- **Station activities: garbage collection and carriage watering.** Two office modules (`garbage`, `watering`).
  - Train Master switches each on per train and chooses the stations from the train's route.
  - Journeys get those stations from both their trains.
  - The crew photographs the work with the live camera (1–5 photos, remarks, location), offline first.
  - Done is crew-wide.
  - Reports → *Station activities* gives station-wise status.

  See [docs/STATION_ACTIVITIES.md](docs/STATION_ACTIVITIES.md) and the rollout notes in
  [docs/STATION_ACTIVITIES_ROLLOUT.md](docs/STATION_ACTIVITIES_ROLLOUT.md).
- **Station alerts:** the crew's phones alert one halt before each garbage/watering station (GPS within 2 km of
  the previous halt, or leaving it when it is a station too; its planned time only when GPS cannot decide). Works
  with the app closed on Android (new APK: notifications, location "Allow all the time"); in a browser only while
  open. Server migration 0033 and device migration v25 add the previous halt to each station task.
- Server migration 0032 and device migration v24. The first pull after the app update is a full pull, once.
- New permissions `garbage.*` / `watering.*` (`config.manage`, `submit`, `read`) with default role grants.
- Optional `STATION_GEOFENCE_M` flags station records taken far from the station (off by default).
  Production starts at 1000 m (`deploy/scripts/backend-env.sh`, `docs/DEPLOYMENT_CHECKLIST.md`).

### Fixed
- A blank `RELEASE_PUBLISH_TOKEN=` (as in `.env.example`) now means "not configured": publishing answers
  503 `publishing_disabled` instead of 401. A blank token could never authenticate (an empty header is
  refused before comparison), but the 401 hid the misconfiguration.
