import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { env } from '../config/env.js';
import { User, type Diet } from '../models/User.js';
import { AppError, Errors } from '../utils/errors.js';
import { newId } from '../utils/ids.js';
import { splitAllergens } from '../domain/guardrails.js';
import { EmailToken } from '../models/EmailToken.js';
import { emailConfig, sendLinkEmail, type SentEmail } from './emailService.js';

export interface TokenClaims {
  sub: string;
  tv: number;
}

export function issueToken(user: { _id: Types.ObjectId | string; tokenVersion?: number | null }): string {
  const claims: TokenClaims = { sub: String(user._id), tv: user.tokenVersion ?? 0 };
  return jwt.sign(claims, env.JWT_SECRET, { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'], issuer: 'twiggy', audience: 'twiggy-api' });
}

/** Verifies signature/expiry AND that the token was not revoked by logout. Returns the user id. */
export async function verifyToken(token: string): Promise<string> {
  let claims: TokenClaims;
  try {
    claims = jwt.verify(token, env.JWT_SECRET, { issuer: 'twiggy', audience: 'twiggy-api' }) as TokenClaims;
  } catch {
    throw Errors.unauthorized('Invalid or expired token');
  }
  if (!claims.sub || !Types.ObjectId.isValid(claims.sub)) throw Errors.unauthorized('Invalid token subject');
  const user = await User.findById(claims.sub).select('tokenVersion').lean();
  if (!user || (user.tokenVersion ?? 0) !== claims.tv) throw Errors.unauthorized('Token revoked or user not found');
  return claims.sub;
}

/** Store canonical allergen keys where we can model them; keep unknown ones verbatim (they fail closed). */
export function normalizeAllergenList(list: string[] = []): string[] {
  const { modeled, unmodeled } = splitAllergens(list);
  return [...modeled, ...unmodeled];
}

export interface RegisterInput {
  email: string;
  password: string;
  name?: string;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number;
  city?: string;
}

const COMMON_PASSWORDS = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'iloveyou1', 'abc12345', 'admin123', 'welcome1', 'india123', 'twiggy123']);

/** Password rule (also enforced in the UI): 8–128 chars, at least one letter and one number, not common, not the email. */
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (password.length > 128) return 'Password must be at most 128 characters';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Password must contain at least one letter and one number';
  if (COMMON_PASSWORDS.has(password.toLowerCase())) return 'This password is too common. Choose another one';
  if (email && password.toLowerCase() === email.toLowerCase()) return 'Password must not be your email address';
  return null;
}
function assertPassword(password: string, email?: string) {
  const p = passwordProblem(password, email);
  if (p) throw new AppError('WEAK_PASSWORD', p, 400);
}

const VERIFY_TTL_MS = 24 * 3600_000;
const RESET_TTL_MS = 30 * 60_000;
const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** Issue a single-use link and email it (or return it in development mode). Enforces a 60 s cool-down and 5/hour. */
async function issueEmailLink(user: { _id: Types.ObjectId; email?: string | null; name?: string | null }, purpose: 'verify' | 'reset'): Promise<SentEmail> {
  const email = user.email!;
  const last = await EmailToken.findOne({ userId: user._id, purpose }).sort({ createdAt: -1 }).lean();
  if (last && Date.now() - new Date(last.createdAt as any).getTime() < 60_000) throw new AppError('EMAIL_COOLDOWN', 'Please wait a minute before requesting another email.', 429);
  const recent = await EmailToken.countDocuments({ userId: user._id, purpose, createdAt: { $gt: new Date(Date.now() - 3600_000) } });
  if (recent >= 5) throw new AppError('EMAIL_LIMIT', 'Too many emails requested. Try again in an hour.', 429);
  const token = crypto.randomBytes(32).toString('base64url');
  await EmailToken.create({ userId: user._id, purpose, email, tokenHash: sha256(token), expiresAt: new Date(Date.now() + (purpose === 'verify' ? VERIFY_TTL_MS : RESET_TTL_MS)) });
  const path = purpose === 'verify' ? 'verify-email' : 'reset-password';
  const link = `${env.APP_BASE_URL.replace(/\/+$/, '')}/${path}?token=${token}`;
  return sendLinkEmail(email, purpose, link, user.name ?? undefined);
}

async function consumeEmailToken(token: string, purpose: 'verify' | 'reset') {
  const doc = await EmailToken.findOneAndDelete({ tokenHash: sha256(String(token ?? '')), purpose, expiresAt: { $gt: new Date() } }).lean();
  if (!doc) throw new AppError('LINK_INVALID', purpose === 'verify' ? 'This verification link is invalid or has expired. Request a new one.' : 'This reset link is invalid, already used or expired. Request a new one.', 400);
  return doc;
}

