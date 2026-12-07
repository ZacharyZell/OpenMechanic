# OpenMechanic V1.30 (`v0.30.0` / `Z75`) — Shop-Discretion Dispatch Privacy Audit

**Date:** 2026-12-06  
**Scope:** Full-stack codebase, contract, SQL/RPC, UI/copy, and test privacy audit for **V1.30: Shop-Discretion Dispatch Privacy (Remove Public Mechanic Profiles & Customer Tech Selection)**.  
**Brand Hygiene:** Strictly `DEBRAND_CLEAN` (`OpenMechanic`, `Shop A`). Zero personal shop names, personal domains, tunnel IDs, or private LAN IPs.  
**Verification Check:** `git diff -- packages/contracts/src/enums.ts packages/db/src/seed.ts` = 0 lines.

---

## 1. Executive Summary & Architectural Gaps

Across contracts, public API endpoints, customer portal endpoints, and Next.js driver/counter surfaces, OpenMechanic currently exposes individual technician identities, bios, years of experience, per-tech review ratings, user UUIDs, shift/lunch/PTO schedules, and customer-facing `preferred_tech_user_id` selection.

### Top Privacy & Dispatch Leaks Found

1. **Public Shop Storefront (`GET /v1/public/drivers/shops/:slug`)** exposes an array of individual `mechanics` (`user_id`, `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`, `avatar_color`, `accepting_requests`, and per-tech `rating_summary`), joins `mechanic_profiles` onto public `reviews` (`tech_user_id`, `tech_display_name`), and exposes `mechanic_count` on both `/v1/public/drivers/shops` and `/v1/public/drivers/shops/:slug`.
2. **Public Slot Availability (`buildDriverSlotsForShop` in `apps/api/src/routes/drivers.ts`)** returns `available_tech_user_ids: string[]` on every `PublicDriverSlot`. Comparing slots across days/hours leaks individual technician UUIDs, shift windows, lunch breaks, approved PTO dates, and existing appointment assignments (`busyTechIds`).
3. **Public Booking Requests (`POST /v1/public/book/:slug/requests` in `apps/api/src/routes/booking.ts`)** accepts `preferred_tech_user_id`, validates it against `mechanic_profiles.is_public = true AND accepting_requests = true` and the tech's shift/PTO schedule (returning `422 INVALID_PREFERRED_TECH` or `409 TECH_SLOT_UNAVAILABLE`, which acts as a schedule-probing oracle), and persists both `preferred_tech_user_id` and `tech_user_id` onto `appointments`.
4. **Customer Approval & Review Portal (`apps/api/src/routes/portal.ts` + `VerifiedReviewCard.tsx`)** leaks `tech_user_id` (`ro.lead_tech_user_id`) and `tech_display_name` (`mp.display_name`) on `GET /v1/portal/:token/review-eligibility`, `POST /v1/portal/:token/review`, and `VerifiedReviewCard.tsx`.
5. **Driver & Home UI Copy (`apps/web/src/app/(drivers)/**`, `apps/web/src/app/page.tsx`, `manifest.webmanifest`)** invites customers to `"Find Mechanics"`, `"Pick Verified Mechanics"`, `"Choose Your Certified Mechanic (Optional)"`, filter slots by a specific mechanic, and view `"· Tech: <name>"` on public review cards.
6. **Counter Settings & Schedule UI (`MechanicProfilesSettingsSection.tsx`, `counter/settings/page.tsx`, `counter/schedule/page.tsx`, `counter/scheduler/page.tsx`)** presents `Public Mechanic Profiles (/drivers/[slug])` with `Published on /drivers` and `Accepting Slot Requests` toggles above Customer Reviews, labels the settings tab `Team Bios & Status`, and surfaces `Tech Req: <name>` badges on schedule cards.

---

## 2. Contracts & Schema Audit

### 2.1 `packages/contracts/src/enums.ts`
- **Status:** Verified 0 diff (`git diff -- packages/contracts/src/enums.ts` is empty).
- **Finding:** Contains no mechanic-profile or customer-tech-selection enums (`ScheduleExceptionType`, `TimeOffType`, `TimeOffStatus`, `DayKey`, etc. are strictly internal/shop-level). **Must remain 0 diff in V1.30.**

