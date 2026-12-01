// Pure, framework-free business logic for FoodBridge.
// Kept separate from Firebase so it can be unit-tested and reused by the
// Gemini fallback path.

export const STATUS = Object.freeze({
  AVAILABLE: 'available',
  CLAIMED: 'claimed',
  COLLECTED: 'collected',
  CANCELLED: 'cancelled',
});

export const ROLES = Object.freeze({ DONOR: 'donor', RECEIVER: 'receiver' });

// Conversion factors used on the Impact page. They are stated assumptions,
// shown to the user, not measured values.
export const KG_PER_SERVING = 0.35; // typical cooked meal portion
export const CO2E_PER_KG_FOOD = 2.5; // kg CO2e avoided per kg of food not wasted (order-of-magnitude estimate)

const NON_VEG_WORDS = ['chicken', 'mutton', 'fish', 'egg', 'prawn', 'meat', 'beef', 'pork', 'keema', 'omelette'];
const ALLERGEN_WORDS = {
  dairy: ['paneer', 'milk', 'curd', 'dahi', 'cheese', 'butter', 'ghee', 'cream', 'raita', 'kheer'],
  gluten: ['roti', 'chapati', 'naan', 'bread', 'paratha', 'puri', 'pasta', 'noodles', 'cake', 'biscuit', 'samosa'],
  nuts: ['cashew', 'kaju', 'almond', 'badam', 'peanut', 'groundnut', 'walnut', 'pista'],
  egg: ['egg', 'omelette', 'mayonnaise'],
  seafood: ['fish', 'prawn', 'crab', 'shrimp'],
  soy: ['soy', 'soya', 'tofu'],
};
// Conservative shelf life (hours at room temperature after preparation).
const PERISHABLE_WORDS = ['rice', 'biryani', 'dal', 'curry', 'paneer', 'chicken', 'fish', 'egg', 'raita', 'curd', 'milk', 'kheer'];
const DRY_WORDS = ['biscuit', 'bread', 'fruit', 'banana', 'apple', 'cake', 'packet', 'packaged', 'chips', 'namkeen'];

