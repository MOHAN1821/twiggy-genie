/**
 * The ONLY cities Twiggy serves. Every address, profile, search, menu, cart and Genie tool call is checked against
 * this list (one source of truth). Restaurant/menu data come from the imported dataset only — a supported city with
 * no imported restaurants (Visakhapatnam today) is served honestly with zero partner menus, never with invented ones.
 */
import 'dotenv/config';
import { AppError } from '../utils/errors.js';
import { cityKey, matchServedCity } from './city.js';

export interface SupportedCity {
  city: string;
  cityKey: string;
  state: string;
  /** India Post PIN codes of the city and its suburbs */
  pinPattern: RegExp;
  pinHint: string;
  center: { lat: number; lng: number };
  /** metropolitan radius: a locality inside it belongs to the city even if a geocoder names its municipality */
  radiusKm: number;
}

/** Known cities: state, PIN pattern, centre, metro radius. The default seven are first: the official dataset's six cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune) plus Visakhapatnam (real partner menus). */
const KNOWN_CITIES: readonly SupportedCity[] = [
  { city: 'Visakhapatnam', cityKey: 'visakhapatnam', state: 'Andhra Pradesh', pinPattern: /^53[01]\d{3}$/, pinHint: '530xxx–531xxx', center: { lat: 17.6868, lng: 83.2185 }, radiusKm: 30 },
  { city: 'Bengaluru', cityKey: 'bengaluru', state: 'Karnataka', pinPattern: /^56[0-2]\d{3}$/, pinHint: '560xxx–562xxx', center: { lat: 12.9716, lng: 77.5946 }, radiusKm: 35 },
  { city: 'Chennai', cityKey: 'chennai', state: 'Tamil Nadu', pinPattern: /^60[0-3]\d{3}$/, pinHint: '600xxx–603xxx', center: { lat: 13.0827, lng: 80.2707 }, radiusKm: 35 },
  { city: 'New Delhi', cityKey: 'new delhi', state: 'Delhi', pinPattern: /^110\d{3}$/, pinHint: '110xxx', center: { lat: 28.6139, lng: 77.209 }, radiusKm: 30 },
  { city: 'Mumbai', cityKey: 'mumbai', state: 'Maharashtra', pinPattern: /^40[01]\d{3}$/, pinHint: '400xxx–401xxx', center: { lat: 19.076, lng: 72.8777 }, radiusKm: 40 },
  { city: 'Hyderabad', cityKey: 'hyderabad', state: 'Telangana', pinPattern: /^50[0-2]\d{3}$/, pinHint: '500xxx–502xxx', center: { lat: 17.385, lng: 78.4867 }, radiusKm: 35 },
  { city: 'Pune', cityKey: 'pune', state: 'Maharashtra', pinPattern: /^41[1-2]\d{3}$/, pinHint: '411xxx–412xxx', center: { lat: 18.5204, lng: 73.8567 }, radiusKm: 30 },
  // used only when SUPPORTED_CITIES in .env names them (e.g. to match the official challenge dataset)
  { city: 'Kolkata', cityKey: 'kolkata', state: 'West Bengal', pinPattern: /^7[01]\d{4}$/, pinHint: '700xxx–711xxx', center: { lat: 22.5726, lng: 88.3639 }, radiusKm: 30 },
  { city: 'Ahmedabad', cityKey: 'ahmedabad', state: 'Gujarat', pinPattern: /^38[0-2]\d{3}$/, pinHint: '380xxx–382xxx', center: { lat: 23.0225, lng: 72.5714 }, radiusKm: 30 },
  { city: 'Jaipur', cityKey: 'jaipur', state: 'Rajasthan', pinPattern: /^30[23]\d{3}$/, pinHint: '302xxx–303xxx', center: { lat: 26.9124, lng: 75.7873 }, radiusKm: 30 },
  { city: 'Lucknow', cityKey: 'lucknow', state: 'Uttar Pradesh', pinPattern: /^22[6-7]\d{3}$/, pinHint: '226xxx–227xxx', center: { lat: 26.8467, lng: 80.9462 }, radiusKm: 30 },
  { city: 'Chandigarh', cityKey: 'chandigarh', state: 'Chandigarh', pinPattern: /^1(60|40|34)\d{3}$/, pinHint: '160xxx', center: { lat: 30.7333, lng: 76.7794 }, radiusKm: 25 },
  { city: 'Gurgaon', cityKey: 'gurgaon', state: 'Haryana', pinPattern: /^12[2]\d{3}$/, pinHint: '122xxx', center: { lat: 28.4595, lng: 77.0266 }, radiusKm: 25 },
  { city: 'Kochi', cityKey: 'kochi', state: 'Kerala', pinPattern: /^68[2-3]\d{3}$/, pinHint: '682xxx–683xxx', center: { lat: 9.9312, lng: 76.2673 }, radiusKm: 25 },
  { city: 'Indore', cityKey: 'indore', state: 'Madhya Pradesh', pinPattern: /^45[2-3]\d{3}$/, pinHint: '452xxx–453xxx', center: { lat: 22.7196, lng: 75.8577 }, radiusKm: 25 },
];

