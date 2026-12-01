// Firestore security-rules tests. Run with: npm run test:rules
// (starts the Firestore emulator, needs Java 11+ and firebase-tools).
import { readFileSync } from 'node:fs';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, getDoc, Timestamp } from 'firebase/firestore';

let env;
const future = () => Timestamp.fromMillis(Date.now() + 3 * 3600e3);
const listing = (o = {}) => ({
  title: 'Veg pulao', description: 'Veg pulao from dinner', servings: 30, pickupPoint: 'Mess A',
  dietType: 'veg', allergens: [], shelfLifeHours: 3, expiresAt: future(), donorId: 'donor1',
  status: 'available', claimedBy: null, claimerName: null, ...o,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'foodbridge-rules-test',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
afterAll(() => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/donor1'), { role: 'donor', organisation: 'Mess A' });
    await setDoc(doc(db, 'users/recv1'), { role: 'receiver', organisation: 'NSS' });
    await setDoc(doc(db, 'users/recv2'), { role: 'receiver', organisation: 'NGO' });
    await setDoc(doc(db, 'listings/L1'), listing());
    await setDoc(doc(db, 'listings/L2'), listing({ status: 'claimed', claimedBy: 'recv1' }));
  });
});
const as = (uid) => env.authenticatedContext(uid).firestore();

describe('users', () => {
  it('signed-out users cannot read', () => assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/donor1'))));
  it('user creates own profile with valid role', () => assertSucceeds(setDoc(doc(as('new1'), 'users/new1'), { role: 'receiver', organisation: 'Club' })));
  it('cannot create profile for someone else', () => assertFails(setDoc(doc(as('new1'), 'users/new2'), { role: 'donor', organisation: 'X' })));
  it('cannot use an invalid role', () => assertFails(setDoc(doc(as('new1'), 'users/new1'), { role: 'admin', organisation: 'X' })));
  it('cannot change role later', () => assertFails(updateDoc(doc(as('recv1'), 'users/recv1'), { role: 'donor' })));
});

describe('listings: create', () => {
  it('donor posts a valid listing', () => assertSucceeds(setDoc(doc(as('donor1'), 'listings/N1'), listing())));
  it('receiver cannot post', () => assertFails(setDoc(doc(as('recv1'), 'listings/N1'), listing({ donorId: 'recv1' }))));
  it('donor cannot post as another donor', () => assertFails(setDoc(doc(as('donor1'), 'listings/N1'), listing({ donorId: 'x' }))));
  it('rejects servings out of range', () => assertFails(setDoc(doc(as('donor1'), 'listings/N1'), listing({ servings: 0 }))));
  it('rejects shelf life over 24 h', () => assertFails(setDoc(doc(as('donor1'), 'listings/N1'), listing({ shelfLifeHours: 48 }))));
  it('rejects already-expired food', () => assertFails(setDoc(doc(as('donor1'), 'listings/N1'), listing({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) }))));
});

describe('listings: status machine', () => {
  const claim = (uid) => ({ status: 'claimed', claimedBy: uid, claimerName: 'x', claimedAt: Timestamp.now() });
  it('receiver claims available food', () => assertSucceeds(updateDoc(doc(as('recv1'), 'listings/L1'), claim('recv1'))));
  it('receiver cannot claim on behalf of someone else', () => assertFails(updateDoc(doc(as('recv1'), 'listings/L1'), claim('recv2'))));
  it('donor cannot claim', () => assertFails(updateDoc(doc(as('donor1'), 'listings/L1'), claim('donor1'))));
  it('cannot claim already-claimed food', () => assertFails(updateDoc(doc(as('recv2'), 'listings/L2'), claim('recv2'))));
  it('claimer cannot sneak in other field changes', () => assertFails(updateDoc(doc(as('recv1'), 'listings/L1'), { ...claim('recv1'), servings: 500 })));
  it('claimer releases claim', () => assertSucceeds(updateDoc(doc(as('recv1'), 'listings/L2'), { status: 'available', claimedBy: null, claimerName: null, claimedAt: null })));
  it('other receiver cannot release', () => assertFails(updateDoc(doc(as('recv2'), 'listings/L2'), { status: 'available', claimedBy: null, claimerName: null, claimedAt: null })));
  it('donor marks collected', () => assertSucceeds(updateDoc(doc(as('donor1'), 'listings/L2'), { status: 'collected', collectedAt: Timestamp.now() })));
  it('stranger cannot mark collected', () => assertFails(updateDoc(doc(as('recv2'), 'listings/L2'), { status: 'collected', collectedAt: Timestamp.now() })));
  it('donor withdraws unclaimed listing', () => assertSucceeds(updateDoc(doc(as('donor1'), 'listings/L1'), { status: 'cancelled' })));
  it('donor cannot withdraw claimed listing', () => assertFails(updateDoc(doc(as('donor1'), 'listings/L2'), { status: 'cancelled' })));
});
