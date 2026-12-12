// A train's own feedback question banks (Train Master → train → Question bank). A train with its own bank (a Vande
// Bharat, say) is asked its questions on its journeys, both directions; every other train keeps asking its station's
// bank. These banks are made and changed here only: the Question Banks page and station assignment never touch them.
//   GET    /trains/{id}/question-banks             the train's own banks in use
//   PUT    /trains/{id}/question-banks/{audience}  give it one, or edit the one it has
//   DELETE /trains/{id}/question-banks/{audience}  back to the station's bank (kept for the feedback given)
import { useState } from 'react';
import { useResource, useSession } from '../../../app/session.jsx';
import { Badge, DataState, Dialog, ErrorNote, Field, Select, SubmitBar } from '../../../components/ui.jsx';
import { BankForm, BankQuestions } from './QuestionBanks.jsx';
import { ConfirmDialog, OfflineWriteNote, useMasterAccess, useSave } from './common.jsx';

const AUDIENCES = [
  { value: 'passenger', label: 'Passenger feedback', station: "the station's passenger bank" },
  { value: 'railway', label: 'Railway official feedback', station: "the station's railway bank (or the passenger questions)" },
];

// Where a new own bank starts: empty, or a copy of a bank this train could use now (its station's or a default one).
function StartForm({ audience, banks, onClose, onPick }) {
  const choices = banks.filter((b) => b.audience === audience.value || audience.value === 'railway');
  const [from, setFrom] = useState('');
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onPick(choices.find((b) => b.id === from) ?? null); }}>
      <p className="text-sm text-slate-600">Start this train&apos;s own {audience.label.toLowerCase()} bank from:</p>
      <Field label="Start from" hint="A copy: later changes to that bank do not reach this train, and the other way round.">
        <Select value={from} onChange={setFrom} aria-label="Start from" options={[
          { value: '', label: 'An empty bank' },
          ...choices.map((b) => ({ value: b.id, label: `Copy of ${b.name}${b.division_id ? '' : ' (default)'}${b.is_active ? '' : ' · inactive'}` })),
        ]} />
      </Field>
      <SubmitBar label="Next" onCancel={onClose} />
    </form>
  );
}

export default function TrainQuestionBanks({ train }) {
  const { api } = useSession();
  const access = useMasterAccess('questionBanks', train.division_id);
  const res = useResource(`/trains/${train.id}/question-banks`);
  const station = useResource('/feedback/question-banks', { division_id: train.division_id });
  const defaults = useResource('/feedback/question-banks');
  const banks = [...(station.data ?? []), ...(defaults.data ?? [])];
  const [view, setView] = useState(null);
  const [starting, setStarting] = useState(null); // audience
  const [form, setForm] = useState(null); // { audience, source } (edit) | { audience, start } (new)
  const [removing, setRemoving] = useState(null); // { audience, bank }
  const remove = useSave(() => { setRemoving(null); res.reload(); });
  const path = (a) => `/trains/${train.id}/question-banks/${a}`;

  return (
    <div className="space-y-3">
      <OfflineWriteNote access={access} />
      <p className="text-sm text-slate-600">
        Feedback on {train.train_no}&apos;s journeys (both directions) asks this train&apos;s own bank when it has one, else the
        station&apos;s. Only this train changes: the station&apos;s bank and other trains stay as they are.
      </p>
      {/* no own bank is not "empty": the train asks the station's bank, shown on each line */}
      <DataState res={res} isEmpty={() => false}>
        {(own) => (
          <ul className="space-y-2">
            {AUDIENCES.map((a) => {
              const bank = own.find((b) => b.audience === a.value);
              return (
                <li key={a.value} className="rounded-2xl p-3 ring-1 ring-slate-200" data-testid={`train-bank-${a.value}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold">{a.label}</p>
                      {bank ? (
                        <p className="text-sm"><Badge tone="green">Own bank</Badge> {bank.name} · {bank.questions.length} question{bank.questions.length === 1 ? '' : 's'}</p>
                      ) : (
                        <p className="text-sm text-slate-500">Uses {a.station}.</p>
                      )}
                    </div>
                    <span className="flex flex-wrap gap-3 text-sm">
                      {bank && <button type="button" className="btn-link" onClick={() => setView(bank)}>View</button>}
                      {bank && access.canEdit && <button type="button" className="btn-link" onClick={() => setForm({ audience: a.value, source: bank })}>Edit</button>}
                      {bank && access.canEdit && (
                        <button type="button" className="btn-link text-red-600" onClick={() => setRemoving({ audience: a, bank })}>Use station&apos;s bank</button>
                      )}
                      {!bank && access.canEdit && (
                        <button type="button" className="btn-link" onClick={() => setStarting(a)}>Give this train its own bank</button>
                      )}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </DataState>

      <Dialog open={!!view} title={view?.name ?? ''} onClose={() => setView(null)} wide>{view && <BankQuestions bank={view} />}</Dialog>
      <Dialog open={!!starting} title={`Train ${train.train_no}: own question bank`} onClose={() => setStarting(null)}>
        {starting && <StartForm audience={starting} banks={banks} onClose={() => setStarting(null)}
          onPick={(start) => { setForm({ audience: starting.value, start }); setStarting(null); }} />}
      </Dialog>
      <Dialog open={!!form} title={form?.source ? `Edit ${train.train_no}'s question bank` : `Train ${train.train_no}: new question bank`}
        onClose={() => setForm(null)} wide>
        {form && (
          <BankForm source={form.source ?? null} start={form.start ?? null} audience={form.audience} divisionId={train.division_id}
            submit={(body) => api.put(path(form.audience), body)}
            savedMessage={form.source ? 'Question bank saved.' : `Train ${train.train_no} now asks its own questions.`}
            onClose={() => setForm(null)} onSaved={() => { setForm(null); res.reload(); }} />
        )}
      </Dialog>
      <ConfirmDialog open={!!removing} busy={remove.busy} error={remove.error}
        onClose={() => { setRemoving(null); remove.setError(null); }}
        title="Use the station's bank" confirmLabel="Use station's bank"
        message={removing ? `Train ${train.train_no} stops asking "${removing.bank.name}" and asks ${removing.audience.station} again. Feedback already given keeps its answers.` : ''}
        onConfirm={() => remove.run(() => api.del(path(removing.audience.value)), `Train ${train.train_no} asks the station's questions again.`)} />
      <ErrorNote error={station.error} />
    </div>
  );
}