### 2.2 `packages/contracts/src/drivers.ts`
| Lines | Symbol / Field | Current Behavior / Leak | V1.30 Impact |
| :--- | :--- | :--- | :--- |
| `L78-L88` | `MechanicRatingSummarySchema` | Defines per-mechanic public rating breakdown (`avg_overall`, `avg_communication`, `avg_transparency`, `avg_workmanship`, `avg_timeliness`, `review_count`). | Keep type only if needed for internal Counter `ShopMechanicProfileRow`; never expose per-tech ratings publicly. |
| `L90-L104` | `PublicMechanicProfileDTOSchema` | `.strict()` schema exposing `user_id`, `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`, `avatar_color`, `accepting_requests`, `rating_summary`. | Retained for backward compatibility only while `PublicShopDetailDTOSchema.mechanics` returns `[]`. |
| `L106-L119` | `UpsertMechanicProfileBodySchema` | Requires `is_public: z.boolean()` and `accepting_requests: z.boolean()` alongside `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`. | Server `PATCH /v1/shop/mechanics/:userId` must ignore/override `is_public` & `accepting_requests` to `false` (or schema can make them optional defaulting to `false`). |
| `L121-L141` | `PublicCustomerReviewDTOSchema` | Includes `tech_user_id: UuidSchema.nullable()` (`L124`) and `tech_display_name: z.string().nullable()` (`L125`). | API routes must always populate `tech_user_id: null` and `tech_display_name: null` in public/portal responses. |
| `L176-L199` | `PublicShopDirectoryItemDTOSchema` | `.strict()` schema includes `mechanic_count: z.number().int().nonnegative()` (`L194`), and lacks anonymous shop-level `shop_certifications`, `shop_specialties`, and `tech_assignment_policy`. | Add anonymous `shop_certifications`, `shop_specialties`, and `tech_assignment_policy` (`'SHOP_DISCRETION'`); force `mechanic_count: 0` on API responses. |
| `L201-L214` | `PublicDriverSlotSchema` | `.strict()` schema includes `available_tech_user_ids: z.array(UuidSchema)` (`L211`). | API routes must always emit `available_tech_user_ids: []` (keep field empty for backward-compatible `.strict()` parsing, or remove once consumers are updated). |
| `L227-L238` | `PublicShopDetailDTOSchema` | `.strict()` schema includes `mechanics: z.array(PublicMechanicProfileDTOSchema)` (`L230`). | Keep `mechanics: []` on `GET /v1/public/drivers/shops/:slug`; `shop` inherits `shop_certifications`, `shop_specialties`, and `tech_assignment_policy`. |

### 2.3 Other Contract Files Audited
- **`packages/contracts/src/scheduler.ts`**:
  - `TeamMemberScheduleDtoSchema` (`L228-L238`) includes `is_public_mechanic: z.boolean()` (`L233`). Used only on authenticated `GET /v1/scheduler/workspace`.
  - `isTechScheduledForWindow` (`L294-L330`) is a pure shift/lunch/PTO availability helper used by `drivers.ts` and `booking.ts` (and unit-tested in `packages/contracts/tests/contracts.test.ts#L838-L881`).
- **`packages/contracts/src/virtual-triage.ts`**:
  - `FORBIDDEN_PUBLIC_KEYS` (`L683-L709`) currently guards cost/markup/auth/contact keys (`unit_cost_cents`, `password_hash`, `phone_e164`, `email`, `tech_note`, etc.) — does **not** currently list `preferred_tech_user_id`, `available_tech_user_ids`, `tech_user_id`, or `tech_display_name`. (Note: if `PublicCustomerReviewDTOSchema` keeps `tech_user_id: null` and `PublicDriverSlotSchema` keeps `available_tech_user_ids: []` for backward compatibility, adding those key names to `FORBIDDEN_PUBLIC_KEYS` would break `assertNoForbiddenPublicKeys` if a test runs `collectObjectKeys` on `detail`, unless those keys are removed from the schemas or checked for empty/null values separately.)
- **`packages/db/migrations/0010_customer_companion_app.sql` & `packages/db/src/schema.ts` & `packages/db/src/seed.ts`**:
  - `mechanic_profiles` table (`0010_customer_companion_app.sql#L17-L48`, `schema.ts#L1250-L1268`) has `is_public`, `accepting_requests`, `bio`, `display_name`, `title`, `years_experience`, `ase_certifications`, `specialties`. RLS enabled & forced (`om_portal` strictly denied).
  - `appointments.preferred_tech_user_id` (`0010#L102`, `schema.ts#L957`).
  - `list_public_shops(...)` SQL RPC (`0010#L115-L254`) computes `mechanic_count` via `SELECT count(*) FROM public.mechanic_profiles mp JOIN public.users u ON u.id = mp.user_id WHERE mp.shop_id = s.id AND mp.is_public = true AND u.is_active = true` (`L206-L211`).
  - `packages/db/src/seed.ts` (`L2509-L2526`) seeds 2 `mechanic_profiles` rows with `is_public = true, accepting_requests = true` and 6 `customer_reviews` with `tech_user_id`. **Note:** `seed.ts` is expected to stay 0 diff (`SEED_ZERO_DIFF`), so API queries must NOT depend on `is_public = true` in seeded DB rows to work or stay private!

---

## 3. API Routes & Slot Availability Audit

> **Path Note:** `apps/api/src/lib/driver-scheduler.ts` **does not exist** in this repository. All public slot generation logic (`buildDriverSlotsForShop`, `WEEKDAY_KEYS`, `getLocalDateParts`, `parseHoursWindow`, `sanitizeBusinessHours`) resides in **`apps/api/src/routes/drivers.ts`** (`L75-L363`).

