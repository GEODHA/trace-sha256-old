// End-to-end check against the Firebase emulators: roles, rules, functions and the edit window.
// Usage: start the emulators (npm run emulators), then: node scripts/smoke-test.mjs
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, collection, query, where, setDoc } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { connectStorageEmulator, getStorage, ref, uploadBytes } from 'firebase/storage';
import { projectId as PROJECT, traceBucket } from './project.mjs';

// Admin access to the emulators, to stand in for the Geodha app and to look behind the rules.
process.env.FIRESTORE_EMULATOR_HOST ??= 'localhost:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ??= 'localhost:9099';
const adminRequire = createRequire(new URL('../firebase/functions/package.json', import.meta.url));
const adminApp = adminRequire('firebase-admin/app').initializeApp({ projectId: PROJECT }, 'smoke-admin');
const adminAuth = adminRequire('firebase-admin/auth').getAuth(adminApp);
const { getFirestore: adminFirestore } = adminRequire('firebase-admin/firestore');
const geodhaUsers = adminFirestore(adminApp).collection('users');
const traceStaff = adminFirestore(adminApp, 'trace').collection('trace_staff');
const staffOf = async (uid) => (await traceStaff.doc(uid).get()).data();
async function eventually(read, ok, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (ok(await read())) return true;
  return false;
}

const config = { apiKey: 'emulator-key', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com`, storageBucket: traceBucket };
const stamp = Date.now().toString(36);
const emailFor = (name) => `${name}-${stamp}@test.dev`;

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function client(name, { create = true } = {}) {
  const app = initializeApp(config, `${name}-${Math.random()}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  const db = getFirestore(app, 'trace');
  connectFirestoreEmulator(db, 'localhost', 8080);
  const storage = getStorage(app, `gs://${traceBucket}`);
  connectStorageEmulator(storage, 'localhost', 9199);
  const fns = getFunctions(app, 'asia-south1');
  connectFunctionsEmulator(fns, 'localhost', 5001);
  if (create) await createUserWithEmailAndPassword(auth, emailFor(name), 'password123');
  const call = (fn, data) => httpsCallable(fns, fn)(data).then((r) => r.data);
  return { app, auth, db, storage, call, uid: auth.currentUser?.uid };
}

async function expectError(name, promise, match) {
  try {
    await promise;
    check(name, false, 'expected an error but it succeeded');
  } catch (e) {
    const text = `${e.code ?? ''} ${e.message ?? ''}`;
    check(name, !match || match.test(text), text.trim());
  }
}

async function canRead(promise) {
  try {
    await promise;
    return true;
  } catch {
    return false;
  }
}

function istToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const admin = await client('admin');
const sup = await client('sup');
const sup2 = await client('sup2');
const viewer = await client('viewer');
const nobody = await client('nobody');

execFileSync('node', ['scripts/bootstrap.mjs', emailFor('admin'), 'Admin Test'], {
  env: {
    ...process.env,
    FIRESTORE_EMULATOR_HOST: 'localhost:8080',
    FIREBASE_AUTH_EMULATOR_HOST: 'localhost:9099',
    GCLOUD_PROJECT: PROJECT,
  },
  stdio: 'inherit',
});
await admin.auth.currentUser.getIdToken(true);

// ---- Access without a role ----
await expectError('user without a role cannot call admin functions', nobody.call('traceSetGeneratorTypes', { types: ['X'] }), /permission/);
check('user without a role cannot read routes', !(await canRead(getDocs(collection(nobody.db, 'trace_routes')))));

// ---- Super admin setup ----
// Geodha profiles, as the Geodha app writes them.
await geodhaUsers.doc(sup.uid).set({ username: 'sup_one', displayName: 'sup_one', profile: { city: 'Bengaluru', avatar: 'https://example.com/a.png' } });
await geodhaUsers.doc(sup2.uid).set({ username: 'sup_two', profile: {} });

