// The security policy engine: the single place that decides whether an action may run now. Screens ask
// `decide(action, ctx)`; they never test GPS/VPN/session conditions themselves.
//
// Actions: 'app' (opening the app), 'location' (inspection, feedback: location-dependent), 'attendance'.
// Result: { allowed, blockers: [code], warnings: [code] }. The server re-checks what it can (docs/SECURITY.md).

export const LOCATION_ACTIONS = new Set(['location', 'attendance']);

// Location switched off on the phone, or the app not allowed to use it. Wherever GPS is enforced these
// close the whole app (not only the capture forms) until location is back on -- whatever gps_block_app
// says. The softer location problems (no fix yet, inaccurate, stale) still close the app only when the
// division sets gps_block_app; the capture forms refuse them on their own.
export const LOCATION_OFF_BLOCKS = new Set(['gps_disabled', 'location_denied']);
// Checked in the background and stored with the record (security.warnings, and the server's risk flags),
// never shown and never in the way: a fix that is less precise than the division's limit still has
// coordinates (its accuracy is stored with them).
export const SILENT_LOCATION = new Set(['location_inaccurate']);

export function decide(action, { policy, location, network, session, platform = 'web' }) {
  const blockers = [];
  const warnings = [];
  if (session?.offlineExpired) blockers.push('offline_session_expired');
  const forAction = LOCATION_ACTIONS.has(action) || (action === 'app' && policy.gps_block_app);
  if ((forAction || action === 'app') && policy.gps_enforced) {
    const loc = location.evaluate();
    if (!loc.ok && SILENT_LOCATION.has(loc.code)) {
      if (forAction) warnings.push(loc.code);
    } else if (!loc.ok && (forAction || LOCATION_OFF_BLOCKS.has(loc.code))) blockers.push(loc.code);
    if (forAction && location.getState().suspicious) warnings.push('location_suspicious_jump');
  }
  if (LOCATION_ACTIONS.has(action) && policy.vpn_policy !== 'off') {
    if (network.vpn === true) {
      (policy.vpn_policy === 'block' ? blockers : warnings).push('vpn_detected');
    } else if (network.vpn == null && network.check === 'not_configured') {
      // Online, but the server has no VPN detection configured: nothing to enforce against. Warn only.
      warnings.push('vpn_check_not_configured');
    } else if (network.vpn == null || network.check === 'unavailable') {
      // Status unknown (a browser offline, or the check could not run): offline-first capture must keep
      // working, so this is recorded with the capture (vpn: null, vpn_check) and flagged, not blocked.
      // Only a VPN that is actually detected blocks.
      warnings.push('vpn_unknown');
    }
  }
  return { allowed: blockers.length === 0, blockers, warnings };
}

// Capture evidence sent with attendance and inspection records (CaptureSecurity on the server).
export function evidence({ location, network, platform, appVersion, liveness = 'not_required', faceModel = null, decision }) {
  const fix = location.getState().fix;
  return {
    gps_timestamp: fix ? new Date(fix.timestamp).toISOString() : undefined,
    security: {
      app_version: appVersion, platform, location_source: fix?.source ?? 'unknown', mock_location: fix?.mocked ?? null,
      vpn: network.vpn, vpn_check: network.check, liveness, face_model_version: faceModel,
      policy_result: decision?.warnings?.length ? 'warned' : 'allowed', warnings: (decision?.warnings ?? []).slice(0, 10),
    },
  };
}
