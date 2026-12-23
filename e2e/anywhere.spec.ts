/**
 * Any Indian location, end to end in a real browser:
 * typed location / current location (permission + fallback) → universal search (fruits, cakes, groceries, meals)
 * → Twiggy Mart item → cart → checkout → FIFO order queue → order status → Genie.
 * Runs without a geocoder (the sandbox has no internet): "City, State" is accepted as typed and
 * "Use current location" falls back to manual entry with a clear message.
 */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let page: Page;
const errors: string[] = [];
const phone = `6${String(Date.now()).slice(-9)}`;

test.beforeAll(async ({ browser }) => {
  // browser permission granted and a device position near Madhavadara, Visakhapatnam
  page = await (await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 17.7525, longitude: 83.2453 } })).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
});

test('Sign up; address form offers current location AND manual entry; Deliver to accepts only the six cities', async () => {
  await page.goto('/register');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
  await expect(page.getByRole('button', { name: /Use current location/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Enter address manually/ })).toBeVisible();
  await page.goto('/discover');
  await expect(page.getByRole('heading', { name: 'Where should we deliver?' })).toBeVisible();
  // current location: permission granted, but no address lookup service here → clear fallback to typing
  await page.getByRole('button', { name: 'Use current location' }).click();
  await expect(page.getByTestId('deliver-to')).toContainText(/Type your city, area or PIN code/);
  await page.getByLabel('Deliver to: city, area or PIN code').fill('zzqx');
  await page.getByRole('button', { name: 'Set location' }).click();
  await expect(page.getByTestId('deliver-to')).toContainText(/Couldn't find|not available/);
  await page.getByLabel('Deliver to: city, area or PIN code').fill('Bobbili, Andhra Pradesh');
  await page.getByRole('button', { name: 'Set location' }).click();
  await expect(page.getByTestId('deliver-to')).toContainText(/delivers only in Visakhapatnam, Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad/);
  await page.getByLabel('Deliver to: city, area or PIN code').fill('Visakhapatnam, Andhra Pradesh');
  await page.getByRole('button', { name: 'Set location' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Delivering to Visakhapatnam');
  // Visakhapatnam's real partner menus (data/partners/visakhapatnam.csv) — never restaurants from another city
  await expect(page.getByRole('heading', { name: /restaurants? in Visakhapatnam/ })).toBeVisible();
  // one of the two real Visakhapatnam partners (Suchi Ruchi closes at 22:00, so at night only Sri Sai Ram's is listed)
  await expect(page.locator('main')).toContainText(/Suchi Ruchi Restaurant|Sri Sai Ram's Sun Rise Restaurant/);
  await expect(page.locator('main')).not.toContainText('Kolkata');
  const cards = page.getByTestId('restaurant-card');
  await expect(cards.first()).toBeVisible();
  for (let i = 0; i < (await cards.count()); i++) await expect(cards.nth(i)).toContainText(/Visakhapatnam|TWIGGY MART/);
  await expect(page.locator('body')).not.toContainText(/Prototype Kitchen|DEMO KITCHEN|demo price/i);
});

test('Universal search: partial + case-insensitive for fruit, cake, grocery; category chips; add to cart', async () => {
  await page.getByLabel('Search restaurants and dishes').fill('APPL');
  const apple = page.getByTestId('dish-result').filter({ hasText: 'Apple (Shimla)' });
  await expect(apple).toContainText('1 kg');
  await expect(apple).toContainText('Twiggy Mart');
  await expect(apple).toContainText('Available');
  await apple.getByRole('button', { name: 'Add Apple (Shimla) to cart' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Added Apple (Shimla)');
  await page.getByLabel('Search restaurants and dishes').fill('');
  await page.getByRole('button', { name: '🎂 Cakes & Bakery' }).click();
  await expect(page.getByTestId('dish-results')).toContainText('Black Forest Cake');
  await page.getByRole('button', { name: '🛒 Groceries' }).click();
  const milk = page.getByTestId('dish-result').filter({ hasText: 'Toned Milk' });
  await expect(milk).toContainText('500 ml');
  await milk.getByRole('button', { name: 'Add Toned Milk to cart' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Added Toned Milk');
});

test('Cart → checkout → order joins the FIFO queue → accepted → tracking → cancel', async () => {
  await page.goto('/cart');
  await expect(page.locator('body')).toContainText('Apple (Shimla)');
  await expect(page.locator('body')).toContainText('Toned Milk');
  await page.getByRole('button', { name: 'Review order' }).click();
  await expect(page.getByTestId('checkout-store')).toContainText("Twiggy's own catalogue");
  const ack = page.getByRole('checkbox').filter({ hasText: '' });
  if (await page.getByText(/acknowledge|unverified/i).count()) await ack.first().check().catch(() => {});
  await page.getByRole('button', { name: /Place order/ }).click();
  await page.waitForURL(/\/orders\/ord_[^/]+\/confirmed/);
  const orderId = page.url().match(/ord_[^/]+/)![0];
  const token = await page.evaluate(() => localStorage.getItem('twiggy.token'));
  let o: any = null;
  for (let i = 0; i < 240; i++) { // FIFO: earlier orders (e.g. restored after a restart) are accepted first
    o = (await (await page.request.get(`/api/orders/${orderId}`, { headers: { Authorization: `Bearer ${token}` } })).json()).order;
    if (o.status === 'ACCEPTED') break;
    await page.waitForTimeout(500);
  }
  expect(o).toMatchObject({ status: 'ACCEPTED', kitchenQueue: { state: 'accepted' }, restaurant: { name: 'Twiggy Mart' } });
  expect(o.items.map((i: any) => i.name)).toEqual(['Apple (Shimla)', 'Toned Milk']);
  await page.goto(`/orders/${orderId}`);
  await expect(page.locator('body')).toContainText(/Accepted/i);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /Cancel order/i }).click();
  await expect(page.locator('body')).toContainText(/Cancelled/i);
});

test('Genie: fruits and groceries in natural language, preview first, order only after yes', async () => {
  await page.goto('/genie');
  await expect(page.locator('body')).toContainText('2 kg apples and a dozen bananas'); // example chips cover all categories
  const box = page.getByRole('textbox').first();
  await box.fill('2 kg apples and a dozen bananas');
  await box.press('Enter');
  await expect(page.locator('body')).toContainText('Twiggy Mart', { timeout: 15000 });
  await expect(page.locator('body')).toContainText('Banana (Robusta)', { timeout: 15000 });
  await box.fill('yes');
  await box.press('Enter');
  await expect(page.locator('body')).toContainText(/ord_/, { timeout: 15000 });
  expect(errors).toEqual([]);
});
