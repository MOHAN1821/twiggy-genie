import { Router } from 'express';
import { geocode, geocodingAvailable, reverseGeocode } from '../domain/geo.js';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { ADDRESS_TYPES, DIETS, User } from '../models/User.js';
import { addEmailLogin, changePassword, createEvalUser, forgotPassword, login, logout, normalizeAllergenList, publicUser, register, resendMyVerification, resendVerification, resetPassword, verifyEmail } from '../services/authService.js';
import { emailConfig } from '../services/emailService.js';
import { otpConfig, requestOtp, verifyOtp } from '../services/otpService.js';
import { requireAuth, uid } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { env } from '../config/env.js';
import { AppError, Errors, rateLimitMessage } from '../utils/errors.js';
import { normalizeState } from '../domain/india.js';
import { addressCityProblems, requireSupportedCity, SUPPORTED_CITY_NAMES, supportedCity, supportedCityForPlace, supportedCityList } from '../domain/supportedCities.js';

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: env.NODE_ENV === 'test' ? 10_000 : 50, standardHeaders: 'draft-7', legacyHeaders: false, handler: rateLimitMessage('Too many sign-in attempts from this network. Please try again in 15 minutes.') });

const Allergens = z.array(z.string().trim().min(1).max(40)).max(20);
const Email = z.string({ error: 'Email is required' }).trim().toLowerCase().max(200, 'Email is too long').pipe(z.email({ error: 'Enter a valid email address' }));
const Password = z.string({ error: 'Password is required' }).min(8, 'Password must be at least 8 characters').max(128, 'Password must be at most 128 characters');
const RegisterSchema = z.object({
  email: Email,
  password: Password,
  name: z.string().trim().max(80).optional(),
  diet: z.enum(DIETS).optional(),
  allergens: Allergens.optional(),
  defaultBudget: z.number().min(0).max(100000).optional(),
  city: z.string().trim().max(60).optional(),
});

export const authRouter = Router();

authRouter.get('/email/config', (_req, res) => res.json({ ok: true, ...emailConfig() }));

authRouter.post('/register', authLimiter, async (req, res) => {
  const body = parse(RegisterSchema, req.body);
  if (body.city) body.city = requireSupportedCity(body.city).city;
  const { user, token, verificationRequired, verification } = await register(body);
  res.status(201).json({ ok: true, token, verificationRequired, verification, user: publicUser(user) });
});

authRouter.post('/login', authLimiter, async (req, res) => {
  const body = parse(z.object({ email: Email, password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(128) }), req.body);
  const { user, token } = await login(body.email, body.password);
  res.json({ ok: true, token, user: publicUser(user) });
});

const Token = z.string({ error: 'Link token is missing' }).trim().min(20, 'Link token is invalid').max(200);
authRouter.post('/email/verify', authLimiter, async (req, res) => {
  const body = parse(z.object({ token: Token }), req.body);
  const user = await verifyEmail(body.token);
  res.json({ ok: true, email: user.email, emailVerified: true });
});
authRouter.post('/email/resend-verification', authLimiter, async (req, res) => {
  const body = parse(z.object({ email: Email }), req.body);
  res.json({ ok: true, ...(await resendVerification(body.email)) });
});
authRouter.post('/password/forgot', authLimiter, async (req, res) => {
  const body = parse(z.object({ email: Email }), req.body);
  res.json({ ok: true, ...(await forgotPassword(body.email)) });
});
authRouter.post('/password/reset', authLimiter, async (req, res) => {
  const body = parse(z.object({ token: Token, password: Password }), req.body);
  const user = await resetPassword(body.token, body.password);
  res.json({ ok: true, email: user.email });
});
authRouter.post('/password/change', authLimiter, requireAuth, async (req, res) => {
  const body = parse(z.object({ currentPassword: z.string().min(1, 'Current password is required').max(128), newPassword: Password }), req.body);
  const { user, token } = await changePassword(uid(req), body.currentPassword, body.newPassword);
  res.json({ ok: true, token, user: publicUser(user) });
});
authRouter.post('/email/add', authLimiter, requireAuth, async (req, res) => {
  const body = parse(z.object({ email: Email, password: Password }), req.body);
  const { user, verification } = await addEmailLogin(uid(req), body.email, body.password);
  res.json({ ok: true, verification, user: publicUser(user) });
});
authRouter.post('/email/resend-mine', authLimiter, requireAuth, async (req, res) => {
  res.json({ ok: true, ...(await resendMyVerification(uid(req))) });
});

