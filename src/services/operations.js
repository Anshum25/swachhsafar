import { answersPayload } from '../utils/answers.js';
import { sha256Hex, validateMedia } from '../database/mediaStore.js';

// Online-only actions of the operational modules, on the existing FastAPI endpoints.
//
// Captures that the sync protocol supports (POST /sync/batch: attendance, inspection, passenger start,
// railway feedback, complaint, inventory) go through operationsQueue.submit and work offline. Everything
// here needs the server: a server-assigned identifier, a record version check, an external
// verification (PNR/OTP) or a state change /sync/batch has no operation for. `api` is the local-first
// API, which refuses these writes offline with `offline_action` and changes nothing locally until the
// server confirms. ONLINE_ONLY gives the reason the screens show while offline.
export const ONLINE_ONLY = {
  journey: 'Journeys get their identifiers and versions from the server, so they can only be changed online.',
  staff: 'Staff allocation is checked by the server against other journeys, so it needs a connection.',
  review: 'Verification is recorded by the server, so it needs a connection.',
  pnr: 'PNR and OTP verification are checked by the server against external services.',
  feedback: 'This feedback step is recorded by the server, so it needs a connection.',
  complaint: 'Complaint status changes are recorded by the server, so they need a connection.',
};

export const isVersionConflict = (e) => e?.status === 409 && e?.code === 'version_conflict';

const review = (status, remarks) => ({ status, remarks: remarks?.trim() || null });

export function createOperations(api) {
  return {
    journeys: {
      create: (body) => api.post('/journeys', body),
      update: (j, changes) => api.patch(`/journeys/${j.id}`, { version: j.version, ...changes }),
      // backend CoachIn: { code, classification }; order is the list order
      setCoaches: (j, coaches) => api.patch(`/journeys/${j.id}`, {
        version: j.version, coaches: coaches.map(({ code, classification }) => ({ code, classification })),
      }),
      cancel: (j, reason) => api.post(`/journeys/${j.id}/cancel`, { version: j.version, reason }),
      assignSupervisor: (j, supervisorId) => api.post(`/journeys/${j.id}/supervisor`, { version: j.version, supervisor_id: supervisorId }),
      addStaff: (j, userIds) => api.post(`/staff-allocation/${j.id}`, { user_ids: userIds }),
      removeStaff: (j, userId) => api.del(`/staff-allocation/${j.id}/${userId}`),
    },
    attendance: {
      review: (id, status, remarks) => api.post(`/attendance/${id}/review`, review(status, remarks)),
      // Re-read the train's timetable as the attendance screen opens, so a route changed under the crew is
      // noticed before they capture against the old one. The server throttles the read and answers
      // `checked: false` rather than failing, so this never has to be guarded by the caller.
      refreshRoute: (journeyId) => api.post(`/attendance/journeys/${journeyId}/route-refresh`),
      // attendance.delete (Super Admin by default): the record is removed and its stage opens again (online only).
      delete: (id) => api.del(`/attendance/${id}`),
    },
    inspections: {
      review: (id, status, remarks) => api.post(`/inspections/${id}/review`, review(status, remarks)),
      // inspections.delete: the record is removed and its slot opens again (online only).
      delete: (id) => api.del(`/inspections/${id}`),
    },
    passengerFeedback: {
      // Checks a PNR against the coach picked before anything is saved or any OTP is sent.
      checkPnr: ({ journeyId, coachCode, journeyDay, pnr }) => api.post('/feedback/passenger/check-pnr', {
        journey_id: journeyId, coach_code: coachCode, journey_day: journeyDay, pnr,
      }),
      verifyPnr: (id) => api.post(`/feedback/passenger/${id}/verify-pnr`),
      // "Check now": the PNRs not confirmed yet, of one journey or (Super Admin) of all. The server checks ten a call,
      // so it is asked until none remain, the PNR service stops answering or nothing moves. `onProgress(sum)`.
      recheckPnrs: async (journeyId = null, onProgress = () => {}) => {
        const sum = { checked: 0, valid: 0, invalid: 0, remaining: Infinity, stopped: null };
        for (;;) {
          const r = await api.post('/feedback/passenger/recheck-pnrs', { journey_id: journeyId });
          const moved = r.remaining < sum.remaining;
          for (const k of ['checked', 'valid', 'invalid']) sum[k] += r[k];
          sum.remaining = r.remaining;
          sum.stopped = r.stopped;
          onProgress({ ...sum });
          if (!r.remaining || r.stopped || !moved) return sum;
        }
      },
      // `mobile`: the passenger's number as confirmed in the resend dialog; a different one replaces the
      // record's (the server never returns the full number).
      sendOtp: (id, mobile = null) => api.post(`/feedback/passenger/${id}/send-otp`, mobile ? { mobile } : undefined),
      verifyOtp: (id, code) => api.post(`/feedback/passenger/${id}/verify-otp`, { code }),
      // `otp`: the passenger's code, entered after the questions; checked by the server before the answers are kept.
      // `agree`: "Agree without OTP" (division policy): `otp` is then any code the staff member typed, kept as
      // temp_otp and not checked.
      complete: (id, ratings, comments, voiceMediaId = null, otp = null, agree = false) => api.post(`/feedback/passenger/${id}/complete`, {
        ratings: answersPayload(ratings), comments: comments?.trim() || null,
        ...(voiceMediaId ? { voice_media_id: voiceMediaId } : {}),
        ...(otp ? { otp } : {}),
        ...(agree ? { agree_without_otp: true } : {}),
      }),
      void: (id, reason) => api.post(`/feedback/passenger/${id}/void`, { reason: reason.trim() }),
    },
    railwayFeedback: {
      review: (id, status, remarks) => api.post(`/feedback/railway/${id}/review`, review(status, remarks)),
    },
    // Direct upload (POST /media + PUT content, the protocol operationsQueue uses) for media that belongs to
    // an online-only step. `value`: a Capture.jsx video/voice value. Returns the media id once uploaded.
    media: {
      async upload({ value, kind, divisionId, journeyId = null }) {
        const id = crypto.randomUUID();
        validateMedia({ kind, mimeType: value.mimeType, size: value.size });
        const bytes = new Uint8Array(await value.blob.arrayBuffer());
        await api.post('/media', {
          id, division_id: divisionId, kind, content_type: value.mimeType, size_bytes: bytes.byteLength, sha256: await sha256Hex(bytes),
          ...(journeyId ? { journey_id: journeyId } : {}),
        });
        await api.putRaw(`/media/${id}/content`, bytes, value.mimeType);
        return id;
      },
    },
    complaints: {
      transition: (id, { to, remarks, departmentId, forwardTo }) => api.post(`/complaints/${id}/transition`, {
        to_status: to, remarks: remarks?.trim() || null, department_id: departmentId || null, forward_to_user_id: forwardTo || null,
      }),
    },
  };
}
