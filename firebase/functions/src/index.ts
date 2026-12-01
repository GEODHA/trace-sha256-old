// Every write goes through these callables; clients only read (see firebase/firestore.rules).
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type DocumentSnapshot } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall, type FunctionsErrorCode } from 'firebase-functions/v2/https';
import type { z } from 'zod';
import * as s from './shared/schemas';

initializeApp();
// Trace's own data. Geodha's (default) database is only read, for user profiles.
const db = getFirestore('trace');
const geodhaDb = getFirestore();
const auth = getAuth();
// Set per project in firebase/functions/.env.<projectId>.
const bucket = () => getStorage().bucket(process.env.TRACE_BUCKET || `${process.env.GCLOUD_PROJECT}-trace`);
const now = () => FieldValue.serverTimestamp();
const created = (snap: DocumentSnapshot) => (snap.exists ? {} : { createdAt: now() });
const orNull = (value?: string | null) => value?.trim() || null;
function fail(code: FunctionsErrorCode, message: string): never {
  throw new HttpsError(code, message);
}

/** A callable restricted to the given roles; checks the live staff record, not only the token claim. */
function call<S extends z.ZodTypeAny>(
  roles: s.Role[],
  schema: S,
  handler: (ctx: { uid: string; role: s.Role; name: string; data: z.infer<S> }) => Promise<unknown>,
) {
  return onCall({ region: 'asia-south1' }, async (req) => {
    if (!req.auth) fail('unauthenticated', 'Please sign in.');
    const uid = req.auth.uid;
    const role = req.auth.token.traceRole as s.Role;
    if (!roles.includes(role)) fail('permission-denied', 'You do not have access to do this.');
    // Claims live in the ID token for up to an hour, so a removed or changed role is caught here.
    const staff = (await db.doc(`trace_staff/${uid}`).get()).data();
    if (!staff?.active || staff.role !== role) fail('permission-denied', 'Your access has changed. Please sign out and sign in again.');
    const parsed = schema.safeParse(req.data ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      fail('invalid-argument', issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message);
    }
    return handler({ uid, role, name: staff.name, data: parsed.data });
  });
}

/** Loads a route the caller may enter data for on the given date, or throws. */
async function writableRoute(routeId: string, uid: string, role: s.Role, date: string) {
  const snap = await db.doc(`trace_routes/${routeId}`).get();
  if (!snap.exists) fail('not-found', 'This route does not exist.');
  const route = { id: snap.id, ...snap.data() } as s.RouteDoc;
  if (role !== 'super_admin') {
    if (route.supervisorUid !== uid) fail('permission-denied', 'This route is not assigned to you.');
    if (!route.active) fail('failed-precondition', 'This route is no longer active.');
  }
  if (!s.isEditableDate(date, role)) {
    fail(
      'failed-precondition',
      role === 'super_admin' ? 'Entries cannot be made for future dates.' : 'This date is outside the editing window. Ask a super admin to change it.',
    );
  }
  return route;
}

const ADMIN: s.Role[] = ['super_admin'];
const ENTRY: s.Role[] = ['super_admin', 'supervisor'];

export const traceSetStaff = call(ADMIN, s.setStaffInputSchema, async ({ uid, data }) => {
  let user = await auth.getUserByEmail(data.email).catch(() => null);
  let accountCreated = false;
  if (!user) {
    if (!data.active) fail('not-found', 'No account uses this email.');
    // Only the sign-in account, shared with Geodha. Its Geodha profile is made by Geodha's own
    // onboarding when they first open that app. The client then emails them a set-password link.
    user = await auth.createUser({ email: data.email });
    accountCreated = true;
  }
  if (user.uid === uid && (!data.active || data.role !== 'super_admin')) {
    fail('failed-precondition', 'You cannot remove your own super admin access.');
  }
  // Geodha may set other claims, so merge rather than replace.
  const claims = { ...user.customClaims };
  if (data.active) claims.traceRole = data.role;
  else delete claims.traceRole;
  await auth.setCustomUserClaims(user.uid, claims);

  const geodha = s.geodhaProfile((await geodhaDb.doc(`users/${user.uid}`).get()).data());
  const ref = db.doc(`trace_staff/${user.uid}`);
  const snap = await ref.get();
  const name = orNull(data.name) ?? snap.data()?.name ?? geodha?.displayName ?? geodha?.username ?? data.email.split('@')[0];
  await ref.set(
    { ...data, name, phone: orNull(data.phone), geodha, updatedAt: now(), updatedBy: uid, ...created(snap) },
    { merge: true },
  );
  return { uid: user.uid, accountCreated };
});

