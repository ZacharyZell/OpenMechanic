# OpenMechanic V1.16 Research: 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption UX

**Owner:** `v116-researcher`  
**Target Artifact:** `docs/research/13-shop-onboarding-wizard.md`  
**Audience:** `@v116-architect`, `@critic-gate`, `@coordinator`, and V1.16 Engineering Swarm  
**Scope:** UX research, progressive disclosure, safe defaults, idempotent starter packs, QuickBooks OAuth `return_to` resumption, and responsive/accessible stepper ergonomics for OpenMechanic's 7-step Shop Onboarding Wizard (`/counter/onboarding`) and non-blocking Counter launch banner.

---

## Executive Summary & Verified Codebase Baseline

OpenMechanic already solves the **zero-cloud-lock-in server bootstrap** via `apps/web/src/app/(portal)/setup/page.tsx` (`z39-setup-wizard`), which creates the initial organization, shop, default tax/labor records, and owner account in 3 steps (`1. Shop Info`, `2. Rates & Tax`, `3. Owner Login`) and redirects immediately to `/counter` (`tests/e2e/stage10-v18.spec.ts:268-370`).

However, once an owner lands on `/counter`, the rest of shop readiness is scattered across seven separate tabs of `/counter/settings` (`2,470` lines in `apps/web/src/app/(counter)/counter/settings/page.tsx`) and `/counter/import` (`727` lines in `apps/web/src/app/(counter)/counter/import/page.tsx`). A brand-new shop owner has no guided path to configure parts markup curves, canned jobs, operating hours, QuickBooks OAuth + COA mapping, repair data links, or legacy CSV migration—and no live checklist showing what is already live vs. what still needs attention.

| Surface / Capability | Current Verified Baseline | V1.16 Onboarding Gap |
| :--- | :--- | :--- |
| **First-Run Bootstrap** | `apps/web/src/app/(portal)/setup/page.tsx` (`POST /v1/public/bootstrap` in `apps/api/src/routes/setup.ts:84-200`) sets shop name, slug, state/compliance profile, timezone, currency, base labor rate, tax rate, bay labels, and owner credentials, then navigates to `/counter`. | Deliberately minimal ("60 seconds") so it omits parts markup tiers, canned jobs, operating hours, team roster, QBO OAuth, Stripe/Twilio/wholesale parts, repair data URLs, and legacy CSV import. |
| **Shop Settings** | `apps/web/src/app/(counter)/counter/settings/page.tsx` exposes 7 tabs (`profile`, `tax_matrices`, `canned_jobs`, `integrations`, `byo_integrations`, `backups`, `bay_qr`), plus `QboSettingsCard.tsx` and `MechanicProfilesSettingsSection`. | Flat expert-mode UI: requires knowing which tab holds which setting, uses manual tier-less parts defaults in UI, and offers no 1-click starter pack for markup curves or canned jobs. |
| **Legacy Migration** | `apps/web/src/app/(counter)/counter/import/page.tsx` (`z11-importer`) provides 6 competitor CSV presets (`TEKMETRIC`, `SHOPMONKEY`, `SHOP_WARE`, `AUTOLEAP`, `MITCHELL1`, `RO_WRITER`), dry-run preview (`CREATE` vs `MERGE`), and commit. | Lives separately from onboarding; owners must discover `/counter/import` in the sidebar and remember to align `ro_number_offset` / `invoice_number_offset` beforehand. |
| **QBO OAuth `return_to`** | `packages/contracts/src/v115.ts:26-62` (`QBO_ALLOWED_RETURN_TO_REGEX = /^\/counter\/(settings|reports)(\?[a-zA-Z0-9_=&%-]*)?$/`), `apps/api/src/routes/accounting-sync.ts:32-39, 58-278` (`state_hash` in `qbo_oauth_states`), `apps/web/src/components/counter/QboSettingsCard.tsx:218-221` (hardcodes `return_to: '/counter/settings'`). | `QBO_ALLOWED_RETURN_TO_REGEX` rejects `/counter/onboarding?step=accounting_and_payments`, and `QboSettingsCard` cannot return the user back into the active onboarding step after Intuit OAuth consent. |
| **Design System & A11y** | `docs/research/03-ui-ux-best-practices-and-blueprint.md` defines `daylight`/`underlift` WCAG AA/AAA tokens, `tabular-nums`, `>=48px` touch targets on `VP-NARROW` (`344×882`) and `VP-TABLET` (`720×1024`), and `VP-DESKTOP` (`1440×900`). | No responsive 7-step stepper pattern exists yet for `344px` foldable cover screens vs. `720px` tablets vs. `1440px` service counter desktops. |

---

## 1. Repair Shop Onboarding UX Best Practices (<10 Min vs. Abandonment)

Independent automotive repair shop owners are **time-poor operators**, not IT administrators. They typically test new shop management software between ringing service phones, parts deliveries, and technicians asking questions at the counter.

### 1.1 Why Shop Owners Abandon Setup

