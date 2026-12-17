// Phase 2 operational schema (migrations v3–v6). The device-side SQLite database is the primary
// operational store: records are written here first and pushed to FastAPI from sync_outbox.
//
// Conventions for every operational table:
//   id              TEXT UUID. Device-generated for local captures, server UUID for pulled rows.
//   sync_status     'pending' (in the outbox, not acknowledged) | 'synced' | 'rejected' | 'conflict'.
//                   Reference data pulled from the server is 'synced'.
//   origin          'local' (captured on this device) | 'server' (pulled/ingested).
//   schema_version  Record-format version, so later phases can migrate rows lazily.
//   created_at / updated_at  ISO-8601 UTC.
// Business dates (journey_date, captured_on, feedback_date) are Asia/Kolkata calendar dates (YYYY-MM-DD).
//
// Released migrations are frozen: never edit one, append a new one. The column snippets below are
// therefore local to each migration rather than shared.

const ROLES = [
  [1, 'Super Admin'], [2, 'Admin'], [3, 'Manager'], [4, 'Supervisor/EHK'], [5, 'Janitor'], [6, 'Contractor'],
];

const v3Common = `sync_status TEXT NOT NULL DEFAULT 'synced',
        schema_version INTEGER NOT NULL DEFAULT 1,
        server_updated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL`;

