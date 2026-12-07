# OpenMechanic V1.30 (`v0.30.0` / `Z75`) Architectural & Implementation Plan: Shop-Discretion Dispatch & Private Team Profiles

> **Owner:** V1.30 Architect (`@v130-architect`)  
> **Target Release:** OpenMechanic V1.30 (`v0.30.0` — UI Milestone `Z75`)  
> **Primary Research Source:** [27-shop-discretion-dispatch-privacy.md](file:///Users/zacharyzell/OpenMechanic/docs/research/27-shop-discretion-dispatch-privacy.md)  
> **Core Baseline Files:**  
> - **Contracts:** [drivers.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/drivers.ts), [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts) (**0 diff**), [contracts.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/tests/contracts.test.ts)  
> - **API Routes & Tests:** [drivers.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/drivers.ts), [booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts), [settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts), [schedule-comms.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/schedule-comms.ts), [v19.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v19.test.ts), [v110.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v110.test.ts)  
> - **Public / Driver Web (`design-system-owner`):** [api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts), [page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx), [layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/layout.tsx), [drivers/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/page.tsx), [drivers/[slug]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/[slug]/page.tsx), [drivers/onboarding/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/onboarding/page.tsx), [manifest.webmanifest/route.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/drivers/manifest.webmanifest/route.ts), [VirtualDiagnosisWidget.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx), [VerifiedReviewCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/VerifiedReviewCard.tsx)  
> - **Counter Web (`counter-ui-builder`):** [MechanicProfilesSettingsSection.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/MechanicProfilesSettingsSection.tsx), [counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [counter/schedule/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/schedule/page.tsx), [counter/scheduler/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/scheduler/page.tsx)  
> - **E2E Suites:** [stage11-v19.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage11-v19.spec.ts), [stage12-v110.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage12-v110.spec.ts), [stage13-v111.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage13-v111.spec.ts), [stage31-v129.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage31-v129.spec.ts)

---

## 1. Executive Summary & Privacy Architecture

OpenMechanic V1.30 (`v0.30.0` / `Z75`) eliminates individual technician profile exposure and customer-driven technician selection across all public APIs, customer portals, and web surfaces, replacing them with **Shop-Discretion Dispatch** and **Anonymous Shop-Level Credentials**:

1. **Zero Individual Technician Leakage:** Public directory (`/v1/public/drivers/shops`), storefront (`/v1/public/drivers/shops/:slug`), public booking (`/v1/public/book/:slug`), and customer approval/review portal (`/v1/portal/:token/review-eligibility`, `/v1/portal/:token/review`) endpoints never expose mechanic user UUIDs, names, titles, bios, years of experience, avatar colors, per-tech review ratings, or shift/lunch/PTO schedules.
2. **Anonymous Shop-Level Credentials (`shop_certifications`, `shop_specialties`, `tech_assignment_policy: 'SHOP_DISCRETION'`):** Active team ASE certifications and specialties roll up into deduplicated, sorted, anonymous shop-level arrays displayed in `data-testid="driver-shop-credentials"` alongside a clear shop-discretion technician assignment notice.
3. **Fail-Closed Public Booking (`422 TECH_ASSIGNMENT_SHOP_ONLY`):** `POST /v1/public/book/:slug/requests` fails closed immediately with HTTP `422 TECH_ASSIGNMENT_SHOP_ONLY` before any DB/schedule lookup whenever `preferred_tech_user_id` is non-null, and always writes `preferred_tech_user_id = null` and `tech_user_id = null` on public booking creation. Internal bay & technician dispatch (`POST /v1/appointments/:id/confirm`, `/counter/schedule`, `/counter`) stays strictly under shop discretion.
4. **Bay/Hours/Holiday-Driven Slot Availability:** `buildDriverSlotsForShop` (`apps/api/src/routes/drivers.ts`) computes open appointment windows strictly from shop `bayCount`, `businessHours`, `scheduleExceptionsByDate` (`CLOSED` / `MODIFIED_HOURS`), and active shop `appointments` — completely decoupled from `mechanic_profiles.accepting_requests`, `shiftsByUser`, and `approvedTimeOffByUser`, always emitting `available_tech_user_ids: []`.
5. **Internal-Only Team Skills & Reordered Counter Settings:** `PATCH /v1/shop/mechanics/:userId` continues saving internal skills, ASE certifications, specialties, bio, and title while forcing `is_public = false` and `accepting_requests = false` server-side. In Counter Settings (`settings-tab-integrations`, renamed **`Reviews & Team Skills`**), **Verified Customer Reviews** (`settings-customer-reviews`) renders first and **Internal Technician Skills & Certifications (Private)** (`settings-mechanic-profiles`) renders second without public-listing checkboxes.
6. **Zero Schema / Enum / Seed Churn:** `packages/contracts/src/enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, and `packages/db/src/seed.ts` remain **0 diff**.

---

## 2. Stage 2A: Contracts & Backend Enforcement (`api-builder`)

> **Guardrails:**
> - `git diff -- packages/contracts/src/enums.ts` **MUST** be 0 lines.
> - `git diff -- packages/db/src/seed.ts` **MUST** be 0 lines.
> - Maintain backward-compatible `.strict()` DTO shapes where callers expect existing keys (`mechanics: []`, `mechanic_count: 0`, `available_tech_user_ids: []`, `tech_user_id: null`, `tech_display_name: null`) so `om_portal` and legacy client checks do not break on unmigrated fields.

### 2.1 `packages/contracts/src/drivers.ts` & `packages/contracts/tests/contracts.test.ts`

1. **Add Shop-Discretion Policy & Anonymous Credentials to `PublicShopDirectoryItemDTOSchema` (`drivers.ts#L176-L199`):**
   - Keep `enums.ts` untouched (0 diff). Define in `drivers.ts`:
     ```ts
     export const TechAssignmentPolicySchema = z.literal('SHOP_DISCRETION');
     export type TechAssignmentPolicy = z.infer<typeof TechAssignmentPolicySchema>;
     ```
   - Extend `PublicShopDirectoryItemDTOSchema` (which is also embedded at `PublicShopDetailDTOSchema.shop`):
     ```ts
     shop_certifications: z.array(AseCertificationCodeSchema).optional().default([]),
     shop_specialties: z.array(z.string().min(1)).optional().default([]),
     tech_assignment_policy: TechAssignmentPolicySchema.optional().default('SHOP_DISCRETION'),
     ```
   - Using `.optional().default(...)` guarantees existing unit tests/fixtures constructing `PublicShopDirectoryItemDTO` or `PublicShopDetailDTO` continue parsing cleanly while `drivers.ts` API routes always populate all three fields explicitly.
2. **Preserve Backward-Compatible Empty/Nullable Fields in `drivers.ts`:**
   - `PublicShopDirectoryItemDTOSchema.mechanic_count`: keep `z.number().int().nonnegative()` (API always returns `0`).
   - `PublicShopDetailDTOSchema.mechanics`: keep `z.array(PublicMechanicProfileDTOSchema)` (API always returns `[]`).
   - `PublicDriverSlotSchema.available_tech_user_ids`: keep `z.array(UuidSchema)` (API always returns `[]`).
   - `PublicCustomerReviewDTOSchema`: keep `tech_user_id: UuidSchema.nullable()` and `tech_display_name: z.string().nullable()` (API always returns `null` for both on public/portal routes).
   - `UpsertMechanicProfileBodySchema`: keep `is_public: z.boolean().optional().default(false)` and `accepting_requests: z.boolean().optional().default(false)` (or keep `z.boolean()` if UI sends `false`) — making them `.optional().default(false)` accepts both legacy payloads and V1.30 payloads while the server overrides both to `false`.
3. **Update `packages/contracts/tests/contracts.test.ts` (`#L936-L982`):**
   - Update the `PublicShopDetailDTOSchema` test fixture/assertions to verify `mechanic_count: 0`, `mechanics: []`, `shop_certifications: ['A5', 'L1']`, `shop_specialties: ['Brakes']`, and `tech_assignment_policy: 'SHOP_DISCRETION'`, plus default behavior when omitted.

---

### 2.2 `apps/api/src/routes/drivers.ts`

1. **Anonymous Team Credential Rollup Helper:**
   - Add a pure helper `aggregateAnonymousShopCredentials(rows: Array<{ ase_certifications: unknown; specialties: unknown }>)` inside `apps/api/src/routes/drivers.ts`:
     - Collects all valid `AseCertificationCode` values across active team profiles via `sanitizeAseCerts(...)`, deduplicated and sorted canonically according to `AseCertificationCodeValues` order (with `MASTER_A1_A8` first or canonical enum order — e.g. `AseCertificationCodeValues.filter((c) => certSet.has(c))`).
     - Collects all non-empty trimmed `specialties` strings, deduplicated case-insensitively (preserving first clean casing) and sorted alphabetically (capped at e.g. 24 items).
     - Returns `{ shop_certifications, shop_specialties }` with **zero** counts per tech, user IDs, names, or bios.
   - Note on DB access & RLS: `ctx.portalPool` (`om_portal`) is strictly denied direct `SELECT` on `mechanic_profiles` (`42501`). Therefore, query `mechanic_profiles mp JOIN users u ON u.id = mp.user_id WHERE u.is_active = true` **inside `runTenantTx(ctx, shopId, 'portal_guest', ...)`** (just as `GET /v1/public/drivers/shops/:slug` already does).
2. **`GET /v1/public/drivers/shops` (`#L386-L486`):**
   - After `public.list_public_shops(...)` returns matching `rowsRes.rows`, aggregate anonymous credentials per shop inside `runTenantTx(ctx, row.shop_id, 'portal_guest', ...)` (using a simple query `SELECT mp.ase_certifications, mp.specialties FROM mechanic_profiles mp JOIN users u ON u.id = mp.user_id WHERE u.is_active = true`).
   - Emit:
     - `mechanic_count: 0` (explicitly overriding `row.mechanic_count` from `public.list_public_shops` so `0010_customer_companion_app.sql` needs no migration!)
     - `shop_certifications`
     - `shop_specialties`
     - `tech_assignment_policy: 'SHOP_DISCRETION'`
3. **`buildDriverSlotsForShop(...)` (`#L210-L363`):**
   - Refactor signature/implementation so open bay slot capacity depends **strictly** on:
     - `timezone`
     - `bayCount` (`Math.max(1, input.bayCount)`)
     - `businessHours` (`sanitizeBusinessHours`)
     - `scheduleExceptionsByDate` (`CLOSED` skips day; `MODIFIED_HOURS` overrides open/close window)
     - `existingAppointments` (`status !== 'CANCELLED' && status !== 'NO_SHOW'`, selecting only `scheduled_start`, `scheduled_end`, `status`)
   - Remove `acceptingTechIds`, `shiftsByUser`, `approvedTimeOffByUser`, `busyTechIds`, `isTechScheduledForWindow`, and `tech_user_id`/`preferred_tech_user_id` filtering from `buildDriverSlotsForShop` (keep `acceptingTechIds?`, `shiftsByUser?`, `approvedTimeOffByUser?` only if any existing unit test passes them, or remove unused inputs if no unit test calls `buildDriverSlotsForShop` directly — verified: `rg buildDriverSlotsForShop` shows only `drivers.ts` and `booking.ts`!).
   - Verify: `availableBays = Math.max(0, bayCap - overlapping.length)` and `available: availableBays > 0` work identically even when `mechanic_profiles` is empty or every row has `accepting_requests = false` and `is_public = false`.
   - Always output `available_tech_user_ids: []`.
4. **`GET /v1/public/drivers/shops/:slug` (`#L488-L799`):**
   - Query `mechanic_profiles mp JOIN users u ON u.id = mp.user_id WHERE u.is_active = true` selecting **only** `mp.ase_certifications, mp.specialties` (do NOT filter on `mp.is_public = true`, and do NOT select `user_id`, `display_name`, `title`, `bio`, `years_experience`, `avatar_color`, or `accepting_requests`).
   - Aggregate via `aggregateAnonymousShopCredentials(...)` into `shop.shop_certifications` and `shop.shop_specialties`.
   - **Drop `techAggRes` query completely (`#L563-L583`).**
   - **Scrub `reviewsRes` (`#L611-L661`):**
     - Remove `cr.tech_user_id` and `LEFT JOIN mechanic_profiles mp ... mp.display_name AS tech_display_name` from the SQL query.
     - Always pass `tech_user_id: null` and `tech_display_name: null` to `PublicCustomerReviewDTOSchema.parse(...)`.
   - **Scrub `apptRes` & slots (`#L663-L690`):**
     - Select only `scheduled_start, scheduled_end, status` from `appointments`.
     - Pass only `{ timezone, bayCount, businessHours, existingAppointments: apptRes.rows, scheduleExceptionsByDate: schedulerCtx.exceptionsByDate }` into `buildDriverSlotsForShop`.
   - **Return shape (`#L756-L795`):**
     - `shop.mechanic_count: 0`
     - `shop.shop_certifications`
     - `shop.shop_specialties`
     - `shop.tech_assignment_policy: 'SHOP_DISCRETION'`
     - `mechanics: []`

---

### 2.3 `apps/api/src/routes/booking.ts` & `apps/api/src/routes/portal.ts`

1. **`GET /v1/public/book/:slug` (`booking.ts#L96-L156`):**
   - Select only `scheduled_start, scheduled_end, status` from `appointments` (drop `tech_user_id`, `preferred_tech_user_id`).
   - Remove the `mechanic_profiles` query (`#L119-L124`).
   - Pass only `{ timezone, bayCount, businessHours, existingAppointments: res.rows, scheduleExceptionsByDate: schedulerCtx.exceptionsByDate }` to `buildDriverSlotsForShop` (so `slots` have `available_tech_user_ids: []` and never depend on `accepting_requests`, tech shifts, or PTO).
   - Add `tech_assignment_policy: 'SHOP_DISCRETION'` on `shop` if desired (note `PublicBookingShopResponse` is typed inline in `booking.ts` & `api-client.ts`).
2. **`POST /v1/public/book/:slug/requests` (`booking.ts#L158-L479`):**
   - Update `PublicBookingRequestBodySchema` (`#L45`):
     ```ts
     preferred_tech_user_id: z.string().nullable().optional(),
     ```
     (Using `z.string().nullable().optional()` instead of `z.string().uuid()` ensures even a malformed non-null string fails closed with `422 TECH_ASSIGNMENT_SHOP_ONLY` rather than leaking Zod validation differences.)
   - **Fail-Closed Gate (BEFORE `resolvePublicShop` or any `runTenantTx` / schedule / DB query):**
     ```ts
     if (body.preferred_tech_user_id !== undefined && body.preferred_tech_user_id !== null) {
       throw new ApiError(
         422,
         'TECH_ASSIGNMENT_SHOP_ONLY',
         'Technician assignment is managed internally by the shop.',
       );
     }
     ```
     - Guarantees zero schedule/PTO/UUID probing oracle (`422 TECH_ASSIGNMENT_SHOP_ONLY` in all cases when non-null, even empty string `""` if sent).
   - Remove the entire `if (body.preferred_tech_user_id)` block (`#L264-L316`) and remove `isTechScheduledForWindow` import from `booking.ts`.
   - Remove `tech_user_id, preferred_tech_user_id` from `overlapRes` (`#L248-L259`).
   - Hardcode `null` for `tech_user_id` and `preferred_tech_user_id` in the `INSERT INTO appointments` (`#L410-L439`) and audit log (`#L449-L455`, recording `tech_assignment_policy: 'SHOP_DISCRETION', preferred_tech_user_id: null`).
   - Keep internal shop assignment via `POST /v1/appointments/:id/confirm` (`apps/api/src/routes/schedule-comms.ts#L503-L573`) and `PATCH /v1/appointments/:id` (`#L436-L501`) strictly under authenticated shop staff discretion.
     - Optional hardening in `schedule-comms.ts#L529`: change `tech_user_id = COALESCE($2, tech_user_id, preferred_tech_user_id)` to `tech_user_id = COALESCE($2, tech_user_id)` so even legacy/seeded appointments never auto-bind `preferred_tech_user_id` without explicit staff choice.
3. **`apps/api/src/routes/portal.ts` (`#L781-L1034`):**
   - `GET /v1/portal/:token/review-eligibility`:
     - Remove `LEFT JOIN mechanic_profiles mp` (`#L800-L801`, `#L829-L830`) and `ro.lead_tech_user_id` exposure.
     - Always return `tech_user_id: null` and `tech_display_name: null` at both the top-level eligibility response (`#L870-L871`) and inside `existing_review` (`#L840-L841`).
   - `POST /v1/portal/:token/review`:
     - Remove the `mechanic_profiles` display-name query (`#L991-L996`).
     - Keep inserting `ro.lead_tech_user_id` into `customer_reviews.tech_user_id` for internal Counter metrics (or omit from public output), and always return `tech_user_id: null` and `tech_display_name: null` in the `PublicCustomerReviewDTOSchema.parse(...)` response (`#L1015-L1016`).

---

### 2.4 `apps/api/src/routes/settings.ts`

1. **`PATCH /v1/shop/mechanics/:userId` (`#L1182-L1312`):**
   - Keep saving internal `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`, and `avatar_color`.
   - **Enforce Server-Side Privacy Override:** Always write `false` for `is_public` and `accepting_requests` regardless of `body.is_public` / `body.accepting_requests`:
     ```ts
     const ENFORCED_IS_PUBLIC = false;
     const ENFORCED_ACCEPTING_REQUESTS = false;
     ```
     Pass `ENFORCED_IS_PUBLIC` (`$10`) and `ENFORCED_ACCEPTING_REQUESTS` (`$11`) into the `INSERT ... ON CONFLICT DO UPDATE` statement (`#L1238-L1239`) and into `appendAuditLog` (`#L1274-L1275`).
   - Response returns `is_public: false` and `accepting_requests: false` (from `mp.is_public` and `mp.accepting_requests`).
2. **`GET /v1/shop/mechanics` (`#L1079-L1180`):**
   - Keep as an authenticated internal Counter endpoint (`requireAuth`) so shop owners/managers can manage internal team skills, certifications, specialties, and internal review KPIs.

---

### 2.5 API Integration Tests (`apps/api/tests/{v19,v110,v130}.test.ts`)

1. **Update `apps/api/tests/v19.test.ts`:**
   - **Storefront & Directory test (`#L244-L273`):**
     - Assert `firstShop.mechanic_count === 0`, `firstShop.tech_assignment_policy === 'SHOP_DISCRETION'`, `firstShop.shop_certifications.length >= 1`.
     - Assert `detail.mechanics` equals `[]`, `detail.shop.mechanic_count === 0`, `detail.shop.tech_assignment_policy === 'SHOP_DISCRETION'`, `detail.shop.shop_certifications.length >= 1`, `detail.shop.shop_specialties.length >= 1`.
     - Assert every slot in `detail.slots` has `available_tech_user_ids` equal to `[]`.
     - Assert every review in `detail.reviews` has `tech_user_id === null` and `tech_display_name === null`.
     - Assert `JSON.stringify(detail)` contains zero individual mechanic names (`Casey`, `Marcus`), bios, or `seed.techAId` / `seed.techBId` UUIDs.
   - **Booking test (`#L343-L428`):**
     - Rename description to reflect shop-discretion dispatch (`enforces 422 TECH_ASSIGNMENT_SHOP_ONLY on preferred_tech_user_id, forces is_waiter=false on DO_NOT_DRIVE, strips PII, and dispatches via shop discretion on confirm`).
     - Pick first open `chosenSlot = detail.slots.find((s) => s.available)` (`available_tech_user_ids` is `[]`).
     - Assert `POST /v1/public/book/genuine-motors/requests` with `preferred_tech_user_id: seed.techAId` returns **`422`** with `code: 'TECH_ASSIGNMENT_SHOP_ONLY'`.
     - Submit booking **without** `preferred_tech_user_id` (and `is_waiter: true` + `DO_NOT_DRIVE` diagnosis) -> assert `201`, `is_waiter: false`, `preferred_tech_user_id: null`, `tech_user_id: null`, and zero customer PII leaked in response.
     - Confirm via `POST /v1/appointments/:id/confirm` with `{ bay_label: 'Bay 1', tech_user_id: seed.techAId }` -> assert `200`, `tech_user_id: seed.techAId`, `preferred_tech_user_id: null` (proving internal shop-discretion assignment works).
   - **Reviews & Mechanic Settings test (`#L430-L563`):**
     - Assert `GET /v1/portal/:completedToken/review-eligibility` returns `tech_user_id: null` and `tech_display_name: null`.
     - Assert `POST /v1/portal/:completedToken/review` returns `review.tech_user_id === null` and `review.tech_display_name === null`.
     - Assert `PATCH /v1/shop/mechanics/:userId` (sending `is_public: true, accepting_requests: true`) returns `200`, saves `years_experience: 12` / `ase_certifications` / `specialties`, AND forces `profile.is_public === false`, `profile.accepting_requests === false`, `is_public === false`, `accepting_requests === false`.
2. **Update `apps/api/tests/v110.test.ts` (`#L304-L400`):**
   - Keep testing `CLOSED` holiday exception blocking public booking with `409 SLOT_UNAVAILABLE` (`#L278-L303`).
   - Update lunch-conflict (`#L326-L343`) and PTO-block (`#L381-L400`) booking assertions: sending `preferred_tech_user_id: seed.techAId` must fail closed with **`422 TECH_ASSIGNMENT_SHOP_ONLY`** (schedule/lunch/PTO cannot be probed via public booking!), while authenticated `GET /v1/scheduler/workspace` still tracks lunch & approved PTO internally (`#L345-L380`, plus assert `GET /v1/scheduler/workspace` capacity reflects PTO).
3. **Create `apps/api/tests/v130.test.ts`:**
   - Dedicated isolated PG17 integration suite verifying:
     1. **Zero Tech PII / UUID / Bio / Schedule Leak Audit:** Across `GET /v1/public/drivers/shops`, `GET /v1/public/drivers/shops/:slug`, `GET /v1/public/book/:slug`, `GET /v1/portal/:token/review-eligibility`, and `POST /v1/portal/:token/review`:
        - `mechanics: []`, `mechanic_count: 0`, `available_tech_user_ids: []` on every slot, `tech_user_id: null` & `tech_display_name: null` on every review & eligibility payload.
        - Serialized JSON contains **zero** occurrences of `seed.techAId`, `seed.techBId`, mechanic `display_name`s, bios, `@shopa.local`, `unit_cost_cents`, or `password_hash`.
     2. **Anonymous Certification & Specialty Rollup:** Updating `PATCH /v1/shop/mechanics/:userId` adds e.g. `L3` + `'EV High-Voltage'` internally (forced `is_public: false, accepting_requests: false`), and both `GET /v1/public/drivers/shops` and `GET /v1/public/drivers/shops/:slug` immediately include `'L3'` in `shop_certifications` and `'EV High-Voltage'` in `shop_specialties` with `tech_assignment_policy: 'SHOP_DISCRETION'`.
     3. **Bay/Hours/Holiday Capacity Decoupled from `accepting_requests`:** Even when ALL `mechanic_profiles` in a shop have `is_public = false, accepting_requests = false` (or no `mechanic_profiles` exist at all), `GET /v1/public/drivers/shops/:slug` and `GET /v1/public/book/:slug` still return open slots (`available: true`, `available_bays > 0`) strictly from `bayCount`, `businessHours`, `scheduleExceptionsByDate`, and active `appointments` (verifying bay saturation returns `available: false` / `409 SLOT_UNAVAILABLE` once `bayCount` appointments overlap).
     4. **Fail-Closed `422 TECH_ASSIGNMENT_SHOP_ONLY`:** Rejects valid tech UUID, inactive/other-shop UUID, and arbitrary non-null string with `422 TECH_ASSIGNMENT_SHOP_ONLY` before touching DB; accepts `preferred_tech_user_id: null` or omitted (`201`) and persists `preferred_tech_user_id = null, tech_user_id = null`.

---

## 3. Stage 2B: Disjoint Frontend Changes (`design-system-owner` vs `counter-ui-builder`)

> **Strict Disjoint File Ownership:**  
> `design-system-owner` and `counter-ui-builder` edit completely non-overlapping files so Stage 2B runs cleanly in parallel with zero merge conflicts.

### 3.1 `design-system-owner` Scope

**Owned Files (exact):**
1. `apps/web/src/lib/api-client.ts`
2. `apps/web/src/app/page.tsx`
3. `apps/web/src/app/(drivers)/layout.tsx`
4. `apps/web/src/app/(drivers)/drivers/page.tsx`
5. `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx`
6. `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx`
7. `apps/web/src/app/drivers/manifest.webmanifest/route.ts`
8. `apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx`
9. `apps/web/src/components/drivers/VerifiedReviewCard.tsx`

*(Note: `apps/web/src/app/(portal)/book/[slug]/page.tsx` was audited in `27-shop-discretion-dispatch-privacy.md` and is already 100% clean — no edits needed.)*

#### Exact File Changes

1. **`apps/web/src/lib/api-client.ts`:**
   - Remove `available_tech_user_ids` dependency from `PublicBookingSlot` (keep `available_tech_user_ids?: string[]` optional only if typed against legacy, or rely on `@openmechanic/contracts`'s `PublicDriverSlot` / `PublicShopDirectoryItemDTO` / `PublicShopDetailDTO` which automatically re-export `shop_certifications`, `shop_specialties`, and `tech_assignment_policy`).
   - Remove `preferred_tech_user_id` from `PublicBookingRequestInput` (`#L1878`) so no frontend caller can accidentally send it.
   - Keep `ShopMechanicProfileRow` (`#L1909-L1927`), `settingsApi.listMechanics`, `settingsApi.upsertMechanic`, and `AppointmentRecord` intact for `counter-ui-builder`.

2. **`apps/web/src/app/(drivers)/drivers/[slug]/page.tsx`:**
   - **Remove state & tech filtering (`#L66, L158-L187, L225`):**
     - Delete `selectedTechId`, `setSelectedTechId`, `selectedMechanic`, and `available_tech_user_ids` filtering.
     - `filteredSlots` becomes `useMemo(() => detail?.slots.filter((s) => s.available) ?? [], [detail])`.
     - Remove `preferred_tech_user_id: selectedTechId` from `bookingApi.submitRequest(...)` (`#L225`).
   - **Replace `driver-mechanics-list` (`#L395-L551`) with `data-testid="driver-shop-credentials"`:**
     - Render `<Card density="portal" padding="md" data-testid="driver-shop-credentials" className="flex flex-col gap-3.5 min-w-0">`:
       - Heading (`<h2>` with `<ShieldCheck />` or `<Wrench />`): **`Shop Certifications & Specialties`**
       - Sub-copy / badge: **`Shop-Discretion Dispatch`** badge + notice: `"Our service desk assigns your vehicle to the best-suited certified technician and open bay based on your concern and live shop workflow."`
       - **Anonymous ASE Certifications:** render `detail.shop.shop_certifications` as crisp `pass` / `ASE ...` badges (using `ASE_CERT_LABELS[code]`, replacing `'MASTER_A1_A8'` with `'MASTER'`). If empty, show `"Full-service independent diagnostic & repair facility"`.
       - **Shop Specialties:** render `detail.shop.shop_specialties` as neutral pills.
     - **Zero** `driver-mechanics-list`, `mechanic-card-any`, `mechanic-card-${id}`, individual tech names, avatars, bios, years of experience, or per-tech ratings anywhere in DOM.
   - **Update Booking Form & Confirmation Copy (`#L262, L688-L695, L729-L732, L778-L782`):**
     - Loading text (`#L262`): `"Loading shop storefront, certifications, and open service windows..."`
     - Confirmation copy (`#L688-L695`): `"${confirmation.shop_name} has logged your request. Our shop team will assign the right certified technician and service bay and confirm shortly. Any attached virtual range remains non-binding until a written shop estimate is inspected and authorized."`
     - Slot subtitle (`#L730-L732`): `"Live service windows computed in ${detail.shop.timezone} from shop hours and bay availability."`
     - Empty slots copy (`#L778-L782`): `"No open online service windows are currently available. Please call the shop directly."`
   - **Scrub Public Review Cards (`#L1099-L1101`):**
     - Remove `{rev.tech_display_name && (<span>· Tech: {rev.tech_display_name}</span>)}` completely.

3. **`apps/web/src/app/(drivers)/drivers/page.tsx`:**
   - Hero description (`#L148-L152`): Replace `"choose a certified technician"` with `"compare shop certifications, verified customer ratings, and transparent Good / Better / Best ballpark pricing before booking an appointment."`
   - Directory shop card (`#L373-L384`): Remove the `<Badge>{shop.mechanic_count} Technician(s)</Badge>` pill completely. Render `{shop.bay_count} Bay(s)`, and if `shop.shop_certifications.length > 0`, render a compact anonymous badge `{shop.shop_certifications.length} ASE Cert${shop.shop_certifications.length === 1 ? '' : 's'}` (plus top 2–3 specialty chips if helpful, keeping card density clean at `344px`/`720px`/`1440px`). Remove unused `Users` icon import if unused.

4. **`apps/web/src/app/(drivers)/layout.tsx`, `apps/web/src/app/drivers/manifest.webmanifest/route.ts`, `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx`:**
   - `drivers/layout.tsx` (`#L5-L7`):
     - `title`: `'OpenMechanic Drivers — Estimates, Shops & Service Booking'`
     - `description`: `'Discover trusted independent auto repair shops, get transparent Good / Better / Best ballpark estimates, and book open service windows.'`
   - `drivers/manifest.webmanifest/route.ts` (`#L8`):
     - `description`: `'Discover independent repair shops, run virtual pre-diagnoses with Good / Better / Best estimates, compare shop certifications, and book open service windows.'` *(Zero `"browse certified mechanics"`, zero `"bay slots"` jargon.)*
   - `drivers/onboarding/page.tsx` (`#L67`):
     - Change `"mechanic inspection photos"` -> `"digital inspection photos"` for uniform shop-level phrasing.

5. **`apps/web/src/app/page.tsx`:**
   - **Preserve ALL `data-testid`s & `stage13-v111` isolation invariants (`driver-mode-directory-btn`, `driver-mode-diagnose-btn`, `driver-mode-book-btn`, `driver-app-card`, `driver-app-cta`, `book-service-online-cta`, zero `Open Counter`/`Open Bay PWA`/`Service Counter` in Driver Mode, and zero `stage31-v129` forbidden jargon).**
   - Update copy:
     - `#L398` (Driver mode hero): `"Find trusted local repair shops, run a free symptom & price check, book online, or approve an estimate sent by your shop."`
     - `#L476` (Driver mode card intro): `"Pick a service below to find nearby repair shops, get a free ballpark estimate range, or view an estimate sent by your shop."`
     - `#L492` (`data-testid="driver-mode-directory-btn"`): **`Find Local Shops`** (replacing `"Find Mechanics"`).
     - `#L1066-L1070` (`How OpenMechanic Drivers Works` step 2): **`2. Compare Verified Shops:`** `"Compare shop ASE certifications, verified customer reviews, warranty coverage, and open appointment times."` (replacing `"2. Pick Verified Mechanics:"`).

6. **`apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx` & `VerifiedReviewCard.tsx`:**
   - `VirtualDiagnosisWidget.tsx#L802-L803`: `"Carry this triage summary directly into your appointment request."`
   - `VerifiedReviewCard.tsx#L122-L127`: Remove `{eligibility.tech_display_name ? \` · Serviced by ${eligibility.tech_display_name}\` : ''}` so the card renders only `{eligibility.vehicle_summary}`.

---

### 3.2 `counter-ui-builder` Scope

**Owned Files (exact):**
1. `apps/web/src/components/drivers/MechanicProfilesSettingsSection.tsx`
2. `apps/web/src/app/(counter)/counter/settings/page.tsx`
3. `apps/web/src/app/(counter)/counter/schedule/page.tsx`
4. `apps/web/src/app/(counter)/counter/scheduler/page.tsx`

#### Exact File Changes

1. **`apps/web/src/components/drivers/MechanicProfilesSettingsSection.tsx`:**
   - **Reorder Sections:**
     1. **FIRST:** `Card` with `data-testid="settings-customer-reviews"` (**Verified Customer Reviews**) — always visible at the top of the tab (render empty-state card cleanly even while `reviewsData` is loading or empty so `settings-customer-reviews` is consistently first in DOM).
     2. **SECOND:** `Card` with `data-testid="settings-mechanic-profiles"` (**Internal Technician Skills & Certifications (Private)**).
     - Move `data-testid="settings-mechanic-profiles"` onto the team skills card (or keep outer wrapper `data-testid="settings-team-reviews-wrapper"` and place `data-testid="settings-mechanic-profiles"` directly on the second `<Card>` so DOM order proves `settings-customer-reviews` comes before `settings-mechanic-profiles` via `boundingBox().y` / `compareDocumentPosition`!). *Verify `stage11-v19`, `stage29-v127`, `stage30-v128` still find both `settings-customer-reviews` and `settings-mechanic-profiles` visible on `settings-tab-integrations`.*
   - **Remove Public Publishing & Slot-Request Toggles:**
     - Remove `Published on /drivers` (`mechanic-is-public-*`) and `Accepting Slot Requests` checkboxes (`#L358-L386`).
     - Remove `"{count} Published"` badge (`#L232-L234`); replace with `<Badge variant="outline" size="sm">Private · Shop Discretion</Badge>`.
     - In `handleSaveMechanic`: always send `is_public: false, accepting_requests: false`.
   - **Update Copy & Field Labels (Internal-Only & Rollup Explanation):**
     - Card title: `Internal Technician Skills & Certifications (Private)`
     - Card subtitle: `"Individual technician names, bios, and profiles are always private and never shown to drivers. Active team ASE certifications and specialties roll up anonymously onto your public shop profile, and all technician dispatch stays under shop discretion."`
     - Input labels: `"Internal Name / Label"`, `"Internal Role Title"`, `"Years Exp"`, `"Specialties (comma-separated)"`, `"Internal Skill Notes (Private, max 400 chars)"`.
     - Save button (`save-mechanic-profile-${m.user_id}`): **`Save Team Skills`**; success message: `"Saved internal skills & certifications for ..."`

2. **`apps/web/src/app/(counter)/counter/settings/page.tsx`:**
   - Rename `settings-tab-integrations` label (`#L1148`) from `'Team Bios & Status'` to **`'Reviews & Team Skills'`** while preserving `key: 'integrations'` and `data-testid="settings-tab-integrations"`.

3. **`apps/web/src/app/(counter)/counter/schedule/page.tsx`:**
   - Review Online Booking Requests (`#L459-L590`) and Appointments (`#L743-L844`):
     - Remove the `Tech Req: {req.preferred_tech_name}` badge (`#L516-L520` and `#L776-L780`) so schedule cards do not imply customer tech-selection requests.
     - Keep internal bay assignment (`Bay 1..4` select + `Confirm & Assign Bay`) and add a clear, subtle header/subtitle note on `online-booking-requests-panel` (`"Public booking requests arrive without technician selection — assign bays and technicians internally at shop discretion."`) and, if `appt.tech_name` is already assigned internally by staff, optionally display an internal neutral/outline badge `Assigned: {appt.tech_name}` (`data-testid="appt-assigned-tech-..."`) so shop staff still see internal dispatch assignment clearly!

4. **`apps/web/src/app/(counter)/counter/scheduler/page.tsx`:**
   - Update copy at `#L407-L411` and `#L751-L755` so staff know `/drivers/[slug]` live booking availability reflects **shop operating hours, holiday closures, and bay capacity**, while individual technician shifts, lunches, and PTO are used strictly for internal shop capacity planning.

---

## 4. Stage 3: E2E Updates, New `stage32-v130.spec.ts` & Visual Verification Matrix

### 4.1 Existing E2E Compatibility Updates

| File | Exact Lines | Required Update |
| :--- | :--- | :--- |
| `tests/e2e/stage11-v19.spec.ts` | `L353-L362` | Expand public storefront API leak check to assert `mechanics` is `[]`, `mechanic_count === 0`, `tech_assignment_policy === 'SHOP_DISCRETION'`, `available_tech_user_ids` is `[]` on every slot, `reviews` have `tech_user_id: null` & `tech_display_name: null`, and payload text omits `casey@shopa.local`, `marcus@shopa.local`, `Casey`, `Marcus`, and `seed.techAId`. |
| `tests/e2e/stage11-v19.spec.ts` | `L442-L485` | Remove `driver-mechanics-list` and `mechanic-card-*` click (`L450, L457-L461`); instead assert `driver-shop-credentials` is visible, `driver-mechanics-list` count is `0`, select `driver-slot-0`, submit booking, and verify response has `preferred_tech_user_id: null` and `tech_user_id: null`. |
| `tests/e2e/stage11-v19.spec.ts` | `L578-L586` | Assert `settings-customer-reviews` renders **above** `settings-mechanic-profiles` (`reviewsBox.y < profilesBox.y`) and `mechanic-is-public-*` count is `0`. |
| `tests/e2e/stage12-v110.spec.ts` | `L244-L250, L356-L366` | Replace the `ptoDateSlots.every((s) => !s.available_tech_user_ids.includes(seed.techAId))` check with assertions that every slot on `GET /api/v1/public/drivers/shops/genuine-motors` has `available_tech_user_ids` equal to `[]` (even after lunch/PTO updates, proving zero schedule/PTO leak) and that `/counter/scheduler` still reflects `APPROVED` PTO internally. Preserve holiday `CLOSED` check (`L294-L328`). |
| `tests/e2e/stage31-v129.spec.ts` | `L671-L673` | Update `settings-tab-integrations` label assertion from `'Team Bios & Status'` to **`'Reviews & Team Skills'`**. |

*(Verify `stage13-v111.spec.ts`, `stage19-v117.spec.ts`, `stage29-v127.spec.ts`, and `stage30-v128.spec.ts` stay 100% green without relaxing any assertions.)*

### 4.2 New `tests/e2e/stage32-v130.spec.ts`

Create **`tests/e2e/stage32-v130.spec.ts`** covering:
1. **Public Directory & Driver Mode Copy (`/`, `/?mode=driver`, `/drivers`):**
   - `/?mode=driver`: `driver-mode-directory-btn` reads **`Find Local Shops`** (never `"Find Mechanics"`), step 2 reads **`Compare Verified Shops`** (never `"Pick Verified Mechanics"`), and `stage13-v111` isolation + `stage31-v129` jargon sweep remain clean.
   - `/drivers`: `driver-shop-card-genuine-motors` shows bays & anonymous ASE cert summary, zero `"X Technicians"` badge, zero individual mechanic names/bios.
2. **Storefront Anonymous Credentials & Zero Tech Leak (`/drivers/genuine-motors`):**
   - `driver-shop-credentials` visible with anonymous ASE badges, specialties, and shop-discretion assignment notice.
   - `driver-mechanics-list` count = `0`, `[data-testid^="mechanic-card-"]` count = `0`, zero `"Tech:"` text in `driver-reviews-list`.
   - `GET /api/v1/public/drivers/shops/genuine-motors` & `GET /api/v1/public/book/genuine-motors` return `mechanics: []`, `mechanic_count: 0`, `tech_assignment_policy: 'SHOP_DISCRETION'`, `available_tech_user_ids: []`, and `tech_user_id: null` / `tech_display_name: null`.
3. **Fail-Closed `422 TECH_ASSIGNMENT_SHOP_ONLY` & Shop-Discretion Booking/Confirm:**
   - `POST /api/v1/public/book/genuine-motors/requests` with `preferred_tech_user_id: seed.techAId` -> `422` (`code === 'TECH_ASSIGNMENT_SHOP_ONLY'`).
   - Browser booking on `/drivers/genuine-motors` without tech selection -> `201` (`preferred_tech_user_id: null`, `tech_user_id: null`).
   - Customer portal review card (`/approve/:token`) omits `"Serviced by"`.
4. **Counter Settings & Schedule Privacy (`Reviews & Team Skills`):**
   - `settings-tab-integrations` reads **`Reviews & Team Skills`**.
   - `settings-customer-reviews` renders visually above `settings-mechanic-profiles` (`reviewsBox.y < mechBox.y`).
   - Zero `Published on /drivers` or `Accepting Slot Requests` checkboxes.
   - Saving internal team skills (`save-mechanic-profile-${seed.techAId}`) persists new ASE certification/specialty and rolls it up anonymously onto `/drivers/genuine-motors` while keeping `is_public === false` & `mechanics === []`.
   - `/counter/schedule` confirms the newly booked online request into a bay under shop discretion with zero `Tech Req:` badge.
5. **Cross-Viewport & Theme Sweeps:**
   - `0px` horizontal overflow across `1440×900`, `720×1024`, `390×844`, and `344×882`.
   - Axe accessibility pass in both `daylight` and `underlift` themes on `/drivers`, `/drivers/genuine-motors`, `/counter/settings`, and `/counter/schedule`.

### 4.3 Stage 3 Visual Verification Matrix (`docs/screenshots/Z75-*.png`)

| Screenshot File | Route & State | Viewport & Theme | What Must Be Verified |
| :--- | :--- | :--- | :--- |
| `docs/screenshots/Z75-driver-mode-1440.png` | `/?mode=driver` | `1440×900` Daylight | `Find Local Shops` CTA & `2. Compare Verified Shops` copy, zero mechanic-picker copy |
| `docs/screenshots/Z75-drivers-directory-1440.png` | `/drivers` | `1440×900` Daylight | Shop cards show bays & anonymous ASE cert count, zero `X Technicians` pill |
| `docs/screenshots/Z75-storefront-credentials-1440.png` | `/drivers/genuine-motors` | `1440×900` Daylight | `driver-shop-credentials` ("Shop Certifications & Specialties") + shop-discretion notice, zero mechanic cards |
| `docs/screenshots/Z75-storefront-dark-1440.png` | `/drivers/genuine-motors` | `1440×900` Under-Lift | Crisp dark-mode contrast on credentials, booking slots, and review cards (no `Tech:` line) |
| `docs/screenshots/Z75-storefront-mobile-390.png` | `/drivers/genuine-motors` | `390×844` Daylight | Clean mobile stacking, zero overflow or clipped badges |
| `docs/screenshots/Z75-settings-reviews-skills-1440.png` | `/counter/settings` (`Reviews & Team Skills`) | `1440×900` Daylight | Tab label `Reviews & Team Skills`, Reviews card FIRST, Private Team Skills SECOND without publish checkboxes |
| `docs/screenshots/Z75-schedule-discretion-1440.png` | `/counter/schedule` | `1440×900` Daylight | Online booking request card with bay assignment & zero `Tech Req:` badge |

---

## 5. Verification Gates

Before Stage 4 release packaging:
1. `git diff -- packages/contracts/src/enums.ts packages/db/src/seed.ts` = 0 lines.
2. `pnpm typecheck` (`9/9` passed).
3. `pnpm build` (`9/9` passed).
4. `pnpm test` (`packages/contracts` + `apps/api`, including `v19.test.ts`, `v110.test.ts`, and `v130.test.ts`).
5. `pnpm --filter @openmechanic/e2e test:e2e` (all suites green, including updated `stage11-v19.spec.ts`, `stage12-v110.spec.ts`, `stage31-v129.spec.ts`, and new `stage32-v130.spec.ts`).
6. `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`, and 1:1 visual inspection of all 7 `docs/screenshots/Z75-*.png` captures.
