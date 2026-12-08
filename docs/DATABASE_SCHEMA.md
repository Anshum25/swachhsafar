# Database schema

Generated from the SQLAlchemy models in `backend/app/models` (52 tables). The migrations in `backend/alembic/versions` create the same tables; regenerate this file when a model changes.

## How client-wise scoping works

```
clients (office)
  └── divisions            divisions.client_id → clients.id
        └── users, trains, journeys, masters, records   <table>.division_id → divisions.id
```

Only `clients`, `credit_ledger` and `divisions` carry a `client_id`. Every master and operational table carries `division_id`, so "everything for client X" is always:

```sql
SELECT * FROM journeys
WHERE division_id IN (SELECT id FROM divisions WHERE client_id = :client_id);
```

Child tables without their own `division_id` (`train_coaches`, `questions`, `journey_coaches`, ratings, `complaint_history`, `complaint_attachments`, `otp_challenges`) follow their parent row.

## Master data

| Screen (Masters menu) | Tables | Scoped by |
|---|---|---|
| Trains & Coaches | `trains`, `train_coaches` | division |
| Users | `users`, `user_credentials`, `employee_kyc`, `face_enrollments`, `fingerprint_enrollments`, `charge_maps`, `user_divisions` | division |
| Divisions | `divisions` | client |
| Clients & Credits | `clients`, `credit_ledger` | client (Super Admin only) |
| Role rights | `roles`, `permissions`, `role_permissions` | global, with optional per-division overrides |
| Question Banks | `question_banks`, `questions` | division (`division_id` NULL = global bank) |
| Complaint Categories | `complaint_categories` | division |
| Complaint Departments | `complaint_departments` | division |
| Inventory Items | `inventory_items` | division |
| Division Policy | `division_policies` | division (one row each) |

All IDs are UUIDs (stored as `CHAR(32)` on SQLite, `UUID` on PostgreSQL) except `roles.id` (integer) and `permissions.code` (text). Timestamps are timezone-aware.

## Tables