const V3 = {
  version: 3,
  name: 'reference data, identity and authorization',
  statements: [
    `CREATE TABLE divisions (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_placeholder INTEGER NOT NULL DEFAULT 0,
        ${v3Common}
      )`,
    `CREATE TABLE operating_policies (
        division_id TEXT PRIMARY KEY REFERENCES divisions(id) ON DELETE CASCADE,
        settings TEXT NOT NULL CHECK (json_valid(settings)),
        ${v3Common}
      )`,
    `CREATE TABLE roles (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    ...ROLES.map(([id, name]) => `INSERT INTO roles (id, name, created_at, updated_at)
        VALUES (${id}, '${name}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    `CREATE TABLE permissions (
        code TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      )`,
    // People known to this device: the signed-in employee and colleagues from journey allocations.
    // division_id is a plain reference: a colleague's home division can be outside this device's scope.
    `CREATE TABLE user_profiles (
        id TEXT PRIMARY KEY,
        emp_id TEXT,
        name TEXT NOT NULL,
        name_hindi TEXT,
        email TEXT,
        mobile TEXT,
        gender TEXT,
        designation TEXT,
        lang TEXT,
        role_id INTEGER REFERENCES roles(id),
        division_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        firebase_linked INTEGER,
        local_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        ${v3Common}
      )`,
    'CREATE INDEX idx_user_profiles_email ON user_profiles (email)',
    'CREATE INDEX idx_user_profiles_division_role ON user_profiles (division_id, role_id)',
    `CREATE TABLE user_division_assignments (
        user_id TEXT NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
        division_id TEXT NOT NULL REFERENCES divisions(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, division_id)
      )`,
    `CREATE TABLE user_division_permissions (
        user_id TEXT NOT NULL,
        division_id TEXT NOT NULL,
        permission_code TEXT NOT NULL REFERENCES permissions(code),
        PRIMARY KEY (user_id, division_id, permission_code),
        FOREIGN KEY (user_id, division_id) REFERENCES user_division_assignments(user_id, division_id) ON DELETE CASCADE
      )`,
    // Last /auth/me response for the user, used to sign in offline with cached permissions.
    `CREATE TABLE authorization_snapshots (
        user_id TEXT PRIMARY KEY REFERENCES user_profiles(id) ON DELETE CASCADE,
        email TEXT,
        firebase_uid TEXT,
        snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
        fetched_at TEXT NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    'CREATE INDEX idx_authorization_snapshots_email ON authorization_snapshots (email)',
    `CREATE TABLE local_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE,
        firebase_uid TEXT,
        email TEXT,
        mode TEXT NOT NULL CHECK (mode IN ('online', 'offline')),
        started_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        ended_at TEXT,
        schema_version INTEGER NOT NULL DEFAULT 1
      )`,
    'CREATE INDEX idx_local_sessions_user ON local_sessions (user_id, started_at)',
    // Carry the Phase 1 cached profile (sync_meta 'session_me') into the new tables so a device that
    // upgrades while offline can still sign in with its cached permissions.
    `INSERT OR IGNORE INTO user_profiles (id, emp_id, name, email, role_id, division_id, status, created_at, updated_at)
      SELECT json_extract(value, '$.user.id'), json_extract(value, '$.user.emp_id'),
             COALESCE(json_extract(value, '$.user.name'), ''), lower(json_extract(value, '$.user.email')),
             CASE WHEN json_extract(value, '$.user.role_id') IN (SELECT id FROM roles) THEN json_extract(value, '$.user.role_id') END,
             json_extract(value, '$.user.division_id'), COALESCE(json_extract(value, '$.user.status'), 'active'),
             updated_at, updated_at
      FROM sync_meta
      WHERE key = 'session_me' AND json_valid(value) AND json_extract(value, '$.user.id') IS NOT NULL`,
    `INSERT OR IGNORE INTO authorization_snapshots (user_id, email, snapshot, fetched_at, created_at, updated_at)
      SELECT json_extract(value, '$.user.id'), lower(json_extract(value, '$.user.email')), value, updated_at, updated_at, updated_at
      FROM sync_meta
      WHERE key = 'session_me' AND json_valid(value) AND json_extract(value, '$.user.id') IS NOT NULL`,

    // ---- master data ----
    `CREATE TABLE trains (
        id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        train_no TEXT NOT NULL,
        name TEXT NOT NULL,
        linked_train_id TEXT REFERENCES trains(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        duration_days INTEGER NOT NULL DEFAULT 1,
        operational_days INTEGER NOT NULL DEFAULT 1,
        start_time TEXT,
        end_time TEXT,
        return_start_time TEXT,
        return_end_time TEXT,
        daywise INTEGER NOT NULL DEFAULT 0,
        inspection_rounds_per_day INTEGER NOT NULL DEFAULT 1,
        before_inspection_enabled INTEGER NOT NULL DEFAULT 1,
        after_inspection_enabled INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_placeholder INTEGER NOT NULL DEFAULT 0,
        ${v3Common}
      )`,
    'CREATE INDEX idx_trains_division ON trains (division_id, is_active, train_no)',
    `CREATE TABLE train_coaches (
        train_id TEXT NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
        code TEXT NOT NULL,
        classification TEXT NOT NULL CHECK (classification IN ('AC', 'NON_AC')),
        position INTEGER NOT NULL,
        PRIMARY KEY (train_id, code)
      )`,
    // division_id NULL = the global default bank, used when a division has no active bank of its own.
    `CREATE TABLE question_banks (
        id TEXT PRIMARY KEY,
        division_id TEXT REFERENCES divisions(id) ON DELETE CASCADE,
        audience TEXT NOT NULL CHECK (audience IN ('passenger', 'railway')),
        name TEXT NOT NULL,
        scale_min INTEGER NOT NULL,
        scale_max INTEGER NOT NULL CHECK (scale_max > scale_min),
        is_active INTEGER NOT NULL DEFAULT 1,
        ${v3Common}
      )`,
    'CREATE INDEX idx_question_banks_scope ON question_banks (audience, division_id, is_active)',
    `CREATE TABLE feedback_questions (
        id TEXT PRIMARY KEY,
        bank_id TEXT NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        text_en TEXT NOT NULL,
        text_hi TEXT,
        applies_ac INTEGER NOT NULL DEFAULT 1,
        applies_non_ac INTEGER NOT NULL DEFAULT 1,
        required INTEGER NOT NULL DEFAULT 1,
        psi_weight REAL,
        is_active INTEGER NOT NULL DEFAULT 1
      )`,
    'CREATE INDEX idx_feedback_questions_bank ON feedback_questions (bank_id, position)',
    `CREATE TABLE inventory_items (
        id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        name TEXT NOT NULL,
        unit TEXT NOT NULL,
        ideal_qty REAL NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        ${v3Common}
      )`,
    'CREATE INDEX idx_inventory_items_division ON inventory_items (division_id, is_active, name)',
    `CREATE TABLE complaint_departments (
        id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        name TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        ${v3Common}
      )`,
    `CREATE TABLE complaint_categories (
        id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        parent_id TEXT REFERENCES complaint_categories(id) DEFERRABLE INITIALLY DEFERRED,
        name TEXT NOT NULL,
        default_department_id TEXT REFERENCES complaint_departments(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
        sla_hours INTEGER,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        ${v3Common}
      )`,
    'CREATE INDEX idx_complaint_categories_division ON complaint_categories (division_id, is_active, sort_order)',
  ],
};

const V4 = {
  version: 4,
  name: 'media metadata, sync conflicts, tombstones, checkpoints and audit events',
  statements: [
    // The bytes live in OPFS (see mediaStore.js); this row is the metadata and upload state.
    `CREATE TABLE media_files (
        id TEXT PRIMARY KEY,
        owner_table TEXT,
        owner_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('attendance_photo', 'inspection_photo', 'inspection_video', 'feedback_voice', 'complaint_attachment')),
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        storage_path TEXT NOT NULL UNIQUE,
        division_id TEXT,
        upload_status TEXT NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'uploaded', 'failed')),
        uploaded_at TEXT,
        last_error TEXT,
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    'CREATE INDEX idx_media_files_owner ON media_files (owner_table, owner_id)',
    'CREATE INDEX idx_media_files_upload ON media_files (upload_status, created_at)',
    `CREATE TABLE sync_conflicts (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        outbox_id TEXT,
        operation TEXT,
        outcome TEXT NOT NULL,
        code TEXT,
        message TEXT,
        server_detail TEXT,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'discarded')),
        detected_at TEXT NOT NULL,
        resolved_at TEXT,
        schema_version INTEGER NOT NULL DEFAULT 1
      )`,
    'CREATE INDEX idx_sync_conflicts_status ON sync_conflicts (status, detected_at)',
    'CREATE INDEX idx_sync_conflicts_entity ON sync_conflicts (entity_type, entity_id)',
    `CREATE TABLE sync_tombstones (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('local', 'server')),
        reason TEXT,
        deleted_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      )`,
    `CREATE TABLE sync_checkpoints (
        scope TEXT PRIMARY KEY,
        cursor TEXT,
        last_attempt_at TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      )`,
    `CREATE TABLE audit_events (
        id TEXT PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        actor_id TEXT,
        division_id TEXT,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        details TEXT CHECK (details IS NULL OR json_valid(details)),
        schema_version INTEGER NOT NULL DEFAULT 1
      )`,
    'CREATE INDEX idx_audit_events_entity ON audit_events (entity_type, entity_id, occurred_at)',
    'CREATE INDEX idx_audit_events_time ON audit_events (occurred_at)',
    `CREATE TRIGGER trg_audit_events_no_update BEFORE UPDATE ON audit_events
      BEGIN SELECT RAISE(ABORT, 'immutable: audit events are append-only'); END`,
    `CREATE TRIGGER trg_audit_events_no_delete BEFORE DELETE ON audit_events
      BEGIN SELECT RAISE(ABORT, 'immutable: audit events are append-only'); END`,
  ],
};

const v5Sync = `origin TEXT NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'server')),
        server_timestamp TEXT,
        synced_at TEXT,
        last_sync_error TEXT,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'rejected', 'conflict')),
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL`;
const v5Gps = `latitude REAL CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
        longitude REAL CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
        gps_accuracy_m REAL`;
// Rejected and conflicting records stay for the user to see, but no longer occupy their slot.
const LIVE = `sync_status NOT IN ('rejected', 'conflict')`;

const V5 = {
  version: 5,
  name: 'journeys, staff allocation, attendance and coach inspections',
  statements: [
    `CREATE TABLE journeys (
        id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        train_id TEXT NOT NULL REFERENCES trains(id),
        linked_train_id TEXT REFERENCES trains(id),
        train_no TEXT NOT NULL,
        train_name TEXT NOT NULL,
        linked_train_no TEXT,
        journey_date TEXT NOT NULL,
        outbound_end_date TEXT,
        linked_journey_date TEXT,
        end_date TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        return_start_time TEXT,
        return_end_time TEXT,
        duration_days INTEGER NOT NULL DEFAULT 1,
        operational_days INTEGER NOT NULL DEFAULT 1,
        daywise INTEGER NOT NULL DEFAULT 0,
        inspection_rounds_per_day INTEGER NOT NULL DEFAULT 1,
        before_inspection_enabled INTEGER NOT NULL DEFAULT 1,
        after_inspection_enabled INTEGER NOT NULL DEFAULT 1,
        supervisor_id TEXT NOT NULL REFERENCES user_profiles(id),
        created_by_id TEXT,
        status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'cancelled')),
        cancel_reason TEXT,
        cancelled_at TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        server_updated_at TEXT,
        ${v5Sync},
        CHECK (end_date >= journey_date)
      )`,
    'CREATE INDEX idx_journeys_division_dates ON journeys (division_id, status, journey_date, end_date)',
    'CREATE INDEX idx_journeys_supervisor ON journeys (supervisor_id, journey_date)',
    // A journey's own coach list (it can differ from the train's). Removed coaches are deactivated,
    // not deleted, because inspections and feedback keep referencing them.
    `CREATE TABLE journey_coaches (
        journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        code TEXT NOT NULL,
        classification TEXT NOT NULL CHECK (classification IN ('AC', 'NON_AC')),
        position INTEGER NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (journey_id, code)
      )`,
    `CREATE TABLE journey_staff (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES user_profiles(id),
        role_id INTEGER,
        allocated_at TEXT NOT NULL,
        removed_at TEXT,
        ${v5Sync}
      )`,
    'CREATE UNIQUE INDEX idx_journey_staff_active ON journey_staff (journey_id, user_id) WHERE removed_at IS NULL',
    'CREATE INDEX idx_journey_staff_user ON journey_staff (user_id, journey_id)',

    `CREATE TABLE attendance_records (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        employee_id TEXT NOT NULL REFERENCES user_profiles(id),
        stage INTEGER NOT NULL CHECK (stage BETWEEN 1 AND 5),
        ${v5Gps},
        device_timestamp TEXT,
        captured_on TEXT,
        photo_media_id TEXT REFERENCES media_files(id),
        recorded_by_id TEXT,
        verification_status TEXT,
        ${v5Sync}
      )`,
    `CREATE UNIQUE INDEX idx_attendance_slot ON attendance_records (journey_id, employee_id, stage) WHERE ${LIVE}`,
    'CREATE INDEX idx_attendance_journey ON attendance_records (journey_id, employee_id, stage)',
    'CREATE INDEX idx_attendance_captured ON attendance_records (division_id, captured_on)',
    `CREATE TRIGGER trg_attendance_stage_order BEFORE INSERT ON attendance_records
      WHEN NEW.origin = 'local' AND NEW.stage > 1 AND NOT EXISTS (
        SELECT 1 FROM attendance_records a WHERE a.journey_id = NEW.journey_id AND a.employee_id = NEW.employee_id
          AND a.stage = NEW.stage - 1 AND a.${LIVE})
      BEGIN SELECT RAISE(ABORT, 'stage_order: the previous attendance stage must be recorded first'); END`,
    `CREATE TRIGGER trg_attendance_immutable BEFORE UPDATE OF journey_id, employee_id, stage, device_timestamp, photo_media_id
      ON attendance_records
      BEGIN SELECT RAISE(ABORT, 'immutable: captured attendance cannot be changed'); END`,

    `CREATE TABLE inspection_records (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        coach_code TEXT NOT NULL,
        coach_class TEXT CHECK (coach_class IN ('AC', 'NON_AC')),
        day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 30),
        round INTEGER NOT NULL CHECK (round BETWEEN 1 AND 20),
        phase TEXT NOT NULL CHECK (phase IN ('B', 'A')),
        ${v5Gps},
        device_timestamp TEXT,
        captured_on TEXT,
        photo_media_id TEXT REFERENCES media_files(id),
        video_media_id TEXT REFERENCES media_files(id),
        comments TEXT CHECK (comments IS NULL OR length(comments) <= 2000),
        completion_status TEXT NOT NULL DEFAULT 'completed' CHECK (completion_status IN ('completed', 'draft')),
        inspector_id TEXT,
        verification_status TEXT,
        ${v5Sync},
        FOREIGN KEY (journey_id, coach_code) REFERENCES journey_coaches(journey_id, code)
      )`,
    `CREATE UNIQUE INDEX idx_inspection_slot ON inspection_records (journey_id, coach_code, day, round, phase) WHERE ${LIVE}`,
    'CREATE INDEX idx_inspection_journey ON inspection_records (journey_id, day, coach_code)',
    'CREATE INDEX idx_inspection_captured ON inspection_records (division_id, captured_on)',
    `CREATE TRIGGER trg_inspection_round_order BEFORE INSERT ON inspection_records
      WHEN NEW.origin = 'local' AND NEW.round > 1 AND NOT EXISTS (
        SELECT 1 FROM inspection_records i WHERE i.journey_id = NEW.journey_id AND i.coach_code = NEW.coach_code
          AND i.day = NEW.day AND i.round = NEW.round - 1 AND i.phase = NEW.phase AND i.${LIVE})
      BEGIN SELECT RAISE(ABORT, 'round_order: the previous round of this phase must be recorded first'); END`,
    `CREATE TRIGGER trg_inspection_phase_order BEFORE INSERT ON inspection_records
      WHEN NEW.origin = 'local' AND NEW.phase = 'A'
        AND (SELECT before_inspection_enabled FROM journeys WHERE id = NEW.journey_id) = 1
        AND NOT EXISTS (
          SELECT 1 FROM inspection_records i WHERE i.journey_id = NEW.journey_id AND i.coach_code = NEW.coach_code
            AND i.day = NEW.day AND i.round = NEW.round AND i.phase = 'B' AND i.${LIVE})
      BEGIN SELECT RAISE(ABORT, 'phase_order: the Before inspection of this round must be recorded first'); END`,
    `CREATE TRIGGER trg_inspection_immutable BEFORE UPDATE OF journey_id, coach_code, day, round, phase, device_timestamp,
        photo_media_id, video_media_id ON inspection_records
      BEGIN SELECT RAISE(ABORT, 'immutable: captured inspections cannot be changed'); END`,
  ],
};

const v6Sync = v5Sync;
const v6Gps = v5Gps;
const MOBILE_GLOB = "'[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'";
const PNR_GLOB = "'[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'";

const V6 = {
  version: 6,
  name: 'feedback, complaints and inventory',
  statements: [
    // PNR and OTP are verified by the server only. pnr_status/otp_status hold the pending
    // integration state captured offline until the online verification step runs.
    `CREATE TABLE passenger_feedback (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        bank_id TEXT REFERENCES question_banks(id),
        coach_code TEXT NOT NULL,
        coach_class TEXT CHECK (coach_class IN ('AC', 'NON_AC')),
        journey_day INTEGER NOT NULL CHECK (journey_day BETWEEN 1 AND 30),
        feedback_date TEXT,
        passenger_name TEXT NOT NULL CHECK (length(passenger_name) BETWEEN 2 AND 100),
        mobile TEXT CHECK (mobile IS NULL OR mobile GLOB ${MOBILE_GLOB}),
        mobile_masked TEXT,
        pnr TEXT CHECK (pnr IS NULL OR pnr GLOB ${PNR_GLOB}),
        seat_no TEXT CHECK (seat_no IS NULL OR length(seat_no) <= 10),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'verified', 'completed', 'void')),
        pnr_status TEXT NOT NULL CHECK (pnr_status IN ('pending', 'valid', 'invalid', 'not_required')),
        otp_status TEXT NOT NULL CHECK (otp_status IN ('not_sent', 'sent', 'verified', 'locked', 'not_required')),
        void_reason TEXT,
        comments TEXT CHECK (comments IS NULL OR length(comments) <= 2000),
        voice_media_id TEXT REFERENCES media_files(id),
        ${v6Gps},
        device_timestamp TEXT,
        collected_by_id TEXT,
        verified_at TEXT,
        completed_at TEXT,
        ${v6Sync},
        FOREIGN KEY (journey_id, coach_code) REFERENCES journey_coaches(journey_id, code)
      )`,
    'CREATE INDEX idx_passenger_feedback_journey ON passenger_feedback (journey_id, coach_code, journey_day)',
    'CREATE INDEX idx_passenger_feedback_division ON passenger_feedback (division_id, feedback_date)',
    `CREATE TABLE passenger_feedback_ratings (
        feedback_id TEXT NOT NULL REFERENCES passenger_feedback(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL REFERENCES feedback_questions(id),
        value INTEGER NOT NULL,
        PRIMARY KEY (feedback_id, question_id)
      )`,
    `CREATE TABLE railway_feedback (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        bank_id TEXT REFERENCES question_banks(id),
        coach_code TEXT,
        journey_day INTEGER NOT NULL CHECK (journey_day BETWEEN 1 AND 30),
        feedback_date TEXT,
        railway_employee_id TEXT NOT NULL CHECK (length(railway_employee_id) BETWEEN 2 AND 32),
        official_name TEXT NOT NULL CHECK (length(official_name) BETWEEN 2 AND 100),
        designation TEXT CHECK (designation IS NULL OR length(designation) <= 100),
        comments TEXT CHECK (comments IS NULL OR length(comments) <= 2000),
        ${v6Gps},
        device_timestamp TEXT,
        submitted_by_id TEXT,
        ${v6Sync},
        FOREIGN KEY (journey_id, coach_code) REFERENCES journey_coaches(journey_id, code)
      )`,
    'CREATE INDEX idx_railway_feedback_journey ON railway_feedback (journey_id, journey_day)',
    `CREATE TABLE railway_feedback_ratings (
        feedback_id TEXT NOT NULL REFERENCES railway_feedback(id) ON DELETE CASCADE,
        question_id TEXT NOT NULL REFERENCES feedback_questions(id),
        value INTEGER NOT NULL,
        PRIMARY KEY (feedback_id, question_id)
      )`,

    // complaint_no is assigned by the server; due_at is provisional until the server confirms it.
    `CREATE TABLE complaints (
        id TEXT PRIMARY KEY,
        complaint_no TEXT UNIQUE,
        division_id TEXT NOT NULL REFERENCES divisions(id),
        journey_id TEXT REFERENCES journeys(id),
        train_id TEXT REFERENCES trains(id),
        coach_code TEXT,
        coach_class TEXT CHECK (coach_class IN ('AC', 'NON_AC')),
        category_id TEXT NOT NULL REFERENCES complaint_categories(id),
        subcategory_id TEXT REFERENCES complaint_categories(id),
        description TEXT NOT NULL CHECK (length(description) BETWEEN 5 AND 4000),
        latitude REAL CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
        longitude REAL CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
        department_id TEXT REFERENCES complaint_departments(id),
        assigned_to_id TEXT,
        status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'in_process', 'forwarded', 'completed')),
        sla_hours INTEGER NOT NULL CHECK (sla_hours > 0),
        due_at TEXT NOT NULL,
        due_at_provisional INTEGER NOT NULL DEFAULT 0,
        resolution_remarks TEXT,
        closed_at TEXT,
        closed_by_id TEXT,
        created_by_id TEXT,
        device_timestamp TEXT,
        ${v6Sync}
      )`,
    'CREATE INDEX idx_complaints_division_status ON complaints (division_id, status, created_at)',
    'CREATE INDEX idx_complaints_journey ON complaints (journey_id)',
    `CREATE TABLE complaint_history (
        id TEXT PRIMARY KEY,
        complaint_id TEXT NOT NULL REFERENCES complaints(id),
        from_status TEXT CHECK (from_status IS NULL OR from_status IN ('created', 'in_process', 'forwarded', 'completed')),
        to_status TEXT NOT NULL CHECK (to_status IN ('created', 'in_process', 'forwarded', 'completed')),
        actor_id TEXT,
        forwarded_to_id TEXT,
        department_id TEXT,
        remarks TEXT,
        origin TEXT NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'server')),
        created_at TEXT NOT NULL
      )`,
    'CREATE INDEX idx_complaint_history_complaint ON complaint_history (complaint_id, created_at)',
    `CREATE TRIGGER trg_complaint_history_no_update BEFORE UPDATE ON complaint_history
      BEGIN SELECT RAISE(ABORT, 'immutable: complaint history is append-only'); END`,
    `CREATE TRIGGER trg_complaint_history_no_delete BEFORE DELETE ON complaint_history
      BEGIN SELECT RAISE(ABORT, 'immutable: complaint history is append-only'); END`,
    `CREATE TABLE complaint_attachments (
        complaint_id TEXT NOT NULL REFERENCES complaints(id),
        media_id TEXT NOT NULL REFERENCES media_files(id),
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (complaint_id, media_id)
      )`,

    `CREATE TABLE inventory_transactions (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        item_id TEXT NOT NULL REFERENCES inventory_items(id),
        coach_code TEXT,
        txn_type TEXT NOT NULL CHECK (txn_type IN ('issue', 'return')),
        quantity REAL NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
        unit TEXT NOT NULL,
        remarks TEXT CHECK (remarks IS NULL OR length(remarks) <= 300),
        recorded_by_id TEXT,
        device_timestamp TEXT,
        ${v6Sync},
        FOREIGN KEY (journey_id, coach_code) REFERENCES journey_coaches(journey_id, code)
      )`,
    'CREATE INDEX idx_inventory_txn_balance ON inventory_transactions (journey_id, item_id, coach_code)',
    `CREATE TRIGGER trg_inventory_return_limit BEFORE INSERT ON inventory_transactions
      WHEN NEW.txn_type = 'return' AND NEW.quantity > COALESCE((
        SELECT SUM(CASE t.txn_type WHEN 'issue' THEN t.quantity ELSE -t.quantity END) FROM inventory_transactions t
        WHERE t.journey_id = NEW.journey_id AND t.item_id = NEW.item_id AND t.coach_code IS NEW.coach_code
          AND t.${LIVE}), 0) + 1e-9
      BEGIN SELECT RAISE(ABORT, 'return_exceeds_issue: the return is larger than the quantity issued'); END`,
    `CREATE TRIGGER trg_inventory_immutable BEFORE UPDATE OF journey_id, division_id, item_id, coach_code, txn_type, quantity,
        unit, remarks, recorded_by_id, device_timestamp, created_at ON inventory_transactions
      BEGIN SELECT RAISE(ABORT, 'immutable: inventory transactions cannot be changed'); END`,
    `CREATE TRIGGER trg_inventory_no_delete BEFORE DELETE ON inventory_transactions
      BEGIN SELECT RAISE(ABORT, 'immutable: inventory transactions cannot be deleted'); END`,
  ],
};


// v7: every queued operation belongs to the user who captured it, so a shared device never delivers
// one user's records with another user's credentials. Existing operational entries are attributed
// from their record's actor column; entries queued before Phase 2 (no local record) stay NULL.
const V7 = {
  version: 7,
  name: 'sync_outbox owner',
  statements: [
    'ALTER TABLE sync_outbox ADD COLUMN owner_user_id TEXT',
    `UPDATE sync_outbox SET owner_user_id = CASE operation
        WHEN 'attendance.create' THEN (SELECT recorded_by_id FROM attendance_records WHERE id = sync_outbox.entity_id)
        WHEN 'inspection.create' THEN (SELECT inspector_id FROM inspection_records WHERE id = sync_outbox.entity_id)
        WHEN 'feedback.passenger.start' THEN (SELECT collected_by_id FROM passenger_feedback WHERE id = sync_outbox.entity_id)
        WHEN 'feedback.railway.create' THEN (SELECT submitted_by_id FROM railway_feedback WHERE id = sync_outbox.entity_id)
        WHEN 'complaint.create' THEN (SELECT created_by_id FROM complaints WHERE id = sync_outbox.entity_id)
        WHEN 'inventory.record' THEN (SELECT recorded_by_id FROM inventory_transactions WHERE id = sync_outbox.entity_id)
      END
      WHERE entity_type = 'operation'`,
    'CREATE INDEX idx_sync_outbox_owner ON sync_outbox (entity_type, owner_user_id, sync_status, created_at)',
  ],
};

// v8: the server's verification state of railway feedback (backend RailwayFeedbackOut). NULL means no
// authoritative status has been received on this device yet; it is never assumed. verified_at orders
// status updates, so an older response cannot overwrite a newer review. Additive only: existing rows and
// queued operations are untouched.
const V8 = {
  version: 8,
  name: 'railway feedback verification status',
  statements: [
    "ALTER TABLE railway_feedback ADD COLUMN verification_status TEXT CHECK (verification_status IS NULL OR verification_status IN ('submitted', 'verified', 'rejected'))",
    'ALTER TABLE railway_feedback ADD COLUMN verified_at TEXT',
    'ALTER TABLE railway_feedback ADD COLUMN verified_by_id TEXT',
    'ALTER TABLE railway_feedback ADD COLUMN status_observed_at TEXT',
  ],
};

// v9: registered face descriptors for offline attendance verification (/sync/changes face_profiles). Only the
// staff this device verifies, only for divisions with face verification on; replaced in full on every pull.
// Descriptors only: face photos are never stored. Additive only.
const V9 = {
  version: 9,
  name: 'face profiles',
  statements: [
    `CREATE TABLE face_profiles (
        user_id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL,
        model TEXT NOT NULL,
        descriptors TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
  ],
};

