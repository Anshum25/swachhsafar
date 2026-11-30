import { useState } from 'react';
import { useResource, useSession } from '../app/session.jsx';
import { DivisionPicker, useDivision } from '../app/division.jsx';
import { navigate } from '../app/router.js';
import { DataState } from './ui.jsx';
import { SearchIcon } from './Icons.jsx';
import JourneyCard from './JourneyCard.jsx';

// Active journeys the user works on; screens (attendance, inspections, inventory) route to
// `${base}/${journeyId}` on pick. Filtered by office and station like the Journeys page: someone who sees
// several offices or stations picks one (the pickers hide themselves for someone with only one), and a search
// narrows by train number, name or supervisor.
export default function JourneyPicker({ base, title = 'Select an active journey' }) {
  const { can } = useSession();
  const division = useDivision();
  const [search, setSearch] = useState('');
  const res = useResource('/journeys', {
    state: 'active', mine: !can('journeys.read_all'), page_size: 100, division_id: division.divisionId,
  });
  const term = search.trim().toLowerCase();
  const matches = (j) => !term || `${j.train_no} ${j.train_name} ${j.supervisor_name ?? ''}`.toLowerCase().includes(term);
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[13px] font-semibold uppercase tracking-wide text-muted">{title}</h2>
        <label className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <span className="sr-only">Search journeys</span>
          <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-slate-400" />
          <input className="input h-10 rounded-full pl-10 text-sm" type="search" placeholder="Search train or supervisor"
            value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <DivisionPicker division={division} />
      </div>
      <DataState res={res} empty="No active journeys are assigned to you here.">
        {(page) => {
          const shown = page.items.filter(matches);
          if (!shown.length) return <p className="py-6 text-center text-sm text-slate-500">No active journey matches “{search}”.</p>;
          return (
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-2 xl:grid-cols-3">
              {shown.map((j) => (
                <li key={j.id}>
                  <JourneyCard j={j} onClick={() => navigate(`${base}/${j.id}`)} extra={`${j.coaches.length} coaches · ${j.staff?.filter((s) => !s.removed_at).length ?? 0} staff`} />
                </li>
              ))}
            </ul>
          );
        }}
      </DataState>
    </section>
  );
}
