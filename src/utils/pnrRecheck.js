// What "Check now" found, as [toast tone, text]. `r`: operations.passengerFeedback.recheckPnrs.
export function recheckMessage({ checked, valid, invalid, remaining, stopped }) {
  const found = [valid && `${valid} valid`, invalid && `${invalid} not valid`].filter(Boolean).join(', ');
  if (stopped) return ['error', `${checked ? `${checked} checked (${found}). ` : ''}The PNR service is not answering: ${remaining} still to check. Try again later.`];
  if (!checked) return ['info', 'No PNR to check now. One checked in the last 10 minutes is not asked again yet.'];
  return ['success', `${checked} PNR${checked === 1 ? '' : 's'} checked: ${found}.`];
}