/**
 * The served cities. Default: Visakhapatnam, Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad.
 * To match another dataset set SUPPORTED_CITIES in .env, e.g. "Bengaluru,Mumbai,New Delhi,Hyderabad,Chennai,Pune".
 * A city not in the table above is written "City:State" (any 6-digit PIN accepted; no locality radius).
 */
function configuredCities(): SupportedCity[] {
  const raw = (process.env.SUPPORTED_CITIES ?? '').trim();
  const defaults = KNOWN_CITIES.slice(0, 7) as SupportedCity[];
  if (!raw) return defaults;
  const out: SupportedCity[] = [];
  for (const part of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    const [name, state] = part.split(':').map((x) => x.trim());
    const known = matchServedCity(name, KNOWN_CITIES as SupportedCity[]);
    if (known) out.push(known);
    else if (state) out.push({ city: name, cityKey: cityKey(name), state, pinPattern: /^[1-9]\d{5}$/, pinHint: '6 digits', center: { lat: NaN, lng: NaN }, radiusKm: 0 });
    else throw new Error(`SUPPORTED_CITIES: unknown city "${name}" — write it as "${name}:<State>"`);
  }
  return out.length ? out : defaults;
}

export const SUPPORTED_CITIES: readonly SupportedCity[] = configuredCities();

/** Well-known localities (real place names) for cities where our restaurant data has none to learn from. */
export const KNOWN_LOCALITIES: Record<string, string[]> = {
  visakhapatnam: ['Gajuwaka', 'MVP Colony', 'Madhurawada', 'Dwaraka Nagar', 'Rushikonda', 'Seethammadhara', 'Pendurthi', 'Simhachalam', 'Maddilapalem', 'Siripuram', 'Akkayyapalem', 'Kommadi', 'Madhavadara', 'Marripalem', 'Gopalapatnam', 'Steel Plant', 'Beach Road', 'Daba Gardens', 'Asilmetta', 'Yendada', 'PM Palem', 'NAD Junction', 'Kancharapalem', 'Murali Nagar', 'Lawsons Bay Colony'],
};

export const SUPPORTED_CITY_NAMES = SUPPORTED_CITIES.map((c) => c.city);
export const SUPPORTED_CITY_KEYS = new Set(SUPPORTED_CITIES.map((c) => c.cityKey));
export const supportedCityList = () => SUPPORTED_CITY_NAMES.join(', ');

/** "vizag", "Bangalore", "hyderbad", "Bengaluru Urban" → the supported city; anything else → null (never a substitute). */
export function supportedCity(raw: string | null | undefined): SupportedCity | null {
  if (!raw || !String(raw).trim()) return null;
  return matchServedCity(raw, SUPPORTED_CITIES as SupportedCity[]);
}

export const isSupportedCityKey = (key: string | null | undefined) => !!key && SUPPORTED_CITY_KEYS.has(key);

export function unsupportedCityError(raw: string | null | undefined): AppError {
  const what = String(raw ?? '').trim();
  return new AppError(
    'UNSUPPORTED_CITY',
    `Twiggy delivers only in ${supportedCityList()}.${what ? ` "${what}" isn't one of them —` : ''} please choose one of these cities.`,
    422,
    { supportedCities: SUPPORTED_CITY_NAMES },
  );
}

/** Canonical supported city or a 422 UNSUPPORTED_CITY error. */
export function requireSupportedCity(raw: string | null | undefined): SupportedCity {
  const c = supportedCity(raw);
  if (!c) throw unsupportedCityError(raw);
  return c;
}

/** Field errors for an address in a supported city (state follows the city; PIN must belong to it). */
export function addressCityProblems(a: { city?: string; state?: string; pincode?: string }): Record<string, string> {
  const e: Record<string, string> = {};
  const c = supportedCity(a.city);
  if (!c) {
    e.city = `Choose one of: ${supportedCityList()}`;
    return e;
  }
  if (a.state && cityKey(a.state) !== cityKey(c.state) && a.state.trim().toLowerCase() !== c.state.toLowerCase()) e.state = `${c.city} is in ${c.state}`;
  if (a.pincode && !c.pinPattern.test(a.pincode.trim())) e.pincode = `${a.pincode} is not a ${c.city} PIN code (${c.pinHint})`;
  return e;
}

const toRad = (d: number) => (d * Math.PI) / 180;
function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const h = Math.sin(toRad(b.lat - a.lat) / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** The supported city whose metropolitan area contains these coordinates (nearest centre), or null. */
export function supportedCityForCoordinates(lat: number | null | undefined, lng: number | null | undefined): SupportedCity | null {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  let best: SupportedCity | null = null;
  let bestD = Infinity;
  for (const c of SUPPORTED_CITIES) {
    if (!Number.isFinite(c.center.lat)) continue; // a city from .env without a known centre
    const d = km({ lat, lng }, c.center);
    if (d <= c.radiusKm && d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/** A geocoded place → supported city: by its city name, else by its coordinates (localities such as Gachibowli, Gajuwaka, Andheri). */
export function supportedCityForPlace(p: { city?: string | null; lat?: number | null; lng?: number | null }): SupportedCity | null {
  return supportedCity(p.city) ?? supportedCityForCoordinates(p.lat, p.lng);
}
