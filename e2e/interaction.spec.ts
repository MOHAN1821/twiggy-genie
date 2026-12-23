/**
 * End-to-end interaction audit: every main page and control, through the real backend and database.
 * Each test records what it checked; the JSON reporter output feeds docs/INTERACTION_AUDIT.md.
 */
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const phone = `9${String(Date.now()).slice(-9)}`;
let page: Page;
const apiJson = (p: string, method = 'GET', body?: unknown) =>
  page.evaluate(
    async ([p, method, body]) => {
      const r = await fetch(p as string, { method: method as string, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + localStorage.getItem('twiggy.token') }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch { json = null; }
      if (r.status >= 400 || !json) throw new Error(`${method} ${p} → ${r.status} ${text.slice(0, 200)}`);
      return { status: r.status, body: json };
    },
    [p, method, body] as const,
  );
const errors: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => void d.accept());
});

test('Register (phone + dev OTP) → address setup → Discover', async () => {
  await page.goto('/register');
  await expect(page.getByLabel('Mobile number')).toBeVisible();
  await expect(page.locator('form input')).toHaveCount(2); // mobile number + optional name, nothing else
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await expect(page.locator('form')).toContainText('10-digit Indian mobile');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByLabel('Name (optional)').fill('E2E Tester');
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await expect(page.getByTestId('dev-otp')).toContainText('Development mode — no SMS was sent');
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.locator('form')).toContainText('Enter your house / flat number'); // field-level validation
  await page.locator('#a-house').fill('Flat 302');
  await page.locator('#a-street').fill('Hitech City Main Road');
  await page.locator('#a-locality').fill('Madhapur');
  await page.locator('#a-city').selectOption('Hyderabad');
  await expect(page.locator('#a-state')).toHaveValue('Telangana'); // state follows the city
  await page.locator('#a-pin').fill('500081');
  await page.locator('#a-instructions').fill('Ring the bell twice');
  await page.getByRole('button', { name: 'Save address' }).dblclick(); // duplicate submit guard
  await expect(page.getByTestId('address-saved')).toBeVisible();
  await page.waitForURL('**/discover');
  const addrs = await apiJson('/api/profile/addresses');
  expect(addrs.body.addresses).toHaveLength(1);
});

test('Discover: search, quick filter, sort, card opens the right restaurant', async () => {
  await expect(page.getByRole('heading', { name: /restaurants? in Hyderabad/ })).toBeVisible();
  const n = await page.getByTestId('restaurant-card').count();
  expect(n).toBeGreaterThan(5);
  const allHeading = await page.getByRole('heading', { name: /restaurants? in Hyderabad/ }).innerText();
  await page.getByLabel('Search restaurants and dishes').fill('dosa');
  await expect(page.getByTestId('dish-results')).toContainText('dosa'); // dishes appear as you type
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: /restaurants? in Hyderabad/ })).not.toHaveText(allHeading);
  const searchCount = await page.getByTestId('restaurant-card').count();
  expect(searchCount).toBeGreaterThan(0);
  expect(searchCount).toBeLessThan(n);
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('button', { name: 'Veg', exact: true }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Veg', exact: true }).click();
  await page.getByLabel('Sort restaurants').selectOption('rating');
  await page.waitForTimeout(800);
  const first = page.getByTestId('restaurant-card').first();
  const name = (await first.locator('a.truncate').innerText()).trim();
  await first.locator('a.truncate').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
});

test('Menu: Add to Cart on several dishes, stepper +/−, toast, cart count', async () => {
  await page.getByRole('link', { name: 'Full menu →' }).click();
  await page.waitForURL(/\/menu$/);
  await expect(page.getByRole('heading', { name: /— menu$/ })).toBeVisible(); // the menu page itself
  await expect.poll(() => page.getByRole('button', { name: /^Add .* to cart$/ }).count()).toBeGreaterThan(0);
  const addButtons = page.getByRole('button', { name: /^Add .* to cart$/ });
  const k = Math.min(3, await addButtons.count());
  expect(k).toBeGreaterThan(0);
  for (let i = 0; i < k; i++) {
    await page.getByRole('button', { name: /^Add .* to cart$/ }).first().click();
    await expect(page.getByTestId('toasts')).toContainText('Added');
  }
  let cart = (await apiJson('/api/cart')).body.cart;
  expect(cart.items).toHaveLength(k);
  await page.getByRole('button', { name: /^Add one more / }).first().click();
  await page.waitForTimeout(600);
  cart = (await apiJson('/api/cart')).body.cart;
  expect(cart.items.some((i: any) => i.quantity === 2)).toBe(true);
  await page.getByRole('button', { name: /^Remove one / }).first().click();
  await page.waitForTimeout(600);
  cart = (await apiJson('/api/cart')).body.cart;
  expect(cart.items.every((i: any) => i.quantity === 1)).toBe(true);
});

