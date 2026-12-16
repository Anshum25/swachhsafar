# Swachh Safar

**Railway coach-cleanliness operations, on the train, online or offline.**

Swachh Safar runs the on-board housekeeping (OBHS) work of a railway cleaning contract: it plans each train
journey, records who worked on it and where, inspects every coach before and after cleaning, collects
passenger and railway-official feedback, tracks complaints and consumables, and turns all of it into reports
and a Passenger Satisfaction Index (PSI). Field staff work on Android phones that are offline for hours at a
time; office staff and administrators use the same app in a browser.

Live at **https://ehk.itfarmer.in** · Web app (PWA) and Android app (APK) built from one codebase · Version 2.1

---

## Table of contents

1. [Who uses it](#1-who-uses-it)
2. [What it does — every module](#2-what-it-does--every-module)
3. [Tech stack](#3-tech-stack)
4. [Architecture](#4-architecture)
5. [How the main flows work](#5-how-the-main-flows-work)
6. [Organisations, roles and permissions](#6-organisations-roles-and-permissions)
7. [Security](#7-security)
8. [Updates: web, over-the-air and APK](#8-updates-web-over-the-air-and-apk)
9. [Repository layout](#9-repository-layout)
10. [Getting started (local development)](#10-getting-started-local-development)
11. [Configuration](#11-configuration)
12. [Databases and migrations](#12-databases-and-migrations)
13. [API reference](#13-api-reference)
14. [Scheduled jobs and the admin CLI](#14-scheduled-jobs-and-the-admin-cli)
15. [Testing](#15-testing)
16. [CI/CD and deployment](#16-cicd-and-deployment)
17. [Working on this codebase](#17-working-on-this-codebase)
18. [Troubleshooting](#18-troubleshooting)
19. [Further documentation](#19-further-documentation)

---

## 1. Who uses it

| Role | Where | Typical work |
|---|---|---|
| **Super Admin** | Browser | Runs the platform: sets up offices (clients), their modules and credit wallets; sees every office and division. |
| **Admin** | Browser | Runs one office: trains, users, question banks, policies and rights of its stations. (Creating stations, offices and credits is the Super Admin's.) |
| **Manager** | Browser / phone | Plans journeys, reviews attendance and inspections, reads reports. |
| **Supervisor / EHK** | Phone, on the train | Leads a journey: marks attendance, inspects coaches, collects feedback, issues stock, raises complaints. |
| **Janitor** | Phone, on the train | Marks own attendance; cleans the coaches. |
| **Contractor** | Browser | Read-only view of the work done under the contract. |

The words used throughout the code:

- **Client / office** — a customer organisation (e.g. a contractor's office). It subscribes to modules and pays
  for journeys from a prepaid credit wallet.
- **Division / station** — a railway division or station under an office. Almost every record belongs to one
  division, and permissions are granted per division.
- **Train** — a train the office services, with its coach composition (rake) and its timetable.
- **Journey** — one run of a train on a date (outbound leg plus an optional return leg). All field work hangs off a journey.
- **Coach class** — every coach is `AC`, `NON_AC` or `GEN` (general/unreserved); feedback questions and reports
  depend on it. The class is inferred from the coach code (`B1` → AC, `S4` → Non-AC, `GEN2` → General, …).

---

## 2. What it does — every module

Modules are registered once in [`src/app/modules.js`](src/app/modules.js), which drives routing, the side menu
and access. A module shows only when the user's **office subscribes to it** *and* the user's **role grants a
permission** in it; the server enforces both again.

### Dashboard
Today's journeys, attendance and inspection progress, feedback counts and alerts for the user's divisions. The
Super Admin gets a cross-office overview (offices, divisions, credit balances) and a per-division map.

### Journeys
- List of active, scheduled, completed and cancelled journeys, filterable by office, station and text search.
- Create / edit a journey (train, date, timings, supervisor, staff); cancel with a reason.
- **Auto-planned journeys**: trains set up for auto-planning get their journeys created every night, three days
  ahead, by a scheduled job. Credits are charged when a journey is created.
- **Return leg**: a train with a known return train (from RailRadar) gets one journey covering both legs; the
  journey ends when the return train reaches its destination.
- Journey card: outbound and linked (return) train, coaches, staff, and links into each module.

### Attendance
- **Station-wise stages**: a train names the stations at which attendance is taken (first and last always
  included); each stage opens and closes on the train's timetable. Trains without stations use the five legacy
  stages (Source, Enroute 1, Destination, Enroute 2, End).
- **Route window and GPS check**: a stage can only be marked while the train is near that stretch of route; a
  fix far off the route is refused (division policy). A stage the train has already left is *missed*, and later
  stages stay markable.
- **Live face capture**: the photo is taken from the live camera the moment a **blink** is detected (never from
  the gallery), then compared on the device with the person's registered face.
- **Fingerprint** (Android + ACPL AST300 USB scanner) as an alternative to the face.
- **Group attendance**: one crew photo; the camera waits until anyone in the crew blinks or moves, then
  recognises every registered face and marks them at their own next stage. Or person by person, each with the
  live camera.
- Records: photo, GPS, address, station, who marked it; review (verify / reject) by managers.

### Coach inspection
- A grid per coach × day × round with **Before** and **After** slots (any order within an open day).
- Each inspection carries a photo (and optional video), GPS, a summary and the inspector; reviewed by managers.
- Coach classes filter (All / AC / Non-AC / General).

### Feedback
- **Passenger feedback** per coach and journey day, against per-train targets (Train Master): passenger details,
  then **OTP to the passenger's mobile** and **PNR verification** (RailRadar first, RapidAPI fallback, results
  cached), then ratings on emoji faces from the active question bank. General coaches ask for a seat number
  instead of a PNR.
- **Railway official feedback**: an official's ratings and comments, verified afterwards.
- **Question banks** per office/station or default for all, with answer options, per-class questions
  (AC / Non-AC / General) and **PSI weights**.
- Office and station filters on every list.

### Complaints
Raise a complaint (category, sub-category, coach, description, photo/PDF attachment) with an SLA; move it
through *created → in process → forwarded → completed* with history; overdue and "assigned to me" filters.

### Inventory
- Consumables (blankets, bedsheets, phenyl …) issued to and returned from a journey.
- **One grid for a whole round**: a row per coach, a column per item, nothing to pick first; "Same for every
  coach" fills whole columns; one confirmation records everything.
- Each coach's stock can be handed to the journey's **EHK or a janitor**; a person can only return what they
  received. Balance and ledger per coach and person. Transactions are immutable — a mistake is corrected with a
  new transaction.

### Reports
Inspection list, PSI statement, attendance summary, journey report, inspections, PNR/OTP verification,
timetable sync, PSI breakdown, coach sheet, complaints, inventory — with office/station/train/date filters, a
custom report header per office, geo-tagged photos, and **Excel and PDF downloads**. Offline, reports are
calculated on the device from local data and labelled as such.

### Master data
| Section | What it manages |
|---|---|
| Trains & Coaches | Trains, rake (coach list with classes), inspection rounds, timetable from RailRadar, attendance stations, feedback targets (Train Master) |
| Users | Staff accounts, sign-in, role, station, KYC, **face** and **fingerprint** enrolment |
| Divisions | Stations / headquarters of an office |
| Clients & Credits | Offices, their module subscription, per-journey credit rate, wallet top-ups and ledger (Super Admin) |
| Office setup | Wizard: state → city → stations → trains, read from the railway network; coaches fetched automatically |
| Role rights | Which role may do what, per office or station, in plain words |
| Question banks | Feedback questionnaires, answer options, PSI weights, assignment to stations |
| Complaint categories / departments | Complaint taxonomy, SLAs and routing |
| Inventory items | Consumables, units and ideal quantities |
| Division policy | Operating rules: GPS, face/fingerprint thresholds, liveness, offline session hours, PNR/OTP, route check… |
| Report header | Header printed on downloaded reports |

### Profile and security status
Edit your own name, language, contact and personal details; changing the sign-in email or mobile needs the
current password. Change password. The **Security status** page shows device integrity, network, location and
offline-lease state.

---

## 3. Tech stack

### Client — one build for the web app and the Android app
| Area | Technology |
|---|---|
| UI | **React 19**, hand-rolled hash router (`src/app/router.js`), no UI kit |
| Build | **Vite 8** (Rolldown) |
| Styling | **Tailwind CSS 4** (`@tailwindcss/vite`), self-hosted Inter font |
| Device database | **SQLite WASM** (`@sqlite.org/sqlite-wasm`) on **OPFS**, SyncAccessHandle-pool VFS, in a dedicated worker |
| Offline shell | **vite-plugin-pwa + Workbox** (`injectManifest`, precache only, no runtime caching) |
| Face recognition | **face-api.js** (`@vladmandic/face-api`, TensorFlow.js; models precached), 128-float descriptors |
| Exports | **jsPDF + jspdf-autotable**, Excel export |
| Native shell | **Capacitor 8** (Android only) with first-party Kotlin plugins |
| OTA updates | **@capgo/capacitor-updater** (app-controlled, `autoUpdate: false`) |
| Tests | **Vitest** (real SQLite in memory/file), **Playwright** (offline e2e, live smoke) |

### Android
Kotlin, JDK 21, minSdk 26 / target 36, R8. Plugins: `SwachhFingerprint` (ACPL AST300 driver + an ISO/IEC
19794-2 minutiae matcher), `SwachhSecurity` (developer mode, USB debugging, network/VPN, location integrity),
`SwachhFiles` (saves Excel/PDF reports to the phone's Downloads, since a WebView cannot follow a blob link). Signed in CI; APK self-hosted at `/downloads/`.

### Backend
| Area | Technology |
|---|---|
| API | **FastAPI** on **Uvicorn**, Python ≥ 3.12 |
| Data | **SQLAlchemy 2**, **Alembic**, **PostgreSQL 16** (psycopg 3); SQLite works for local development |
| Validation | **Pydantic 2** strict models (unknown fields are refused) |
| Auth | scrypt password hashes, opaque session tokens, self-hosted image CAPTCHA, SMS OTP sign-in |
| HTTP out | httpx (SMS, PNR, geocoding, RailRadar) |
| Tests | **pytest** against a throw-away real PostgreSQL (`pgserver`), or SQLite (`TEST_DB=sqlite`) |
| Lint | Ruff |

### Infrastructure
nginx (TLS, static app, `/api` proxy, rate limits, `/downloads/`) · systemd (API + timers) · PostgreSQL in
Docker on `127.0.0.1:5433` · Let's Encrypt · GitHub Actions → SSH forced command · media on local disk
(or Firebase Storage).

### External services and what happens without them
| Service | Used for | Without it |
|---|---|---|
| PostgreSQL | everything | required |
| RailRadar | train composition (coaches), timetables, return trains, PNR | trains are set up by hand; PNR falls back to RapidAPI |
| RapidAPI PNR | PNR verification fallback | per division policy, feedback stays pending verification |
| SMS gateway (MSG91 / HTTP) | OTP sign-in, passenger OTP | password sign-in still works; OTP steps unavailable |
| Google Maps / geocoding | maps and addresses on records | coordinates are shown instead |

RailRadar is used with the operator's written permission, politely: robots.txt respected, requests spaced
out, no CAPTCHA workarounds.

---

## 4. Architecture

```
┌──────────── DEVICE: browser PWA, or Android WebView at https://localhost (same build) ────────────┐
│                                                                                                  │
│  React screens                                                                                   │
│     ├─ READ  ─► localFirstApi ─► server when reachable ─► store in SQLite, add this device's     │
│     │                    │                                 not-yet-synced records on top         │
│     │                    └─► localApi (SQLite only) when offline — screens say "offline"        │
│     │                                                                                            │
│     └─ WRITE ─► operationsQueue.submit ─► localStore.capture — ONE SQLite transaction:           │
│                     │                     record + media_files + sync_outbox + audit_events     │
│                     │                     media bytes ─► OPFS                                    │
│                     ├─ flush: POST /media ─► PUT /media/{id}/content ─► POST /sync/batch        │
│                     ├─ pull : GET /sync/changes?since=<cursor> (journeys, masters, profiles)    │
│                     └─ cleanup: delete what the server already has (localCleanup.js)            │
│                                                                                                  │
│  SQLite WASM · OPFS · worker · device schema v22 · face-api · Kotlin plugins (APK)              │
└──────────────────────────────────────┬───────────────────────────────────────────────────────────┘
                                       │ HTTPS · Bearer token
┌──────────────────────────────────────▼───────────────────────────────────────────────────────────┐
│ nginx ─► uvicorn/FastAPI (swachhsafar-api.service; `alembic upgrade head` on every start)        │
│          routers in app/api/v1 · services in app/services · providers for RailRadar/PNR/SMS     │
│      ─► PostgreSQL 16 (Docker, loopback)        timers: plan journeys · sync timetables ·        │
│                                                          DB backup · certificate renewal          │
└──────────────────────────────────────┬───────────────────────────────────────────────────────────┘
                                       │
┌──────────────────────────────────────▼───────────────────────────────────────────────────────────┐
│ GitHub Actions: test-web + test-backend ─► build-web + build-apk ─► deploy ─► publish-bundle     │
│ The server never builds: it only receives finished bundles (deploy/scripts/receive-release.sh). │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### Offline-first, in four rules
1. **Every capture is saved on the device first**, atomically with its media and its outbox entry, so nothing
   is lost when the network drops or the app is killed.
2. **Delivery is exactly once and in order.** Record ids are generated at capture; the server treats a repeat
   as a replay (`check_replay` with a payload hash), and one open outbox operation per record keeps order.
3. **The same rules run on both sides.** Business rules (stage order, return limits, duplicates, permissions)
   are checked on the device (repositories + SQLite triggers) and again on the server.
4. **The device keeps only what it still needs.** After each sync it deletes uploaded photos/videos, synced
   records of finished journeys, old journeys, delivered outbox entries and old logs, then compacts the
   database ([`src/database/localCleanup.js`](src/database/localCleanup.js)). Nothing not yet on the server
   is ever deleted.

### Frontend map
| Folder | Contents |
|---|---|
| `src/app` | `session.jsx` (sign-in, `/auth/me`, API client, queue), `router.js`, `modules.js`, `Layout.jsx`, `division.jsx` (office/station picker) |
| `src/pages` | Login, Profile, Security status, Install/Download pages, and `ops/` — one file per module, `ops/masters/` for Master data |
| `src/components` | `ui.jsx` primitives (Panel, Table, Tabs, Dialog, Field…), capture widgets, journey picker, maps, PWA banners |
| `src/database` | SQLite worker and adapter, migrations (v1–v22), one repository per domain, media store, local cleanup |
| `src/services` | `apiClient`, `localFirstApi`, `localApi`, `operationsQueue`, `localStore`, local reports, authorization mirror |
| `src/face`, `src/fingerprint` | Face engine, live/group capture, liveness (blink, 3-D head movement), matching; fingerprint bridge |
| `src/security` | Policy engine, device/network/location checks, offline lease, CAPTCHA, developer-mode gate |
| `src/pwa` | Service worker, update logic (`freshStart`, `bundleUpdate`, `appUpdate`, `staleChunk`) |
| `src/utils` | Business dates (Asia/Kolkata), coach classes, attendance stages, route windows, exporters, validation |

### Backend map
| Folder | Contents |
|---|---|
| `app/api/v1` | HTTP routers (thin): auth, users, divisions, clients, railway, trains, journeys, operations (attendance/inspections), feedback, complaints, inventory, media, reports, sync, releases, security, geo |
| `app/services` | All business logic, one module per domain (`journeys.py`, `attendance.py`, `feedback.py`, `railway.py`, `trains.py`, `sync.py`, …) |
| `app/models` | SQLAlchemy models |
| `app/schemas` | Pydantic request/response models |
| `app/security` | Permission catalog, principal, tokens, passwords, CAPTCHA, offline lease, rate limits |
| `app/providers` | RailRadar (timetables, composition, PNR), RapidAPI PNR, SMS, storage |
| `app/cli.py` | Admin commands (see [§14](#14-scheduled-jobs-and-the-admin-cli)) |
| `alembic/versions` | Migrations 0001–0029 |

---

## 5. How the main flows work

### Setting up an office
1. Super Admin creates the **client (office)**, picks its modules, sets the per-journey credit rate and tops up
   the wallet.
2. **Office setup wizard**: state → city → stations → trains, read from the railway network. Coaches are fetched
   from RailRadar's coach position and classified AC / Non-AC / General; return trains are linked automatically.
3. Admin adds users (with sign-in), enrols faces/fingerprints, sets question banks, policies and rights.

### Journey lifecycle
1. **Planned** — created by hand, or by the nightly `plan-journeys` job three days ahead for auto-planned trains.
   Credits are deducted from the office wallet when the journey is created.
2. **Active** — from departure until the train (or its return train) reaches its destination; field work is
   possible only then (plus a policy grace period for late returns).
3. **History / cancelled** — read-only.

### A capture, end to end (e.g. attendance)
1. Screen validates and calls `queue.submit({ type: 'attendance.create', payload, media })`.
2. `localStore.capture` authorises (mirror of the server's rules), runs the repository's `prepare…` checks,
   writes record + media + outbox + audit in one transaction.
3. The queue flushes when online: uploads media, then posts the operation to `/sync/batch`.
4. The server re-checks everything, stores the record, and answers `synced`, `rejected` or `conflict`.
   Rejected records stay on the device with the reason until retried or discarded.

### Passenger feedback
Start (passenger details) → **OTP** to the passenger's mobile → **PNR check** (train, date, coach must match the
journey; RailRadar, then RapidAPI; cached) → ratings → complete. Each division's policy decides which steps are
required. A verified, completed feedback counts towards the coach/day target and the PSI.

### PSI (Passenger Satisfaction Index)
Each question carries a PSI weight. A feedback's score is the weighted average of its answers, normalised to the
bank's rating scale; the PSI of a coach, train or period is the average over its feedback.
The *Passenger feedback* sheet and the *PSI statement* count a coach over the whole journey instead: its feedback
scores are added up and divided by the journey's days (D1, D2, …), so one feedback at 100 on a 4-day journey is 25 %.

---

## 6. Organisations, roles and permissions

- **Permissions** are fine-grained codes (`attendance.submit`, `inventory.transact`, `reports.read`, …) defined in
  [`backend/app/security/catalog.py`](backend/app/security/catalog.py), each belonging to a module. The UI shows
  them in plain words ([`src/utils/permissionNames.js`](src/utils/permissionNames.js)).
- **Roles** (Super Admin, Admin, Manager, Supervisor/EHK, Janitor, Contractor) get default grants; an office or a
  station can override a role's rights (Master data → Role rights).
- **Scope**: grants apply per division. The Super Admin sees every office and division — pickers are filters,
  not limits. Temporary **charge** of another division can be given for a date range.
- **Two gates**: a module must be in the office's subscription *and* the user needs a permission in it. The
  server strips unsubscribed modules' permissions from `/auth/me` and refuses their endpoints.

---

## 7. Security

| Area | How |
|---|---|
| Sign-in | Email/Employee ID + password (scrypt) or mobile + SMS OTP, both behind a self-hosted image CAPTCHA that refreshes itself before it expires; lockout after repeated failures |
| Sessions | Opaque bearer tokens (only a hash is stored), idle expiry, revocable per device; a password change ends other sessions |
| Credentials | Changing the sign-in email/mobile needs the current password (same lockout) |
| Offline | A server-signed **offline lease** (max 24 h, lowered by policy) lets a signed-in user keep working offline |
| Device integrity | APK: developer mode / USB debugging gate, VPN and network checks, location integrity; evidence attached to captures |
| Biometrics | Only templates are stored (face: 128-float descriptor; fingerprint: ISO minutiae), never images; matched on the device, re-checked on the server against the division threshold |
| Liveness | Blink detection (solo), blink or 3-D head movement of anyone in a group photo |
| Data rules | Immutable ledgers and histories enforced by triggers (inventory, audit, complaint history, credit ledger) |
| Web | CSP and security headers in nginx; no third-party scripts except Google Maps |
| Audit | Every change writes an audit event (who, what, which division) |

See [docs/SECURITY.md](docs/SECURITY.md) and [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).

---

## 8. Updates: web, over-the-air and APK

| Channel | How it updates |
|---|---|
| **Web app (PWA)** | The service worker checks on every start, hourly and on resume. A new version found **when the app has just been opened** loads at once; one found **while someone is working** downloads in the background and loads the next time the app is opened (or after 30 min in the background). Never under an open dialog. ([`src/pwa/freshStart.js`](src/pwa/freshStart.js)) |
| **Android, web code** | Over-the-air bundles: CI publishes each web build; the app downloads it, checks its SHA-256 and switches to it on the next fresh start. A bundle that fails to start rolls back by itself. ([docs/OTA_UPDATES.md](docs/OTA_UPDATES.md)) |
| **Android, native code** | Only when native code changes: the app shows "New version available" with a Download link to the new APK. |

A page left open across a deploy can still load its lazily-loaded files: each deploy keeps the previous
releases' assets for 14 days, and if a file is still missing the page reloads itself into the new version
([`src/pwa/staleChunk.js`](src/pwa/staleChunk.js)). Offline records survive every kind of update.

---

## 9. Repository layout

```
swachhsafar/
├─ src/                    React app (see §4 "Frontend map")
├─ public/                 Icons, logo, face models, robots.txt
├─ backend/
│  ├─ app/                 FastAPI application (see §4 "Backend map")
│  ├─ alembic/versions/    Server migrations 0001–0029
│  └─ tests/               pytest suite (~380 tests)
├─ android/                Capacitor project + Kotlin plugins (fingerprint, security, files)
├─ deploy/
│  ├─ nginx/               Site config, app config, security headers
│  ├─ scripts/             install-server, postgres-container, receive-release, backup, certificates, rollback
│  └─ systemd/             API service and timers
├─ scripts/                publish-bundle, describe-apk, local start helpers, vitest runner
├─ tests/
│  ├─ unit/                Vitest (~55 files, real SQLite)
│  ├─ e2e-offline/         Playwright against the production build with a fake network
│  ├─ e2e-live/            Smoke test against the deployed site
│  ├─ helpers/, fixtures/  Shared fixtures (operational data, memory DB, report parity)
├─ docs/                   Design and operations documents (see §19)
├─ .github/workflows/      deploy.yml — the whole pipeline
├─ vite.config.js · capacitor.config.json · pwa-assets.config.js · playwright.*.config.js
```

---

## 10. Getting started (local development)

### Prerequisites
- **Node.js 22** and npm
- **Python 3.12** (a virtual environment in `backend/.venv`)
- Optional: PostgreSQL 16 (SQLite is fine locally), Android Studio + JDK 21 for the APK,
  [mkcert](https://github.com/FiloSottile/mkcert) for HTTPS on a phone

### 1. Backend
```bash
cd backend
python -m venv .venv                       # or: uv venv --python 3.12 .venv
.venv/Scripts/pip install -e ".[test]"     # Linux/macOS: .venv/bin/pip
cp .env.example .env                       # then edit: DATABASE_URL, OTP_PEPPER, CORS_ORIGINS …
.venv/Scripts/python -m alembic upgrade head
.venv/Scripts/python -m app.cli create-division --code JBP --name "Jabalpur Division"
.venv/Scripts/python -m app.cli create-superadmin --division-code JBP --emp-id SA001 --name "Your Name" --email you@example.com
.venv/Scripts/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```
For SQLite set `DATABASE_URL=sqlite:///./var/swachh_local.db`. On Windows,
`scripts/start-backend.ps1` migrates and starts the API in one step. API docs: http://127.0.0.1:8000/docs.

### 2. Web app
```bash
npm install
npm run dev            # https://localhost:5173 when .cert/ has an mkcert certificate; /api is proxied to :8000
```
OPFS (the device database) needs a **secure context**: `localhost` works; for a phone on the LAN create a
certificate (`mkcert -cert-file .cert/dev-cert.pem -key-file .cert/dev-key.pem <LAN IP> localhost`).

Other scripts:
```bash
npm run build          # production PWA -> dist/
npm run preview        # serve dist/ on http://localhost:4173
npm run preview:lan    # same over HTTPS for a phone
npm run build:demo     # demo build with sample data, no backend -> dist-demo/
npm run generate-pwa-assets   # regenerate icons from public/logo.svg
```

### 3. Android app (optional)
```bash
npm run build && npx cap sync android
# open android/ in Android Studio, or: cd android && ./gradlew assembleDebug
```
Release signing, versioning and device testing: [docs/ANDROID_SETUP.md](docs/ANDROID_SETUP.md),
[docs/ANDROID_TESTING.md](docs/ANDROID_TESTING.md).

---

## 11. Configuration

### Backend (`backend/.env` locally, `/etc/swachhsafar/backend.env` in production)
Settings live in [`backend/app/config.py`](backend/app/config.py); the service's `EnvironmentFile` overrides
`backend/.env`. **Never commit real values** — `.env.example` files are templates only.

| Variable | Purpose |
|---|---|
| `ENVIRONMENT` | `development` / `test` / `production` |
| `DATABASE_URL` | SQLAlchemy URL (PostgreSQL in production) |
| `OTP_PEPPER` | Secret mixed into OTP hashes |
| `CORS_ORIGINS` | JSON list of allowed origins |
| `STORAGE_BACKEND`, `LOCAL_MEDIA_DIR` | Media storage (`local` disk or `firebase`) |
| `SMS_PROVIDER`, `SMS_*` | `disabled` / `msg91` / `http` / `alots`, templates, DLT entity |
| `PNR_PROVIDER`, `PNR_API_*`, `RAILRADAR_PNR_*`, `PNR_CACHE_*` | PNR verification providers and cache |
| `RAILRADAR_ENABLED`, `RAILRADAR_BASE_URL` | Train composition and timetables |
| `GEOCODE_PROVIDER`, `OSM_GEOCODE_URL`, `PHOTON_GEOCODE_URL` | Server-side reverse geocoding: OpenStreetMap Nominatim, falling back to Photon (no keys). `auto`/`osm` (default), `nominatim`, `photon`, `disabled`. Google (`GEOCODE_API_KEY`) is switched off for now. |
| `CAPTCHA_*`, `LOGIN_MAX_FAILURES`, `LOGIN_FAILURE_WINDOW_SECONDS`, `SESSION_IDLE_DAYS` | Sign-in protection and sessions |
| `RELEASE_PUBLISH_TOKEN`, `WEB_BUNDLE_MAX_*` | Publishing over-the-air bundles (must equal the GitHub secret) |
| `VPN_PROVIDER`, `VPN_*`, `TRUSTED_PROXY_HOPS` | Network checks behind nginx |

### Web app (build time)
| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | API base; relative (`/api/v1`) for the PWA, absolute for the APK |
| `VITE_DEMO_MODE` | `true` builds the demo with sample data |
| `VITE_GOOGLE_MAPS_API_KEY`, `_REGION`, `_LANGUAGE` | Google Maps: switched off for now (billing overdue); the map and the device-side address lookup use OpenStreetMap |
| `VITE_BUILD_SHA` | Set by CI; used to compare builds |

### Per-division policy (Master data → Division policy)
GPS required and accuracy, attendance route check (`off` / `flag` / `block`), face match threshold (0.3–0.7),
fingerprint score, liveness, offline session hours (≤ 24), group photo attendance, PNR/OTP requirements,
complaint SLA defaults, late-entry grace days.

---

## 12. Databases and migrations

### Server — PostgreSQL, Alembic
`alembic upgrade head` runs automatically when the API service starts. Migrations so far:

| Range | Adds |
|---|---|
| 0001–0007 | Core schema, reference data, media, face, security, fingerprint, group-photo attendance |
| 0008–0010 | Own authentication (replacing Firebase Auth), OTA web bundles |
| 0011–0016 | Clients and credits (append-only ledger), liveness challenges, office role rights, division kinds |
| 0017–0020 | Railway setup (stations, trains from RailRadar), General coach class, return legs, full coach-code list |
| 0021–0027 | Station-wise attendance, Train Master feedback and timetables, answer options, PNR lookups, attendance windows and route check |
| 0028–0029 | Inventory to a person (EHK/janitor), passenger feedback ticket columns |

Full table reference: [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md).

### Device — SQLite WASM, `PRAGMA user_version`
[`src/database/migrations.js`](src/database/migrations.js) and
[`src/database/operationalMigrations.js`](src/database/operationalMigrations.js) (v1–v22) run on every app
start, each in its own transaction with the version bump. Recent ones: v15–v16 General coach class, v17
station-wise attendance, v18 inspections in any order, v19 answer options, v20 clearing synced data, v21
missed attendance stages, v22 inventory to a person.

> **Migration numbers are shared by everyone.** Before adding a server or device migration, pull `main` and
> take the next free number. If two branches add the same number, renumber yours **before** pushing — a phone
> that has already applied version *n* never runs another migration numbered *n*.

---

## 13. API reference

All endpoints are under `/api/v1`, JSON in and out, `Authorization: Bearer <token>`. Interactive docs at
`/docs` on a development server. Errors have the shape `{"error": {"code", "message", "details"}}`.

| Area | Endpoints |
|---|---|
| **Auth** | `GET /auth/captcha`, `GET /auth/captcha/image`, `POST /auth/captcha/check`, `POST /auth/login`, `POST /auth/otp/request`, `POST /auth/otp/verify`, `POST /auth/logout`, `POST /auth/password`, `GET /auth/session`, `GET /auth/me`, `PATCH /auth/me`, `GET /auth/lease` |
| **Users** | `GET/POST /users`, `GET/PATCH /users/{id}`, `POST /users/{id}/signin`, `/password`, `/status`, `GET /users/{id}/account`, `GET/PUT/DELETE /users/{id}/face`, `GET/PUT/DELETE /users/{id}/fingerprint`, `GET /users/{id}/fingerprint/profile`, `GET/PUT /users/{id}/kyc`, `GET/POST /users/charge-maps`, `POST /users/charge-maps/{id}/end` |
| **Org** | `GET /roles`, `GET /permissions`, `GET/PUT /permissions/grants`, `DELETE /permissions/grants/{id}`, `GET/POST /divisions`, `PATCH /divisions/{id}`, `GET/PUT /divisions/{id}/policy`, `GET /audit` |
| **Clients** | `GET/POST /clients`, `GET/PATCH /clients/{id}`, `PUT /clients/{id}/modules`, `PUT /clients/{id}/credit-rate`, `POST /clients/{id}/credits`, `POST /clients/{id}/credits/adjust`, `GET /clients/{id}/wallet`, `GET /clients/{id}/ledger`, `GET/PUT /clients/{id}/setup` |
| **Railway** | `GET /railway/states`, `/cities`, `/stations`, `/stations/{code}/trains`, `/trains/{train_no}/coaches` |
| **Trains** | `GET/POST /trains`, `GET/PATCH /trains/{id}`, `PUT /trains/{id}/coaches`, `GET /trains/{id}/timetable`, `POST /trains/{id}/timetable/refresh`, `POST /trains/{id}/route`, `POST /trains/timetable/refresh`, `GET /trains/timetable/runs`, `GET /coaches` |
| **Journeys** | `GET/POST /journeys`, `GET/PATCH /journeys/{id}`, `POST /journeys/{id}/supervisor`, `POST /journeys/{id}/cancel`, `GET /journeys/{id}/feedback-plan`, `GET /journeys/{id}/summary`, `GET/POST /staff-allocation/{journey_id}`, `DELETE /staff-allocation/{journey_id}/{user_id}` |
| **Attendance** | `GET/POST /attendance`, `POST /attendance/group`, `GET /attendance/{id}`, `POST /attendance/{id}/review`, `GET /attendance/journeys/{id}/status`, `POST /attendance/journeys/{id}/route-refresh` |
| **Inspections** | `GET/POST /inspections`, `GET /inspections/{id}`, `POST /inspections/{id}/review`, `GET /inspections/journeys/{id}/status` |
| **Feedback** | `GET/POST /feedback/question-banks`, `POST /feedback/question-banks/{id}/activate`, `/assign`, `GET /feedback/questions`, `GET/POST /feedback/passenger`, `GET /feedback/passenger/{id}`, `POST …/verify-pnr`, `…/send-otp`, `…/verify-otp`, `…/complete`, `…/void`, `GET/POST /feedback/railway`, `POST /feedback/railway/{id}/review` |
| **Complaints** | `GET/POST /complaints`, `GET /complaints/{id}`, `POST /complaints/{id}/transition`, `GET/POST /complaints/departments`, `PATCH /complaints/departments/{id}`, `GET/POST /complaints/categories`, `PATCH /complaints/categories/{id}` |
| **Inventory** | `GET/POST /inventory/items`, `PATCH /inventory/items/{id}`, `POST /inventory/transactions`, `GET /inventory/journeys/{id}/transactions`, `GET /inventory/journeys/{id}/balance` |
| **Media** | `POST /media`, `PUT /media/{id}/content`, `GET /media/{id}`, `GET /media/{id}/download`, `GET /media/{id}/file` |
| **Sync** | `POST /sync/batch`, `GET /sync/operations/{op_id}`, `GET /sync/changes` |
| **Reports** | `GET /reports/attendance`, `/inspections`, `/feedback/{audience}`, `/psi`, `/psi/questions`, `/feedback-sheet`, `/complaints`, `/inventory`, `/feedback-targets`, `/feedback-verification`, `/timetable-sync`, `/inspection-list`, `/psi-statement`, `/attendance-summary`, `/journey-report`; `GET /dashboard/overview`, `/dashboard/divisions/{id}`, `/dashboard/divisions/{id}/map` |
| **Security** | `GET /security/network`, `GET/POST /security/events`, `GET /security/devices`, `POST /security/devices/{id}/revoke`, `/restore`, `GET /security/sms/status` |
| **App releases** | `GET /app/bundle/latest`, `GET /app/bundle/{build}/download`, `POST /app/bundle`, `GET/POST /app/channel/{channel}`, `GET /app/bundles` |
| **Geo** | `GET /geo/reverse` |

---

## 14. Scheduled jobs and the admin CLI

### systemd timers (production)
| Timer | When (UTC) | Does |
|---|---|---|
| `swachhsafar-plan-journeys` | daily 18:35 (00:05 IST) | Creates and charges journeys of auto-planned trains, three days ahead |
| `swachhsafar-sync-timetables` | 00:15, 06:15, 12:15, 18:15 | Reads Train Master timetables from RailRadar (new, stale or failed trains) |
| `swachhsafar-recheck-pnrs` | every 15 minutes | Re-checks PNRs of feedback saved while PNR fetching was off (`repnr_check` 0 → 1), voiding the invalid ones so the place can be taken again; idle while it is still off |
| `swachhsafar-db-backup` | daily 21:30 | PostgreSQL dump |
| `swachhsafar-cert-renew` | 00:00 and 12:00 | Renews the TLS certificate |

### CLI — `python -m app.cli <command>`
| Command | Purpose |
|---|---|
| `create-division --code --name` | Create a division |
| `create-superadmin --division-code --emp-id --name --email` | Create the first Super Admin (prompts for a password) |
| `set-password --emp-id` | Set or reset an employee's password |
| `set-role --email --role` | Change an employee's role |
| `plan-journeys [--date]` | Run the journey planner now |
| `sync-timetables [--all] [--retry-failed] [--division-code] [--limit]` | Read timetables now |
| `recheck-pnrs [--limit]` | Run the PNR re-check now (valid is kept, invalid is voided) |
| `pnr-check <PNR>` | Ask each configured PNR provider about one PNR (diagnostics, stores nothing) |
| `file-media-by-journey [--dry-run]` | Move media files into `journeys/<yyyy>/<mm>/<journey>/` (from `other/` or the older flat layout) |
| `import-firebase-passwords` | One-off migration from Firebase Auth |

On the server a CLI command must run with the service's environment:
```bash
sudo systemd-run --pty --collect --uid=swachhsafar \
  --property=EnvironmentFile=/etc/swachhsafar/backend.env \
  --property=WorkingDirectory=/var/www/html/swachhsafar2.0/swachhsafar/backend \
  /var/www/html/swachhsafar2.0/swachhsafar/backend/.venv/bin/python -m app.cli <command>
```

---

## 15. Testing

| Suite | Command | What it covers |
|---|---|---|
| Unit (web) | `npm test` | ~620 tests: repositories against real SQLite, migrations, sync, rules, face/liveness logic, updates, exports |
| Backend | `cd backend && python -m pytest` | ~380 tests against a throw-away PostgreSQL (`pgserver`); `TEST_DB=sqlite` for a quick run |
| Offline e2e | `npm run test:e2e:offline` | Playwright on the production build with a fake network: capture offline, reload, restart, reconnect and deliver once; face, PWA install, updates, shared devices, profile, layouts at phone/tablet/desktop widths |
| Live smoke | `npx playwright test -c playwright.live.config.js` | The deployed site answers and serves the app |

Tips:
- `pgserver` cannot start from a path that contains a space. If your checkout does (e.g.
  `swachh_safar 3.0`), run the backend tests through a directory junction/symlink without spaces.
- Don't run two backend test runs at the same time; they share the throw-away database.
- After pulling, run `npm install` — a teammate may have added a package (e.g. the PDF library).

---

## 16. CI/CD and deployment

Every push to `main` runs [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml):

```
test-web ─┐
          ├─► build-web ─┐
test-backend ┘           ├─► deploy ─► publish-bundle (OTA for the Android app)
          └─► build-apk ─┘
```

- **deploy** sends the built web app (and APK) over SSH to a forced command,
  [`receive-release.sh`](deploy/scripts/receive-release.sh), which: backs up the database → checks out the
  backend at the commit → installs dependencies if they changed → restarts the API (migrations run) → checks
  health and **rolls back the backend** if it does not come up → switches the frontend atomically (keeping
  recent assets) → publishes the APK.
- **publish-bundle** posts the web bundle to `/app/bundle` with `RELEASE_PUBLISH_TOKEN`, for over-the-air updates.

**Repository settings** — Secrets: `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `ANDROID_KEYSTORE_B64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `RELEASE_PUBLISH_TOKEN`.
Variables: `DEPLOY_HOST`, `BUILD_APK`, `PUBLISH_BUNDLE`, `MIN_NATIVE_VERSION`, `RELEASE_CHANNEL_ROLLOUT`,
`APK_API_BASE_URL`, `VITE_GOOGLE_MAPS_API_KEY`.

**On the server**
| Path | What |
|---|---|
| `/var/www/html/swachhsafar2.0/swachhsafar` | Backend checkout (managed by deploys — do not edit files here) |
| `/var/www/html/swachhsafar2.0/current` → `releases/<time>-<sha>` | Live web app (last 5 releases kept) |
| `/etc/swachhsafar/backend.env` | Production settings (read by `swachhsafar-api`) |
| `/usr/local/sbin/swachh-receive-release` | Installed copy of `receive-release.sh` — reinstall after changing it |

Runbook, first-time server install, certificates and rollback: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and
[docs/DEPLOYMENT_CHECKLIST.md](docs/DEPLOYMENT_CHECKLIST.md).

---

## 17. Working on this codebase

- **One branch per change**, tested locally, then merged to `main`; `main` deploys automatically.
- **Same rule on both sides**: when you add or change a business rule, change it in the backend service *and*
  in the device repository (and its SQLite trigger, if any), and test both.
- **New table or column** → a server Alembic migration *and*, if the phone stores it, a device migration
  (§12). Update [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md).
- **New permission** → `backend/app/security/catalog.py` (with its module) and a plain-language name in
  `src/utils/permissionNames.js` (a unit test checks every permission has one).
- **New module/screen** → register it in `src/app/modules.js`.
- **Native plugin change** → raise `MIN_NATIVE_VERSION` in the same commit, so phones without the new APK are
  not sent a bundle that needs it.
- Keep comments explaining *why*; keep secrets out of the repository (`.env.example` holds names, not values).
- Times are business dates in **Asia/Kolkata** (`src/utils/businessDate.js`, `app/timeutil.py`).

---

## 18. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Deploy fails: *local changes … would be overwritten by checkout* | A tracked file was edited on the server. Move real values into `/etc/swachhsafar/backend.env`, then `sudo git checkout -- <file>` in the server checkout and re-run the job. |
| Deploy fails: *password authentication failed for user swachh* | The database password on the server drifted from `DATABASE_URL`; fix it on the server. |
| publish-bundle: *HTTP 401 Invalid release token* | `RELEASE_PUBLISH_TOKEN` in `/etc/swachhsafar/backend.env` differs from the GitHub secret; set both to the same value and `sudo systemctl restart swachhsafar-api`. |
| *Failed to fetch dynamically imported module* | The page was an older version than the server. The app now reloads itself; make sure the server's `swachh-receive-release` is the current script (it keeps old assets). |
| Build fails on a missing package after pulling | Run `npm install`. |
| The device database does not open in development | OPFS needs HTTPS or `localhost`; use the mkcert certificate. |
| PNR checks say *unavailable* | `python -m app.cli pnr-check <PNR>` on the server shows what each provider answered. |
| A train has no coaches after setup | RailRadar has no coach position for it; type the coaches in Master data → Trains. |

---

## 19. Further documentation

| Document | Covers |
|---|---|
| [docs/FINAL_REPORT.md](docs/FINAL_REPORT.md) | Project report: decisions, alternatives, risks, recommendations |
| [docs/PHASE1.md](docs/PHASE1.md) / [docs/PHASE2.md](docs/PHASE2.md) | Offline architecture, sync workflow, device database, local cleanup |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | Every server table |
| [docs/CLIENTS_AND_CREDITS.md](docs/CLIENTS_AND_CREDITS.md) | Offices, module subscriptions, role rights, credit wallet |
| [docs/TRAIN_MASTER_FEEDBACK.md](docs/TRAIN_MASTER_FEEDBACK.md) | Feedback targets, timetables, OTP + PNR, reports |
| [docs/STATION_ACTIVITIES.md](docs/STATION_ACTIVITIES.md) · [docs/STATION_ACTIVITIES_ROLLOUT.md](docs/STATION_ACTIVITIES_ROLLOUT.md) | Garbage collection and carriage watering at stations: Train Master stations, live-camera capture offline, station-wise report |
| [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) · [docs/SECURITY.md](docs/SECURITY.md) · [docs/SECURITY_TEST_REPORT.md](docs/SECURITY_TEST_REPORT.md) | Sign-in, sessions, threat model, tests |
| [docs/FACE_ENROLLMENT.md](docs/FACE_ENROLLMENT.md) · [docs/FINGERPRINT.md](docs/FINGERPRINT.md) | Biometrics |
| [docs/OTA_UPDATES.md](docs/OTA_UPDATES.md) | Over-the-air bundles, channels, rollout, rollback |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) · [docs/DEPLOYMENT_CHECKLIST.md](docs/DEPLOYMENT_CHECKLIST.md) | Production runbook |
| [docs/ANDROID_SETUP.md](docs/ANDROID_SETUP.md) · [docs/ANDROID_TESTING.md](docs/ANDROID_TESTING.md) | APK build and device testing |
| [docs/OTP_PROVIDER_SETUP.md](docs/OTP_PROVIDER_SETUP.md) | SMS gateway setup |
| [docs/CHECKPOINTS.md](docs/CHECKPOINTS.md) | Per-module checkpoint audit |
