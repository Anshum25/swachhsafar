# Changelog

## Unreleased

### Changed
- **Passenger feedback in rounds; PNR checked against the coach; OTP entered at the end.**
  - Train Master's feedback panel asks for two numbers only: *Total feedbacks* (each coach, each round) and
    *Total rounds*. The Feedback screen shows Round 1..N per coach; a finished round turns green, a coach
    with every round done gets a green tick, and the summary says "All feedback completed". Server
    migration 0046.
  - *Save & Generate Verification Code* first checks the PNR against the coach picked. A ticket for another
    coach is refused on the form, before anything is saved or an OTP is sent. A feedback is never moved to
    the ticket's coach any more.
  - Once the OTP is sent the questions open at once; the passenger's code is entered with the comments and
    checked when the feedback is submitted.
  - *Resend* (next to the OTP field) first opens **Confirm mobile number**: one field, pre-filled with the
    number typed on the details step. A corrected number replaces the feedback's (checked like one given at
    the start: not a staff number, not already counted today on the journey) and the new code goes to it.
    `POST /feedback/passenger/{id}/send-otp` takes an optional `{"mobile": "…"}`; the full number is still
    never returned.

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
