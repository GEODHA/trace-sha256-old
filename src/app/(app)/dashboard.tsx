import { useState, type ReactNode } from 'react';
import { HOUSEHOLD_STATUSES, addDays, istDateString, label, type DailyEntryDoc } from '@shared/schemas';
import { downloadCsv, fmtDate, load, mapLink, num, pct, useLoad } from '@/lib';
import { MAP_COLORS, MapView, Photo, Wait, type MapPoint } from '@/ui';

const MAX_DAYS = 92;
const sum = (list: DailyEntryDoc[]) =>
  list.reduce((t, e) => ({ wet: t.wet + e.wetKg, dry: t.dry + e.dryKg, reject: t.reject + e.rejectKg, all: t.all + e.wetKg + e.dryKg + e.rejectKg }), {
    wet: 0,
    dry: 0,
    reject: 0,
    all: 0,
  });

function Table({ head, rows, foot }: { head: string[]; rows: ReactNode[][]; foot?: ReactNode[] }) {
  const tr = (row: ReactNode[], i = 0) => <tr key={i}>{row.map((c, j) => <td key={j}>{c}</td>)}</tr>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
        </thead>
        <tbody>{rows.map(tr)}</tbody>
        {foot ? <tfoot>{tr(foot)}</tfoot> : null}
      </table>
    </div>
  );
}

