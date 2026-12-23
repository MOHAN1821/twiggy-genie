import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api, auth, setupDb, teardownDb } from './helpers.js';
import { env } from '../backend/src/config/env.js';
import { passwordProblem } from '../backend/src/services/authService.js';

beforeAll(setupDb);
afterAll(teardownDb);

const tokenFrom = (link: string) => new URL(link).searchParams.get('token')!;

describe('email + password accounts', () => {
  it('password rule', () => {
    expect(passwordProblem('short1')).toMatch(/at least 8/);
    expect(passwordProblem('onlyletters')).toMatch(/letter and one number/);
    expect(passwordProblem('12345678')).toMatch(/letter and one number/);
    expect(passwordProblem('Password1')).toMatch(/too common/);
    expect(passwordProblem('Tandoori42')).toBeNull();
  });

  it('config reports development mode honestly', async () => {
    const r = await api().get('/api/auth/email/config');
    expect(r.body).toMatchObject({ smtp: false, devMode: true, available: true, verificationRequired: false });
  });

  it('signup validation: bad email, weak password, duplicate (case-insensitive)', async () => {
    const bad = await api().post('/api/auth/register').send({ email: 'not-an-email', password: 'Tandoori42', name: 'X' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/valid email/);
    const weak = await api().post('/api/auth/register').send({ email: 'weak@example.com', password: 'abcdefgh', name: 'X' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.message).toMatch(/letter and one number/);
    const ok = await api().post('/api/auth/register').send({ email: '  Priya@Example.COM ', password: 'Tandoori42', name: 'Priya' });
    expect(ok.status).toBe(201);
    expect(ok.body.user).toMatchObject({ email: 'priya@example.com', name: 'Priya', emailVerified: false, hasPassword: true, phone: null });
    expect(ok.body.token).toBeTruthy();
    expect(ok.body.verification).toMatchObject({ delivery: 'dev' });
    expect(ok.body.verification.notice).toMatch(/no email was sent/);
    const dup = await api().post('/api/auth/register').send({ email: 'PRIYA@example.com', password: 'Tandoori42' });
    expect(dup.status).toBe(409);
    // password stored hashed only, token stored hashed only
    const u: any = await mongoose.connection.db!.collection('users').findOne({ email: 'priya@example.com' });
    expect(u.passwordHash).toMatch(/^\$2[aby]\$/);
    const t: any = await mongoose.connection.db!.collection('emailtokens').findOne({ email: 'priya@example.com' });
    expect(t.tokenHash).not.toContain(tokenFrom(ok.body.verification.devLink));
  });

  it('verify link is single-use; login works with any email case; logout revokes token; profile persists', async () => {
    const reg = await api().post('/api/auth/register').send({ email: 'kiran@example.com', password: 'Biryani2024', name: 'Kiran' });
    const link = reg.body.verification.devLink as string;
    expect(link).toMatch(/^http:\/\/localhost:4000\/verify-email\?token=/);
    const v = await api().post('/api/auth/email/verify').send({ token: tokenFrom(link) });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ email: 'kiran@example.com', emailVerified: true });
    expect((await api().post('/api/auth/email/verify').send({ token: tokenFrom(link) })).status).toBe(400);
    expect((await api().post('/api/auth/email/verify').send({ token: 'x'.repeat(43) })).status).toBe(400);

    const wrong = await api().post('/api/auth/login').send({ email: 'kiran@example.com', password: 'Biryani2025' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.message).toBe('Invalid email or password');
    const unknown = await api().post('/api/auth/login').send({ email: 'nobody@example.com', password: 'Biryani2024' });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.message).toBe('Invalid email or password');
    const li = await api().post('/api/auth/login').send({ email: 'KIRAN@Example.com', password: 'Biryani2024' });
    expect(li.status).toBe(200);
    expect(li.body.user.emailVerified).toBe(true);

    await api().patch('/api/profile').set(auth(li.body.token)).send({ diet: 'veg', allergens: ['peanuts'], defaultBudget: 350 });
    expect((await api().post('/api/auth/logout').set(auth(li.body.token))).status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(li.body.token))).status).toBe(401);
    const again = await api().post('/api/auth/login').send({ email: 'kiran@example.com', password: 'Biryani2024' });
    expect(again.body.user).toMatchObject({ name: 'Kiran', diet: 'veg', allergens: ['peanuts'], defaultBudget: 350 });
  });

  it('forgot password: same answer for unknown email; reset link single-use, signs out old sessions, enforces rule', async () => {
    const reg = await api().post('/api/auth/register').send({ email: 'meera@example.com', password: 'Masala2024x', name: 'Meera' });
    const oldToken = reg.body.token;
    const none = await api().post('/api/auth/password/forgot').send({ email: 'ghost@example.com' });
    expect(none.status).toBe(200);
    expect(none.body.devLink).toBeUndefined();
    const f = await api().post('/api/auth/password/forgot').send({ email: 'Meera@example.com' });
    expect(f.status).toBe(200);
    expect(f.body.message).toBe(none.body.message);
    expect(f.body.devLink).toMatch(/\/reset-password\?token=/);
    // cool-down
    expect((await api().post('/api/auth/password/forgot').send({ email: 'meera@example.com' })).status).toBe(429);
    const tok = tokenFrom(f.body.devLink);
    const weak = await api().post('/api/auth/password/reset').send({ token: tok, password: 'weakweak' });
    expect(weak.status).toBe(400);
    // a rejected password does not use up the link
    const r = await api().post('/api/auth/password/reset').send({ token: tok, password: 'NewMasala77' });
    expect(r.status).toBe(200);
    expect((await api().post('/api/auth/password/reset').send({ token: tok, password: 'NewMasala78' })).status).toBe(400);
    expect((await api().get('/api/auth/me').set(auth(oldToken))).status).toBe(401);
    expect((await api().post('/api/auth/login').send({ email: 'meera@example.com', password: 'Masala2024x' })).status).toBe(401);
    const li = await api().post('/api/auth/login').send({ email: 'meera@example.com', password: 'NewMasala77' });
    expect(li.status).toBe(200);
    expect(li.body.user.emailVerified).toBe(true); // reset proves the inbox
  });

  it('change password (logged in) returns a fresh token and revokes the old one', async () => {
    const reg = await api().post('/api/auth/register').send({ email: 'arjun@example.com', password: 'Paneer2024', name: 'Arjun' });
    const bad = await api().post('/api/auth/password/change').set(auth(reg.body.token)).send({ currentPassword: 'nope1234', newPassword: 'Paneer2025' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('WRONG_CURRENT_PASSWORD');
    expect((await api().get('/api/auth/me').set(auth(reg.body.token))).status).toBe(200); // still signed in
    const ok = await api().post('/api/auth/password/change').set(auth(reg.body.token)).send({ currentPassword: 'Paneer2024', newPassword: 'Paneer2025' });
    expect(ok.status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(reg.body.token))).status).toBe(401);
    expect((await api().get('/api/auth/me').set(auth(ok.body.token))).status).toBe(200);
  });

  it('a phone account can add an email login and then log in either way to the same profile', async () => {
    const rq = await api().post('/api/auth/otp/request').send({ phone: '9123456780' });
    const v = await api().post('/api/auth/otp/verify').send({ phone: '9123456780', code: rq.body.devCode, name: 'Lakshmi' });
    const t = v.body.token;
    expect(v.body.user.hasPassword).toBe(false);
    expect((await api().post('/api/auth/password/change').set(auth(t)).send({ currentPassword: 'x', newPassword: 'Dosa2024ab' })).status).toBe(400);
    expect((await api().post('/api/auth/email/add').set(auth(t)).send({ email: 'priya@example.com', password: 'Dosa2024ab' })).status).toBe(409);
    const add = await api().post('/api/auth/email/add').set(auth(t)).send({ email: 'lakshmi@example.com', password: 'Dosa2024ab' });
    expect(add.status).toBe(200);
    expect(add.body.user).toMatchObject({ email: 'lakshmi@example.com', phone: '+919123456780', hasPassword: true, emailVerified: false });
    const li = await api().post('/api/auth/login').send({ email: 'lakshmi@example.com', password: 'Dosa2024ab' });
    expect(li.body.user.id).toBe(v.body.user.id);
  });

  it('REQUIRE_EMAIL_VERIFICATION: no token at signup, login blocked until verified, resend works', async () => {
    (env as any).REQUIRE_EMAIL_VERIFICATION = true;
    try {
      const reg = await api().post('/api/auth/register').send({ email: 'neha@example.com', password: 'Chaat2024z', name: 'Neha' });
      expect(reg.status).toBe(201);
      expect(reg.body).toMatchObject({ token: null, verificationRequired: true });
      const blocked = await api().post('/api/auth/login').send({ email: 'neha@example.com', password: 'Chaat2024z' });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('EMAIL_NOT_VERIFIED');
      // wrong password still says "invalid", not "unverified"
      expect((await api().post('/api/auth/login').send({ email: 'neha@example.com', password: 'Chaat2024y' })).status).toBe(401);
      await mongoose.connection.db!.collection('emailtokens').updateMany({ email: 'neha@example.com' }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
      const rs = await api().post('/api/auth/email/resend-verification').send({ email: 'neha@example.com' });
      expect(rs.body.devLink).toMatch(/verify-email/);
      // the first link still works too (both unexpired); use the resent one
      expect((await api().post('/api/auth/email/verify').send({ token: tokenFrom(rs.body.devLink) })).status).toBe(200);
      const li = await api().post('/api/auth/login').send({ email: 'neha@example.com', password: 'Chaat2024z' });
      expect(li.status).toBe(200);
      // eval users are never blocked
      const ev = await api().post('/api/eval/token').send({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });
      expect((await api().get('/api/auth/me').set(auth(ev.body.token))).status).toBe(200);
    } finally {
      (env as any).REQUIRE_EMAIL_VERIFICATION = false;
    }
  });

  it('with neither SMTP nor dev mode, reset is refused honestly (503) and signup still works without verification', async () => {
    (env as any).EMAIL_DEV_MODE = false;
    try {
      expect((await api().get('/api/auth/email/config')).body).toMatchObject({ available: false });
      const f = await api().post('/api/auth/password/forgot').send({ email: 'kiran@example.com' });
      expect(f.status).toBe(503);
      expect(f.body.error.code).toBe('EMAIL_NOT_CONFIGURED');
      const reg = await api().post('/api/auth/register').send({ email: 'nomail@example.com', password: 'Idli2024ok' });
      expect(reg.status).toBe(201);
      expect(reg.body.verification).toEqual({ delivery: 'none' });
    } finally {
      (env as any).EMAIL_DEV_MODE = undefined;
    }
  });

  it('SMTP configured: the reset email really goes out over SMTP and no link is returned to the browser', async () => {
    const received: string[] = [];
    const server = net.createServer((sock) => {
      let data = false;
      let buf = '';
      sock.write('220 test ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              sock.write('250 queued\r\n');
            } else received.push(line);
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 test\r\n');
          else if (cmd === 'DATA') {
            data = true;
            sock.write('354 go\r\n');
          } else if (cmd === 'QUIT') sock.end('221 bye\r\n');
          else sock.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    Object.assign(env as any, { SMTP_HOST: '127.0.0.1', SMTP_PORT: port, SMTP_SECURE: false });
    try {
      expect((await api().get('/api/auth/email/config')).body).toMatchObject({ smtp: true, devMode: false, available: true });
      await mongoose.connection.db!.collection('emailtokens').deleteMany({ email: 'kiran@example.com' });
      const f = await api().post('/api/auth/password/forgot').send({ email: 'kiran@example.com' });
      expect(f.status).toBe(200);
      expect(f.body.delivery).toBe('email');
      expect(f.body.devLink).toBeUndefined();
      const mail = received.join('\n').replace(/=\n/g, '').replace(/=3D/g, '=');
      expect(mail).toMatch(/Subject: Reset your Twiggy password/);
      expect(mail).toMatch(/reset-password\?token=/);
      expect(mail).toMatch(/To: kiran@example\.com/);
    } finally {
      Object.assign(env as any, { SMTP_HOST: undefined });
      server.close();
    }
  });
});
