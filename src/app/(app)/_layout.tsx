import { Link, Redirect, Slot, usePathname } from 'expo-router';
import { signOut } from 'firebase/auth';
import { label, type Role } from '@shared/schemas';
import { auth, useAuth } from '@/lib';

const NAV: [string, string, Role[]][] = [
  ['/entry', 'Daily entry', ['supervisor', 'super_admin']],
  ['/households', 'Households', ['supervisor', 'super_admin']],
  ['/dashboard', 'Dashboard', ['viewer', 'super_admin']],
  ['/setup', 'Setup', ['super_admin']],
];

/** Signed-in shell; a page outside the caller's role redirects home. */
export default function AppLayout() {
  const { status, role, staff } = useAuth();
  const path = usePathname();
  const items = NAV.filter(([, , roles]) => role && roles.includes(role));
  if (status === 'loading') return null;
  if (status !== 'ready' || !items.some(([href]) => path.startsWith(href))) return <Redirect href="/" />;

  return (
    <div className="page">
      <nav>
        <b>Geodha Trace</b>
        {items.map(([href, text]) => (
          <Link key={href} href={href} className={path.startsWith(href) ? 'active' : ''}>
            {text}
          </Link>
        ))}
        <span style={{ flex: 1 }} />
        <span className="muted">
          {staff?.name}, {label(role!)}
        </span>
        <button onClick={() => signOut(auth)}>Sign out</button>
      </nav>
      <main>
        <Slot />
      </main>
    </div>
  );
}