// ---- phone number + one-time code (primary sign-up / login)
const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: env.NODE_ENV === 'test' ? 10_000 : 20, standardHeaders: 'draft-7', legacyHeaders: false, handler: rateLimitMessage('Too many code requests from this network. Please try again in 15 minutes.') });
authRouter.get('/otp/config', (_req, res) => res.json({ ok: true, ...otpConfig() }));
authRouter.post('/otp/request', otpLimiter, async (req, res) => {
  const body = parse(z.object({ phone: z.string().trim().min(10).max(20) }), req.body);
  res.json({ ok: true, ...(await requestOtp(body.phone)) });
});
authRouter.post('/otp/verify', otpLimiter, async (req, res) => {
  const body = parse(z.object({ phone: z.string().trim().min(10).max(20), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'), name: z.string().trim().max(80).optional() }), req.body);
  const { user, token, isNewUser } = await verifyOtp(body.phone, body.code, body.name);
  res.status(isNewUser ? 201 : 200).json({ ok: true, token, isNewUser, user: publicUser(user) });
});

authRouter.post('/logout', requireAuth, async (req, res) => {
  await logout(uid(req));
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const user = await User.findById(uid(req)).lean();
  if (!user) throw Errors.unauthorized();
  res.json({ ok: true, user: publicUser(user) });
});

// ---------------------------------------------------------------- profile
const req = (name: string, max: number) => z.string({ error: `${name} is required` }).trim().min(1, `${name} is required`).max(max);
/** Full delivery address. Required: house/flat, street/road, city, state, 6-digit pincode. */
const AddressSchema = z.object({
  type: z.enum(ADDRESS_TYPES).optional(),
  label: z.string().trim().max(40).optional(),
  house: req('House / flat no.', 80),
  building: z.string().trim().max(120).optional(),
  street: req('Street / road', 160),
  landmark: z.string().trim().max(120).optional(),
  locality: z.string().trim().max(80).optional(),
  line1: z.string().trim().max(200).optional(),
  city: req('City', 60),
  /** follows the city automatically; if sent it must match the city's state */
  state: z.string().trim().max(60).optional(),
  pincode: z.string({ error: 'Pincode is required' }).trim().regex(/^[1-9]\d{5}$/, 'Enter a valid 6-digit Indian pincode'),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  fromGeolocation: z.boolean().optional(),
  instructions: z.string().trim().max(200).optional(),
  isDefault: z.boolean().optional(),
  /** make this the active delivery address (default true for a new address) */
  makeActive: z.boolean().optional(),
});
/** Only the six supported cities; the state follows the city; the PIN must belong to the city. */
const withCity = <T extends { city?: string; state?: string; pincode?: string }>(a: T): T => {
  if (a.city === undefined && a.state === undefined && a.pincode === undefined) return a;
  const problems = addressCityProblems(a);
  if (Object.keys(problems).length) {
    throw new AppError('VALIDATION_ERROR', Object.values(problems).join('; '), 400, { issues: Object.entries(problems).map(([path, message]) => ({ path, message })), supportedCities: SUPPORTED_CITY_NAMES });
  }
  const c = supportedCity(a.city)!;
  return { ...a, city: c.city, state: c.state };
};
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const sameAddress = (a: any, b: any) => ['house', 'street', 'city', 'pincode'].every((k) => norm(a[k]) === norm(b[k]));

const LABELS: Record<string, string> = { home: 'Home', work: 'Work', other: 'Other' };

/**
 * Keep the profile consistent: exactly one default address (if any), a valid active address, and the
 * profile city = the active address' city (search, Genie, cart and orders use it).
 */
function syncCityFromSelected(user: any) {
  const list = user.addresses;
  if (!list.length) {
    user.activeAddressId = null;
    return;
  }
  if (!list.some((a: any) => a.isDefault)) list[0].isDefault = true;
  let active = user.activeAddressId ? list.find((a: any) => String(a._id) === String(user.activeAddressId)) : null;
  if (!active) active = list.find((a: any) => a.isDefault) ?? list[0];
  user.activeAddressId = active._id;
  user.city = active.city;
}

export const profileRouter = Router();
profileRouter.use(requireAuth);

profileRouter.get('/', async (req, res) => {
  const user = await User.findById(uid(req)).lean();
  res.json({ ok: true, user: publicUser(user) });
});

profileRouter.patch('/', async (req, res) => {
  const body = parse(
    z.object({ name: z.string().max(80).optional(), diet: z.enum(DIETS).optional(), allergens: Allergens.optional(), defaultBudget: z.number().min(0).max(100000).optional(), city: z.string().trim().max(60).optional() }),
    req.body,
  );
  const update: Record<string, unknown> = { ...body };
  if (body.city) update.city = requireSupportedCity(body.city).city;
  if (body.allergens) update.allergens = normalizeAllergenList(body.allergens);
  const user = await User.findByIdAndUpdate(uid(req), { $set: update }, { returnDocument: 'after', runValidators: true }).lean();
  res.json({ ok: true, user: publicUser(user) });
});

profileRouter.get('/addresses', async (req, res) => {
  const user = await User.findById(uid(req)).lean();
  if (!user) throw Errors.unauthorized();
  const pu = publicUser(user);
  res.json({ ok: true, addresses: pu.addresses, selectedAddressId: pu.selectedAddressId });
});

profileRouter.post('/addresses', async (req, res) => {
  const body = withCity(parse(AddressSchema, req.body));
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  const activate = body.makeActive !== false; // a new address becomes the active delivery address unless told otherwise
  const { makeActive: _m, ...fields } = body;
  // Double-click / resubmit protection: the same address is not stored twice.
  const dup = user.addresses.find((a: any) => sameAddress(a, fields));
  if (dup) {
    if (activate) user.activeAddressId = dup._id;
    if (fields.isDefault) {
      user.addresses.forEach((a) => (a.isDefault = false));
      dup.isDefault = true;
    }
    syncCityFromSelected(user);
    await user.save();
    return res.status(200).json({ ok: true, duplicate: true, user: publicUser(user), addressId: String(dup._id) });
  }
  if (user.addresses.length >= 20) throw Errors.validation('You can save up to 20 addresses');
  const makeDefault = fields.isDefault === true || user.addresses.length === 0;
  if (makeDefault) user.addresses.forEach((a) => (a.isDefault = false));
  const type = fields.type ?? 'home';
  user.addresses.push({ ...fields, type, label: fields.label || LABELS[type], isDefault: makeDefault });
  if (activate) user.activeAddressId = user.addresses[user.addresses.length - 1]._id;
  syncCityFromSelected(user);
  await user.save();
  res.status(201).json({ ok: true, user: publicUser(user), addressId: String(user.addresses[user.addresses.length - 1]._id) });
});

profileRouter.patch('/addresses/:id', async (req, res) => {
  let body = parse(AddressSchema.partial(), req.body);
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  const addr = user.addresses.id(req.params.id);
  if (!addr) throw Errors.notFound('Address');
  // the merged result must still be a complete address
  const cur = (addr as any).toObject();
  const merged = withCity(parse(AddressSchema, { ...Object.fromEntries(Object.entries(cur).filter(([, v]) => v !== null && v !== undefined && v !== '')), ...body, _id: undefined, createdAt: undefined, updatedAt: undefined, state: undefined }));
  if (body.city !== undefined || body.state !== undefined || body.pincode !== undefined) body = { ...body, city: merged.city, state: merged.state };
  delete (body as any).makeActive;
  if (body.isDefault) user.addresses.forEach((a) => (a.isDefault = false));
  if (body.isDefault === false) delete body.isDefault; // there is always one default; change it via /default
  if (body.type && !body.label) (body as any).label = LABELS[body.type];
  if (body.lat === undefined && body.lng === undefined && body.fromGeolocation === undefined && (body.city || body.locality)) {
    // manual edit of the location fields invalidates previously detected coordinates
    addr.set({ lat: undefined, lng: undefined, fromGeolocation: false });
  }
  addr.set(body);
  syncCityFromSelected(user);
  await user.save();
  res.json({ ok: true, user: publicUser(user) });
});

/**
 * "Deliver to" by typing any Indian city, area/locality or 6-digit PIN code. The place is geocoded (Google, else
 * OpenStreetMap) and becomes the active delivery location (one reusable "Searched location" entry). Without a
 * geocoder, "City, State" is accepted as typed (no coordinates). Nothing is guessed: unknown places are refused.
 */
profileRouter.post('/location', async (req, res) => {
  const body = parse(
    z
      .object({
        query: z.string().trim().min(2, 'Type a city, area or PIN code').max(160).optional(),
        lat: z.number().min(6).max(38).optional(), // India's latitude range (approx.)
        lng: z.number().min(68).max(98).optional(),
      })
      .refine((b) => b.query || (b.lat !== undefined && b.lng !== undefined), 'Type a city, area or PIN code, or use your current location'),
    req.body,
  );
  const query = body.query ?? `${body.lat},${body.lng}`;
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  let fields: Record<string, any> | null = null;
  let g: { source?: string } | null = null;
  if (body.lat !== undefined && body.lng !== undefined) {
    // "Use current location": the device coordinates are kept; the address text comes from Google / OpenStreetMap.
    const r = await reverseGeocode(body.lat, body.lng);
    if (r.result?.city) {
      g = { source: r.result.source };
      fields = { locality: r.result.locality, city: r.result.city, state: normalizeState(r.result.state) ?? r.result.state, pincode: /^[1-9]\d{5}$/.test(r.result.pincode) ? r.result.pincode : '', street: r.result.street, house: r.result.house, lat: body.lat, lng: body.lng, fromGeolocation: true };
    } else {
      throw new AppError('PLACE_NOT_FOUND', r.provider ? "Couldn't find an address for your current location. Type your city, area or PIN code instead." : 'Address lookup is not available right now. Type your city, area or PIN code instead.', 422);
    }
  } else {
    const gc = await geocode(/^[1-9]\d{5}$/.test(query) ? query : `${query}, India`);
    if (gc && gc.city) {
      g = gc;
      fields = { locality: gc.locality || '', city: gc.city, state: normalizeState(gc.state) ?? gc.state ?? '', pincode: /^[1-9]\d{5}$/.test(gc.pincode ?? '') ? gc.pincode : /^[1-9]\d{5}$/.test(query) ? query : '', lat: gc.lat, lng: gc.lng, street: gc.formatted?.split(',').slice(0, 2).join(',').trim().slice(0, 160) ?? '' };
    } else {
      const m = query.match(/^(.+?),\s*([^,]+)$/);
      const st = m ? normalizeState(m[2]) : null;
      if (m && st) fields = { locality: '', city: m[1].trim().replace(/\b\w/g, (c) => c.toUpperCase()), state: st, pincode: '', street: '' };
    }
  }
  if (!fields) {
    throw new AppError('PLACE_NOT_FOUND', geocodingAvailable() ? `Couldn't find "${query}" in India. Try "Area, City", a city name or a 6-digit PIN code.` : 'Location lookup is not available right now. Type "City, State" (e.g. "Visakhapatnam, Andhra Pradesh") or add a full address.', 422);
  }
  const sc = supportedCityForPlace({ city: fields.city, lat: fields.lat, lng: fields.lng }); // a locality inside a supported city counts
  if (!sc) {
    throw new AppError('UNSUPPORTED_CITY', `${body.lat !== undefined ? 'Your current location' : `"${query}"`} is in ${fields.city || 'a city'} Twiggy doesn't serve. Twiggy delivers only in ${supportedCityList()} — choose one of these.`, 422, { supportedCities: SUPPORTED_CITY_NAMES, detectedCity: fields.city ?? null });
  }
  fields.city = sc.city;
  fields.state = sc.state;
  if (fields.pincode && !sc.pinPattern.test(fields.pincode)) fields.pincode = '';
  const data: Record<string, any> = { type: 'other', label: body.lat !== undefined ? 'Current location' : 'Searched location', house: '', building: '', landmark: '', instructions: '', fromGeolocation: false, ...fields };
  let addr: any = user.addresses.find((a: any) => a.label === data.label);
  if (addr) {
    addr.set({ ...data, lat: data.lat ?? undefined, lng: data.lng ?? undefined });
  } else {
    if (user.addresses.length >= 20) throw Errors.validation('You can save up to 20 addresses');
    user.addresses.push({ ...data, isDefault: user.addresses.length === 0 });
    addr = user.addresses[user.addresses.length - 1];
  }
  user.activeAddressId = addr._id;
  syncCityFromSelected(user);
  await user.save();
  res.json({ ok: true, location: { query, city: fields.city, state: fields.state, locality: fields.locality, pincode: fields.pincode, lat: fields.lat ?? null, lng: fields.lng ?? null, geocoded: !!g, provider: g?.source ?? null, fromDevice: body.lat !== undefined }, user: publicUser(user) });
});

/** Select an address for delivery. */
profileRouter.post('/addresses/:id/select', async (req, res) => {
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  const addr = user.addresses.id(req.params.id);
  if (!addr) throw Errors.notFound('Address');
  user.activeAddressId = addr._id;
  syncCityFromSelected(user);
  await user.save();
  res.json({ ok: true, user: publicUser(user) });
});

/** Make an address the default (used after login / when the active one is deleted). */
profileRouter.post('/addresses/:id/default', async (req, res) => {
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  const addr = user.addresses.id(req.params.id);
  if (!addr) throw Errors.notFound('Address');
  user.addresses.forEach((a) => (a.isDefault = false));
  addr.isDefault = true;
  syncCityFromSelected(user);
  await user.save();
  res.json({ ok: true, user: publicUser(user) });
});

profileRouter.delete('/addresses/:id', async (req, res) => {
  const user = await User.findById(uid(req));
  if (!user) throw Errors.unauthorized();
  const addr = user.addresses.id(req.params.id);
  if (!addr) throw Errors.notFound('Address');
  const wasActive = user.activeAddressId && String(user.activeAddressId) === String(addr._id);
  addr.deleteOne();
  if (wasActive) user.activeAddressId = null; // falls back to the default address
  syncCityFromSelected(user);
  await user.save();
  res.json({ ok: true, user: publicUser(user) });
});

// ---------------------------------------------------------------- evaluation token
export const evalRouter = Router();
const EvalSchema = z.object({
  diet: z.enum(DIETS),
  allergens: Allergens.default([]),
  city: z.string().trim().min(1).max(60),
  budget: z.number().min(0).max(100000),
});
evalRouter.post('/token', authLimiter, async (req, res) => {
  if (!env.EVAL_TOKEN_ENABLED) throw Errors.forbidden('Evaluation token endpoint is disabled');
  const body = parse(EvalSchema, req.body);
  body.city = requireSupportedCity(body.city).city; // one of the six supported cities (422 UNSUPPORTED_CITY otherwise)
  const { token } = await createEvalUser(body);
  res.status(201).json({ token });
});
