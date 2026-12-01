# Geodha Trace

Daily waste-collection records for city sanitation teams. Supervisors log what each route collected, photograph blackspots on site, and record door-to-door household visits. Program leads see collection, segregation and gaps across routes, and export the data.

It is a web app built with Expo (React Native Web), backed by Firebase (Auth, Firestore, Storage, Cloud Functions) and hosted on Cloudflare Pages. It was built for the [Geodha](https://geodha.org) civic waste project and signs people in with their existing Geodha accounts, but it works with any Firebase project.

## Features

| Role            | Can                                                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Super admin** | Add people by email and set roles, creating an account for anyone who has none; manage routes (supervisor, ward, vehicles, link workers, waste generators served), vehicles and drivers, and generator types; enter or correct data for any route and any past day; see the dashboard |
| **Supervisor**  | For each assigned route, enter wet, dry and reject waste (kg, default 0) with a comment, for today and up to 2 days back; add blackspots with a geotagged photo, an optional quantity and a comment; record household visits             |
| **Viewer**      | See the dashboard and export CSVs; change nothing                                                                                                                                                                                        |

**Household survey.** BBMP code with marking number, status (Available, Locked, Vacant), link worker, auto number, building owner and citizen names and mobiles, and site address. GPS is captured automatically and the street is filled in from it. Owner and citizen details are required only for an Available house. A BBMP code recorded before updates that household and keeps a visit history; blank answers on a revisit keep earlier ones.

**Dashboard.** Date range and route filters; totals and segregation; tables by route and by day; route-days missing an entry; a map of blackspots and households; a photo gallery; visits per link worker; CSV exports of entries, blackspots and households.

The interface works on phones and desktops, in light and dark mode.

## How it works

```
Browser (Expo web app on Cloudflare Pages)
  ├─ reads Firestore directly, limited by role in firebase/firestore.rules
  ├─ uploads photos to Storage, limited by firebase/storage.rules
  ├─ writes only through callable Cloud Functions (trace*), which check role and staff record
  └─ /api/reverse-geocode (Cloudflare Pages Function) turns GPS into a street address
       with a Google Maps key kept as a Cloudflare secret
```

Trace runs in the same Firebase project as the Geodha app and shares its accounts, but each app owns its own data and rules, so a change to one cannot break the other:

| | Geodha app | Trace |
| --- | --- | --- |
| Sign-in accounts | Firebase Auth | the same accounts |
| Firestore | `(default)` database, rules in the Geodha repo | `trace` database, rules in this repo |
| Storage | default bucket | its own bucket |
| Cloud Functions | `default` codebase | `trace` codebase, every function named `trace*` |
| People | `users/{uid}` profile (username, avatar, city), written only by Geodha | `trace_staff/{uid}`: name, mobile, role, plus a copy of the Geodha profile |

**Shared profiles.** Trace reads Geodha's `users/{uid}` and never writes it. When a super admin adds someone, `traceSetStaff` copies their Geodha username, avatar and city onto the staff record, and `traceSyncProfile` keeps that copy current when they edit their Geodha profile. A person's real name and work mobile belong to Trace, since Geodha profiles do not hold them.

**New people.** If no account uses the email, `traceSetStaff` creates the sign-in account only and the person is emailed a link to set a password (or they can use Google with the same address). Their Geodha profile is created by Geodha's own onboarding if they ever open that app. Trace never deletes accounts: removing someone switches off their Trace access only.

**Roles.** A person's Trace role is the custom claim `traceRole`, merged with any other claims, plus their staff record. Claims sit on the shared account, so any Geodha code that sets claims must merge rather than replace them; if it ever does replace them, `traceRestoreRole` puts the role back from the staff record the next time the person opens Trace.

## Repository layout

```
src/app/                    Screens (expo-router), plain HTML elements
src/lib.ts                  Firebase client, auth, reads, callables, photo and GPS capture, CSV
src/ui.tsx                  Photo and map components
src/styles.css              The stylesheet, light and dark mode
firebase/functions/src/     Cloud Functions (index.ts) and shared/schemas.ts, used by the app too
firebase/*.rules            Firestore and Storage security rules
functions/api/              Cloudflare Pages Function for reverse geocoding
scripts/bootstrap.mjs       Create the first super admin and seed vehicles and generator types
scripts/smoke-test.mjs      End-to-end checks of roles, rules and functions against the emulators
```

## Local development

Requirements: Node 22, Java 21 and the Firebase CLI.

```bash
npm install && npm --prefix firebase/functions install
cp .env.example .env    # set EXPO_PUBLIC_USE_EMULATORS=true and any non-empty API key and app ID
npm run emulators       # terminal 1
npm start               # terminal 2, opens http://localhost:8081
FIRESTORE_EMULATOR_HOST=localhost:8080 FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 node scripts/bootstrap.mjs you@example.com "Your Name"
```

Create the user in the Emulator UI (http://localhost:4000) before bootstrapping. `npm run typecheck`, `npm run build` and `npm run test:e2e` (with the emulators running) are the checks.

## Deploying your own

You need a Firebase project on the Blaze plan and a Cloudflare account.

1. **Point the repo at your project.** Set your project ID in `.firebaserc`, and the bucket you will create under `targets.<project>.storage.trace`. Put `TRACE_BUCKET=<bucket>` in `firebase/functions/.env.<project>`.
2. **Register a Web app** in Firebase (Project settings, Your apps) and copy its values into `.env` from `.env.example`.
3. **Create the database and bucket.**
   ```bash
   firebase firestore:databases:create trace --location=asia-south1
   ```
   Then add a Storage bucket in the Firebase console with the name from step 1.
4. **Deploy rules, indexes and functions.** This touches only the `trace` database, the trace bucket and the `trace` functions codebase. `traceSyncProfile` listens to `users/{uid}` in the `(default)` database, which must be in `asia-south1` like the functions.
   ```bash
   firebase deploy --only functions:trace,firestore,storage --dry-run
   npm run deploy:backend
   ```
5. **Create the first super admin.** They must already have an account in your project's Firebase Auth; later people can be added from the app. This needs Google credentials (`gcloud auth application-default login`).
   ```bash
   npm run functions:build
   node scripts/bootstrap.mjs you@example.com "Your Name"
   ```
6. **Host on Cloudflare Pages.** In the Cloudflare dashboard, create a Pages project with *Connect to Git* on your fork, production branch `main`, build command `npm run build` and output directory `dist`; every push to `main` then deploys. Node 22 comes from `.nvmrc`. Add the `EXPO_PUBLIC_*` values as build variables (with `EXPO_PUBLIC_USE_EMULATORS=false`) and `FIREBASE_PROJECT_ID` as a runtime variable. Add the Maps key as a secret; use a key restricted to the Geocoding API:
   ```bash
   npx wrangler pages secret put GOOGLE_MAPS_API_KEY --project-name <pages-project>
   ```
7. **Allow sign-in from your domain** under Firebase Authentication, Settings, Authorized domains.

Email and password and Google sign-in work on the web. The set-password email uses Firebase's password reset template, which you can reword under Authentication, Templates. When access is removed, function calls are refused at once, and reads stop when the person's token refreshes (within an hour).

## Notes

- Map tiles come from OpenStreetMap's public tile server, which suits light use. For heavy traffic, switch to a tile provider in `src/ui.tsx`.
- Quantities are in kilograms. Dates are calendar days in India Standard Time.

## Licence

[GNU General Public License v3.0](LICENSE).
