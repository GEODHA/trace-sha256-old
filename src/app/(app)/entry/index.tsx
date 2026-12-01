import { Link, router, useLocalSearchParams } from 'expo-router';
import { SUPERVISOR_EDIT_DAYS, addDays, istDateString } from '@shared/schemas';
import { fmtDate, load, useAuth, useLoad, wardLine } from '@/lib';
import { Wait } from '@/ui';

export default function EntryHome() {
  const role = useAuth((s) => s.role);
  const today = istDateString();
  const min = role === 'supervisor' ? addDays(today, -SUPERVISOR_EDIT_DAYS) : undefined;
  const params = useLocalSearchParams<{ date?: string }>();
  const date = params.date && params.date <= today && (!min || params.date >= min) ? params.date : today;
  const { data, error } = useLoad(() => Promise.all([load.routes(), load.entries(date), load.blackspots(date)]), [date]);
  const [routes, entries, spots] = data ?? [[], [], []];
  const active = routes.filter((r) => r.active);

  return (
    <>
      <h1>Daily entry</h1>
      <label style={{ maxWidth: 240 }}>
        Day
        <input type="date" value={date} min={min} max={today} onChange={(e) => e.target.value && router.setParams({ date: e.target.value })} />
      </label>
      <section>
        {!data ? (
          <Wait error={error} />
        ) : !active.length ? (
          <p className="muted">
            {role === 'super_admin' ? 'Create a route under Setup to start entering data.' : 'No routes are assigned to you. Ask your super admin to assign one.'}
          </p>
        ) : (
          <>
            <p className="muted">
              {active.filter((r) => entries.some((e) => e.routeId === r.id)).length} of {active.length} routes entered for {fmtDate(date)}.
            </p>
            <ul className="list">
              {active.map((r) => {
                const e = entries.find((x) => x.routeId === r.id);
                const n = spots.filter((s) => s.routeId === r.id).length;
                return (
                  <li key={r.id}>
                    <Link href={{ pathname: '/entry/[routeId]', params: { routeId: r.id, date } }}>
                      <b>{r.name}</b>
                    </Link>{' '}
                    <span className="muted">{[wardLine(r), n && `${n} blackspot${n === 1 ? '' : 's'}`].filter(Boolean).join('. ')}</span>
                    <br />
                    {e ? (
                      <span className="ok">
                        Entered: wet {e.wetKg}, dry {e.dryKg}, reject {e.rejectKg} kg
                      </span>
                    ) : (
                      <span className="warn">Pending</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>
    </>
  );
}
