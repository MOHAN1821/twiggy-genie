/**
 * Geography helpers: geocoding (Google Geocoding API when GOOGLE_MAPS_API_KEY is set, otherwise
 * OpenStreetMap Nominatim when enabled), and "nearest served city" suggestions.
 *
 * SERVED_CITY_CENTRES are approximate public city-centre coordinates for the cities that exist in
 * the imported restaurant dataset. They are used ONLY to suggest nearby cities a user may browse —
 * never to change the user's city or to compute a delivery distance.
 */
import { env } from '../config/env.js';
import { cityKey } from './city.js';
import { haversineKm, registerCityCentres, type GeoPoint } from './eta.js';

export const SERVED_CITY_CENTRES: Record<string, GeoPoint> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  'new delhi': { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  kolkata: { lat: 22.5726, lng: 88.3639 },
  ahmedabad: { lat: 23.0225, lng: 72.5714 },
  jaipur: { lat: 26.9124, lng: 75.7873 },
  lucknow: { lat: 26.8467, lng: 80.9462 },
  chandigarh: { lat: 30.7333, lng: 76.7794 },
  indore: { lat: 22.7196, lng: 75.8577 },
  patna: { lat: 25.5941, lng: 85.1376 },
  bhubaneswar: { lat: 20.2961, lng: 85.8245 },
  gurgaon: { lat: 28.4595, lng: 77.0266 },
  kochi: { lat: 9.9312, lng: 76.2673 },
  ranchi: { lat: 23.3441, lng: 85.3096 },
  guwahati: { lat: 26.1445, lng: 91.7362 },
  raipur: { lat: 21.2514, lng: 81.6296 },
  dehradun: { lat: 30.3165, lng: 78.0322 },
  shimla: { lat: 31.1048, lng: 77.1734 },
  panaji: { lat: 15.4909, lng: 73.8278 },
  srinagar: { lat: 34.0837, lng: 74.7973 },
  agartala: { lat: 23.8315, lng: 91.2868 },
  imphal: { lat: 24.817, lng: 93.9368 },
  shillong: { lat: 25.5788, lng: 91.8933 },
  kohima: { lat: 25.6751, lng: 94.1086 },
  aizawl: { lat: 23.7271, lng: 92.7176 },
  gangtok: { lat: 27.3389, lng: 88.6065 },
};

registerCityCentres(Object.entries(SERVED_CITY_CENTRES), false);

export interface GeocodeResult {
  lat: number;
  lng: number;
  formatted: string;
  city: string;
  state: string;
  pincode: string;
  locality: string;
  source: 'google' | 'nominatim';
}

const cache = new Map<string, { at: number; value: GeocodeResult | null }>();
const TTL = 24 * 3600 * 1000;

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 4000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...init, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** "Visakhapatnam District" → "Visakhapatnam" (OpenStreetMap often returns only the district for a PIN code). */
const cleanPlace = (s: string) => String(s).replace(/\s+(district|taluk|tehsil|mandal|division)$/i, '').trim();

export function geocodingAvailable(): 'google' | 'nominatim' | null {
  if (env.GOOGLE_MAPS_API_KEY) return 'google';
  if (env.NOMINATIM_ENABLED) return 'nominatim';
  return null;
}

