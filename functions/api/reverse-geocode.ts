// Cloudflare Pages Function: turns GPS into a street address with a Maps key kept as a Cloudflare secret.
import { createRemoteJWKSet, jwtVerify } from 'jose';

interface Env {
  GOOGLE_MAPS_API_KEY: string;
  FIREBASE_PROJECT_ID: string;
}

const JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const ROLES = new Set(['super_admin', 'supervisor', 'viewer']);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

interface GeocodeComponent {
  long_name: string;
  types: string[];
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.GOOGLE_MAPS_API_KEY) return json({ error: 'Reverse geocoding is not configured' }, 503);

  const token = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!token) return json({ error: 'Sign in required' }, 401);
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    if (!ROLES.has(String(payload.traceRole ?? ''))) return json({ error: 'No access' }, 403);
  } catch {
    return json({ error: 'Invalid sign-in' }, 401);
  }

  const url = new URL(request.url);
  const lat = Number(url.searchParams.get('lat'));
  const lng = Number(url.searchParams.get('lng'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return json({ error: 'Invalid coordinates' }, 400);
  }

  const google = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  google.searchParams.set('latlng', `${lat},${lng}`);
  google.searchParams.set('key', env.GOOGLE_MAPS_API_KEY);
  google.searchParams.set('language', 'en');
  const res = await fetch(google);
  if (!res.ok) return json({ error: 'Geocoding failed' }, 502);
  const data = (await res.json()) as {
    status: string;
    results?: { formatted_address: string; address_components: GeocodeComponent[] }[];
  };
  const first = data.results?.[0];
  if (data.status !== 'OK' || !first) return json({ address: null });

  // Drop plus codes, city, state, country and PIN so the result reads like a local address line.
  const skip = new Set([
    'plus_code',
    'locality',
    'administrative_area_level_1',
    'administrative_area_level_2',
    'administrative_area_level_3',
    'country',
    'postal_code',
  ]);
  const parts = first.address_components.filter((c) => !c.types.some((t) => skip.has(t))).map((c) => c.long_name);
  const short = [...new Set(parts)].join(', ');

  return json({ address: short || first.formatted_address, formatted: first.formatted_address });
};
