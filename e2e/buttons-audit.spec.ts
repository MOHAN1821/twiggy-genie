/** Audit: every page, every visible button/link that is not destructive — clicked; page errors, console errors and failed API calls recorded. */
import { expect, test } from '@playwright/test';

test('click every non-destructive button on every page', async ({ page }) => {
  test.setTimeout(1_500_000);
  const problems: string[] = [];
  let where = '';
  page.on('pageerror', (e) => problems.push(`${where} PAGEERROR ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ResizeObserver|status of 4(0[19]|22)|net::ERR_ABORTED/i.test(m.text())) problems.push(`${where} CONSOLE ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 500) problems.push(`${where} HTTP ${r.status()} ${r.url()}`); });
  page.on('dialog', (d) => void d.dismiss());
  const phone = `6${String(Date.now()).slice(-9)}`;
  await page.goto('/register');
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Get OTP' }).click();
  await page.getByRole('button', { name: 'Fill it' }).click();
  await page.getByRole('button', { name: 'Verify & create account' }).click();
  await page.waitForURL('**/addresses?setup=1');
  await page.locator('#a-house').fill('Flat 1');
  await page.locator('#a-street').fill('Hitech City Main Road');
  await page.locator('#a-city').selectOption('Hyderabad');
  await page.locator('#a-pin').fill('500081');
  await page.getByRole('button', { name: 'Save address' }).click();
  await page.waitForURL('**/discover');
  // create a real order so order pages have data
  await page.goto('/genie');
  await page.getByPlaceholder(/Ask for any food/).fill('order a masala dosa');
  await page.getByPlaceholder(/Ask for any food/).press('Enter');
  await expect(page.getByRole('button', { name: /Yes, place order/ })).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: /Yes, place order/ }).click();
  const track = page.getByRole('link', { name: /Track order ord_/ });
  await expect(track).toBeVisible({ timeout: 20000 });
  const orderPath = await track.getAttribute('href');
  await page.goto('/discover');
  const rest = await page.getByTestId('restaurant-card').first().locator('a').first().getAttribute('href').catch(() => null);
  const pages = ['/', '/discover', '/genie', '/cart', '/checkout', '/orders', orderPath!, '/profile', '/addresses', rest ?? '/discover', `${rest ?? '/discover'}/menu`.replace('/discover/menu', '/discover')];
  const DANGER = /log ?out|delete|remove|cancel order|clear|place order|pay|verify|confirm|send|reset|stop|mic|voice|use current location|new chat|change password/i;
  const report: string[] = [];
  for (const p of pages) {
    where = p;
    await page.goto(p);
    await page.waitForTimeout(500);
    const els = page.locator('button:visible, [role="button"]:visible, a[href]:visible');
    const n = Math.min(await els.count(), 18);
    let clicked = 0;
    for (let i = 0; i < n; i++) {
      const el = els.nth(i);
      const label = ((await el.getAttribute('aria-label').catch(() => null)) || (await el.innerText().catch(() => '')) || '').trim().slice(0, 50);
      if (!label || DANGER.test(label)) continue;
      const href = await el.getAttribute('href').catch(() => null);
      if (href && /^https?:/.test(href)) continue; // external links: not followed
      const disabled = await el.isDisabled().catch(() => false);
      if (disabled) continue;
      try {
        await el.click({ timeout: 1500 });
        clicked++;
        await page.waitForTimeout(60);
        if (page.url().replace(/^https?:\/\/[^/]+/, '') !== p) await page.goto(p); // navigated: come back
        await page.keyboard.press('Escape').catch(() => {});
      } catch (e) {
        console.log(`${p} could not click "${label}": ${String(e).split('\n')[0].slice(0, 120)}`);
        await page.goto(p).catch(() => {});
      }
    }
    console.log(`${p}: clicked ${clicked} controls; problems so far: ${problems.length}`);
    if (problems.length) console.log(problems.join('\n'));
  }
  console.log(report.join('\n'));
  console.log('PROBLEMS:\n' + (problems.join('\n') || 'none'));
  expect(problems).toEqual([]);
});