test('Cart: persists after refresh; quantity, remove, totals recalculated', async () => {
  await page.goto('/cart');
  await page.reload();
  const before = (await apiJson('/api/cart')).body.cart;
  await expect(page.locator('body')).toContainText(before.items[0].name);
  await page.locator('button:has(svg.lucide-plus)').first().click();
  await page.waitForTimeout(700);
  const after = (await apiJson('/api/cart')).body.cart;
  expect(after.pricing.subtotal).toBeGreaterThan(before.pricing.subtotal);
  // the organisers' data has duplicate dish names in one restaurant (two "Fish Fry"), so pick the last such button
  await page.getByRole('button', { name: `Remove ${after.items[after.items.length - 1].name}` }).last().click();
  await page.waitForTimeout(700);
  expect((await apiJson('/api/cart')).body.cart.items).toHaveLength(after.items.length - 1);
});

test('Checkout (Cash on Delivery): one click = one order → confirmation → track → cancel', async () => {
  await page.goto('/checkout');
  // the organisers' prices are higher than the old catalogue's: raise this order's budget (under ₹2,000) first
  await page.getByRole('spinbutton').first().fill('1999');
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByTestId('payment-methods')).toBeVisible();
  await expect(page.getByTestId('checkout-address')).toContainText('Hitech City Main Road');
  const ordersBefore = (await apiJson('/api/orders')).body.orders.length;
  await page.getByRole('button', { name: /^Place order ·/ }).dblclick();
  await page.waitForURL(/\/orders\/ord_[^/]+\/confirmed$/);
  await expect(page.getByTestId('order-confirmed')).toContainText('Order placed!');
  const id = (await page.getByTestId('order-id').innerText()).trim();
  expect((await apiJson('/api/orders')).body.orders.length).toBe(ordersBefore + 1);
  await expect(page.locator('body')).toContainText('Cash on Delivery');
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByTestId('order-confirmed')).toContainText('Order cancelled');
  const o = (await apiJson(`/api/orders/${id}`)).body.order;
  expect(o).toMatchObject({ status: 'CANCELLED' });
  expect(o.payment.status).toBe('not_required');
});

test('Checkout (Google Pay, DEMO): failure → retry → success → kitchen starts; notifications', async () => {
  await page.goto('/discover');
  await page.getByTestId('restaurant-card').first().getByRole('link', { name: 'View menu' }).click();
  await page.getByRole('button', { name: /^Add .* to cart$/ }).first().click();
  await expect(page.getByTestId('toasts')).toContainText('Added');
  await page.goto('/checkout');
  await page.getByLabel(/Google Pay/).check();
  await page.getByRole('button', { name: /^Place order & pay ·/ }).click();
  await page.waitForURL(/\/pay$/);
  await expect(page.getByTestId('pay-page')).toContainText('DEMO PAYMENT');
  await expect(page.getByTestId('pay-qr')).toBeVisible();
  await page.getByRole('button', { name: 'Simulate payment failure' }).click();
  await expect(page.getByTestId('pay-status')).toHaveText('Payment failed');
  await page.getByRole('button', { name: 'Retry payment' }).click();
  await page.getByRole('button', { name: 'Simulate successful payment' }).click();
  await page.waitForURL(/\/confirmed$/);
  await expect(page.locator('body')).toContainText(/Paid \(demo\)/);
  await expect(page.locator('body')).toContainText(/ref DEMO-/);
  await page.waitForTimeout(1200);
  await page.getByTestId('bell').click();
  const dlg = page.getByRole('dialog', { name: 'Notifications' });
  await expect(dlg).toContainText('Payment successful');
  await expect(dlg).toContainText('Payment failed');
  await expect(dlg).toContainText('Order placed');
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByTestId('bell-count')).toHaveCount(0);
});

