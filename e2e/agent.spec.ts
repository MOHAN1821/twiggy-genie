/** Browser proof: Discover live suggestions + Genie result cards (real tool output) with working Add-to-cart. */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let page: Page;
const errors: string[] = [];
const phone = `8${String(Date.now()).slice(-9)}`;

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

test('Discover: live suggestions while typing (partial, case-insensitive), arrow + Enter picks one', async () => {
  const box = page.getByLabel('Search restaurants and dishes');
  await box.click();
  await box.pressSequentially('PANEER tik', { delay: 30 });
  const list = page.getByTestId('search-suggestions');
  await expect(list.getByRole('option').first()).toBeVisible();
  await expect(list).toContainText(/paneer tikka/i);
  await box.press('ArrowDown');
  const first = (await list.getByRole('option').first().locator('span.font-medium').innerText()).trim();
  await box.press('Enter');
  await expect(box).toHaveValue(first);
  await expect(page.getByTestId('dish-results')).toBeVisible();
  // nonsense → explicit empty state
  await box.fill('zzqxnotafood');
  await expect(page.getByTestId('search-suggestions')).toContainText('No dish or product matches');
  await box.fill('');
});

test('Genie: "Find fresh fruits under ₹200" shows product cards; Add puts that item in the real cart', async () => {
  await page.goto('/genie');
  const input = page.getByPlaceholder(/Ask for any food/);
  await input.fill('Find fresh fruits under ₹200');
  await input.press('Enter');
  const cards = page.getByTestId('genie-dish-card');
  await expect(cards.first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('search_food_catalog').first()).toBeVisible();
  const name = (await cards.first().getByTestId('dish-name').first().innerText()).trim();
  await cards.first().getByRole('button', { name: `Add ${name} to cart` }).click();
  await expect(page.getByTestId('toasts')).toContainText(`Added ${name}`);
  // the backend cart has it
  const cart = await page.evaluate(async () => {
    const t = localStorage.getItem('twiggy.token') ?? Object.values(localStorage).find((v) => String(v).startsWith('ey'));
    return (await (await fetch('/api/cart', { headers: { Authorization: `Bearer ${t}` } })).json());
  });
  expect(JSON.stringify(cart)).toContain(name);
  // cards survive a reload (persisted with the conversation)
  await page.reload();
  await expect(page.getByTestId('genie-dish-card').first()).toBeVisible({ timeout: 15000 });
  expect(errors).toEqual([]);
});

test('Genie: "order margherita pizza near me" → partner dish → preview → yes → real order id; "restaurants near me" → partner cards first', async () => {
  await page.goto('/genie');
  const input = page.getByPlaceholder(/Ask for any food/);
  await input.fill('order margherita pizza near me');
  await input.press('Enter');
  await expect(page.getByText(/Margherita Pizza/).first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('preview_order').first()).toBeVisible();
  await expect(page.getByText('discover_nearby')).toHaveCount(0); // a food request is never answered with map listings
  await input.fill('yes');
  await input.press('Enter');
  await expect(page.getByRole('link', { name: /Track order ord_/ })).toBeVisible({ timeout: 20000 });

  await page.goto('/genie');
  await page.getByPlaceholder(/Ask for any food/).fill('restaurants near me');
  await page.getByPlaceholder(/Ask for any food/).press('Enter');
  const cards = page.getByTestId('genie-restaurant-card');
  await expect(cards.first()).toBeVisible({ timeout: 20000 });
  await expect(cards.first()).toContainText('Twiggy partner');
  await expect(cards.first().getByRole('link', { name: /View full menu/ })).toBeVisible();
  const firstDish = cards.first().getByTestId('genie-dish-card').first();
  const name = (await firstDish.getByTestId('dish-name').first().innerText()).trim();
  await firstDish.getByRole('button', { name: `Add ${name} to cart` }).click();
  await expect(page.getByTestId('toasts')).toContainText(`Added ${name}`);
  expect(errors).toEqual([]);
});

test('no external places anywhere: Discover has no "Near you", Genie never calls discover_nearby; homepage has no demo chat', async () => {
  const calls: string[] = [];
  page.on('request', (r) => calls.push(r.url()));
  await page.goto('/discover');
  await expect(page.getByRole('heading', { name: /restaurants? in Hyderabad/ })).toBeVisible();
  await page.getByLabel('Search restaurants and dishes').fill('biryani');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dish-results')).toBeVisible();
  await expect(page.getByTestId('near-you')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/Near you|not on Twiggy|Not a Twiggy partner|OpenStreetMap/i);
  await page.goto('/genie');
  await page.getByPlaceholder(/Ask for any food/).fill('restaurants near me');
  await page.getByPlaceholder(/Ask for any food/).press('Enter');
  await expect(page.getByTestId('genie-restaurant-card').first()).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('discover_nearby')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/not on Twiggy|Not a Twiggy partner|OpenStreetMap/i);
  expect(calls.some((u) => u.includes('/api/discovery'))).toBe(false);
  // homepage: no fake conversation or tool badges; it links to the real Genie and Discover
  await page.goto('/');
  await expect(page.getByTestId('how-genie-works')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/✓ search_restaurants|Here's my pick/);
  await page.getByRole('link', { name: 'Open Discover' }).click();
  await page.waitForURL('**/discover');
});
