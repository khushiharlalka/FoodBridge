// End-to-end flow tests against the demo store (same interface as the Firestore store).
import { describe, it, expect, beforeEach } from 'vitest';
import { createDemoStore, DEMO_USERS } from '../src/store/demo.js';
import { impactSummary } from '../src/logic.js';

const memStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

describe('donor -> receiver -> collected flow', () => {
  let store, latest;
  beforeEach(() => { store = createDemoStore({ storage: memStorage() }); store.watchListings((l) => (latest = l)); });

  it('posts, claims, prevents double claim, collects and updates impact', async () => {
    const donorProfile = await store.getProfile(DEMO_USERS.donor.uid);
    await store.signIn('donor');
    await store.createListing(DEMO_USERS.donor, donorProfile, {
      title: 'Veg biryani', description: 'Veg biryani from dinner', servings: 30, pickupPoint: 'Mess A',
      dietType: 'veg', allergens: [], shelfLifeHours: 3, storageTip: '', analysisSource: 'rules', preparedAt: Date.now(),
    });
    const id = latest[0].id;
    expect(latest[0].status).toBe('available');
    const before = impactSummary(latest).servings;

    // donor cannot claim own food
    await expect(store.claim(id, DEMO_USERS.donor, donorProfile)).rejects.toThrow();

    await store.signIn('receiver');
    const recvProfile = await store.getProfile(DEMO_USERS.receiver.uid);
    await store.claim(id, DEMO_USERS.receiver, recvProfile);
    expect(latest.find((l) => l.id === id)).toMatchObject({ status: 'claimed', claimedBy: 'demo-receiver' });

    // second claim fails
    await expect(store.claim(id, DEMO_USERS.receiver, recvProfile)).rejects.toThrow(/already claimed/);

    await store.setStatus(id, 'collected');
    expect(latest.find((l) => l.id === id).status).toBe('collected');
    expect(impactSummary(latest).servings).toBe(before + 30);
  });

  it('rejects claiming expired food', async () => {
    const shared = memStorage();
    createDemoStore({ storage: shared }).reset(); // seed data prepared "now"
    const p = await store.getProfile(DEMO_USERS.receiver.uid);
    // same data, clock moved 48 h ahead -> every seeded listing has expired
    const s = createDemoStore({ storage: shared, now: () => Date.now() + 48 * 3600e3 });
    await s.signIn('receiver');
    await expect(s.claim('s1', DEMO_USERS.receiver, p)).rejects.toThrow(/safe time/);
  });
});