/** Forward geocode a free-text place ("Bobbili, Andhra Pradesh"). Returns null when unavailable or not found. */
export async function geocode(query: string): Promise<GeocodeResult | null> {
  const q = query.trim().slice(0, 200);
  if (!q) return null;
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  let value: GeocodeResult | null = null;
  try {
    if (env.GOOGLE_MAPS_API_KEY) {
      const d = await fetchJson(`https://maps.googleapis.com/maps/api/geocode/json?region=in&address=${encodeURIComponent(q)}&key=${env.GOOGLE_MAPS_API_KEY}`);
      const r = d.results?.[0];
      if (r) {
        const comp = (t: string) => r.address_components?.find((c: any) => c.types.includes(t))?.long_name ?? '';
        value = {
          lat: r.geometry.location.lat,
          lng: r.geometry.location.lng,
          formatted: r.formatted_address,
          city: comp('locality') || comp('administrative_area_level_3') || comp('administrative_area_level_2'),
          state: comp('administrative_area_level_1'),
          pincode: comp('postal_code'),
          locality: comp('sublocality_level_1') || comp('sublocality') || comp('neighborhood'),
          source: 'google',
        };
      }
    } else if (env.NOMINATIM_ENABLED) {
      const pin = q.match(/^\s*([1-9]\d{5})\s*$/)?.[1];
      const params = pin ? `postalcode=${pin}&country=India` : `countrycodes=in&q=${encodeURIComponent(q)}`;
      const d = await fetchJson(`https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=1&${params}`, {
        headers: { 'User-Agent': 'TwiggyGenie/1.0 (India AI Open challenge demo)', Accept: 'application/json' },
      });
      const r = d?.[0];
      if (r) {
        const a = r.address ?? {};
        value = {
          lat: Number(r.lat),
          lng: Number(r.lon),
          formatted: r.display_name,
          city: cleanPlace(a.city ?? a.town ?? a.village ?? a.city_district ?? a.state_district ?? a.county ?? ''),
          state: a.state ?? '',
          pincode: (a.postcode ?? '').replace(/\s/g, ''),
          locality: a.suburb ?? a.neighbourhood ?? '',
          source: 'nominatim',
        };
      }
    }
  } catch {
    return null; // network failure → no guess, and not cached (it may work on the next try)
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

export interface ReverseResult {
  house: string;
  building: string;
  street: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  formatted: string;
  source: 'google' | 'nominatim';
}

/**
 * Coordinates → address. Google Geocoding API when GOOGLE_MAPS_API_KEY is set (key stays on the server),
 * otherwise OpenStreetMap Nominatim when enabled. Returns { result: null, error } on any failure — never a guess.
 */
export async function reverseGeocode(lat: number, lng: number): Promise<{ provider: 'google' | 'nominatim' | null; result: ReverseResult | null; error?: string }> {
  const key = `rev:${lat.toFixed(5)},${lng.toFixed(5)}`;
  const hit = revCache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  let out: { provider: 'google' | 'nominatim' | null; result: ReverseResult | null; error?: string } = { provider: null, result: null, error: 'No geocoding provider configured' };
  if (env.GOOGLE_MAPS_API_KEY) {
    try {
      const d = await fetchJson(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&region=in&language=en&key=${env.GOOGLE_MAPS_API_KEY}`, {}, 6000);
      if (d.status !== 'OK') out = { provider: 'google', result: null, error: `Google Geocoding: ${d.status}${d.error_message ? ` — ${d.error_message}` : ''}` };
      else {
        const r = d.results[0];
        const comp = (...t: string[]) => {
          for (const x of t) {
            const c = r.address_components?.find((c: any) => c.types.includes(x));
            if (c) return c.long_name as string;
          }
          return '';
        };
        out = {
          provider: 'google',
          result: {
            house: comp('street_number', 'subpremise'),
            building: comp('premise'),
            street: comp('route'),
            locality: comp('sublocality_level_1', 'sublocality', 'neighborhood'),
            city: comp('locality', 'administrative_area_level_3', 'administrative_area_level_2'),
            state: comp('administrative_area_level_1'),
            pincode: comp('postal_code').replace(/\s/g, ''),
            formatted: r.formatted_address,
            source: 'google',
          },
        };
      }
    } catch (e) {
      out = { provider: 'google', result: null, error: `Google Geocoding request failed: ${(e as Error).message}` };
    }
  }
  if (!out.result && env.NOMINATIM_ENABLED) {
    try {
      const d = await fetchJson(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`, {
        headers: { 'User-Agent': 'TwiggyGenie/1.0 (India AI Open challenge demo)', Accept: 'application/json', 'Accept-Language': 'en' },
      });
      const a = d?.address;
      if (a)
        out = {
          provider: 'nominatim',
          result: {
            house: a.house_number ?? '',
            building: a.building ?? a.amenity ?? '',
            street: a.road ?? a.pedestrian ?? '',
            locality: a.suburb ?? a.neighbourhood ?? a.quarter ?? a.city_district ?? '',
            city: cleanPlace(a.city ?? a.town ?? a.village ?? a.municipality ?? a.state_district ?? a.county ?? ''),
            state: a.state ?? '',
            pincode: String(a.postcode ?? '').replace(/\s/g, ''),
            formatted: d.display_name ?? '',
            source: 'nominatim',
          },
          // keep a Google error visible (e.g. API not enabled); nothing to report otherwise
          error: env.GOOGLE_MAPS_API_KEY ? out.error : undefined,
        };
    } catch (e) {
      if (!out.error || !env.GOOGLE_MAPS_API_KEY) out = { provider: 'nominatim', result: null, error: `OpenStreetMap lookup failed: ${(e as Error).message}` };
    }
  }
  if (out.result) revCache.set(key, { at: Date.now(), value: out });
  return out;
}
const revCache = new Map<string, { at: number; value: any }>();

export interface NearbyCity {
  city: string;
  distanceKm: number;
}

/**
 * Served cities nearest to a point. If no point is given we try to geocode the city name.
 * Returns [] when the location cannot be established (we never guess).
 */
export async function nearestServedCities(
  servedCities: Array<{ city: string; cityKey: string }>,
  opts: { city?: string; lat?: number | null; lng?: number | null; limit?: number; maxKm?: number },
): Promise<{ origin: GeoPoint | null; method: 'coordinates' | 'geocoded' | 'none'; cities: NearbyCity[] }> {
  let origin: GeoPoint | null = null;
  let method: 'coordinates' | 'geocoded' | 'none' = 'none';
  if (typeof opts.lat === 'number' && typeof opts.lng === 'number') {
    origin = { lat: opts.lat, lng: opts.lng };
    method = 'coordinates';
  } else if (opts.city) {
    const known = SERVED_CITY_CENTRES[cityKey(opts.city)];
    if (known) {
      origin = known;
      method = 'coordinates';
    } else {
      const g = await geocode(`${opts.city}, India`);
      if (g) {
        origin = { lat: g.lat, lng: g.lng };
        method = 'geocoded';
      }
    }
  }
  if (!origin) return { origin: null, method: 'none', cities: [] };
  const cities = servedCities
    .map((c) => ({ c, centre: SERVED_CITY_CENTRES[c.cityKey] }))
    .filter((x) => x.centre)
    .map((x) => ({ city: x.c.city, distanceKm: Math.round(haversineKm(origin!, x.centre!)) }))
    .filter((x) => x.distanceKm > 1 && x.distanceKm <= (opts.maxKm ?? 80))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, opts.limit ?? 3);
  return { origin, method, cities };
}

/**
 * Google Routes API (computeRoutes) driving time in minutes between two points.
 * Used only when GOOGLE_MAPS_API_KEY is set AND both points have real coordinates. null on any failure.
 */
export async function routeMinutes(from: GeoPoint, to: GeoPoint): Promise<{ minutes: number; km: number } | null> {
  if (!env.GOOGLE_MAPS_API_KEY || !env.GOOGLE_ROUTES_ENABLED) return null;
  try {
    const d = await fetchJson(
      'https://routes.googleapis.com/directions/v2:computeRoutes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY, 'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters' },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
          destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
          travelMode: 'TWO_WHEELER',
          routingPreference: 'TRAFFIC_AWARE',
        }),
      },
      5000,
    );
    const r = d.routes?.[0];
    if (!r) return null;
    return { minutes: Math.round(parseInt(String(r.duration).replace('s', ''), 10) / 60), km: Math.round((r.distanceMeters / 1000) * 10) / 10 };
  } catch {
    return null;
  }
}

