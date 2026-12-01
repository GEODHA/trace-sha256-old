import { Link, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { isEditableDate, istDateString } from '@shared/schemas';
import { call, capturePhoto, fmtDate, getFix, load, mapLink, num, pct, toast, uploadPhoto, useAction, useAuth, useLoad, wardLine, type CapturedPhoto } from '@/lib';
import { Err, Photo, Wait } from '@/ui';

const QTY = [
  ['wetKg', 'Wet waste'],
  ['dryKg', 'Dry waste'],
  ['rejectKg', 'Reject waste'],
] as const;

export default function RouteEntry() {
  const { routeId = '', date: dateParam } = useLocalSearchParams<{ routeId: string; date?: string }>();
  const date = dateParam || istDateString();
  const { role, user } = useAuth();
  const editable = !!role && isEditableDate(date, role);
  const meta = useLoad(() => Promise.all([load.routes(), load.entry(routeId, date)]), [routeId, date]);
  const spots = useLoad(() => load.blackspots(date).then((all) => all.filter((s) => s.routeId === routeId)), [routeId, date]);
  const [values, setValues] = useState({ wetKg: '0', dryKg: '0', rejectKg: '0', comment: '' });
  const [adding, setAdding] = useState(false);
  const { busy, error, run } = useAction();

  const [routes, entry] = meta.data ?? [];
  const route = routes?.find((r) => r.id === routeId);
  useEffect(() => {
    if (meta.data) setValues({ wetKg: `${entry?.wetKg ?? 0}`, dryKg: `${entry?.dryKg ?? 0}`, rejectKg: `${entry?.rejectKg ?? 0}`, comment: entry?.comment ?? '' });
  }, [meta.data, entry]);

  const kg = (key: (typeof QTY)[number][0]) => Number(values[key] || 0);
  const total = kg('wetKg') + kg('dryKg') + kg('rejectKg');
  const back = <Link href={{ pathname: '/entry', params: { date } }}>← Daily entry</Link>;

  if (!meta.data) return <Wait error={meta.error} />;
  if (!route) return <p>{back}<br />This route isn’t available. It isn’t assigned to you, or it no longer exists.</p>;

  const save = () =>
    run(async () => {
      await call('SaveDailyEntry', { routeId, date, wetKg: kg('wetKg'), dryKg: kg('dryKg'), rejectKg: kg('rejectKg'), comment: values.comment });
      toast('Entry saved');
      meta.reload();
    });

  return (
    <>
      <p>{back}</p>
      <h1>{route.name}</h1>
      <p className="muted">{[fmtDate(date), wardLine(route)].filter(Boolean).join('. ')}</p>
      {!editable ? <p className="warn">This day is outside your editing window, so it’s read-only. Ask a super admin if it needs a change.</p> : null}

      <section>
        <h2>Waste collected</h2>
        <p className="muted">{entry ? `Last saved by ${entry.updatedByName}` : 'Not saved yet. Every quantity starts at 0.'}</p>
        <fieldset disabled={!editable} style={{ border: 0, padding: 0 }} className="grid">
          {QTY.map(([key, text]) => (
            <label key={key} className={key.replace('Kg', '')}>
              {text} (kg)
              <input type="number" min={0} step="any" value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
            </label>
          ))}
          <label>
            Comment (optional)
            <input maxLength={1000} value={values.comment} onChange={(e) => setValues({ ...values, comment: e.target.value })} />
          </label>
        </fieldset>
        <p className="muted">
          Total {num(total)} kg, segregated {pct(kg('wetKg') + kg('dryKg'), total)}
        </p>
        <Err>{error}</Err>
        {editable ? (
          <button className="primary" disabled={busy} onClick={save}>
            {entry ? 'Update entry' : 'Save entry'}
          </button>
        ) : null}
      </section>

      <section>
        <h2>Blackspots</h2>
        {editable && !adding ? <button onClick={() => setAdding(true)}>+ Add blackspot</button> : null}
        {adding ? (
          <NewBlackspot
            routeId={routeId}
            date={date}
            onDone={() => {
              setAdding(false);
              spots.reload();
            }}
          />
        ) : null}
        {!spots.data ? (
          <Wait error={spots.error} />
        ) : !spots.data.length ? (
          <p className="muted">No blackspots recorded on this route for this day.</p>
        ) : (
          <div className="grid">
            {spots.data.map((s) => (
              <div key={s.id}>
                <Photo path={s.photoPath} />
                <b>{s.approxQtyKg != null ? `About ${num(s.approxQtyKg)} kg` : 'Quantity not given'}</b>
                {s.comment ? <div>{s.comment}</div> : null}
                <div className="muted">
                  {new Date(s.capturedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} by {s.enteredByName}.{' '}
                  <a href={mapLink(s.location)} target="_blank" rel="noopener noreferrer">
                    Open in Maps
                  </a>
                </div>
                {editable && (role === 'super_admin' || s.enteredBy === user?.uid) ? (
                  <button
                    className="error"
                    onClick={() =>
                      window.confirm('Delete this blackspot and its photo? This cannot be undone.') &&
                      call('DeleteBlackspot', { id: s.id }).then(() => (toast('Blackspot deleted'), spots.reload()), (e: Error) => toast(e.message))
                    }
                  >
                    Delete
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

function NewBlackspot({ routeId, date, onDone }: { routeId: string; date: string; onDone: () => void }) {
  const uid = useAuth((s) => s.user!.uid);
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);
  const [qty, setQty] = useState('');
  const [comment, setComment] = useState('');
  const { busy, error, run } = useAction();
  const loc = photo?.location;

  const save = () =>
    run(async () => {
      if (!photo || !loc) throw new Error('This blackspot needs a location. Choose "Get location" and allow location access.');
      const photoPath = await uploadPhoto(uid, date, photo.blob);
      const { locationSource, capturedAt } = photo;
      await call('AddBlackspot', { routeId, date, photoPath, comment, ...loc, locationSource, capturedAt, approxQtyKg: qty ? Number(qty) : null });
      toast('Blackspot saved');
      onDone();
    });

  return (
    <form className="card grid" onSubmit={(e) => (e.preventDefault(), void save())}>
      <h3>New blackspot</h3>
      <p className="muted">Stand at the blackspot when you take the photo. Its location is recorded from your phone.</p>
      {photo ? <img className="photo" style={{ maxWidth: 240 }} src={photo.url} alt="Preview" /> : null}
      {photo ? (
        <p className={loc ? 'ok' : 'error'}>
          {loc
            ? `Located${loc.accuracyM != null ? ` within ${loc.accuracyM} m` : ''}${photo.locationSource === 'exif' ? ' (from the photo)' : ''}`
            : photo.locationError}
        </p>
      ) : null}
      <div className="row">
        <button type="button" disabled={busy} onClick={() => run(async () => setPhoto((await capturePhoto()) ?? photo))}>
          {photo ? 'Retake' : 'Take photo'}
        </button>
        {photo ? (
          <button type="button" disabled={busy} onClick={() => run(async () => setPhoto({ ...photo, location: await getFix(), locationSource: 'device' }))}>
            {loc ? 'Update location' : 'Get location'}
          </button>
        ) : null}
      </div>
      <label>
        Approx. quantity in kg (optional)
        <input type="number" min={0} step="any" value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <label>
        Comment (optional)
        <input maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      <Err>{error}</Err>
      <div className="row">
        <button className="primary" disabled={!photo || busy}>
          Save blackspot
        </button>
        <button type="button" onClick={onDone} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
