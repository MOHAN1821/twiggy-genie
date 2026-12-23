/**
 * Email + mobile authentication, end to end in a real browser against the running app and database.
 * Needs EMAIL_DEV_MODE / OTP_DEV_MODE (default outside production): links and codes are shown on screen.
 */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const stamp = String(Date.now()).slice(-9);
const email = `e2e.${stamp}@example.com`;
const phone = `8${stamp}`;
let page: Page;
const errors: string[] = [];
const me = () => page.evaluate(async () => (await fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + localStorage.getItem('twiggy.token') } })).json());

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
});

test('Email sign-up: validation, password rules, account created, verification link, address setup', async () => {
  await page.goto('/register');
  await page.getByRole('tab', { name: 'Email' }).click();
  await expect(page).toHaveURL(/method=email/);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('email-signup-form')).toContainText('Enter your name');
  await page.getByLabel('Full name').fill('Email Tester');
  await page.getByLabel('Email').fill('not-an-email');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('email-signup-form')).toContainText('valid email');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('abcdefgh');
  await expect(page.getByTestId('pw-rules')).toContainText('At least one letter and one number');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('email-signup-form')).toContainText('at least one letter and one number');
  await page.getByLabel('Password', { exact: true }).fill('Tandoori42');
  await page.getByRole('button', { name: 'Show password' }).first().click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByLabel('Confirm password').fill('Tandoori43');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('email-signup-form')).toContainText('do not match');
  await page.getByLabel('Confirm password').fill('Tandoori42');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByTestId('signup-done')).toContainText('Account created');
  await expect(page.getByTestId('dev-email-link')).toContainText('Development mode — no email was sent');
  const link = await page.getByTestId('dev-email-link').getByRole('link').getAttribute('href');
  expect(link).toMatch(/\/verify-email\?token=/);
  expect((await me()).user).toMatchObject({ email, name: 'Email Tester', emailVerified: false });
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL('**/addresses?setup=1');

  // open the verification link (as if from the inbox)
  await page.goto(new URL(link!).pathname + new URL(link!).search);
  await expect(page.getByTestId('verify-ok')).toContainText(`${email} is verified`);
  // single use
  await page.goto(new URL(link!).pathname + new URL(link!).search);
  await expect(page.getByTestId('verify-error')).toContainText('invalid or has expired');
  expect((await me()).user.emailVerified).toBe(true);
});

test('Duplicate email is refused with a clear message', async () => {
  const dup = await page.evaluate(async (email) => {
    const r = await fetch('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'X', email: email.toUpperCase(), password: 'Tandoori42' }) });
    return { s: r.status, j: await r.json() };
  }, email);
  expect(dup.s).toBe(409);
  expect(dup.j.error.message).toMatch(/already exists/);
});

test('Logout → email login: wrong password error, then success; profile persisted', async () => {
  await page.goto('/profile');
  await expect(page.getByTestId('login-security')).toContainText(email);
  await expect(page.getByTestId('login-security')).toContainText('Verified');
  await page.getByRole('button', { name: /log ?out/i }).first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/profile'));
  expect(await page.evaluate(() => localStorage.getItem('twiggy.token'))).toBeNull();
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Email' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Tandoori99');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByTestId('email-form')).toContainText('Invalid email or password');
  await page.getByLabel('Password', { exact: true }).fill('Tandoori42');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL('**/addresses?setup=1'); // no address yet → address setup, same as phone sign-up
  expect((await me()).user.name).toBe('Email Tester');
});

test('Forgot password → reset link → weak password refused → new password works, old one does not', async () => {
  await page.getByRole('button', { name: /log ?out/i }).first().click().catch(() => {});
  await page.evaluate(() => localStorage.removeItem('twiggy.token'));
  await page.goto('/login?method=email');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByTestId('forgot-sent')).toContainText('If an account exists');
  const link = await page.getByTestId('dev-email-link').getByRole('link').getAttribute('href');
  await page.goto(new URL(link!).pathname + new URL(link!).search);
  await page.getByLabel('New password', { exact: true }).fill('password');
  await page.getByLabel('Confirm new password').fill('password');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByTestId('reset-form')).toContainText('Password:');
  await page.getByLabel('New password', { exact: true }).fill('NewTandoori77');
  await page.getByLabel('Confirm new password').fill('NewTandoori77');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByTestId('reset-done')).toContainText('Password updated');
  await page.getByTestId('reset-done').getByRole('link', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('Tandoori42');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByTestId('email-form')).toContainText('Invalid email or password');
  await page.getByLabel('Password', { exact: true }).fill('NewTandoori77');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL('**/addresses?setup=1');
});

test('Profile: change password (old refused, new works)', async () => {
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByLabel('Current password').fill('wrongpass1');
  await page.getByLabel('New password', { exact: true }).fill('Biryani2026');
  await page.getByLabel('Confirm password').fill('Biryani2026');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByTestId('change-password-form')).toContainText('Current password is incorrect');
  await page.getByLabel('Current password').fill('NewTandoori77');
  await page.getByRole('button', { name: 'Update password' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Password changed');
  await page.reload();
  expect((await me()).user.email).toBe(email); // still signed in with the fresh token
  const r = await page.evaluate(async (email) => (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Biryani2026' }) })).status, email);
  expect(r).toBe(200);
});

test('Mobile sign-up still works; that account adds an email login and logs in with it to the same profile', async () => {
  await page.getByRole('button', { name: /log ?out/i }).first().click();
  await page.goto('/register');
  await expect(page.getByRole('tab', { name: 'Mobile number' })).toHaveAttribute('aria-selected', 'true');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByLabel('Name (optional)').fill('Phone Tester');
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
  const id = (await me()).user.id;
  await page.goto('/profile');
  await expect(page.getByTestId('login-security')).toContainText(`+91${phone}`);
  await page.getByRole('button', { name: 'Add email login' }).click();
  await page.getByTestId('add-email-form').getByLabel('Email').fill(email); // taken
  await page.getByLabel('Password', { exact: true }).fill('Dosa2024ab');
  await page.getByLabel('Confirm password').fill('Dosa2024ab');
  await page.getByRole('button', { name: 'Add email login' }).click();
  await expect(page.getByTestId('add-email-form')).toContainText('Another account already uses this email');
  const email2 = `phone.${stamp}@example.com`;
  await page.getByTestId('add-email-form').getByLabel('Email').fill(email2);
  await page.getByRole('button', { name: 'Add email login' }).click();
  await expect(page.getByTestId('login-security')).toContainText(email2);
  await expect(page.getByTestId('login-security')).toContainText('Not verified');
  await page.getByRole('button', { name: /log ?out/i }).first().click();
  await page.goto('/login?method=email');
  await page.getByLabel('Email').fill(email2);
  await page.getByLabel('Password', { exact: true }).fill('Dosa2024ab');
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.waitForURL('**/addresses?setup=1');
  expect((await me()).user).toMatchObject({ id, phone: `+91${phone}`, email: email2 });
  expect(errors).toEqual([]);
});
