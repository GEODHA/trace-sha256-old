import { Redirect } from 'expo-router';
import { GoogleAuthProvider, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import { useState } from 'react';
import { auth, checkAccess, useAction, useAuth } from '@/lib';
import { Err } from '@/ui';

const AUTH_ERRORS: Record<string, string> = {
  'auth/invalid-credential': 'Email or password is incorrect. Use the same account you use in the Geodha app.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/popup-closed-by-user': 'Sign-in was cancelled.',
  'auth/popup-blocked': 'The browser blocked the sign-in window. Allow pop-ups for this site and try again.',
  'auth/unauthorized-domain': 'This website is not yet allowed to sign in. Add its domain in Firebase Authentication settings.',
};

export default function Index() {
  const { status, role, user } = useAuth();
  const { busy, error, run } = useAction((e) => AUTH_ERRORS[(e as { code: string }).code] ?? (e as Error).message);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState('');

  if (status === 'ready') return <Redirect href={role === 'supervisor' ? '/entry' : '/dashboard'} />;
  return (
    <div className="page">
      <main style={{ maxWidth: 420 }}>
        <h1>Geodha Trace</h1>
        {status === 'loading' ? (
          <p className="muted">Loading…</p>
        ) : status === 'noAccess' ? (
          <section>
            <h2>Waiting for access</h2>
            <p>
              You’re signed in as <b>{user?.email}</b>. Ask a super admin to add this email under Setup, then check again.
            </p>
            <div className="row">
              <button className="primary" disabled={busy} onClick={() => run(() => checkAccess())}>
                Check again
              </button>
              <button onClick={() => signOut(auth)}>Sign out</button>
            </div>
          </section>
        ) : (
          <form
            className="card grid"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password));
            }}
          >
            <p className="muted">Use the same account you use in the Geodha app.</p>
            <button type="button" disabled={busy} onClick={() => run(() => signInWithPopup(auth, new GoogleAuthProvider().setCustomParameters({ prompt: 'select_account' })))}>
              Continue with Google
            </button>
            <label>
              Email
              <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label>
              Password
              <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <Err>{error}</Err>
            {notice ? <p className="ok">{notice}</p> : null}
            <button className="primary" disabled={busy}>
              Sign in
            </button>
            <button
              type="button"
              disabled={busy || !email}
              onClick={() =>
                run(async () => {
                  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
                  setNotice(`If ${email.trim()} has a Geodha account, we’ve sent it a link to set a password.`);
                })
              }
            >
              Forgot password? (enter your email first)
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
