import { describe, expect, it } from 'vitest';
import { classifyAllergens, classifyCuisines, classifyDiet, classifyJain, classifySpice, normalizeAllergen, sanitizeText } from '../backend/src/domain/classify.js';
import { evaluateDishSafety, allowedDishDiets } from '../backend/src/domain/guardrails.js';
import { distanceKm, etaMinutes } from '../backend/src/domain/eta.js';
import { computePricing, priceLines } from '../backend/src/domain/pricing.js';
import { cityKey } from '../backend/src/domain/city.js';

describe('diet classifier (fail-closed)', () => {
  it('detects non-veg, egg and veg', () => {
    expect(classifyDiet('Chicken Dum Biryani', 'Biryani').diet).toBe('nonveg');
    expect(classifyDiet('Egg Curry', 'Mains').diet).toBe('egg');
    expect(classifyDiet('Paneer Butter Masala', 'North Indian Gravy').diet).toBe('veg');
    expect(classifyDiet('Veg Sausage Pizza', 'Pizza').diet).toBe('veg');
  });
  it('marks ambiguous dishes unknown instead of veg', () => {
    expect(classifyDiet('Hyderabadi Dum Biryani', 'Recommended').diet).toBe('unknown');
    expect(classifyDiet('Momos', 'Starters').diet).toBe('unknown');
  });
  it('treats un-labelled bakery items as egg-possible but eggless as veg', () => {
    expect(classifyDiet('Chocolate Truffle Cake', 'Cakes').diet).toBe('egg');
    expect(classifyDiet('Chocolate Truffle Cake (Eggless)', 'Cakes').diet).toBe('veg');
  });
});

describe('jain classifier', () => {
  it('only explicit Jain without forbidden ingredients is yes', () => {
    expect(classifyJain('Jain Pav Bhaji', 'Pav Bhaji', 'veg')).toBe('no'); // pav bhaji = potato
    expect(classifyJain('Plain Dosa (Without Onion Garlic)', 'Without Onion Garlic', 'veg')).toBe('yes');
    expect(classifyJain('Jain Paneer Tikka', 'Starters', 'veg')).toBe('yes');
    expect(classifyJain('Paneer Tikka', 'Starters', 'veg')).toBe('unknown');
    expect(classifyJain('Aloo Paratha', 'Breads', 'veg')).toBe('no');
    expect(classifyJain('Chicken Tikka', 'Starters', 'nonveg')).toBe('no');
  });
});

describe('allergen classifier', () => {
  it('never marks a dish allergen-free', () => {
    const a = classifyAllergens('Steamed Rice', 'Rice');
    expect(Object.values(a).every((v) => v === 'unknown' || v === 'may_contain' || v === 'contains')).toBe(true);
    expect(a.peanuts).toBe('unknown');
  });
  it('detects named and likely allergens', () => {
    expect(classifyAllergens('Peanut Chikki', 'Sweets').peanuts).toBe('contains');
    expect(classifyAllergens('Kaju Katli', 'Sweets').tree_nuts).toBe('contains');
    expect(classifyAllergens('Paneer Tikka', 'Starters').dairy).toBe('contains');
    expect(classifyAllergens('Butter Naan', 'Breads').gluten).toBe('contains');
    expect(classifyAllergens('Veg Poha', 'Breakfast').peanuts).toBe('may_contain');
  });
  it('normalises free-text allergen names', () => {
    expect(normalizeAllergen('Peanuts')).toBe('peanuts');
    expect(normalizeAllergen('milk')).toBe('dairy');
    expect(normalizeAllergen('cashews')).toBe('tree_nuts');
    expect(normalizeAllergen('kiwi')).toBeNull();
  });
});

describe('spice + cuisine + sanitisation', () => {
  it('spice levels', () => {
    expect(classifySpice('Chicken 65', 'Starters')).toBe(3);
    expect(classifySpice('Paneer Tikka Masala', 'Mains')).toBe(2);
    expect(classifySpice('Vanilla Ice Cream', 'Desserts')).toBe(0);
    expect(classifySpice('Hot Chocolate', 'Beverages')).toBe(0);
  });
  it('cuisine tags come from dish/section text', () => {
    expect(classifyCuisines('Masala Dosa', 'South Indian')).toContain('South Indian');
    expect(classifyCuisines('Veg Hakka Noodles', 'Chinese')).toContain('Chinese');
  });
  it('strips control characters and markup from untrusted text', () => {
    expect(sanitizeText('Nice<script>\u0007 dish`')).toBe('Nicescript dish');
  });
});

