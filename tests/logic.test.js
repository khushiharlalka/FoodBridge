import { describe, it, expect } from 'vitest';
import {
  STATUS, fallbackAnalyse, normaliseAnalysis, validateListing, freshness,
  visibleFeed, canTransition, impactSummary, expiryFrom,
} from '../src/logic.js';

const NOW = Date.UTC(2026, 10, 1, 12, 0, 0);
const H = 3600e3;

describe('fallbackAnalyse (rule-based analysis used when Gemini is unavailable)', () => {
  it('detects non-veg dishes and shortens shelf life', () => {
    const r = fallbackAnalyse('Chicken biryani and raita');
    expect(r.dietType).toBe('non-veg');
    expect(r.shelfLifeHours).toBe(2);
    expect(r.allergens).toContain('dairy');
  });
  it('treats packaged/dry food as longer-lasting veg', () => {
    const r = fallbackAnalyse('Packaged biscuits and bananas');
    expect(r.dietType).toBe('veg');
    expect(r.shelfLifeHours).toBe(12);
    expect(r.allergens).toEqual(['gluten']);
  });
  it('handles plurals and builds a title', () => {
    const r = fallbackAnalyse('eggs and rotis, left after lunch');
    expect(r.allergens).toEqual(expect.arrayContaining(['egg', 'gluten']));
    expect(r.title).toBe('Eggs and rotis');
  });
});

describe('normaliseAnalysis (guards against bad model output)', () => {
  it('keeps valid Gemini fields and marks the source', () => {
    const r = normaliseAnalysis({ title: 'Veg pulao', dietType: 'veg', allergens: ['dairy'], shelfLifeHours: 3, storageTip: 'Cover it.' }, 'veg pulao');
    expect(r).toMatchObject({ title: 'Veg pulao', dietType: 'veg', allergens: ['dairy'], shelfLifeHours: 3, source: 'gemini' });
  });
  it('caps shelf life at 24 h and drops unknown allergens / diet types', () => {
    const r = normaliseAnalysis({ title: 'x', dietType: 'keto', allergens: ['dairy', 'plutonium', 'DAIRY'], shelfLifeHours: 96 }, 'paneer curry');
    expect(r.shelfLifeHours).toBe(24);
    expect(r.allergens).toEqual(['dairy']);
    expect(r.dietType).toBe('veg');
  });
  it('falls back entirely on non-object output', () => {
    expect(normaliseAnalysis(null, 'fish curry').source).toBe('rules');
  });
});

describe('validateListing', () => {
  const good = { description: 'Dal and rice', servings: 20, pickupPoint: 'Mess A', shelfLifeHours: 3 };
  it('accepts a valid listing', () => expect(validateListing(good).ok).toBe(true));
  it('rejects bad servings, short description, missing pickup, long shelf life', () => {
    const v = validateListing({ description: 'abc', servings: 0, pickupPoint: '', shelfLifeHours: 30 });
    expect(Object.keys(v.errors).sort()).toEqual(['description', 'pickupPoint', 'servings', 'shelfLifeHours']);
  });
  it('rejects fractional and oversized servings', () => {
    expect(validateListing({ ...good, servings: 2.5 }).ok).toBe(false);
    expect(validateListing({ ...good, servings: 501 }).ok).toBe(false);
  });
});

describe('freshness and feed', () => {
  it('buckets by time left', () => {
    expect(freshness(NOW + 2 * H + 5 * 60e3, NOW)).toMatchObject({ level: 'fresh', label: '2 h 5 min left' });
    expect(freshness(NOW + 30 * 60e3, NOW)).toMatchObject({ level: 'urgent', label: '30 min left' });
    expect(freshness(NOW - 1, NOW).level).toBe('expired');
  });
  it('shows only available, unexpired items, soonest first, with diet filter', () => {
    const ls = [
      { id: 'a', status: 'available', expiresAt: NOW + 3 * H, dietType: 'veg' },
      { id: 'b', status: 'available', expiresAt: NOW + 1 * H, dietType: 'non-veg' },
      { id: 'c', status: 'claimed', expiresAt: NOW + 2 * H, dietType: 'veg' },
      { id: 'd', status: 'available', expiresAt: NOW - 1, dietType: 'veg' },
      { id: 'e', status: 'available', expiresAt: NOW + 2 * H, dietType: 'vegan' },
    ];
    expect(visibleFeed(ls, { nowMs: NOW }).map((l) => l.id)).toEqual(['b', 'e', 'a']);
    expect(visibleFeed(ls, { nowMs: NOW, diet: 'veg' }).map((l) => l.id)).toEqual(['e', 'a']);
    expect(visibleFeed(ls, { nowMs: NOW, diet: 'non-veg' }).map((l) => l.id)).toEqual(['b']);
  });
  it('computes expiry from preparation time', () => expect(expiryFrom(NOW, 3)).toBe(NOW + 3 * H));
});

describe('canTransition (status machine, mirrors firestore.rules)', () => {
  const donor = { uid: 'd1', role: 'donor' };
  const recv = { uid: 'r1', role: 'receiver' };
  const other = { uid: 'r2', role: 'receiver' };
  const avail = { donorId: 'd1', status: STATUS.AVAILABLE, claimedBy: null };
  const claimed = { donorId: 'd1', status: STATUS.CLAIMED, claimedBy: 'r1' };
  it('only receivers claim available food', () => {
    expect(canTransition(avail, 'claimed', recv)).toBe(true);
    expect(canTransition(avail, 'claimed', donor)).toBe(false);
    expect(canTransition(claimed, 'claimed', other)).toBe(false);
  });
  it('only the claimer can release; donor or claimer can mark collected', () => {
    expect(canTransition(claimed, 'available', recv)).toBe(true);
    expect(canTransition(claimed, 'available', other)).toBe(false);
    expect(canTransition(claimed, 'collected', donor)).toBe(true);
    expect(canTransition(claimed, 'collected', recv)).toBe(true);
    expect(canTransition(claimed, 'collected', other)).toBe(false);
  });
  it('donor can withdraw only unclaimed listings', () => {
    expect(canTransition(avail, 'cancelled', donor)).toBe(true);
    expect(canTransition(claimed, 'cancelled', donor)).toBe(false);
  });
});

describe('impactSummary', () => {
  it('counts only collected listings and applies stated factors', () => {
    const s = impactSummary([
      { status: 'collected', servings: 40, donorId: 'd1', claimedBy: 'r1', pickupPoint: 'Mess A' },
      { status: 'collected', servings: 60, donorId: 'd2', claimedBy: 'r1', pickupPoint: 'Mess A' },
      { status: 'claimed', servings: 99, donorId: 'd3', claimedBy: 'r2', pickupPoint: 'Food court' },
    ]);
    expect(s).toMatchObject({ listings: 2, servings: 100, kg: 35, co2e: 87.5, donors: 2, receivers: 1, byPoint: { 'Mess A': 100 } });
  });
});
