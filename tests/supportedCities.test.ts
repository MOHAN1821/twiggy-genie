import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  delete process.env.SUPPORTED_CITIES;
  vi.resetModules();
});

describe('served cities are configurable (SUPPORTED_CITIES in .env)', () => {
  it('defaults to the organisers\u2019 six cities (no SUPPORTED_CITIES set)', async () => {
    delete process.env.SUPPORTED_CITIES;
    vi.resetModules();
    const m = await import('../backend/src/domain/supportedCities.js');
    expect(m.SUPPORTED_CITY_NAMES).toEqual(['Bengaluru', 'Chennai', 'New Delhi', 'Mumbai', 'Hyderabad', 'Pune']);
  });

  it('can be switched to the cities of another dataset (known cities keep their state and PIN rules; City:State for others)', async () => {
    process.env.SUPPORTED_CITIES = 'Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune, Mysuru:Karnataka';
    vi.resetModules();
    const m = await import('../backend/src/domain/supportedCities.js');
    expect(m.SUPPORTED_CITY_NAMES).toEqual(['Bengaluru', 'Mumbai', 'New Delhi', 'Hyderabad', 'Chennai', 'Pune', 'Mysuru']);
    expect(m.supportedCity('Visakhapatnam')).toBeNull();
    expect(m.addressCityProblems({ city: 'Pune', pincode: '411001' })).toEqual({});
    expect(m.addressCityProblems({ city: 'Pune', pincode: '560001' }).pincode).toMatch(/not a Pune PIN code/);
    expect(m.supportedCity('mysuru')?.state).toBe('Karnataka');
  });

  it('an unknown city without a state is a startup error (never silently ignored)', async () => {
    process.env.SUPPORTED_CITIES = 'Atlantis';
    vi.resetModules();
    await expect(import('../backend/src/domain/supportedCities.js')).rejects.toThrow(/Atlantis:<State>/);
  });
});
