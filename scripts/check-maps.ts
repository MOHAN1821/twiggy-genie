/**
 * Verify the Google Maps Platform setup without printing any key.
 *   npm run maps:check
 * Server key (GOOGLE_MAPS_API_KEY in .env): Geocoding API, Places API (New), Routes API.
 * Browser key (VITE_GOOGLE_MAPS_API_KEY in frontend/.env): checked for presence only — it is
 * referrer-restricted, so it must be tested in the browser (address search box / map).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const key = process.env.GOOGLE_MAPS_API_KEY?.trim();
const line = (ok: boolean | null, name: string, msg: string) => console.log(`${ok === null ? '–' : ok ? '✔' : '✘'} ${name.padEnd(26)} ${msg}`);

async function j(url: string, init: RequestInit = {}) {
  const r = await fetch(url, init);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

async function main() {
  const feEnv = path.join(ROOT, 'frontend/.env');
  const browserKey = fs.existsSync(feEnv) && /^VITE_GOOGLE_MAPS_API_KEY=\S+/m.test(fs.readFileSync(feEnv, 'utf8'));
  line(browserKey ? true : null, 'Browser key', browserKey ? 'set in frontend/.env (restart `npx vite` after changing it)' : 'not set → address search uses Twiggy cities, location lookup uses OpenStreetMap, no map');
  if (!key) {
    line(null, 'Server key', 'GOOGLE_MAPS_API_KEY not set → reverse geocoding uses OpenStreetMap; Google Places listings and Routes are off');
    return;
  }
  line(true, 'Server key', 'set');
  const g = await j(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent('MG Road, Bengaluru')}&key=${key}`);
  line(g.body.status === 'OK', 'Geocoding API', g.body.status === 'OK' ? `OK (${g.body.results[0].formatted_address})` : `${g.body.status} ${g.body.error_message ?? ''}`);
  const rv = await j(`https://maps.googleapis.com/maps/api/geocode/json?latlng=17.7253,83.2958&key=${key}`);
  line(rv.body.status === 'OK', 'Reverse geocoding', rv.body.status === 'OK' ? `OK (${rv.body.results[0].formatted_address})` : `${rv.body.status} ${rv.body.error_message ?? ''}`);
  const p = await j('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.displayName' },
    body: JSON.stringify({ textQuery: 'restaurants in Bengaluru', maxResultCount: 1 }),
  });
  line(p.status === 200, 'Places API (New)', p.status === 200 ? `OK (${p.body.places?.[0]?.displayName?.text ?? 'no result'})` : `${p.status} ${p.body.error?.message ?? ''}`);
  const r = await j('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.duration' },
    body: JSON.stringify({ origin: { location: { latLng: { latitude: 12.9716, longitude: 77.5946 } } }, destination: { location: { latLng: { latitude: 12.9352, longitude: 77.6245 } } }, travelMode: 'DRIVE' }),
  });
  line(r.status === 200, 'Routes API', r.status === 200 ? `OK (${r.body.routes?.[0]?.duration})` : `${r.status} ${r.body.error?.message ?? ''}`);
  console.log('\nIf something says REQUEST_DENIED / PERMISSION_DENIED: enable that API in Google Cloud Console → APIs & Services → Library, make sure billing is on, and that the key\'s "API restrictions" include it.');
}
main().catch((e) => {
  console.error('Check failed:', e.message);
  process.exit(1);
});
