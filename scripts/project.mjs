import { readFileSync } from 'node:fs';

const rc = JSON.parse(readFileSync(new URL('../.firebaserc', import.meta.url), 'utf8'));

/** Firebase project ID: GCLOUD_PROJECT if set, otherwise the default in .firebaserc. */
export const projectId = process.env.GCLOUD_PROJECT || rc.projects?.default;

/** The Storage bucket mapped to the "trace" target in .firebaserc. */
export const traceBucket = process.env.TRACE_BUCKET || rc.targets?.[projectId]?.storage?.trace?.[0];

if (!projectId) throw new Error('No Firebase project: set GCLOUD_PROJECT or a default in .firebaserc');
