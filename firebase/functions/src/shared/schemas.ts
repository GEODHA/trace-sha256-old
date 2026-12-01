import { z } from 'zod';

export const ROLES = ['super_admin', 'supervisor', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const HOUSEHOLD_STATUSES = ['available', 'locked', 'vacant'] as const;
export type HouseholdStatus = (typeof HOUSEHOLD_STATUSES)[number];

/** 'super_admin' -> 'Super admin' */
export const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace('_', ' ');

// Supervisors may add or change data for today and this many days before it (IST).
export const SUPERVISOR_EDIT_DAYS = 2;

export const DEFAULT_GENERATOR_TYPES = ['Households', 'Shops / Commercial', 'Hotels / Restaurants', 'Bulk generators', 'Institutions', 'Markets'];
export const DEFAULT_VEHICLE_NUMBERS = (
  'KA 03 AG 3182,KA 03 AG 3164,KA 51 AD 3697,KA 03 AG 3188,KA 01 AG 1060,KA 01 AF 6311,KA 01 AF 6436,KA 01 AG 1901,KA 53 C 9948,' +
  'KA 51 AA 4075,KA 01 AS 4272,KA 03 AG 3187,KA 51 AD 1294,KA 03 AG 3173,KA 03 AG 3176,KA 03 AG 3170,KA 51 AD 1309,KA 51 AN 1270,' +
  'KA 51 AD 2607,KA 01 AJ 4273,KA 03 AG 3174,KA 53 C 9951,KA 53 C 9947,KA 03 AG 3171,KA 51 AD 3702,KA 03 AG 3168,KA 03 AG 3172,' +
  'KA 51 AD 2606,KA 53 D 0224,KA 53 D 1025,KA 51 AD 2593'
).split(',');

export const normalizeVehicleNumber = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
export const vehicleIdFromNumber = (v: string) => normalizeVehicleNumber(v).replace(/ /g, '');
export const householdIdFromBbmpCode = (code: string) =>
  `bbmp_${code
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')}`;

// ---------- Inputs (validated by the functions) ----------

const mobile = z
  .string()
  .trim()
  .regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number')
  .nullish()
  .or(z.literal(''));
const id = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^/]+$/, 'Invalid id');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');
const kg = z.number().finite().min(0, 'Cannot be negative').max(1_000_000, 'Too large');
const text = (max: number) => z.string().trim().max(max).nullish();
const point = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100_000).nullish() };

export const setStaffInputSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  // Blank keeps the saved name, or uses their Geodha username.
  name: text(100),
  phone: mobile,
  role: z.enum(ROLES),
  active: z.boolean(),
});

export const upsertVehicleInputSchema = z.object({
  number: z.string().trim().min(4, 'Enter the vehicle number').max(20),
  driverName: text(100),
  driverPhone: mobile,
  active: z.boolean(),
});

export const upsertRouteInputSchema = z.object({
  id: id.nullish(),
  name: z.string().trim().min(1, 'Route name is required').max(100),
  zone: text(60),
  wardNumber: text(20),
  wardName: text(100),
  supervisorUid: id.nullish(),
  vehicleIds: z.array(id).max(50),
  linkWorkers: z.array(z.string().trim().min(1).max(100)).max(100),
  generators: z.record(z.string().trim().min(1).max(60), z.number().int().min(0).max(1_000_000)),
  active: z.boolean(),
});

export const setGeneratorTypesInputSchema = z.object({ types: z.array(z.string().trim().min(1).max(60)).min(1).max(50) });

export const saveDailyEntryInputSchema = z.object({ routeId: id, date, wetKg: kg, dryKg: kg, rejectKg: kg, comment: text(1000) });

export const addBlackspotInputSchema = z.object({
  routeId: id,
  date,
  photoPath: z.string().min(1).max(512),
  ...point,
  locationSource: z.enum(['device', 'exif']),
  capturedAt: z.number().int().positive(),
  approxQtyKg: kg.nullish(),
  comment: text(1000),
});

export const deleteBlackspotInputSchema = z.object({ id });

export const saveHouseholdInputSchema = z
  .object({
    routeId: id,
    bbmpCode: text(60),
    status: z.enum(HOUSEHOLD_STATUSES),
    linkWorkerName: z.string().trim().min(1, 'Choose the link worker').max(100),
    vehicleId: id,
    ownerName: text(100),
    ownerMobile: mobile,
    citizenName: text(100),
    citizenMobile: mobile,
    address: z.string().trim().min(3, 'Enter the site number and address').max(500),
    ...point,
  })
  .superRefine((v, ctx) => {
    if (v.status !== 'available') return;
    const required = { ownerName: 'Owner name', ownerMobile: 'Owner mobile', citizenName: 'Citizen name', citizenMobile: 'Citizen mobile' };
    for (const [key, name] of Object.entries(required)) {
      if (!v[key as keyof typeof required]) ctx.addIssue({ code: 'custom', path: [key], message: `${name} is required` });
    }
  });

// ---------- Stored documents (as read by the client) ----------

type Doc<T> = T & { id: string };
export interface GeoPoint {
  lat: number;
  lng: number;
  accuracyM: number | null;
}
/** What Trace shows from a person's Geodha profile (users/{uid} in the (default) database). */
export interface GeodhaProfile {
  username: string | null;
  displayName: string | null;
  avatar: string | null;
  city: string | null;
}
const str = (value: unknown) => (typeof value === 'string' && value.trim()) || null;
/** Picks the fields Trace shows from a Geodha users/{uid} document. Trace only reads that document. */
export function geodhaProfile(user: Record<string, any> | undefined): GeodhaProfile | null {
  if (!user) return null;
  return {
    username: str(user.username),
    displayName: str(user.displayName),
    avatar: str(user.profile?.avatar),
    city: str(user.profile?.city) ?? str(user.profile?.location?.city),
  };
}
export type StaffDoc = Doc<Omit<z.infer<typeof setStaffInputSchema>, 'name'> & { name: string; geodha?: GeodhaProfile | null }>;
export type VehicleDoc = Doc<z.infer<typeof upsertVehicleInputSchema>>;
export type RouteDoc = Doc<z.infer<typeof upsertRouteInputSchema> & { supervisorName: string | null }>;
export type DailyEntryDoc = Doc<z.infer<typeof saveDailyEntryInputSchema> & { routeName: string; updatedByName: string }>;
export type BlackspotDoc = Doc<
  Omit<z.infer<typeof addBlackspotInputSchema>, 'lat' | 'lng' | 'accuracyM'> & {
    routeName: string;
    location: GeoPoint;
    enteredBy: string;
    enteredByName: string;
  }
>;
export type HouseholdDoc = Doc<
  Omit<z.infer<typeof saveHouseholdInputSchema>, 'lat' | 'lng' | 'accuracyM'> & {
    location: GeoPoint;
    vehicleNumber: string;
    routeName: string;
    date: string;
    firstVisitDate: string;
    visitCount: number;
    enteredBy: string;
    enteredByName: string;
    lastVisitedByName: string;
  }
>;

// ---------- Dates (IST calendar days) ----------

export const istDateString = (at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);

export function addDays(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function isEditableDate(date: string, role: Role, today = istDateString()): boolean {
  if (date > today) return false;
  if (role === 'super_admin') return true;
  return role === 'supervisor' && date >= addDays(today, -SUPERVISOR_EDIT_DAYS);
}
