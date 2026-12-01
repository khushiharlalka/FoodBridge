# FoodBridge

**Real-time surplus food redistribution for campuses, built on Firebase and Gemini.**

Hostel messes, canteens and event teams post leftover food in seconds. Volunteers, NSS units and NGOs see it on a live feed (sorted by soonest expiry), claim it, and collect it while it is still safe to eat. Gemini (via Firebase AI Logic) reads the plain-language description and suggests diet type, allergens, a conservative safe-time window and a handling tip.

Supports **SDG 12.3** (halve per-capita food waste) and **SDG 2** (zero hunger).

## Features

| Feature | How it works |
|---|---|
| Google Sign-In with roles | Firebase Authentication (Google provider). First sign-in asks for role (donor / receiver) and organisation, stored in `users/{uid}`. Role is locked by security rules. |
| Gemini-assisted posting | `src/ai.js` calls Gemini through `firebase/ai` with a JSON response schema. Output is sanitised (`normaliseAnalysis`) and the donor reviews/edits everything before posting. If Gemini is unavailable, a rule-based analyser fills the same fields. |
| Live feed | Firestore `onSnapshot` listener. Only available, unexpired food is shown, soonest-expiring first, with a veg / non-veg filter and colour-coded countdown. |
| Safe claiming | Claim runs in a Firestore transaction, so two receivers can never claim the same listing. Expired food cannot be claimed. |
| Status workflow | `available → claimed → collected`, plus release (claimed → available) and withdraw (available → cancelled). Enforced in the UI **and** in `firestore.rules`. |
| Impact dashboard | Servings rescued, estimated kg and CO₂e avoided, active donors/receivers, servings per pickup point, computed from collected listings. Conversion factors are shown on screen. |
| Demo mode | With no Firebase config (or `npm run demo`), the app runs on an in-browser store with seed data so it can be shown offline. |

## Tech stack

- **Frontend:** Vanilla JavaScript (ES modules), HTML, CSS, built with Vite
- **Auth:** Firebase Authentication (Google Sign-In)
- **Database:** Cloud Firestore (real-time listeners, transactions, security rules)
- **AI:** Gemini via Firebase AI Logic (`firebase/ai`, Gemini Developer API backend, structured JSON output)
- **Hosting:** Firebase Hosting
- **Testing:** Vitest, `@firebase/rules-unit-testing` + Firestore Emulator

## Project structure

```
foodbridge/
├── index.html
├── src/
│   ├── main.js            UI, routing, event handling
│   ├── logic.js           pure business logic (validation, freshness, status machine, impact, rule-based analyser)
│   ├── ai.js              Gemini via Firebase AI Logic + fallback
│   ├── firebase.js        Firebase init (+ emulator switch)
│   ├── style.css
│   └── store/
│       ├── firestore.js   production data layer (Auth + Firestore)
│       └── demo.js        offline demo data layer (same interface)
├── tests/
│   ├── logic.test.js      unit tests
│   ├── store.test.js      donor → receiver → collected flow tests
│   └── rules.test.js      Firestore security-rules tests (emulator)
├── firestore.rules
├── firestore.indexes.json
├── firebase.json
└── .env.example
```

## Run locally

```bash
npm install --legacy-peer-deps
npm run demo          # offline demo, no Firebase needed -> http://localhost:5173
npm test              # unit + flow tests
```

## Connect your Firebase project

1. Create a project at <https://console.firebase.google.com>, add a **Web app**.
2. **Authentication → Sign-in method →** enable **Google**.
3. **Firestore Database →** create database (production mode).
4. **AI Logic →** Get started → choose **Gemini Developer API** (free tier, no billing needed).
5. Copy `.env.example` to `.env.local` and paste the web-app config values.
6. Put your project ID in `.firebaserc`.
7. ```bash
   npx firebase login
   npm run dev                 # app against your real project
   npm run test:rules          # security-rules tests on the emulator (needs Java 11+)
   npm run deploy              # build + deploy Hosting and Firestore rules
   ```

The site is then live at `https://<project-id>.web.app`.

> Recommended for production: enable **Firebase App Check** so only your app can call Gemini through AI Logic.

## Licence

MIT