/** Splits a free-text description into lowercase word tokens. */
function tokens(text) {
  return String(text || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

/**
 * Rule-based analysis used when Gemini is unavailable (offline, quota, demo).
 * Returns the same shape as the Gemini structured response.
 */
export function fallbackAnalyse(description) {
  const words = tokens(description);
  const has = (list) => list.some((w) => words.includes(w) || words.includes(w + 's'));

  const nonVeg = has(NON_VEG_WORDS);
  const allergens = Object.entries(ALLERGEN_WORDS)
    .filter(([, list]) => has(list))
    .map(([name]) => name);

  let shelfLifeHours = 4;
  if (has(PERISHABLE_WORDS)) shelfLifeHours = nonVeg ? 2 : 3;
  else if (has(DRY_WORDS)) shelfLifeHours = 12;

  const title = String(description || '').trim().split(/[,.\n]|\s(?:left|from|after|kept|in|for)\s/i)[0].slice(0, 60) || 'Surplus food';

  return {
    title: title.charAt(0).toUpperCase() + title.slice(1),
    dietType: nonVeg ? 'non-veg' : 'veg',
    allergens,
    shelfLifeHours,
    storageTip:
      shelfLifeHours <= 3
        ? 'Keep covered and distribute quickly; do not leave in the sun.'
        : 'Keep covered in a cool, dry place.',
    source: 'rules',
  };
}

/** Sanitises an AI response so bad model output can never break the UI or rules. */
export function normaliseAnalysis(raw, description) {
  const fb = fallbackAnalyse(description);
  if (!raw || typeof raw !== 'object') return fb;
  const allowedAllergens = Object.keys(ALLERGEN_WORDS);
  const hours = Number(raw.shelfLifeHours);
  return {
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 60) : fb.title,
    dietType: ['veg', 'non-veg', 'vegan'].includes(raw.dietType) ? raw.dietType : fb.dietType,
    allergens: Array.isArray(raw.allergens)
      ? [...new Set(raw.allergens.map((a) => String(a).toLowerCase()).filter((a) => allowedAllergens.includes(a)))]
      : fb.allergens,
    // Never trust the model to extend shelf life beyond 24 h.
    shelfLifeHours: Number.isFinite(hours) && hours > 0 ? Math.min(Math.round(hours), 24) : fb.shelfLifeHours,
    storageTip: typeof raw.storageTip === 'string' && raw.storageTip.trim() ? raw.storageTip.trim().slice(0, 160) : fb.storageTip,
    source: 'gemini',
  };
}

/** Validates the donation form. Returns { ok, errors }. Mirrors firestore.rules. */
export function validateListing(input) {
  const errors = {};
  const servings = Number(input.servings);
  if (!input.description || String(input.description).trim().length < 5) errors.description = 'Describe the food (min 5 characters).';
  if (String(input.description || '').length > 500) errors.description = 'Keep the description under 500 characters.';
  if (!Number.isInteger(servings) || servings < 1 || servings > 500) errors.servings = 'Servings must be a whole number between 1 and 500.';
  if (!input.pickupPoint || String(input.pickupPoint).trim().length < 2) errors.pickupPoint = 'Enter a pickup point.';
  const hours = Number(input.shelfLifeHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) errors.shelfLifeHours = 'Shelf life must be between 1 and 24 hours.';
  return { ok: Object.keys(errors).length === 0, errors };
}

/** Computes expiry (ms epoch) from preparation time and shelf life. */
export function expiryFrom(preparedAtMs, shelfLifeHours) {
  return preparedAtMs + shelfLifeHours * 3600 * 1000;
}

/** Freshness bucket used for colour coding and sorting. */
export function freshness(expiresAtMs, nowMs = Date.now()) {
  const minsLeft = Math.floor((expiresAtMs - nowMs) / 60000);
  if (minsLeft <= 0) return { level: 'expired', minsLeft: 0, label: 'Expired' };
  if (minsLeft <= 60) return { level: 'urgent', minsLeft, label: `${minsLeft} min left` };
  const h = Math.floor(minsLeft / 60);
  const m = minsLeft % 60;
  return { level: 'fresh', minsLeft, label: `${h} h ${m} min left` };
}

/** Listings a receiver should see: available, not expired, optional diet filter, soonest-expiring first. */
export function visibleFeed(listings, { diet = 'all', nowMs = Date.now() } = {}) {
  return listings
    .filter((l) => l.status === STATUS.AVAILABLE && l.expiresAt > nowMs)
    .filter((l) => diet === 'all' || l.dietType === diet || (diet === 'veg' && l.dietType === 'vegan'))
    .sort((a, b) => a.expiresAt - b.expiresAt);
}

/** Checks whether a status transition is allowed for a given actor. Mirrors firestore.rules. */
export function canTransition(listing, to, actor) {
  const isOwner = actor.uid === listing.donorId;
  const isClaimer = actor.uid === listing.claimedBy;
  switch (to) {
    case STATUS.CLAIMED:
      return actor.role === ROLES.RECEIVER && listing.status === STATUS.AVAILABLE && !isOwner;
    case STATUS.AVAILABLE: // un-claim
      return listing.status === STATUS.CLAIMED && isClaimer;
    case STATUS.COLLECTED:
      return listing.status === STATUS.CLAIMED && (isOwner || isClaimer);
    case STATUS.CANCELLED:
      return isOwner && listing.status === STATUS.AVAILABLE;
    default:
      return false;
  }
}

/** Aggregates impact numbers from collected listings. */
export function impactSummary(listings) {
  const collected = listings.filter((l) => l.status === STATUS.COLLECTED);
  const servings = collected.reduce((s, l) => s + (Number(l.servings) || 0), 0);
  const kg = +(servings * KG_PER_SERVING).toFixed(1);
  const co2e = +(kg * CO2E_PER_KG_FOOD).toFixed(1);
  const donors = new Set(collected.map((l) => l.donorId)).size;
  const receivers = new Set(collected.map((l) => l.claimedBy)).size;
  const byPoint = {};
  for (const l of collected) byPoint[l.pickupPoint] = (byPoint[l.pickupPoint] || 0) + l.servings;
  return { listings: collected.length, servings, kg, co2e, donors, receivers, byPoint };
}