// v10: security events recorded on this device (GPS, VPN, liveness, sign-in), delivered via the outbox
// ('security.event'). Never biometric data. Additive only.
const V10 = {
  version: 10,
  name: 'security events',
  statements: [
    `CREATE TABLE security_events (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        division_id TEXT,
        type TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
        details TEXT NOT NULL CHECK (json_valid(details)),
        occurred_at TEXT NOT NULL,
        sync_status TEXT NOT NULL DEFAULT 'pending',
        last_sync_error TEXT,
        synced_at TEXT,
        server_timestamp TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    'CREATE INDEX idx_security_events_occurred ON security_events (occurred_at)',
  ],
};

// v11: registered fingerprint templates for offline attendance verification (/sync/changes
// fingerprint_profiles). Only the staff this device verifies, only for divisions with fingerprint
// verification on; replaced in full on every pull. Minutiae templates only: fingerprint images are never
// stored, here or anywhere. Additive only.
const V11 = {
  version: 11,
  name: 'fingerprint profiles',
  statements: [
    `CREATE TABLE fingerprint_profiles (
        user_id TEXT PRIMARY KEY,
        division_id TEXT NOT NULL,
        format TEXT NOT NULL,
        matcher TEXT NOT NULL,
        fingers TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
  ],
};

// v12: progressive group attendance. One group photograph records each person at their own next stage;
// group_submission_id keeps those records associated, identified_by says how identity was established
// (backend attendance.identified_by). Additive only: existing rows keep NULL.
const V12 = {
  version: 12,
  name: 'attendance group capture',
  statements: [
    'ALTER TABLE attendance_records ADD COLUMN group_submission_id TEXT',
    'ALTER TABLE attendance_records ADD COLUMN identified_by TEXT',
    'CREATE INDEX idx_attendance_group ON attendance_records (group_submission_id) WHERE group_submission_id IS NOT NULL',
  ],
};

// v13: jobs, a temporary module that existed to prove the over-the-air update path on real phones.
// Removed again in v14, which drops this table; the statements stay because migrations are history and a
// phone still on v12 has to walk through this one to reach v14.
const V13 = {
  version: 13,
  name: 'jobs',
  statements: [
    `CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT,
        location TEXT,
        priority TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'open',
        due_date TEXT,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data)),
        created_by_id TEXT,
        updated_by_id TEXT,
        server_updated_at TEXT,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        last_sync_error TEXT,
        synced_at TEXT,
        server_timestamp TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    'CREATE INDEX idx_jobs_updated ON jobs (is_deleted, updated_at)',
  ],
};

// v14: the Jobs test module is gone. v13 created this table to prove the over-the-air update path on
// real phones; that is done, so the table and anything still queued for it are removed. A phone that
// never ran v13 skips the DROP harmlessly (IF EXISTS), and one that did loses only test data.
//
// The queued operations are deleted first and deliberately: a 'job.save' entry left in the outbox would
// be retried for ever against an endpoint that no longer exists, and a phone cannot be told to stop.
const V14 = {
  version: 14,
  name: 'drop_jobs',
  statements: [
    "DELETE FROM sync_outbox WHERE operation = 'job.save'",
    'DROP TABLE IF EXISTS jobs',
  ],
};

// v15: General (unreserved) coaches are a class of their own, GEN, beside AC and NON_AC (backend 0018), and a
// feedback question says whether it applies to them (applies_gen, starting as applies_non_ac: General coaches
// were Non-AC until now, so they keep being asked the same questions).
//
// Five tables check their class against ('AC', 'NON_AC'). SQLite cannot alter a CHECK, and these tables
// cannot be rebuilt in place: inspections, feedback and inventory reference journey_coaches. Widening the list
// is the change SQLite documents for writable_schema (it loosens a constraint, so every stored row still
// passes it): the table's CREATE text gets 'GEN' added, and schema_version is bumped so SQLite reloads it.
// Coaches on trains and journeys get the class their code says, as on the server (backend 0018): general codes
// become GEN, and coaches typed with the wrong class (B2 saved as NON_AC, S1 as AC) are corrected. A code that
// says nothing (BHJ, PC) keeps its class. The code patterns are frozen here (src/utils/coaches.js inferClass).
const V15_CLASS_TABLES = ['train_coaches', 'journey_coaches', 'inspection_records', 'passenger_feedback', 'complaints'];
const v15ClassOf = (code) => {
  const c = String(code ?? '').trim().toUpperCase();
  if (/^(GEN|GN|GS|UR)\d*$/.test(c)) return 'GEN';
  if (/^(H|HA|A|B|M|C|E|EA|EV|K)\d*$/.test(c)) return 'AC';
  if (/^(S|D|J|F)\d+$|^SS\d*$/.test(c)) return 'NON_AC';
  return null;
};
async function v15Corrections(db, table, owner) {
  const rows = await db.query(`SELECT ${owner} AS owner, code, classification FROM ${table}`);
  return rows.filter((r) => v15ClassOf(r.code) && v15ClassOf(r.code) !== r.classification).map((r) => ({
    sql: `UPDATE ${table} SET classification = ? WHERE ${owner} = ? AND code = ?`,
    params: [v15ClassOf(r.code), r.owner, r.code],
  }));
}
const V15 = {
  version: 15,
  name: 'general coach class',
  async prepare(db) {
    const [{ schema_version: schemaVersion }] = await db.query('PRAGMA schema_version');
    // A column added already (a test running today's store on an older database) is not added twice.
    const hasAppliesGen = (await db.query('PRAGMA table_info(feedback_questions)')).some((c) => c.name === 'applies_gen');
    return [
      'PRAGMA writable_schema = ON',
      `UPDATE sqlite_master SET sql = replace(sql, 'IN (''AC'', ''NON_AC'')', 'IN (''AC'', ''NON_AC'', ''GEN'')')
        WHERE type = 'table' AND name IN (${V15_CLASS_TABLES.map((t) => `'${t}'`).join(', ')})`,
      `PRAGMA schema_version = ${Number(schemaVersion) + 1}`,
      'PRAGMA writable_schema = OFF',
      ...(hasAppliesGen ? [] : [
        'ALTER TABLE feedback_questions ADD COLUMN applies_gen INTEGER NOT NULL DEFAULT 1',
        'UPDATE feedback_questions SET applies_gen = applies_non_ac',
      ]),
      ...await v15Corrections(db, 'train_coaches', 'train_id'),
      ...await v15Corrections(db, 'journey_coaches', 'journey_id'),
    ];
  },
};

// v16: more coach codes are known (Railway Board Commercial Circular 07 of 2021): Garib Rath G (3A) and J (chair
// car) and HB, AB are AC; DV, VS, FC are Non-AC; UNR and the SLR / SLRD / SR / SRD / LRD / PWD / LDS coaches are
// General. Coaches on trains and journeys get the class their code now says, as on the server (backend 0020).
// The rules are frozen here (src/utils/coaches.js inferClass is the live copy).
const v16ClassOf = (code) => {
  const c = String(code ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!c || /^(ENG|LOCO|PC|EOG|PWR|LPR|LUG|LV|PV|VP|VPU|HCP|TM|LR)\d*$/.test(c)) return null;
  if (/^(GEN|GS|GN|UR|UNR|SLR|SLRD|SR|SRD|LRD|PWD|LDS)\d*$/.test(c)) return 'GEN';
  if (/^(H|HA|HB|A|AB|B|M|G|C|E|J|K|EA|EV)\d*$/.test(c)) return 'AC';
  if (/^(S|D|SS|F|FC|DV|VS)\d*$/.test(c)) return 'NON_AC';
  return null;
};
async function v16Corrections(db, table, owner) {
  const rows = await db.query(`SELECT ${owner} AS owner, code, classification FROM ${table}`);
  return rows.filter((r) => v16ClassOf(r.code) && v16ClassOf(r.code) !== r.classification).map((r) => ({
    sql: `UPDATE ${table} SET classification = ? WHERE ${owner} = ? AND code = ?`,
    params: [v16ClassOf(r.code), r.owner, r.code],
  }));
}
const V16 = {
  version: 16,
  name: 'all coach codes',
  async prepare(db) {
    return [...await v16Corrections(db, 'train_coaches', 'train_id'), ...await v16Corrections(db, 'journey_coaches', 'journey_id')];
  },
};

// v17: station-wise attendance (backend 0021). A train can name the stations attendance is taken at, and a
// journey carries its own stage list (journeys.attendance_stages, JSON; NULL = the five original stages), so
// stages are no longer limited to 1..5. Records keep the station and stage name they were taken at.
//
// attendance_records checks `stage BETWEEN 1 AND 5`. As in v15 the CHECK is loosened in the stored CREATE
// text (every existing row still passes `stage >= 1`) rather than rebuilding a table other rows reference.
// Existing rows are not touched: they read against the five stages as before.
const V17_COLUMNS = [
  ['journeys', 'attendance_stages', "TEXT CHECK (attendance_stages IS NULL OR json_valid(attendance_stages))"],
  ['trains', 'route_stations', "TEXT CHECK (route_stations IS NULL OR json_valid(route_stations))"],
  ['trains', 'attendance_station_count', 'INTEGER'],
  ['trains', 'attendance_station_codes', "TEXT CHECK (attendance_station_codes IS NULL OR json_valid(attendance_station_codes))"],
  ['attendance_records', 'station_code', 'TEXT'],
  ['attendance_records', 'stage_label', 'TEXT'],
];
const V17 = {
  version: 17,
  name: 'station-wise attendance',
  async prepare(db) {
    const [{ schema_version: schemaVersion }] = await db.query('PRAGMA schema_version');
    const add = [];
    for (const [table, column, type] of V17_COLUMNS) {
      const has = (await db.query(`PRAGMA table_info(${table})`)).some((c) => c.name === column);
      if (!has) add.push(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    return [
      'PRAGMA writable_schema = ON',
      `UPDATE sqlite_master SET sql = replace(sql, 'CHECK (stage BETWEEN 1 AND 5)', 'CHECK (stage >= 1)')
        WHERE type = 'table' AND name = 'attendance_records'`,
      `PRAGMA schema_version = ${Number(schemaVersion) + 1}`,
      'PRAGMA writable_schema = OFF',
      ...add,
    ];
  },
};

// v18: inspections in any order. Every round and Before/After slot of an open day can be taken in any order
// (backend services/inspections.py), so the ordering triggers of v5 are dropped; slot uniqueness stays.
const V18 = {
  version: 18,
  name: 'inspections in any order',
  statements: [
    'DROP TRIGGER IF EXISTS trg_inspection_round_order',
    'DROP TRIGGER IF EXISTS trg_inspection_phase_order',
  ],
};

// v19: question banks can name their answer choices (backend 0023), shown as faces. JSON list, worst first;
// NULL = the numbered scale.
const V19 = {
  version: 19,
  name: 'question bank answer options',
  async prepare(db) {
    const has = (await db.query('PRAGMA table_info(question_banks)')).some((c) => c.name === 'option_labels');
    return has ? [] : ["ALTER TABLE question_banks ADD COLUMN option_labels TEXT CHECK (option_labels IS NULL OR json_valid(option_labels))"];
  },
};

// v20: the phone clears what it has already delivered (localCleanup.js). Inventory transactions, complaint
// history and audit events were undeletable on the device; now only what is not yet on the server stays
// protected: an unsynced inventory transaction, the history of an unsynced complaint, and audit events of
// the last 30 days.
const V20 = {
  version: 20,
  name: 'clear synced records from the device',
  statements: [
    'DROP TRIGGER IF EXISTS trg_inventory_no_delete',
    `CREATE TRIGGER trg_inventory_no_delete BEFORE DELETE ON inventory_transactions
      WHEN OLD.sync_status != 'synced'
      BEGIN SELECT RAISE(ABORT, 'immutable: inventory transactions not yet on the server cannot be deleted'); END`,
    'DROP TRIGGER IF EXISTS trg_complaint_history_no_delete',
    `CREATE TRIGGER trg_complaint_history_no_delete BEFORE DELETE ON complaint_history
      WHEN EXISTS (SELECT 1 FROM complaints c WHERE c.id = OLD.complaint_id AND c.sync_status != 'synced')
      BEGIN SELECT RAISE(ABORT, 'immutable: complaint history is append-only'); END`,
    'DROP TRIGGER IF EXISTS trg_audit_events_no_delete',
    `CREATE TRIGGER trg_audit_events_no_delete BEFORE DELETE ON audit_events
      WHEN OLD.occurred_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')
      BEGIN SELECT RAISE(ABORT, 'immutable: audit events are append-only'); END`,
  ],
};

// v21: a stage the train has already left is missed, and the stages after it stay markable. The trigger
// demanded stage N-1 for every stage N, which made a gap impossible -- so one attendance missed at the
// first station locked the crew out of the whole journey. Order is still enforced where it can tell a
// missed stage from a skipped one: attendanceRepository.prepareCapture on the device and
// services/attendance.create on the server, both of which read the stage's closing time. The trigger keeps
// what it can still judge on its own -- no stage twice, which idx_attendance_slot also covers.
const V21 = {
  version: 21,
  name: 'let a missed attendance stage be skipped',
  statements: ['DROP TRIGGER IF EXISTS trg_attendance_stage_order'],
};

// v22: inventory can be issued to and returned by a janitor (backend 0028). recipient_id is the journey staff
// member who received it, NULL for a coach or the whole journey. A janitor can only hand back what was issued
// to them, so the return limit is per item, coach AND recipient; recipient_id joins the immutable facts.
const V22 = {
  version: 22,
  name: 'inventory to a janitor',
  async prepare(db) {
    const has = (await db.query('PRAGMA table_info(inventory_transactions)')).some((c) => c.name === 'recipient_id');
    return [
      ...(has ? [] : ['ALTER TABLE inventory_transactions ADD COLUMN recipient_id TEXT']),
      'DROP TRIGGER IF EXISTS trg_inventory_return_limit',
      `CREATE TRIGGER trg_inventory_return_limit BEFORE INSERT ON inventory_transactions
        WHEN NEW.txn_type = 'return' AND NEW.quantity > COALESCE((
          SELECT SUM(CASE t.txn_type WHEN 'issue' THEN t.quantity ELSE -t.quantity END) FROM inventory_transactions t
          WHERE t.journey_id = NEW.journey_id AND t.item_id = NEW.item_id AND t.coach_code IS NEW.coach_code
            AND t.recipient_id IS NEW.recipient_id AND t.${LIVE}), 0) + 1e-9
        BEGIN SELECT RAISE(ABORT, 'return_exceeds_issue: the return is larger than the quantity issued'); END`,
      'DROP TRIGGER IF EXISTS trg_inventory_immutable',
      `CREATE TRIGGER trg_inventory_immutable BEFORE UPDATE OF journey_id, division_id, item_id, coach_code, recipient_id, txn_type,
          quantity, unit, remarks, recorded_by_id, device_timestamp, created_at ON inventory_transactions
        BEGIN SELECT RAISE(ABORT, 'immutable: inventory transactions cannot be changed'); END`,
    ];
  },
};

// v23: attendance by face, by fingerprint, or both (backend 0031). attendance_records.method is "face" or
// "fingerprint"; with both, a stage holds one record of each, so the one-record-per-stage slot becomes one
// per stage and method. Records whose identity a fingerprint proved become "fingerprint".
const V23 = {
  version: 23,
  name: 'attendance by face and fingerprint',
  async prepare(db) {
    const has = (await db.query('PRAGMA table_info(attendance_records)')).some((c) => c.name === 'method');
    return [
      ...(has ? [] : ["ALTER TABLE attendance_records ADD COLUMN method TEXT NOT NULL DEFAULT 'face' CHECK (method IN ('face', 'fingerprint'))"]),
      "UPDATE attendance_records SET method = 'fingerprint' WHERE identified_by = 'fingerprint'",
      'DROP INDEX IF EXISTS idx_attendance_slot',
      `CREATE UNIQUE INDEX idx_attendance_slot ON attendance_records (journey_id, employee_id, stage, method) WHERE ${LIVE}`,
    ];
  },
};

// v24: station activities, garbage collection and carriage watering (backend 0032). Mirrors the server tables:
//   train_activities / train_activity_stations  Train Master configuration, pulled (reference data)
//   journey_station_tasks                       a journey's stations per activity, pulled with the journey;
//                                               a station Train Master dropped stays, inactive, never deleted
//   station_activity_records / _photos          captured here, or pulled for the rest of the crew (their
//                                               photos stay on the server, so photo media_id has no FK)
// A task is done when a live record exists for it: counted, never stored.
// media_files.kind gains the two photo kinds; as in v15 the CHECK is widened in the stored CREATE text
// (every stored row still passes) rather than rebuilding a table other rows reference.
// The pull cursor is cleared, once (this migration runs once), so the first pull after the upgrade is a full one:
// Train Master configuration made before the device's cursor would otherwise never arrive. Only the cursor goes;
// the outbox, every record and the checkpoint row itself stay, and a full pull is safe to apply over what is here
// (ingestion never overwrites a record this device has not delivered).
const v24Sync = `origin TEXT NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'server')),
        server_timestamp TEXT,
        synced_at TEXT,
        last_sync_error TEXT,
        sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending', 'synced', 'rejected', 'conflict')),
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL`;
const v24Reference = `sync_status TEXT NOT NULL DEFAULT 'synced',
        schema_version INTEGER NOT NULL DEFAULT 1,
        server_updated_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL`;
const v24Activity = "activity_type TEXT NOT NULL CHECK (activity_type IN ('garbage', 'watering'))";
const V24 = {
  version: 24,
  name: 'station activities',
  async prepare(db) {
    const [{ schema_version: schemaVersion }] = await db.query('PRAGMA schema_version');
    return [
      'PRAGMA writable_schema = ON',
      `UPDATE sqlite_master SET sql = replace(sql, '''complaint_attachment'')', '''complaint_attachment'', ''garbage_photo'', ''watering_photo'')')
        WHERE type = 'table' AND name = 'media_files'`,
      `PRAGMA schema_version = ${Number(schemaVersion) + 1}`,
      'PRAGMA writable_schema = OFF',
      `CREATE TABLE train_activities (
        train_id TEXT NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
        ${v24Activity},
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        remarks_required INTEGER NOT NULL DEFAULT 0 CHECK (remarks_required IN (0, 1)),
        ${v24Reference},
        PRIMARY KEY (train_id, activity_type)
      )`,
      `CREATE TABLE train_activity_stations (
        id TEXT PRIMARY KEY,
        train_id TEXT NOT NULL REFERENCES trains(id) ON DELETE CASCADE,
        ${v24Activity},
        station_code TEXT NOT NULL,
        station_name TEXT,
        seq INTEGER NOT NULL CHECK (seq >= 1),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        ${v24Reference},
        UNIQUE (train_id, activity_type, station_code)
      )`,
      `CREATE TABLE journey_station_tasks (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
        ${v24Activity},
        direction INTEGER NOT NULL CHECK (direction IN (1, 2)),
        train_id TEXT,
        train_no TEXT NOT NULL,
        station_code TEXT NOT NULL,
        station_name TEXT,
        seq INTEGER NOT NULL CHECK (seq >= 1),
        planned_date TEXT,
        planned_arrival TEXT,
        planned_departure TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        ${v24Reference},
        UNIQUE (journey_id, activity_type, direction, station_code)
      )`,
      'CREATE INDEX idx_station_tasks_journey ON journey_station_tasks (journey_id, activity_type, seq)',
      `CREATE TABLE station_activity_records (
        id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL REFERENCES journeys(id),
        task_id TEXT NOT NULL REFERENCES journey_station_tasks(id),
        division_id TEXT NOT NULL REFERENCES divisions(id),
        ${v24Activity},
        station_code TEXT NOT NULL,
        remarks TEXT CHECK (remarks IS NULL OR length(remarks) <= 500),
        device_timestamp TEXT NOT NULL,
        captured_on TEXT,
        latitude REAL CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
        longitude REAL CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
        gps_accuracy_m REAL,
        gps_timestamp TEXT,
        location_status TEXT NOT NULL CHECK (location_status IN ('ok', 'denied', 'unavailable')),
        station_distance_m REAL,
        risk_flags TEXT CHECK (risk_flags IS NULL OR json_valid(risk_flags)),
        device_id TEXT,
        created_by_id TEXT,
        ${v24Sync},
        CHECK ((location_status = 'ok') = (latitude IS NOT NULL AND longitude IS NOT NULL))
      )`,
      'CREATE INDEX idx_station_records_task ON station_activity_records (journey_id, activity_type, station_code)',
      'CREATE INDEX idx_station_records_captured ON station_activity_records (division_id, captured_on)',
      `CREATE TRIGGER trg_station_records_immutable BEFORE UPDATE OF journey_id, task_id, division_id, activity_type,
          station_code, remarks, device_timestamp, latitude, longitude, gps_accuracy_m, location_status, created_by_id
        ON station_activity_records
        BEGIN SELECT RAISE(ABORT, 'immutable: captured station activities cannot be changed'); END`,
      `CREATE TABLE station_activity_photos (
        record_id TEXT NOT NULL REFERENCES station_activity_records(id) ON DELETE CASCADE,
        media_id TEXT NOT NULL,
        position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 5),
        created_at TEXT NOT NULL,
        PRIMARY KEY (record_id, media_id),
        UNIQUE (record_id, position)
      )`,
      "UPDATE sync_checkpoints SET cursor = NULL WHERE scope = 'changes'",
    ];
  },
};

// v25: station activity alerts (backend 0033). Each station task carries the halt before it on the leg, where
// the crew's phones alert (src/services/stationAlerts.js): its code, name, planned date and times, coordinates,
// and prev_is_task (that halt is itself a station of the activity: the alert waits until the train leaves it).
// Tasks already on the device get them with their next pull (the server's refresh updates them).
const V25_COLUMNS = [
  ['prev_station_code', 'TEXT'], ['prev_station_name', 'TEXT'], ['prev_planned_date', 'TEXT'], ['prev_planned_arrival', 'TEXT'],
  ['prev_planned_departure', 'TEXT'],
  ['prev_latitude', 'REAL CHECK (prev_latitude IS NULL OR prev_latitude BETWEEN -90 AND 90)'],
  ['prev_longitude', 'REAL CHECK (prev_longitude IS NULL OR prev_longitude BETWEEN -180 AND 180)'],
  ['prev_is_task', 'INTEGER NOT NULL DEFAULT 0 CHECK (prev_is_task IN (0, 1))'],
];
const V25 = {
  version: 25,
  name: 'station activity alerts',
  async prepare(db) {
    const have = new Set((await db.query('PRAGMA table_info(journey_station_tasks)')).map((c) => c.name));
    return V25_COLUMNS.filter(([name]) => !have.has(name)).map(([name, type]) => `ALTER TABLE journey_station_tasks ADD COLUMN ${name} ${type}`);
  },
};

// v26: question answer types, as on a Google Form (backend 0034). A question is answered by the bank's emoji
// rating, one of its options (choice), any of its options (checkbox) or text. Answers stay in the ratings
// tables: value is the rating or the 1-based option picked, choices (JSON) the options ticked, answer_text a
// text answer. value becomes nullable, which SQLite can only do by rebuilding the table; nothing references
// the ratings tables, so they are copied into a new table and renamed.
const V26_ANSWER_TABLES = { passenger_feedback_ratings: 'passenger_feedback', railway_feedback_ratings: 'railway_feedback' };
const V26 = {
  version: 26,
  name: 'question answer types',
  async prepare(db) {
    const qcols = new Set((await db.query('PRAGMA table_info(feedback_questions)')).map((c) => c.name));
    const out = [
      ...(qcols.has('answer_type') ? [] : ["ALTER TABLE feedback_questions ADD COLUMN answer_type TEXT NOT NULL DEFAULT 'rating' CHECK (answer_type IN ('rating', 'choice', 'checkbox', 'text'))"]),
      ...(qcols.has('options') ? [] : ['ALTER TABLE feedback_questions ADD COLUMN options TEXT CHECK (options IS NULL OR json_valid(options))']),
    ];
    for (const [table, parent] of Object.entries(V26_ANSWER_TABLES)) {
      if ((await db.query(`PRAGMA table_info(${table})`)).some((c) => c.name === 'answer_text')) continue;
      out.push(
        `CREATE TABLE ${table}_v26 (
            feedback_id TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE,
            question_id TEXT NOT NULL REFERENCES feedback_questions(id),
            value INTEGER,
            choices TEXT CHECK (choices IS NULL OR json_valid(choices)),
            answer_text TEXT CHECK (answer_text IS NULL OR length(answer_text) <= 1000),
            PRIMARY KEY (feedback_id, question_id)
          )`,
        `INSERT INTO ${table}_v26 (feedback_id, question_id, value) SELECT feedback_id, question_id, value FROM ${table}`,
        `DROP TABLE ${table}`,
        `ALTER TABLE ${table}_v26 RENAME TO ${table}`,
      );
    }
    return out;
  },
};

// v27: emergency stations (backend 0035). A station the crew adds to a journey's garbage/watering list is
// marked is_emergency; one added on this device is sync_status 'pending' until the server sends it back.
const V27 = {
  version: 27,
  name: 'emergency stations',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(journey_station_tasks)')).some((c) => c.name === 'is_emergency');
    return have ? [] : ['ALTER TABLE journey_station_tasks ADD COLUMN is_emergency INTEGER NOT NULL DEFAULT 0 CHECK (is_emergency IN (0, 1))'];
  },
};

// v28: rating face scores (backend 0036): what each face of a question bank is worth in reports, 0-1.
const V28 = {
  version: 28,
  name: 'rating face scores',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(question_banks)')).some((c) => c.name === 'option_scores');
    return have ? [] : ['ALTER TABLE question_banks ADD COLUMN option_scores TEXT CHECK (option_scores IS NULL OR json_valid(option_scores))'];
  },
};

// v29: the place name of a garbage/watering record's location (backend 0037), as the other captures have.
const V29 = {
  version: 29,
  name: 'station record place name',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(station_activity_records)')).some((c) => c.name === 'location_name');
    return have ? [] : ['ALTER TABLE station_activity_records ADD COLUMN location_name TEXT CHECK (location_name IS NULL OR length(location_name) <= 300)'];
  },
};

// v30: the Division Manager role (backend 0039). user_profiles.role_id references roles, so a Division
// Manager's profile could not be cached offline without this row.
const V30 = {
  version: 30,
  name: 'division manager role',
  statements: [
    `INSERT OR IGNORE INTO roles (id, name, created_at, updated_at)
        VALUES (7, 'Division Manager', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  ],
};

