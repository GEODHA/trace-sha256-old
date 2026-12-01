import { Link, router, useLocalSearchParams } from 'expo-router';
import { sendPasswordResetEmail } from 'firebase/auth';
import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { ROLES, label, type StaffDoc, type VehicleDoc } from '@shared/schemas';
import { auth, call, load, toast, useAction, useLoad, wardLine } from '@/lib';
import { Err, Wait } from '@/ui';

const TABS = { routes: Routes, people: People, vehicles: Vehicles, generators: GeneratorTypes };

export default function Setup() {
  const { tab = 'routes' } = useLocalSearchParams<{ tab?: keyof typeof TABS }>();
  const Tab = TABS[tab] ?? Routes;
  return (
    <>
      <h1>Setup</h1>
      <div className="row">
        {Object.keys(TABS).map((t) => (
          <button key={t} className={t === tab ? 'primary' : ''} onClick={() => router.setParams({ tab: t })}>
            {label(t)}
          </button>
        ))}
      </div>
      <Tab />
    </>
  );
}

function Routes() {
  const { data, error } = useLoad(load.routes, []);
  return (
    <section>
      <h2>Routes</h2>
      <p className="muted">Each route has one supervisor, its vehicles and its link workers. Add supervisors under People first.</p>
      <Link href="/setup/route/new">+ New route</Link>
      {!data ? (
        <Wait error={error} />
      ) : (
        <ul className="list">
          {data.map((r) => (
            <li key={r.id} style={{ opacity: r.active ? 1 : 0.55 }}>
              <Link href={{ pathname: '/setup/route/[id]', params: { id: r.id } }}>{r.name}</Link> {r.active ? '' : '(inactive)'}
              <br />
              <span className="muted">
                {[r.supervisorName ?? 'No supervisor', wardLine(r)].filter(Boolean).join('. ')}. {r.vehicleIds.length} vehicles, {r.linkWorkers.length} link workers,{' '}
                {Object.values(r.generators ?? {}).reduce((a, b) => a + b, 0)} generators
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A list of records with an inline add/edit form above it. */
function Editor<T extends { id: string; active: boolean }>(props: {
  title: string;
  hint: string;
  rows: () => Promise<T[]>;
  blank: Omit<T, 'id'>;
  /** Resolves to a message to show instead of "Saved", if there is one. */
  save: (value: Omit<T, 'id'>, isNew: boolean) => Promise<unknown>;
  summary: (row: T) => string;
  fields: (value: Omit<T, 'id'>, set: (patch: Partial<T>) => void, isNew: boolean) => ReactNode;
}) {
  const list = useLoad(props.rows, []);
  const [editing, setEditing] = useState<{ value: Omit<T, 'id'>; isNew: boolean } | null>(null);
  const { busy, error, run } = useAction();
  return (
    <section>
      <h2>{props.title}</h2>
      <p className="muted">{props.hint}</p>
      {editing ? (
        <form
          className="card grid"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const message = await props.save(editing.value, editing.isNew);
              toast(typeof message === 'string' ? message : 'Saved');
              setEditing(null);
              list.reload();
            });
          }}
        >
          {props.fields(editing.value, (patch) => setEditing({ ...editing, value: { ...editing.value, ...patch } }), editing.isNew)}
          <label className="check">
            <input type="checkbox" checked={editing.value.active} onChange={(e) => setEditing({ ...editing, value: { ...editing.value, active: e.target.checked } })} />
            Active
          </label>
          <Err>{error}</Err>
          <div className="row">
            <button className="primary" disabled={busy}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button onClick={() => setEditing({ value: props.blank, isNew: true })}>+ Add</button>
      )}
      {!list.data ? (
        <Wait error={list.error} />
      ) : (
        <ul className="list">
          {list.data.map((row) => (
            <li key={row.id} style={{ opacity: row.active ? 1 : 0.55 }}>
              <a href="#" onClick={(e) => (e.preventDefault(), setEditing({ value: row, isNew: false }))}>
                {props.summary(row)}
              </a>
              {row.active ? '' : ' (inactive)'}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const input = (text: string, value: string | null | undefined, onChange: (v: string) => void, extra: InputHTMLAttributes<HTMLInputElement> = {}) => (
  <label>
    {text}
    <input value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...extra} />
  </label>
);

function People() {
  return (
    <Editor<StaffDoc>
      title="People"
      hint="Add people by email. If they use Geodha, use the email of that account; if they have no account yet, one is created and they are emailed a link to set a password. Removing access stops writes at once and reads within an hour."
      rows={load.staff}
      blank={{ email: '', name: '', phone: '', role: 'supervisor', active: true }}
      save={async (v) => {
        const { accountCreated } = await call<{ accountCreated: boolean }>('SetStaff', v);
        if (accountCreated) {
          await sendPasswordResetEmail(auth, v.email.trim());
          return `Account created. ${v.email.trim()} has been emailed a link to set a password.`;
        }
        return null;
      }}
      summary={(s) => `${s.name} (${s.email}${s.geodha?.username ? `, @${s.geodha.username} on Geodha` : ''}), ${label(s.role)}`}
      fields={(v, set, isNew) => (
        <>
          {input('Email', v.email, (email) => set({ email }), { type: 'email', required: true, disabled: !isNew })}
          {input(isNew ? 'Name (optional, defaults to their Geodha username)' : 'Name', v.name, (name) => set({ name }), { required: !isNew })}
          {input('Mobile (optional)', v.phone, (phone) => set({ phone }), { inputMode: 'tel' })}
          <label>
            Role
            <select value={v.role} onChange={(e) => set({ role: e.target.value as StaffDoc['role'] })}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {label(r)}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    />
  );
}

function Vehicles() {
  return (
    <Editor<VehicleDoc>
      title="Vehicles"
      hint="Autos used on routes, with their drivers. Inactive vehicles are hidden from the household form."
      rows={load.vehicles}
      blank={{ number: '', driverName: '', driverPhone: '', active: true }}
      save={(v) => call('UpsertVehicle', v)}
      summary={(v) => [v.number, v.driverName, v.driverPhone].filter(Boolean).join(', ')}
      fields={(v, set, isNew) => (
        <>
          {input('Vehicle number', v.number, (number) => set({ number }), { required: true, disabled: !isNew, placeholder: 'KA 03 AG 3182' })}
          {input('Driver name (optional)', v.driverName, (driverName) => set({ driverName }))}
          {input('Driver mobile (optional)', v.driverPhone, (driverPhone) => set({ driverPhone }), { inputMode: 'tel' })}
        </>
      )}
    />
  );
}

function GeneratorTypes() {
  const types = useLoad(load.generatorTypes, []);
  const [text, setText] = useState<string>();
  const { busy, error, run } = useAction();
  if (!types.data) return <Wait error={types.error} />;
  return (
    <section className="grid">
      <h2>Waste generator types</h2>
      <p className="muted">Routes record how many of each type they serve. Removing a type keeps counts already saved.</p>
      <label>
        One type per line
        <textarea rows={8} value={text ?? types.data.join('\n')} onChange={(e) => setText(e.target.value)} />
      </label>
      <Err>{error}</Err>
      <button
        className="primary"
        disabled={busy || text === undefined}
        onClick={() => run(() => call('SetGeneratorTypes', { types: text!.split('\n').filter((t) => t.trim()) }).then(() => toast('Generator types saved')))}
      >
        Save types
      </button>
    </section>
  );
}