const newEmail = emailFor('newbie');
const added = await admin.call('traceSetStaff', { email: newEmail, role: 'supervisor', active: true });
const newUser = await adminAuth.getUserByEmail(newEmail).catch(() => null);
check('adding an email with no account creates the account', added.accountCreated === true && newUser?.uid === added.uid);
check('creating an account does not create a Geodha profile', !(await geodhaUsers.doc(added.uid).get()).exists);
check('a new person without a name or profile is named from their email', (await staffOf(added.uid))?.name === newEmail.split('@')[0]);
await expectError(
  'an unknown email cannot be added as inactive',
  admin.call('traceSetStaff', { email: 'missing@test.dev', role: 'supervisor', active: false }),
  /No account/,
);

const supAdded = await admin.call('traceSetStaff', { email: emailFor('sup'), name: 'Supervisor One', role: 'supervisor', active: true });
check('adding an existing account does not create another', supAdded.accountCreated === false && supAdded.uid === sup.uid);
const supStaff = await staffOf(sup.uid);
check('the Geodha profile is copied to the staff record', supStaff?.geodha?.username === 'sup_one' && supStaff.geodha.city === 'Bengaluru');
check('a typed name is kept over the Geodha username', supStaff?.name === 'Supervisor One');
await admin.call('traceSetStaff', { email: emailFor('sup2'), role: 'supervisor', active: true });
check('a blank name falls back to the Geodha username', (await staffOf(sup2.uid))?.name === 'sup_two');

await geodhaUsers.doc(sup.uid).set({ profile: { city: 'Mysuru' } }, { merge: true });
check(
  'a Geodha profile edit reaches the Trace staff record',
  await eventually(() => staffOf(sup.uid), (s) => s?.geodha?.city === 'Mysuru'),
);
check('Trace did not change the Geodha profile', (await geodhaUsers.doc(sup.uid).get()).data()?.username === 'sup_one');
await admin.call('traceSetStaff', { email: emailFor('viewer'), name: 'Viewer', role: 'viewer', active: true });
await expectError(
  'super admin cannot remove their own access',
  admin.call('traceSetStaff', { email: emailFor('admin'), name: 'Admin', role: 'viewer', active: true }),
  /own super admin/,
);
for (const c of [sup, sup2, viewer]) await c.auth.currentUser.getIdToken(true);

// Another app replacing the claims on the shared account drops traceRole; Trace restores it.
await adminAuth.setCustomUserClaims(sup.uid, { otherApp: true });
const restored = await sup.call('traceRestoreRole', {});
const claims = (await sup.auth.currentUser.getIdTokenResult(true)).claims;
check('a lost role is restored from the staff record', restored.role === 'supervisor' && claims.traceRole === 'supervisor');
check("restoring the role keeps the other app's claims", claims.otherApp === true);
check('restoring gives nothing to someone who is not staff', (await nobody.call('traceRestoreRole', {})).role === null);

await admin.call('traceUpsertVehicle', { number: 'ka 03 ag 3182', driverName: 'Ravi', driverPhone: '9876543210', active: true });
const vehicle = await getDoc(doc(admin.db, 'trace_vehicles', 'KA03AG3182'));
check(
  'vehicle number is normalised and merged with the seeded one',
  vehicle.data()?.number === 'KA 03 AG 3182' && vehicle.data()?.driverName === 'Ravi',
);

const { id: routeA } = await admin.call('traceUpsertRoute', {
  name: 'Route A',
  zone: 'East',
  wardNumber: '150',
  wardName: 'Bellandur',
  supervisorUid: sup.uid,
  vehicleIds: ['KA03AG3182'],
  linkWorkers: ['Lakshmi', 'Manjula'],
  generators: { Households: 420, 'Shops / Commercial': 35 },
  active: true,
});
const { id: routeB } = await admin.call('traceUpsertRoute', {
  name: 'Route B',
  supervisorUid: sup2.uid,
  vehicleIds: [],
  linkWorkers: [],
  generators: {},
  active: true,
});
check('super admin created two routes', !!routeA && !!routeB);
await expectError(
  'a viewer cannot be made a route supervisor',
  admin.call('traceUpsertRoute', { name: 'Bad', supervisorUid: viewer.uid, vehicleIds: [], linkWorkers: [], generators: {}, active: true }),
  /not an active supervisor/,
);

