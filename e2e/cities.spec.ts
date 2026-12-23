/** Six supported cities: address create + edit, Discover search and Genie search in each (real local data). */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let page: Page;
const errors: string[] = [];
const phone = `9${String(Date.now()).slice(-9)}`;

const CITIES = [
  { city: 'Visakhapatnam', state: 'Andhra Pradesh', street: 'Beach Road', locality: 'MVP Colony', pin: '530017', menus: true },
  { city: 'Bengaluru', state: 'Karnataka', street: '100 Feet Road', locality: 'Indiranagar', pin: '560038', menus: true },
  { city: 'Chennai', state: 'Tamil Nadu', street: 'Anna Salai', locality: 'T Nagar', pin: '600017', menus: true },
  { city: 'New Delhi', state: 'Delhi', street: 'Janpath', locality: 'Connaught Place', pin: '110001', menus: true },
  { city: 'Mumbai', state: 'Maharashtra', street: 'Bandra Kurla Complex', locality: 'Bandra East', pin: '400051', menus: true },
  { city: 'Hyderabad', state: 'Telangana', street: 'Hitech City Main Road', locality: 'Madhapur', pin: '500081', menus: true },
  { city: 'Pune', state: 'Maharashtra', street: 'FC Road', locality: 'Shivajinagar', pin: '411005', menus: true },
];

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/register');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
});

test('address form: City is a dropdown of the seven served cities; state follows; wrong-city PIN is refused', async () => {
  await expect(page.locator('#a-city option')).toHaveCount(8); // placeholder + 7 cities
  const opts = await page.locator('#a-city option').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()));
  expect(opts.map((o) => o.replace(/\s*\(.*\)$/, '')).filter((o) => o !== 'Choose a city')).toEqual(CITIES.map((c) => c.city));
  expect(opts.join(' ')).not.toMatch(/Kolkata/);
  await page.locator('#a-house').fill('12-3');
  await page.locator('#a-street').fill('Anna Salai');
  await page.locator('#a-city').selectOption('Chennai');
  await expect(page.locator('#a-state')).toHaveValue('Tamil Nadu');
  await page.locator('#a-pin').fill('560001');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.locator('form')).toContainText('560001 is not a Chennai PIN code');
});

for (const c of CITIES) {
  test(`${c.city}: create + edit address, Discover search, Genie search`, async () => {
    // create (manual entry; no GPS needed)
    await page.goto('/addresses?new=1');
    await page.locator('#a-house').fill(`Flat ${c.pin.slice(-2)}`);
    await page.locator('#a-street').fill(c.street);
    await page.locator('#a-locality').fill(c.locality);
    await page.locator('#a-city').selectOption(c.city);
    await expect(page.locator('#a-state')).toHaveValue(c.state);
    await page.locator('#a-pin').fill(c.pin);
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(page.getByTestId('address-saved')).toContainText(c.city);
    // edit it: change the locality; it is read back from the database
    const card = page.locator('.card').filter({ hasText: c.street }).filter({ hasText: c.pin });
    await card.getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#a-city')).toHaveValue(c.city);
    await page.locator('#a-locality').fill(`${c.locality} West`);
    await page.getByRole('button', { name: 'Save address' }).click();
    await expect(page.getByTestId('address-saved')).toContainText(`${c.locality} West`);
    await expect(page.locator('.card').filter({ hasText: c.pin }).getByTestId('address-lines')).toContainText(c.state);

    // Discover: results only for this city
    await page.goto('/discover');
    // the organisers' dataset names the city "Delhi"; addresses use "New Delhi"
    if (c.menus) await expect(page.getByRole('heading', { name: new RegExp(`restaurants? in ${c.city === 'New Delhi' ? '(New )?Delhi' : c.city}`) })).toBeVisible();
    else await expect(page.getByTestId('store-only-notice')).toContainText(`no partner restaurant menus in ${c.city}`);
    await page.getByLabel('Search restaurants and dishes').fill('biryani');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dish-results')).toBeVisible();
    if (!c.menus) {
      const rows = page.getByTestId('dish-result');
      const n = await rows.count();
      for (let i = 0; i < n; i++) await expect(rows.nth(i)).toContainText('Twiggy Mart'); // nothing from another city
    }

    // Genie: uses the saved address (no city in the message)
    await page.goto('/genie');
    const input = page.getByPlaceholder(/Ask for any food/);
    await input.fill('Find biryani');
    await input.press('Enter');
    await expect(page.getByText(new RegExp(`for ${c.city === 'New Delhi' ? '(New )?Delhi' : c.city}`)).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('search_food_catalog').first()).toBeVisible();
  });
}

test('Genie: an unsupported city asks for one of the served cities and searches nothing', async () => {
  await page.goto('/genie');
  const input = page.getByPlaceholder(/Ask for any food/);
  await input.fill('Find pizza in Kolkata');
  await input.press('Enter');
  await expect(page.getByText(/delivers only in/).first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByText(/Which of these (six|seven|\d+) cities should I use/).first()).toBeVisible();
  expect(errors).toEqual([]);
});