// v31: inspection rounds as columns (backend 0045): trains.inspection_columns and the journey's copy.
const V31 = {
  version: 31,
  name: 'inspection round columns',
  async prepare(db) {
    const out = [];
    for (const table of ['trains', 'journeys']) {
      const have = (await db.query(`PRAGMA table_info(${table})`)).some((c) => c.name === 'inspection_columns');
      if (!have) out.push(`ALTER TABLE ${table} ADD COLUMN inspection_columns INTEGER CHECK (inspection_columns IS NULL OR inspection_columns BETWEEN 1 AND 20)`);
    }
    return out;
  },
};

// v32: the ACCA and ACCA-CUM-Supervisor roles (backend 0054), for the same reason as v30.
const V32 = {
  version: 32,
  name: 'acca roles',
  statements: [
    `INSERT OR IGNORE INTO roles (id, name, created_at, updated_at)
        VALUES (8, 'ACCA', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
               (9, 'ACCA-CUM-Supervisor', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  ],
};

// v33: whether a passenger feedback's PNR still waits for the check (backend 0050) and its direction, so its place
// shows the same colour offline.
const V33 = {
  version: 33,
  name: 'passenger feedback pnr re-check',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(passenger_feedback)')).map((c) => c.name);
    return ['repnr_check', 'direction'].filter((c) => !have.includes(c)).map((c) => `ALTER TABLE passenger_feedback ADD COLUMN ${c} INTEGER`);
  },
};

// v34: up to 25 inspections per round (backend 0055). The CHECK is loosened in the stored CREATE text, as in v17.
const V34 = {
  version: 34,
  name: 'inspections per round',
  async prepare(db) {
    const [{ schema_version: schemaVersion }] = await db.query('PRAGMA schema_version');
    return [
      'PRAGMA writable_schema = ON',
      `UPDATE sqlite_master SET sql = replace(sql, 'CHECK (round BETWEEN 1 AND 20)', 'CHECK (round BETWEEN 1 AND 25)')
        WHERE type = 'table' AND name = 'inspection_records'`,
      `PRAGMA schema_version = ${Number(schemaVersion) + 1}`,
      'PRAGMA writable_schema = OFF',
    ];
  },
};

// v35: railway official feedbacks in each direction, from the journey's train (backend 0057).
const V35 = {
  version: 35,
  name: 'railway feedback target',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(journeys)')).map((c) => c.name);
    return have.includes('railway_feedback_target') ? [] : ['ALTER TABLE journeys ADD COLUMN railway_feedback_target INTEGER'];
  },
};

// v36: up to 100 inspections per round (backend 0058). The CHECK is loosened in the stored CREATE text, as in v34.
const V36 = {
  version: 36,
  name: 'hundred inspections per round',
  async prepare(db) {
    const [{ schema_version: schemaVersion }] = await db.query('PRAGMA schema_version');
    return [
      'PRAGMA writable_schema = ON',
      `UPDATE sqlite_master SET sql = replace(sql, 'CHECK (round BETWEEN 1 AND 25)', 'CHECK (round BETWEEN 1 AND 100)')
        WHERE type = 'table' AND name = 'inspection_records'`,
      `PRAGMA schema_version = ${Number(schemaVersion) + 1}`,
      'PRAGMA writable_schema = OFF',
    ];
  },
};

// v37: the Employee role (backend 0059, Employee attendance), so an Employee's account syncs like any other.
const V37 = {
  version: 37,
  name: 'employee role',
  statements: [
    `INSERT OR IGNORE INTO roles (id, name, created_at, updated_at)
        VALUES (10, 'Employee', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  ],
};

// v38: a train's own question bank (backend 0067): asked on its journeys before the station's bank.
const V38 = {
  version: 38,
  name: 'train question banks',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(question_banks)')).some((c) => c.name === 'train_id');
    return [
      ...(have ? [] : ['ALTER TABLE question_banks ADD COLUMN train_id TEXT']),
      'CREATE INDEX IF NOT EXISTS idx_question_banks_train ON question_banks (train_id, audience, is_active)',
    ];
  },
};

