# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Read `AGENTS.md` first** — it holds the binding project rules (Expo SDK doc lookup, Android+iOS requirements, role/capability rules, money/date conventions, verification and reporting requirements). This file adds commands and architecture only.

## Commands

Package manager is **npm** (`package-lock.json`); use `npx expo install <pkg>` to add dependencies. Expo SDK is **58**.

```sh
npm ci
npm start -- --clear          # Metro (clear cache after .env.local changes)
npm run android | ios | web   # web preview does NOT count as native validation
npm run lint                  # expo lint
npm run typecheck             # tsc --noEmit
npm test                      # node --test tests/*.test.cjs
node --test tests/pos.test.cjs                       # single test file
node --test --test-name-pattern "partial" tests/pos.test.cjs   # single test by name
```

Run lint + typecheck before declaring a task done.

**Tests** are dependency-free CommonJS (`tests/*.test.cjs`). Each file has a local `load()` that transpiles a single `.ts` source with the `typescript` compiler and runs it in a `vm` context — so tested modules (mostly `src/utils/*`, `src/data/*`, some `src/services/*`) must be importable in isolation without React Native, `@/` path aliases, or runtime imports the loader can't resolve. Keep domain logic pure in `src/utils/` so it stays testable this way. Storage seams for auth tests live in `tests/helpers/`.

**Backend** (`backend/`, Python FastAPI + SQLAlchemy, deployed on Railway via `railway.toml`):

```sh
cd backend
venv\Scripts\activate          # existing local venv (Windows)
pip install -r requirements.txt
uvicorn main:app --reload      # http://localhost:8000
```

DB connection comes from Railway `PG*` env vars, else `DATABASE_URL` (Postgres) from `backend/.env` (see `backend/.env.example`). There is no Alembic: tables come from `Base.metadata.create_all` and column additions are hand-written idempotent `ALTER`s in `_run_migrations()` in `backend/main.py` (must work on both SQLite and PostgreSQL). Add new columns there, not just in `models.py`.

## Docs vs. reality (important)

`README.md`, `AGENTS.md`, `docs/api-contract.md` and `docs/backend-handoff.md` still describe a frontend-only app with mock data and "no backend". The code has moved on: a real FastAPI backend exists and most `src/services/*` now call it. Treat those docs as historical for backend/auth status; trust the code. Flag the conflict to the user rather than "fixing" either side silently. `docs/requirements/` remains the requirements baseline and must not be edited.

## Architecture

**Roles.** May-Ari = `owner`; Kahera = `operator` in the frontend (`cashier` in some backend payloads, see `src/services/session-api.ts`). Owner and operator have parallel route trees: `owner-*` (`owner-dashboard`, `owner-inventory/`, `owner-pos/`, `owner-menu/…`) and `operator-*` (`operator-pos/`, `operator-inventory/`, `operator-receivables/`, `operator-profile/`, `operator-settings/`). Route files are thin; shared screens live in `src/components/<feature>/` and are reused by both trees.

**Access control.** Each route group's `_layout.tsx` reads `useAuthFlow()` (`src/state/auth-flow.tsx`) and `<Redirect>`s on missing/wrong-role `deviceSession` (also handles a `restoring` state). Fine-grained checks use `hasCapability(session, capability)` in `src/utils/operator-access.ts` — owner-only capabilities (`financial`, `expenses`, `payables`, `products-create/delete`, `assets-write`, `manage-operators`) are hard-coded to the owner role; operator capabilities come from permissions returned by the backend. Use the same capability for menu visibility, route entry, and actions. The backend enforces roles independently via `require_role` in `backend/auth.py`.

**Data flow.** `src/app` route → `src/components` screen → `src/hooks/use-*.ts` or `src/state/*` context → `src/services/*` → `apiFetch()` (`src/services/api.ts`). `apiFetch` attaches the JWT from `token-storage`, applies a 15 s timeout, and on 401 calls `emit401()` (`reauth-event.ts`), which opens the global `<ReauthModal>` mounted in `src/app/_layout.tsx`. `API_URL` = `EXPO_PUBLIC_API_URL` or the Railway production URL by default (Android emulator → `http://10.0.2.2:8000`).

**Global providers** (root `_layout.tsx`, in order): Motion → AuthFlow → Settings → Inventory → CashRegister → QuickAdd → Pos → NavigationMotion → ToastOverlay. Fonts (Poppins, Momo Trust Display) gate the splash screen.

**Platform splits** use `.web.ts(x)` siblings (e.g. `auth-*-storage.web.ts`, `financial-export.web.ts`); native uses `expo-secure-store`/file system.

**Backend layout.** `main.py` (app, CORS, migrations, router registration) → `routers/<domain>.py` (auth, inventory, pos, expenses, receivables, payables, dashboard, transactions, quick_add, settings, classify, financial) → `models.py` (SQLAlchemy: `MayAri`, `Kahera`, `Product`/`StockBatch`/`Restock`, `Sale`/`SaleLine`/`SaleTender`, `CustomerDebt*`, `StoreDebt*`, `Expense`, `CashMovement`, …) and `schemas.py` (Pydantic). Owner passwords use bcrypt, Kahera PINs Argon2id, JWT via python-jose. `classifier.py` is a scikit-learn expense-category suggester used by `routers/classify.py`. Endpoints resolve the store's `owner_id` from the token — for Kahera tokens it must be mapped to the owning May-Ari.

**Styling.** NativeWind 4 + Tailwind 3 driven by `src/constants/design-tokens.json`. `tailwind.config.js` generates colors, radii, and `type-*` typography utility classes (e.g. `type-micro-financial-rate`) from the tokens — add tokens there rather than hard-coding values. UI strings go through `src/i18n` (`useTranslation`).

## Environment

- `.env.local` (copy from `.env.example`): `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_ENABLE_MOCK_AUTH`, and dev-only settings/recovery scenario flags. All `EXPO_PUBLIC_*` values ship in the bundle — never put secrets there.
- An `android/` folder may exist locally from `expo run:android`; it is gitignored/generated — never edit it (configure via `app.json`).
- `eas.json` has `development`, `preview` (Android APK), and `production` profiles.
- `backend/__pycache__/` and `backend/tindahand.db` are (unfortunately) tracked; avoid committing incidental changes to them.
