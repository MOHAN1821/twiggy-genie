import { env } from '../config/env.js';

/**
 * Deterministic delivery ETA.
 *
 *   ETA (min) = preparation time + travel time
 *   travel    = DISPATCH_BUFFER_MIN + distanceKm * TRAVEL_MIN_PER_KM   (defaults: 5 + 3 min/km ≈ 20 km/h)
 *
 * Distance:
 *  - If both restaurant and customer have coordinates -> haversine (great-circle) km.
 *  - Otherwise (the supplied real dataset has NO coordinates) -> a documented, deterministic
 *    ESTIMATE derived from a hash of (restaurant locality, customer locality): 0.8–1.6 km when the
 *    localities match, else 1.5–8.4 km. Same inputs always give the same distance, so evaluation is
 *    repeatable. This is clearly labelled `distanceMethod: "estimated"` in every API response.
 */
export interface GeoPoint {
  lat: number;
  lng: number;
}
export interface DistanceResult {
  km: number;
  method: 'haversine' | 'city_centre' | 'estimated';
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** City centres by cityKey: centroid of restaurants with coordinates (data-driven) or a known public centre. */
const CITY_CENTRES = new Map<string, GeoPoint>();
export function registerCityCentres(entries: Array<[string, GeoPoint]>, override = true) {
  for (const [k, p] of entries) if (override || !CITY_CENTRES.has(k)) CITY_CENTRES.set(k, p);
}

export function distanceKm(
  restaurant: { restaurantId: string; locality?: string | null; coordinates?: GeoPoint | null },
  customer: { locality?: string | null; lat?: number | null; lng?: number | null; cityKey?: string | null } | null,
): DistanceResult {
  if (restaurant.coordinates && customer && typeof customer.lat === 'number' && typeof customer.lng === 'number') {
    return { km: Math.round(haversineKm(restaurant.coordinates, { lat: customer.lat, lng: customer.lng }) * 10) / 10, method: 'haversine' };
  }
  // Restaurant has real coordinates but the customer gave only a city: measure from the city centre.
  const centre = customer?.cityKey ? CITY_CENTRES.get(customer.cityKey) : undefined;
  if (restaurant.coordinates && centre) {
    return { km: Math.max(0.5, Math.round(haversineKm(restaurant.coordinates, centre) * 10) / 10), method: 'city_centre' };
  }
  const rLoc = (restaurant.locality ?? '').toLowerCase().trim();
  const cLoc = (customer?.locality ?? '').toLowerCase().trim();
  const h = fnv1a(`${restaurant.restaurantId}|${cLoc}`);
  if (rLoc && cLoc && rLoc === cLoc) return { km: 0.8 + (h % 9) / 10, method: 'estimated' };
  return { km: 1.5 + (h % 70) / 10, method: 'estimated' };
}

export function travelMinutes(km: number): number {
  return env.DISPATCH_BUFFER_MIN + km * env.TRAVEL_MIN_PER_KM;
}

export function etaMinutes(prepMinutes: number, km: number): number {
  return Math.round(prepMinutes + travelMinutes(km));
}
