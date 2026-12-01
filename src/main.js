import './style.css';
import { hasFirebaseConfig } from './firebase.js';
import { analyseFood } from './ai.js';
import { createDemoStore } from './store/demo.js';
import {
  STATUS, ROLES, KG_PER_SERVING, CO2E_PER_KG_FOOD,
  validateListing, freshness, visibleFeed, canTransition, impactSummary,
} from './logic.js';

const forceDemo = import.meta.env.MODE === 'demo' || new URLSearchParams(location.search).has('demo');
const store = !forceDemo && hasFirebaseConfig
  ? (await import('./store/firestore.js')).createFirestoreStore()
  : createDemoStore();

const state = {
  user: null, profile: null, listings: [], tab: 'feed', diet: 'all',
  draft: null, analysing: false, busy: false, errors: {},
};
const $app = document.getElementById('app');
let unsubListings = null;

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg, kind = 'ok') {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = `show ${kind}`;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.className = ''), 3200);
}
async function run(fn, okMsg) {
  if (state.busy) return;
  state.busy = true; render();
  try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(e.message || String(e), 'err'); }
  finally { state.busy = false; render(); }
}
const actor = () => ({ uid: state.user?.uid, role: state.profile?.role });
const timeAgo = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

// ---------- views ----------
function viewLogin() {
  const demo = store.mode === 'demo';
  return `
  <main class="login">
    <div class="login-card">
      <div class="brand big">${logo()}<span>FoodBridge</span></div>
      <h1>Surplus food, rescued before it spoils.</h1>
      <p class="lede">Hostel messes, canteens and event teams post leftover food in seconds. Volunteers and NGOs see it live, claim it, and collect it while it is still safe to eat.</p>
      ${demo ? `
        <div class="stack">
          <button class="btn primary" data-act="demo-login" data-as="donor">Continue as a donor (demo)</button>
          <button class="btn ghost" data-act="demo-login" data-as="receiver">Continue as a receiver (demo)</button>
        </div>
        <p class="hint">Demo mode: no Firebase project configured, data is stored in this browser only.</p>`
      : `<button class="btn primary google" data-act="login">${googleG()} Sign in with Google</button>`}
      <ul class="pillars">
        <li><b>Live feed</b> soonest-expiring food first</li>
        <li><b>Gemini</b> tags diet, allergens and safe time</li>
        <li><b>Impact</b> servings, kg and CO₂e saved</li>
      </ul>
    </div>
  </main>`;
}

function viewOnboarding() {
  return `
  <main class="login">
    <form class="login-card" data-form="profile">
      <h1>Welcome, ${esc(state.user.name?.split(' ')[0])}</h1>
      <p class="lede">How will you use FoodBridge?</p>
      <div class="role-pick">
        <label><input type="radio" name="role" value="donor" required><span><b>Donor</b>Mess, canteen, event or club with surplus food</span></label>
        <label><input type="radio" name="role" value="receiver"><span><b>Receiver</b>Volunteer, NSS unit or NGO that collects and distributes</span></label>
      </div>
      <label class="field">Organisation / team name<input name="organisation" required maxlength="60" placeholder="e.g. Hostel Mess Block A"></label>
      <button class="btn primary">Continue</button>
    </form>
  </main>`;
}