// v39: a rating question can ask for remarks when answered Not attended (backend 0069). The remark itself goes in
// the ratings tables' answer_text, which every answer already has (v26).
const V39 = {
  version: 39,
  name: 'remarks on not attended',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(feedback_questions)')).some((c) => c.name === 'remarks_on_not_attended');
    return have ? [] : ['ALTER TABLE feedback_questions ADD COLUMN remarks_on_not_attended INTEGER NOT NULL DEFAULT 0 CHECK (remarks_on_not_attended IN (0, 1))'];
  },
};

// v40: the answers (scale values, JSON list) that open a rating question's remarks box, picked in the question bank
// (backend 0070), e.g. [1] = Poor.
const V40 = {
  version: 40,
  name: 'remarks on chosen answers',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(feedback_questions)')).some((c) => c.name === 'remarks_on_values');
    return have ? [] : ["ALTER TABLE feedback_questions ADD COLUMN remarks_on_values TEXT CHECK (remarks_on_values IS NULL OR json_valid(remarks_on_values))"];
  },
};

// v41: an emoji per rating face, shown instead of the drawn face (backend 0071); "" = the drawn face.
const V41 = {
  version: 41,
  name: 'rating face emojis',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(question_banks)')).some((c) => c.name === 'option_emojis');
    return have ? [] : ["ALTER TABLE question_banks ADD COLUMN option_emojis TEXT CHECK (option_emojis IS NULL OR json_valid(option_emojis))"];
  },
};

// v42: what the journey's two trains are called, from its train (backend 0078): 1 the originating train is Down and
// the return Up, 0 the other way; NULL (not heard from the server yet) counts as Down.
const V42 = {
  version: 42,
  name: 'originating train is down',
  async prepare(db) {
    const have = (await db.query('PRAGMA table_info(journeys)')).some((c) => c.name === 'outbound_down');
    return have ? [] : ['ALTER TABLE journeys ADD COLUMN outbound_down INTEGER CHECK (outbound_down IS NULL OR outbound_down IN (0, 1))'];
  },
};

export const OPERATIONAL_MIGRATIONS = [V3, V4, V5, V6, V7, V8, V9, V10, V11, V12, V13, V14, V15, V16, V17, V18, V19, V20, V21, V22, V23, V24, V25, V26, V27, V28, V29, V30, V31, V32, V33, V34, V35, V36, V37, V38, V39, V40, V41, V42];
