import './styles.css';
import { gps } from 'exifr';
import { getApps, initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, onAuthStateChanged, type User } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, limit, orderBy, query, where, type QueryConstraint } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { connectStorageEmulator, getStorage, ref, uploadBytes } from 'firebase/storage';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  DEFAULT_GENERATOR_TYPES,
  ROLES,
  type BlackspotDoc,
  type DailyEntryDoc,
  type GeoPoint,
  type HouseholdDoc,
  type Role,
  type RouteDoc,
  type StaffDoc,
  type VehicleDoc,
} from '@shared/schemas';

// ---------- Firebase (EXPO_PUBLIC_* are inlined at build time only when referenced literally) ----------

const bucket = process.env.EXPO_PUBLIC_STORAGE_BUCKET;
const app =
  getApps()[0] ??
  initializeApp({
    apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
    messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    storageBucket: bucket,
  });
export const auth = getAuth(app);
const db = getFirestore(app, 'trace');
export const storage = getStorage(app, `gs://${bucket}`);
const functions = getFunctions(app, 'asia-south1');

if (process.env.EXPO_PUBLIC_USE_EMULATORS === 'true' && !auth.emulatorConfig) {
  const host = process.env.EXPO_PUBLIC_EMULATOR_HOST || 'localhost';
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, host, 8080);
  connectStorageEmulator(storage, host, 9199);
  connectFunctionsEmulator(functions, host, 5001);
}

// ---------- Auth ----------

interface AuthState {
  status: 'loading' | 'signedOut' | 'noAccess' | 'ready';
  user: User | null;
  role: Role | null;
  staff: StaffDoc | null;
}
export const useAuth = create<AuthState>(() => ({ status: 'loading', user: null, role: null, staff: null }));

export async function checkAccess(user = auth.currentUser) {
  if (!user) return useAuth.setState({ status: 'signedOut', user: null, role: null, staff: null });
  // Force a fresh token so a role granted moments ago is picked up without signing out.
  let role = (await user.getIdTokenResult(true)).claims.traceRole as Role;
  if (!ROLES.includes(role)) {
    // The account is shared with Geodha; if its claims were replaced, the staff record restores the role.
    const restored = await call<{ role: Role | null }>('RestoreRole', {}).catch(() => null);
    if (restored?.role) role = (await user.getIdTokenResult(true)).claims.traceRole as Role;
  }
  const staff = ROLES.includes(role) ? await getOne<StaffDoc>('trace_staff', user.uid).catch(() => null) : null;
  useAuth.setState(staff?.active ? { status: 'ready', user, role, staff } : { status: 'noAccess', user, role: null, staff: null });
}
onAuthStateChanged(auth, (user) => {
  useAuth.setState({ status: 'loading' });
  void checkAccess(user);
});

// ---------- Reads ----------

async function getOne<T>(name: string, id: string) {
  const snap = await getDoc(doc(db, name, id));
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as T) : null;
}
async function list<T>(name: string, ...constraints: QueryConstraint[]) {
  return (await getDocs(query(collection(db, name), ...constraints))).docs.map((d) => ({ id: d.id, ...d.data() }) as T);
}
/** Supervisors may only list what is theirs (see firestore.rules). */
const mine = (field = 'supervisorUid', op: '==' | 'array-contains' = '==') => {
  const { role, user } = useAuth.getState();
  return role === 'supervisor' ? [where(field, op, user!.uid)] : [];
};
const sortBy = <T>(key: keyof T) => (rows: T[]) => rows.sort((a, b) => String(a[key]).localeCompare(String(b[key])));
const range = (from: string, to: string) => [where('date', '>=', from), where('date', '<=', to)];

export const load = {
  routes: () => list<RouteDoc>('trace_routes', ...mine()).then(sortBy('name')),
  vehicles: () => list<VehicleDoc>('trace_vehicles').then(sortBy('number')),
  staff: () => list<StaffDoc>('trace_staff').then(sortBy('name')),
  generatorTypes: async () => (await getOne<{ types: string[] }>('trace_config', 'generator_types'))?.types ?? DEFAULT_GENERATOR_TYPES,
  entry: (routeId: string, date: string) => getOne<DailyEntryDoc>('trace_daily_entries', `${routeId}_${date}`),
  entries: (from: string, to = from) => list<DailyEntryDoc>('trace_daily_entries', ...mine(), ...range(from, to)),
  blackspots: (from: string, to = from) =>
    list<BlackspotDoc>('trace_blackspots', ...mine(), ...range(from, to)).then((r) => r.sort((a, b) => b.capturedAt - a.capturedAt)),
  households: (from: string, to: string) => list<HouseholdDoc>('trace_households', ...range(from, to)),
  recentHouseholds: () => list<HouseholdDoc>('trace_households', ...mine('visitorUids', 'array-contains'), orderBy('updatedAt', 'desc'), limit(50)),
};

