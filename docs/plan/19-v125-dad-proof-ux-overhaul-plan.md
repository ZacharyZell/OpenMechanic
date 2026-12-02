# OpenMechanic V1.25 (`v0.25.0` / `Z70`) Architectural & UX Fix Plan: Plain-English, Mainstream-Familiar & "Dad-Proof" UX Overhaul

> **Owner:** V1.25 Architect (`@v125-architect`)  
> **Target Release:** OpenMechanic V1.25 (`v0.25.0` — UI Milestone `Z70`)  
> **Primary Source of Truth:**
> - [docs/research/22-real-user-usability-audit.md](file:///Users/zacharyzell/OpenMechanic/docs/research/22-real-user-usability-audit.md)
> - [frank-owner.md](file:///Users/zacharyzell/OpenMechanic/docs/research/usability-v124/frank-owner.md) (63yo Multi-Shop Owner — Mitchell 1 Manager SE / QuickBooks Desktop benchmark)
> - [ray-tech.md](file:///Users/zacharyzell/OpenMechanic/docs/research/usability-v124/ray-tech.md) (58yo Master Mechanic — AutoVitals / Tekmetric / ALLDATA benchmark)
> - [linda-advisor.md](file:///Users/zacharyzell/OpenMechanic/docs/research/usability-v124/linda-advisor.md) (61yo Service Advisor — Shopmonkey / Tekmetric / R.O. Writer benchmark)
> - [bob-customer.md](file:///Users/zacharyzell/OpenMechanic/docs/research/usability-v124/bob-customer.md) (67yo Retail Customer — Dealer / Firestone SMS link benchmark)
> - [gary-fleet.md](file:///Users/zacharyzell/OpenMechanic/docs/research/usability-v124/gary-fleet.md) (59yo Commercial Fleet Manager — Holman / ARI / Net-30 PDF benchmark)

---

## 1. Executive Summary & Release Blockers

OpenMechanic V1.24 (`v0.24.0` / `Z69`) has strong domain internals, but across all 5 blind real-user persona audits (`58–67` years old), it failed the **"normal human in a busy shop"** test due to:
1. **Financial & Data Corruption Traps (P0):**
   - `Cost $` / `Price $` / `Core $` `type="number"` inputs pre-filled with `0.00` turn `$45.00` into **`0.450000`** (`$0.45`) in [RoLineItemGrid.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/RoLineItemGrid.tsx).
   - `/counter/intake` pre-selects customer `#1` alphabetically instead of an empty prompt, and submits raw dashed phone numbers (`415-555-8899`) to `POST /api/v1/customers` without normalizing to E.164 (`+14155558899`).
   - `/approve` defaults all 5 identical `$1,555.00` jobs (`$7,775.00`) on `RO #1001` to `Approved` with **`Est. tax $0.00`** on `$2,225.00` of parts in California.
   - `/fleet/[token]` `RO #1102` displays **`$1,183.56`** while its subtitle (`Parts $525.00 · Labor $560.00 · Tax $48.56 = $1,133.56`) silently omits the **`$50.00` Shop Supplies** fee.
   - `Tech Efficiency %` displays **`988.9%`** / **`1,029.2%`** by dividing `85.70h` of unworked open-RO `line_items.flagged_hours` by `8.67h` clocked punches, while `Money & Reports` calls `$21,937.00` of open estimates `Revenue` next to `$3,286.69` closed invoices.
2. **Safety, Legal & Compliance Contradictions (P0):**
   - `/counter/repair-info` displays hardcoded **`100 ft-lb`** passenger-car wheel lug specs on heavy-duty commercial vehicles (`2023 Ford Transit 350 HD`, `2022 Chevrolet Silverado 2500HD`) without an OEM verification safety banner, and hides all 12 generic DTC trees (`0` results) whenever a vehicle is pre-selected.
   - `/approve` (`RO #1001`) shows `FL/FR Good (8 mm)` in the `VehicleHealthVisualCard` diagram directly above `URGENT: 2mm LF / 2mm RF` with **`0` photos**.
   - `/fleet/[token]` (`2022 Chevrolet Silverado 2500HD`) shows an amber **`DOT Expiring`** pill directly above a green **`OK`** badge on the `DOT Annual` row (`FleetManagerPortalClient.tsx` renders `rule.pm_status` instead of `rule.dot_status`).
   - `Elena Vance` shows **`Due on Receipt`** in `Money & Reports` (`payment_terms_days = 0`) vs **`Terms: Net 30`** in `/counter/customers/[id]/statement` (`customers.net_terms_days ?? 30` fallback).
   - `/bay` has **zero Shift Clock-In / Clock-Out / Rest & Meal Break punches**, and `TECH` users can open `/counter` Dispatch, Parts, CRM, Settings, and Import freely.
3. **Mobile Blockers, Navigation Overload & Developer Jargon (P0/P1/P2):**
   - `/fleet/[token]` on `390×844` renders PO validation errors **209px off-screen (`y = -209`)** with raw regex `^NBF-PO-[0-9]{4}-[0-9]{2,}$` and overflows `Download CSV` / `Print Statement`.
   - `/kiosk` clips `"Complete After-Hours Drop-Off & Get Key-Tag Code"` on both sides (`390px` & `344px`), asks for `https://...` photo URLs instead of camera upload, and exposes 17 fields in the cold.
   - `/book` uses `14px` inputs (triggering iOS auto-zoom), `16×16px` checkboxes, `3 bays` jargon, raw `+14153820368`, and a hardcoded `"Digital Estimate & Inspection"` header.
   - `CounterShell.tsx` `Simple` vs `Pro` hides `0/26` links (`1,648px` sidebar height on `1280×800`), `ModalSheet` backdrop stops halfway down tall sidebars, 3 conflicting backup screens exist, 2 un-synced SMS inboxes exist, `Parts -> Cores (0)` contradicts `Warranties -> Cores (3)`, RO `#1001` has 2 stacked approval buttons with no preview modal, and `10–12px` text + raw SQL/dev jargon (`0024_*`, `FORCE RLS`, `AES-256-GCM`, `HTTP 428`, `billed_hours`, `(Z57)-(Z59)`, `NOT_REQUESTED`, `REPAIR_LABOR`, `WARRANTY_ESC`, `SINGLE`, `3.7 qt qt`) appear everywhere.

---

## 2. Non-Negotiable Guardrails & Stage Ownership Boundaries

### 2.1 Hard Invariants
1. **Zero `seedTwoShops()` Edits:** `seedTwoShops()` in [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) MUST remain at **0 diff lines**. All V1.25 demo-data fixes run idempotently inside `seedGenuineMotorsDemoExtras` or dedicated V1.25 seed helpers invoked after `seedTwoShops()`.
2. **`DEBRAND_CLEAN`:** Zero case-insensitive matches of `/genuine/i` anywhere in `apps/web/src` or `apps/api/src` (enforced by [stage10-v18.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage10-v18.spec.ts#L570-L574)). Legacy shop slugs in E2E tests (`/book/genuine-motors`, `/kiosk/genuine-motors`) come from DB seed data, never literals in `apps/web/src` or `apps/api/src`.
3. **`NO_SECRET_LITERALS` & `BigInt` Integer Cents:** All money math stays deterministic integer-cent `BigInt` via `@openmechanic/finance`; zero hardcoded secrets/tokens in source.
4. **Zero Breaking Enum Changes:** Do NOT remove or rename canonical members of `RoleCodeValues`, `IdempotencyScopeValues`, or `InventoryMovementTypeValues` in [packages/contracts/src/enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts).
5. **Existing E2E Compatibility (`Simple` vs `Pro` & Portal Defaults):**
   - [stage8-v16.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage8-v16.spec.ts#L469-L560) asserts `cmd-palette-trigger` contains `'Quick Search'` in `Simple` mode and `'Actions'` in `Pro` mode, AND asserts `z1-gp-strip` is `visible` in `Simple` mode on `/counter/ro/[id]`. Therefore `z1-gp-strip` MUST remain mounted and visible in `Simple` mode (displaying a privacy-safe `"Shop Margins Hidden · Show"` toggle button instead of exposing `Total GP 85.5%` by default!).
   - [stage12-v110.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage12-v110.spec.ts), [stage14-v112.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage14-v112.spec.ts), [stage15-v113.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage15-v113.spec.ts), [stage16-v114.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage16-v114.spec.ts), [stage23-v121.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage23-v121.spec.ts), [stage24-v122.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage24-v122.spec.ts), and [stage26-v124.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage26-v124.spec.ts) click secondary `nav-*` testIds (`nav-scheduler`, `nav-campaigns`, `nav-data-hub`, `nav-inventory`, `nav-repair-info`, `nav-warranties`, `nav-loaners`, `nav-golive`) directly after logging in. In V1.25 `Simple` mode, those secondary links move into the collapsible `More Shop Tools` drawer (`data-testid="sidebar-more-tools-toggle"`), so Stage 3 / E2E maintenance MUST update those 7 specs (where they click a secondary `nav-*`) to click `sidebar-more-tools-toggle` (or `ui-mode-pro`) first—while keeping `expect(techPage.getByTestId('nav-golive').count()).toBe(0)` and `nav-enterprise` intact.
   - [stage3-visual-qa.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage3-visual-qa.spec.ts#L649-L688) clicks `portal-review-authorize-btn` directly on a single-standalone-job + Good/Better/Best RO without manually tapping `Approve` on job #1. Keep standalone job index `0` (plus any job already `AUTHORIZED` or linked to an `URGENT` DVI finding) defaulted to `APPROVED`, while additional unreviewed standalone jobs (`index > 0 && approval_status === 'PENDING'`) default to `DECLINED` (not pre-selected), eliminating the `$7,775.00` 5× bloat on `RO #1001` without breaking single-job E2E flows.

### 2.2 Strictly Disjoint Ownership Boundaries

| Stage / Agent | Exclusive Directory Ownership | Forbidden Paths |
| :--- | :--- | :--- |
| **Stage 2A: `db-v12-builder`** | `packages/db/**`, `packages/contracts/**`, `packages/finance/**` | `apps/api/**`, `apps/web/**`, `tests/e2e/**` |
| **Stage 2B: `api-builder`** | `apps/api/**` | `packages/**`, `apps/web/**` |
| **Stage 2B: `counter-ui-builder`** | `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/page.tsx`, `apps/web/src/lib/**`, `apps/web/src/components/ui/**` (shared UI primitives like `Input.tsx`, `ModalSheet.tsx`, `ThemeToggle.tsx`, `VehicleHealthVisualCard.tsx`, `AppTopBar.tsx`), `apps/web/src/app/globals.css` | `apps/api/**`, `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**`, `apps/web/src/components/portal/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/app/(fleet-portal)/**` |
| **Stage 2B: `bay-portal-ui-builder`** | `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**`, `apps/web/src/components/portal/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/app/(fleet-portal)/**` | `apps/api/**`, `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/page.tsx`, `apps/web/src/lib/**`, `apps/web/src/components/ui/**` |
| **Stage 3: `qa-v125-verifier`** | `tests/e2e/stage27-v125.spec.ts`, targeted updates in `tests/e2e/stage12..26` for `More Shop Tools`, `tests/rls/**` (if needed), `docs/CROSS-PLATFORM.md` | Production code unless bugfix assigned back to Stage 2A/2B |

> **Note on shared UI primitives (`apps/web/src/components/ui/**` & `apps/web/src/lib/**`):** Owned exclusively by `counter-ui-builder`. `bay-portal-ui-builder` consumes those exports (`Input`, `ModalSheet`, `ThemeToggle`, `VehicleHealthVisualCard`, `enum-labels.ts` / `api-client.ts`) and never edits files outside `bay`/`portal`/`fleet-portal`. Coordinate Stage 2B by landing `counter-ui-builder`'s shared `ui/` and `lib/` interfaces cleanly or defining exact props/exports below so both UI builders build against frozen contracts.

---

## 3. Stage 2A Plan (`db-v12-builder`: `packages/db`, `packages/contracts`, `packages/finance`)

### 3.1 Migration `packages/db/migrations/0025_v125_ux_hardening.sql`

Inspection of [0018_payroll_engine.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0018_payroll_engine.sql#L220-L233) confirms `public.tech_time_entries.entry_kind` **already allows** `'SHIFT_CLOCK'`, `'JOB_WORK'`, `'NON_PRODUCTIVE_BREAK'`, `'REST_BREAK'`, `'MEAL_BREAK'`, `'FLAT_RATE_FLAG'`, and `'FLAG_ADJUSTMENT'`. **No heavy schema rewrite is required.** `0025_v125_ux_hardening.sql` applies 4 surgical hardening fixes:

1. **Single-Active Shift & Break Partial Unique Indexes (`tech_time_entries`):**
   - Close any duplicate historical open `SHIFT_CLOCK` or break rows safely before creating indexes (keeping the newest `started_at`).
   - Add `uq_tech_time_entries_single_active_shift ON public.tech_time_entries (shop_id, tech_user_id) WHERE ended_at IS NULL AND entry_kind = 'SHIFT_CLOCK'`.
   - Add `uq_tech_time_entries_single_active_break ON public.tech_time_entries (shop_id, tech_user_id) WHERE ended_at IS NULL AND entry_kind IN ('NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')`.
2. **Retail Customer Payment Terms Alignment (`customers`):**
   - Reconcile `customers.net_terms_days` with `customers.payment_terms_days` for non-fleet retail accounts so `Elena Vance` never shows `Due on Receipt` in Reports and `Net 30` in Statement:
     ```sql
     UPDATE public.customers
     SET net_terms_days = payment_terms_days
     WHERE customer_type = 'RETAIL'
       AND COALESCE(is_fleet, false) = false
       AND net_terms_days IS DISTINCT FROM payment_terms_days;
     ```
3. **Public Kiosk Walkaround Photo Blobs Table (`kiosk_walkaround_photos`):**
   - Create `public.kiosk_walkaround_photos` (`id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`, `shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE`, `mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp'))`, `byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 2097152)`, `blob_bytes BYTEA NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`) with `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` policy using the `22P02`-safe UUID-regex `CASE` guard + `om_portal` policy scoped via `current_setting('app.current_shop_id', true)` during `runTenantTx(..., 'portal_guest', ...)`), `REVOKE ALL FROM PUBLIC`, and a `GRANT SELECT, INSERT ON public.kiosk_walkaround_photos TO om_app` (or `om_portal` via `runTenantTx` which runs as `om_app`! Verify `db.ts` — `runTenantTx` uses `appPool` (`om_app`), never `om_portal`, so `REVOKE ALL FROM PUBLIC, om_portal` matches `0024`!).
4. **Update `public.get_org_shop_rollup_metrics(...)` (from `0023_multi_location_and_transfers.sql`):**
   - Fix the `988.9%` / `1,029.2%` Tech Efficiency bug at the SQL rollup source:
     - In `line_stats`, compute `completed_line_flagged_hundredths` ONLY for labor on `j.work_status = 'COMPLETED'` AND `ro.lane_status IN ('IN_BAY', 'QC_ROAD_TEST', 'READY_PICKUP', 'INVOICED', 'CLOSED')` (never unworked `INTAKE`/`INSPECTION`/`AWAITING_AUTH` estimates!).
     - In the final `SELECT`, set `tech_flagged_hundredths` to `CASE WHEN COALESCE(ts.punch_flagged_hundredths, 0) > 0 THEN ts.punch_flagged_hundredths WHEN COALESCE(ts.tech_clocked_minutes, 0) > 0 THEN COALESCE(ls.completed_line_flagged_hundredths, 0) ELSE 0 END`. Thus `Petaluma Branch` (`0` clocked mins) stays `0`, and Shop A only counts completed/flagged work against clocked time.

### 3.2 Drizzle Schema & Seed Fixes (`packages/db/src/schema.ts`, `packages/db/src/seed.ts`)

- **`packages/db/src/schema.ts`:** Add `kioskWalkaroundPhotos` table export and `0025` migration parity.
- **`packages/db/src/seed.ts` (`0` diff lines inside `seedTwoShops()`!):**
  In `seedGenuineMotorsDemoExtras` (and `seedV120FleetDemo` / `seedV123MultiShopDemo`):
  1. **RO #1001 Diagram vs DVI Alignment:** Change `measurementsPayload.brakes` at lines `1306-1311` from `fl_mm: 8, fr_mm: 8, rl_mm: 3, rr_mm: 3` to `fl_mm: 2, fr_mm: 2, rl_mm: 5, rr_mm: 5` so `VehicleHealthVisualCard` matches the `URGENT: 2mm LF / 2mm RF` `Front Brake Pads & Coated Rotors` inspection item.
  2. **RO #1001 DVI Photo:** Idempotently seed 1 `UPLOADED` raster PNG `inspection_media` row (`needs_advisor_review = false`) attached to RO #1001's `Front Brake Pads & Coated Rotors` `inspection_items` row (storing a minimal valid 1x1 or realistic brake-pad PNG file/blob via the existing media storage helper or inline seeded media record) so `/approve` renders `>= 1` real `<img>` photo.
  3. **RO #1001 CA Tax Sync:** Idempotently update `ro_revisions` for `seed.fiftyLineRoId` (`WHERE ro_id = $1 AND tax_cents = 0`) using Shop A's `9.25%` Novato CA tax on the `$2,225.00` taxable parts (`tax_cents = 20581`, `grand_total_cents = 798081`). *(Check: zero existing tests assert `777500` on `fiftyLineRoId`.)*
  4. **Fix `3.7 qt qt` Duplicate Unit (`packages/db/src/seed.ts` lines 2142 & 2178 + `packages/db/src/data/us-vehicle-specs.ts`):** Store numeric `'3.7'` (without `' qt'`) or normalize in UI/API; clean `'3.7 qt'` in `seed.ts` lines 2142/2178 (and check `us-vehicle-specs.ts`) to `'3.7'`.
  5. **Realistic Tech Timecard & Efficiency Seed:** In `seedGenuineMotorsDemoExtras`, ensure `techAId` has matching `SHIFT_CLOCK` + `FLAT_RATE_FLAG` entries totaling `~9.00h` flagged vs `8.67h` clocked (`~103.8%` efficiency instead of `988.9%`), and ensure `RO #1104` (if missing vehicle YMM from any demo extra) has a valid `year`/`make`/`model` vehicle attached.
  6. **Elena Vance Payment Terms:** Ensure `Elena Vance` (`RETAIL`) has `payment_terms_days = 0, net_terms_days = 0`.
  7. **Fix `RO #1102` Snapshot Tax Consistency (`seedV120FleetDemo`):** Ensure `ro_revisions` on `RO #1102` matches Shop A's `9.25%` CA parts tax (`tax_cents = 4856`, `grand_total_cents = 118356`) so `52500 + 56000 + 5000 + 4856 = 118356` (`$1,183.56`) consistently across DB snapshot and live calculation.

### 3.3 Shared Contracts (`packages/contracts/src/`)

1. **`packages/contracts/src/display-labels.ts` (New, re-exported in `index.ts`):**
   Single shared plain-English mapper & formatters used by API print/export helpers and ALL Web UI surfaces:
   - `LINE_TYPE_LABELS`: `PART -> "Part"`, `REPAIR_LABOR -> "Labor"`, `DIAGNOSTIC_LABOR -> "Diagnostic Labor"`, `SUBLET -> "Sublet Service"`, `SHOP_SUPPLY -> "Shop Supplies"`, `HAZMAT_FEE -> "Environmental Disposal"`, `CORE_DEPOSIT -> "Core Deposit"`, `DISCOUNT -> "Discount"`.
   - `OLD_PARTS_PREF_LABELS`: `NOT_REQUESTED -> "Shop Disposal (Standard)"`, `RETURN_REQUESTED -> "Save Old Parts for Pickup"`, `WAIVED -> "Customer Waived Return"`, `EXEMPT_CORE_OR_WARRANTY -> "Core / Warranty Exchange (Required by Manufacturer)"`.
   - `RECEIVE_OUTCOME_LABELS`: `EXACT -> "Received Complete"`, `SHORT_SHIP -> "Short-Shipped"`, `BACKORDER -> "Backordered"`, `DAMAGED_RMA -> "Damaged (Return)"`.
   - `CORE_VENDOR_STATUS_LABELS`: `PENDING_REMOVAL -> "Needs Removal"`, `IN_CORE_BIN -> "In Core Bin"`, `AWAITING_PICKUP -> "Ready for Driver Pickup"`, `SHIPPED_TO_VENDOR -> "Returned to Supplier"`, `CREDIT_PENDING -> "Waiting on Credit"`, `CREDITED -> "Credit Received"`.
   - `WARRANTY_CLAIM_STATUS_LABELS` / `AUTH_CHANNEL_LABELS` / `REVISION_TYPE_LABELS` / `JOB_TIER_LABELS`: `INITIAL_ESTIMATE -> "Initial Estimate"`, `SUPPLEMENT -> "Additional Work"`, `IN_PERSON_SIGN -> "Signed in Person"`, `SMS_PORTAL -> "Approved via Text Link"`, `SINGLE -> "Standard"`, `WARRANTY_ESC -> "Extended Warranty"`.
   - `formatUsPhoneDisplay(raw)`: `"+14153820368"` or `"415-555-8899"` -> `"(415) 382-0368"`.
   - `normalizeUsPhoneToE164(raw)`: `"415-555-8899"` / `"(415) 555-8899"` / `"14155558899"` -> `"+14155558899"` (or `null` if invalid/empty).
   - `formatPoPatternExample(regex, fallback)`: translates `^NBF-PO-[0-9]{4}-[0-9]{2,}$` -> `"e.g., NBF-PO-2026-01"` (never prints regex syntax to users!).
   - `translateDtcPlainEnglish(code, fallbackDesc)`: curated plain-English consumer explanations + drivability guidance for common DTCs (`P0420`, `P0171`, `P0300`, `P0301`-`P0308`, `P0442`, `P0455`, `C0035`, `U0100`, etc.) with safe generic fallback.
2. **Schema Updates:**
   - `packages/contracts/src/v114.ts`: Add `is_generic_sop: z.boolean().optional()` and `torque_verified_for_vehicle: z.boolean().optional()` on `RepairProcedureDtoSchema` (plus `torque_safety_warning: z.string().nullable().optional()`).
   - `packages/contracts/src/v120.ts`: Add optional `active_ro: z.object({ id: UuidSchema, ro_number: z.number().int().positive(), lane_status: z.string(), status_label: z.string() }).nullable().optional()` to `FleetPortalVehicleDTOSchema`; add itemized invoice detail schema `FleetPortalInvoiceDetailDtoSchema` (`invoice`, `ro`, `vehicle`, `lines`, `payments`).
   - `packages/contracts/src/v122.ts`: Export `PublicKioskPhotoUploadResponseSchema` (`photo_id`, `url_or_key`, `mime_type`, `byte_size`).
   - `packages/contracts/src/v125.ts` (New, re-exported in `index.ts`):
     - `ShiftClockBodySchema` / `ShiftBreakBodySchema` / `TechShiftStateDtoSchema` (active shift entry, active break entry, today/week summary, pending week estimated gross).
     - `CustomerApprovalPreviewDtoSchema` (magic link URL, SMS preview text, recipient phone/email, line-item total, tax).

### 3.4 Pure Finance Additions (`packages/finance/`)

- **`packages/finance/src/rounding.ts` (or `v125.ts` exported from `index.ts`):**
  - `parseCurrencyInputToCents(raw: string): bigint | null`: strips `$`, commas, and whitespace; parses up to 2 decimal places purely via string integer math (`"45.00"` / `"$45.00"` / `"$1,234.5"` -> `4500n` / `123450n`), **never** using IEEE-754 `parseFloat` and never returning `0.450000` when `$` is typed!
- **`packages/finance/src/payroll.ts` & `enterprise.ts`:**
  - Add `evaluateTechEfficiencyStatus({ flaggedHundredths, clockedMinutes, minClockMinutes = 60n })`: returns `{ efficiencyBps, clockedIncomplete: boolean, anomalyFlagged: boolean }`. When `clockedMinutes === 0n` or `flaggedHundredths === 0n` or (`clockedMinutes < minClockMinutes && efficiencyBps > 30_000n`), sets `clockedIncomplete: true` so UI displays `"Clocked hrs incomplete"` instead of `"1029.2%"`.

---

## 4. Stage 2B Plan — Backend API (`api-builder`: `apps/api/**`)

All changes stay strictly inside `apps/api/**`:

1. **Technician Shift Clock-In, Breaks, Pending Week Pay & RBAC (`apps/api/src/routes/bay-timecard.ts`, `payroll.ts`):**
   - Add `POST /v1/tech/shift/clock-in` (`SHIFT_CLOCK`), `POST /v1/tech/shift/clock-out` (closes open `SHIFT_CLOCK`, plus any open `JOB_WORK` or break entry atomically in the same transaction, computing `clocked_minutes`), `POST /v1/tech/shift/break-start` (`REST_BREAK | MEAL_BREAK | NON_PRODUCTIVE_BREAK`, auto-pauses active `JOB_WORK`), and `POST /v1/tech/shift/break-end` (closes active break).
   - Extend `GET /v1/tech/timecard` to return `active_shift`, `active_break`, `current_week_pending` (`clocked_minutes`, `flagged_hours`, `rest_break_minutes`, `unpaid_meal_minutes`, `estimated_gross_cents` computed via `@openmechanic/finance` against the tech's active `employee_pay_plans` row), and plain-English `payroll_notice`.
   - Ensure `GET /v1/payroll/my-stubs` also includes a `pending_current_week` summary object so `My Pay Stubs` never looks dead/empty on Day 1.
   - Add `TECH` role guards on Counter-only admin endpoints if any were open (verify `parts`, `customers`, `settings`, `import`, `golive`, `enterprise`, `reports` return `403` for `TECH`, while keeping `GET /v1/repair-info/*`, `GET /v1/bay/*`, `GET/POST /v1/tech/*`, `GET /v1/dvi/*`, `POST /v1/obd/*`, and `POST /v1/vehicle-specs*` accessible to `TECH`).

2. **Repair Info Torque Safety Gate & DTC Lookup Fix (`apps/api/src/routes/repair-info.ts`):**
   - **Critical Torque Safety Gate:** In `GET /v1/repair-info/procedures` and `GET /v1/repair-info/procedures/:id`:
     - Compute `is_generic_sop = (row.make === null && row.model === null)` and `torque_verified_for_vehicle = !is_generic_sop` (and also check if query `make`/`model` indicates HD/commercial like `Transit 350`, `2500HD`, `3500`, `F-250`, `F-350`, `Sprinter`, `Ram 2500`).
     - When `is_generic_sop === true` AND the caller supplied a vehicle (`make`/`model`), **redact/replace unverified passenger-car `torque_specs_jsonb` numeric values** OR explicitly attach `torque_safety_warning: "Generic SOP Template — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening"` and set `spec_ft_lb: null, spec_nm: null, note: "Verify OEM spec (typical HD 8-lug trucks require 140–200+ ft-lb)"` on generic wheel-lug/caliper rows when HD/commercial or unverified! Never present `100 ft-lb` as verified spec for `2023 Ford Transit 350 HD` or `2022 Chevrolet Silverado 2500HD`.
   - **DTC Lookup Fallback (`GET /v1/repair-info/dtc-trees`):**
     - Already uses `(make IS NULL OR lower(make) = $x)`, **Wait**: why did `2023 Ford Transit 350 HD` + `P0420` show `0` trees in Ray's audit? Check `repair-info/page.tsx`! Either the frontend filtered client-side by `make`/`model` OR sent `model=Transit 350 HD` to `dtc-trees` / `confirmed-fixes`! Fix BOTH:
       - In `GET /v1/repair-info/dtc-trees`, always include generic (`make IS NULL`) trees matching `dtc_code`/`q`, and return `{ items, exact_vehicle_matches, generic_matches }` cleanly!
       - In `GET /v1/repair-info/confirmed-fixes`, when vehicle-specific `make`+`model` returns `0` rows for a `dtc_code`, fall back to `dtc_code` matches across other vehicles tagged `cross_vehicle_reference: true` so Ray isn't greeted by an empty `0` wall.

3. **Portal `/approve`, `/book`, `/kiosk` API Fixes (`apps/api/src/routes/portal.ts`, `booking.ts`, `kiosk-loaners-shuttle.ts`):**
   - **`GET /v1/portal/:token` (`portal.ts`):**
     - Reconcile `measurements.brakes` with `dvi_items` on the fly if `measurements` has stale `fl_mm` / `fr_mm` while a `Front Brake` DVI item specifies `2mm` (`URGENT`), ensuring **single-source-of-truth** (diagram can never show `8 mm Good` above `2 mm URGENT`!).
     - Compute `est_tax_cents` dynamically from Shop A's default `tax_jurisdiction_profiles` when `revision.tax_cents === 0` and taxable parts exist, so California `$2,225.00` parts never show `$0.00` tax.
     - Attach `plain_summary` / `drivability_note` on each `dtc` using `translateDtcPlainEnglish`, and humanize `old_parts_return_pref` display text while keeping raw enum fields for contract compatibility.
   - **Public Kiosk Photo Upload (`apps/api/src/routes/kiosk-loaners-shuttle.ts`):**
     - Add `POST /v1/public/kiosk/:slug/photos` (rate-limited, `bodyLimit: 2_500_000`, validates PNG/JPEG/WEBP magic bytes, stores into `kiosk_walkaround_photos`, returns `{ photo_id, url_or_key: '/api/v1/public/kiosk/' + slug + '/photos/' + photoId, mime_type, byte_size }`) + `GET /v1/public/kiosk/:slug/photos/:photoId` (serves image bytes with `Cache-Control: private, max-age=3600`, `X-Content-Type-Options: nosniff`).
     - Normalize `customer_phone` on kiosk and booking submissions with `normalizeUsPhoneToE164`.
   - **Public Booking (`apps/api/src/routes/booking.ts`):**
     - Normalize `phone_e164` cleanly (`415-555-2211` -> `+14155552211`) and include `open_slot_count` / clean formatted `business_hours` metadata.

4. **Fleet Portal (`apps/api/src/routes/fleet-portal.ts`):**
   - Include `active_ro` on every vehicle in the public `GET /v1/public/fleet/:token` snapshot (it is already queried in `loadFleetVehiclesWithPm` lines `790-852` for staff — expose `active_ro` cleanly in the public snapshot DTO too!).
   - Sort `vehicles` with `OVERDUE` PM and `EXPIRED`/`EXPIRING_30D` DOT ahead of `DUE_SOON` / `COMPLIANT`.
   - Add `GET /v1/public/fleet/:token/invoices/:invoiceId` (scoped strictly to `customer_id` + `shop_id` of the valid token, requiring `can_view_statements = true`) returning itemized parts, labor, shop supplies, tax, and payment history so Gary/AP can click `INV #1001` for an itemized view/print.
   - Ensure `po_format_hint` returns a plain example (`"e.g., NBF-PO-2026-01"`) alongside `po_regex_pattern` (for internal validation), and change PO validation error messages from raw regex (`does not match required pattern ^NBF-PO-...`) to plain English (`"PO # must look like NBF-PO-2026-01"`).

5. **Reports, Enterprise, Customers, Intake, Dispatch, Inbox & Parts Cores (`apps/api/src/routes/reports.ts`, `enterprise.ts`, `crm.ts`, `intake.ts`, `repair-orders.ts`, `parts.ts`, `schedule-comms.ts`):**
   - **Dispatch (`repair-orders.ts` `GET /v1/dispatch`):** Include `open_wip_cents` (`BigInt` sum of non-declined active WIP lanes), `pending_kiosk_dropoffs_count` (count of `kiosk_dropoffs` with `status IN ('WAITING_KEYS', 'CHECKED_IN')`), and `pending_kiosk_dropoffs` preview list so night-drop keys surface right on Dispatch!
   - **RO Approval Preview (`repair-orders.ts`):** Add `GET /v1/repair-orders/:id/approval-preview` (or include `active_portal_path` on `GET /v1/repair-orders/:id` for any existing `SENT` revision's valid `approval_tokens` row? Wait — `approval_tokens` stores `token_hash` only, so add a `POST /v1/repair-orders/:id/reissue-approval-link` or store/display a fresh magic link cleanly, AND return customer-safe preview totals + SMS text before issuing!).
   - **Customer Phone Normalization (`intake.ts` & `crm.ts`):** Normalize `phone_e164` on `POST /v1/customers` and `PATCH /v1/customers/:id` using `normalizeUsPhoneToE164` (`415-555-8899` -> `+14155558899`). Reject clearly if non-empty and unparseable.
   - **Reports & Enterprise Tech Efficiency + Revenue Separation (`reports.ts` & `enterprise.ts`):**
     - In `reports.ts` `computePayrollReport`, stop falling back to all open-estimate `line_items.flagged_hours`; count `FLAT_RATE_FLAG` / `FLAG_ADJUSTMENT` or `COMPLETED` jobs with clocked work, and return `clocked_incomplete: boolean`.
     - In `reports.ts` `GET /v1/reports/kpi`, separate `invoiced_revenue_cents` (`closed_invoice_count` finalized revenue) from `open_wip_cents` and `estimated_pipeline_cents` (`total_revenue_cents`), so the UI never labels open estimates as "Revenue" next to closed invoices.
     - In `reports.ts` `GET /v1/reports/ar-aging`, include `is_overdue: daysPastDue > 0 || (row.payment_terms_days === 0 && daysPastDue >= 1)`, `net_terms_days`, and sort most-overdue first (`Elena Vance` `1-30d` `Due on Receipt` -> `is_overdue: true`).
     - In `crm.ts` `GET /v1/customers/:id/statement` line `821`, change `customer.net_terms_days ?? customer.payment_terms_days ?? 30` to `customer.customer_type === 'FLEET' || customer.is_fleet ? (customer.net_terms_days ?? customer.payment_terms_days ?? 30) : (customer.payment_terms_days ?? customer.net_terms_days ?? 0)` so retail customers like Elena Vance consistently show `Due on Receipt` (`0` days)!
   - **Parts Cores Unification (`parts.ts`):** Update `GET /v1/parts/core-returns` to return unified rows from `parts_core_returns` + `core_returns` (deduped by `ro_line_item_id`) so `Parts -> Cores & Returns` matches `Warranty, Cores & Sublets` (`3` open cores, `$202.00`).
   - **SMS Inbox Unread Count Unification (`schedule-comms.ts`):** Ensure `GET /v1/comms/inbox` uses the same customer-thread unread logic as `GET /v1/inbox/threads`, and publish `ctx.events.publish(session.shopId, 'inbox.updated', ...)` inside `POST /v1/inbox/threads/:customerId/read` and `sendMessage` so `CounterShell`'s unread badge updates instantaneously.

---

## 5. Stage 2B Plan — Counter & Login UI (`counter-ui-builder`)

Exclusive file scope: `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/web/src/app/page.tsx`, `apps/web/src/lib/**`, `apps/web/src/components/ui/**`, `apps/web/src/app/globals.css`.

### 5.1 Shared UI Primitives & Global Plain-English Polish (`components/ui/`, `globals.css`, `lib/`)
1. **Bifocal Typography Floor (`globals.css`, `CounterShell.tsx`, `reports/page.tsx`, `GoLiveHubClient.tsx`, `EnterpriseHubClient.tsx`, `payroll/page.tsx`):**
   - Raise operational UI labels, nav links, table cells, and KPI captions from `10–12px` (`text-[10px]`, `text-[11px]`, `text-xs`) to **`13px–14px` minimum** (`text-[13px]` / `text-sm`), keeping `12px` (`text-xs`) strictly as the absolute floor for secondary metadata pills (`0` elements `< 12px` in operational counter views; `13–14px` for all nav/table/card copy).
2. **Fix Axe `label-content-name-mismatch` (`ThemeToggle.tsx`, `CounterShell.tsx`):**
   - In `ThemeToggle.tsx`: ensure `aria-label` starts with the visible text (`Daylight — switch theme` / `Under-Lift — switch theme`) or omit `aria-label` when visible text is rendered and use `aria-label` only on icon-only mobile mode.
   - In `CounterShell.tsx`: update `cmd-palette-trigger` `aria-label` to match the visible label (`${uiMode === 'simple' ? 'Quick Search' : 'Actions'} (${shortcuts.paletteLabel})`).
3. **Fix `Input.tsx` Mobile Font Size (`>= 16px`) & Smart `CurrencyInput` (`Input.tsx` / new `CurrencyInput.tsx`):**
   - In `Input.tsx` line `64`: change `text-sm` to `text-base md:text-sm` so mobile (`<= 768px`) inputs ALWAYS compute to `>= 16px` (stopping iOS Safari auto-zoom on `/book`, `/kiosk`, `/bay`, `/counter`).
   - Add `CurrencyInput` (or `type="text" inputMode="decimal"` helper in `RoLineItemGrid.tsx`, `parts/page.tsx`, `warranties/`): selects all text on focus, strips `$`, `,`, and spaces on change/blur, never pre-pads `0.00` behind the cursor so typing `$45.00` stores **`45.00`** (`4500` cents), never `0.450000`!
4. **Fix `ModalSheet.tsx` Backdrop Over Tall Sidebars:**
   - Render `ModalSheet` via `ReactDOM.createPortal(..., document.body)` (safe client mount guard) AND give `CounterShell`'s desktop `<aside>` `lg:h-dvh lg:sticky lg:top-0` so modal backdrops ALWAYS cover 100% of the viewport and entire sidebar.
5. **Fix `VehicleHealthVisualCard.tsx` Font Sizes & Labels:**
   - Bump `8px`–`11px` wheel/SVG labels (`FRONT`, `FL`, `FR`, `RL`, `RR`, `Tread / PSI`) to `>= 13px` (`12px` minimum inside compact SVG wheel badges) and show clear `Good` / `Check Soon` / `Needs Brake Service Now` labels.

### 5.2 Pre-Login Landing Page (`apps/web/src/app/page.tsx`)
- **Hide Staff Nav Clutter Pre-Login:** When `session === null`, hide the logged-in counter module links (`Schedule`, `CRM`, `Parts`, `Reports`, `Bay`, `Import`, `Settings`) from `AppTopBar` so Frank isn't confused about whether he is already signed in (`AppTopBar.tsx`: pass `hideModuleNavWhenLoggedOut` or show only `Sign In` / `Book Service Online` when `!user`).
- **Scrub Developer Copy from All 6 Feature Cards:** Replace `"offline IndexedDB DVI photo outbox"`, `"single-active-job timer mutex"`, `"Idempotent PO submission"`, `"48–60px touch targets"`, `"BAR revision locks"`, and `"Caddy 2 in deploy/compose.yaml"` with plain-English shop benefits (*"Works even if shop Wi-Fi drops"*, *"1-tap job & shift timers"*, *"Prevents double-ordered parts"*, *"Glove-friendly bay buttons"*, *"Clean customer estimate approvals"*).

### 5.3 `CounterShell.tsx`: Real `Simple` vs `Pro` Mode + `TECH` Route Guard
1. **`Simple` Mode (~8 Core Links Above the `1280×800` Fold):**
   - At `min-h-[40px]` and `text-[13px]`/`text-sm`, display **9 core links** (no scroll needed at `1280×800`):
     1. `Cars in Shop` (`/counter`)
     2. `Appointments` (`/counter/schedule`)
     3. `Customers & Fleet` (`/counter/customers` — with `Fleet Accounts` quick pill inside or sub-tab, plus `nav-fleet` inside `More Shop Tools` if kept)
     4. `Parts & Cores` (`/counter/parts`)
     5. `SMS Inbox` (`/counter/inbox`, `data-testid="nav-inbox"`, synced `data-testid="nav-inbox-unread-badge"`)
     6. `Payroll` (`/counter/payroll`, `data-testid="nav-payroll"`)
     7. `Money & Reports` (`/counter/reports`)
     8. `Multi-Location` (`/counter/enterprise`, `data-testid="nav-enterprise"` — Owner/Manager/Bookkeeper/Parts only)
     9. `Shop Settings` (`/counter/settings`)
   - Put secondary tools (`Hours & Staff` `nav-scheduler`, `Kiosk, Loaners & Shuttle` `nav-loaners`, `Warranty, Cores & Sublets` `nav-warranties`, `Inventory & Tires` `nav-inventory`, `Repair Info` `nav-repair-info`, `Follow-Up Calls`, `Specials & Campaigns` `nav-campaigns`, `Data Hub` `nav-data-hub`, `Go-Live Readiness` `nav-golive`, `Import Old Data`, `Setup Wizard` `nav-onboarding`, `+ Add Shop`) inside a collapsible **`More Shop Tools`** accordion (`data-testid="sidebar-more-tools-toggle"`), collapsed by default in `Simple` mode (auto-expanded if the current `pathname` is one of those routes) and **all expanded** in `Pro` mode!
   - Bottom `Switch To`: `Mechanic Bay Mode` (`/bay`) + **`Backups & Exports`** (1-click link to `/counter/settings?tab=backups` or unified menu using plain labels: `"Accounting Spreadsheet (.csv)"`, `"QuickBooks Desktop (.iif)"`, `"Full Shop Backup File"` — remove `JSON` badge jargon).
   - Footer: Remove `"Zero Seat Taxes"` and hide keyboard shortcut hints in `Simple` mode; show shortcuts only in `Pro` mode.
2. **`TECH` Role Route Guard (`CounterShell.tsx` + `(counter)/layout.tsx`):**
   - If `session.activeShop.role_code === 'TECH'` visits any `/counter/*` route OTHER than `/counter/repair-info` (which shows a prominent 1-tap `← Back to Bay` bar for techs), hide the counter sidebar and render an inline **`Access Restricted — Technician Bay Role`** card (`data-testid="counter-tech-forbidden"`) with a primary `Return to Bay Workbench` button linking to `/bay`!

### 5.4 Dispatch, Intake, RO Builder & Approval Flow
1. **Dispatch Board (`/counter/page.tsx`):**
   - **Open WIP `$` Front-and-Center:** Add **`Open WIP on Floor: $XX,XXX.XX`** KPI card right beside `Cars in Shop`.
   - **Single Check-In CTA:** Keep only the sidebar `+ Check In Car` CTA (and remove `+ + Check In a Car` double-plus typo + duplicate top-right button).
   - **Night-Drop Waiting Keys Chip:** Display **`Night-Drop Keys Waiting (N)`** chip at top linking to `/counter/loaners?tab=kiosk` whenever `pending_kiosk_dropoffs_count > 0`.
   - **Calm Status & View Persistence:** Replace `"SSE Live"` with green dot + **`Live`**; move `Service Advisor Checklist` into `Setup Wizard` (keep compact dismissible link only); persist `Kanban | Table` choice in `localStorage` (`om_dispatch_view_mode`) and allow horizontal scroll indicator on Kanban.
2. **Walk-In Check-In (`/counter/intake/page.tsx`):**
   - **Blank Customer Default:** Remove lines `119-121` (`setSelectedCustomerId(res.customers[0].id)`). Default `<Select>` to `""` with placeholder option `"-- Choose or Create Customer --"` so walk-ins are never billed to customer #1!
   - **Auto-Format & Normalize Phone:** Format visually as `(415) 555-8899` and normalize to `+14155558899` via `normalizeUsPhoneToE164` before `POST /api/v1/customers`.
   - **Plain-English Plate Lookup Copy:** Replace `"No live Plate-to-VIN provider connected yet (HTTP 428). Configure a BYO vendor key in Settings or preview with deterministic Sandbox data."` with `"Plate lookup isn't connected yet — enter VIN or Year/Make/Model below (or set it up in Settings)."`
3. **RO Builder (`/counter/ro/[id]/page.tsx`, `RoLineItemGrid.tsx`, `RoBarLockBanner.tsx`, `RoGpStrip.tsx`, `RoModals.tsx`, `VehicleQuickSpecsCard.tsx`, `print/page.tsx`):**
   - **Fix `Cost $` / `Price $` / `Core $` Currency Bug:** Replace `type="number"` + `0.00` in `RoLineItemGrid.tsx` (`Add Line` + inline cell editor) with select-all-on-focus text currency inputs parsed via `parseCurrencyInputToCents` (`$45.00` -> `4500` cents, never `0.450000`).
   - **Single Approval Button + Preview Modal:** Remove the duplicate stacked approval button between `ro-guided-next-cta` and `RoBarLockBanner`; clicking `Review & Send Approval` opens a **Preview & Send Approval** modal (`data-testid="z70-approval-preview-modal"`) showing customer name, phone/email, itemized subtotal + tax + grand total, SMS message preview, and `"Send & Copy Link"` button! On `AWAITING_AUTH` (`Sent v1`) ROs, replace the duplicate prompt with **`Copy Approval Link`** & **`Preview as Customer`** buttons (`ApprovalShareModal` / inline action).
   - **Humanize Enums Everywhere:** Use `LINE_TYPE_LABELS`, `OLD_PARTS_PREF_LABELS`, etc. in `RoLineItemGrid` `Type` dropdown & badges, `RoWarrantySubletSummary`, `print/page.tsx` (`Replaced Parts: Shop Disposal (Standard)` instead of `NOT_REQUESTED`, `Labor` instead of `REPAIR_LABOR`), and `parts/page.tsx`.
   - **Privacy-Safe GP Strip in `Simple` Mode (`RoGpStrip.tsx`):** Keep `data-testid="z1-gp-strip"` visible (`stage8-v16.spec.ts` invariant!), but in `Simple` mode hide the GP% numbers behind a `"Show Shop Margins"` toggle button so customers looking over the counter never see `Total GP 85.5%`.
   - **Hide Marketplace Attribution Fee in `Simple` Mode & Fix `17:00:00` / `3.7 qt qt`:** Format `"Cutoff 5:00 PM"`, hide `Attr. fee: $3.95 (2.5%)` in `Simple` mode, and strip duplicate `qt` in `VehicleQuickSpecsCard.tsx` (`String(spec.oil_capacity_quarts).replace(/\s*qt$/i, '') + ' qt'`).

### 5.5 Consolidated SMS, Cores, Backups, Reports, Multi-Shop & Repair Info
1. **Unified SMS Inbox (`/counter/schedule/page.tsx` & `/counter/inbox/page.tsx`):** Remove the duplicate `Advisor Comms Inbox` panel from `/counter/schedule` and replace it with a compact **"Open SMS Inbox (N Unread)"** header action linking to `/counter/inbox` so counts (`2` vs `1`) never disagree.
2. **Unified Cores & PO RO Picker (`/counter/parts/page.tsx` & `/counter/warranties/`):** Sync `Parts -> Cores & Returns` with `GET /v1/parts/core-returns` unified rows (`3` open cores / `$202.00`), replace `"Optional RO ID (UUID)"` with an RO `#` / customer search dropdown, humanize `EXACT`/`SHORT_SHIP`/`BACKORDER`/`DAMAGED_RMA`, and strip backticked ``(`WARRANTY_ESC`)`` from `WarrantyHubClient.tsx`.
3. **Unified Backups & Support Diagnostics (`/counter/settings/page.tsx`, `/counter/go-live/GoLiveHubClient.tsx`, `/counter/payroll/page.tsx`):**
   - Merge the 3 backup screens into one calm **Shop Backups** section inside `Settings -> Backups` (linked directly from `CounterShell` `"Backups & Exports"`): *"Automatic Daily Backup: Active · Last verified Dec 1 · Download Copy to Computer"*, eliminating `"Snapshot History (0)"` panic when a verified drill exists.
   - Move `0024_*.sql`, `FORCE RLS (6 tables)`, `PostgreSQL 17`, `SHA-256`, `AES-256-GCM`, and raw `subtotal_cents: 24500` out of the main Go-Live & Settings owner cards into a collapsed **"Technical Support Diagnostics"** drawer; display `"System Up to Date"`, `"Shop Data Privacy Lock: Active"`, and `"Subtotal: $245.00"`.
   - Scrub `billed_hours`, `flagged_hours`, `rest_break_minutes`, `unpaid_meal_minutes`, `RFC-4180`, `CA § 226.2`, `Min Realized GP% Gate`, `Recoverable Period Draw` in `payroll/page.tsx`, `PayrollSettingsModal.tsx`, `PayPlanEditorModal.tsx`, and `SelfServiceStubsPanel.tsx` into plain English (*"Hours Clocked"*, *"Flat-Rate Hours Flagged"*, *"Rest & Meal Breaks"*, *"Gusto / ADP / QuickBooks Export"*, *"CA Piece-Rate Break Pay: On"*, *"Minimum Profit % for Bonus"*).
4. **Honest Reports, A/R & Multi-Location (`reports/page.tsx`, `customers/[id]/statement/page.tsx`, `EnterpriseHubClient.tsx`):**
   - Separate **`Closed Invoiced Revenue ($3,286.69)`** from **`Open Estimates / WIP ($16,622.00)`** (`reports/page.tsx` — never label open estimates as `"Rev $21,937.00"`).
   - When `clocked_incomplete` is true or `tech_efficiency_percent > 300`, show **`"Clocked hrs incomplete"`** with tooltip instead of `988.9%` / `1,029.2%`.
   - Add a prominent **"Who Owes Me Money (Unpaid Invoices / A/R)"** summary card near the top of `Money & Reports`, flag overdue invoices (`Elena Vance`, `Due on Receipt`, `1–30d`) with a red **`OVERDUE`** badge, replace `"Strict FIFO order"` with `"Apply to oldest open invoices first"`, and ensure `Elena Vance` shows `Due on Receipt` on both Reports and Statement.
   - In `EnterpriseHubClient.tsx`, spell out `Avg Ticket`, `Parts Margin %`, `Effective Labor Rate ($/hr)`, `Gross Profit %` (with acronym subtitles only in `Pro` mode), and highlight **`Petaluma Branch 9.8% Parts GP%`** in **red/amber alert badge** (`Low Margin Alert`).
5. **Repair Info Safety Banner & `>= 44px` Controls (`/counter/repair-info/page.tsx`):**
   - Add prominent amber safety banner (`data-testid="z70-torque-safety-banner"`): **"Generic Shop Reference — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening"** whenever `is_generic_sop` is true or specs are unverified for the active vehicle (`Transit 350 HD`, `Silverado 2500HD`).
   - Add a **`← Back to Bay Workbench`** bar at top when logged in as `TECH`.
   - Remove `(Z57)`, `(Z58)`, `(Z59)`, `LIVE (428 BYO Gate)`, and `Hydrate Repair Data` -> rename to `Load Shop Repair Library`.
   - Bump all `28–36px` tabs/buttons (`Simple`, `Pro`, `Wiring Diagrams`, `Repair Procedures & Torque`, `DTC Trees`, `Test Passed`, `Test Failed`, `Add to RO Estimate`) and `40px` inputs to **`min-h-[44px]`** (target `48px`), raise `11px` schematic/pinout text to `>= 13px`, and show both vehicle-specific and universal DTC trees cleanly when a vehicle is selected.

---

## 6. Stage 2B Plan — Bay, Customer Portal, Kiosk & Fleet UI (`bay-portal-ui-builder`)

Exclusive file scope: `apps/web/src/components/bay/**`, `apps/web/src/app/(bay)/**`, `apps/web/src/components/portal/**`, `apps/web/src/app/(portal)/**`, `apps/web/src/app/(fleet-portal)/**`.

### 6.1 Mechanic Bay Workbench, Timecard & Pay Stubs (`/bay/**`)
1. **Shift Clock-In & Break Bar (`BayWorkbench.tsx`):**
   - Add a top-level **`Shift Clock-In / Break`** control (`min-h-[48px]` buttons, `data-testid="bay-shift-clock-in-btn"`, `bay-shift-clock-out-btn`, `bay-shift-rest-break-btn`, `bay-shift-meal-break-btn`) visible even when no job timer is running, wired to `POST /v1/tech/shift/*`.
   - Replace `(single-active-job mutex)` with plain English: *"Tap Start Job on one car at a time."*
   - Fix `344px` header shop name truncation (`"Genu..."`) by letting shop name wrap or allocating clean flex space (`min-w-0` + compact `ThemeToggle` icon on `< 400px`).
   - **Above-the-Fold Queue on `344×740`:** Make `BayOnboardingBanner` compact/collapsed on `< 480px` (`Bay Setup: 40% · Open`), collapse secondary tabs into a compact scrollable bar, and add a **`My Active Bay`** filter pill at the top so Ray's assigned vehicle card (`Bay 3 · RO #1102`) appears **above the fold** on `344×740`!
   - Remove `11px` `"Rest 0m · Meal 0m"` text -> `>= 13px` (`text-[13px]`).
2. **Bay Pay Stubs (`BayMyStubsModal.tsx` & timecard view):**
   - Display **This Week's Pending Hours & Estimated Gross** above archived locked stubs so Ray sees his live progress (`Clocked Hours`, `Flat-Rate Hours Flagged`, `Rest & Meal Breaks`, `Est. Pay`) without raw SQL names (`billed_hours`, `flagged_hours`, `rest_break_minutes`).
3. **DVI Builder `344px` & `>= 44px` Fix (`DviBuilder.tsx`):**
   - **Sticky Footer Clip Fix:** Change `Prev Item` and `Next Unchecked (N)` buttons at lines `1782-1818` to `flex-1 min-w-0` with compact mobile label (`Prev` / `Next (${uncheckedItems.length})`) so `Next` NEVER clips `51px` off the right edge of `344×740`.
   - **Header Fold Fix (`344px`):** Collapse category filter pills behind a `"Filter Category (All)"` dropdown/chip on `< 480px` so **`PASS` / `MONITOR` / `URGENT`** buttons appear above the fold on `344×740`.
   - **`>= 44px` Touch Targets (`53` violations -> `0`):** Bump all measurement/DTC `<input>`s from `40px` to `min-h-[48px]`, `Add Quick Specs` from `32px` to `min-h-[44px]`, and BYO repair links from `28px` to `min-h-[44px]`, and replace `11px` `"Repair Data:"` label with `>= 13px`.
   - **Context-Aware Quick-Tap Presets:** Show brake pad `mm` chips ONLY on brake items, tire `32nds` chips ONLY on tire items, and battery voltage chips ONLY on battery items.
4. **Live OBD-II Scanner Modal (`ObdLiveScannerModal.tsx`):**
   - **Transport Grid (`344px`):** Switch `2. SELECT OBD-II TRANSPORT` from `grid-cols-2` (`136px` cells) to **`grid-cols-1 sm:grid-cols-2`** so `Raw ELM327 Hex Import` (renamed to `Import Scan File / Hex`) and `Android Bluetooth SPP` never overflow button borders (`min-h-[48px]`, `whitespace-normal text-left`).
   - **Plain Copy & Sticky Footer Clearance:** Rename `Deterministic SAE J1979 Simulator Scenario` to `Practice / Demo Vehicle Scan`, ensure `<select>` has `w-full min-w-0 min-h-[48px]`, and add `pb-24` bottom scroll padding inside the modal body so `Run Demo Scan & Save` is never obscured by the sticky footer.

### 6.2 Customer Approval Portal (`/approve/[token]` — `CustomerPortalClient.tsx`)
1. **Diagram-to-DVI Single Source of Truth:** Ensure `VehicleHealthVisualCard` consumes reconciled `measurements` (never `FL/FR Good (8 mm)` above `URGENT 2mm LF / 2mm RF`).
2. **Surface DVI Inspection Photos (`<img>`):** Render `item.media` thumbnails cleanly inside each `URGENT`/`MONITOR` finding card (`<img>` with tap-to-enlarge preview) and verify `RO #1001` displays its seeded brake pad photo.
3. **Eliminate `$7,775` Pre-Checked Sticker Shock & `$0.00` Tax:**
   - Default only job `#1` (or `AUTHORIZED` / `URGENT`-linked jobs) to `'APPROVED'` when multiple standalone `PENDING` jobs exist (`index > 0 -> 'DECLINED'` until tapped `Approve`).
   - Display real California parts tax (`Est. tax` > `$0.00` on taxable parts).
4. **Plain-English OBD & Compliance Copy + `>= 13px` Typography:**
   - Display plain-English summary & drivability guidance above `P0420`/`P0171` codes (with technical freeze-frame telemetry tucked under a `"Technical Scan Details"` toggle).
   - Replace `"Itemized shop consumables only per 16 CCR 3356."` with `"Shop supplies are itemized (per CA 16 CCR 3356)."`
   - Bump `<= 12px` labels (`VIN`, `BAR ARD #`, `EPA #`, `Signature captured.`, modal checkboxes `20×20px` -> `24×24px` inside `44px` tap labels) so text is `>= 13px` (`12px` minimum only for secondary badges).

### 6.3 Online Booking (`/book/[slug]`) & Night-Drop Kiosk (`/kiosk/[slug]`) & Shared Portal Layout
1. **Context-Aware Shared Portal Header (`(portal)/layout.tsx`):**
   - Derive title by pathname (`usePathname()` in a small portal header client wrapper): `/book/*` -> **`Book Service Online`**, `/kiosk/*` -> **`After-Hours Key Drop`**, `/approve/*` -> **`Digital Estimate & Inspection`**.
   - Format shop phone via `formatUsPhoneDisplay` (`(415) 382-0368`) and display full **Mon–Sun 12-hour hours** (`Mon–Fri: 8:00 AM – 5:00 PM`, `Sat–Sun: Closed`, etc.) instead of `mon: 08:00-17:00 ... thu: 08:00-17:00`.
2. **Online Booking (`apps/web/src/app/(portal)/book/[slug]/page.tsx`):**
   - Pass `touchSize` (or `text-base`) on every `<Input>` so computed `fontSize === 16px` on mobile (zero iOS auto-zoom!).
   - Add **Quick-Pick Service Chips** (`Oil Change`, `Brake Inspection`, `Check Engine Light`, `Tire / Alignment`, `Battery / No-Start`) above the concern input.
   - Replace `3 bays` / `4 bays` with **`Available`**; change mobile phone placeholder from `+15552345678` to `(415) 555-0199`; bump `I plan to wait in the lobby` checkbox to `24×24px` inside a `min-h-[44px]` label; add an accessible inline error summary banner on submit validation.
3. **After-Hours Night-Drop Kiosk (`KioskCheckinClient.tsx`):**
   - **Fix Clipped CTA Button (`390px` & `344px`):** Remove `whitespace-nowrap` on the submit button (`whitespace-normal text-center leading-snug`), shorten copy to **`Complete Drop-Off & Get Key Code`**, and verify `scrollWidth <= clientWidth` at `344×740` and `390×844`.
   - **Native Camera Photo Upload:** Replace `Walkaround Photo Links (0/6)` (`https://...` URL inputs) with a primary **`Take / Upload Walkaround Photo`** button backed by `<input type="file" accept="image/*" capture="environment">` that resizes/uploads via `POST /v1/public/kiosk/:slug/photos` and displays photo thumbnails (keep optional URL toggle collapsed).
   - **Cold-Hands 5-Field Flow:** Keep `Name`, `Phone`, `Vehicle Year/Make/Model or Plate`, `Concern`, and `Diag Limit + Signature` visible; collapse `VIN`, `Color`, `Plate State`, `Odometer`, `Email`, and `Key Drop Locker` inside an `"Optional Vehicle & Locker Details"` accordion.
   - Bump `authAccepted` checkbox to `24×24px` inside a `min-h-[44px]` tap row; rename `NIGHT-DROP QUEUE: 2 Waiting` to `2 Night-Drop Vehicles Logged`; replace `Pre-Authorized Diag Limit` with `Diagnostic Approval Limit`.

### 6.4 Commercial Fleet Manager Portal (`/fleet/[token]` — `FleetManagerPortalClient.tsx`)
1. **Inline Mobile PO Validation & Plain-English Example:**
   - Replace `Matches ^NBF-PO-[0-9]{4}-[0-9]{2,}$` placeholder with **`e.g., NBF-PO-2026-01`** (`formatPoPatternExample`).
   - Store per-RO PO validation error (`poErrorByRevId`) and render it **inline directly beneath the `Fleet PO #` input** (plus `scrollIntoView({ block: 'center', behavior: 'smooth' })` if invalid), never `209px` off-screen at the top!
2. **Fix `DOT Expiring` vs `OK` Contradiction:**
   - On `rule.pm_tier === 'DOT_ANNUAL'` schedule rows, render `FLEET_DOT_STATUS_META[rule.dot_status]` (amber **`DOT Expiring`** / red **`DOT Expired`**) instead of `FLEET_PM_STATUS_META[rule.pm_status]`!
3. **Fix `$50.00` Shop Supplies Breakdown & Strip Enums:**
   - Update estimate summary subtitle to `Parts $525.00 · Labor $560.00 · Shop Supplies $50.00 · Tax $48.56` (so visible math equals **`$1,183.56`**).
   - Replace `Rev v1 (INITIAL_ESTIMATE)` -> `Initial Estimate · v1`, `SINGLE` -> hide or `"Standard"`, and `[PART]` / `[REPAIR_LABOR]` / `[SHOP_SUPPLY]` -> clean labels (`Part`, `Labor`, `Shop Supplies`) via `display-labels.ts`.
   - Clarify `Old Parts Disposition` -> `"Return Old Parts?"` (`"Let shop dispose (standard)"` / `"Save old parts for pickup"`).
4. **Roster `"In Shop"` Badge, Clickable Itemized Invoice, Mobile Buttons & Separate Print Sheets:**
   - Render **`In Shop · RO #1102`** badge on Fleet Roster vehicle cards using `veh.active_ro`, and sort `Overdue` ahead of `Due Soon`.
   - Make `INV #1001` clickable to open a clean itemized Invoice Detail / Print modal fetched from `GET /v1/public/fleet/:token/invoices/:invoiceId`.
   - Wrap `Download CSV Statement` and `Print Statement` cleanly below the heading on `< 640px`, enforce **`min-h-[44px]`** on all 14 interactive mobile controls (`390×844`), and raise `11px` labels to `>= 13px`.
   - **Dedicated Print Stylesheets:** Set a `printScope` state (`'statement' | 'dot_compliance' | 'all'`) before `window.print()`, hiding non-selected sections via `print:hidden` (`no-print`), so `Print Statement` prints ONLY Net-30 account summary + invoices and `Print DOT / PM Compliance Sheet` prints ONLY the fleet roster / PM / DOT compliance table with zero pricing leakage!

---

## 7. Stage 3 Verification & Visual QA Specification (`tests/e2e/stage27-v125.spec.ts`)

### 7.1 Automated Regression & Gate Checks
1. **Unit, Contract, Finance, RLS & API Suites:**
   - `packages/contracts`, `packages/finance` (currency parser `$45.00` -> `4500n`, efficiency incomplete guard, enum label coverage), `packages/db` (`seedTwoShops()` **0 diff lines** verified via `git diff`), `tests/rls/` (`om_portal` `42501` & `22P02`-safe `om_app` on `kiosk_walkaround_photos`), and `apps/api/tests/v125.test.ts` (shift clock-in/out/breaks, pending week pay, repair-info HD torque safety banner, kiosk photo upload/fetch, fleet itemized invoice, E.164 phone normalization, consolidated cores, unified inbox unread).
2. **Existing E2E Suites (`stage1..stage26`):**
   - Full E2E pass, updating only the 7 specs (`stage12`, `stage14`, `stage15`, `stage16`, `stage23`, `stage24`, `stage26`) where a secondary `nav-*` link now resides under `More Shop Tools` in `Simple` mode.
3. **New Comprehensive E2E Suite (`tests/e2e/stage27-v125.spec.ts`):**
   - **Accessibility (`@axe-core/playwright`):** `0` violations in both **Light (`daylight`)** and **Dark (`underlift`)** across `/`, `/counter`, `/counter/intake`, `/counter/ro/[id]`, `/counter/reports`, `/counter/enterprise`, `/counter/repair-info`, `/bay`, `/bay/dvi/[id]`, `/approve/[token]`, `/book/[slug]`, `/kiosk/[slug]`, and `/fleet/[token]`.
   - **Zero Horizontal Overflow (`scrollWidth <= clientWidth`) & Tap-Target / Font Audit:**
     - Sweep `1440×900`, `720×1024`, `390×844`, and `344×740`.
     - Assert **0 tap targets `< 44×44px`** on `/bay`, `/bay/dvi/[id]`, `/counter/repair-info`, and `/fleet/[token]` mobile (`390×844` & `344×740`).
     - Assert **`>= 16px`** input font-size on `/book/[slug]` and `/kiosk/[slug]` mobile, and **`0` text elements `< 12px`** (`>= 13px` on operational nav/tables/labels).
   - **Persona Acceptance Flows:**
     - *Frank:* Login page has zero jargon; `Simple` mode fits above `1280×800` fold (`<= 10` top-level items, `0` sidebar scroll); Dispatch shows `Open WIP on Floor: $`; Reports separates `Closed Invoiced Revenue` from `Open WIP`, flags `Elena Vance` `OVERDUE` with matching `Due on Receipt`, shows realistic Tech Efficiency (never `988.9%`/`1029.2%`), and flags `Petaluma Branch` `9.8%` Parts GP%; `Settings -> Backups` is unified; `ModalSheet` backdrop covers 100% of viewport & sidebar.
     - *Ray:* `Shift Clock-In` / `Rest Break` / `Meal Break` works on `/bay`; assigned vehicle card visible above fold at `344×740`; DVI `Next` footer & OBD 1-col transport fit inside `344×740`; `/counter/repair-info` shows HD torque safety warning for `2023 Ford Transit 350 HD` (no unverified `100 ft-lb`) and keeps `TECH` blocked from `/counter` admin screens.
     - *Linda:* `/counter/intake` defaults customer to blank `""` and normalizes `415-555-8899` -> `+14155558899`; `RO` `Add Line` typing `$45.00` saves `4500` cents (`$45.00`); `Review & Send Approval` modal previews & copies link; `Parts -> Cores` count matches `Warranties`; `Schedule` & `Inbox` unread counts match; `/print` shows humanized labels (`Shop Disposal (Standard)`, `Labor`).
     - *Bob:* `/approve` diagram matches DVI (`2 mm` urgent LF/RF, `>= 1` `<img>` photo), does not pre-check all 5 `$1,555` jobs, and shows CA tax `> $0.00`; `/book` has `16px` inputs + quick-pick chips + `(415) 382-0368` + Mon–Sun hours; `/kiosk` CTA fits `344×740` & `390×844` without clipping and uploads a real raster PNG camera file.
     - *Gary:* `/fleet/[token]` on `390×844` displays inline PO error directly under input with plain example (`e.g., NBF-PO-2026-01`), shows `Shop Supplies $50.00` in estimate breakdown, removes `DOT Expiring` vs `OK` contradiction, displays `In Shop · RO #1102`, opens clickable itemized `INV #1001`, and separates `Print Statement` vs `Print DOT / PM Compliance Sheet`.
   - **Required `8` 1:1 Close-Up Screenshots (`Z70-*.png`):**
     1. `Z70-simple-sidebar-dispatch-1280.png` — `Simple` mode sidebar fitting above `1280×800` fold + Dispatch `Open WIP $` & `Night-Drop` chip
     2. `Z70-ro-currency-approval-preview.png` — RO `$45.00` Cost entry + `Review & Send Approval` preview modal + humanized labels
     3. `Z70-reports-ar-multishop-honest.png` — `Money & Reports` / `Multi-Location` showing separated Closed Revenue vs Open WIP, `OVERDUE` A/R, realistic Tech Efficiency, and `9.8%` Parts GP% alert
     4. `Z70-repair-info-hd-torque-gate.png` — `/counter/repair-info` with `2023 Ford Transit 350 HD` showing the amber OEM torque verification safety banner & `>= 44px` buttons
     5. `Z70-bay-shift-clock-344.png` — `/bay` at `344×740` showing `Shift Clock-In` / breaks + assigned vehicle card above the fold
     6. `Z70-bay-dvi-obd-344.png` — `/bay/dvi/[id]` at `344×740` showing non-clipping sticky `Next` button + 1-col OBD transport
     7. `Z70-customer-approve-kiosk-390.png` — `/approve` (matched `2mm` diagram + photo + realistic default + tax) & `/kiosk` (wrapped CTA + photo upload) at `390×844`
     8. `Z70-fleet-po-inline-390.png` — `/fleet/[token]` at `390×844` showing inline plain-English PO error, `$50.00` Shop Supplies math, fixed DOT badge, and `In Shop · RO #1102`

4. **Static Guardrails (`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`):**
   - `rg -i genuine apps/web/src apps/api/src` -> `0` matches.
   - `git diff packages/db/src/seed.ts` -> **0 lines changed inside `seedTwoShops()`**.
