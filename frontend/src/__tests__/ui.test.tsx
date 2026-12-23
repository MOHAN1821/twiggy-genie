import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Bill, DietBadge, RichText, SafetyBadge } from '../components/ui';
import { inr, qs } from '../lib/api';
import { Register } from '../pages/Auth';
import { AuthProvider } from '../lib/auth';

describe('api helpers', () => {
  it('builds query strings without empty values', () => {
    expect(qs({ query: 'dosa', city: '', maxPrice: 300, excludeAllergens: ['peanuts', 'dairy'], minSpice: undefined })).toBe('query=dosa&maxPrice=300&excludeAllergens=peanuts%2Cdairy');
  });
  it('formats rupees', () => {
    expect(inr(1234.5)).toBe('₹1,234.5');
    expect(inr(null)).toBe('—');
  });
});

describe('UI components', () => {
  it('RichText renders bold/bullets and never injects HTML', () => {
    const html = renderToStaticMarkup(<RichText text={'**Bold** text\n• item <script>alert(1)</script>'} />);
    expect(html).toContain('<strong>Bold</strong>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
  it('Bill shows all fees and the total from the server', () => {
    const html = renderToStaticMarkup(<Bill pricing={{ subtotal: 200, gst: 10, deliveryFee: 25, platformFee: 5, packagingFee: 10, total: 250 }} />);
    for (const t of ['Item total', 'GST', 'Delivery fee', 'Platform fee', 'Packaging', '₹250']) expect(html).toContain(t);
  });
  it('safety and diet badges', () => {
    expect(renderToStaticMarkup(<SafetyBadge safety={{ verdict: 'unverified', unverifiedAllergens: ['peanuts'] }} />)).toContain('peanuts unverified');
    expect(renderToStaticMarkup(<DietBadge diet="veg" />)).toContain('Veg');
  });
});

describe('Registration page', () => {
  it('is phone-number-first and asks for nothing else (no city, diet, budget, allergies)', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <AuthProvider>
          <Register />
        </AuthProvider>
      </MemoryRouter>,
    );
    // phone-number-first: mobile number (+91), optional name, nothing else
    for (const label of ['Create your account', 'Mobile number', '+91', 'Name (optional)', 'Get OTP']) expect(html).toContain(label);
    expect(html).toContain('type="tel"');
    expect(html).not.toMatch(/Allerg(y|ies)<|type="checkbox"|Default budget|>City<|>Diet<|type="email"|type="password"/);
    expect(html.toLowerCase()).not.toContain('peanut');
  });
});

import { timeOfDaySuggestion } from '../pages/Genie';
describe('time-of-day suggestion (IST)', () => {
  it('picks a meal for the hour in India', () => {
    const at = (iso: string) => timeOfDaySuggestion(new Date(iso));
    expect(at('2026-12-21T08:00:00+05:30').label).toBe('Breakfast time');
    expect(at('2026-12-21T13:00:00+05:30').label).toBe('Lunch time');
    expect(at('2026-12-21T17:30:00+05:30').label).toBe('Evening snack');
    expect(at('2026-12-21T20:00:00+05:30').label).toBe('Dinner time');
    expect(at('2026-12-21T01:00:00+05:30').label).toBe('Late night');
  });
});

describe('weather suggestion (bonus)', () => {
  it('suggests by real weather and stays silent otherwise', async () => {
    const { weatherSuggestion } = await import('../pages/Genie');
    expect(weatherSuggestion(null)).toBeNull();
    expect(weatherSuggestion({ temperature: 24, code: 63 })?.prompt).toMatch(/pakoras|soup/);
    expect(weatherSuggestion({ temperature: 37, code: 0 })?.prompt).toMatch(/cold/);
    expect(weatherSuggestion({ temperature: 12, code: 2 })?.prompt).toMatch(/soup|momos/);
    expect(weatherSuggestion({ temperature: 26, code: 1 })).toBeNull();
  });
});

describe('phone validation', () => {
  it('accepts Indian mobile numbers only', async () => {
    const { validIndianMobile } = await import('../pages/Auth');
    for (const p of ['9876543210', '98765 43210', '919876543210', '09876543210']) expect(validIndianMobile(p)).toBe(true);
    for (const p of ['5876543210', '12345', '98765432101']) expect(validIndianMobile(p)).toBe(false);
  });
});

describe('address validation', () => {
  it('requires house, street, one of the six cities and a PIN code of that city (state follows the city)', async () => {
    const { validateAddress } = await import('../pages/Addresses');
    const ok = { house: '12', street: 'MG Road', city: 'Hyderabad', state: 'Telangana', pincode: '500032' };
    expect(validateAddress(ok)).toEqual({});
    expect(Object.keys(validateAddress({ house: '', street: '', city: '', state: '', pincode: '' })).sort()).toEqual(['city', 'house', 'pincode', 'street']);
    expect(validateAddress({ ...ok, city: 'Kolkata', state: 'West Bengal', pincode: '700001' }).city).toMatch(/Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad, Pune/);
    expect(validateAddress({ ...ok, city: 'vizag', state: '', pincode: '530018' }).city).toBeTruthy(); // not served
    expect(validateAddress({ ...ok, city: 'Pune', state: '', pincode: '411005' })).toEqual({});
    expect(validateAddress({ ...ok, pincode: '560001' }).pincode).toMatch(/not a Hyderabad PIN code/);
    expect(validateAddress({ ...ok, state: 'Karnataka' }).state).toMatch(/Hyderabad is in Telangana/);
    expect(validateAddress({ ...ok, pincode: '012345' }).pincode).toMatch(/6-digit/);
    expect(validateAddress({ ...ok, pincode: '50003' }).pincode).toMatch(/6-digit/);
  });
});