1. **The "40-Field Wall" Before First Value:** Asking for EPA numbers, BAR warranty paragraphs, 8-slot QuickBooks Chart-of-Accounts IDs, and employee payroll rates before the owner sees how fast they can write an estimate causes immediate drop-off.
2. **Blank-Slate Paralysis (Empty Catalogs):** Opening a brand-new shop with `0` canned jobs and a flat `1.0x` or empty parts matrix forces hours of tedious manual entry before a single real RO can be priced accurately.
3. **Accounting & Compliance Anxiety:** Terms like *compound graduated multiplier*, *basis points*, *Chart-of-Accounts clearing bank*, or *16 CCR § 3356 disclosure* intimidate owners when presented raw without plain-English defaults and live dollar examples.
4. **Fear of Irreversible Data Corruption:** Owners migrating from Tekmetric, Shopmonkey, Mitchell 1, or R.O. Writer fear duplicating customers, breaking RO sequence numbers, or locking themselves out if an import fails halfway.
5. **Context Loss on Redirects & Interruptions:** Getting pulled away to answer a customer call—or leaving the app to authorize QuickBooks Online—breaks flow if step state, unsaved progress, or return position is lost.

### 1.2 What Makes Shop Owners Finish Setup in <10 Minutes

| Principle | Concrete Implementation in OpenMechanic | Time Budget |
| :--- | :--- | :--- |
| **Two-Stage Separation** | Keep `/setup` ultra-lean (`<=60s`: identity + base rate/tax + owner login) landing on `/counter`. Deliver the 7-step `/counter/onboarding` wizard as an **optional, persistent launchpad**—never a full-screen lock gate. | `< 1 min` bootstrap + `6–8 min` guided launchpad |
| **Pre-Filled Safe Defaults + Live Signal Detection** | Pre-hydrate every step from existing PostgreSQL state (`shops`, `labor_matrices`, `parts_matrices`, `canned_jobs`, `qbo_sync_settings`, etc.) so steps completed during `/setup` already show progress immediately. | Saves `2–3 min` of re-typing |
| **1-Click Idempotent Starter Packs** | Offer a single button to seed a battle-tested **Compound Graduated Parts Matrix** and **6 Essential Canned Jobs** priced dynamically from the shop's own labor rate, with a live preview ("A $12 oil filter sells for $28.80"). | Saves `15–30 min` of catalog setup |
| **Every Non-Critical Step Is Skippable** | Only Shop Identity & Rates/Tax matter on day 1. Team, QBO/Stripe, Repair Data, and CSV Migration all have explicit **`Skip for now`** actions and never block reaching `launch_ready`. | Eliminates dead-end blockers |
| **Inline Dry-Run Reassurance** | Surface the dry-run (`CREATE` vs `MERGE`) summary and RO/Invoice starting offset right before migration so owners know nothing writes until they confirm. | Eliminates migration fear |
| **Resumable OAuth & Server Persistence** | Persist `current_step`, `completed_steps`, `skipped_steps`, and `dismissed_at` server-side in PostgreSQL (`shop_onboarding_state`), and resume directly at `?step=accounting_and_payments` after Intuit OAuth. | Zero lost progress across devices/tabs |

---

## 2. Progressive Disclosure & Safe Defaults for the 7-Step Flow

### 2.1 Canonical 7-Step Sequence & Time Allocation

| # | Canonical `step_id` | Plain-English Title | Target Time | Required vs. Optional | Live Completion Signal (Derived from DB) |
| :-: | :--- | :--- | :---: | :--- | :--- |
| **1** | `shop_profile` | Shop Identity & Compliance | `60s` | **Core** (Pre-filled from `/setup`) | `shops.name`, `shops.state_code`, `shops.compliance_profile`, `shops.phone` or `shops.address` populated |
| **2** | `rates_and_jobs` | Rates, Markup & Canned Jobs | `90s` | **Core** | `labor_matrices.base_rate_cents > 0` + `parts_matrices.tiers_jsonb` non-empty + `canned_jobs` count `>= 1` |
| **3** | `team_and_schedule` | Hours, Bays & Team | `60s` | **Recommended** (Skippable) | `shops.business_hours_jsonb` configured + `shops.bay_labels_jsonb` `>= 1` (team > 1 or mechanic profile bonus) |
| **4** | `accounting_and_payments` | QuickBooks & Payments | `90s` | **Optional** (Skippable) | `quickbooks` active in `shop_integrations` (or `stripe` active) |
| **5** | `parts_and_repair_data` | Parts & Repair Data | `60s` | **Optional** (Skippable) | Wholesale adapter (`partstech`/`worldpac`/`nexpart`) OR `repair_data_url_template` OR `motor_daas`/`autodata`/`haynespro` OR `shop_fsm_documents` count `> 0` |
| **6** | `data_migration` | Import Old Shop Data | `90s` | **Optional** (Skippable) | `legacy_ro_archive` count `> 0` OR `customers` count `> 0` |
| **7** | `launch_ready` | Review & Launch Counter | `30s` | **Summary / Sign-off** | Wizard completed (`completed_at IS NOT NULL`) or owner clicks **Launch Service Counter** |

**Total Elapsed Time:** ~5–8 minutes when configuring optional integrations; ~2–3 minutes when skipping optional steps and applying starter packs.

