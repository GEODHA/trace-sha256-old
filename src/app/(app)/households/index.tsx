import { Link } from 'expo-router';
import { label } from '@shared/schemas';
import { fmtDate, load, useLoad } from '@/lib';
import { Wait } from '@/ui';

export default function Households() {
  const { data, error } = useLoad(load.recentHouseholds, []);
  return (
    <>
      <h1>Households</h1>
      <p>
        <Link href="/households/new">+ New household</Link>
      </p>
      <section>
        <p className="muted">The 50 most recent visits.</p>
        {!data ? (
          <Wait error={error} />
        ) : (
          <ul className="list">
            {data.map((h) => (
              <li key={h.id}>
                <b>{h.address}</b> <span className={h.status === 'available' ? 'ok' : 'warn'}>{label(h.status)}</span>
                <br />
                <span className="muted">
                  {[h.bbmpCode && `BBMP ${h.bbmpCode}`, h.citizenName, h.ownerName && `owner ${h.ownerName}`].filter(Boolean).join('. ')}
                  <br />
                  {fmtDate(h.date)}, {h.routeName}, {h.linkWorkerName}
                  {h.visitCount > 1 ? `. Visit ${h.visitCount}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