/** Keeps the Geodha profile copy on Trace staff records current. Reads Geodha's data, never writes it. */
export const traceSyncProfile = onDocumentWritten({ document: 'users/{uid}', database: '(default)', region: 'asia-south1' }, async (event) => {
  const after = s.geodhaProfile(event.data?.after.data());
  // Geodha writes users/{uid} for many reasons; skip unless a field Trace shows changed.
  if (JSON.stringify(s.geodhaProfile(event.data?.before.data())) === JSON.stringify(after)) return;
  const ref = db.doc(`trace_staff/${event.params.uid}`);
  if ((await ref.get()).exists) await ref.update({ geodha: after });
});

/**
 * Makes the traceRole claim match the person's staff record. Claims live on the account shared
 * with Geodha, so if Geodha code ever replaces them, Trace puts its role back at the next sign-in.
 */
export const traceRestoreRole = onCall({ region: 'asia-south1' }, async (req) => {
  if (!req.auth) fail('unauthenticated', 'Please sign in.');
  const staff = (await db.doc(`trace_staff/${req.auth.uid}`).get()).data();
  const role: s.Role | null = staff?.active ? staff.role : null;
  const user = await auth.getUser(req.auth.uid);
  if ((user.customClaims?.traceRole ?? null) !== role) {
    const claims = { ...user.customClaims };
    if (role) claims.traceRole = role;
    else delete claims.traceRole;
    await auth.setCustomUserClaims(user.uid, claims);
  }
  return { role };
});

export const traceUpsertVehicle = call(ADMIN, s.upsertVehicleInputSchema, async ({ uid, data }) => {
  const number = s.normalizeVehicleNumber(data.number);
  const id = s.vehicleIdFromNumber(number) || fail('invalid-argument', 'Enter a valid vehicle number.');
  const ref = db.doc(`trace_vehicles/${id}`);
  await ref.set(
    {
      number,
      driverName: orNull(data.driverName),
      driverPhone: orNull(data.driverPhone),
      active: data.active,
      updatedAt: now(),
      updatedBy: uid,
      ...created(await ref.get()),
    },
    { merge: true },
  );
  return { id };
});

export const traceUpsertRoute = call(ADMIN, s.upsertRouteInputSchema, async ({ uid, data }) => {
  const ref = data.id ? db.doc(`trace_routes/${data.id}`) : db.collection('trace_routes').doc();
  const existing = await ref.get();
  if (data.id && !existing.exists) fail('not-found', 'This route does not exist.');

  let supervisorName: string | null = null;
  if (data.supervisorUid) {
    const staff = (await db.doc(`trace_staff/${data.supervisorUid}`).get()).data();
    if (!staff?.active || !ENTRY.includes(staff.role)) fail('invalid-argument', 'The chosen supervisor is not an active supervisor.');
    supervisorName = staff.name;
  }
  const vehicleIds = [...new Set(data.vehicleIds)];
  if (vehicleIds.length) {
    const snaps = await db.getAll(...vehicleIds.map((v) => db.doc(`trace_vehicles/${v}`)));
    if (snaps.some((v) => !v.exists)) fail('invalid-argument', 'One of the chosen vehicles does not exist.');
  }

  await ref.set({
    name: data.name,
    zone: orNull(data.zone),
    wardNumber: orNull(data.wardNumber),
    wardName: orNull(data.wardName),
    supervisorUid: data.supervisorUid ?? null,
    supervisorName,
    vehicleIds,
    linkWorkers: [...new Set(data.linkWorkers.map((n) => n.trim()).filter(Boolean))],
    generators: data.generators,
    active: data.active,
    updatedAt: now(),
    updatedBy: uid,
    createdAt: existing.get('createdAt') ?? now(),
  });
  return { id: ref.id };
});

export const traceSetGeneratorTypes = call(ADMIN, s.setGeneratorTypesInputSchema, async ({ uid, data }) => {
  const types = [...new Set(data.types.map((t) => t.trim()).filter(Boolean))];
  await db.doc('trace_config/generator_types').set({ types, updatedAt: now(), updatedBy: uid });
  return { types };
});

export const traceSaveDailyEntry = call(ENTRY, s.saveDailyEntryInputSchema, async ({ uid, role, name, data }) => {
  const route = await writableRoute(data.routeId, uid, role, data.date);
  const ref = db.doc(`trace_daily_entries/${route.id}_${data.date}`);
  const existing = await ref.get();
  await ref.set(
    {
      ...data,
      routeName: route.name,
      comment: orNull(data.comment),
      supervisorUid: route.supervisorUid,
      updatedBy: uid,
      updatedByName: name,
      updatedAt: now(),
      ...(existing.exists ? {} : { createdAt: now(), createdBy: uid }),
    },
    { merge: true },
  );
  return { id: ref.id };
});