| Area | Table | Scope |
|---|---|---|
| Clients and billing (scope level 1: the office) | [`clients`](#clients) | - |
| Clients and billing (scope level 1: the office) | [`credit_ledger`](#credit_ledger) | client |
| Organisation and access | [`divisions`](#divisions) | client |
| Organisation and access | [`roles`](#roles) | - |
| Organisation and access | [`permissions`](#permissions) | - |
| Organisation and access | [`role_permissions`](#role_permissions) | division |
| Organisation and access | [`users`](#users) | division |
| Organisation and access | [`employee_kyc`](#employee_kyc) | - |
| Organisation and access | [`charge_maps`](#charge_maps) | division |
| Organisation and access | [`user_divisions`](#user_divisions) | division |
| Organisation and access | [`division_policies`](#division_policies) | division |
| Organisation and access | [`audit_logs`](#audit_logs) | division |
| Master data: trains | [`trains`](#trains) | division |
| Master data: trains | [`train_coaches`](#train_coaches) | - |
| Master data: feedback | [`question_banks`](#question_banks) | division |
| Master data: feedback | [`questions`](#questions) | - |
| Master data: complaints | [`complaint_departments`](#complaint_departments) | division |
| Master data: complaints | [`complaint_categories`](#complaint_categories) | division |
| Master data: complaints | [`complaint_counters`](#complaint_counters) | division |
| Master data: inventory | [`inventory_items`](#inventory_items) | division |
| Journeys | [`journeys`](#journeys) | division |
| Journeys | [`journey_coaches`](#journey_coaches) | - |
| Journeys | [`staff_allocations`](#staff_allocations) | division |
| Operations (recorded on the phone) | [`attendance`](#attendance) | division |
| Operations (recorded on the phone) | [`inspections`](#inspections) | division |
| Operations (recorded on the phone) | [`media_objects`](#media_objects) | division |
| Feedback records | [`passenger_feedback`](#passenger_feedback) | division |
| Feedback records | [`passenger_feedback_ratings`](#passenger_feedback_ratings) | - |
| Feedback records | [`otp_challenges`](#otp_challenges) | - |
| Feedback records | [`railway_feedback`](#railway_feedback) | division |
| Feedback records | [`railway_feedback_ratings`](#railway_feedback_ratings) | - |
| Complaints records | [`complaints`](#complaints) | division |
| Complaints records | [`complaint_history`](#complaint_history) | - |
| Complaints records | [`complaint_attachments`](#complaint_attachments) | - |
| Inventory records | [`inventory_transactions`](#inventory_transactions) | division |
| Station activities | [`train_activities`](#train_activities) | - |
| Station activities | [`train_activity_stations`](#train_activity_stations) | - |
| Station activities | [`journey_station_tasks`](#journey_station_tasks) | - |
| Station activities | [`station_activity_records`](#station_activity_records) | division |
| Station activities | [`station_activity_photos`](#station_activity_photos) | - |
| Biometrics | [`face_enrollments`](#face_enrollments) | division |
| Biometrics | [`fingerprint_enrollments`](#fingerprint_enrollments) | division |
| Sign-in and security | [`user_credentials`](#user_credentials) | - |
| Sign-in and security | [`auth_sessions`](#auth_sessions) | - |
| Sign-in and security | [`devices`](#devices) | - |
| Sign-in and security | [`login_otps`](#login_otps) | - |
| Sign-in and security | [`login_attempts`](#login_attempts) | - |
| Sign-in and security | [`security_events`](#security_events) | division |
| Sign-in and security | [`captcha_uses`](#captcha_uses) | - |
| Sync, releases, temporary | [`sync_operations`](#sync_operations) | - |
| Sync, releases, temporary | [`web_bundles`](#web_bundles) | - |
| Sync, releases, temporary | [`web_channels`](#web_channels) | - |

## Clients and billing (scope level 1: the office)

### clients

| Column | Type | Keys / rules |
|---|---|---|
| `office_id` | VARUUID | unique not null |
| `name` | VARCHAR(150) | not null |
| `contact_name` | VARCHAR(100) |  |
| `contact_mobile` | VARCHAR(10) |  |
| `contact_email` | VARCHAR(254) |  |
| `gstin` | VARCHAR(15) |  |
| `address` | TEXT |  |
| `status` | VARCHAR(10) | not null |
| `enabled_modules` | JSON | not null |
| `credit_balance` | INTEGER | not null |
| `credit_per_journey` | INTEGER | not null |
| `low_credit_threshold` | INTEGER | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### credit_ledger

| Column | Type | Keys / rules |
|---|---|---|
| `created_at` | DATETIME | not null |
| `client_id` | UUID | → clients.id not null |
| `delta` | INTEGER | not null |
| `balance_after` | INTEGER | not null |
| `reason` | VARCHAR(20) | not null |
| `journey_id` | UUID |  |
| `reference` | VARCHAR(100) |  |
| `note` | TEXT |  |
| `created_by_id` | UUID | → users.id |
| `is_system` | BOOLEAN | not null |
| `id` | UUID | PK |


## Organisation and access

### divisions

| Column | Type | Keys / rules |
|---|---|---|
| `code` | VARCHAR(16) | unique not null |
| `name` | VARCHAR(100) | not null |
| `is_active` | BOOLEAN | not null |
| `client_id` | UUID | → clients.id not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### roles

| Column | Type | Keys / rules |
|---|---|---|
| `id` | INTEGER | PK |
| `code` | VARUUID | unique not null |
| `name` | VARCHAR(50) | not null |
| `level` | INTEGER | not null |

### permissions

| Column | Type | Keys / rules |
|---|---|---|
| `code` | VARCHAR(64) | PK |
| `module` | VARUUID | not null |
| `description` | VARCHAR(200) | not null |

### role_permissions

| Column | Type | Keys / rules |
|---|---|---|
| `role_id` | INTEGER | → roles.id not null |
| `permission_code` | VARCHAR(64) | → permissions.code not null |
| `division_id` | UUID | → divisions.id |
| `effect` | VARCHAR(8) | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### users

| Column | Type | Keys / rules |
|---|---|---|
| `firebase_uid` | VARCHAR(128) | unique |
| `emp_id` | VARUUID | not null |
| `name` | VARCHAR(100) | not null |
| `name_hindi` | VARCHAR(100) |  |
| `email` | VARCHAR(254) |  |
| `mobile` | VARCHAR(10) |  |
| `gender` | VARCHAR(1) |  |
| `designation` | VARCHAR(100) |  |
| `lang` | VARCHAR(5) | not null |
| `role_id` | INTEGER | → roles.id not null |
| `division_id` | UUID | → divisions.id not null |
| `status` | VARCHAR(10) | not null |
| `deleted_at` | DATETIME |  |
| `created_by_id` | UUID | → users.id |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### employee_kyc

| Column | Type | Keys / rules |
|---|---|---|
| `user_id` | UUID | PK → users.id |
| `father_name` | VARCHAR(100) |  |
| `birth_date` | DATE |  |
| `first_engaged_on` | DATE |  |
| `rail_reg_id` | VARUUID |  |
| `aadhaar_last4` | VARCHAR(4) |  |
| `education` | VARCHAR(100) |  |
| `address` | TEXT |  |
| `documents` | JSON | not null |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### charge_maps

| Column | Type | Keys / rules |
|---|---|---|
| `user_id` | UUID | → users.id not null |
| `division_id` | UUID | → divisions.id not null |
| `from_date` | DATE | not null |
| `to_date` | DATE | not null |
| `is_active` | BOOLEAN | not null |
| `created_by_id` | UUID | → users.id not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### user_divisions

Further stations an employee works in besides the home one (`users.division_id`, which stays the home: employee
ID, wallet and biometric records belong to it). Migration 0039. Only stations of the home station's office;
at most 20 per user. Removing a station sets `is_active` false: the row stays, and records made there keep
their `division_id`. Unlike `charge_maps` there is no end date. See [MULTI_STATION.md](MULTI_STATION.md).

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `user_id` | UUID | → users.id not null, on delete cascade |
| `division_id` | UUID | → divisions.id not null |
| `is_active` | BOOLEAN | not null |
| `assigned_by_id` | UUID | → users.id |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |
| | | unique (`user_id`, `division_id`) |

### division_policies

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | PK → divisions.id |
| `settings` | JSON | not null |
| `updated_by_id` | UUID | → users.id |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### audit_logs

| Column | Type | Keys / rules |
|---|---|---|
| `created_at` | DATETIME | not null |
| `actor_id` | UUID | → users.id |
| `division_id` | UUID | → divisions.id |
| `action` | VARCHAR(64) | not null |
| `entity_type` | VARCHAR(64) | not null |
| `entity_id` | VARCHAR(64) | not null |
| `changes` | JSON | not null |
| `id` | UUID | PK |


## Master data: trains

### trains

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `train_no` | VARCHAR(15) | not null |
| `name` | VARCHAR(100) | not null |
| `duration_days` | INTEGER | not null |
| `operational_days` | INTEGER | not null |
| `start_time` | TIME |  |
| `end_time` | TIME |  |
| `return_start_time` | TIME |  |
| `return_end_time` | TIME |  |
| `daywise` | BOOLEAN | not null |
| `inspection_rounds_per_day` | INTEGER | not null |
| `before_inspection_enabled` | BOOLEAN | not null |
| `after_inspection_enabled` | BOOLEAN | not null |
| `is_active` | BOOLEAN | not null |
| `route_stations` | JSON | [{code, name}] halts in running order (RailRadar); NULL = not read (0021) |
| `attendance_station_count` | INTEGER | 1–50; NULL = the five standard stages (0021) |
| `attendance_station_codes` | JSON | attendance stations, route codes in route order (0021) |
| `attendance_valid_until` | JSON | {opening code: last code} how far each attendance stays open; missing = until the halt before the next attendance station (0025) |
| `origin_code` | VARCHAR(8) | station it starts at (RailRadar) |
| `destination_code` | VARCHAR(8) | station it ends at |
| `destination_name` | VARCHAR(120) |  |
| `run_days` | VARCHAR(27) | "mon,tue,..."; NULL = every day |
| `auto_journeys` | BOOLEAN | not null; journeys planned daily (services/railway.plan_journeys) |
| `arrival_days` | INTEGER | days after departure it reaches its last station, 0–7; NULL = schedule not read |
| `return_train_id` | UUID | → trains.id (SET NULL); the train that makes the return trip |
| `feedback_enabled` | BOOLEAN | not null, default true; passenger feedback collected on this train's journeys (0022) |
| `feedback_daily_target` | INTEGER | 1–500; passenger feedback required per journey day, whole train; NULL = no target |
| `feedback_coach_daily_target` | INTEGER | 1–100; optional target per coach per journey day (separate from the daily target) |
| `feedback_min_daily` | INTEGER | optional floor, ≤ the daily target; a day under it is reported "short" |
| `feedback_from_day` | INTEGER | not null, default 1; first journey day feedback is collected/targeted |
| `feedback_to_day` | INTEGER | last such day (≥ from); NULL = the journey's last day |
| `feedback_days` | VARCHAR(10) | not null: `all` (every journey day) or `running` (days a leg runs; no layovers) |
| `feedback_targets_active` | BOOLEAN | not null, default true; false = journeys carry no target |
| `railway_feedback_target` | INTEGER | 1–100; railway official feedbacks needed in each direction, whole train; NULL = one, within the division's limit (0057) |
| `schedule_status` | VARCHAR(10) | `ok`, `failed`, `rejected`; NULL = timetable never read |
| `schedule_synced_at` | DATETIME | last successful timetable read |
| `schedule_checked_at` | DATETIME | last attempt |
| `schedule_error` | VARCHAR(300) | why the last attempt failed or was rejected |
| `schedule_failures` | INTEGER | not null; failures in a row (sets the retry delay) |
| `schedule_hash` | VARCHAR(64) | sha256 of the validated stops, run days and return train (change detection) |
| `distance_km` | NUMERIC(7, 1) |  |
| `duration_minutes` | INTEGER |  |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### train_stops

Every halt of a train's own timetable (migration 0022), in route order. A station the route visits twice is two
rows. The return train has its own rows, read from its own page.

| Column | Type | Keys / rules |
|---|---|---|
| `train_id` | UUID | → trains.id (CASCADE) not null |
| `seq` | INTEGER | not null; RailRadar's route sequence; unique with train_id |
| `station_code` | VARCHAR(8) | not null |
| `station_name` | VARCHAR(120) |  |
| `arrival` | TIME | NULL at the origin |
| `departure` | TIME | NULL at the destination |
| `arrival_day` | INTEGER | 1–10; day of the run (1 = the day it leaves its origin) |
| `departure_day` | INTEGER | 1–10 |
| `distance_km` | NUMERIC(7, 1) |  |
| `platform` | VARCHAR(8) |  |
| `id` | UUID | PK |

### train_sync_runs

The timetable extraction log: one row per attempt (migration 0022).

| Column | Type | Keys / rules |
|---|---|---|
| `train_id` | UUID | → trains.id (CASCADE) not null; index with started_at |
| `train_no` | VARCHAR(15) | not null |
| `trigger` | VARCHAR(10) | not null: manual, bulk, scheduled, retry, setup |
| `started_at` / `finished_at` | DATETIME | not null |
| `outcome` | VARCHAR(10) | not null: updated, unchanged, failed (not read; timetable kept), rejected (invalid; timetable kept) |
| `error_kind` | VARCHAR(20) | blocked, rate_limited, disallowed, not_found, timeout, parse, invalid, config ... |
| `message` | VARCHAR(300) |  |
| `changes` | JSON | stations added/removed/retimed, run days, arrival day, return train |
| `actor_id` | UUID | → users.id; NULL for the scheduled sync |
| `id` | UUID | PK |

### train_coaches

| Column | Type | Keys / rules |
|---|---|---|
| `train_id` | UUID | → trains.id not null |
| `code` | VARCHAR(10) | not null |
| `classification` | VARCHAR(8) | not null: AC, NON_AC or GEN (general) |
| `position` | INTEGER | not null |
| `id` | UUID | PK |


## Master data: feedback

### question_banks

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id |
| `audience` | VARCHAR(10) | not null |
| `name` | VARCHAR(100) | not null |
| `scale_min` | INTEGER | not null |
| `scale_max` | INTEGER | not null |
| `is_active` | BOOLEAN | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### questions

| Column | Type | Keys / rules |
|---|---|---|
| `bank_id` | UUID | → question_banks.id not null |
| `position` | INTEGER | not null |
| `text_en` | TEXT | not null |
| `text_hi` | TEXT |  |
| `applies_ac` | BOOLEAN | not null |
| `applies_non_ac` | BOOLEAN | not null |
| `applies_gen` | BOOLEAN | not null (General coaches; at least one of the three) |
| `required` | BOOLEAN | not null |
| `psi_weight` | NUMERIC(6, 3) |  |
| `id` | UUID | PK |


## Master data: complaints

### complaint_departments

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `name` | VARCHAR(100) | not null |
| `is_active` | BOOLEAN | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### complaint_categories

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `parent_id` | UUID | → complaint_categories.id |
| `name` | VARCHAR(100) | not null |
| `default_department_id` | UUID | → complaint_departments.id |
| `sla_hours` | INTEGER |  |
| `sort_order` | INTEGER | not null |
| `is_active` | BOOLEAN | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### complaint_counters

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | PK → divisions.id |
| `year` | INTEGER | PK |
| `last_seq` | INTEGER | not null |


## Master data: inventory

### inventory_items

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `name` | VARCHAR(100) | not null |
| `unit` | VARCHAR(4) | not null |
| `ideal_qty` | NUMERIC(12, 3) | not null |
| `is_active` | BOOLEAN | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |


## Journeys

### journeys

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `train_id` | UUID | → trains.id not null |
| `linked_train_id` | UUID | → trains.id |
| `journey_date` | DATE | not null |
| `outbound_end_date` | DATE |  |
| `linked_journey_date` | DATE | not null |
| `end_date` | DATE | not null |
| `start_time` | TIME |  |
| `end_time` | TIME |  |
| `return_start_time` | TIME |  |
| `return_end_time` | TIME |  |
| `duration_days` | INTEGER | not null |
| `operational_days` | INTEGER | not null |
| `daywise` | BOOLEAN | not null |
| `inspection_rounds_per_day` | INTEGER | not null |
| `before_inspection_enabled` | BOOLEAN | not null |
| `after_inspection_enabled` | BOOLEAN | not null |
| `supervisor_id` | UUID | → users.id not null |
| `created_by_id` | UUID | → users.id not null |
| `status` | VARCHAR(10) | not null |
| `cancelled_at` | DATETIME |  |
| `cancelled_by_id` | UUID | → users.id |
| `cancel_reason` | VARCHAR(300) |  |
| `version` | INTEGER | not null |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### journey_coaches

| Column | Type | Keys / rules |
|---|---|---|
| `journey_id` | UUID | → journeys.id not null |
| `code` | VARCHAR(10) | not null |
| `classification` | VARCHAR(8) | not null: AC, NON_AC or GEN (general) |
| `position` | INTEGER | not null |
| `id` | UUID | PK |

### journey_legs

Each direction of a journey (migration 0022): 1 = outbound with the journey's train, 2 = back with its linked
train. Re-snapshotted from the trains' timetables until the journey starts, then kept.

| Column | Type | Keys / rules |
|---|---|---|
| `journey_id` | UUID | → journeys.id (CASCADE) not null; unique with direction |
| `direction` | INTEGER | not null: 1 or 2 |
| `train_id` | UUID | → trains.id (SET NULL) |
| `train_no` / `train_name` | VARCHAR | train_no not null |
| `origin_code` / `origin_name` / `destination_code` / `destination_name` | VARCHAR |  |
| `departs_on` / `arrives_on` | DATE | not null; arrives_on ≥ departs_on |
| `departs_at` / `arrives_at` | TIME |  |
| `first_day` / `last_day` | INTEGER | not null; the journey days the leg runs on |
| `stops` | JSON | not null; [{seq, code, name, arrival, departure, day, date, journey_day, distance_km, platform}] |
| `schedule_hash` | VARCHAR(64) | the train's timetable hash when snapshotted |
| `generated_at` | DATETIME | not null |
| `id` | UUID | PK |

### journey_feedback_targets

Passenger feedback a journey needs on each journey day, from Train Master (migration 0022). Submitted / verified /
pending are counted from passenger_feedback, never stored. A day that has begun keeps its target.

| Column | Type | Keys / rules |
|---|---|---|
| `journey_id` | UUID | → journeys.id (CASCADE) not null; unique with journey_day |
| `journey_day` | INTEGER | not null, ≥ 1 |
| `day_date` | DATE | not null, indexed |
| `direction` | INTEGER | 1 outbound, 2 return, 3 both, NULL layover |
| `train_nos` | VARCHAR(40) | trains running that day ("12951" or "12951,12952"); used to check a PNR |
| `required` | INTEGER | not null, ≥ 0 |
| `coach_required` | INTEGER | per-coach target that day |
| `minimum` | INTEGER | daily floor that day |
| `generated_at` | DATETIME | not null |
| `id` | UUID | PK |

### staff_allocations

| Column | Type | Keys / rules |
|---|---|---|
| `journey_id` | UUID | → journeys.id not null |
| `user_id` | UUID | → users.id not null |
| `role_id` | INTEGER | → roles.id not null |
| `division_id` | UUID | → divisions.id not null |
| `allocated_by_id` | UUID | → users.id not null |
| `removed_at` | DATETIME |  |
| `removed_by_id` | UUID | → users.id |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |


## Operations (recorded on the phone)

### attendance

| Column | Type | Keys / rules |
|---|---|---|
| `employee_id` | UUID | → users.id not null |
| `stage` | INTEGER | not null |
| `route_check` | JSON | {status: inside/before/after/off_route/unknown, off_route_km, along_km} against the stage's stretch of route; NULL = not checked (0026) |
| `photo_media_id` | UUID | → media_objects.id unique |
| `group_submission_id` | UUID |  |
| `face_distance` | FLOAT |  |
| `face_model` | VARCHAR(40) |  |
| `identified_by` | VARCHAR(20) |  |
| `fingerprint_score` | INTEGER |  |
| `fingerprint_matcher` | VARCHAR(40) |  |
| `fingerprint_finger` | VARCHAR(20) |  |
| `id` | UUID | PK |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id not null |
| `device_timestamp` | DATETIME | not null |
| `server_timestamp` | DATETIME | not null |
| `created_by_id` | UUID | → users.id not null |
| `verification_status` | VARCHAR(10) | not null |
| `verified_by_id` | UUID | → users.id |
| `verified_at` | DATETIME |  |
| `review_remarks` | VARCHAR(500) |  |
| `sync_op_id` | UUID |  |
| `payload_hash` | VARCHAR(64) | not null |
| `device_id` | VARCHAR(64) |  |
| `gps_timestamp` | DATETIME |  |
| `security` | JSON |  |
| `risk_flags` | JSON |  |
| `latitude` | NUMERIC(9, 6) | not null |
| `longitude` | NUMERIC(9, 6) | not null |
| `gps_accuracy_m` | NUMERIC(8, 2) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### inspections

| Column | Type | Keys / rules |
|---|---|---|
| `coach_code` | VARCHAR(10) | not null |
| `day` | INTEGER | not null |
| `round` | INTEGER | not null |
| `phase` | VARCHAR(1) | not null |
| `comments` | TEXT |  |
| `photo_media_id` | UUID | → media_objects.id unique |
| `video_media_id` | UUID | → media_objects.id unique |
| `id` | UUID | PK |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id not null |
| `device_timestamp` | DATETIME | not null |
| `server_timestamp` | DATETIME | not null |
| `created_by_id` | UUID | → users.id not null |
| `verification_status` | VARCHAR(10) | not null |
| `verified_by_id` | UUID | → users.id |
| `verified_at` | DATETIME |  |
| `review_remarks` | VARCHAR(500) |  |
| `sync_op_id` | UUID |  |
| `payload_hash` | VARCHAR(64) | not null |
| `device_id` | VARCHAR(64) |  |
| `gps_timestamp` | DATETIME |  |
| `security` | JSON |  |
| `risk_flags` | JSON |  |
| `latitude` | NUMERIC(9, 6) | not null |
| `longitude` | NUMERIC(9, 6) | not null |
| `gps_accuracy_m` | NUMERIC(8, 2) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### media_objects

| Column | Type | Keys / rules |
|---|---|---|
| `division_id` | UUID | → divisions.id not null |
| `owner_id` | UUID | → users.id not null |
| `journey_id` | UUID | → journeys.id |
| `kind` | VARCHAR(24) | not null |
| `declared_content_type` | VARCHAR(100) | not null |
| `content_type` | VARCHAR(100) |  |
| `declared_size_bytes` | BIGINT | not null |
| `size_bytes` | BIGINT |  |
| `sha256` | VARCHAR(64) | not null |
| `storage_path` | VARCHAR(300) | unique |
| `status` | VARCHAR(10) | not null |
| `rejection_reason` | VARCHAR(200) |  |
| `uploaded_at` | DATETIME |  |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |


## Feedback records

### passenger_feedback

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id not null |
| `bank_id` | UUID | → question_banks.id not null |
| `coach_code` | VARCHAR(10) | not null |
| `coach_class` | VARCHAR(8) | not null: AC, NON_AC or GEN |
| `journey_day` | INTEGER | not null |
| `feedback_date` | DATE | not null |
| `passenger_name` | VARCHAR(100) | not null |
| `mobile` | VARCHAR(10) | not null |
| `pnr` | VARCHAR(10) |  |
| `seat_no` | VARCHAR(10) |  |
| `ticket_no` | VARCHAR(20) | General coaches only: the unreserved ticket number, not checked (0049) |
| `repnr_check` | SMALLINT | 0 = saved while PNR fetching was off, waiting for the re-check; 1 = re-checked; NULL = not needed (0050) |
| `comments` | TEXT |  |
| `voice_media_id` | UUID | → media_objects.id unique |
| `status` | VARCHAR(10) | not null |
| `pnr_status` | VARCHAR(14) | not null |
| `pnr_details` | JSON |  |
| `pnr_checked_at` | DATETIME |  |
| `otp_status` | VARCHAR(14) | not null |
| `void_reason` | VARCHAR(200) |  |
| `device_timestamp` | DATETIME | not null |
| `server_timestamp` | DATETIME | not null |
| `verified_at` | DATETIME |  |
| `completed_at` | DATETIME |  |
| `collected_by_id` | UUID | → users.id not null |
| `payload_hash` | VARCHAR(64) | not null |
| `latitude` | NUMERIC(9, 6) | not null |
| `longitude` | NUMERIC(9, 6) | not null |
| `gps_accuracy_m` | NUMERIC(8, 2) |  |
| `direction` | INTEGER | leg of the feedback day: 1, 2, 3 (both), NULL layover/unknown (0022) |
| `train_no` | VARCHAR(15) | the passenger's train: from the valid PNR, else the one train running that day |
| `coach_source` | VARCHAR(10) | `selected` (coach card) or `pnr` (moved to the coach on the ticket) |
| `coach_verified` | BOOLEAN | not null; true only when the PNR named this coach |
| `pnr_journey_date` | DATE | boarding date on the ticket |
| `boarding_code` / `alighting_code` | VARCHAR(8) | ticket's boarding station / reserved up to |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

Duplicate rules (unique partial indexes over verified/completed records): one feedback per PNR per journey, and one
per mobile number per journey per day. A retry of the same record (same device-generated id and payload) is
answered with the stored record, never a second one.

### passenger_feedback_ratings

| Column | Type | Keys / rules |
|---|---|---|
| `feedback_id` | UUID | PK → passenger_feedback.id |
| `question_id` | UUID | PK → questions.id |
| `value` | INTEGER | not null |

### otp_challenges

| Column | Type | Keys / rules |
|---|---|---|
| `feedback_id` | UUID | → passenger_feedback.id unique not null |
| `mobile` | VARCHAR(10) | not null |
| `code_hash` | VARCHAR(64) | not null |
| `expires_at` | DATETIME | not null |
| `attempts` | INTEGER | not null |
| `send_count` | INTEGER | not null |
| `last_sent_at` | DATETIME | not null |
| `verified_at` | DATETIME |  |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### railway_feedback

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id not null |
| `bank_id` | UUID | → question_banks.id not null |
| `railway_employee_id` | VARUUID | not null |
| `official_name` | VARCHAR(100) | not null |
| `designation` | VARCHAR(100) |  |
| `coach_code` | VARCHAR(10) |  |
| `journey_day` | INTEGER | not null |
| `comments` | TEXT |  |
| `verification_status` | VARCHAR(10) | not null |
| `verified_by_id` | UUID | → users.id |
| `verified_at` | DATETIME |  |
| `device_timestamp` | DATETIME | not null |
| `server_timestamp` | DATETIME | not null |
| `created_by_id` | UUID | → users.id not null |
| `payload_hash` | VARCHAR(64) | not null |
| `latitude` | NUMERIC(9, 6) | not null |
| `longitude` | NUMERIC(9, 6) | not null |
| `gps_accuracy_m` | NUMERIC(8, 2) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### railway_feedback_ratings

| Column | Type | Keys / rules |
|---|---|---|
| `feedback_id` | UUID | PK → railway_feedback.id |
| `question_id` | UUID | PK → questions.id |
| `value` | INTEGER | not null |


## Complaints records

### complaints

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `complaint_no` | VARUUID | unique not null |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id |
| `train_id` | UUID | → trains.id |
| `coach_code` | VARCHAR(10) |  |
| `coach_class` | VARCHAR(8) | AC, NON_AC or GEN |
| `category_id` | UUID | → complaint_categories.id not null |
| `subcategory_id` | UUID | → complaint_categories.id |
| `description` | TEXT | not null |
| `latitude` | DOUBLE |  |
| `longitude` | DOUBLE |  |
| `department_id` | UUID | → complaint_departments.id |
| `assigned_to_id` | UUID | → users.id |
| `status` | VARCHAR(12) | not null |
| `sla_hours` | INTEGER | not null |
| `due_at` | DATETIME | not null |
| `resolution_remarks` | TEXT |  |
| `closed_at` | DATETIME |  |
| `closed_by_id` | UUID | → users.id |
| `device_timestamp` | DATETIME | not null |
| `server_timestamp` | DATETIME | not null |
| `created_by_id` | UUID | → users.id not null |
| `payload_hash` | VARCHAR(64) | not null |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### complaint_history

| Column | Type | Keys / rules |
|---|---|---|
| `complaint_id` | UUID | → complaints.id not null |
| `from_status` | VARCHAR(12) |  |
| `to_status` | VARCHAR(12) | not null |
| `actor_id` | UUID | → users.id not null |
| `forwarded_to_id` | UUID | → users.id |
| `department_id` | UUID | → complaint_departments.id |
| `remarks` | TEXT |  |
| `created_at` | DATETIME | not null |
| `id` | UUID | PK |

### complaint_attachments

| Column | Type | Keys / rules |
|---|---|---|
| `complaint_id` | UUID | PK → complaints.id |
| `media_id` | UUID | PK → media_objects.id unique |


## Inventory records

### inventory_transactions

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `division_id` | UUID | → divisions.id not null |
| `journey_id` | UUID | → journeys.id not null |
| `item_id` | UUID | → inventory_items.id not null |
| `coach_code` | VARCHAR(10) |  |
| `txn_type` | VARCHAR(8) | not null |
| `quantity` | NUMERIC(12, 3) | not null |
| `remarks` | VARCHAR(300) |  |
| `created_by_id` | UUID | → users.id not null |
| `created_at` | DATETIME | not null |
| `payload_hash` | VARCHAR(64) | not null |


## Station activities (migration 0032)

Garbage collection and carriage watering at a train's stations; see [STATION_ACTIVITIES.md](STATION_ACTIVITIES.md). `activity_type` is `garbage` or `watering` everywhere. Child tables follow their train or journey for scope.

### train_activities

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `train_id` | UUID | → trains.id (cascade) |
| `activity_type` | VARCHAR(10) | unique with train_id |
| `enabled` | BOOLEAN | default false |
| `remarks_required` | BOOLEAN | default false |
| `updated_by_id` | UUID | → users.id |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

### train_activity_stations

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `train_id` | UUID | → trains.id (cascade) |
| `activity_type` | VARCHAR(10) | |
| `station_code` | VARCHAR(8) | unique with train_id, activity_type; on the train's route |
| `seq` | INTEGER | ≥ 1; position on the route, set by the server |
| `is_active` | BOOLEAN | false once deselected (kept, reactivated if chosen again) |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

### journey_station_tasks

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `journey_id` | UUID | → journeys.id (cascade) |
| `activity_type` | VARCHAR(10) | |
| `direction` | INTEGER | 1 outbound train, 2 linked return train |
| `train_id` | UUID | → trains.id (set null) |
| `train_no` | VARCHAR(15) | |
| `station_code` | VARCHAR(8) | unique with journey_id, activity_type, direction |
| `station_name` | VARCHAR(120) | |
| `seq` | INTEGER | ≥ 1; outbound stations first, then return |
| `planned_date`, `planned_arrival`, `planned_departure` | DATE, TIME, TIME | from the leg's timetable snapshot |
| `is_active` | BOOLEAN | false once Train Master drops it (never deleted) |
| `prev_station_code`, `prev_station_name` | VARCHAR(8), VARCHAR(120) | the halt before this station on the leg, where the crew is alerted (0033); null at a leg's first halt |
| `prev_planned_date`, `prev_planned_arrival`, `prev_planned_departure` | DATE, TIME, TIME | that halt's timetable (the alert's fallback time) |
| `prev_latitude`, `prev_longitude` | FLOAT | that halt's location (`station_locations.json`), for the GPS alert |
| `prev_is_task` | BOOLEAN | that halt is itself a station of this activity: alert when the train leaves it |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

Index `(journey_id, activity_type, seq)`. Follows Train Master until the journey's first record for that activity, then frozen (the `prev_*` columns still follow the timetable). Done is not stored: a task is done when a record exists.

### station_activity_records

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK, generated on the device (idempotency key) |
| `division_id` | UUID | → divisions.id, set by the server |
| `journey_id` | UUID | → journeys.id |
| `task_id` | UUID | → journey_station_tasks.id |
| `activity_type` | VARCHAR(10) | must match the task |
| `station_code` | VARCHAR(8) | copied from the task |
| `remarks` | VARCHAR(500) | required when the task's train says so |
| `device_timestamp` | TIMESTAMPTZ | device clock at the first shutter |
| `server_timestamp` | TIMESTAMPTZ | server receipt time |
| `latitude`, `longitude`, `gps_accuracy_m`, `gps_timestamp` | NUMERIC, TIMESTAMPTZ | present exactly when `location_status = 'ok'` |
| `location_status` | VARCHAR(12) | ok, denied, unavailable |
| `station_distance_m` | NUMERIC(10,1) | distance from station_locations.json, when known |
| `risk_flags` | JSON | location_denied, location_unavailable, far_from_station |
| `device_id` | VARCHAR(64) | from the session |
| `created_by_id` | UUID | → users.id, set by the server |
| `sync_op_id` | UUID | |
| `payload_hash` | VARCHAR(64) | detects a reused id with different content |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

Indexes `(journey_id, activity_type, station_code)` and `(division_id, device_timestamp)`.

### station_activity_photos

| Column | Type | Keys / rules |
|---|---|---|
| `record_id` | UUID | PK → station_activity_records.id (cascade) |
| `media_id` | UUID | PK → media_objects.id unique (kind garbage_photo / watering_photo) |
| `position` | INTEGER | 1..5, unique with record_id |


## Biometrics

### face_enrollments

| Column | Type | Keys / rules |
|---|---|---|
| `user_id` | UUID | PK → users.id |
| `division_id` | UUID | → divisions.id not null |
| `model` | VARCHAR(40) | not null |
| `descriptors` | JSON | not null |
| `consent_at` | DATETIME | not null |
| `consent_recorded_by_id` | UUID | → users.id not null |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### fingerprint_enrollments

| Column | Type | Keys / rules |
|---|---|---|
| `user_id` | UUID | PK → users.id |
| `division_id` | UUID | → divisions.id not null |
| `format` | VARCHAR(40) | not null |
| `matcher` | VARCHAR(40) | not null |
| `fingers` | JSON | not null |
| `consent_at` | DATETIME | not null |
| `consent_recorded_by_id` | UUID | → users.id not null |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |


## Sign-in and security

### user_credentials

| Column | Type | Keys / rules |
|---|---|---|
| `user_id` | UUID | PK → users.id |
| `password_hash` | VARCHAR(512) | not null |
| `source` | VARCHAR(16) | not null |
| `password_changed_at` | DATETIME | not null |
| `legacy_firebase_uid` | VARCHAR(128) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### auth_sessions

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `user_id` | UUID | → users.id not null |
| `device_id` | VARCHAR(64) | → devices.id not null |
| `method` | VARCHAR(16) | not null |
| `token_hash` | VARCHAR(64) | unique |
| `firebase_uid` | VARCHAR(128) |  |
| `ip` | VARCHAR(45) |  |
| `last_seen_at` | DATETIME | not null |
| `revoked_at` | DATETIME |  |
| `revoke_reason` | VARCHAR(40) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### devices

| Column | Type | Keys / rules |
|---|---|---|
| `id` | VARCHAR(64) | PK |
| `platform` | VARCHAR(16) | not null |
| `label` | VARCHAR(120) |  |
| `status` | VARCHAR(10) | not null |
| `first_user_id` | UUID | → users.id |
| `last_user_id` | UUID | → users.id |
| `last_seen_at` | DATETIME |  |
| `last_ip` | VARCHAR(45) |  |
| `revoked_at` | DATETIME |  |
| `revoked_by_id` | UUID | → users.id |
| `revoke_reason` | VARCHAR(200) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### login_otps

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `user_id` | UUID | → users.id not null |
| `mobile` | VARCHAR(10) | not null |
| `code_hash` | VARCHAR(64) | not null |
| `expires_at` | DATETIME | not null |
| `attempts` | INTEGER | not null |
| `send_count` | INTEGER | not null |
| `last_sent_at` | DATETIME | not null |
| `consumed_at` | DATETIME |  |
| `device_id` | VARCHAR(64) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### login_attempts

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `method` | VARCHAR(16) | not null |
| `subject` | VARCHAR(254) | not null |
| `user_id` | UUID | → users.id |
| `device_id` | VARCHAR(64) |  |
| `ip` | VARCHAR(45) |  |
| `success` | BOOLEAN | not null |
| `reason` | VARCHAR(40) |  |
| `created_at` | DATETIME | not null |

### security_events

| Column | Type | Keys / rules |
|---|---|---|
| `id` | UUID | PK |
| `source` | VARCHAR(8) | not null |
| `type` | VARCHAR(48) | not null |
| `severity` | VARCHAR(8) | not null |
| `user_id` | UUID | → users.id |
| `device_id` | VARCHAR(64) |  |
| `session_id` | UUID |  |
| `division_id` | UUID | → divisions.id |
| `details` | JSON | not null |
| `ip` | VARCHAR(45) |  |
| `occurred_at` | DATETIME | not null |
| `received_at` | DATETIME | not null |

### captcha_uses

| Column | Type | Keys / rules |
|---|---|---|
| `signature_hash` | VARCHAR(64) | PK |
| `expires_at` | DATETIME | not null |


## Sync, releases, temporary

### sync_operations

| Column | Type | Keys / rules |
|---|---|---|
| `op_id` | UUID | PK |
| `user_id` | UUID | → users.id not null |
| `device_id` | VARCHAR(64) | not null |
| `op_type` | VARCHAR(40) | not null |
| `entity_id` | UUID | not null |
| `outcome` | VARCHAR(16) | not null |
| `http_status` | INTEGER | not null |
| `result` | JSON | not null |
| `received_at` | DATETIME | not null |

### web_bundles

| Column | Type | Keys / rules |
|---|---|---|
| `version` | VARUUID | not null |
| `build` | INTEGER | unique not null |
| `git_sha` | VARCHAR(40) | not null |
| `storage_path` | VARCHAR(300) | unique not null |
| `sha256` | VARCHAR(64) | not null |
| `size_bytes` | BIGINT | not null |
| `min_native_version` | VARUUID | not null |
| `api_base_url` | VARCHAR(200) |  |
| `notes` | VARCHAR(500) |  |
| `published_by` | VARCHAR(64) |  |
| `id` | UUID | PK |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |

### web_channels

| Column | Type | Keys / rules |
|---|---|---|
| `channel` | VARCHAR(16) | PK |
| `bundle_id` | UUID | → web_bundles.id |
| `rollout_percent` | INTEGER | not null |
| `mandatory` | BOOLEAN | not null |
| `rolled_back_from` | INTEGER |  |
| `pointed_at` | DATETIME |  |
| `pointed_by` | VARCHAR(64) |  |
| `created_at` | DATETIME | not null |
| `updated_at` | DATETIME | not null |