export async function register(input: RegisterInput) {
  const email = input.email.trim().toLowerCase();
  assertPassword(input.password, email);
  const cfg = emailConfig();
  if (cfg.verificationRequired && !cfg.available) throw new AppError('EMAIL_NOT_CONFIGURED', 'Email sign-up needs email verification, but no email provider is configured.', 503);
  const exists = await User.exists({ email });
  if (exists) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in or reset your password.', 409);
  const passwordHash = await bcrypt.hash(input.password, 10);
  let user;
  try {
    user = await User.create({
      email,
      passwordHash,
      name: (input.name ?? '').trim(),
      diet: input.diet ?? 'nonveg',
      allergens: normalizeAllergenList(input.allergens),
      defaultBudget: input.defaultBudget ?? 500,
      city: input.city ?? '',
      addresses: input.city ? [{ type: 'home', label: 'Home', city: input.city, isDefault: true }] : [],
    });
  } catch (e: any) {
    if (e?.code === 11000) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists. Log in or reset your password.', 409);
    throw e;
  }
  // Send the verification link when email is available. Failing to send never loses the account.
  let verification: SentEmail | { delivery: 'none' } = { delivery: 'none' };
  if (cfg.available) {
    try {
      verification = await issueEmailLink(user, 'verify');
    } catch (e) {
      if (cfg.verificationRequired) throw e;
    }
  }
  const verificationRequired = cfg.verificationRequired;
  return { user, token: verificationRequired ? null : issueToken(user), verificationRequired, verification };
}