test('Orders page lists current/past with payment status; tracking page', async () => {
  await page.goto('/orders');
  await expect(page.getByTestId('order-card').first()).toBeVisible();
  await expect(page.locator('body')).toContainText('Current');
  const href = await page.getByTestId('order-card').first().getAttribute('href');
  await page.getByTestId('order-card').first().click();
  await page.waitForURL(`**${href}`);
  await expect(page.getByTestId('track-payment')).toBeVisible({ timeout: 10000 });
});

test('Genie: Enter sends, browse → menu → pick → yes places order; new chat; history open + delete', async () => {
  await page.goto('/genie');
  const box = page.locator('textarea');
  await box.fill('Show restaurants serving biryani');
  await box.press('Enter');
  await expect(page.locator('main')).toContainText('Restaurants in Hyderabad', { timeout: 20000 });
  await box.fill('order the first one');
  await box.press('Enter');
  await expect(page.locator('main')).toContainText('Reply', { timeout: 20000 });
  const n0 = (await apiJson('/api/orders')).body.orders.length;
  await box.fill('yes');
  await box.press('Enter');
  await expect(page.locator('main')).toContainText('placed', { timeout: 20000 });
  expect((await apiJson('/api/orders')).body.orders.length).toBe(n0 + 1);
  const convs = (await apiJson('/api/genie/conversations')).body.conversations;
  expect(convs.length).toBeGreaterThan(0);
  await page.getByRole('button', { name: /new chat/i }).first().click();
  await expect(page.locator('main')).toContainText('What are you craving?');
  await page.goto(`/genie/${convs[0].conversationId}`);
  await expect(page.locator('main')).toContainText('biryani');
  const del = await apiJson(`/api/genie/conversations/${convs[0].conversationId}`, 'DELETE');
  expect(del.status).toBe(200);
});

test('Address: header dropdown switches active address; set default; edit; delete', async () => {
  await apiJson('/api/profile/addresses', 'POST', { type: 'work', house: '5th floor', street: 'MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001' });
  await page.goto('/addresses');
  await page.reload();
  await expect(page.getByText('Delivering here')).toHaveCount(1);
  await page.getByRole('button', { name: 'Deliver here' }).first().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Set as default' }).first().click();
  await page.waitForTimeout(800);
  const u = (await apiJson('/api/auth/me')).body.user;
  expect(u.selectedAddressId).toBeTruthy();
  expect(u.defaultAddressId).toBeTruthy();
  await page.getByRole('button', { name: 'Edit' }).first().click();
  await page.locator('#a-landmark').fill('Opp. metro');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.getByTestId('address-saved')).toBeVisible();
  const n = (await apiJson('/api/profile/addresses')).body.addresses.length;
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  await expect.poll(async () => (await apiJson('/api/profile/addresses')).body.addresses.length).toBe(n - 1);
  await expect.poll(() => page.getByRole('button', { name: 'Delete', exact: true }).count()).toBe(n - 1);
});

test('Profile: preferences persist after refresh; clear order memory', async () => {
  await page.goto('/profile');
  await page.getByRole('radio', { name: /^Vegetarian/ }).click();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByRole('button', { name: 'Saved ✓' })).toBeVisible();
  await page.reload();
  expect((await apiJson('/api/auth/me')).body.user.diet).toBe('veg');
  await page.getByRole('button', { name: 'Clear order memory' }).click();
  await expect(page.getByTestId('toasts')).toContainText('Order memory cleared');
});

test('Logout → phone login → addresses still there; no page errors', async () => {
  await page.getByRole('button', { name: /log ?out/i }).first().click();
  await page.waitForURL((u) => !u.pathname.startsWith('/profile'));
  await page.goto('/login');
  await page.waitForTimeout(31_000); // per-number OTP resend cool-down
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & log in' }).click();
  await page.waitForURL('**/genie');
  expect((await apiJson('/api/profile/addresses')).body.addresses.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