### 3.1 `apps/api/src/routes/drivers.ts`
| Lines | Function / Route | Privacy Leak / Coupling | Analysis & Required Behavior |
| :--- | :--- | :--- | :--- |
| `L210-L363` | `buildDriverSlotsForShop(...)` | Accepts `acceptingTechIds`, `shiftsByUser`, `approvedTimeOffByUser`, and `existingAppointments` with `tech_user_id` & `preferred_tech_user_id`. Computes `busyTechIds` (`L299-L303`), filters `availableTechIds` via `isTechScheduledForWindow` (`L305-L324`), and outputs `available_tech_user_ids: availableTechIds` (`L351`). | **Slot Availability Finding:** Currently `availableBays = Math.max(0, bayCap - overlapping.length)` (`L298`) and `available: availableBays > 0` (`L350`) are already calculated from `bayCount`, `businessHours`, `scheduleExceptionsByDate` (`CLOSED` / `MODIFIED_HOURS`), and overlapping non-cancelled/non-no-show appointments — **not** gated on `acceptingTechIds`. Removing `available_tech_user_ids` (emitting `[]`) and dropping `acceptingTechIds` / `shiftsByUser` / `approvedTimeOffByUser` / `tech_user_id` / `preferred_tech_user_id` from public slot generation preserves exact bay-capacity & holiday availability with zero individual tech schedule/PTO leakage. |
| `L386-L486` | `GET /v1/public/drivers/shops` | Calls `public.list_public_shops(...)` (`L439`) and forwards `mechanic_count: Number(row.mechanic_count ?? 0)` (`L475`). Does not aggregate anonymous `shop_certifications` or `shop_specialties`. | Must force `mechanic_count: 0` (regardless of `list_public_shops` DB rows) and attach anonymous `shop_certifications` (distinct sorted `AseCertificationCode[]` across active staff profiles), `shop_specialties` (distinct sorted specialties), and `tech_assignment_policy: 'SHOP_DISCRETION'` without exposing any individual tech IDs, names, counts, or bios. |
| `L488-L799` | `GET /v1/public/drivers/shops/:slug` | 1. Queries `mechanic_profiles` (`L525-L542`) where `mp.is_public = true AND u.is_active = true`.<br>2. Queries `techAggRes` (`L563-L583`) aggregating per-tech review ratings.<br>3. Builds `mechanics: PublicMechanicProfileDTO[]` (`L585-L609`) with `user_id`, `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`, `avatar_color`, `accepting_requests`, `rating_summary`.<br>4. Queries `reviewsRes` (`L611-L638`) selecting `cr.tech_user_id` and `LEFT JOIN mechanic_profiles mp ... mp.display_name AS tech_display_name` (`L628, L634, L643-L644`).<br>5. Queries `apptRes` selecting `tech_user_id, preferred_tech_user_id` (`L663-L674`) and passes `acceptingTechIds`, `shiftsByUser`, `approvedTimeOffByUser` into `buildDriverSlotsForShop` (`L677-L690`).<br>6. Returns `mechanic_count: mechanics.length` (`L778`) and `mechanics` (`L782`). | 1. Query active team `mechanic_profiles` (`JOIN users u ON u.id = mp.user_id WHERE u.is_active = true`) **solely** to roll up distinct anonymous `shop_certifications` and `shop_specialties` on `shop`.<br>2. Drop `techAggRes` completely.<br>3. Return `mechanics: []` and `mechanic_count: 0`, plus `tech_assignment_policy: 'SHOP_DISCRETION'`.<br>4. Scrub `reviews`: do not select/join `tech_user_id` or `mp.display_name`; force `tech_user_id: null` and `tech_display_name: null`.<br>5. Pass only `scheduled_start`, `scheduled_end`, `status`, and `schedulerCtx.exceptionsByDate` into `buildDriverSlotsForShop`; emit `available_tech_user_ids: []`. |

### 3.2 `apps/api/src/routes/booking.ts`
| Lines | Symbol / Route | Privacy Leak / Coupling | Analysis & Required Behavior |
| :--- | :--- | :--- | :--- |
| `L45` | `PublicBookingRequestBodySchema` | Accepts `preferred_tech_user_id: z.string().uuid().nullable().optional()`. | Keep field in schema as `z.string().uuid().nullable().optional()` (or `z.unknown()`) so route handler can fail closed with deterministic **`422 TECH_ASSIGNMENT_SHOP_ONLY`** whenever a non-null value is sent. |
| `L96-L156` | `GET /v1/public/book/:slug` | Selects `tech_user_id, preferred_tech_user_id` from `appointments` (`L114`), queries `mechanic_profiles WHERE is_public = true AND accepting_requests = true` (`L119-L124`), and passes `acceptingTechIds`, `shiftsByUser`, `approvedTimeOffByUser` to `buildDriverSlotsForShop` (`L126-L135`). | Select only `scheduled_start, scheduled_end, status` from `appointments`; omit `mechanic_profiles`, `shiftsByUser`, and `approvedTimeOffByUser`; pass only `exceptionsByDate` so `slots` contain `available_tech_user_ids: []` and open slots depend strictly on shop hours, holiday closures/modified hours, bay count, and existing shop appointments. |
| `L158-L479` | `POST /v1/public/book/:slug/requests` | 1. Checks `body.preferred_tech_user_id` (`L264-L316`): queries `mechanic_profiles` (`422 INVALID_PREFERRED_TECH`), checks `shiftsByUser`/`approvedTimeOffByUser` via `isTechScheduledForWindow` (`409 TECH_SLOT_UNAVAILABLE`), and checks `overlapRes` (`409 TECH_SLOT_UNAVAILABLE`).<br>2. Inserts `tech_user_id = body.preferred_tech_user_id ?? null` and `preferred_tech_user_id = body.preferred_tech_user_id ?? null` (`L412, L416, L428`).<br>3. Logs `preferred_tech_user_id` in `appendAuditLog` (`L452`). | 1. **Fail closed:** if `body.preferred_tech_user_id != null`, throw `new ApiError(422, 'TECH_ASSIGNMENT_SHOP_ONLY', 'Technician assignment is managed internally by the shop')` **before** querying `mechanic_profiles`, `shiftsByUser`, or `approvedTimeOffByUser` (preventing schedule/UUID probing).<br>2. Remove `tech_user_id, preferred_tech_user_id` from `overlapRes` (`L248-L259`).<br>3. Always insert `tech_user_id = null` and `preferred_tech_user_id = null` for public bookings.<br>4. Confirming/assigning a technician later remains strictly an authenticated shop staff action. |