// External restaurant discovery (Google Places / OpenStreetMap listings) was removed: Twiggy shows only its own
// partner restaurants and Twiggy Mart. Geocoding below is used only to read the user's own delivery address.

export interface PlaceSuggestion {
  label: string;
  sub: string;
  house: string;
  street: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  lat: number | null;
  lng: number | null;
  placeId?: string;
  source: 'google' | 'photon';
}

export async function suggestPlaces(q: string, near?: GeoPoint | null): Promise<{ provider: 'google' | 'photon' | null; suggestions: PlaceSuggestion[]; error?: string }> {
  const text = q.trim().slice(0, 120);
  if (text.length < 2) return { provider: null, suggestions: [] };
  try {
    if (env.GOOGLE_MAPS_API_KEY) {
      const d = await fetchJson('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY },
        body: JSON.stringify({ input: text, includedRegionCodes: ['in'], languageCode: 'en', ...(near ? { locationBias: { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 50000 } } } : {}) }),
      }, 5000);
      return {
        provider: 'google',
        suggestions: (d.suggestions ?? []).filter((s: any) => s.placePrediction).slice(0, 6).map((s: any) => ({
          label: s.placePrediction.structuredFormat?.mainText?.text ?? s.placePrediction.text?.text,
          sub: s.placePrediction.structuredFormat?.secondaryText?.text ?? '',
          house: '', street: '', locality: '', city: '', state: '', pincode: '', lat: null, lng: null,
          placeId: s.placePrediction.placeId,
          source: 'google' as const,
        })),
      };
    }
    if (!env.NOMINATIM_ENABLED) return { provider: null, suggestions: [] };
    const bias = near ? `&lat=${near.lat}&lon=${near.lng}` : '&lat=20.6&lon=79.0';
    const d = await fetchJson(`https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&limit=10&lang=en${bias}`, { headers: { 'User-Agent': 'TwiggyGenie/1.0' } }, 5000);
    const out: PlaceSuggestion[] = [];
    for (const f of d.features ?? []) {
      const p = f.properties ?? {};
      if (p.countrycode !== 'IN') continue;
      const city = p.city ?? (['city', 'town', 'village', 'hamlet'].includes(p.osm_value) ? p.name : '') ?? '';
      const label = p.name ?? [p.housenumber, p.street].filter(Boolean).join(' ');
      out.push({
        label,
        sub: [p.street && p.name !== p.street ? p.street : '', p.district ?? p.locality, city && city !== label ? city : '', p.county, p.state, p.postcode].filter(Boolean).join(', '),
        house: p.housenumber ?? '',
        street: p.street ?? (p.osm_key === 'highway' ? p.name : '') ?? '',
        locality: p.district ?? p.locality ?? (p.osm_value === 'suburb' || p.osm_value === 'neighbourhood' ? p.name : '') ?? '',
        city: city || p.county?.replace(/\s+(Mandal|Taluk|Tehsil|Block)$/i, '') || '',
        state: p.state ?? '',
        pincode: String(p.postcode ?? '').replace(/\s/g, ''),
        lat: f.geometry?.coordinates?.[1] ?? null,
        lng: f.geometry?.coordinates?.[0] ?? null,
        source: 'photon',
      });
      if (out.length >= 6) break;
    }
    return { provider: 'photon', suggestions: out };
  } catch (e) {
    return { provider: env.GOOGLE_MAPS_API_KEY ? 'google' : 'photon', suggestions: [], error: (e as Error).message };
  }
}