### 2.2 Step-by-Step Progressive Disclosure & Safe Defaults

#### Step 1: `shop_profile` — Shop Identity & Compliance
- **Always Visible (Primary):**
  - Shop Name, Phone, Street Address, State Code (`2` chars), Compliance Profile (`CA_BAR`, `NY_82`, `FL_559`, `STANDARD`), Timezone.
  - Shop Logo quick upload / preview (reuse `POST /v1/shop/logo`, optional PNG/JPEG/WebP `<= 2 MB`).
- **Collapsed ("Compliance & Numbering Details"):**
  - `state_reg_label` (`BAR ARD #` / `NY DMV Facility #` / `FL MV Repair Reg #` / `State Reg #`), `state_reg_number`, `epa_number`.
  - `ro_number_offset` / `invoice_number_offset` (default `1001` from `/setup`; surface note: *"Importing from another SMS? Keep offsets above your old highest RO #"*).
  - `warranty_terms_text`, `shop_supplies_disclosure_text`, `public_slug`, `default_currency` (`USD`).
- **Safe Defaults:** Pre-hydrated from `/setup` bootstrap; default compliance profile auto-suggests `state_reg_label` (`CA_BAR` -> `BAR ARD #`, `NY_82` -> `NY DMV Facility #`, `FL_559` -> `FL MV Repair Reg #`, `STANDARD` -> `State Reg #`).

#### Step 2: `rates_and_jobs` — Rates, Markup & Canned Jobs
- **Always Visible (Primary):**
  - **Hourly Labor Rate ($/hr):** Pre-filled from `labor_matrices.base_rate_cents` (e.g. `$165.00/hr` or `/setup` value).
  - **Combined Sales Tax Rate (%)** + Jurisdiction Name + simple toggle **"Parts taxable, Labor non-taxable"** (maps to `parts_taxable = true`, `repair_labor_taxable = false`, `diag_labor_taxable = false`).
  - **1-Click Starter Pack Card:** **"Install Industry Parts Markup & 6 Essential Canned Jobs"** (shows exact tier preview + live sample calculation, e.g., `$10 part -> $24.00 retail · 58.3% GP`, `$120 part -> $216.00 retail · 44.4% GP`).
- **Collapsed ("Fine-Tune Tax Buckets & Markup Tiers"):**
  - Granular 8 taxability checkboxes (`sublet_taxable`, `shop_supply_taxable`, `hazmat_taxable`, `core_taxable`, `refund_tax_on_core_return`), `parts_matrices.mode` (`COMPOUND_GRADUATED` / `MULTIPLIER` / `TARGET_GP`), `min_gp_floor_bps` (`4000` = `40.00%`), and individual tier table rows.
- **Safe Defaults:** `labor_matrices.mode = 'FLAT'`; `parts_matrices.mode = 'COMPOUND_GRADUATED'`, `min_gp_floor_bps = 4000`; `tax_calculation_mode = 'BUCKET_HALF_UP'`.

#### Step 3: `team_and_schedule` — Hours, Bays & Team
- **Always Visible (Primary):**
  - **Operating Hours Quick Preset:** 1-click presets (`Mon–Fri 8:00–17:00`, `Mon–Sat 8:00–17:00 / Sat 8:30–14:00`) + clean 7-day inline inputs (`business_hours_jsonb`).
  - **Shop Bays (`bay_labels_jsonb`):** Comma-separated or tag-chip editor (default `['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4']`).
  - **Current Team Roster (`GET /v1/team`):** Displays active staff + `$0 / seat` zero-seat-tax badge, plus quick link/inline hint to configure mechanic profiles or staff schedules in `/counter/scheduler` and `/counter/settings?tab=integrations`.
- **Collapsed ("Driver Directory Amenities & Mobile Bay QR"):**
  - Storefront amenities checkboxes (`amenities_jsonb`) and LAN Bay QR preview note (full QR selector remains in `/counter/settings?tab=bay_qr`).
- **Safe Defaults:** Mon–Fri `08:00-17:00`, Sat `08:30-14:00`, Sun `null` (Closed); `['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4']`.

#### Step 4: `accounting_and_payments` — QuickBooks & Payments
- **Always Visible (Primary):**
  - **QuickBooks Online (1-Click OAuth 2.0):** Embeds or mirrors `QboSettingsCard` configured with `returnTo="/counter/onboarding?step=accounting_and_payments"`.
    - When **Platform OAuth** is available: single **`Connect to QuickBooks`** primary button.
    - When **Unconfigured / Self-Hosted**: expands the 3-step BYO setup (`Copy Redirect URL` -> `Client ID & Secret` -> `Save & Connect`), keeping the same testability and zero-token-paste UX as `QboSettingsCard.tsx`.
    - Once connected: surfaces **Fetch Accounts & Auto-Map COA** right inside the step so the owner completes QBO connection + 8-slot COA mapping before moving to Step 5.
  - **Built-In Zero-Spread Payments Badge:** Clearly states Cash, Check, Fleet AR, and External Card Terminal work out of the box with zero setup.
