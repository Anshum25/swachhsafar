// Offline-first synchronization of operational records with FastAPI.
//
// Push: submit() saves the record locally first (localStore.capture: record + media metadata +
// sync_outbox row in one SQLite transaction), then tries to deliver queued operations through
// POST /sync/batch. Media bytes are read from device storage and uploaded (POST /media + PUT content)
// before their record. Media ids are generated at capture time, so re-running an interrupted upload is
// idempotent server-side. An operation is only marked completed, and its record 'synced', after the
// server explicitly acknowledges it.
//
// Pull: pull() fetches GET /sync/changes since the stored checkpoint and stores master data and
// journeys in SQLite, so screens can read them offline.
import { createOutboxRepository } from '../database/outboxRepository.js';
import { LocalRuleError } from '../database/errors.js';
import { CHANGES_SCOPE, OUTBOX_ENTITY, createLocalStore } from './localStore.js';
import { bytesToDataUrl, dataUrlToBytes, sha256Hex } from '../database/mediaStore.js';
import { stampDataUrl, stampLines } from '../utils/capture.js';
import { getDevice } from '../security/device.js';
import { BUSY_RETRY_MS, reverseGeocode } from './geocode.js';

export const ENTITY_TYPE = OUTBOX_ENTITY;

export function createOperationsQueue({
  db, store, files, getApi, isOnline = () => true, now = () => new Date().toISOString(), getActor = () => null,
  captureDisabledReason = null,
}) {
  const local = store ?? createLocalStore({ db, files });
  const outbox = createOutboxRepository(db);
  const listeners = new Set();
  // `revision` increases after delivery outcomes or pulled changes are COMMITTED to SQLite; screens re-read
  // their data when it changes (useResource), so they never keep showing a state the database has left.
  // `authRequired`: there is no usable sign-in on this device, so nothing can be sent. This is its own
  // state because it is neither a network problem nor a refusal, and the only thing that fixes it is
  // signing in again -- which the app has to say, rather than leaving records to sit for ever.
  let state = { pending: 0, failed: [], othersPending: 0, running: false, lastError: null, pulling: false, lastPullAt: null, pullError: null, authRequired: false, revision: 0 };
  // Operations are delivered only for the user who captured them (sync_outbox.owner_user_id).
  // Entries queued before Phase 2 carry no owner and are delivered by whoever is signed in.
  const currentOwner = () => getActor()?.actor?.id ?? null;
  // getApi() reaches Firebase for a token and can reject. Both callers awaited it outside their try
  // blocks, so a rejection escaped runOnce/pullOnce and left the whole queue inert with no sign of why.
  // The server answering 401 means this device's session is not accepted any more -- revoked by an
  // administrator, expired, or ended wholesale by a migration. It says nothing whatever about the record
  // being sent, so the record must not be marked refused: it stays pending and goes up untouched after
  // the next sign-in. Treating it as a refusal would turn an afternoon of saved attendance into a list of
  // rejected records and tell the user the server had judged them, which it had not.
  const isAuthFailure = (e) => e?.status === 401;
  // Refusals that mean "the server already has this" (the same PNR, mobile, stage, inspection... was recorded,
  // usually from another device or an earlier send). Retrying can never succeed and nothing is lost, so the
  // record is kept marked as refused (with its reason and audit entry) but is not left in the failed list.
  const ALREADY_RECORDED = new Set([
    'duplicate_pnr', 'duplicate_mobile', 'duplicate_feedback', 'duplicate_attendance', 'duplicate_inspection',
    'already_completed', 'coach_day_limit', 'coach_full',
  ]);
  const ALREADY_SQL = [...ALREADY_RECORDED].map(() => '?').join(', ');
  const apiOrNull = async () => {
    try {
      return (await getApi()) ?? null;
    } catch {
      return null;
    }
  };
  const isMine = (row, owner) => row.owner_user_id == null || (owner != null && row.owner_user_id === owner);
  let inFlight = null;
  let pullInFlight = null;

  const emit = (patch) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l(state));
  };

  async function refresh() {
    // Records refused earlier as "already recorded" (before this rule existed) leave the failed list too.
    await db.run(
      `UPDATE sync_outbox SET sync_status = 'completed', updated_at = ? WHERE sync_status = 'failed' AND id IN
         (SELECT outbox_id FROM sync_conflicts WHERE outbox_id IS NOT NULL AND code IN (${ALREADY_SQL}))`,
      [now(), ...ALREADY_RECORDED],
    );
    const rows = await db.query(
      `SELECT id, operation, entity_id, sync_status, last_error, retry_count, created_at, owner_user_id FROM sync_outbox
       WHERE entity_type = ? AND sync_status != 'completed' ORDER BY created_at ASC`,
      [ENTITY_TYPE],
    );
    const checkpoint = await local.syncState.getCheckpoint(CHANGES_SCOPE);
    const owner = currentOwner();
    const mine = rows.filter((r) => isMine(r, owner));
    emit({
      pending: mine.filter((r) => r.sync_status !== 'failed').length,
      failed: mine.filter((r) => r.sync_status === 'failed'),
      othersPending: rows.length - mine.length,
      lastPullAt: checkpoint?.last_success_at ?? null,
      pullError: checkpoint?.last_error ?? null,
    });
    return state;
  }

  async function deviceId() {
    // One canonical device id (security/device.js) is used for registration, the session token, sync and
    // the offline lease. The outbox meta copy is kept in step with it (older builds generated their own).
    const dev = await getDevice().catch(() => null);
    let id = dev?.id || (await outbox.getMeta('device_id'));
    if (!id) id = `web-${crypto.randomUUID().replace(/-/g, '')}`;
    if ((await outbox.getMeta('device_id')) !== id) await outbox.setMeta('device_id', id, now());
    return id;
  }

  // Media bytes come from device storage; entries queued before Phase 2 still carry a data URL.
  async function mediaBytes(item) {
    if (item.dataUrl) {
      const { bytes, contentType } = dataUrlToBytes(item.dataUrl);
      return { bytes, contentType, sha256: await sha256Hex(bytes) };
    }
    const stored = await local.media.read(item.id);
    if (!stored?.bytes) throw new LocalRuleError('media_unavailable', `Media ${item.id} is missing from this device.`);
    if (!stored.intact) throw new LocalRuleError('media_corrupt', `Media ${item.id} failed its integrity check.`);
    return { bytes: stored.bytes, contentType: stored.meta.mime_type, sha256: stored.meta.sha256 };
  }

  // `journeyId`: the journey of the record this file belongs to; the server files uploads journey-wise.
  async function uploadMedia(api, item, journeyId) {
    const meta = await local.media.getMeta(item.id);
    if (meta?.upload_status === 'uploaded') return;
    const existing = await api.get(`/media/${item.id}`).catch(() => null);
    if (existing?.status !== 'uploaded') {
      const { bytes, contentType, sha256 } = await mediaBytes(item);
      await api.post('/media', {
        id: item.id, division_id: item.division_id, kind: item.kind,
        content_type: contentType, size_bytes: bytes.byteLength, sha256,
        ...(journeyId ? { journey_id: journeyId } : {}),
      });
      await api.putRaw(`/media/${item.id}/content`, bytes, contentType);
    }
    if (meta) await local.media.markUploaded(item.id, now());
  }

  // An attendance or inspection captured offline has its coordinates but no place name. Now that the server
  // can be reached, look the name up and send it with the record so the record and the reports show it. The
  // result is written back into the outbox, so a resend is byte-for-byte the same operation.
  // Whatever still reaches the server without one is filled there (backend app/services/places.py, a timer).
  const PLACE_PHOTOS = { 'attendance.create': 'attendance_photo', 'inspection.create': 'inspection_photo' };
  const PLACE_WAIT_MS = 8000;
  // Whether the record may still be given a place name (and its photo a new stamp). On the first attempt it may.
  // On a later one (the first failed on a weak network, or found no address) only while the server has never
  // seen the photo: the record is sent only after all its media, so the server cannot have the record yet and
  // the name cannot turn a resend into a different operation (backend services/common.py payload_hash); and a
  // photo id already registered with the old picture's checksum would be refused for the new one
  // (services/media.py init_upload, idempotency_mismatch).
  async function mayAddPlace(api, entry, parsed, photoKind) {
    if (!entry.retry_count) return true;
    const photos = (parsed.media ?? []).filter((item) => item.kind === photoKind);
    if (!photos.length) return false;
    for (const item of photos) {
      const meta = await local.media.getMeta(item.id).catch(() => null);
      if (!meta || meta.upload_status === 'uploaded') return false;
      const unseen = await api.get(`/media/${item.id}`).then(() => false, (e) => e?.status === 404);
      if (!unseen) return false;
    }
    return true;
  }
  async function withPlaceName(api, entry, parsed) {
    const p = parsed.op?.payload;
    const { op } = parsed;
    const photoKind = PLACE_PHOTOS[entry.operation];
    if (!photoKind || !p || p.location_name
      || typeof p.latitude !== 'number' || typeof p.longitude !== 'number') return parsed;
    try {
      if (!(await mayAddPlace(api, entry, parsed, photoKind))) return parsed;
      const found = await Promise.race([
        // A backlog of offline photos asks one after another; the server's free lookup is one a second.
        reverseGeocode(api, p, { busyRetries: Math.floor(PLACE_WAIT_MS / BUSY_RETRY_MS) - 1 }),
        new Promise((resolve) => { setTimeout(() => resolve(null), PLACE_WAIT_MS); }),
      ]);
      if (!found) return parsed;
      const next = { ...op, payload: { ...p, location_name: found.slice(0, 300) } };
      // The photo was stamped "Address pending" offline: stamp it again with the place name before it is
      // uploaded. The new band is opaque and at least as tall as the old one, so it covers it.
      const lines = stampLines({ ...p, address: found, at: p.device_timestamp ? new Date(p.device_timestamp) : new Date() });
      const media = await Promise.all((parsed.media ?? []).map(async (item) => {
        if (item.kind !== photoKind) return item;
        try {
          if ((await local.media.getMeta(item.id))?.upload_status === 'uploaded') return item;
          const { bytes, contentType } = await mediaBytes(item);
          const restamped = await stampDataUrl(bytesToDataUrl(bytes, contentType), lines, 0.8, { opaque: true });
          return restamped && restamped !== item.dataUrl ? { ...item, dataUrl: restamped } : item;
        } catch {
          return item;
        }
      }));
      const out = { ...parsed, op: next, media };
      await db.run('UPDATE sync_outbox SET payload = ? WHERE id = ?', [JSON.stringify(out), entry.id]);
      return out;
    } catch {
      return parsed;
    }
  }

  async function processEntry(api, entry, device) {
    if (!(await outbox.claim(entry.id, now()))) return { status: 'skipped' };
    const { op, media = [] } = await withPlaceName(api, entry, JSON.parse(entry.payload));
    // The outbox transition and the record's state are committed together (see localStore.markOutcome).
    const settle = (o, outboxStatement, extra = {}) => local.markOutcome({
      type: entry.operation, entityId: entry.entity_id, outboxId: entry.id, outcome: o, outboxStatement, ...extra,
    });
    const retry = (message) => settle('retry', outbox.retryStatement(entry.id, { error: message, now: now() }), { message });
    const fail = (o, message, extra = {}) => settle(o, outbox.failedStatement(entry.id, { error: message, now: now() }), { message, ...extra });
    try {
      for (const item of media) await uploadMedia(api, item, op.payload?.journey_id ?? null);
      const { results } = await api.post('/sync/batch', { device_id: device, operations: [{ op_id: entry.id, ...op }] });
      const result = results[0];
      if (result.outcome === 'acknowledged') {
        await settle('synced', outbox.completedStatement(entry.id, now()), { serverTimestamp: result.server_timestamp ?? null });
        return { status: 'synced', result };
      }
      const message = result.error?.message ?? `Server returned ${result.outcome}`;
      if (result.outcome === 'retry') {
        await retry(message);
        return { status: 'retry', message };
      }
      const code = result.error?.code ?? null;
      if (ALREADY_RECORDED.has(code)) {
        await settle('conflict', outbox.completedStatement(entry.id, now()), { message, code, detail: result.error ?? null });
        return { status: 'duplicate', message, code };
      }
      await fail(result.outcome === 'conflict' ? 'conflict' : 'rejected', message, { code, detail: result.error ?? null });
      return { status: 'failed', message };
    } catch (e) {
      if (isAuthFailure(e)) {
        await retry(e.message);
        return { status: 'auth', message: e.message };
      }
      if (e.retryable === false || e instanceof LocalRuleError) {
        await fail('rejected', e.message, { code: e.code ?? null });
        return { status: 'failed', message: e.message };
      }
      await retry(e.message);
      return { status: 'retry', message: e.message };
    }
  }

  async function runOnce() {
    if (!isOnline()) return refresh();
    const owner = currentOwner();
    if (!owner) return refresh();
    const api = await apiOrNull();
    if (!api) {
      emit({ running: false, authRequired: true });
      return refresh();
    }
    emit({ authRequired: false });
    const entries = await outbox.listPending(ENTITY_TYPE, { ownerId: owner });
    if (!entries.length) return refresh();
    emit({ running: true, lastError: null });
    const device = await deviceId();
    const results = {};
    let unauthenticated = false;
    for (const entry of entries) {
      const result = await processEntry(api, entry, device);
      results[entry.id] = result;
      // Every remaining record would be refused for the same reason, so stop rather than running up the
      // retry count on all of them.
      if (result.status === 'auth') { unauthenticated = true; break; }
    }
    const problem = Object.values(results).find((r) => r.status === 'retry' || r.status === 'failed');
    const settled = Object.values(results).some((r) => r.status === 'synced' || r.status === 'failed' || r.status === 'duplicate');
    emit({ running: false, authRequired: unauthenticated, lastError: problem?.message ?? null,
      ...(settled ? { revision: state.revision + 1 } : {}) });
    // Delivered records no longer need their copy on the device.
    if (settled) await local.cleanup?.();
    await refresh();
    return results;
  }

  function flush() {
    inFlight ??= runOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function pullOnce() {
    if (!isOnline()) return { status: 'offline' };
    const api = await apiOrNull();
    if (!api) {
      emit({ authRequired: true });
      return { status: 'unavailable' };
    }
    emit({ authRequired: false });
    const checkpoint = await local.syncState.getCheckpoint(CHANGES_SCOPE);
    emit({ pulling: true });
    try {
      const changes = await api.get('/sync/changes', checkpoint?.cursor ? { since: checkpoint.cursor } : undefined);
      const result = await local.ingestChanges(changes);
      emit({ revision: state.revision + 1 });
      await local.cleanup?.();
      return { status: result.ok ? 'pulled' : 'partial', ...result };
    } catch (e) {
      await local.syncState.recordCheckpointError(CHANGES_SCOPE, { error: e.message, now: now() });
      if (isAuthFailure(e)) {
        emit({ authRequired: true });
        return { status: 'auth', message: e.message };
      }
      return { status: 'error', message: e.message };
    } finally {
      emit({ pulling: false });
      await refresh();
    }
  }

  return {
    store: local,
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    refresh,
    flush,

    pull() {
      pullInFlight ??= pullOnce().finally(() => {
        pullInFlight = null;
      });
      return pullInFlight;
    },

    // Saves the record locally (atomically with its outbox operation), then tries to deliver it.
    // Outcomes: 'invalid' (a local rule rejected it; nothing saved), 'offline'/'queued'/'retry' (saved on
    // the device, not yet on the server), 'synced' (server acknowledged), 'failed' (server rejected).
    // `background`: return as soon as the record is saved on the device ('queued' or 'offline') and deliver it
    // (photo and video uploads included) behind the screen, so a slow network does not hold the form open.
    async submit({ type, payload, media = [], background = false }) {
      if (captureDisabledReason) return { status: 'invalid', code: 'capture_disabled', message: captureDisabledReason };
      let saved;
      try {
        saved = await local.capture({ type, payload, media, ...(getActor() ?? {}) });
      } catch (e) {
        if (e instanceof LocalRuleError) return { status: 'invalid', code: e.code, message: e.message };
        throw e;
      }
      await refresh();
      if (background) {
        // A run already in progress may have listed the outbox before this row existed: run once more.
        flush().then((r) => (r?.[saved.outboxId] ? r : flush())).catch(() => {});
        return { status: isOnline() ? 'queued' : 'offline', background: true };
      }
      // A run already in progress may have listed the outbox before this row existed: run once more.
      let results = await flush();
      if (!results?.[saved.outboxId]) results = await flush();
      return results?.[saved.outboxId] ?? { status: isOnline() ? 'queued' : 'offline' };
    },

    // Clears every record the server refused from this device: a discardable capture is deleted with its
    // photos (store.discardRejected leaves a tombstone and an audit entry); a record kept as history stays,
    // marked rejected, and only leaves the refused list. Nothing is sent to the server.
    async clearFailed() {
      let cleared = 0;
      for (const row of state.failed) {
        let done = false;
        try {
          done = await local.discardRejected(row.operation, row.entity_id);
        } catch {
          done = false; // not discardable (kept as history), or already re-captured
        }
        if (!done) {
          await db.run(
            `UPDATE sync_outbox SET sync_status = 'completed', last_error = COALESCE(last_error, '') || ' (cleared on this device)',
               completed_at = ?, updated_at = ? WHERE id = ? AND sync_status = 'failed'`,
            [now(), now(), row.id],
          );
        }
        cleared += 1;
      }
      await refresh();
      emit({ revision: state.revision + 1 });
      return cleared;
    },

    // Puts server-rejected operations back in the queue, together with their local records.
    async retryFailed() {
      for (const row of state.failed) {
        try {
          await local.reopen(row.operation, row.entity_id);
        } catch {
          continue; // its slot was re-captured meanwhile: the old record stays rejected
        }
        await outbox.resetFailed(row.id, now());
      }
      return flush();
    },
  };
}
