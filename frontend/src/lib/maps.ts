/**
 * Google Maps Platform in the browser (Maps JavaScript API + Places Autocomplete + Geocoder).
 *
 * Configure a BROWSER key restricted by HTTP referrer in frontend/.env:
 *   VITE_GOOGLE_MAPS_API_KEY=...
 * Without a key every helper returns null and the UI falls back to the built-in address search,
 * the browser's geolocation + OpenStreetMap reverse lookup, and no map.
 */
export const MAPS_KEY: string = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() ?? '';
export const mapsConfigured = () => !!MAPS_KEY;

let loading: Promise<any | null> | null = null;

export function loadGoogleMaps(): Promise<any | null> {
  if (!MAPS_KEY || typeof window === 'undefined') return Promise.resolve(null);
  const w = window as any;
  if (w.google?.maps?.Map) return Promise.resolve(w.google);
  if (loading) return loading;
  loading = new Promise((resolve) => {
    const cb = '__twiggyMapsReady';
    w[cb] = () => resolve(w.google ?? null);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(MAPS_KEY)}&libraries=places,geocoding&v=weekly&region=IN&loading=async&callback=${cb}`;
    s.async = true;
    s.onerror = () => resolve(null);
    // Google calls this on an invalid/unauthorised key
    w.gm_authFailure = () => resolve(null);
    document.head.appendChild(s);
    setTimeout(() => resolve(w.google?.maps?.Map ? w.google : null), 10000);
  });
  return loading;
}

export interface ParsedAddress {
  house?: string;
  street?: string;
  building?: string;
  locality?: string;
  city?: string;
  state?: string;
  pincode?: string;
  lat?: number;
  lng?: number;
}

/** Normalise Google address components (legacy {long_name,types} or new {longText,types}). */
export function parseGoogleComponents(components: any[] = [], location?: { lat: number; lng: number } | null): ParsedAddress {
  const get = (...types: string[]) => {
    for (const t of types) {
      const c = components.find((x) => (x.types ?? []).includes(t));
      if (c) return (c.longText ?? c.long_name ?? '') as string;
    }
    return '';
  };
  return {
    house: get('street_number', 'subpremise'),
    building: get('premise'),
    street: get('route'),
    locality: get('sublocality_level_1', 'sublocality', 'neighborhood'),
    city: get('locality', 'administrative_area_level_3', 'administrative_area_level_2'),
    state: get('administrative_area_level_1'),
    pincode: get('postal_code').replace(/\s/g, ''),
    ...(location ? { lat: location.lat, lng: location.lng } : {}),
  };
}

const latLng = (l: any) => (l ? { lat: typeof l.lat === 'function' ? l.lat() : l.lat, lng: typeof l.lng === 'function' ? l.lng() : l.lng } : null);

/** Google reverse geocoding (Geocoding API). null when unavailable. */
export async function googleReverseGeocode(lat: number, lng: number): Promise<ParsedAddress | null> {
  const g = await loadGoogleMaps();
  if (!g?.maps?.Geocoder) return null;
  try {
    const { results } = await new g.maps.Geocoder().geocode({ location: { lat, lng } });
    return results?.[0] ? parseGoogleComponents(results[0].address_components, { lat, lng }) : null;
  } catch {
    return null;
  }
}

/**
 * Attach Places Autocomplete to a container. Uses the new PlaceAutocompleteElement when available,
 * otherwise the legacy Autocomplete on a plain input. Returns a cleanup function, or null if Maps is unavailable.
 */
export async function attachPlacesAutocomplete(container: HTMLElement, onPick: (a: ParsedAddress & { formatted?: string }) => void): Promise<(() => void) | null> {
  const g = await loadGoogleMaps();
  if (!g?.maps?.places) return null;
  const places = g.maps.places;
  if (places.PlaceAutocompleteElement) {
    const el = new places.PlaceAutocompleteElement({ includedRegionCodes: ['in'] });
    el.setAttribute('placeholder', 'Search for area, street name…');
    el.style.width = '100%';
    const handler = async (ev: any) => {
      try {
        // 'gmp-select' (current API: ev.placePrediction) and 'gmp-placeselect' (older: ev.place)
        const place = ev.placePrediction?.toPlace ? ev.placePrediction.toPlace() : ev.place;
        if (!place) return;
        await place.fetchFields({ fields: ['addressComponents', 'location', 'formattedAddress'] });
        onPick({ ...parseGoogleComponents(place.addressComponents, latLng(place.location)), formatted: place.formattedAddress });
      } catch {
        /* ignore — user can type manually */
      }
    };
    el.addEventListener('gmp-select', handler);
    el.addEventListener('gmp-placeselect', handler);
    container.appendChild(el);
    return () => el.remove();
  }
  const input = document.createElement('input');
  input.className = 'input';
  input.placeholder = 'Search for area, street name…';
  container.appendChild(input);
  const ac = new places.Autocomplete(input, { componentRestrictions: { country: 'in' }, fields: ['address_components', 'geometry', 'formatted_address'] });
  ac.addListener('place_changed', () => {
    const p = ac.getPlace();
    onPick({ ...parseGoogleComponents(p.address_components, latLng(p.geometry?.location)), formatted: p.formatted_address });
  });
  return () => input.remove();
}

/** Official keyless Google Maps URL (opens Google Maps search for a place). */
export const googleMapsSearchUrl = (query: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
