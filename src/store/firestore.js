// Production data layer: Firebase Authentication + Cloud Firestore.
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut as fbSignOut } from 'firebase/auth';
import {
  collection, doc, getDoc, setDoc, addDoc, updateDoc, onSnapshot, query, orderBy, limit,
  runTransaction, serverTimestamp, Timestamp,
} from 'firebase/firestore';
import { getFirebase } from '../firebase.js';
import { STATUS, expiryFrom } from '../logic.js';

const toMs = (v) => (v instanceof Timestamp ? v.toMillis() : v);

export function createFirestoreStore() {
  const { app, auth, db } = getFirebase();
  const listingsCol = collection(db, 'listings');

  return {
    mode: 'firebase',
    app,

    onAuth(cb) {
      return onAuthStateChanged(auth, (u) =>
        cb(u ? { uid: u.uid, name: u.displayName || u.email, email: u.email, photo: u.photoURL } : null));
    },
    signIn: () => signInWithPopup(auth, new GoogleAuthProvider()),
    signOut: () => fbSignOut(auth),

    async getProfile(uid) {
      const snap = await getDoc(doc(db, 'users', uid));
      return snap.exists() ? snap.data() : null;
    },
    async saveProfile(uid, { role, displayName, organisation }) {
      await setDoc(doc(db, 'users', uid), { role, displayName, organisation, createdAt: serverTimestamp() });
    },

    /** Real-time feed of the 200 most recent listings. */
    watchListings(cb) {
      const q = query(listingsCol, orderBy('createdAt', 'desc'), limit(200));
      return onSnapshot(q, (snap) => {
        cb(snap.docs.map((d) => {
          const x = d.data();
          return { id: d.id, ...x, createdAt: toMs(x.createdAt) ?? Date.now(), expiresAt: toMs(x.expiresAt), preparedAt: toMs(x.preparedAt) };
        }));
      });
    },

    async createListing(user, profile, data) {
      const preparedAt = data.preparedAt;
      await addDoc(listingsCol, {
        title: data.title,
        description: data.description,
        servings: data.servings,
        pickupPoint: data.pickupPoint,
        dietType: data.dietType,
        allergens: data.allergens,
        storageTip: data.storageTip,
        analysisSource: data.analysisSource,
        shelfLifeHours: data.shelfLifeHours,
        preparedAt: Timestamp.fromMillis(preparedAt),
        expiresAt: Timestamp.fromMillis(expiryFrom(preparedAt, data.shelfLifeHours)),
        donorId: user.uid,
        donorName: profile.organisation || profile.displayName,
        status: STATUS.AVAILABLE,
        claimedBy: null,
        claimerName: null,
        createdAt: serverTimestamp(),
      });
    },

    /** Claim in a transaction so two receivers can never claim the same food. */
    async claim(id, user, profile) {
      const ref = doc(db, 'listings', id);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) throw new Error('Listing no longer exists.');
        const l = snap.data();
        if (l.status !== STATUS.AVAILABLE) throw new Error('Someone else has already claimed this.');
        if (toMs(l.expiresAt) <= Date.now()) throw new Error('This food has passed its safe time.');
        tx.update(ref, {
          status: STATUS.CLAIMED, claimedBy: user.uid,
          claimerName: profile.organisation || profile.displayName, claimedAt: serverTimestamp(),
        });
      });
    },

    async setStatus(id, status) {
      const ref = doc(db, 'listings', id);
      const patch = { status };
      if (status === STATUS.AVAILABLE) Object.assign(patch, { claimedBy: null, claimerName: null, claimedAt: null });
      if (status === STATUS.COLLECTED) patch.collectedAt = serverTimestamp();
      await updateDoc(ref, patch);
    },
  };
}
