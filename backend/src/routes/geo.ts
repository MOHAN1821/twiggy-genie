import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { requireAuth, uid } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { defaultAddress, listCities, loadUser } from '../services/catalogService.js';
import { geocode, geocodingAvailable, nearestServedCities, placeDetails, reverseGeocode, suggestPlaces } from '../domain/geo.js';
import { cityKey } from '../domain/city.js';
import { Errors } from '../utils/errors.js';

export const geoRouter = Router();

/** Which location services are configured (no secrets returned). */
geoRouter.get('/config', (_req, res) => {
  res.json({ ok: true, googleMaps: !!env.GOOGLE_MAPS_API_KEY, geocoding: geocodingAvailable(), routes: !!env.GOOGLE_MAPS_API_KEY && env.GOOGLE_ROUTES_ENABLED });
});

geoRouter.get('/geocode', requireAuth, async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(2).max(200) }), req.query);
  const provider = geocodingAvailable();
  if (!provider) return res.json({ ok: true, available: false, result: null });
  res.json({ ok: true, available: true, provider, result: await geocode(q) });
});

/** Coordinates → editable address fields (Google Geocoding on the server, or OpenStreetMap). */
geoRouter.get('/reverse', requireAuth, async (req, res) => {
  const { lat, lng } = parse(z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }), req.query);
  const r = await reverseGeocode(lat, lng);
  res.json({ ok: true, available: !!(env.GOOGLE_MAPS_API_KEY || env.NOMINATIM_ENABLED), googleConfigured: !!env.GOOGLE_MAPS_API_KEY, ...r });
});

/** Address autocomplete for any Indian place (Google Places Autocomplete or Photon/OpenStreetMap). */
geoRouter.get('/suggest', requireAuth, async (req, res) => {
  const q = parse(z.object({ q: z.string().trim().min(2).max(120), lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional() }), req.query);
  res.json({ ok: true, ...(await suggestPlaces(q.q, q.lat !== undefined && q.lng !== undefined ? { lat: q.lat, lng: q.lng } : null)) });
});
geoRouter.get('/place/:placeId', requireAuth, async (req, res) => {
  const id = String(req.params.placeId);
  if (!/^[A-Za-z0-9_-]{10,300}$/.test(id)) throw Errors.validation('Invalid place id');
  const r = await placeDetails(id);
  if (!r) throw Errors.notFound('Place');
  res.json({ ok: true, place: r });
});

/** Served cities nearest to a city (or coordinates). Suggestions only — never changes the user's city. */
geoRouter.get('/nearby-cities', requireAuth, async (req, res) => {
  const q = parse(z.object({ city: z.string().trim().max(60).optional(), lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional() }), req.query);
  const user = await loadUser(uid(req));
  const addr = defaultAddress(user);
  const city = q.city || user.city || addr?.city || '';
  const sameCity = addr && cityKey(addr.city) === cityKey(city);
  const lat = q.lat ?? (sameCity && typeof addr!.lat === 'number' ? addr!.lat : undefined);
  const lng = q.lng ?? (sameCity && typeof addr!.lng === 'number' ? addr!.lng : undefined);
  const r = await nearestServedCities(await listCities(), { city, lat, lng });
  res.json({ ok: true, city, method: r.method, nearby: r.cities });
});
