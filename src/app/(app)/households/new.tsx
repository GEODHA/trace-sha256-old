import { Link } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HOUSEHOLD_STATUSES, label, type GeoPoint, type HouseholdStatus } from '@shared/schemas';
import { call, getFix, load, reverseGeocode, toast, useAction, useLoad } from '@/lib';
import { Err, Wait } from '@/ui';

const PEOPLE = [
  ['ownerName', 'Building owner name'],
  ['ownerMobile', 'Building owner mobile'],
  ['citizenName', 'Citizen name'],
  ['citizenMobile', 'Citizen mobile'],
] as const;
const EMPTY = { bbmpCode: '', status: 'available' as HouseholdStatus, address: '', ownerName: '', ownerMobile: '', citizenName: '', citizenMobile: '' };

export default function NewHousehold() {
  const { data, error: loadError } = useLoad(() => Promise.all([load.routes(), load.vehicles()]), []);
  // Route, link worker and auto usually stay the same door to door, so they survive a save.
  const [team, setTeam] = useState({ routeId: '', linkWorkerName: '', vehicleId: '' });
  const [form, setForm] = useState(EMPTY);
  const [fix, setFix] = useState<GeoPoint | null>(null);
  const addressTouched = useRef(false);
  const locator = useAction();
  const { busy, error, run } = useAction();

  const locate = useCallback(
    () =>
      locator.run(async () => {
        const next = await getFix();
        setFix(next);
        const street = addressTouched.current ? null : await reverseGeocode(next.lat, next.lng);
        if (street && !addressTouched.current) setForm((f) => ({ ...f, address: street }));
      }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => void locate(), [locate]);

  if (!data) return <Wait error={loadError} />;
  const routes = data[0].filter((r) => r.active);
  if (!routes.length) return <p>No routes assigned. Ask your super admin to assign you a route first.</p>;

  // Fill the obvious choice when there is only one.
  const routeId = team.routeId || (routes.length === 1 ? routes[0]!.id : '');
  const route = routes.find((r) => r.id === routeId);
  const vehicleId = team.vehicleId || (route?.vehicleIds.length === 1 ? route.vehicleIds[0]! : '');
  const onRoute = (id: string) => !!route?.vehicleIds.includes(id);
  const vehicles = data[1].filter((v) => v.active).sort((a, b) => Number(onRoute(b.id)) - Number(onRoute(a.id)));
  const set = (key: keyof typeof EMPTY, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = () =>
    run(async () => {
      if (!fix) throw new Error('A location is needed. Choose "Get location" and allow location access.');
      const result = await call<{ isRevisit: boolean; visitCount: number }>('SaveHousehold', { ...form, ...team, routeId, vehicleId, ...fix });
      toast(result.isRevisit ? `Updated existing household (visit ${result.visitCount})` : 'Household saved');
      setForm(EMPTY);
      setFix(null);
      addressTouched.current = false;
      void locate();
    });

  return (
    <form onSubmit={(e) => (e.preventDefault(), void save())}>
      <p>
        <Link href="/households">← Households</Link>
      </p>
      <h1>New household</h1>
      <p className="muted">Saving keeps the route, link worker and auto for the next door.</p>
      <section className="grid">
        <label>
          Route
          <select required value={routeId} onChange={(e) => setTeam({ ...team, routeId: e.target.value })}>
            <option value="">Choose</option>
            {routes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Link worker / community mobiliser
          <input list="workers" required value={team.linkWorkerName} onChange={(e) => setTeam({ ...team, linkWorkerName: e.target.value })} />
          <datalist id="workers">{route?.linkWorkers.map((n) => <option key={n} value={n} />)}</datalist>
        </label>
        <label>
          Auto number
          <select required value={vehicleId} onChange={(e) => setTeam({ ...team, vehicleId: e.target.value })}>
            <option value="">Choose</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {[v.number, onRoute(v.id) && 'on this route', v.driverName].filter(Boolean).join(', ')}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="grid">
        <label>
          BBMP code with marking number (optional)
          <input value={form.bbmpCode} onChange={(e) => set('bbmpCode', e.target.value.toUpperCase())} />
          <small className="muted">If this code was recorded before, saving updates that household instead of adding a new one.</small>
        </label>
        <label>
          Household status
          <select value={form.status} onChange={(e) => set('status', e.target.value)}>
            {HOUSEHOLD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        {PEOPLE.map(([key, text]) => (
          <label key={key}>
            {text}
            {form.status === 'available' ? '' : ' (optional)'}
            <input
              required={form.status === 'available'}
              inputMode={key.endsWith('Mobile') ? 'tel' : 'text'}
              pattern={key.endsWith('Mobile') ? '[6-9][0-9]{9}' : undefined}
              autoComplete="off"
              value={form[key]}
              onChange={(e) => set(key, e.target.value)}
            />
          </label>
        ))}
      </section>

      <section className="grid">
        <p className={fix ? 'ok' : 'error'}>
          {fix
            ? `Location captured${fix.accuracyM != null ? `, accurate to ${fix.accuracyM} m` : ''}`
            : locator.busy
              ? 'Getting your location…'
              : locator.error || 'No location yet'}{' '}
          <button type="button" disabled={locator.busy} onClick={locate}>
            {fix ? 'Refresh' : 'Get location'}
          </button>
        </p>
        <label>
          Site number with address
          <textarea
            required
            placeholder="#1234/4th Main, 1st Cross, Balaji Layout, Hongasandra"
            value={form.address}
            onChange={(e) => {
              addressTouched.current = true;
              set('address', e.target.value);
            }}
          />
          <small className="muted">The street fills in from your location when available. Add the site number at the start.</small>
        </label>
      </section>
      <Err>{error}</Err>
      <button className="primary" disabled={busy}>
        Save household
      </button>
    </form>
  );
}
