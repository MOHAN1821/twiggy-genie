import crypto from 'node:crypto';

export const newId = (prefix: string, bytes = 9) => `${prefix}_${crypto.randomBytes(bytes).toString('base64url')}`;
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const round2 = (n: number) => Math.round(n * 100) / 100;
