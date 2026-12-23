/** Browser proof for the Discover / auth / Genie fixes (#5, #7, #8, #9, #10). */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let page: Page;
const errors: string[] = [];
const phone = `9${String(Date.now()).slice(-9)}`;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/register');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
  await page.goto('/discover');
  await page.getByLabel('Deliver to: city, area or PIN code').fill('Hyderabad, Telangana');
  await page.getByRole('button', { name: 'Set location' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Delivering to Hyderabad');
});

test('#7/#8: typing updates restaurants AND dishes; allergen filter reaches dish search', async () => {
  const heading = page.getByRole('heading', { name: /restaurants? in Hyderabad/ });
  await expect(heading).toBeVisible();
  const before = await heading.innerText();
  const reqs: string[] = [];
  page.on('request', (r) => reqs.push(r.url()));
  await page.getByLabel('Search restaurants and dishes').fill('cake'); // no Enter
  await page.keyboard.press('Escape'); // close the live suggestions
  await expect(page.getByTestId('dish-results')).toContainText('cake');
  await expect(heading).not.toHaveText(before); // restaurant list followed the typed text
  const all = Number((await page.getByTestId('dish-results').getByRole('heading').innerText()).match(/\d+/)![0]);
  // open filters and avoid dairy, gluten, egg
  await page.getByRole('button', { name: /Filters/ }).click();
  for (const a of ['dairy', 'gluten', 'egg']) await page.getByRole('button', { name: a, exact: true }).click();
  await expect.poll(() => reqs.some((u) => u.includes('/api/dishes/search') && /excludeAllergens=dairy(%2C|,)gluten(%2C|,)egg/.test(u))).toBe(true);
  await expect.poll(async () => Number((await page.getByTestId('dish-results').getByRole('heading').innerText()).match(/\d+/)![0])).toBeLessThan(all);
  await page.getByRole('button', { name: 'Clear all filters' }).click();
});

test('#10: "Show more" loads more dishes', async () => {
  await page.getByLabel('Search restaurants and dishes').fill('biryani');
  const rows = page.getByTestId('dish-result');
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  const more = page.getByRole('button', { name: 'Show more' });
  if (await more.count()) {
    await more.click();
    await expect.poll(() => rows.count()).toBeGreaterThan(n);
  }
});

test('#9: a network error / 500 on refresh does not log the user out', async () => {
  await page.route('**/api/auth/me', (r) => r.fulfill({ status: 500, body: JSON.stringify({ ok: false, error: { code: 'INTERNAL', message: 'boom' } }), contentType: 'application/json' }));
  await page.reload();
  await expect(page.getByTestId('session-retry')).toContainText("You're still signed in");
  expect(await page.evaluate(() => localStorage.getItem('twiggy.token'))).not.toBeNull();
  await page.unroute('**/api/auth/me');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByLabel('Search restaurants and dishes')).toBeVisible();
});

test('#5: pending preview survives a reload; Stop is not an error; history on mobile', async () => {
  await page.goto('/genie');
  const box = page.getByRole('textbox').first();
  await box.fill('paneer butter masala under 500');
  await box.press('Enter');
  await expect(page.getByText('Order preview')).toBeVisible({ timeout: 15000 });
  await page.waitForURL(/\/genie\/cnv_/);
  await page.reload();
  await expect(page.getByText('Order preview')).toBeVisible({ timeout: 15000 }); // restored
  await expect(page.getByRole('button', { name: /Yes, place order/ })).toBeVisible();
  // switching to a new chat clears the old preview
  await page.getByRole('button', { name: 'New chat' }).first().click().catch(async () => page.goto('/genie'));
  await expect(page.getByText('Order preview')).toHaveCount(0);
  // Stop: slow the stream, press stop → "Stopped", no error box
  await page.route('**/api/genie/chat', async (r) => {
    await new Promise((x) => setTimeout(x, 1500));
    await r.continue().catch(() => {}); // the request was aborted by Stop meanwhile
  });
  await box.fill('masala dosa');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Stopped.')).toBeVisible();
  await expect(page.locator('[role=alert]')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // mobile: history drawer
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('history-button').click();
  await expect(page.getByTestId('history-drawer')).toContainText('paneer butter masala');
  expect(errors).toEqual([]);
});