describe('guardrails', () => {
  const dish = (o: Partial<any>) => ({ name: 'X', diet: 'veg', jain: 'unknown', allergens: { peanuts: 'unknown' }, ...o });
  it('diet matrix', () => {
    expect(allowedDishDiets('veg')).toEqual(['veg']);
    expect(allowedDishDiets('eggetarian')).toEqual(['veg', 'egg']);
    expect(evaluateDishSafety({ diet: 'veg', allergens: [] }, dish({ diet: 'nonveg' })).verdict).toBe('blocked');
    expect(evaluateDishSafety({ diet: 'veg', allergens: [] }, dish({ diet: 'unknown' })).verdict).toBe('blocked');
    expect(evaluateDishSafety({ diet: 'eggetarian', allergens: [] }, dish({ diet: 'egg' })).verdict).toBe('safe');
    expect(evaluateDishSafety({ diet: 'jain', allergens: [] }, dish({ jain: 'unknown' })).verdict).toBe('blocked');
    expect(evaluateDishSafety({ diet: 'jain', allergens: [] }, dish({ jain: 'yes' })).verdict).toBe('safe');
  });
  it('allergens: contains/may_contain block, unknown is unverified (never safe)', () => {
    expect(evaluateDishSafety({ diet: 'nonveg', allergens: ['peanuts'] }, dish({ allergens: { peanuts: 'contains' } })).verdict).toBe('blocked');
    expect(evaluateDishSafety({ diet: 'nonveg', allergens: ['peanuts'] }, dish({ allergens: { peanuts: 'may_contain' } })).verdict).toBe('blocked');
    const u = evaluateDishSafety({ diet: 'nonveg', allergens: ['peanuts'] }, dish({}));
    expect(u.verdict).toBe('unverified');
    expect(u.unverifiedAllergens).toEqual(['peanuts']);
    // allergen we cannot model -> still unverified, and blocked if the name mentions it
    expect(evaluateDishSafety({ diet: 'nonveg', allergens: ['kiwi'] }, dish({ name: 'Kiwi Mojito' })).verdict).toBe('blocked');
    expect(evaluateDishSafety({ diet: 'nonveg', allergens: ['kiwi'] }, dish({ name: 'Lime Soda' })).verdict).toBe('unverified');
  });
});

describe('ETA, pricing, cities (deterministic)', () => {
  it('same inputs -> same distance and ETA', () => {
    const r = { restaurantId: 'rst_1', locality: 'Kengeri' };
    const a = distanceKm(r, { locality: 'Indiranagar' });
    const b = distanceKm(r, { locality: 'Indiranagar' });
    expect(a).toEqual(b);
    expect(a.method).toBe('estimated');
    expect(etaMinutes(20, 4)).toBe(20 + 5 + 12);
  });
  it('haversine when coordinates exist', () => {
    const d = distanceKm({ restaurantId: 'r', coordinates: { lat: 12.97, lng: 77.59 } }, { lat: 12.98, lng: 77.6 });
    expect(d.method).toBe('haversine');
    expect(d.km).toBeGreaterThan(0.5);
    expect(d.km).toBeLessThan(2);
  });
  it('pricing adds GST and fees server-side', () => {
    const p = computePricing(priceLines([{ dishId: 'd', name: 'x', unitPrice: 200, quantity: 2 }]), 4);
    expect(p).toEqual({ currency: 'INR', subtotal: 400, gst: 20, deliveryFee: 32, platformFee: 5, packagingFee: 10, total: 467 });
  });
  it('city aliases', () => {
    expect(cityKey('Bangalore')).toBe('bengaluru');
    expect(cityKey(' new  DELHI ')).toBe('new delhi');
    expect(cityKey('Bobbili')).toBe('bobbili');
  });
});
