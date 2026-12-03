# Cinelog — Personal Film Analytics

**Cinelog** is a personal film analytics dashboard built around viewing velocity, habits, and archive telemetry — powered by **Vite + React 19 + TypeScript + Tailwind CSS v4 + Recharts** on the frontend and **Supabase (PostgreSQL, Auth, RLS, Deno Edge Functions)** on the backend.

---

## Project Structure

```text
Cinelog/
├── index.html
├── LICENSE                                  # MIT License
├── eslint.config.js / .prettierrc           # ESLint (flat config) & Prettier config
├── package.json
├── tsconfig.json / tsconfig.app.json / tsconfig.node.json
├── vite.config.ts                           # Base path, CSP plugins, vendor chunk splitting
├── .env.example
├── .github/workflows/
│   ├── ci.yml                               # PR checks: lint, typecheck, test, build
│   └── deploy.yml                           # GitHub Pages build & deployment on push to main
├── public/
│   ├── favicon.svg
│   ├── apple-touch-icon.png
│   ├── icon-192.png / icon-512.png
│   ├── og-image.svg / og-image.png
│   ├── manifest.webmanifest
│   ├── robots.txt
│   └── sitemap.xml
├── supabase/
│   ├── config.toml
│   ├── functions/
│   │   ├── .env.example
│   │   └── tmdb-proxy/
│   │       ├── deno.json
│   │       ├── index.ts                     # Authenticated TMDB search/enrich/resolve_batch proxy
│   │       ├── matching.ts                  # Pure TMDB candidate scoring & ranking helpers
│   │       └── security.ts                  # Strict CORS, IP/JWT helpers & ILIKE escaping
│   └── migrations/                          # PostgreSQL schema, RLS, RPCs & proxy quota migrations
│       ├── 20261120110000_init_cinelog.sql
│       ├── ...
│       ├── 20261130183000_multisource_import_reconciliation.sql
│       └── 20261203160000_hardening_and_proxy_quotas.sql
└── src/
    ├── main.tsx
    ├── App.tsx                              # Lazy-loaded sections, modals & on-demand Supabase loading
    ├── index.css                            # Tailwind v4 tokens & multi-theme CSS variables
    ├── types/cinelog.ts
    ├── lib/                                 # Analytics, importers, reconciler, export, auth & Supabase helpers
    └── components/                          # UI sections, ChartYearSelector, Journal, ImportWizard & modals
```

---

## Key Capabilities & Dashboard Tiers

* **Tier 1 — Top KPI Row & Viewing Index:**
  * Unique films vs. total watches (`298` unique / `314` total in Demo Mode for `2026-11-20`).
  * Selected year, current month (localized to user timezone), and rolling 7-day watch counts (including across year boundaries) with rewatch badges.
  * **Viewing Index** card (`yearIndex`, leap-year-aware full-year projection, and monthly pace indicator).
* **Tier 2 — Primary Dynamics:**
  * 365-day cumulative comparison chart across years with interactive legend chips (`ChartYearSelector`), overflow archive picker, and YoY delta tooltip.
  * Continuous **Viewing Index Trajectory** across single years or all-time archive spans.
* **Tier 3 — Habits & Rhythm:**
  * Monthly grouped bar comparison across selectable years, day-of-week distribution, and time-of-day distribution (`Утро / День / Вечер / Ночь`).
* **Tier 4 — Deep Analytics & Journal:**
  * 365-day activity heatmap with chronological streak tracking, ratings histogram & trend, release eras (`до 1980` .. `2020-е`), monthly runtime totals, and Top-6 directors, countries & genres.
  * Searchable/filterable watch journal with bulk selection/deletion, TMDB re-enrichment, duplicate cleanup, formula-safe CSV/JSON export, multi-theme customization, and multi-source import reconciliation (Letterboxd, IMDb, Russian `.txt` diary, Cinelog CSV/JSON).

---

## Setup & Local Development

1. **Install & Configure Environment:**
   * Copy `.env.example` to `.env` and fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. (Without `.env`, the app runs in local Demo Mode.)
   * Install dependencies with `npm install` and start the dev server with `npm run dev`.
2. **Apply Database Migrations (`supabase/migrations/`):**
   * Link your project via `supabase link --project-ref <your-project-ref>` and push migrations via `supabase db push` (or run the SQL files in order in the Supabase SQL Editor).
   * Configure optional Google OAuth and Leaked Password Protection in Supabase Dashboard → Authentication.
3. **Deploy TMDB Edge Function (`supabase/functions/tmdb-proxy/`):**
   * Set secrets: `TMDB_READ_ACCESS_TOKEN` (required) and optional `ALLOWED_CORS_ORIGINS` (defaults to `https://sltrix00.github.io` + local dev origins when `ENV=development` or `ALLOW_LOCAL_CORS=true`).
   * `tmdb-proxy` enforces per-IP, per-user, shared-write, and upstream TMDB API quotas backed by Postgres rate-limit RPCs (`consume_proxy_rate_limit`).
   * Deploy with `--no-verify-jwt` (`verify_jwt = false` in `supabase/config.toml`; ES256/HS256 user JWTs are verified in function code via `auth.getUser()`).
4. **NPM Scripts:**
   * `npm run lint` — ESLint check across the codebase
   * `npm run format:check` — Prettier formatting check
   * `npm run typecheck` — TypeScript project check (`tsc -b`)
   * `npm test` — Vitest unit test suite
   * `npm run build` — Production TypeScript + Vite build into `dist/`
5. **CI & Live Deployment (GitHub Actions):**
   * `.github/workflows/ci.yml` validates pull requests (`lint`, `typecheck`, `test`, `build`).
   * `.github/workflows/deploy.yml` runs `lint`, `typecheck`, `test`, and builds/deploys GitHub Pages on pushes to `main` (set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in GitHub Actions Repository Variables).

---

## License

Released under the [MIT License](LICENSE).