- **Collapsed ("Optional BYO Payment & SMS Keys"):**
  - Stripe Checkout & Terminal (`stripe`), Twilio SMS (`twilio`) quick credential forms (same encrypted `PUT /v1/shop/integrations/:provider` backend), plus note that full adapter catalog is always available in `/counter/settings?tab=byo_integrations`.
- **Safe Defaults:** Auto-sync toggles default `false` until owner opts in; external terminal & zero-config `sms:` share URI active immediately.

#### Step 5: `parts_and_repair_data` — Parts & Repair Data
- **Always Visible (Primary):**
  - **Built-In Free Tools Active Today:** Clear confirmation badges for **NHTSA vPIC VIN Decode**, **NHTSA Safety Recalls & ODI TSBs**, and **Shop FSM PDF/Text Manuals** (zero API keys needed).
  - **Repair Data Deep-Link Template (`repair_data_url_template`):** Single input with 1-click preset chips (e.g., standard template placeholders `{vin}`, `{year}`, `{make}`, `{model}`) for shops with an existing BYO repair-data subscription.
- **Collapsed ("Wholesale Parts Ordering & Commercial Labor Data"):**
  - Optional BYO wholesale connectors (`partstech`, `worldpac`, `nexpart`) and commercial labor-time APIs (`motor_daas`, `autodata`, `haynespro`), plus quick link to `/counter/repair-info` & `/counter/data-hub` for FSM manual upload.
- **Safe Defaults:** NHTSA public adapters enabled; no scraping/proxying of forbidden hosts (`alldata.com`, `prodemand.com`, `identifix.com`, `chiltonlibrary.com`, `charm.li` — enforced in `apps/api/src/routes/repair-info.ts:39-59`).

#### Step 6: `data_migration` — Import Old Shop Data
- **Always Visible (Primary):**
  - **Competitor Quick-Pick Tiles:** `Tekmetric`, `Shopmonkey`, `Shop-Ware`, `AutoLeap`, `Mitchell 1 Manager SE`, `R.O. Writer`, `Universal CSV/JSON`.
  - **Lightweight Embedded Dry-Run Uploader (or 1-Click Sample Test):** Upload `.csv` -> **Run Dry-Run Preview** (shows exact `Customers New`, `Customers Deduped`, `Vehicles New`, `Vehicles Matched`, `Legacy ROs to Archive` counts, and RO/Invoice offset fields) -> **Commit Import**.
  - **Escape Hatch:** Explicit **`Skip for now — start with a clean ledger`** button and link to full `/counter/import` archive workspace.
- **Safe Defaults:** `source_system = 'AUTO'`, `ro_number_offset` and `invoice_number_offset` pre-filled from `shops.ro_number_offset` / `shops.invoice_number_offset`.

#### Step 7: `launch_ready` — Review & Launch Counter
- **Always Visible (Primary):**
  - **7-Step Readiness Scorecard:** Live status pill per step (`Done` / `Skipped` / `Needs Attention`) with 1-click `Edit` jump back to any step.
  - **Quick Sanity Metrics (`tabular-nums`):** Current Labor Rate, Parts Min GP Floor, Active Canned Jobs count, Bays count, QBO status, Imported Customers/Vehicles count.
  - **Primary CTA:** **`Complete Onboarding & Launch Service Counter`** (`POST /v1/onboarding/complete` -> navigates to `/counter`).
  - **Secondary CTAs:** **`Check In First Vehicle`** (`/counter/intake`) and **`Open Shop Settings`** (`/counter/settings`).

### 2.3 Non-Blocking Counter Banner & Compatibility Contract (`stage10-v18.spec.ts`)

`tests/e2e/stage10-v18.spec.ts:344-348` asserts that completing `/setup` navigates straight to `/counter` and renders `counter-sidebar` with the shop name. Therefore:
- **Never auto-redirect `/counter` -> `/counter/onboarding`.**
- Instead, render a compact, non-blocking **`OnboardingBanner`** at the top of `/counter` when `onboarding.completed_at === null && onboarding.dismissed_at === null`.
- The banner shows: progress (`X of 7 steps ready`), a primary **`Continue Setup`** link to `/counter/onboarding`, and a **`Dismiss`** button (`PATCH /v1/onboarding/state` setting `dismissed: true`).
- `CounterShell.tsx` also includes a **`Setup Checklist`** (or **`Shop Onboarding`**) link under `Shop Office` (alongside `Shop Settings` and `Import Old Data`), and `/counter/settings` surfaces a **`Re-open Onboarding Wizard`** launcher button (`POST /v1/onboarding/reset` or link to `/counter/onboarding`).

---

## 3. Idempotent Starter Packs (Parts Markup Curve & Essential Canned Jobs)

### 3.1 Industry Parts Markup Curve (`COMPOUND_GRADUATED`)