// ---- Rules: reads ----
const supRoutes = await getDocs(query(collection(sup.db, 'trace_routes'), where('supervisorUid', '==', sup.uid)));
check('supervisor sees only their own route', supRoutes.size === 1 && supRoutes.docs[0].id === routeA);
check("supervisor cannot read another supervisor's route", !(await canRead(getDoc(doc(sup.db, 'trace_routes', routeB)))));
check('supervisor cannot list all staff', !(await canRead(getDocs(collection(sup.db, 'trace_staff')))));
check('viewer can list all routes', (await getDocs(collection(viewer.db, 'trace_routes'))).size >= 2);
check('nobody can write Firestore directly', !(await canRead(setDoc(doc(admin.db, 'trace_routes', 'hack'), { name: 'x' }))));

// ---- Daily entries and the edit window ----
const today = istToday();
await sup.call('traceSaveDailyEntry', { routeId: routeA, date: today, wetKg: 120.5, dryKg: 40, rejectKg: 8, comment: 'Truck late' });
const entry = await getDoc(doc(sup.db, 'trace_daily_entries', `${routeA}_${today}`));
check("supervisor saved today's entry", entry.data()?.wetKg === 120.5 && entry.data()?.updatedByName === 'Supervisor One');
await sup.call('traceSaveDailyEntry', { routeId: routeA, date: today, wetKg: 130, dryKg: 40, rejectKg: 8 });
check('saving again updates the same entry', (await getDoc(doc(sup.db, 'trace_daily_entries', `${routeA}_${today}`))).data()?.wetKg === 130);
await sup.call('traceSaveDailyEntry', { routeId: routeA, date: addDays(today, -2), wetKg: 0, dryKg: 0, rejectKg: 0 });
check('supervisor can back-fill 2 days ago', true);
await expectError(
  'supervisor cannot enter 3 days back',
  sup.call('traceSaveDailyEntry', { routeId: routeA, date: addDays(today, -3), wetKg: 1, dryKg: 1, rejectKg: 1 }),
  /editing window/,
);
await expectError(
  'nobody can enter a future date',
  admin.call('traceSaveDailyEntry', { routeId: routeA, date: addDays(today, 1), wetKg: 1, dryKg: 1, rejectKg: 1 }),
  /future/,
);
await admin.call('traceSaveDailyEntry', { routeId: routeA, date: addDays(today, -30), wetKg: 5, dryKg: 5, rejectKg: 5 });
check('super admin can edit an old date', true);
await expectError(
  'supervisor cannot enter data for another route',
  sup.call('traceSaveDailyEntry', { routeId: routeB, date: today, wetKg: 1, dryKg: 1, rejectKg: 1 }),
  /not assigned/,
);
await expectError(
  'negative quantities are rejected',
  sup.call('traceSaveDailyEntry', { routeId: routeA, date: today, wetKg: -1, dryKg: 0, rejectKg: 0 }),
  /negative/,
);
await expectError(
  'viewer cannot enter data',
  viewer.call('traceSaveDailyEntry', { routeId: routeA, date: today, wetKg: 1, dryKg: 1, rejectKg: 1 }),
  /permission/,
);
check("supervisor 2 cannot read route A's entry", !(await canRead(getDoc(doc(sup2.db, 'trace_daily_entries', `${routeA}_${today}`)))));
check('supervisor can open a day with nothing saved', await canRead(getDoc(doc(sup.db, 'trace_daily_entries', `${routeA}_2020-01-01`))));

// ---- Blackspots ----
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const photoPath = `blackspots/${sup.uid}/${today}/test.jpg`;
await uploadBytes(ref(sup.storage, photoPath), jpeg, { contentType: 'image/jpeg' });
check('supervisor uploads a photo to their own folder', true);
check(
  "supervisor cannot upload into someone else's folder",
  !(await canRead(uploadBytes(ref(sup.storage, `blackspots/${sup2.uid}/${today}/x.jpg`), jpeg, { contentType: 'image/jpeg' }))),
);
check(
  'viewer cannot upload photos',
  !(await canRead(uploadBytes(ref(viewer.storage, `blackspots/${viewer.uid}/${today}/x.jpg`), jpeg, { contentType: 'image/jpeg' }))),
);
const { id: spotId } = await sup.call('traceAddBlackspot', {
  routeId: routeA,
  date: today,
  photoPath,
  lat: 12.9259,
  lng: 77.6766,
  accuracyM: 8,
  locationSource: 'device',
  capturedAt: Date.now(),
  approxQtyKg: 50,
  comment: 'Near the lake',
});
check('supervisor added a geotagged blackspot', !!spotId);
await expectError(
  'a blackspot must use a photo the supervisor uploaded',
  sup2.call('traceAddBlackspot', {
    routeId: routeB,
    date: today,
    photoPath,
    lat: 12.9,
    lng: 77.6,
    locationSource: 'device',
    capturedAt: Date.now(),
  }),
  /your folder/,
);
const supSpots = await getDocs(query(collection(sup.db, 'trace_blackspots'), where('supervisorUid', '==', sup.uid), where('date', '==', today)));
check('supervisor lists their blackspots for the day', supSpots.size === 1);
await expectError('another supervisor cannot delete it', sup2.call('traceDeleteBlackspot', { id: spotId }), /only delete/);

