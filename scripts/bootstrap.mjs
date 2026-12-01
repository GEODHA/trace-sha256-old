// One-time setup: makes the given Geodha account a Trace super admin and seeds defaults.
// Usage: node scripts/bootstrap.mjs <email> "<name>"  (run `npm run functions:build` first)
// Production needs Google credentials (gcloud auth application-default login).
// Against the emulators, set FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST first.
import { createRequire } from 'node:module';
import { projectId } from './project.mjs';

const require = createRequire(new URL('../firebase/functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const shared = require('./lib/shared/schemas.js');

const [email, name] = process.argv.slice(2);
if (!email || !name) {
  console.error('Usage: node scripts/bootstrap.mjs <email> "<name>"');
  process.exit(1);
}

initializeApp({ projectId });
const auth = getAuth();
const db = getFirestore('trace');

const user = await auth.getUserByEmail(email.trim().toLowerCase());
await auth.setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), traceRole: 'super_admin' });
await db.collection('trace_staff').doc(user.uid).set(
  {
    email: user.email,
    name,
    phone: null,
    geodha: shared.geodhaProfile((await getFirestore().collection('users').doc(user.uid).get()).data()),
    role: 'super_admin',
    active: true,
    updatedAt: FieldValue.serverTimestamp(),
    createdAt: FieldValue.serverTimestamp(),
  },
  { merge: true },
);
console.log(`${user.email} (${user.uid}) is now a Trace super admin.`);

const typesRef = db.collection('trace_config').doc('generator_types');
if (!(await typesRef.get()).exists) {
  await typesRef.set({ types: shared.DEFAULT_GENERATOR_TYPES, updatedAt: FieldValue.serverTimestamp() });
  console.log('Seeded generator types.');
}

let added = 0;
for (const raw of shared.DEFAULT_VEHICLE_NUMBERS) {
  const number = shared.normalizeVehicleNumber(raw);
  const ref = db.collection('trace_vehicles').doc(shared.vehicleIdFromNumber(number));
  if ((await ref.get()).exists) continue;
  await ref.set({
    number,
    driverName: null,
    driverPhone: null,
    active: true,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  added += 1;
}
console.log(`Seeded ${added} vehicles.`);
console.log('Sign out and back in to the Trace app so the new role takes effect.');