Flat multipliers (e.g., `2.0x` on every part) overprice $400 alternators while underpricing $4 oil drain gaskets and bulbs. Independent shop benchmarks (and OpenMechanic's own `calculatePartSellPrice` engine in `packages/finance/src/matrices.ts:127-168`) rely on **`COMPOUND_GRADUATED`** brackets with a **`40.00%` minimum gross profit floor** (`min_gp_floor_bps: 4000`):

- **How `COMPOUND_GRADUATED` evaluates in `packages/finance/src/matrices.ts:127-168`:**  
  Each bracket `{ minCostCents, maxCostCents, multiplierBps, label }` applies its `multiplierBps` (`10000` = `1.00x`) **only to the slice of `unitCostCents` inside `[minCostCents, maxCostCents]`**, preventing sudden cliff jumps at tier boundaries (`$49.99` vs `$50.01`). Finally, `min_gp_floor_bps: 4000` guarantees `sell >= cost / (1 - 0.40)` = `1.6667x` cost (`>= 40%` GP) on every non-zero part.

#### Recommended Starter Pack Curve (`Standard Independent Shop Graduated Matrix`)

| Bracket | `minCostCents` | `maxCostCents` | `multiplierBps` | Marginal Markup | Example Cost -> Retail (`GP%`) |
| :--- | ---: | ---: | ---: | :---: | :--- |
| **Tier 1: Fasteners, Bulbs, Gaskets** (`$0–$5.00`) | `0` | `500` | `30000` | `3.00x` | `$4.00` -> `$12.00` (`66.7% GP`) |
| **Tier 2: Filters, Belts, Sensors** (`$5.00–$25.00`) | `500` | `2500` | `24000` | `2.40x` | `$15.00` -> `$39.00` (`61.5% GP`) |
| **Tier 3: Pads, Rotors, Coils, Water Pumps** (`$25.00–$100.00`) | `2500` | `10000` | `19000` | `1.90x` | `$60.00` -> `$129.50` (`53.7% GP`) |
| **Tier 4: Alternators, Calipers, Struts** (`$100.00–$300.00`) | `10000` | `30000` | `17000` | `1.70x` | `$200.00` -> `$375.50` (`46.7% GP`) |
| **Tier 5: Major Assemblies, Engines, Transmissions** (`$300.00+`) | `30000` | `null` | `16700` | `1.67x` | `$500.00` -> `$879.50` (`43.1% GP`, floor `>= 40.0%`) |

> **Schema Verification:** Every tier conforms strictly to `PartsMatrixTierSchema` (`packages/contracts/src/entities.ts:606-612`): `{ minCostCents, maxCostCents, multiplierBps, label }`, with `maxCostCents > minCostCents` (or `null` on the top open bracket) and `min_gp_floor_bps: 4000 < 9900`.

### 3.2 Essential 6 Canned Jobs Starter Pack

Every independent general repair shop needs 6 core canned jobs ready on day 1. Each job uses `canned_jobs` (`UNIQUE (shop_id, code)`) and `canned_job_lines` with exact `LineType` enum values (`PART`, `REPAIR_LABOR`, `DIAGNOSTIC_LABOR`, `SHOP_SUPPLY`, `HAZMAT_FEE`, `CORE_DEPOSIT`, etc.) and scales labor `unit_price_cents` from the shop's active `labor_matrices.base_rate_cents`:

| # | `code` | `title` | `category` | `default_hours` | Line Items (`canned_job_lines`) |
| :-: | :--- | :--- | :--- | :---: | :--- |
| **1** | `OIL-SYN` | Full Synthetic Oil Service & 27-Pt Safety DVI | `MAINTENANCE` | `0.60` | `PART`: Full Synthetic Engine Oil (5 qt, placeholder) · `PART`: Spin-On / Cartridge Oil Filter (placeholder) · `REPAIR_LABOR`: Oil, Filter & 27-Pt Digital Inspection (`0.60h`) · `HAZMAT_FEE`: Waste Oil & Filter Disposal (`$4.50`) |
| **2** | `DIAG-CHK` | Check Engine Light & Computer Diagnostic (L1) | `DIAGNOSTICS` | `1.00` | `DIAGNOSTIC_LABOR`: OBD-II Scan, Live Data & Pinout Testing (`1.00h`) |
| **3** | `BRK-FRT` | Front Brake Pads & Rotors Service | `BRAKES` | `1.60` | `PART`: Front Ceramic Brake Pad Set (placeholder) · `PART`: Front Coated Brake Rotors (`qty: 2`, placeholder) · `REPAIR_LABOR`: R&R Front Pads/Rotors, Clean & Lube Slides (`1.60h`) · `SHOP_SUPPLY`: Brake Cleaner & Caliper Lube (`$12.00`) |
| **4** | `TIRE-ROT` | 4-Wheel Tire Rotation, Balance & Tread Inspection | `TIRES` | `0.70` | `REPAIR_LABOR`: Rotate, Spin-Balance & Set Cold Tire Pressures (`0.70h`) |
| **5** | `BATT-SVC` | Battery Test, Replacement & Charging System Check | `ELECTRICAL` | `0.50` | `PART`: Automotive Battery (placeholder) · `CORE_DEPOSIT`: Battery Core Deposit (`$22.00`) · `REPAIR_LABOR`: Load Test Alternator/Starter & Replace Battery (`0.50h`) |
| **6** | `AC-SERV` | A/C Performance Check, Evacuate & Recharge | `HVAC` | `1.20` | `PART`: Refrigerant & UV Leak Detection Dye (placeholder) · `REPAIR_LABOR`: Recover, Vacuum Leak Test & Recharge to OEM Spec (`1.20h`) |

### 3.3 Idempotency Rules for `POST /v1/onboarding/starter-packs`

Shop owners (and automated tests) must be able to click **Apply Starter Packs** multiple times without creating duplicate canned jobs, duplicate line items, or clobbering customized shop pricing:
1. **Canned Jobs (`ON CONFLICT (shop_id, code) DO NOTHING`):**
   - Check/insert inside one `runTenantTx` transaction. If `canned_jobs` already has `(shop_id, code)` (whether from an earlier starter-pack run or user edit), **skip inserting that job and its `canned_job_lines`** and report its code in `skipped_canned_job_codes`.
   - Never delete or overwrite existing user-edited canned jobs unless an explicit `overwrite_canned_jobs: true` flag is passed (default `false`).
2. **Parts Markup Matrix (`parts_matrices`):**
   - By default (`overwrite_parts_matrix: false`), apply the 5-tier `COMPOUND_GRADUATED` curve **only** if the shop has no default `parts_matrices` row OR its `tiers_jsonb` is empty (`jsonb_array_length(tiers_jsonb) = 0`).
   - If the owner explicitly confirms replacing an existing matrix (or checks *"Replace my current parts matrix with the industry graduated curve"* -> `overwrite_parts_matrix: true`), update the default `parts_matrices` row cleanly and write an `audit_logs` entry (`before` / `after`).
3. **Response Contract:** Return exact counts (`parts_matrix_applied: boolean`, `canned_jobs_created: number`, `canned_jobs_skipped: number`, `created_codes: string[]`, `skipped_codes: string[]`) so the UI shows clear feedback: e.g., *"Installed 6 canned jobs and 5-tier parts matrix"* on first click, or *"Starter pack already installed (6 skipped, 0 duplicated)"* on repeat click.

---

## 4. OAuth `return_to` Resumption UX (`state_hash` -> `/counter/onboarding?step=accounting_and_payments`)

### 4.1 End-to-End Redirect & CSRF State Flow

```text
[Owner on /counter/onboarding?step=accounting_and_payments]
  │
  ├─(1) Auto-saves current onboarding step via PATCH /v1/onboarding/state
  ├─(2) Clicks "Connect to QuickBooks" in QBO card (returnTo="/counter/onboarding?step=accounting_and_payments")
  ▼
POST /v1/accounting/qbo/oauth/start { environment, return_to: "/counter/onboarding?step=accounting_and_payments" }
  ├─ Validates return_to against QBO_ALLOWED_RETURN_TO_REGEX:
  │    ^\/counter\/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$
  ├─ Generates 32-byte rawState; stores SHA-256 state_hash + shop_id + user_id + return_to in qbo_oauth_states (TTL 10 min)
  └─ Returns { authorize_url } -> browser navigates to Intuit consent screen
  │
  ▼
Intuit redirects GET /api/v1/accounting/qbo/oauth/callback?code=...&state=...&realmId=...
  ├─ Verifies om_session cookie (SameSite=Lax allows top-level GET callback)
  ├─ Computes SHA-256(state) -> atomically UPDATE qbo_oauth_states SET consumed_at = now()
  │    WHERE state_hash = $1 AND shop_id = $2 AND user_id = $3 AND consumed_at IS NULL AND expires_at > now()
  │    RETURNING environment, redirect_uri, return_to
  ├─ Exchanges code -> tokens outside PG locks; encrypts & merges into shop_integrations
  └─ buildSafeRedirectTarget(safeReturnTo, { qbo: 'connected' })
       ──> 302 Found: /counter/onboarding?step=accounting_and_payments&qbo=connected
```

### 4.2 Query Parameter Merging & Edge-Case Handling

1. **Preserving `?step=accounting_and_payments`:**  
   `buildSafeRedirectTarget` in `apps/api/src/routes/accounting-sync.ts:32-39` parses `safePath` via `new URL(safePath, 'http://localhost')` and calls `url.searchParams.set('qbo', 'connected')`. Because `url.searchParams.set` **preserves existing query parameters**, `/counter/onboarding?step=accounting_and_payments` cleanly becomes `/counter/onboarding?step=accounting_and_payments&qbo=connected` (or `&qbo=error&reason=access_denied`).
2. **Allowlist Security:**  
   Expand `QBO_ALLOWED_RETURN_TO_REGEX` (`packages/contracts/src/v115.ts:26-27`) from `(settings|reports)` to `(settings|reports|onboarding)`. Keep all existing rejections (`..`, `//`, `\`, `http:`, `https:`, `javascript:`, whitespace/control chars) so open-redirect vectors remain impossible.
3. **`QboSettingsCard` Parameterization:**  
   Add an optional `returnTo?: string` prop (defaulting to `'/counter/settings'`) to `QboSettingsCard` (`apps/web/src/components/counter/QboSettingsCard.tsx:79-85, 220`), passing `return_to: returnTo` to `qboApi.startOAuth(...)`.
4. **Onboarding Page Resumption UX on Return:**
   - When `/counter/onboarding` mounts with `?step=accounting_and_payments`:
     - Immediately select `accounting_and_payments` as the active step (and sync via `PATCH /v1/onboarding/state` if different).
     - Inspect `?qbo=connected` or `?qbo=error&reason=...` and render an accessible status banner (`role="status"` or `role="alert"`) directly inside Step 4.
     - If `qbo=connected`, highlight the **`Fetch Accounts & Auto-Map`** button and show the connected company badge (`Connected: <Company Name> · HEALTHY`) so the owner finishes COA mapping in 1 click.
     - Clean optional transient query params (`qbo`, `reason`) from `window.history.replaceState` after displaying the banner so refreshing the page does not replay stale error banners, while preserving `?step=accounting_and_payments`.
   - **Expired / Invalid State Fallback:** If the owner takes `> 10 minutes` on Intuit's login screen and `consumed` returns `null`, `accounting-sync.ts` cannot recover `return_to` from the expired/unmatched row and redirects to `/counter/settings?qbo=error&reason=invalid_or_expired_state` (where `QboSettingsCard` still lets them reconnect in 1 click, and a link back to `/counter/onboarding` remains in the sidebar).
   - **Pre-Redirect Auto-Save:** Clicking `Connect to QuickBooks` inside `/counter/onboarding` should only navigate away after ensuring `current_step = 'accounting_and_payments'` is saved on the server, guaranteeing seamless resumption even across browser restarts.

---

## 5. Responsive Stepper Ergonomics (`344px` / `720px` / `1440px`) & A11y Constraints

Grounded in `docs/research/03-ui-ux-best-practices-and-blueprint.md` (Section 3 & Section 4.1):
- **Mandatory Pass Criteria across all 3 viewports (`daylight` & `underlift` themes):**
  - `0px` horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`).
  - Zero `axe-core` `color-contrast` violations (`>=4.5:1` AA floor, `>=7.0:1` AAA body text).
  - Non-color state indicators per **WCAG 2.2 SC 1.4.1** (every step state pairs color with icon + explicit text label).
  - `font-variant-numeric: tabular-nums` on step counters (`Step 2 of 7`), completion percentages (`4/7 · 57%`), labor rates, tax rates, markup multipliers, and import row counts.

### 5.1 Breakpoint Ergonomic Matrix

| Breakpoint | Viewport (`docs/research/03`) | Stepper Layout & Navigation | Touch / Input Geometry | Footer Action Bar |
| :--- | :--- | :--- | :--- | :--- |
| **Foldable Cover (`344px`)** | `VP-NARROW` (`344 × 882`) | **Compact Sticky Step Header + Expandable Step Drawer/Sheet:** Never render 7 horizontal step pills at `344px` (causes horizontal overflow or 2-character truncation). Render a single-row header showing `Step N of 7 · <Current Title>`, a crisp progress bar, and a `48px`-tall **`All Steps ▾`** button that toggles a vertical step list sheet. | Every button, checkbox, toggle, and step drawer row `>= 48px` height (`min-h-[48px]`), `12px` gutters, single-column stacked inputs (`grid-cols-1`). | Sticky bottom bar (`min-h-[56px]`): primary **`Save & Continue`** full-width or paired with compact **`Back`** / **`Skip`** (`>= 48px` height, wraps cleanly without clipping). |
| **Tablet / Unfolded (`720px`)** | `VP-TABLET` (`720 × 1024`) | **2-Row Compact Step Strip (or Collapsible Top Rail):** Up to `720px`, either a clean 2-column horizontal-wrap grid (`grid-cols-2 sm:grid-cols-4` with step number + short label + status icon) or the compact collapsible header + 2-column form fields (`sm:grid-cols-2`). | `>= 48px` touch targets for all step selectors and primary actions; `2px` structural borders (`--border-strong`) on active step cards so selection survives shop glare. | Full-width sticky or card-docked footer (`Back` on left; `Skip for now` + `Save & Continue` on right, `12px` gap). |
| **Desktop Counter (`1440px`)** | `VP-DESKTOP` (`1440 × 900`) | **Master-Detail Split Workspace:** Left sticky vertical stepper rail (`280px–300px` wide) displaying all 7 steps simultaneously with step number, title, time estimate, and live status badge (`Done` / `Current` / `Skipped` / `Pending`); Right main workspace (`flex-1 min-w-0 max-w-4xl`) showing active step card + sticky action footer. | `36px–44px` comfortable click targets; keyboard-first form traversal (`Tab` / `Enter`), plus clickable step rail items (`cursor-pointer`). | Docked cleanly at bottom of active step card (`Back`, `Skip for now`, `Save & Continue`). |

### 5.2 Accessibility (WCAG 2.2 AA/AAA) Specification

1. **Semantic Stepper Landmark & ARIA State:**
   - Wrap the 7-step list in `<nav aria-label="Onboarding steps">` containing an ordered list `<ol>`.
   - Each step item is a native `<button type="button">` with `aria-current="step"` on the active step and descriptive accessible text including state (e.g., `"Step 2: Rates, Markup & Canned Jobs — Completed"`).
2. **Colorblind-Safe Status Badges (WCAG SC 1.4.1):**
   - **Completed:** `CheckCircle2` icon + `Done` label (`--pass-bg` / `--pass-fg` / `--pass-solid`).
   - **Active:** `CircleDot` or numbered badge + `Current` label (`--accent-solid` `2px` border + `--accent-primary`).
   - **Skipped:** `SkipForward` icon + `Skipped` label (`--bg-surface-alt` / `--text-secondary`).
   - **Pending:** Numeric step circle + `Pending` / subtle muted text (`--text-muted`, `>=4.5:1` contrast).
3. **Focus Management Across Step Changes:**
   - When advancing (`Next` / `Skip`) or jumping via the step rail/drawer, programmatically move focus to the new step's `<h2>` heading (`ref.focus()` with `tabIndex={-1}` and `outline-none` or crisp `--focus-ring`) so screen-reader and keyboard users do not stay stranded at the bottom of the page.
4. **Live Feedback Regions:**
   - Validation errors & API failures use `role="alert"` (`--urgent-bg` / `--urgent-fg` / `2px --urgent-solid`), retaining all entered form values.
   - Starter pack installs, auto-save confirmations, and `?qbo=connected` resumption banners use `role="status"` (`--pass-bg` / `--pass-fg` / `--pass-solid`).
5. **Dual-Theme Contrast Integrity:**
   - All onboarding surfaces, step pills, progress bars, and `QboSettingsCard` elements must use semantic CSS variables (`--bg-canvas`, `--bg-surface`, `--bg-surface-alt`, `--border-subtle`, `--border-strong`, `--text-primary`, `--text-secondary`, `--text-muted`, `--accent-solid`, `--pass-*`, `--monitor-*`, `--urgent-*`)—never hardcoded light-only Tailwind colors (`bg-white`, `text-slate-600`) that fail in `underlift` Dark Mode.

---

## 6. Key Constraints & Contracts for Architecture (`@v116-architect`)

1. **Strict Debranding (`DEBRAND_CLEAN`):** Zero occurrences of legacy demo shop names anywhere in onboarding copy, starter packs, API responses, tests, or docs.
2. **Zero Impact on `/setup` & `stage10-v18.spec.ts`:** Keep `/setup` -> `router.push('/counter')` intact; make `OnboardingBanner` on `/counter` dismissible and non-blocking.
3. **Idempotency & RBAC:** Only `OWNER` and `MANAGER` can mutate onboarding state, apply starter packs, complete, or reset onboarding (all mutations write `audit_logs`); read-only `GET /v1/onboarding/state` may be viewed by counter staff (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `BOOKKEEPER`) with RLS (`ENABLE + FORCE ROW LEVEL SECURITY`, `om_portal` `REVOKE ALL`).
4. **No `seedTwoShops()` Edits:** All starter pack seeding for new shops runs dynamically via `POST /v1/onboarding/starter-packs` during onboarding, leaving `packages/db/src/seed.ts` untouched.
5. **Strict `return_to` Validation:** Extend `QBO_ALLOWED_RETURN_TO_REGEX` to `/counter/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$` and parameterize `QboSettingsCard` with `returnTo`.

---

## 7. Sources & References

1. **OpenMechanic UI/UX Blueprint (`docs/research/03-ui-ux-best-practices-and-blueprint.md`)** — `daylight`/`underlift` WCAG AA/AAA tokens, `VP-NARROW`/`VP-TABLET`/`VP-DESKTOP` matrix, `tabular-nums`, and `>=48px` touch standards.
2. **OpenMechanic First-Run Setup (`apps/web/src/app/(portal)/setup/page.tsx`, `apps/api/src/routes/setup.ts`)** — 3-step `POST /v1/public/bootstrap` baseline.
3. **OpenMechanic Settings & Importer (`apps/web/src/app/(counter)/counter/settings/page.tsx`, `apps/web/src/app/(counter)/counter/import/page.tsx`)** — Existing settings tabs, BYO encrypted integrations, and CSV dry-run/commit architecture.
4. **OpenMechanic QBO OAuth (`apps/web/src/components/counter/QboSettingsCard.tsx`, `packages/contracts/src/v115.ts`, `apps/api/src/routes/accounting-sync.ts`)** — `qbo_oauth_states`, `state_hash` CSRF protection, `buildSafeRedirectTarget`, and `QBO_ALLOWED_RETURN_TO_REGEX`.
5. **OpenMechanic Finance Matrices (`packages/finance/src/matrices.ts`, `packages/contracts/src/entities.ts`)** — `COMPOUND_GRADUATED` `PartsMatrixTierSchema` and `min_gp_floor_bps` enforcement.
6. **W3C Web Content Accessibility Guidelines (WCAG 2.2):** [https://www.w3.org/TR/WCAG22/](https://www.w3.org/TR/WCAG22/) (SC 1.4.1 Use of Color, SC 1.4.3/1.4.6 Contrast, SC 2.5.5/2.5.8 Target Size).