### 3.3 `apps/api/src/routes/settings.ts`
| Lines | Route | Current Behavior | Required Behavior |
| :--- | :--- | :--- | :--- |
| `L1079-L1180` | `GET /v1/shop/mechanics` | Authenticated (`requireAuth`). Returns active team members joined with `mechanic_profiles` and per-tech review summaries, including `is_public` and `accepting_requests`. | Authenticated internal endpoint for Counter Settings (`Reviews & Team Skills`). Can continue returning internal certifications/specialties/bio/title/ratings for shop management. |
| `L1182-L1312` | `PATCH /v1/shop/mechanics/:userId` | Authenticated (`shop.settings_edit`). Saves `body.is_public` (`L1238`) and `body.accepting_requests` (`L1239`) directly to `mechanic_profiles` and audit logs them (`L1274-L1275`). | Keep saving internal `display_name`, `title`, `bio`, `years_experience`, `ase_certifications`, `specialties`, `avatar_color`, while **forcing `is_public = false` and `accepting_requests = false` server-side** regardless of request payload. |
| `L1314-L1369` | `GET /v1/shop/reviews` | Authenticated. Joins `mechanic_profiles` for `tech_display_name` internally for Counter moderation. | Internal Counter moderation only — safe to keep. |

### 3.4 `apps/api/src/routes/schedule-comms.ts`
| Lines | Route | Current Behavior | V1.30 Assessment |
| :--- | :--- | :--- | :--- |
| `L306-L325` | `GET /v1/appointments` | Authenticated. Joins `LEFT JOIN users pref_tech ON pref_tech.id = a.preferred_tech_user_id` (`L312, L319`). | Internal Counter schedule endpoint. New public bookings will always have `preferred_tech_user_id = null`; legacy historical rows (or seeded rows) may still have `preferred_tech_user_id` populated. |
| `L503-L573` | `POST /v1/appointments/:id/confirm` | Authenticated. Sets `tech_user_id = COALESCE($2, tech_user_id, preferred_tech_user_id)` (`L529`). | Internal shop-discretion confirmation: because public bookings store `preferred_tech_user_id = null`, `COALESCE($2, tech_user_id, preferred_tech_user_id)` assigns `body.tech_user_id` if staff picks one, or leaves `tech_user_id = null` until dispatch. (Optionally drop fallback to `preferred_tech_user_id` so legacy rows also dispatch solely at shop discretion, or leave as fallback if only internal.) |

### 3.5 Additional API Routes Discovered During Audit
| File & Lines | Route | Privacy Leak | Recommendation |
| :--- | :--- | :--- | :--- |
| `apps/api/src/routes/portal.ts#L781-L878` | `GET /v1/portal/:token/review-eligibility` | Selects `ro.lead_tech_user_id` and `mp.display_name AS tech_display_name` (`L796-L802`), returns `tech_user_id: ro.lead_tech_user_id` (`L870`) and `tech_display_name: ro.tech_display_name` (`L871`), and returns `existing_review` with `tech_user_id` & `tech_display_name` (`L840-L841`). | Scrub public/portal response: return `tech_user_id: null`, `tech_display_name: null` on both top-level eligibility payload and `existing_review`. |
| `apps/api/src/routes/portal.ts#L880-L1034` | `POST /v1/portal/:token/review` | Queries `mechanic_profiles.display_name` (`L991-L996`) and returns `tech_user_id: insertedRow.tech_user_id ?? null` and `tech_display_name` (`L1015-L1016`). | Keep internal `customer_reviews.tech_user_id` attribution column if needed for shop-internal KPIs, OR set `tech_user_id: null` and `tech_display_name: null` in the returned `PublicCustomerReviewDTO` (`L1015-L1016`) and omit the `mechanic_profiles` query (`L991-L996`). |
| `apps/api/src/routes/scheduler.ts#L212-L242, L304-L306` | `GET /v1/scheduler/workspace` | Authenticated internal endpoint. Checks `COALESCE(mp.is_public, false) AS is_public_mechanic` (`L219`) to include non-`TECH` users with public profiles in `techMembers`. | When `is_public` is forced `false`, `m.role_code === 'TECH' || m.has_explicit_schedule` continues to include all shop technicians cleanly. |

---

## 4. Web Routes, Components & API Client Audit

### 4.1 `apps/web/src/lib/api-client.ts`
- `L1752-L1753`: `AppointmentRecord` defines `preferred_tech_user_id?: string | null` and `preferred_tech_name?: string | null`.
- `L1821`: `PublicBookingSlot` defines `available_tech_user_ids?: string[]`.
- `L1837`: `PublicBookingShopResponse` defines `mechanics?: PublicMechanicProfileDTO[]`.
- `L1878`: `PublicBookingRequestInput` defines `preferred_tech_user_id?: string | null`.
- `L1902-L1903`: `PortalReviewEligibilityResponse` defines `tech_user_id: string | null` and `tech_display_name: string | null`.
- `L358-L362, L700-L704`: Re-exports `PublicDriverSlot`, `PublicShopDetailDTO`, `PublicShopDirectoryItemDTO` from `@openmechanic/contracts` (automatically picks up `shop_certifications`, `shop_specialties`, `tech_assignment_policy` once added to `drivers.ts`).