export const traceAddBlackspot = call(ENTRY, s.addBlackspotInputSchema, async ({ uid, role, name, data }) => {
  const route = await writableRoute(data.routeId, uid, role, data.date);
  if (!data.photoPath.startsWith(`blackspots/${uid}/${data.date}/`) || data.photoPath.includes('..')) {
    fail('invalid-argument', 'The photo was not uploaded to your folder for this date.');
  }
  const [exists] = await bucket().file(data.photoPath).exists();
  if (!exists) fail('failed-precondition', 'The photo upload did not finish. Please try again.');

  const { lat, lng, accuracyM, ...rest } = data;
  const ref = await db.collection('trace_blackspots').add({
    ...rest,
    routeName: route.name,
    location: { lat, lng, accuracyM: accuracyM ?? null },
    approxQtyKg: data.approxQtyKg ?? null,
    comment: orNull(data.comment),
    supervisorUid: route.supervisorUid,
    enteredBy: uid,
    enteredByName: name,
    createdAt: now(),
  });
  return { id: ref.id };
});

export const traceDeleteBlackspot = call(ENTRY, s.deleteBlackspotInputSchema, async ({ uid, role, data }) => {
  const ref = db.doc(`trace_blackspots/${data.id}`);
  const spot = (await ref.get()).data() as s.BlackspotDoc | undefined;
  if (!spot) return { deleted: false };
  if (role !== 'super_admin') {
    if (spot.enteredBy !== uid) fail('permission-denied', 'You can only delete blackspots you added.');
    if (!s.isEditableDate(spot.date, role)) fail('failed-precondition', 'This date is outside the editing window.');
  }
  await ref.delete();
  await bucket().file(spot.photoPath).delete({ ignoreNotFound: true });
  return { deleted: true };
});

export const traceSaveHousehold = call(ENTRY, s.saveHouseholdInputSchema, async ({ uid, role, name, data }) => {
  const today = s.istDateString();
  const route = await writableRoute(data.routeId, uid, role, today);
  const linkWorkerName = data.linkWorkerName.trim();
  if (route.linkWorkers.length && !route.linkWorkers.includes(linkWorkerName)) {
    fail('invalid-argument', 'Choose a link worker from this route’s list.');
  }
  const vehicle = await db.doc(`trace_vehicles/${data.vehicleId}`).get();
  if (!vehicle.exists) fail('invalid-argument', 'Choose a vehicle from the list.');

  const bbmpCode = orNull(data.bbmpCode)?.toUpperCase().replace(/\s+/g, ' ') ?? null;
  const ref = bbmpCode ? db.doc(`trace_households/${s.householdIdFromBbmpCode(bbmpCode)}`) : db.collection('trace_households').doc();
  const location = { lat: data.lat, lng: data.lng, accuracyM: data.accuracyM ?? null };
  const team = { status: data.status, linkWorkerName, vehicleId: vehicle.id, routeId: route.id };

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.data() as s.HouseholdDoc | undefined;
    const visitCount = (prev?.visitCount ?? 0) + 1;
    // On a revisit, a blank field (e.g. nobody home) keeps what an earlier visit recorded.
    const keep = (key: 'ownerName' | 'ownerMobile' | 'citizenName' | 'citizenMobile') => orNull(data[key]) ?? prev?.[key] ?? null;

    tx.set(ref, {
      ...team,
      bbmpCode,
      vehicleNumber: vehicle.get('number'),
      ownerName: keep('ownerName'),
      ownerMobile: keep('ownerMobile'),
      citizenName: keep('citizenName'),
      citizenMobile: keep('citizenMobile'),
      address: data.address.trim(),
      location,
      routeName: route.name,
      date: today,
      firstVisitDate: prev?.firstVisitDate ?? today,
      visitCount,
      visitorUids: FieldValue.arrayUnion(uid),
      enteredBy: prev?.enteredBy ?? uid,
      enteredByName: prev?.enteredByName ?? name,
      lastVisitedBy: uid,
      lastVisitedByName: name,
      updatedAt: now(),
      createdAt: snap.get('createdAt') ?? now(),
    });
    tx.set(ref.collection('visits').doc(), { ...team, date: today, by: uid, byName: name, location, at: now() });
    return { id: ref.id, isRevisit: !!prev, visitCount };
  });
});