/** Google Place Details for an autocomplete pick → address fields + coordinates. */
export async function placeDetails(placeId: string): Promise<PlaceSuggestion | null> {
  if (!env.GOOGLE_MAPS_API_KEY) return null;
  try {
    const p = await fetchJson(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`, { headers: { 'X-Goog-Api-Key': env.GOOGLE_MAPS_API_KEY, 'X-Goog-FieldMask': 'addressComponents,location,formattedAddress,displayName' } }, 5000);
    const get = (...t: string[]) => {
      for (const x of t) {
        const c = (p.addressComponents ?? []).find((c: any) => c.types.includes(x));
        if (c) return c.longText as string;
      }
      return '';
    };
    return {
      label: p.displayName?.text ?? '',
      sub: p.formattedAddress ?? '',
      house: get('street_number', 'subpremise'),
      street: get('route'),
      locality: get('sublocality_level_1', 'sublocality', 'neighborhood'),
      city: get('locality', 'administrative_area_level_3', 'administrative_area_level_2'),
      state: get('administrative_area_level_1'),
      pincode: get('postal_code').replace(/\s/g, ''),
      lat: p.location?.latitude ?? null,
      lng: p.location?.longitude ?? null,
      placeId,
      source: 'google',
    };
  } catch {
    return null;
  }
}
