/**
 * Phone-number login with one-time codes.
 *
 * Delivery:
 *  - SMS via Twilio when TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM are set.
 *  - Otherwise, only if OTP_DEV_MODE is on (default on outside production), the code is returned in the
 *    API response and shown on screen, clearly labelled "Development mode — no SMS was sent".
 *  - With neither, OTP login is refused (503 SMS_NOT_CONFIGURED). We never claim an SMS was sent.
 *
 * Security: 6-digit codes from crypto.randomInt, stored only as HMAC-SHA256 (keyed with JWT_SECRET),
 * 5-minute expiry (TTL index), max 5 attempts per code, 30 s resend cool-down, max 5 codes per phone per hour.
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { Otp } from '../models/Otp.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/errors.js';
import { issueToken } from './authService.js';
import { logger } from '../utils/logger.js';

const CODE_TTL_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;

/** Indian mobile numbers only: 10 digits starting 6-9, with optional +91 / 91 / 0 prefix. Returns E.164. */
export function normalizeIndianPhone(raw: string): string {
  const digits = String(raw ?? '').replace(/[\s\-().]/g, '').replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) throw new AppError('INVALID_PHONE', 'Enter a valid 10-digit Indian mobile number', 400);
  return `+91${digits}`;
}

const hash = (phone: string, code: string) => crypto.createHmac('sha256', env.JWT_SECRET).update(`${phone}:${code}`).digest('hex');
const smsConfigured = () => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);
export const otpDevMode = () => !smsConfigured() && (env.OTP_DEV_MODE ?? env.NODE_ENV !== 'production');

export function otpConfig() {
  return { sms: smsConfigured(), devMode: otpDevMode(), available: smsConfigured() || otpDevMode() };
}

async function sendSms(phone: string, code: string) {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: env.TWILIO_FROM!, Body: `${code} is your Twiggy login code. It expires in 5 minutes.` }),
  });
  if (!r.ok) throw new AppError('SMS_FAILED', 'Could not send the SMS. Please try again.', 502);
}

export async function requestOtp(rawPhone: string) {
  const phone = normalizeIndianPhone(rawPhone);
  const cfg = otpConfig();
  if (!cfg.available) throw new AppError('SMS_NOT_CONFIGURED', 'Phone login is not available: no SMS provider is configured.', 503);
  const last = await Otp.findOne({ phone }).sort({ createdAt: -1 }).lean();
  if (last && Date.now() - new Date(last.createdAt as any).getTime() < 30_000) throw new AppError('OTP_COOLDOWN', 'Please wait 30 seconds before requesting another code.', 429);
  const recent = await Otp.countDocuments({ phone, createdAt: { $gt: new Date(Date.now() - 3600_000) } });
  if (recent >= 5) throw new AppError('OTP_LIMIT', 'Too many codes requested for this number. Try again in an hour.', 429);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await Otp.deleteMany({ phone });
  await Otp.create({ phone, codeHash: hash(phone, code), expiresAt: new Date(Date.now() + CODE_TTL_MS), delivery: cfg.sms ? 'sms' : 'dev' });
  if (cfg.sms) {
    await sendSms(phone, code);
    return { phone, delivery: 'sms' as const, expiresInSeconds: CODE_TTL_MS / 1000 };
  }
  logger.info({ phone: phone.slice(0, 5) + '*****' }, 'OTP issued in development mode (no SMS sent)');
  return { phone, delivery: 'dev' as const, devCode: code, notice: 'Development mode — no SMS was sent. Use this code.', expiresInSeconds: CODE_TTL_MS / 1000 };
}

export async function verifyOtp(rawPhone: string, code: string, name?: string) {
  const phone = normalizeIndianPhone(rawPhone);
  const otp = await Otp.findOne({ phone }).sort({ createdAt: -1 });
  if (!otp || otp.expiresAt < new Date()) throw new AppError('OTP_EXPIRED', 'This code has expired. Request a new one.', 400);
  if (otp.attempts >= MAX_ATTEMPTS) throw new AppError('OTP_LOCKED', 'Too many wrong attempts. Request a new code.', 429);
  const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(hash(phone, code)), Buffer.from(otp.codeHash));
  if (!ok) {
    otp.attempts += 1;
    await otp.save();
    throw new AppError('OTP_INVALID', `Wrong code. ${MAX_ATTEMPTS - otp.attempts} attempt(s) left.`, 400);
  }
  await Otp.deleteMany({ phone }); // single use
  let user = await User.findOne({ phone });
  const isNewUser = !user;
  if (!user) user = await User.create({ phone, phoneVerifiedAt: new Date(), name: (name ?? '').trim().slice(0, 80) });
  else if (!user.phoneVerifiedAt) {
    user.phoneVerifiedAt = new Date();
    await user.save();
  }
  return { user, token: issueToken(user), isNewUser };
}