function header() {
  const tabs = [['feed', 'Live feed'], ...(state.profile.role === ROLES.DONOR ? [['donate', 'Donate food']] : []), ['mine', state.profile.role === ROLES.DONOR ? 'My listings' : 'My pickups'], ['impact', 'Impact']];
  return `
  ${store.mode === 'demo' ? '<div class="demo-bar">Demo mode · data stays in this browser · <button data-act="reset" class="link">reset demo data</button></div>' : ''}
  <header class="top">
    <div class="brand">${logo()}<span>FoodBridge</span></div>
    <nav>${tabs.map(([k, l]) => `<button class="tab ${state.tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</nav>
    <div class="me">
      <span class="role-badge ${state.profile.role}">${state.profile.role}</span>
      <span class="who" title="${esc(state.user.email)}">${esc(state.profile.organisation)}</span>
      <button class="btn small ghost" data-act="logout">Sign out</button>
    </div>
  </header>`;
}

function card(l, { actions = true } = {}) {
  const f = freshness(l.expiresAt);
  const a = actor();
  const btns = [];
  if (actions) {
    if (canTransition(l, STATUS.CLAIMED, a) && f.level !== 'expired') btns.push(`<button class="btn primary" data-act="claim" data-id="${l.id}">Claim ${l.servings} servings</button>`);
    if (canTransition(l, STATUS.COLLECTED, a)) btns.push(`<button class="btn primary" data-act="status" data-to="collected" data-id="${l.id}">Mark collected</button>`);
    if (canTransition(l, STATUS.AVAILABLE, a)) btns.push(`<button class="btn ghost" data-act="status" data-to="available" data-id="${l.id}">Release claim</button>`);
    if (canTransition(l, STATUS.CANCELLED, a)) btns.push(`<button class="btn ghost danger" data-act="status" data-to="cancelled" data-id="${l.id}">Withdraw</button>`);
  }
  const statusChip = l.status === STATUS.AVAILABLE
    ? `<span class="fresh ${f.level}">${f.label}</span>`
    : `<span class="chip status-${l.status}">${l.status}${l.claimerName && l.status !== STATUS.CANCELLED ? ` · ${esc(l.claimerName)}` : ''}</span>`;
  return `
  <article class="card ${l.status === STATUS.AVAILABLE ? 'lvl-' + f.level : ''}">
    <div class="card-head">
      <span class="diet ${l.dietType}" title="${l.dietType}"></span>
      <h3>${esc(l.title)}</h3>
      ${statusChip}
    </div>
    <p class="desc">${esc(l.description)}</p>
    <dl class="meta">
      <div><dt>Servings</dt><dd>${l.servings}</dd></div>
      <div><dt>Pickup</dt><dd>${esc(l.pickupPoint)}</dd></div>
      <div><dt>From</dt><dd>${esc(l.donorName)}</dd></div>
      <div><dt>Posted</dt><dd>${timeAgo(l.createdAt)}</dd></div>
    </dl>
    <div class="tags">
      ${(l.allergens || []).map((x) => `<span class="chip allergen">contains ${esc(x)}</span>`).join('')}
      ${l.analysisSource === 'gemini' ? '<span class="chip ai">✦ tagged by Gemini</span>' : ''}
    </div>
    ${l.storageTip ? `<p class="tip">${esc(l.storageTip)}</p>` : ''}
    ${btns.length ? `<div class="actions">${btns.join('')}</div>` : ''}
  </article>`;
}

function viewFeed() {
  const items = visibleFeed(state.listings, { diet: state.diet });
  const chips = [['all', 'All'], ['veg', 'Veg'], ['non-veg', 'Non-veg']];
  return `
  <section>
    <div class="section-head">
      <div><h2>Available now</h2><p class="sub">${items.length} listing${items.length === 1 ? '' : 's'} · soonest to expire first · updates live</p></div>
      <div class="filters">${chips.map(([k, l]) => `<button class="chip-btn ${state.diet === k ? 'on' : ''}" data-diet="${k}">${l}</button>`).join('')}</div>
    </div>
    <div class="grid">${items.map((l) => card(l)).join('') || empty('No food available right now. New listings appear here instantly.')}</div>
  </section>`;
}

function viewDonate() {
  const d = state.draft;
  const e = state.errors;
  const err = (k) => (e[k] ? `<span class="err">${esc(e[k])}</span>` : '');
  return `
  <section class="donate">
    <div class="section-head"><div><h2>Donate surplus food</h2><p class="sub">Describe it in plain words. Gemini fills in the rest; you can edit everything before posting.</p></div></div>
    <form data-form="analyse" class="panel">
      <label class="field">What food is left over?
        <textarea name="description" rows="3" maxlength="500" required placeholder="e.g. Veg biryani and raita from dinner, in covered steel containers">${esc(d?.description || '')}</textarea>${err('description')}</label>
      <div class="row">
        <label class="field">Servings (approx.)<input name="servings" type="number" min="1" max="500" required value="${esc(d?.servings ?? '')}">${err('servings')}</label>
        <label class="field">Pickup point<input name="pickupPoint" required maxlength="80" placeholder="e.g. Mess Block A, back gate" value="${esc(d?.pickupPoint || '')}">${err('pickupPoint')}</label>
        <label class="field">Prepared
          <select name="preparedMinsAgo">${[[0, 'Just now'], [30, '30 min ago'], [60, '1 hour ago'], [120, '2 hours ago'], [180, '3 hours ago']].map(([v, l]) => `<option value="${v}" ${Number(d?.preparedMinsAgo) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <button class="btn primary" ${state.analysing ? 'disabled' : ''}>${state.analysing ? 'Analysing…' : '✦ Analyse with Gemini'}</button>
    </form>
    ${d?.analysis ? `
    <form data-form="post" class="panel review">
      <div class="review-head"><h3>Review before posting</h3><span class="chip ${d.analysis.source === 'gemini' ? 'ai' : ''}">${d.analysis.source === 'gemini' ? '✦ Suggested by Gemini' : esc(d.analysis.note || 'Rule-based suggestion')}</span></div>
      <div class="row">
        <label class="field grow">Title<input name="title" maxlength="60" required value="${esc(d.analysis.title)}"></label>
        <label class="field">Diet<select name="dietType">${['veg', 'vegan', 'non-veg'].map((x) => `<option ${d.analysis.dietType === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label class="field">Safe for (hours)<input name="shelfLifeHours" type="number" min="1" max="24" value="${d.analysis.shelfLifeHours}">${err('shelfLifeHours')}</label>
      </div>
      <fieldset class="field"><legend>Allergens</legend><div class="checks">
        ${['dairy', 'gluten', 'nuts', 'egg', 'seafood', 'soy'].map((x) => `<label><input type="checkbox" name="allergens" value="${x}" ${d.analysis.allergens.includes(x) ? 'checked' : ''}> ${x}</label>`).join('')}
      </div></fieldset>
      <label class="field">Handling tip<input name="storageTip" maxlength="160" value="${esc(d.analysis.storageTip)}"></label>
      <button class="btn primary" ${state.busy ? 'disabled' : ''}>Post to live feed</button>
    </form>` : ''}
  </section>`;
}

function viewMine() {
  const isDonor = state.profile.role === ROLES.DONOR;
  const mine = state.listings
    .filter((l) => (isDonor ? l.donorId === state.user.uid : l.claimedBy === state.user.uid))
    .sort((a, b) => b.createdAt - a.createdAt);
  const active = mine.filter((l) => [STATUS.AVAILABLE, STATUS.CLAIMED].includes(l.status));
  const past = mine.filter((l) => !active.includes(l));
  return `
  <section>
    <div class="section-head"><div><h2>${isDonor ? 'My listings' : 'My pickups'}</h2><p class="sub">${isDonor ? 'Track who claimed your food and confirm collection.' : 'Food you have claimed. Mark it collected once picked up.'}</p></div></div>
    <h4 class="group">Active</h4>
    <div class="grid">${active.map((l) => card(l)).join('') || empty(isDonor ? 'Nothing active. Post surplus food from “Donate food”.' : 'No active pickups. Claim food from the live feed.')}</div>
    ${past.length ? `<h4 class="group">History</h4><div class="grid">${past.map((l) => card(l, { actions: false })).join('')}</div>` : ''}
  </section>`;
}

function viewImpact() {
  const s = impactSummary(state.listings);
  const points = Object.entries(s.byPoint).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...points.map((p) => p[1]));
  return `
  <section>
    <div class="section-head"><div><h2>Campus impact</h2><p class="sub">Calculated live from listings marked collected.</p></div></div>
    <div class="stats">
      <div class="stat"><span>${s.servings}</span>servings rescued</div>
      <div class="stat"><span>${s.kg} kg</span>food kept out of the bin*</div>
      <div class="stat"><span>${s.co2e} kg</span>CO₂e avoided*</div>
      <div class="stat"><span>${s.donors} / ${s.receivers}</span>donors / receivers active</div>
    </div>
    <div class="panel">
      <h3>Servings rescued by pickup point</h3>
      ${points.map(([p, v]) => `<div class="bar-row"><span class="bar-label">${esc(p)}</span><div class="bar"><i style="width:${(v / max) * 100}%"></i></div><b>${v}</b></div>`).join('') || '<p class="sub">No collections yet.</p>'}
    </div>
    <p class="hint">* Estimates using stated assumptions: ${KG_PER_SERVING} kg per serving and ${CO2E_PER_KG_FOOD} kg CO₂e per kg of food not wasted. Supports SDG 12.3 (halve food waste) and SDG 2 (zero hunger).</p>
  </section>`;
}

const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;
const logo = () => '<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="currentColor"/><path d="M14 36c0 10 8 16 18 16s18-6 18-16H14z" fill="#f4efe4"/><path d="M32 12c-6 6-6 14 0 20 6-6 6-14 0-20z" fill="#9fd8a8"/></svg>';
const googleG = () => '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

function render() {
  if (!state.user) { $app.innerHTML = viewLogin(); return; }
  if (!state.profile) { $app.innerHTML = viewOnboarding(); return; }
  const views = { feed: viewFeed, donate: viewDonate, mine: viewMine, impact: viewImpact };
  $app.innerHTML = header() + `<main class="content">${(views[state.tab] || viewFeed)()}</main>`;
}

// ---------- events ----------
$app.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-act],[data-tab],[data-diet]');
  if (!t) return;
  if (t.dataset.tab) { state.tab = t.dataset.tab; state.errors = {}; render(); return; }
  if (t.dataset.diet) { state.diet = t.dataset.diet; render(); return; }
  const id = t.dataset.id;
  switch (t.dataset.act) {
    case 'login': run(() => store.signIn()); break;
    case 'demo-login': run(() => store.signIn(t.dataset.as)); break;
    case 'logout': run(() => store.signOut()); break;
    case 'reset': store.reset?.(); toast('Demo data reset'); break;
    case 'claim': run(() => store.claim(id, state.user, state.profile), 'Claimed. Head to the pickup point.'); break;
    case 'status': run(() => store.setStatus(id, t.dataset.to), `Marked ${t.dataset.to === 'available' ? 'available again' : t.dataset.to}.`); break;
  }
});

$app.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const fd = new FormData(form);
  if (form.dataset.form === 'profile') {
    const profile = { role: fd.get('role'), displayName: state.user.name, organisation: fd.get('organisation').trim() };
    run(async () => { await store.saveProfile(state.user.uid, profile); state.profile = profile; state.tab = profile.role === ROLES.DONOR ? 'donate' : 'feed'; });
  }
  if (form.dataset.form === 'analyse') {
    const draft = {
      description: fd.get('description').trim(), servings: Number(fd.get('servings')),
      pickupPoint: fd.get('pickupPoint').trim(), preparedMinsAgo: Number(fd.get('preparedMinsAgo')),
    };
    const v = validateListing({ ...draft, shelfLifeHours: 1 });
    state.errors = v.errors; state.draft = draft;
    if (!v.ok) return render();
    state.analysing = true; render();
    draft.analysis = await analyseFood(draft.description, store.app);
    state.analysing = false; render();
  }
  if (form.dataset.form === 'post') {
    const d = state.draft;
    const data = {
      description: d.description, servings: d.servings, pickupPoint: d.pickupPoint,
      title: fd.get('title').trim(), dietType: fd.get('dietType'), allergens: fd.getAll('allergens'),
      shelfLifeHours: Number(fd.get('shelfLifeHours')), storageTip: fd.get('storageTip').trim(),
      analysisSource: d.analysis.source, preparedAt: Date.now() - d.preparedMinsAgo * 60000,
    };
    const v = validateListing(data);
    state.errors = v.errors;
    if (!v.ok) return render();
    run(async () => { await store.createListing(state.user, state.profile, data); state.draft = null; state.tab = 'mine'; }, 'Posted. Receivers can see it now.');
  }
});

// ---------- boot ----------
store.onAuth(async (user) => {
  state.user = user;
  state.profile = user ? await store.getProfile(user.uid) : null;
  unsubListings?.(); unsubListings = null;
  if (user) unsubListings = store.watchListings((ls) => { state.listings = ls; render(); });
  state.tab = 'feed'; state.draft = null; state.errors = {};
  render();
});
setInterval(() => { if (state.user && !document.querySelector('form:focus-within')) render(); }, 30000);
render();