// ---- Households ----
await expectError(
  'an available household needs owner and citizen details',
  sup.call('traceSaveHousehold', {
    routeId: routeA,
    status: 'available',
    linkWorkerName: 'Lakshmi',
    vehicleId: 'KA03AG3182',
    address: '#12, 4th Main',
    lat: 12.92,
    lng: 77.67,
  }),
  /required/,
);
await expectError(
  "link worker must be from the route's list",
  sup.call('traceSaveHousehold', {
    routeId: routeA,
    status: 'locked',
    linkWorkerName: 'Someone',
    vehicleId: 'KA03AG3182',
    address: '#12, 4th Main',
    lat: 12.92,
    lng: 77.67,
  }),
  /link worker/,
);
const first = await sup.call('traceSaveHousehold', {
  routeId: routeA,
  bbmpCode: `E-150/${stamp}`,
  status: 'available',
  linkWorkerName: 'Lakshmi',
  vehicleId: 'KA03AG3182',
  ownerName: 'Ramesh',
  ownerMobile: '9876500000',
  citizenName: 'Sita',
  citizenMobile: '9876511111',
  address: '#1234/4th Main, 1st Cross, Balaji Layout',
  lat: 12.9201,
  lng: 77.6702,
  accuracyM: 6,
});
check('available household saved', first.isRevisit === false && first.visitCount === 1);
const again = await sup.call('traceSaveHousehold', {
  routeId: routeA,
  bbmpCode: `e-150 ${stamp}`,
  status: 'locked',
  linkWorkerName: 'Manjula',
  vehicleId: 'KA03AG3182',
  address: '#1234/4th Main, 1st Cross, Balaji Layout',
  lat: 12.9201,
  lng: 77.6702,
});
const hh = (await getDoc(doc(viewer.db, 'trace_households', first.id))).data();
check('same BBMP code updates the household instead of duplicating it', again.id === first.id && again.visitCount === 2);
check(
  'a locked revisit keeps the earlier owner and citizen details',
  hh?.status === 'locked' && hh?.ownerMobile === '9876500000' && hh?.citizenName === 'Sita',
);
check('visit history is kept', (await getDocs(collection(viewer.db, 'trace_households', first.id, 'visits'))).size === 2);
check('supervisor 2 cannot read that household', !(await canRead(getDoc(doc(sup2.db, 'trace_households', first.id)))));
check(
  'supervisor reads households they visited',
  (await getDocs(query(collection(sup.db, 'trace_households'), where('visitorUids', 'array-contains', sup.uid)))).size === 1,
);

// ---- Removing access ----
await admin.call('traceSetStaff', { email: emailFor('sup2'), name: 'Supervisor Two', role: 'supervisor', active: false });
await expectError(
  'a removed supervisor is blocked even with an old token',
  sup2.call('traceSaveDailyEntry', { routeId: routeB, date: today, wetKg: 1, dryKg: 1, rejectKg: 1 }),
  /access has changed/,
);
await sup2.auth.currentUser.getIdToken(true);
check(
  'after token refresh the removed supervisor has no role',
  (await sup2.auth.currentUser.getIdTokenResult()).claims.traceRole === undefined,
);

await sup.call('traceDeleteBlackspot', { id: spotId });
check('supervisor deleted their own blackspot', !(await getDoc(doc(admin.db, 'trace_blackspots', spotId))).exists());

for (const c of [admin, sup, sup2, viewer, nobody]) await deleteApp(c.app);
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
