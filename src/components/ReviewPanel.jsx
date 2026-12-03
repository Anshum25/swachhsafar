// The approval line of a server record (attendance, inspection, railway feedback). Nobody verifies or rejects
// these any more: the server approves each one on arrival (backend services/attendance, inspections, feedback;
// migration 0042 approved the ones that were waiting), so this only says where the record stands. A review
// made before that (a rejection, say) is still shown, with its remarks.
import { Badge, STATE_TONE, label } from './ui.jsx';

export default function ReviewPanel({ record }) {
  if (record.sync_status === 'pending') {
    return <p className="text-sm text-slate-500">Approved automatically once this record reaches the server.</p>;
  }
  const status = record.verification_status;
  const text = status === 'verified' ? 'Approved' : status ? label(status) : 'Not known offline';
  return (
    <p className="text-sm">
      Status: <Badge tone={STATE_TONE[status] ?? 'slate'}>{text}</Badge>
      {record.review_remarks && <span className="ml-2 text-slate-600">{record.review_remarks}</span>}
    </p>
  );
}