/** Runs an async load whenever deps change; `reload()` runs it again. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: unknown }>({});
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    fn().then(
      (data) => live && setState({ data }),
      (error) => live && setState({ error }),
    );
    return () => {
      live = false;
    };
  }, [...deps, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: () => setN((x) => x + 1) };
}

// ---------- Writes (callable functions) ----------

export const call = async <T = unknown>(name: string, data: object) => (await httpsCallable<object, T>(functions, `trace${name}`)(data)).data;

export function errorMessage(error: unknown): string {
  const message = (error as Error)?.message || 'Something went wrong. Please try again.';
  return /network|failed to fetch|internal/i.test(message) ? 'Could not reach the server. Check your connection and try again.' : message;
}

/** Busy/error state around a button's async action. */
export function useAction(toMessage = errorMessage) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function toast(message: string) {
  const el = Object.assign(document.createElement('div'), { className: 'toast', textContent: message, role: 'status' });
  document.body.append(el);
  setTimeout(() => el.remove(), 3200);
}

// ---------- Location, photos, geocoding ----------

export const getFix = () =>
  new Promise<GeoPoint>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracyM: Math.round(coords.accuracy) || null }),
      (err) =>
        reject(
          new Error(
            err.code === err.PERMISSION_DENIED
              ? 'Location permission is off. Allow location for this site in your browser settings.'
              : 'Could not get your location. Move to open sky and try again.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    ),
  );

export interface CapturedPhoto {
  blob: Blob;
  url: string;
  capturedAt: number;
  location: GeoPoint | null;
  locationSource: 'device' | 'exif';
  locationError?: string;
}

/** Opens the camera (a file picker on desktop), compresses the photo and tags it with GPS, falling back to EXIF. */
export async function capturePhoto(): Promise<CapturedPhoto | null> {
  const fix = getFix().catch((e: Error) => e);
  const file = await new Promise<File | null>((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    input.setAttribute('capture', 'environment');
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
  if (!file) return null;

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width * scale, height: bitmap.height * scale });
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process photo'))), 'image/jpeg', 0.8));

  const device = await fix;
  // Most phone browsers strip EXIF location; device GPS is the main source.
  const exif = await gps(file).catch(() => null);
  const fromExif = exif && Number.isFinite(exif.latitude) ? { lat: exif.latitude, lng: exif.longitude, accuracyM: null } : null;
  return {
    blob,
    url: URL.createObjectURL(blob),
    capturedAt: Date.now(),
    location: device instanceof Error ? fromExif : device,
    locationSource: device instanceof Error && fromExif ? 'exif' : 'device',
    locationError: device instanceof Error ? device.message : undefined,
  };
}

export async function uploadPhoto(uid: string, date: string, blob: Blob) {
  const path = `blackspots/${uid}/${date}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
  await uploadBytes(ref(storage, path), blob, { contentType: 'image/jpeg' });
  return path;
}

/** Street address for a GPS fix, via the Cloudflare function that holds the Maps key. */
export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  try {
    const res = await fetch(`/api/reverse-geocode?lat=${lat}&lng=${lng}`, { headers: { authorization: `Bearer ${await auth.currentUser?.getIdToken()}` } });
    return res.ok ? ((await res.json()) as { address: string | null }).address : null;
  } catch {
    return null;
  }
}

// ---------- Formatting and CSV ----------

export const fmtDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const num = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 1 });
export const pct = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : '-');
export const wardLine = (r: RouteDoc) =>
  [r.wardName, r.wardNumber && `ward ${r.wardNumber}`, r.zone && `${r.zone} zone`].filter(Boolean).join(', ');
export const mapLink = (p: GeoPoint) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;

export function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const cell = (v: unknown) => (v == null ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  // The BOM makes Excel read Kannada and other non-ASCII names correctly.
  const blob = new Blob(['﻿', [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename }).click();
}
