import { Link, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { label, type RouteDoc, type StaffDoc, type VehicleDoc } from '@shared/schemas';
import { call, load, toast, useAction, useLoad } from '@/lib';
import { Err, Wait } from '@/ui';

export default function RouteEditor() {
  const { id = 'new' } = useLocalSearchParams<{ id: string }>();
  const { data, error } = useLoad(() => Promise.all([load.routes(), load.staff(), load.vehicles(), load.generatorTypes()]), []);
  if (!data) return <Wait error={error} />;
  const route = data[0].find((r) => r.id === id);
  if (id !== 'new' && !route) return <p>This route no longer exists.</p>;
  return <RouteForm key={id} route={route} staff={data[1]} vehicles={data[2]} types={data[3]} />;
}

const TEXT = { name: 'Route name', zone: 'Zone (optional)', wardNumber: 'Ward number (optional)', wardName: 'Ward name (optional)' };

function RouteForm({ route, staff, vehicles, types }: { route?: RouteDoc; staff: StaffDoc[]; vehicles: VehicleDoc[]; types: string[] }) {
  const [r, setR] = useState<Omit<RouteDoc, 'id' | 'supervisorName'>>(route ?? { name: '', vehicleIds: [], linkWorkers: [], generators: {}, active: true });
  const [workers, setWorkers] = useState(r.linkWorkers.join('\n'));
  const [search, setSearch] = useState('');
  const { busy, error, run } = useAction();
  const set = (patch: Partial<typeof r>) => setR({ ...r, ...patch });
  // Counts for types later removed from the list stay editable, so saving never drops data silently.
  const typeList = [...new Set([...types, ...Object.keys(r.generators)])];
  const needle = search.replace(/\s+/g, '').toUpperCase();

  const save = () =>
    run(async () => {
      const generators = Object.fromEntries(Object.entries(r.generators).filter(([, n]) => n > 0));
      await call('UpsertRoute', { ...r, id: route?.id, supervisorUid: r.supervisorUid || null, linkWorkers: workers.split('\n').filter((w) => w.trim()), generators });
      toast(route ? 'Route saved' : 'Route created');
      router.replace({ pathname: '/setup', params: { tab: 'routes' } });
    });

  return (
    <form onSubmit={(e) => (e.preventDefault(), void save())}>
      <p>
        <Link href="/setup">← Setup</Link>
      </p>
      <h1>{route ? route.name : 'New route'}</h1>
      <section className="grid">
        {(Object.keys(TEXT) as (keyof typeof TEXT)[]).map((k) => (
          <label key={k}>
            {TEXT[k]}
            <input required={k === 'name'} value={r[k] ?? ''} onChange={(e) => set({ [k]: e.target.value })} />
          </label>
        ))}
        <label>
          Supervisor
          <select value={r.supervisorUid ?? ''} onChange={(e) => set({ supervisorUid: e.target.value })}>
            <option value="">None</option>
            {staff
              .filter((s) => s.active && s.role !== 'viewer')
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}, {label(s.role)}, {s.email}
                </option>
              ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={r.active} onChange={(e) => set({ active: e.target.checked })} />
          Active (inactive routes are hidden from supervisors but stay in reports)
        </label>
      </section>

      <section>
        <h2>Vehicles</h2>
        <p className="muted">{r.vehicleIds.length} selected. Drivers are set under Setup, Vehicles.</p>
        <input placeholder="Search vehicle number" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="grid">
          {vehicles
            .filter((v) => (v.active || r.vehicleIds.includes(v.id)) && v.id.includes(needle))
            .map((v) => (
              <label key={v.id} className="check">
                <input
                  type="checkbox"
                  checked={r.vehicleIds.includes(v.id)}
                  onChange={(e) => set({ vehicleIds: e.target.checked ? [...r.vehicleIds, v.id] : r.vehicleIds.filter((x) => x !== v.id) })}
                />
                {v.number} {v.driverName ? <span className="muted">{v.driverName}</span> : null}
              </label>
            ))}
        </div>
      </section>

      <section>
        <h2>Link workers and community mobilisers</h2>
        <label>
          One name per line. Supervisors pick from this list on the household form.
          <textarea rows={5} value={workers} onChange={(e) => setWorkers(e.target.value)} />
        </label>
      </section>

      <section>
        <h2>Waste generators served</h2>
        <div className="grid">
          {typeList.map((t) => (
            <label key={t}>
              {t}
              <input type="number" min={0} step={1} value={r.generators[t] ?? ''} placeholder="0" onChange={(e) => set({ generators: { ...r.generators, [t]: Number(e.target.value) } })} />
            </label>
          ))}
        </div>
      </section>

      <Err>{error}</Err>
      <button className="primary" disabled={busy}>
        {route ? 'Save route' : 'Create route'}
      </button>
    </form>
  );
}