### 4.2 `apps/web/src/app/(drivers)/**` & `apps/web/src/app/drivers/manifest.webmanifest/route.ts`
| File & Lines | Exact Offending UI / Copy / State | V1.30 Remediation |
| :--- | :--- | :--- |
| `apps/web/src/app/(drivers)/layout.tsx#L5-L7` | Title: `'OpenMechanic Drivers — Estimates, Mechanics & Booking'`<br>Description: `'...book directly with ASE-certified mechanics.'` | Update to shop-centric copy (e.g. `'OpenMechanic Drivers — Estimates, Shops & Service Booking'`, `'...book service directly with trusted independent repair shops.'`). |
| `apps/web/src/app/drivers/manifest.webmanifest/route.ts#L8` | Description: `'...browse certified mechanics, and book open bay slots.'` | Update to shop-centric copy (`'...compare shop certifications, and book open service windows.'` — also avoid `"bay slots"` jargon per V1.29 `stage31-v129.spec.ts#L450`). |
| `apps/web/src/app/(drivers)/drivers/page.tsx#L148-L152` | Hero paragraph: `'Compare verified customer ratings, choose a certified technician, or preview non-binding Good / Better / Best ballpark pricing before booking an appointment.'` | Remove `'choose a certified technician'` -> e.g. `'Compare verified customer ratings, shop certifications, and transparent Good / Better / Best ballpark pricing before booking an appointment.'` |
| `apps/web/src/app/(drivers)/drivers/page.tsx#L373-L380` | Directory shop card badge renders `<Users /> {shop.mechanic_count} Technician(s)` (`L373-L380`). | Remove technician count badge (or replace with anonymous shop certification/specialty summary pills once `shop_certifications` / `shop_specialties` are added, plus `{shop.bay_count} Bay(s)`). |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L66, L158-L187, L225` | Holds `selectedTechId` state (`L66`), filters `filteredSlots` by `s.available_tech_user_ids.includes(selectedTechId)` (`L158-L165`), derives `selectedMechanic` (`L183-L187`), and sends `preferred_tech_user_id: selectedTechId` (`L225`). | Remove `selectedTechId`, `selectedMechanic`, and `available_tech_user_ids` filtering; `filteredSlots` simply uses `detail.slots.filter((s) => s.available)`; never send `preferred_tech_user_id`. |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L262` | Loading text: `'Loading shop storefront, certified technicians, and open bays...'` | Change to `'Loading shop storefront, certifications, and open service windows...'`. |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L395-L551` | `data-testid="driver-mechanics-list"` section: `'Choose Your Certified Mechanic (Optional)'`, `'Any Certified Mechanic'` (`mechanic-card-any`), and per-mechanic cards (`mechanic-card-${mech.user_id}`) showing avatar initials, `display_name`, `title`, `years_experience`, `rating_summary`, `bio`, `ase_certifications`, and `specialties`. | **Remove completely** and replace with `data-testid="driver-shop-credentials"` (`"Shop Certifications & Specialties"`) displaying anonymous `shop_certifications` ASE badges, `shop_specialties`, and a clear shop-discretion technician assignment notice. |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L688-L695` | Booking confirmation copy: `'...has logged your request' + (selectedMechanic ? \` with preferred technician ${selectedMechanic.display_name}\` : '')` | Remove `selectedMechanic` mention; state that the shop will assign the right certified technician and bay upon review. |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L730-L732, L778-L782` | Slot subtitle: `'with advisory-locked bay & technician capacity'` (`L731`). Empty slots copy: `'No open slots remain for the selected technician. Switch to Any Certified Mechanic or call the shop.'` (`L780-L781`). | Replace with shop-level bay availability copy without mentioning technician selection. |
| `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx#L1099-L1101` | Public review card renders `{rev.tech_display_name && (<span>· Tech: {rev.tech_display_name}</span>)}`. | **Remove** `Tech: ...` display from public review cards. |
| `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx` | Audited `L46-L75, L355-L440`: mentions `"mechanic inspection photos"` (`L67`) — no tech selection or profile links, clean of individual tech identities. | No privacy leak found (optional minor phrasing alignment if desired). |
| `apps/web/src/app/(drivers)/drivers/diagnose/page.tsx` & `DriverAppShell.tsx` & `DriverOnboardingBanner.tsx` | Audited all lines: no individual tech identities or selection copy. | Clean. |
| `apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx#L802-L803` | `'Carry this triage summary directly to a certified technician\'s schedule.'` | Update to `'Carry this triage summary directly into your appointment request.'` (removes implication of booking onto an individual tech's schedule). |
| `apps/web/src/components/drivers/VerifiedReviewCard.tsx#L124-L126` | Renders `{eligibility.tech_display_name ? \` · Serviced by ${eligibility.tech_display_name}\` : ''}` on `/approve/[token]`. | Remove `Serviced by ...` technician identity line from customer portal review card (and scrub `tech_display_name` at API layer). |

### 4.3 `apps/web/src/app/(portal)/book/[slug]/page.tsx`
- Audited lines `1-563`:
  - Does **not** render mechanic cards, does **not** filter by `available_tech_user_ids`, and does **not** send `preferred_tech_user_id` (`L153-L168`).
  - Confirmation copy (`L216`): `"{confirmation.shop_name} has received your service request and will assign a bay shortly."` (already shop-discretion!).
  - **Clean** — no customer tech selection UI or tech PII leaks in `book/[slug]/page.tsx`.

### 4.4 `apps/web/src/app/page.tsx`
| Lines | Element / Test ID | Current Copy | V1.30 Remediation |
| :--- | :--- | :--- | :--- |
| `L398` | Driver mode hero subtitle (`isDriverMode`) | `'Find trusted local mechanics, run a free symptom & price check, book online, or approve an estimate sent by your shop.'` | Replace `'Find trusted local mechanics'` with `'Find trusted local repair shops'`. |
| `L475-L479` | Driver mode card intro | `'Pick a service below to find nearby mechanics, get a free ballpark estimate range, or view an estimate sent by your shop.'` | Replace `'find nearby mechanics'` with `'find nearby repair shops'`. |
| `L483-L494` | `data-testid="driver-mode-directory-btn"` | Button text: **`Find Mechanics`** | Rename to **`Find Local Shops`** (or **`Find a Repair Shop`**) while preserving `data-testid="driver-mode-directory-btn"` (`stage13-v111.spec.ts#L271, L323` and `stage31-v129.spec.ts#L420` depend on this `testid`!). |
| `L1065-L1070` | Driver mode step 2 (`How OpenMechanic Drivers Works`) | **`2. Pick Verified Mechanics:`** `'Compare ASE certifications, verified customer reviews, warranty coverage, and live appointment times.'` | Rename to **`2. Compare Verified Shops:`** `'Compare shop ASE certifications, verified customer reviews, warranty coverage, and open appointment times.'` |
| `L1247-L1261` | `TECH` Launchpad tile `launchpad-tile-driver-preview` | `'Public Shop Listing'` / `'Preview how drivers see your shop profile and certifications.'` | Copy is already shop-level (`shop profile and certifications`); verify clean. |
| `L414-L429`, `L1497-L1510` | `book-service-online-cta`, `driver-app-cta` | `'Book Service Online'`, `'Explore Shops & Book'` (and `driver-app-card` description `'browse trusted local shops, check repair price ranges, read verified customer reviews, and book online'`). | Already shop-centric; preserve `data-testid`s for `stage13-v111.spec.ts#L242-L243` and `stage11-v19.spec.ts#L309-L310`. |

---

## 5. Counter Settings & Schedule UI Audit

### 5.1 `apps/web/src/components/drivers/MechanicProfilesSettingsSection.tsx`
| Lines | Current Behavior / UI | V1.30 Remediation |
| :--- | :--- | :--- |
| `L216-L405` | Renders **Public Mechanic Profiles (`/drivers/[slug]`)** card **FIRST**, before Verified Customer Reviews (`L408-L534`). | Reorder so **Verified Customer Reviews** (`data-testid="settings-customer-reviews"`) renders **FIRST**, followed by **Internal Technician Skills & Certifications (Private)** (`data-testid="settings-mechanic-profiles"`). |
| `L225-L234` | Title: `Public Mechanic Profiles (/drivers/[slug])`; subtitle: `Opt-in technician cards shown to drivers on your public storefront...`; badge: `{count} Published`. | Retitle as internal skills/certifications; explain that individual technician profiles, bios, and names are **never** shown publicly — only distinct shop-level ASE certifications & specialties roll up anonymously, and all dispatches stay under shop discretion. |
| `L269-L289, L318` | Labels say `Public Display Name`, `Public Title`, `Short Driver Bio (max 400 chars)`. | Relabel as internal (`Technician Label / Name`, `Role Title`, `Internal Notes / Bio (Private)`). |
| `L358-L386` | Renders `Published on /drivers` checkbox (`data-testid="mechanic-is-public-${m.user_id}"`) and `Accepting Slot Requests` checkbox. | **Remove both checkboxes** (and send `is_public: false, accepting_requests: false` in `handleSaveMechanic`, matching server-side enforcement). |
| `L158-L160, L397` | Toast: `'Saved public profile for ...'`; Button: `'Save Public Profile'`. | Change to `'Saved internal skills & certifications for ...'` and `'Save Team Skills'`. |

### 5.2 `apps/web/src/app/(counter)/counter/settings/page.tsx`
| Lines | Element / Test ID | Current Label / Behavior | V1.30 Remediation |
| :--- | :--- | :--- | :--- |
| `L1148` | `data-testid="settings-tab-integrations"` | Label: **`Team Bios & Status`** (previously `Team & Adapters` in V1.28, renamed in V1.29 and asserted in `stage31-v129.spec.ts#L671`). | Rename label to **`Reviews & Team Skills`** while preserving `key: 'integrations'` and `data-testid="settings-tab-integrations"` (used by `stage11-v19`, `stage29-v127`, `stage30-v128`, `stage31-v129`). |
| `L1937` | `<MechanicProfilesSettingsSection />` | Rendered below `Shop Team & Zero-Seat-Tax Roster` and `Built-In Tools & Connected App Status` inside `activeTab === 'integrations'`. | Preserved under `settings-tab-integrations` with updated internal-only section order & copy. |

### 5.3 `apps/web/src/app/(counter)/counter/schedule/page.tsx` & `counter/scheduler/page.tsx`
| File & Lines | Current Behavior / UI | V1.30 Remediation |
| :--- | :--- | :--- |
| `apps/web/src/app/(counter)/counter/schedule/page.tsx#L516-L520, L776-L780` | Renders `<Badge variant="accent" size="sm">Tech Req: {req.preferred_tech_name}</Badge>` on both Online Booking Requests (`L516-L520`) and Appointments (`L776-L780`). | Remove `Tech Req:` badge (or replace with shop-discretion internal tech/bay assignment controls for staff); note that new public bookings always have `preferred_tech_user_id = null` and `preferred_tech_name = null`. |
| `apps/web/src/app/(counter)/counter/schedule/page.tsx#L211-L231, L557-L584` | `handleConfirmOnlineRequest` assigns `bay_label` via `appointmentsApi.confirm(appt.id, { bay_label: chosenBay })`. | Internal bay & tech assignment stays strictly under shop discretion. |
| `apps/web/src/app/(counter)/counter/scheduler/page.tsx#L407-L411, L751-L755` | Copy: `Configure Mon–Sun operating hours, holiday closures, technician shifts & lunches, and PTO approvals — automatically enforced on live /drivers/[slug] booking slots.` (`L408-L410`) and `Configured lunch blocks remove only that technician from overlapping /drivers/[slug] booking slots.` (`L753-L755`). | Update copy so staff understand `/drivers/[slug]` booking slots reflect **shop operating hours, holiday closures, and shop bay availability** (whereas individual tech shifts, lunches, and PTO remain strictly internal capacity planning tools in `/counter/scheduler`). |

---

## 6. Existing API, Contract & E2E Tests Audit

### 6.1 Contract & API Tests
| File & Lines | Current Assertions Breaking Under V1.30 | Required Update |
| :--- | :--- | :--- |
| `packages/contracts/tests/contracts.test.ts#L936-L982` | Tests `PublicShopDetailDTOSchema` with `mechanic_count: 2` and `mechanics: []`. | Update fixture/assertions for new `shop_certifications`, `shop_specialties`, and `tech_assignment_policy: 'SHOP_DISCRETION'` fields on `PublicShopDirectoryItemDTOSchema` / `PublicShopDetailDTOSchema`. |
| `apps/api/tests/v19.test.ts#L252-L273` | Asserts `firstShop.mechanic_count >= 2`, `detail.mechanics.length >= 2`, `detail.slots[0]!.available_tech_user_ids.length >= 1`. | Assert `firstShop.mechanic_count === 0`, `detail.mechanics` is `[]`, `detail.shop.tech_assignment_policy === 'SHOP_DISCRETION'`, `detail.shop.shop_certifications.length >= 1`, `detail.slots[0]!.available_tech_user_ids` is `[]`, and zero tech names/UUIDs/bios leak in `detail` or `reviews`. |
| `apps/api/tests/v19.test.ts#L343-L428` | Selects `chosenSlot.available_tech_user_ids[0]`, sends `preferred_tech_user_id: chosenTechId`, expects `201` + `preferred_tech_user_id === chosenTechId`, sends competing booking expecting `409 TECH_SLOT_UNAVAILABLE`, and confirms expecting `tech_user_id === chosenTechId`. | Update test: sending `preferred_tech_user_id` must fail closed with **`422 TECH_ASSIGNMENT_SHOP_ONLY`**; booking without `preferred_tech_user_id` succeeds (`201`) with `preferred_tech_user_id: null` and `tech_user_id: null`; `DO_NOT_DRIVE` still forces `is_waiter: false`; internal confirm assigns `bay_label` (and optional staff-chosen `tech_user_id`) at shop discretion; also check `GET /v1/portal/:token/review-eligibility` & `POST /v1/portal/:token/review` scrub `tech_user_id: null` and `tech_display_name: null`. |
| `apps/api/tests/v19.test.ts#L509-L534` | Sends `is_public: true, accepting_requests: true` to `PATCH /v1/shop/mechanics/:userId`. | Assert server saves internal `years_experience` / `ase_certifications` / `specialties` while forcing `is_public === false` and `accepting_requests === false` (and `GET /v1/public/drivers/shops/:slug` still returns `mechanics: []`). |
| `apps/api/tests/v110.test.ts#L304-L400` | Sends `preferred_tech_user_id: seed.techAId` during lunch (`L339`) and approved PTO (`L395`) expecting `409 TECH_SLOT_UNAVAILABLE`. | Update assertions: public booking with `preferred_tech_user_id` fails closed with **`422 TECH_ASSIGNMENT_SHOP_ONLY`** (cannot probe lunch/PTO via public booking); holiday `CLOSED` exception still returns `409 SLOT_UNAVAILABLE`; internal `/v1/scheduler/workspace` still reflects lunch & PTO capacity internally. |

### 6.2 Playwright E2E Tests
| File & Lines | Current Assertions / Flows Affected by V1.30 | Required Update |
| :--- | :--- | :--- |
| `tests/e2e/stage11-v19.spec.ts#L353-L362` | Verifies `GET /api/v1/public/drivers/shops/:slug` leaks no `@shopa.local` emails. | Expand assertion to verify zero individual mechanic names (`Casey`, `Marcus`), bios, tech UUIDs (`seed.techAId`), `available_tech_user_ids` entries, or `tech_display_name` in public JSON payloads and DOM. |
| `tests/e2e/stage11-v19.spec.ts#L447-L465` | Waits for `driver-mechanics-list`, locates `mechanic-card-*` (excluding `mechanic-card-any`), and clicks a specific mechanic before selecting `driver-slot-0`. | Replace `driver-mechanics-list` / `mechanic-card-*` interaction with `driver-shop-credentials` visibility + shop-discretion notice check, then directly select `driver-slot-0` and submit booking (verifying `preferred_tech_user_id` is `null` / absent). |
| `tests/e2e/stage11-v19.spec.ts#L578-L586` | Clicks `settings-tab-integrations`, waits for `settings-mechanic-profiles` and `settings-customer-reviews`. | Preserve `settings-tab-integrations`, `settings-customer-reviews`, and `settings-mechanic-profiles` checks; assert customer reviews render **above** internal team skills and `Published on /drivers` checkbox is gone. |
| `tests/e2e/stage12-v110.spec.ts#L244-L250, L356-L366` | Reads `available_tech_user_ids` from `/api/v1/public/drivers/shops/:slug` (`L248`) and asserts approved PTO removes `seed.techAId` from `ptoDateSlots[i].available_tech_user_ids` (`L357-L365`). | **Update test:** assert `available_tech_user_ids` is `[]` on every public slot (PTO no longer leaks via public slot API!), while still verifying holiday closure removes `targetClosedDate` slots (`L294-L328`) and verifying `/counter/scheduler` capacity strip reflects the tech's approved PTO internally (`scheduler-capacity-strip`). |
| `tests/e2e/stage19-v117.spec.ts#L784-L904` | Tests `/drivers` -> `/drivers/onboarding` -> `/drivers/diagnose`. | Check copy compatibility (no reliance on removed mechanic-selection copy; all existing `testids` preserved). |
| `tests/e2e/stage29-v127.spec.ts#L500-L505` | Clicks `settings-tab-integrations`, waits for `settings-mechanic-profiles` and `'Add Shop Location'`. | Preserved cleanly as long as `data-testid="settings-tab-integrations"` and `data-testid="settings-mechanic-profiles"` remain on that tab. |
| `tests/e2e/stage30-v128.spec.ts#L642-L645` | Clicks `settings-tab-integrations`, waits for `settings-mechanic-profiles` and `'Add Shop Location'`. | Preserved cleanly as long as `data-testid="settings-tab-integrations"` and `data-testid="settings-mechanic-profiles"` remain on that tab. |
| `tests/e2e/stage31-v129.spec.ts#L420-L457, L671-L673` | 1. Checks `driver-mode-directory-btn` visibility (`L420`) and `/drivers` jargon sweep (`L444-L456`).<br>2. Asserts `settings-tab-integrations` innerText contains `'Team Bios & Status'` (`L671-L673`). | Update `L671-L673` expectation from `'Team Bios & Status'` to **`'Reviews & Team Skills'`**, and ensure new copy on `/` and `/drivers` passes the `L432-L456` jargon sweep (no `'RO-verified'`, `'bay slot'`, `'PWA'`, etc.). |

---

## 7. Complete Privacy Audit Checklist for V1.30 Implementation

1. **`packages/contracts/src/enums.ts`** & **`packages/db/src/seed.ts`**: 0 diff verified and preserved.
2. **Public Directory & Storefront (`GET /v1/public/drivers/shops`, `GET /v1/public/drivers/shops/:slug`)**:
   - `mechanic_count: 0`, `mechanics: []`, `tech_assignment_policy: 'SHOP_DISCRETION'`.
   - Anonymous rolled-up `shop_certifications` and `shop_specialties` only.
   - Public `reviews` have `tech_user_id: null`, `tech_display_name: null`.
   - `slots` have `available_tech_user_ids: []` and depend only on shop business hours, holiday/modified-hours exceptions, bay count, and active shop appointments.
3. **Public Booking (`GET /v1/public/book/:slug`, `POST /v1/public/book/:slug/requests`)**:
   - `GET` omits `mechanic_profiles`, shifts, and PTO; emits `available_tech_user_ids: []`.
   - `POST` fails closed with `422 TECH_ASSIGNMENT_SHOP_ONLY` on any non-null `preferred_tech_user_id`; always writes `preferred_tech_user_id = null`, `tech_user_id = null`.
4. **Customer Approval & Review Portal (`GET /v1/portal/:token/review-eligibility`, `POST /v1/portal/:token/review`, `VerifiedReviewCard.tsx`)**:
   - Scrubs `tech_user_id: null`, `tech_display_name: null`, and removes `"Serviced by <name>"`.
5. **Settings (`PATCH /v1/shop/mechanics/:userId`, `MechanicProfilesSettingsSection.tsx`, `counter/settings/page.tsx`)**:
   - Server forces `is_public = false`, `accepting_requests = false`.
   - UI places `settings-customer-reviews` first, `settings-mechanic-profiles` second (internal skills & certifications only, no publish/accepting-requests checkboxes), and renames `settings-tab-integrations` to `Reviews & Team Skills`.
6. **Public Web Copy & UI (`(drivers)/**`, `manifest.webmanifest`, `page.tsx`, `VirtualDiagnosisWidget.tsx`)**:
   - Removes `driver-mechanics-list`, `mechanic-card-*`, `selectedTechId`, `Tech: <name>`, `"Find Mechanics"`, `"Pick Verified Mechanics"`, and `"X Technicians"` badge.
   - Adds `driver-shop-credentials` with anonymous ASE certifications, shop specialties, and shop-discretion dispatch notice while preserving `stage13-v111` & `stage31-v129` `data-testid`s and zero-jargon guarantees.