export default function Dashboard() {
  const today = istDateString();
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [routeId, setRouteId] = useState('');
  const [layers, setLayers] = useState({ blackspots: true, households: true });
  const q = useLoad(() => Promise.all([load.routes(), load.entries(from, to), load.blackspots(from, to), load.households(from, to)]), [from, to]);

  if (!q.data) return <Wait error={q.error} />;

  const pick = <T extends { routeId: string }>(list: T[]) => list.filter((x) => !routeId || x.routeId === routeId);
  const [allRoutes, entries, spots, homes] = [q.data[0], pick(q.data[1]), pick(q.data[2]), pick(q.data[3])];
  const points: MapPoint[] = [
    ...(layers.blackspots ? spots : []).map((s) => ({
      ...s.location,
      color: MAP_COLORS.blackspot,
      popup: ['Blackspot', `${s.routeName}, ${fmtDate(s.date)}`, s.approxQtyKg != null && `About ${s.approxQtyKg} kg`, s.comment].filter(Boolean).join('\n'),
    })),
    ...(layers.households ? homes : []).map((h) => ({
      ...h.location,
      color: MAP_COLORS[h.status],
      popup: [`${label(h.status)}${h.bbmpCode ? `, ${h.bbmpCode}` : ''}`, h.address, `${h.routeName}, ${h.linkWorkerName}`].join('\n'),
    })),
  ];
  const days: string[] = [];
  for (let d = from; d <= to && days.length < MAX_DAYS; d = addDays(d, 1)) days.push(d);
  const routes = allRoutes.filter((r) => !routeId || r.id === routeId);
  const active = routes.filter((r) => r.active);
  const has = new Set(entries.map((e) => `${e.routeId}_${e.date}`));
  const missing = [...days].reverse().map((d) => [d, active.filter((r) => !has.has(`${r.id}_${d}`)).map((r) => r.name)] as const);
  const missingCount = missing.reduce((n, [, m]) => n + m.length, 0);
  const t = sum(entries);
  const workers = Object.entries(Object.groupBy(homes, (h) => h.linkWorkerName)).sort((a, b) => b[1]!.length - a[1]!.length);
  const csv = (name: string, head: string[], rows: unknown[][]) => () => downloadCsv(`${name}_${from}_${to}.csv`, head, rows);

  return (
    <>
      <h1>Dashboard</h1>
      <section className="row">
        <label>
          From
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
        <label>
          Route
          <select value={routeId} onChange={(e) => setRouteId(e.target.value)}>
            <option value="">All routes</option>
            {allRoutes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        {days.length === MAX_DAYS && addDays(from, MAX_DAYS) <= to ? (
          <p className="warn">Missing-entry checks cover the first {MAX_DAYS} days only. Pick a shorter range to see all of them.</p>
        ) : null}
      </section>

      <section className="grid">
        <div>
          Collected<h2>{num(t.all)} kg</h2>
        </div>
        {(['wet', 'dry', 'reject'] as const).map((k) => (
          <div key={k} className={k}>
            {label(k)}
            <h2>{num(t[k])} kg</h2>
            {pct(t[k], t.all)}
          </div>
        ))}
        <div>
          Entries saved<h2>{entries.length}</h2>
          <span className={missingCount ? 'warn' : 'muted'}>{missingCount ? `${missingCount} missing` : 'None missing'}</span>
        </div>
        <div>
          Blackspots<h2>{spots.length}</h2>
        </div>
        <div>
          Households visited<h2>{homes.length}</h2>
          {HOUSEHOLD_STATUSES.map((s) => `${homes.filter((h) => h.status === s).length} ${s}`).join(', ')}
        </div>
      </section>
      {t.all ? (
        <>
          <div className="bar">
            {(['wet', 'dry', 'reject'] as const).map((k) => (
              <div key={k} style={{ flex: t[k], background: `var(--${k})` }} />
            ))}
          </div>
          <p className="muted">{pct(t.wet + t.dry, t.all)} of collected waste was segregated into wet and dry.</p>
        </>
      ) : null}

      <section>
        <h2>By route</h2>
        <button
          disabled={!entries.length}
          onClick={csv(
            'daily-entries',
            ['Date', 'Route', 'Wet (kg)', 'Dry (kg)', 'Reject (kg)', 'Total (kg)', 'Comment', 'Saved by'],
            [...entries]
              .sort((a, b) => a.date.localeCompare(b.date) || a.routeName.localeCompare(b.routeName))
              .map((e) => [e.date, e.routeName, e.wetKg, e.dryKg, e.rejectKg, Math.round((e.wetKg + e.dryKg + e.rejectKg) * 10) / 10, e.comment, e.updatedByName]),
          )}
        >
          Export CSV
        </button>
        <Table
          head={['Route', 'Supervisor', 'Days', 'Wet (kg)', 'Dry (kg)', 'Reject (kg)', 'Total (kg)', 'Segregated', 'Blackspots']}
          rows={routes
            .filter((r) => r.active || entries.some((e) => e.routeId === r.id))
            .map((r) => {
              const list = entries.filter((e) => e.routeId === r.id);
              const s = sum(list);
              return [r.name, r.supervisorName ?? '-', `${list.length}/${days.length}`, num(s.wet), num(s.dry), num(s.reject), num(s.all), pct(s.wet + s.dry, s.all), spots.filter((x) => x.routeId === r.id).length];
            })}
          foot={['All routes', '', entries.length, num(t.wet), num(t.dry), num(t.reject), num(t.all), pct(t.wet + t.dry, t.all), spots.length]}
        />
      </section>

      <div className="cols">
        <section>
          <h2>By day</h2>
          <Table
            head={['Day', 'Routes', 'Total (kg)', 'Spots', 'Homes']}
            rows={[...days].reverse().map((d) => {
              const list = entries.filter((e) => e.date === d);
              return [fmtDate(d), `${list.length}/${active.length}`, num(sum(list).all), spots.filter((s) => s.date === d).length, homes.filter((h) => h.date === d).length];
            })}
          />
        </section>
        <section>
          <h2>Missing entries</h2>
          {missingCount ? <p className="muted">{missingCount} route-days without an entry</p> : <p className="muted">Every active route has an entry for every day in this range.</p>}
          {missing
            .filter(([, names]) => names.length)
            .map(([d, names]) => (
              <p key={d}>
                <b>{fmtDate(d)}</b>: <span className="warn">{names.join(', ')}</span>
              </p>
            ))}
        </section>
      </div>

      <section>
        <h2>Map</h2>
        <div className="row">
          {(['blackspots', 'households'] as const).map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />
              {label(k)}
            </label>
          ))}
        </div>
        <MapView points={points} />
        <p className="muted">
          {Object.entries(MAP_COLORS).map(([k, color]) => (
            <span key={k} style={{ marginRight: 16 }}>
              <span className="dot" style={{ background: color }} />
              {label(k)}
            </span>
          ))}
        </p>
      </section>

      <section>
        <h2>Blackspots</h2>
        <button
          disabled={!spots.length}
          onClick={csv(
            'blackspots',
            ['Date', 'Time', 'Route', 'Latitude', 'Longitude', 'Accuracy (m)', 'Approx qty (kg)', 'Comment', 'Entered by', 'Map link', 'Photo path'],
            spots.map((s) => [
              ...[s.date, new Date(s.capturedAt).toLocaleTimeString('en-IN'), s.routeName, s.location.lat, s.location.lng, s.location.accuracyM],
              ...[s.approxQtyKg, s.comment, s.enteredByName, mapLink(s.location), s.photoPath],
            ]),
          )}
        >
          Export CSV
        </button>
        {spots.length > 24 ? <p className="muted">Showing the latest 24 of {spots.length}</p> : null}
        <div className="grid">
          {spots.slice(0, 24).map((s) => (
            <div key={s.id}>
              <Photo path={s.photoPath} />
              <b>{s.routeName}</b>
              <div className="muted">
                {fmtDate(s.date)}
                {s.approxQtyKg != null ? `, about ${num(s.approxQtyKg)} kg` : ''}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2>Households</h2>
        <button
          disabled={!homes.length}
          onClick={csv(
            'households',
            ['Last visit', 'First visit', 'Visits', 'BBMP code', 'Status', 'Route', 'Link worker', 'Auto number', 'Owner name', 'Owner mobile', 'Citizen name', 'Citizen mobile', 'Address', 'Latitude', 'Longitude', 'Last visited by'],
            homes.map((h) => [
              ...[h.date, h.firstVisitDate, h.visitCount, h.bbmpCode, label(h.status), h.routeName, h.linkWorkerName, h.vehicleNumber],
              ...[h.ownerName, h.ownerMobile, h.citizenName, h.citizenMobile, h.address, h.location.lat, h.location.lng, h.lastVisitedByName],
            ]),
          )}
        >
          Export CSV
        </button>
        <p className="muted">
          Visits per link worker: {workers.map(([name, list]) => `${name}: ${list!.length}`).join(', ') || 'none'}
          {homes.length > 200 ? `. Showing 200 of ${homes.length}; the CSV has all of them.` : ''}
        </p>
        <Table
          head={['Last visit', 'Status', 'BBMP code', 'Address', 'Citizen', 'Owner', 'Link worker', 'Auto']}
          rows={[...homes]
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 200)
            .map((h) => [
              ...[fmtDate(h.date), label(h.status), h.bbmpCode ?? '-', h.address],
              ...[[h.citizenName, h.citizenMobile].filter(Boolean).join(', ') || '-', [h.ownerName, h.ownerMobile].filter(Boolean).join(', ') || '-', h.linkWorkerName, h.vehicleNumber],
            ])}
        />
      </section>
    </>
  );
}
