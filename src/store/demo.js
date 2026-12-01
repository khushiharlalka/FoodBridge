// Offline demo data layer with the same interface as the Firestore store.
// Used when no Firebase config is present (e.g. a local walkthrough) and in tests.
import { STATUS, canTransition, expiryFrom } from '../logic.js';

const KEY = 'foodbridge-demo-v1';
const H = 3600 * 1000;

export const DEMO_USERS = {
  donor: { uid: 'demo-donor', name: 'Mess Supervisor (Demo)', email: 'mess@demo.local', photo: null },
  receiver: { uid: 'demo-receiver', name: 'NSS Volunteer (Demo)', email: 'nss@demo.local', photo: null },
};
const DEMO_PROFILES = {
  'demo-donor': { role: 'donor', displayName: 'Mess Supervisor', organisation: 'Men\'s Hostel Mess Block' },
  'demo-receiver': { role: 'receiver', displayName: 'NSS Volunteer', organisation: 'NSS Food Drive Team' },
};

function seed(now) {
  const mk = (id, o) => ({
    id, status: STATUS.AVAILABLE, claimedBy: null, claimerName: null, analysisSource: 'rules', createdAt: o.preparedAt + 10 * 60000, ...o,
    expiresAt: expiryFrom(o.preparedAt, o.shelfLifeHours),
  });
  return [
    mk('s1', { title: 'Veg pulao and dal tadka', description: 'Veg pulao and dal tadka left after dinner, kept in covered steel containers', servings: 40, pickupPoint: 'Hostel Mess Block A, back gate', dietType: 'veg', allergens: [], shelfLifeHours: 3, storageTip: 'Keep covered and distribute quickly; do not leave in the sun.', preparedAt: now - 1.2 * H, donorId: 'other-1', donorName: 'Ladies Hostel Mess' }),
    mk('s2', { title: 'Paneer butter masala with rotis', description: 'Paneer butter masala with rotis from a department event', servings: 25, pickupPoint: 'Academic Block 2, foyer', dietType: 'veg', allergens: ['dairy', 'gluten'], shelfLifeHours: 3, storageTip: 'Keep covered and distribute quickly; do not leave in the sun.', preparedAt: now - 2.3 * H, donorId: 'other-2', donorName: 'CSE Dept Event Team' }),
    mk('s3', { title: 'Packaged biscuits and bananas', description: 'Packaged biscuits and bananas from a fest stall', servings: 60, pickupPoint: 'Main Auditorium, gate 3', dietType: 'veg', allergens: ['gluten'], shelfLifeHours: 12, storageTip: 'Keep covered in a cool, dry place.', preparedAt: now - 1 * H, donorId: 'other-3', donorName: 'Fest Hospitality Desk' }),
    mk('s4', { title: 'Egg curry and rice', description: 'Egg curry and rice', servings: 18, pickupPoint: 'Food Court, counter 4', dietType: 'non-veg', allergens: ['egg'], shelfLifeHours: 2, storageTip: 'Keep covered and distribute quickly; do not leave in the sun.', preparedAt: now - 0.5 * H, donorId: 'demo-donor', donorName: 'Men\'s Hostel Mess Block' }),
    mk('h1', { title: 'Chole and jeera rice', description: 'Chole and jeera rice', servings: 35, pickupPoint: 'Hostel Mess Block A, back gate', dietType: 'veg', allergens: [], shelfLifeHours: 3, storageTip: '', preparedAt: now - 30 * H, donorId: 'demo-donor', donorName: 'Men\'s Hostel Mess Block', status: STATUS.COLLECTED, claimedBy: 'demo-receiver', claimerName: 'NSS Food Drive Team' }),
    mk('h2', { title: 'Idli and sambar', description: 'Idli and sambar', servings: 50, pickupPoint: 'Food Court, counter 4', dietType: 'veg', allergens: [], shelfLifeHours: 3, storageTip: '', preparedAt: now - 52 * H, donorId: 'other-2', donorName: 'CSE Dept Event Team', status: STATUS.COLLECTED, claimedBy: 'ngo-1', claimerName: 'Local NGO Partner' }),
  ];
}

export function createDemoStore({ storage = globalThis.localStorage, now = () => Date.now() } = {}) {
  let listings;
  try { listings = JSON.parse(storage?.getItem(KEY) || 'null'); } catch { listings = null; }
  if (!Array.isArray(listings)) listings = seed(now());

  let currentUser = null;
  const authSubs = new Set();
  const listingSubs = new Set();
  const persist = () => { try { storage?.setItem(KEY, JSON.stringify(listings)); } catch { /* storage may be unavailable */ } };
  const emit = () => { persist(); const copy = listings.map((l) => ({ ...l })); listingSubs.forEach((cb) => cb(copy)); };
  const actor = () => ({ uid: currentUser?.uid, role: DEMO_PROFILES[currentUser?.uid]?.role });

  return {
    mode: 'demo',
    app: null,
    onAuth(cb) { authSubs.add(cb); cb(currentUser); return () => authSubs.delete(cb); },
    async signIn(as = 'receiver') { currentUser = DEMO_USERS[as]; authSubs.forEach((cb) => cb(currentUser)); },
    async signOut() { currentUser = null; authSubs.forEach((cb) => cb(null)); },
    async getProfile(uid) { return DEMO_PROFILES[uid] || null; },
    async saveProfile(uid, p) { DEMO_PROFILES[uid] = p; },
    watchListings(cb) { listingSubs.add(cb); cb(listings.map((l) => ({ ...l }))); return () => listingSubs.delete(cb); },

    async createListing(user, profile, data) {
      listings.unshift({
        id: 'd' + Math.random().toString(36).slice(2, 9),
        ...data,
        expiresAt: expiryFrom(data.preparedAt, data.shelfLifeHours),
        donorId: user.uid, donorName: profile.organisation || profile.displayName,
        status: STATUS.AVAILABLE, claimedBy: null, claimerName: null, createdAt: now(),
      });
      emit();
    },

    async claim(id, user, profile) {
      const l = listings.find((x) => x.id === id);
      if (!l) throw new Error('Listing no longer exists.');
      if (!canTransition(l, STATUS.CLAIMED, actor())) throw new Error('Someone else has already claimed this.');
      if (l.expiresAt <= now()) throw new Error('This food has passed its safe time.');
      Object.assign(l, { status: STATUS.CLAIMED, claimedBy: user.uid, claimerName: profile.organisation || profile.displayName });
      emit();
    },

    async setStatus(id, status) {
      const l = listings.find((x) => x.id === id);
      if (!l || !canTransition(l, status, actor())) throw new Error('That action is not allowed.');
      l.status = status;
      if (status === STATUS.AVAILABLE) Object.assign(l, { claimedBy: null, claimerName: null });
      emit();
    },

    reset() { listings = seed(now()); emit(); },
  };
}
