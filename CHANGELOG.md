# Changelog

## Unreleased

### Added
- **Remarks when an item is answered Not attended.** In the question bank, a rating question has *Remarks when Not
  attended* (shown when the bank's answers include Not attended). When that question is answered Not attended, a
  remarks box opens under it, in passenger and railway feedback; filling it is optional. The remark is kept with the
  answer, works offline, and shows in the feedback's answers, the reports, the Excel file and on the printed railway
  form, under the details ("Remarks: Item 3 (Not attended): ..."). Server migration 0069.
- **A train's own question bank, in Train Master.** A train's `…` menu has *Question bank*: give the train its own
  passenger and / or railway official bank (empty, or a copy of a station or default bank to start from), edit it, or
  go back to the station's bank. Feedback on that train's journeys, both directions, asks its own bank; every other
  train of the station keeps the station's. Train banks live only in Train Master: the Question Banks page does not
  list them, and assigning or activating a station bank never switches one off. Phones ask the same bank offline
  after their next sync. Server migration 0067.
- **The railway's own paper feedback forms, exactly as issued.** *Masters > Feedback forms* (Super Admin) keeps each
  official form (ANNEXURE-S4 AC, TS-13 Non-AC, TS-12 Vande Bharat...) as its PDF page. On the page, place the answer
  columns, one row per item, the fields to write (PNR, coach / berth, name, totals...) and white-outs over sample
  text, then preview it with sample answers. Each question bank names a form for AC coaches and one for the others,
  so a train with its own bank (Vande Bharat) prints on its own form and a station on its station's. *Reports >
  Feedback forms* stamps the ticks and the details onto that page, unchanged, and each feedback has a *Download*
  button. Server migration 0068.

### Fixed
- **Feedback forms print on the railway's own pages, with no setup.** *Reports > Feedback forms* now fills in the
  official ANNEXURE-S4 (AC), TS-13 (Non-AC) and TS-12 (Vande Bharat) pages exactly as issued: the ticks in their
  boxes, the column totals and PSI, the passenger's name, PNR, mobile, date, train and coach / berth, and the TS / TTE's
  name in capitals; the tender's page number is blanked out. The positions are measured from the pages and built in,
  so nothing has to be placed in *Masters > Feedback forms*. A question bank's questions are ticked row by row, so a
  bank should ask the form's items in its order (S4 6, TS-13 5, TS-12 6). Also fixed: downloading on a railway page
  failed with "ZapfDingbats cannot encode "4"".
- **Android 2.1.1: the photo and video buttons open the camera on every phone.** On some phones (Moto G45, G96) they
  opened the gallery, because the app had not declared that it looks for a camera app. Needs the new APK installed.

### Changed
- **Over-the-air bundles are sent to the server over SSH.** Publishing them over HTTPS failed: through Cloudflare
  the upload outlasted its 100 s limit (524), and straight to the server HTTPS from GitHub's runners does not get
  through. The publish-bundle job now sends the zip with the deploy key, and `receive-release` makes the same publish
  and channel requests to the API on the server. Phones check for and download updates exactly as before.
  Reinstall `receive-release` on the server before the next run (`docs/DEPLOYMENT.md`).
- **Deploys get through the slow route to the server.** Uploads from GitHub to the server crawl at 15-30 KB/s
  (packet loss on that route, 11 Dec 2026). The upload now uses BBR on the runner, which does not slow down for
  random loss; the face models (~12 MB of the 22 MB) are sent only when they change, the server taking them from the
  live release and checking each against its checksum; and the limits are 50 minutes for the deploy step and 40
  for the upload on the server. Reinstall `receive-release` on the server (`docs/DEPLOYMENT.md`).
- **Deploys fail fast instead of hanging.** The upload to the server has a 15-minute limit and SSH keepalives, and
  the log shows the bundle's size and when it started. On the server, `receive-release` takes one release at a
  time, drops an upload that has not arrived within 10 minutes, and refuses a commit older than the one running
  (a re-run of an old pipeline can no longer roll the server back). Reinstall the script on the server
  (`docs/DEPLOYMENT.md`) for its part to apply.
- **Journey counts read done / total, as Inspections do.** The journey's *Attendance* card shows attendances done out
  of every stage for every person allotted (3 staff × 6 stages = 18), instead of a running count that grew with the
  staff. *Feedback* shows Passenger and Railway the same way, out of Train Master's numbers (per coach up + down, and
  railway up + down), on the journey and on the Feedback page; a train with no passenger number keeps the plain count.
- **Attendance count with your own names, half up and half down.** In Train Master, *Number of attendances* without
  stations now covers the round trip: 10 → 5 going out with the train and 5 coming back with its return train (an odd
  number takes the extra one going out). Each attendance gets a box for its name (empty keeps Source, Enroute 1, …,
  Destination; Return source, …, End). Set once on the train, it applies to every journey of the round trip; journeys
  where attendance has started keep their stages. A train that already had a count gets the up/down split on journeys
  planned from now on (instead of *Stage 1 … Stage N*); its existing journeys follow when the train is next saved, unless
  attendance has started on them. Server migration 0064.
- **Inspection report: one row per coach, every round.** All photos of a coach's round are together in one cell, so the
  PDF is never more than about a page per coach. Every round is shown, with Before and / or After as ticked in Train
  Master, photos or not; those without photos are kept narrow. The PDF's photos are large enough to read the place
  stamped in them, with no address text beside them; opening one on screen fills the screen.
  New photos are stamped in larger letters.
- **Full journey report first, and its PDF all A4 portrait.** It is the first report and opens by itself. Its PDF has no
  summary page, every page is A4 portrait, and short sections share a page. Excel keeps the summary sheet.
- **Passenger feedback report:** no CSV download any more (Excel and PDF stay).
- **Inspections are Done or Draft.** Done once on the server, Draft while only on the device. Verified and Rejected are
  no longer shown or filtered by.
- **Railway official feedback count per train.** Train Master asks for *Total railway feedbacks*: that many on the up
  train and as many again on the down train (2 → 2 up + 2 down = 4). The Railway official tab shows one icon for each.
  It replaces the division's limit per journey for that train; empty keeps one up + one down. Server migration 0057,
  device v35.
- **PSI out of the whole journey.** The *Passenger feedback* report shows one PSI: a feedback at 100 on a 4-day
  journey is 25 % (it no longer shows 100 beside it). The *PSI statement* has a column per journey day (D1, D2, …)
  instead of one per direction, and averages over them, so both reports give the same figure per coach.
- **Passenger feedback per coach and direction; PNR checked against the coach; OTP entered at the end.**
  - Train Master's feedback panel asks for one number only, *Total feedbacks*: that many in each coach on
    the up train and as many again on the down train (2 → 2 up + 2 down = 4 per coach). A coach with all of
    them gets a green tick, and the summary says "All feedback completed". The trains list shows
    "2 up + 2 down". Server migration 0046 adds the round model; *Total rounds* is no longer asked (it
    changed nothing on the Feedback screen) and saving a train clears it.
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