export async function login(email: string, password: string) {
  const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+passwordHash');
  // constant-ish time: always run bcrypt
  const ok = await bcrypt.compare(password, user?.passwordHash ?? '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  if (!user || !user.passwordHash || !ok) throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
  // only after the password matched, so this does not reveal which emails exist
  if (env.REQUIRE_EMAIL_VERIFICATION && !user.emailVerifiedAt && !user.isEvalUser)
    throw new AppError('EMAIL_NOT_VERIFIED', 'Please verify your email first. Check your inbox or resend the verification link.', 403);
  return { user, token: issueToken(user) };
}

export async function verifyEmail(token: string) {
  const doc = await consumeEmailToken(token, 'verify');
  const user = await User.findById(doc.userId);
  if (!user || user.email !== doc.email) throw new AppError('LINK_INVALID', 'This verification link is no longer valid.', 400);
  if (!user.emailVerifiedAt) {
    user.emailVerifiedAt = new Date();
    await user.save();
  }
  await EmailToken.deleteMany({ userId: user._id, purpose: 'verify' });
  return user;
}

const GENERIC_SENT = 'If an account exists for this email, we have sent a link to it.';

/** Public resend (used when login says "verify first"). Same answer whether or not the account exists. */
export async function resendVerification(email: string) {
  const cfg = emailConfig();
  if (!cfg.available) throw new AppError('EMAIL_NOT_CONFIGURED', 'Email is not available: no email provider is configured.', 503);
  const user = await User.findOne({ email: email.trim().toLowerCase(), isEvalUser: { $ne: true } }).lean();
  if (!user || user.emailVerifiedAt) return { message: GENERIC_SENT, delivery: cfg.smtp ? 'email' : 'dev' };
  const sent = await issueEmailLink(user as any, 'verify');
  return { message: GENERIC_SENT, ...sent };
}

export async function forgotPassword(email: string) {
  const cfg = emailConfig();
  if (!cfg.available) throw new AppError('EMAIL_NOT_CONFIGURED', 'Password reset is not available: no email provider is configured.', 503);
  const user = await User.findOne({ email: email.trim().toLowerCase(), isEvalUser: { $ne: true } }).lean();
  if (!user) return { message: GENERIC_SENT, delivery: cfg.smtp ? 'email' : 'dev' };
  const sent = await issueEmailLink(user as any, 'reset');
  return { message: GENERIC_SENT, ...sent };
}

/** Sets the new password, proves email ownership, and signs out every existing session. */
export async function resetPassword(token: string, password: string) {
  assertPassword(password); // check before using up the single-use link
  const doc = await consumeEmailToken(token, 'reset');
  const user = await User.findById(doc.userId);
  if (!user || user.email !== doc.email) throw new AppError('LINK_INVALID', 'This reset link is no longer valid.', 400);
  assertPassword(password, user.email);
  user.passwordHash = await bcrypt.hash(password, 10);
  user.emailVerifiedAt ??= new Date();
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  await user.save();
  await EmailToken.deleteMany({ userId: user._id, purpose: 'reset' });
  return user;
}

/** Logged-in password change. Other sessions are signed out; the caller gets a fresh token. */
export async function changePassword(userId: string, current: string, next: string) {
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw Errors.unauthorized();
  if (!user.email || !user.passwordHash) throw new AppError('NO_PASSWORD', 'This account signs in with a mobile number. Add an email login first.', 400);
  if (!(await bcrypt.compare(current, user.passwordHash))) throw new AppError('WRONG_CURRENT_PASSWORD', 'Current password is incorrect', 400); // not 401: that would sign the user out
  if (current === next) throw new AppError('WEAK_PASSWORD', 'Choose a password different from the current one', 400);
  assertPassword(next, user.email);
  user.passwordHash = await bcrypt.hash(next, 10);
  user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  await user.save();
  return { user, token: issueToken(user) };
}

/** A phone account adds email + password, so the same profile can log in either way. */
export async function addEmailLogin(userId: string, emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase();
  const user = await User.findById(userId).select('+passwordHash');
  if (!user) throw Errors.unauthorized();
  if (user.isEvalUser) throw Errors.forbidden('Evaluation users cannot change login methods');
  if (user.email) throw new AppError('EMAIL_EXISTS', 'This account already has an email login', 409);
  assertPassword(password, email);
  if (await User.exists({ email })) throw new AppError('EMAIL_TAKEN', 'Another account already uses this email', 409);
  user.email = email;
  user.passwordHash = await bcrypt.hash(password, 10);
  user.emailVerifiedAt = null;
  await user.save();
  let verification: SentEmail | { delivery: 'none' } = { delivery: 'none' };
  if (emailConfig().available) verification = await issueEmailLink(user, 'verify').catch(() => ({ delivery: 'none' as const }));
  return { user, verification };
}

/** Logged-in resend for the profile page. */
export async function resendMyVerification(userId: string) {
  const user = await User.findById(userId).lean();
  if (!user?.email) throw new AppError('NO_EMAIL', 'This account has no email address', 400);
  if (user.emailVerifiedAt) return { alreadyVerified: true };
  return issueEmailLink(user as any, 'verify');
}

export async function logout(userId: string) {
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}

/** POST /api/eval/token — fresh isolated user with the supplied profile. */
export async function createEvalUser(profile: { diet: Diet; allergens: string[]; city: string; budget: number }) {
  const email = `${newId('eval')}@eval.twiggy.local`.toLowerCase();
  const passwordHash = await bcrypt.hash(newId('pw', 18), 8);
  const user = await User.create({
    email,
    passwordHash,
    name: 'Evaluation user',
    diet: profile.diet,
    allergens: normalizeAllergenList(profile.allergens),
    defaultBudget: profile.budget,
    city: profile.city,
    addresses: [{ type: 'other', label: 'Eval', city: profile.city, isDefault: true }],
    isEvalUser: true,
  });
  return { user, token: issueToken(user) };
}

export function publicUser(u: any) {
  return {
    id: String(u._id),
    email: u.email ?? null,
    emailVerified: !!u.emailVerifiedAt,
    /** email accounts always have a password; phone-only accounts do not */
    hasPassword: !!u.email && !u.isEvalUser,
    phone: u.phone ?? null,
    name: u.name,
    diet: u.diet,
    allergens: u.allergens,
    defaultBudget: u.defaultBudget,
    city: u.city,
    addresses: (u.addresses ?? []).map((a: any) => ({
      id: String(a._id),
      type: a.type ?? 'home',
      label: a.label,
      house: a.house ?? '',
      building: a.building ?? '',
      street: a.street ?? '',
      landmark: a.landmark ?? '',
      locality: a.locality,
      city: a.city,
      state: a.state ?? '',
      pincode: a.pincode,
      line1: a.line1 ?? '',
      lat: a.lat ?? null,
      lng: a.lng ?? null,
      fromGeolocation: !!a.fromGeolocation,
      instructions: a.instructions ?? '',
      isDefault: !!a.isDefault,
    })),
    /** the ACTIVE delivery address (what search, Genie, cart and orders use) */
    selectedAddressId: (() => {
      const list = u.addresses ?? [];
      const d = list.find((a: any) => u.activeAddressId && String(a._id) === String(u.activeAddressId)) ?? list.find((a: any) => a.isDefault) ?? list[0];
      return d ? String(d._id) : null;
    })(),
    defaultAddressId: (() => {
      const d = (u.addresses ?? []).find((a: any) => a.isDefault);
      return d ? String(d._id) : null;
    })(),
    isEvalUser: !!u.isEvalUser,
  };
}
