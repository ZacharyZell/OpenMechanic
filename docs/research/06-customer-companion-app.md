# OpenMechanic V1.9 Research: Customer Companion App (`/drivers`)

**Owner:** `driver-ux-researcher`  
**Target Artifact:** `docs/research/06-customer-companion-app.md`  
**Audience:** `@driver-architect`, `@critic-gate`, `@coordinator`, and V1.9 Engineering Swarm  
**Scope:** Primary-source UX, regulatory, security/privacy, and responsive PWA research for OpenMechanic V1.9's **Customer Companion App (`/drivers`)** across four pillars:
1. **Consumer Auto-Repair App UX Patterns** (RepairPal, Openbay, YourMechanic): shop discovery, mechanic profiles with ASE certifications & 4-category ratings, live per-mechanic & bay availability slots, and Boomer-proof visual symptom-to-ballpark virtual estimates (`Good / Better / Best` Economy / OE-Equivalent / OEM retail part tiers).
2. **Legal & Regulatory Guardrails for Online Virtual Pre-Diagnoses**: California BAR `16 CCR § 3353` & `B&P Code § 9884.9` non-binding preliminary virtual assessment disclaimers, mandatory hands-on inspection wording, deterministic driveability safety warnings (`DO_NOT_DRIVE` vs. `SERVICE_SOON` vs. `ROUTINE`), and strict OEM repair flowchart / copyrighted procedure non-redistribution.
3. **Privacy, Wholesale-Cost Redaction, & Anti-Sybil Review Integrity**: Strict field redaction across `/v1/public/drivers/*`, `om_portal` least-privilege + audited `SECURITY DEFINER` RPCs, `seedTwoShops()` isolation, and RO/token-verified customer reviews with `UNIQUE (shop_id, ro_id)` anti-Sybil enforcement.
4. **Mobile PWA Installability & Responsive Cover/Foldable Ergonomics**: `344px` narrow foldable cover screens, `720px` tablets, `1440px` desktops, Daylight & Under-Lift WCAG 2.2 contrast compliance, `beforeinstallprompt` + iOS Safari Add-to-Home-Screen guidance, and `44px+` touch targets.

---

## Executive Summary & Baseline Codebase Audit

### What OpenMechanic Already Has (Inspected Baseline)
OpenMechanic V1.1–V1.8 already provides a strong, security-hardened foundation for customer-facing experiences, but it is currently **single-shop and link-only**:
1. **Public Online Booking (`apps/api/src/routes/booking.ts`, `packages/db/migrations/0005_retention_booking_and_backups.sql`, `apps/web/src/app/(portal)/book/[slug]/page.tsx`):**
   - `public.resolve_public_booking_shop(TEXT)` is an audited `SECURITY DEFINER` RPC (`SET search_path = pg_catalog, public`, granted to `om_portal, om_app`) returning non-PII shop profile columns (`shop_id`, `name`, `phone`, `address`, `timezone`, `state_code`, `warranty_terms_text`) when `online_booking_enabled = true`.
   - **Current V1.4 gaps to upgrade in V1.9:**
     - `buildUpcomingSlotWindows()` in `booking.ts` hardcodes 4 fixed UTC slot times (`15:30`, `17:30`, `20:00`, `22:00` UTC) and a hardcoded `4` bay count (`Math.max(0, 4 - overlappingCount)`), ignoring `shops.timezone`, `shops.bay_labels_jsonb` (added in `0009_setup_specs_and_fleet_ar.sql`), lead-time buffers, and per-mechanic (`tech_user_id`) availability.
     - No multi-shop discovery directory (`/drivers`), no public mechanic profiles/ASE badges/verified reviews, and no guided symptom-to-ballpark virtual estimator.
     - `POST /v1/public/book/:slug/requests` returns `appointment: out` including `customer_phone` and `customer_id`/`vehicle_id` in the immediate response, and has no atomic slot-capacity lock or `DO_NOT_DRIVE` safety triage.
2. **Digital Estimate & Inspection Portal (`apps/api/src/routes/portal.ts`, `packages/contracts/src/entities.ts`, `apps/web/src/components/portal/CustomerPortalClient.tsx`):**
   - `public.resolve_approval_token(BYTEA)` (`0002_rls_and_triggers.sql`) resolves SHA-256 hashed tokens via `om_portal` to `{ shop_id, ro_id, ro_revision_id }` without exposing table grants.
   - `toPortalApprovalDTO()` (`packages/contracts/src/entities.ts:1083–1206`) sets OpenMechanic's gold standard for strict Zod `.strict()` projection: stripping `unit_cost_cents`, `core_cost_cents`, `vendor_id`, `flagged_hours`, `tech_note`, and GP% before sending JSON to the browser.
   - `POST /v1/portal/:token/authorize` records immutable `authorization_events` (`PORTAL_ESIGN`) with `idempotency_keys` (`PORTAL_AUTH`) and `old_parts_return_pref` compliance.
3. **Design System & PWA Shell (`apps/web/src/app/(portal)/layout.tsx`, `apps/web/src/styles/tokens.css`, `apps/web/src/app/globals.css`, `apps/web/src/app/manifest.ts`, `apps/web/public/sw.js`):**
   - `(portal)/layout.tsx` applies `.density-portal` (`--hit-min: 48px`, `--hit-primary: 52px`, `--target-gutter: 12px`), `min-h-safe-screen` (`100dvh`), `overflow-x-clip`, `.safe-pt`, and `ThemeToggle` (`daylight` / `underlift`).
   - `globals.css` enforces `font-size: 16px` on form controls at `max-width: 768px` (preventing iOS Safari auto-zoom) and `.sticky-safe-bottom`.
   - **Current PWA gap for `/drivers`:** `apps/web/src/app/manifest.ts` hardcodes `start_url: '/'` and `name: 'OpenMechanic — Shop Management & Bay DVI'`. A driver installing the Consumer Companion App from `/drivers` needs a consumer-scoped manifest (`start_url: '/drivers'`, `scope: '/drivers'`) plus an explicit `beforeinstallprompt` / iOS Add-to-Home-Screen guidance UI.

### Key Strategic Conclusions for V1.9
1. **Progressive "Boomer-Proof" Funnel:** Pair RepairPal's trust/warranty clarity, Openbay's structured symptom/amenity discovery, and YourMechanic's ASE-certified mechanic profiles into a 3-tap flow: **Vehicle & Visual Symptom $\rightarrow$ Safety Triage + `Good / Better / Best` Ballpark Range $\rightarrow$ Mechanic/Bay Slot Booking**.
2. **Strict Non-Binding Legal Boundary:** Every virtual pre-diagnosis response and screen must carry prominent CA BAR `16 CCR § 3353` / `B&P Code § 9884.9` non-binding preliminary estimate wording, mandatory hands-on inspection disclosure, part-condition labels, and deterministic `DO_NOT_DRIVE` / `SERVICE_SOON` / `ROUTINE` safety triage.
3. **Zero-Leakage Public Architecture:** All `/v1/public/drivers/*` endpoints must use `om_portal` + audited `SECURITY DEFINER` RPCs for cross-tenant discovery/token verification, strict Zod `.strict()` DTO mappers (mirroring `toPortalApprovalDTO`), `BigInt` retail-only pricing math, and `UNIQUE (shop_id, ro_id)` RO-verified review anti-Sybil enforcement.

---

## Pillar 1: Consumer Auto-Repair App UX Patterns

### 1.1 Competitor Benchmarking: RepairPal, Openbay, and YourMechanic

| Capability | RepairPal | Openbay | YourMechanic | OpenMechanic `/drivers` V1.9 Blueprint |
| :--- | :--- | :--- | :--- | :--- |
| **Core Model** | Certified shop directory + Fair Price Estimator ([RepairPal](https://repairpal.com/)) | Multi-shop quote-comparison marketplace ([Openbay](https://www.openbay.com/)) | Mobile mechanic dispatch with named tech profiles ([YourMechanic](https://www.yourmechanic.com/)) | **Self-hosted / multi-shop driver portal** backed directly by each shop's live bays, techs, and pricing matrices |
| **Trust Signals** | "RepairPal Certified" badge, explicit warranty guarantee (`12/12` or `24/24`), localized parts/labor breakdown | Side-by-side shop reviews, distance, amenities (shuttle, Wi-Fi, dropbox), digital service history | Technician photo, years experience, **ASE Master / A1–A8 badges**, verified job count, star rating | **Shop BAR/State Reg # + Warranty terms + ASE-badged Mechanic Profiles + RO-Verified 4-category reviews** |
| **Estimator UX** | YMMT + service picker $\rightarrow$ ZIP-localized price range | Vehicle + service/symptom $\rightarrow$ competing shop estimates | Vehicle + symptom/service tree $\rightarrow$ upfront flat quote + parts tier | **Visual Symptom Cards + NHTSA VIN/YMM** $\rightarrow$ **`Good / Better / Best`** retail ballpark range + NHTSA recalls |
| **Scheduling** | Appointment request / shop calendar handoff | Shop availability window selection | Real-time per-mechanic calendar slot picker | **Live shop-timezone bay + per-mechanic slot windows** computed from `shops.bay_labels_jsonb` & `appointments` |
| **Key UX Pitfall to Avoid** | No live bay/tech slot feedback before submitting lead | Quote-bidding delays; users wait for shops to reply instead of booking immediately | Mobile-only assumptions ignore brick-and-mortar bays, loaners, and lifts | **Instant ballpark + instant slot booking** without waiting for manual advisor callbacks, while keeping BAR non-binding guardrails |

### 1.2 Shop Discovery (`/drivers`)
Drivers opening `/drivers` (either via a shop's QR/SMS link or the multi-shop directory) need immediate clarity without account creation walls:
1. **Zero-Login Discovery Entry:** Browse participating shops (`online_booking_enabled = true`) filtered by **city/ZIP/proximity**, **service category** (Brakes, Diagnostics/CEL, Maintenance, Cooling/AC, Suspension, Hybrid/EV), **amenities** (Waiter Lounge, Wi-Fi, Shuttle/Loaner, After-Hours Key Drop), and **minimum verified rating**.
2. **Pure-SQL Geo-Ranking (Zero PostGIS):** Reuse the exact bounded-box B-tree pre-filter + clamped Haversine SQL pattern documented in `docs/research/04-parts-marketplace-and-monetization.md` (§ 2.2) over `shops(latitude, longitude)` (`0008_parts_marketplace_and_job_intel.sql`). When a user skips location or only one shop exists (single-shop self-hosted install), gracefully auto-focus that shop or sort alphabetically + by next available slot.
3. **At-a-Glance Shop Card (`344px`–`1440px`):**
   - Shop logo (`/v1/public/shops/:shopId/logo`), shop name, city/address, distance (`4.2 mi`, `tabular-nums`).
   - Trust strip: `BAR / State Reg #` badge (`state_reg_label` + `state_reg_number` if set), `Warranty` pill (e.g., `24 mo / 24k mi`), and **RO-Verified Rating** (`★ 4.9 (42 verified visits)` or `New Shop` when `0` reviews).
   - **Next Available Slot** chip (e.g., `Next: Tomorrow 8:30 AM`) + 2 primary CTAs (`48px` height): **`Estimate & Book`** and **`View Shop & Techs`**.

### 1.3 Mechanic Profiles with ASE Certifications, Ratings & 4-Category Breakdowns
Consumer repair anxiety centers on *"Who is actually touching my car, and are they qualified?"* Following YourMechanic's transparency model—while strictly protecting employee PII—shops can publish opt-in public technician cards:
1. **Public-Safe Mechanic Profile Fields:**
   - `display_name`: Public label only (e.g., `"Marcus R."` — never raw `users.email`, `password_hash`, `pin_hash`, `hourly_base_rate_cents`, or `flat_rate_cents`).
   - `title`: e.g., `"Master Automotive Technician"`, `"Lead Diagnostic Specialist"`.
   - `years_experience`: `SMALLINT` (e.g., `12 yrs`).
   - `specialties`: Array of plain-English tags (`["Brakes & Suspension", "Check Engine & Electrical", "Hybrid / EV"]`).
   - `ase_certifications`: Structured JSONB / enum list of verified **ASE (National Institute for Automotive Service Excellence)** credentials ([ASE Certification Areas](https://www.ase.com/test-series)):
     - Core Auto (`A1` Engine Repair, `A2` Automatic Transmission, `A3` Manual Drive Train, `A4` Suspension & Steering, `A5` Brakes, `A6` Electrical/Electronic Systems, `A7` Heating & Air Conditioning, `A8` Engine Performance, `A9` Light Vehicle Diesel)
     - Advanced / Specialty (`L1` Advanced Engine Performance, `L3` Light Duty Hybrid/EV, `G1` Auto Maintenance & Light Repair, `C1` Service Consultant, `MASTER_A1_A8` Master Automobile Technician).
     - Each badge displays the code + plain-English tooltip/label (e.g., `ASE A5 · Brakes Certified`) so non-car-enthusiast drivers immediately understand what it means!
   - `bio_short`: Max 240 chars, shop-reviewed public summary.
2. **4-Category Verified Rating Breakdown (1.0–5.0 stars, `tabular-nums`):**
   Both shop-level and per-mechanic ratings break down into four concrete consumer trust dimensions (stored as `SMALLINT 1..5` columns on each RO-verified review):
   - **Communication & Clarity** — *"Did the shop/tech explain findings clearly with photos/plain English?"*
   - **Price Transparency** — *"Did the final bill match the approved written estimate with zero surprise charges?"*
   - **Workmanship & Fix Accuracy** — *"Was the problem fixed right on the first visit?"*
   - **Timeliness & Updates** — *"Was the vehicle ready when promised or updated proactively?"*
   Each category renders a compact horizontal progress bar + numeric score (`4.9 / 5.0`) alongside total verified RO count, preventing single-number opacity.

### 1.4 Live Per-Mechanic & Bay Availability Slots
Inspecting `apps/api/src/routes/booking.ts:72–155` revealed that existing `buildUpcomingSlotWindows()` uses hardcoded UTC hours (`15:30`, `17:30`, `20:00`, `22:00`), ignores `shops.timezone`, ignores `shops.bay_labels_jsonb`, and ignores technician assignments. V1.9 should replace this with a deterministic **Shop-Timezone Bay & Mechanic Slot Engine**:
1. **Shop-Configured Capacity & Hours:**
   - Derive total bay count dynamically from `shops.bay_labels_jsonb` (`jsonb_array_length(...)`, fallback `4`) or an explicit `public_booking_bays` / `shop_hours_jsonb` configuration (default Mon–Fri `08:00–17:00`, Sat `08:30–14:00`, Sun closed in **`shops.timezone`** using `Intl.DateTimeFormat` / PostgreSQL `AT TIME ZONE`).
   - Enforce a **minimum lead-time buffer** (e.g. `now() + 90 minutes` so drivers cannot book a slot that starts in 5 minutes).
2. **Bay Overlap Subtraction:**
   - Query active `appointments` (`status NOT IN ('CANCELLED', 'NO_SHOW')`) in the `[rangeStart, rangeEnd]` window.
   - `available_bays = Math.max(0, totalBays - overlappingAppointmentsCount)`.
3. **Per-Mechanic Availability Overlay (`preferred_tech_user_id`):**
   - When the customer filters by or selects a specific public mechanic (or chooses **"Any Certified Mechanic — Earliest Slot"**):
     - A slot is marked `tech_available = true` only if `available_bays > 0` **AND** that specific `tech_user_id` has zero overlapping active `appointments` (`tech_user_id = $techId`) and zero conflicting scheduled RO commitments in that window.
     - Store `preferred_tech_user_id` on the created `REQUESTED` appointment (`appointments.tech_user_id`) so the Service Advisor sees the driver's requested technician immediately on the Counter Schedule board!
4. **Concurrency-Safe Booking Submission:**
   - Inside `POST /v1/public/drivers/shops/:slug/book`, acquire `pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext($shopId || ':' || $slotStartIso))` and re-verify bay + optional `tech_user_id` capacity before `INSERT INTO appointments`, returning `409 SLOT_UNAVAILABLE` with fresh next-available slots if another driver grabbed the last bay milliseconds earlier.

### 1.5 "Boomer-Proof" Visual Symptom-to-Ballpark Virtual Estimates (`Good / Better / Best`)
A major failure mode of automotive apps is forcing everyday drivers to pick technical repair line items (*"Replace front brake pads, resurface/replace rotors, flush DOT 4 fluid"*). A **Boomer-proof UX** meets drivers where they are—using plain-English sensory cues, large tap targets, and progressive disclosure:

1. **Step 1 — Big Visual Symptom Cards (6 Primary Categories, `>= 64px` card height, icon + bold title + 1-line sensory examples):**
   - **Brakes & Stopping** (`OctagonAlert` / brake cue): *"Squealing, grinding, pulsing pedal, brake light on"*
   - **Check Engine / Warning Lights** (`AlertTriangle` / `Cpu`): *"Check Engine light on/flashing, rough idle, stalling"* (includes optional **OBD-II Code Entry** e.g. `P0420`, `P0300` for drivers who scanned at an auto parts store!)
   - **Overheating, Leaks & A/C** (`Thermometer` / `Droplets`): *"Temp gauge high, steam, puddle under car, warm A/C"*
   - **Battery, Starting & Electrical** (`BatteryCharging` / `Zap`): *"Slow crank, clicking noise, battery light, dead battery"*
   - **Noise, Shake & Steering** (`Compass` / `Activity`): *"Clunk over bumps, pulling to one side, wheel vibration"*
   - **Routine Maintenance & Tires** (`Wrench` / `CalendarCheck`): *"Oil change, 30k/60k/90k service, wipers, filters, tires"*
2. **Step 2 — 1-Tap Follow-Up Clarifier (Max 2–3 Plain Questions):**
   - Example for *Brakes & Stopping*:
     - *"What do you notice?"* $\rightarrow$ `[High-pitched squeak]` `[Metal-on-metal grinding]` `[Shaking steering wheel]` `[Spongy/low pedal]`
     - *"How long has this happened?"* $\rightarrow$ `[Just started]` `[Weeks]` `[Sudden today]`
3. **Step 3 — Frictionless Vehicle Selector:**
   - **Year / Make / Model** dropdowns or **17-char VIN** input (which calls public-domain **NHTSA vPIC** `DecodeVinValuesExtended` and **NHTSA Recalls** `recallsByVehicle` to show any open safety recalls for that exact vehicle!).
   - Optional `mileage` and `waiter` preference (`"Wait at shop"` vs. `"Drop off vehicle"` — disabled/warned if `DO_NOT_DRIVE` triggers).
4. **Step 4 — `Good / Better / Best` Retail Ballpark Estimate Cards:**
   Aligning directly with `jobs.option_tier` (`'GOOD' | 'BETTER' | 'BEST'` in `0001_initial_schema.sql:502`) and `part_interchange_codes.brand_tier` (`'ECONOMY' | 'OE_EQUIVALENT' | 'OEM'` in `0008_parts_marketplace_and_job_intel.sql:74`), present **3 clear horizontal/stacked comparison cards** with **100% transparent retail-only ranges** (`$Low – $High` in `tabular-nums`, computed via `BigInt` cents):

   | Tier Badge | Consumer Label | Part Grade (`brand_tier`) | Part Condition Label | Typical Warranty | How Pricing Range Is Derived (Server-Side Only) |
   | :--- | :--- | :--- | :--- | :--- | :--- |
   | **GOOD** | **Value / Economy** | `ECONOMY` | `New Aftermarket (Economy)` | `12 mo / 12,000 mi` | Shop `labor_matrices` retail rate $\times$ `[min_hrs, max_hrs]` + Economy retail range (marked up via `parts_matrices`, **never** exposing cost) |
   | **BETTER** *(Recommended)* | **OE-Equivalent** | `OE_EQUIVALENT` | `New OE-Grade (Factory Supplier)` | `24 mo / 24,000 mi` | Shop `labor_matrices` retail rate $\times$ `[min_hrs, max_hrs]` + Tier-1 OE-Equivalent retail range (e.g. Akebono, Bosch, Denso) |
   | **BEST** | **Genuine OEM** | `OEM` | `New Genuine OEM` | `24–36 mo / Unlimited or 36k mi` | Shop `labor_matrices` retail rate $\times$ `[min_hrs, max_hrs]` + Genuine Dealer OEM retail range |

   - **Strict Redaction Rule:** Each tier card displays only `labor_range_cents`, `parts_range_cents`, `estimated_fees_tax_cents` (if applicable or noted *"plus applicable shop supplies & tax"*), `total_range_cents`, `estimated_hours_range`, `part_condition_label`, and `warranty_label`. **Zero wholesale cost, GP%, or vendor identity ever leaves the server.**

---

## Pillar 2: Legal & Regulatory Guardrails for Online Virtual Pre-Diagnoses

### 2.1 California BAR `16 CCR § 3353` & Business & Professions Code `§ 9884.9` Compliance

Under California's Automotive Repair Act (**Bus. & Prof. Code § 9884.9**) and **16 CCR § 3353** ([Cornell LII — 16 CCR § 3353](https://www.law.cornell.edu/regulations/california/16-CCR-3353); [CA BAR Write It Right Guide](https://www.bar.ca.gov/ar-writeitright)), an Automotive Repair Dealer (ARD) must deliver a **written estimate** (electronic or paper) listing estimated parts and labor for a specific job and obtain customer **prior authorization** before beginning work or charging in excess of the estimate:
- **Parts Condition Presumption (`16 CCR § 3353`):** Every part on an estimate is legally presumed **NEW** unless explicitly identified as `USED`, `REBUILT`, or `RECONDITIONED`.
- **Teardown Estimates (`16 CCR § 3353(c)`):** If diagnosis requires physical disassembly, the shop must provide a teardown estimate specifying teardown cost/scope, reassembly cost, parts destroyed during teardown (gaskets/seals), whether the vehicle can be restored, and maximum reassembly time before disassembling.
- **No Unapproved Overruns:** A shop cannot exceed an authorized written estimate without contacting the customer and recording a new authorization (`authorization_events` in OpenMechanic).

**Why Virtual Pre-Diagnosis Creates Legal Risk Without Guardrails:**
If a customer perceives an online symptom-to-ballpark range as a binding `16 CCR § 3353` written estimate, the shop faces BAR citation risk or consumer disputes whenever physical inspection reveals additional faults (e.g., a customer clicks "Brake Squeak" expecting `$280` pads, but physical inspection shows frozen calipers and scored rotors).

#### Mandatory Legal Requirements for OpenMechanic V1.9 (`/drivers`)
1. **Non-Binding Preliminary Assessment Disclaimer (API + UI + Confirmation):**
   Every `/v1/public/drivers/estimate` payload **must** include a `legal_disclaimer` object (`version`, `compliance_profile`, `text`), and the UI **must** render it prominently *above* the `Good / Better / Best` price cards and inside the booking confirmation screen:
   > **"PRELIMINARY VIRTUAL ASSESSMENT — NOT A BINDING WRITTEN ESTIMATE (CA BAR 16 CCR § 3353 / B&P § 9884.9):** This ballpark range is an unverified preliminary guide generated from customer-reported symptoms and typical service ranges. It is **not** a binding written estimate or authorization to perform repairs. A certified technician must perform a hands-on physical inspection (and, if disassembly is needed, a separate written teardown estimate under 16 CCR § 3353(c)) before issuing a formal itemized written estimate for your approval."
2. **Mandatory Hands-On Inspection & Approval Link Wording:**
   - Clearly explain the real workflow: *"1. Reserve your bay/mechanic slot $\rightarrow$ 2. Technician performs hands-on physical inspection & digital photos $\rightarrow$ 3. You receive a binding written estimate via OpenMechanic Digital Approval (`/approve/:token`) to review and e-sign before any repair begins."*
   - Never reuse `PORTAL_ESIGN` authorization language or `authorization_events` tables for virtual ballpark selections! Selecting `BETTER` in `/drivers` only records `preferred_tier` / `virtual_estimate_summary` in the booking request (`appointments.notes` / structured metadata) for the advisor's intake review.
3. **Explicit Part-Condition & Sublet Disclosures:**
   - Every `Good / Better / Best` tier card must render an explicit part-condition badge (`NEW AFTERMARKET`, `NEW OE-EQUIVALENT`, `GENUINE OEM`, or `REMANUFACTURED` if applicable) and state *"Final part condition (New / OEM / Rebuilt / Used) and exact taxes/shop fees will be itemized on your written shop estimate prior to work."*

### 2.2 Deterministic Driveability Safety Triage (`DO_NOT_DRIVE` / `SERVICE_SOON` / `ROUTINE`)

To protect drivers from catastrophic mechanical failure and protect shops from negligent-advice liability, symptom & DTC triage must use a **deterministic, rule-based safety classifier** (no generative AI guesswork):

| Safety Level | Trigger Symptoms, Physical Cues & NHTSA/DTC Signals | Mandatory UI Presentation & Booking Rules |
| :--- | :--- | :--- |
| **`DO_NOT_DRIVE`** | - **Brakes:** Metal-on-metal grinding, brake pedal goes to floor / sudden loss of stopping power, red `BRAKE` warning light + fluid leak.<br>- **Engine / Cooling:** Temperature gauge in red zone, steam/smoke from hood, knocking/rod-knock sound, zero oil pressure warning.<br>- **Major Fluid Leaks:** Active dripping fuel smell/puddle, bright green/pink/orange coolant pour, red transmission/power-steering spray, dark oil stream.<br>- **Steering / Suspension:** Sudden severe steering pull/play, clunking wheel/axle wobble, broken spring/control arm.<br>- **OBD-II / Recall:** Flashing Check Engine Light (catalyst-damaging severe misfire), or NHTSA Open Recall with **`ParkIt === true`** or **`ParkOutSide === true`**. | - **Full-width Crimson Alert Card** (`--urgent-bg` / `--urgent-fg` / `--urgent-solid`, `OctagonAlert` icon + `DO NOT DRIVE — SAFETY HAZARD`).<br>- Explicitly warns: *"Driving this vehicle may risk loss of control, fire, or severe engine/brake damage. Arrange a tow rather than driving to the shop."*<br>- Prominent **`Call Shop Now (Tow / Drop-Off)`** `tel:` action (`48px+`).<br>- Automatically unchecks `"Wait at shop (Waiter)"` and flags `safety_triage_level = 'DO_NOT_DRIVE'` on the booking request so the advisor sees an urgent red badge immediately! |
| **`SERVICE_SOON`** | - Steady Check Engine Light (`MIL`, non-flashing, e.g. `P0420`, `P0456`, `P0171`).<br>- High-pitched brake wear squeak (early wear indicator, normal pedal).<br>- Slow engine crank / weak battery / alternator warning without stall.<br>- A/C blowing warm, minor damp seepage (no active drip), mild vibration at speed.<br>- Standard NHTSA Open Recall (`ParkIt === false`). | - **Amber Warning Card** (`--monitor-bg` / `--monitor-fg`, `AlertTriangle` icon + `SERVICE SOON — SCHEDULE WITHIN 3–7 DAYS`).<br>- Advises limiting highway/towing loads and booking a diagnostic inspection promptly. |
| **`ROUTINE`** | - Scheduled oil/filter change, tire rotation, cabin/engine air filter, wiper blades, state/safety inspection, mileage interval (`30k / 60k / 90k`), pre-trip check. | - **Calm Cobalt/Slate Info Card** (`--dispatch-inprogress-bg` / `--dispatch-inprogress-fg`, `CheckCircle2` icon + `ROUTINE MAINTENANCE — SAFE TO DRIVE`). |

### 2.3 Copyright & IP Guardrails — Zero OEM Repair Flowchart Redistribution

Extending OpenMechanic's legal posture from `docs/research/05-job-intel-and-dispatch-ux.md` (§ 1.1):
1. **Allowed Public Knowledge Sources:**
   - **Original General Automotive Engineering Symptom Trees** (`17 U.S.C. § 102(b)`): Factual cause-and-effect mappings authored cleanly for OpenMechanic (e.g., *"Brake grinding $\rightarrow$ Inspect pad lining thickness, rotor scoring, and caliper slide pins"*).
   - **SAE J2012 Generic OBD-II Classification:** Existing `classifySaeJ2012Dtc()` (`packages/contracts/src/job-intel.ts`) for generic `P0/P2/C0/B0/U0` subsystem hints (e.g., `P0420` $\rightarrow$ *"Powertrain · Catalyst / Emissions System"*). Note: For manufacturer-specific `P1/C1/B1/U1` codes entered by a driver, show **only** generic system identification (*"Manufacturer-Specific Powertrain Code — Requires Shop Bi-Directional Scan"*), never proprietary OEM definitions or flowcharts.
   - **NHTSA Public-Domain Open Recalls (`17 U.S.C. § 105`):** Live/cached lookup via `api.nhtsa.gov/recalls/recallsByVehicle` surfacing `NHTSACampaignNumber`, `Component`, `Summary`, `Remedy`, `ParkIt`, `ParkOutSide` (already implemented in `NhtsaVehicleProvider`).
2. **Strictly Prohibited on `/v1/public/drivers/*`:**
   - **Never** expose `shop_fsm_documents` (tenant-uploaded OEM factory PDFs).
   - **Never** expose `job_intel_playbooks` (`tech_steps_jsonb`, `pre_bid_gotchas`, `likely_causes_jsonb`) or `tech_time_entries` internal efficiency medians—those are shop-internal B2B bidding tools (`REVOKE ALL FROM om_portal` already enforced in `0008`).
   - **Never** mirror or copy prose, illustrations, wiring diagrams, or troubleshooting flowcharts from ALLDATA, Mitchell 1 ProDemand, Identifix, or automaker service manuals.

---

## Pillar 3: Privacy, Wholesale-Cost Redaction, & Anti-Sybil Review Integrity

### 3.1 Strict Public Redaction Matrix (`/v1/public/drivers/*`)

All `/v1/public/drivers/*` endpoints are **unauthenticated public internet surfaces**. Even accidental inclusion of an internal column in a SQL `SELECT *` or JSON spread would leak trade-secret shop margins or customer/employee PII. Mirroring `toPortalApprovalDTO()` (`packages/contracts/src/entities.ts`), every endpoint must parse its output through a **Zod `.strict()` DTO schema** that whitelists allowed public fields and explicitly rejects unknown keys.

| Sensitive Category | Strictly Forbidden Fields (Must NEVER Appear in `/v1/public/drivers/*`) | Allowed Public Projection |
| :--- | :--- | :--- |
| **Parts & Shop Cost / Margin** | `unit_cost_cents`, `core_cost_cents`, `avg_cost_cents`, `vendor_id`, `vendor_name`, `gp_bps`, `min_gp_floor_bps`, `markup_multiplier`, `multiplierBps`, `tiers_jsonb` (raw parts matrix markup rules), `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `flagged_hours` | Computed **retail ballpark price ranges** (`parts_min_cents`, `parts_max_cents`, `labor_min_cents`, `labor_max_cents`, `total_min_cents`, `total_max_cents`) + `option_tier` (`GOOD`/`BETTER`/`BEST`) + `part_condition` |
| **Secrets & Credentials** | `password_hash`, `pin_hash`, `encrypted_provider_secrets_jsonb`, `encrypted_credentials_jsonb`, `token_hash`, raw `approval_tokens` | None (never queried or serialized) |
| **Employee / Tech PII & Pay** | `users.email`, `hourly_base_rate_cents`, `flat_rate_cents`, `user_shop_roles` internal permissions | `tech_profile_id` / `tech_user_id` (public UUID), `display_name` (e.g., `"Marcus R."`), `title`, `years_experience`, `ase_certifications[]`, `specialties[]`, `rating_summary` |
| **Customer & Vehicle PII** | `customers.phone_e164`, `customers.email`, `customers.billing_email`, `customers.tax_exempt_cert_no`, `vehicles.vin`, `vehicles.license_plate`, `appointments.customer_concern`, `appointments.notes`, `inspection_items.tech_note` | On **reviews**: redacted `reviewer_display_name` (`"Sarah M."` or `"Verified Driver"`), `vehicle_summary` (`"2020 Toyota RAV4"`), `service_category`, ratings, verified timestamp.<br>On **slots**: `start_iso`, `end_iso`, `available_bays`, `available`, `available_tech_ids[]` (zero customer/vehicle info!).<br>On **booking confirmation**: `request_ref`, `shop_name`, `shop_phone`, `scheduled_start`, `scheduled_end`, `safety_triage_level`, `legal_disclaimer` (do **not** echo full `customer_id`, `vehicle_id`, or `phone_e164` unnecessarily on public unauthenticated responses if avoidable, or echo only masked phone `***-***-1234`!). |

> [!CAUTION]
> **Notice on Existing `booking.ts`:** `apps/api/src/routes/booking.ts:320–337` currently returns `...appt` (including `customer_id`, `vehicle_id`) and `customer_phone: normalizedPhone` in `POST /v1/public/book/:slug/requests`. For new `/v1/public/drivers/*` booking routes, return a strict sanitized confirmation DTO (`request_ref`, `status: 'REQUESTED'`, `scheduled_start`, `scheduled_end`, `shop_name`, `shop_phone`, `safety_triage_level`, `preferred_tier`, `legal_disclaimer`) without leaking internal `customer_id` / `vehicle_id` UUIDs or matching existing customer records to unauthenticated callers! Specifically, if a phone/email matches an existing customer, never reveal whether that customer already existed in the shop's CRM (prevents customer phone/email enumeration!).

### 3.2 `om_portal` Least-Privilege & Audited `SECURITY DEFINER` RPC Architecture

OpenMechanic's multi-tenant security model (`0002_rls_and_triggers.sql`, `0005`, `0007`, `0009`) relies on two distinct PostgreSQL roles:
- **`om_app`:** Tenant-scoped application role (`NOBYPASSRLS`) requiring `SET LOCAL app.current_shop_id = '<uuid>'` inside `runTenantTx()`.
- **`om_portal`:** Minimal public portal role (`NOBYPASSRLS`) with **`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM om_portal`** (`0002:51`). Direct `SELECT/INSERT/UPDATE/DELETE` on any table as `om_portal` **must fail with PostgreSQL SQLSTATE `42501` (`insufficient_privilege`)**, which is actively asserted in `apps/api/tests/v14.test.ts` through `v18.test.ts`.

**Mandatory V1.9 Database Security Rules (`@driver-architect` & `@critic-gate`):**
1. **New V1.9 Tables Must Enforce `ENABLE + FORCE ROW LEVEL SECURITY` + `REVOKE ALL FROM om_portal`:**
   - Every new tenant-scoped table (`technician_public_profiles`, `customer_reviews`, `shop_driver_booking_settings` / `symptom_ballpark_rules`, etc.) must follow the exact `0008` template:
     - `ALTER TABLE public.<tbl> ENABLE ROW LEVEL SECURITY;`
     - `ALTER TABLE public.<tbl> FORCE ROW LEVEL SECURITY;`
     - Symmetric `FOR ALL TO om_app USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid) WITH CHECK (...)`
     - `REVOKE ALL ON public.<tbl> FROM om_portal;`
   - If a global read-only reference table is used for generic symptom trees (`driver_symptom_catalog` with zero tenant/cost/PII data), either keep it static/typed in `@openmechanic/contracts` (simplest, zero migration/RLS surface!) or grant strictly `SELECT` only if non-tenant—**keeping generic symptom trees + SAE J2012 rules as versioned TypeScript catalogs in `@openmechanic/contracts` avoids unnecessary DB tables while guaranteeing zero cost/PII leakage.**
2. **Cross-Tenant Public Discovery & Token Resolution Strictly via Audited `SECURITY DEFINER` RPCs:**
   Every `SECURITY DEFINER` function callable by `om_portal` must declare:
   - `LANGUAGE sql STABLE SECURITY DEFINER` (or `plpgsql` if locking/validation needed)
   - `SET search_path = pg_catalog, public` (prevents search_path hijacking)
   - `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO om_portal, om_app;`
   - Explicit column whitelist (never `SELECT *` or returning `users.email`, `unit_cost_cents`, `gp_bps`, etc.)

   **Recommended V1.9 `SECURITY DEFINER` RPCs:**
   1. `public.list_public_driver_shops()` — Returns public directory rows across shops where `online_booking_enabled = true`: `shop_id`, `public_slug`, `name`, `phone`, `address`, `state_code`, `compliance_profile`, `state_reg_label`, `state_reg_number`, `warranty_terms_text`, `timezone`, `latitude`, `longitude`, `bay_count` (`jsonb_array_length(bay_labels_jsonb)`), `logo_storage_key`, `logo_updated_at`, plus aggregate verified review stats (`avg_overall_rating`, `verified_review_count`) and published mechanic count.
   2. `public.resolve_public_driver_shop(p_slug TEXT)` — Extends `resolve_public_booking_shop` cleanly (keep `resolve_public_booking_shop` backward-compatible for V1.4 routes/tests!) returning shop public metadata + `bay_labels_jsonb` + `amenities_jsonb` + `business_hours_jsonb`.
   3. `public.resolve_driver_review_token(p_token_hash BYTEA)` — Resolves a hashed `approval_tokens.token_hash` (or dedicated `review_tokens` / `approval_tokens` link) ONLY when `revoked_at IS NULL`, `expires_at > now()` (or within review grace window, e.g., 90 days post-RO completion), **AND** the linked `repair_orders` row has `lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')`. Returns `{ shop_id, ro_id, lead_tech_user_id, vehicle_label, reviewer_display_name, already_reviewed }` — **zero** customer email, phone, VIN, or plate!
3. **Preserve `seedTwoShops()` Invariant:**
   Per board protocol (`#164`), `seedTwoShops()` (`packages/db/src/seed.ts`) maintains a strict **`1` customer in Shop A** invariant relied upon by V1.1–V1.8 test suites. Any V1.9 demo data (public mechanic profiles, sample verified reviews, shop geo coordinates) must **never** alter `seedTwoShops()` customer counts; seed `/drivers` showcase data in a dedicated V1.9 seed helper or opt-in demo script (`apps/api/src/seed-demo.ts` / test-local setup).

### 3.3 Anti-Sybil Review Integrity (`approval_tokens` / RO Gate + `UNIQUE (shop_id, ro_id)`)

Open-internet unverified review forms fail immediately to Sybil attacks, competitor brigading, and fake 5-star spam. OpenMechanic V1.7 already solved the exact B2B equivalent in `supplier_part_reviews` (`0008:163–177`, `marketplace.ts:1296–1389`) by tying every supplier review to a fulfilled `purchase_order_id` with `UNIQUE (shop_id, purchase_order_id)`. V1.9 applies the identical cryptographic + relational proof-of-service model to consumer reviews:

1. **Cryptographic Proof-of-Service Gate (Token $\rightarrow$ Completed RO):**
   - A review can **only** be submitted via a valid `approval_token` (or dedicated hashed review token generated for that RO) passed in `POST /v1/public/drivers/reviews`.
   - Server resolves `token_hash = sha256(rawToken)` via `om_portal` RPC `resolve_driver_review_token($1)`.
   - Inside `runTenantTx(ctx, shop_id, 'portal_guest', ...)`, lock the RO row (`SELECT id, lane_status, customer_id, vehicle_id, lead_tech_user_id FROM repair_orders WHERE id = $1 FOR UPDATE`) and verify:
     - `ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')` (rejects `INTAKE`, `INSPECTION`, `AWAITING_AUTH`, `VOIDED` with `422 RO_NOT_COMPLETED`).
     - Optionally check `authorization_events` or `invoices` (`status <> 'VOIDED'`) exists so cancelled/voided ROs cannot generate reviews.
2. **Database-Level Anti-Sybil Unique Constraint:**
   ```sql
   CREATE TABLE public.customer_reviews (
     id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
     shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
     ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
     tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
     overall_rating SMALLINT NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
     communication_rating SMALLINT NOT NULL CHECK (communication_rating BETWEEN 1 AND 5),
     transparency_rating SMALLINT NOT NULL CHECK (transparency_rating BETWEEN 1 AND 5),
     workmanship_rating SMALLINT NOT NULL CHECK (workmanship_rating BETWEEN 1 AND 5),
     timeliness_rating SMALLINT NOT NULL CHECK (timeliness_rating BETWEEN 1 AND 5),
     reviewer_display_name TEXT NOT NULL,
     vehicle_summary TEXT NOT NULL,
     service_summary TEXT,
     comment TEXT,
     is_verified_ro BOOLEAN NOT NULL DEFAULT true,
     is_published BOOLEAN NOT NULL DEFAULT true,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     CONSTRAINT uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)
   );
   ```
   - `CONSTRAINT uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)` guarantees **at most 1 review per Repair Order per shop** at the PostgreSQL level, even under concurrent replay attacks (API maps duplicate violation / pre-check to `409 REVIEW_ALREADY_EXISTS`).
   - `reviewer_display_name` and `vehicle_summary` are **derived server-side** from `customers` (`first_name` + first letter of `last_name` + `.`, e.g., `"Alex M."`) and `vehicles` (`year make model`, e.g., `"2019 Honda Civic"`) — never allowing arbitrary unverified reviewer names or raw PII!
   - `REVOKE UPDATE, DELETE ON public.customer_reviews FROM om_portal` (and `REVOKE DELETE ON public.customer_reviews FROM om_app`, or restrict moderation only to `is_published` toggle by `OWNER`/`MANAGER` with mandatory `audit_logs` entry so shops cannot silently alter ratings or delete negative verified reviews without audit trace!).

---

## Pillar 4: Mobile PWA Installability & Responsive Cover/Foldable Ergonomics

### 4.1 Multi-Viewport Ergonomics (`344px` Cover / `720px` Tablet / `1440px` Desktop)

OpenMechanic already validates every UI surface at **`344px`** (Galaxy Z Fold narrow cover screen), **`720px`** (tablet / unfolded foldable), and **`1440px`** (desktop) with **0px horizontal overflow**. For `/drivers`:

| Breakpoint | Target Device Class | Layout & Navigation Rules | Overflow & Typography Guardrails |
| :--- | :--- | :--- | :--- |
| **`344px`** (`xs` / Cover Screen) | Galaxy Z Fold cover display, iPhone SE (`375px`), compact Android | - Single-column stack (`grid-cols-1`), `px-3` (`12px`) horizontal padding (`320px` inner content width).<br>- Symptom cards: 1-column full-width horizontal cards (`icon + title + subtitle`) instead of cramped 2-column squares.<br>- `Good / Better / Best` tiers: **Segmented tab switcher** OR **stacked vertical cards** with `"Recommended"` pinned first so prices never wrap awkwardly.<br>- Time slots: `grid-cols-2` (`~154px` each) with `48px` height and `tabular-nums`.<br>- Sticky bottom booking summary CTA bar (`.sticky-safe-bottom`). | - Root wrapper: `w-full max-w-full overflow-x-clip`.<br>- Every flex/grid child: `min-w-0`.<br>- Long shop names/addresses/disclaimers: `break-words` (never `whitespace-nowrap` on multi-word headers).<br>- Inputs: `16px` font size (`globals.css` rule) to prevent iOS Safari zoom. |
| **`720px`** (`md` / Tablet / Unfolded Fold) | Unfolded Galaxy Z Fold, iPad Mini/Air portrait | - Shop directory: `grid-cols-2 gap-4`.<br>- Estimator & booking: `grid-cols-1 md:grid-cols-12` (7-col Symptom/Estimate + 5-col Live Mechanic/Slot summary) or 3-column `Good / Better / Best` side-by-side comparison cards.<br>- Mechanic profiles: 2-column cards with ASE pills wrapping cleanly (`flex-wrap gap-1.5`). | - Header bar uses compact `ThemeToggle` + single-row concise navigation (`<= 4` items, no wrapping collision). |
| **`1440px`** (`xl` / Desktop) | Laptop / Desktop browser | - Centered `max-w-6xl mx-auto px-6` container (`3-column` shop directory grid, sticky right-hand summary & slot booking rail during estimate flow). | - Consistent card border weight (`1px`–`2px` `--border-subtle`) and crisp `tabular-nums` alignment across price ranges. |

### 4.2 Daylight & Under-Lift Contrast + `44px+` Touch Targets

1. **Theme Parity (`Daylight` & `Under-Lift`):**
   - Wrap `/drivers` in a layout applying `.density-portal` (`apps/web/src/styles/tokens.css:160–167`) and `ThemeToggle` (`compactLabel={true}`, matching `(portal)/layout.tsx:16`).
   - All text and status badges must use verified `tokens.css` variables (`--text-primary`, `--text-secondary`, `--urgent-bg`/`--urgent-fg`, `--monitor-bg`/`--monitor-fg`, `--pass-bg`/`--pass-fg`, `--accent-solid`/`--accent-solid-fg`) at **100% opacity** (never `opacity-80` on semantic foregrounds, preventing `4.33:1` `axe-core` contrast failures).
   - **Daylight** (`#FFFFFF` / `#F8FAFC` surfaces, `#0F172A` text = `17.9:1`) guarantees outdoor parking-lot glare readability; **Under-Lift** (`#090D12` / `#111827` surfaces, `#F8FAFC` text = `17.4:1`) protects night/garage eye comfort.
2. **Touch Target Standard (`44px+` / `.density-portal`):**
   - Exceeds Apple HIG (`44×44 pt`), WCAG 2.2 SC 2.5.8 (`24px` AA) & SC 2.5.5 (`44px` AAA), and Material Design (`48×48 dp`) by inheriting `.density-portal`:
     - `--hit-min: 48px` for all secondary buttons, slot chips, symptom filters, ASE badge info toggles, and form inputs.
     - `--hit-primary: 52px` for primary CTAs (`Get Ballpark Estimate`, `Reserve Appointment`, `Call Shop Now`).
     - `--target-gutter: 12px` minimum spacing between adjacent interactive elements to prevent mis-taps for drivers with larger fingers or older adults.

### 4.3 PWA Installability (`beforeinstallprompt` + iOS Add-to-Home-Screen Guidance)

1. **Dedicated Consumer Manifest (`start_url: '/drivers'`):**
   - **Problem in current `apps/web/src/app/manifest.ts`:** Currently serves `start_url: '/'` globally, which opens the Shop Counter/Setup workspace rather than the driver companion app.
   - **Recommended Solution:** Keep `apps/web/src/app/manifest.ts` (`start_url: '/'`) intact for Shop staff (`/counter`, `/bay`), and add a consumer-scoped manifest route (e.g., `apps/web/src/app/drivers/manifest.webmanifest/route.ts` or static/Next metadata override on `(drivers)` layout) with:
     - `name: 'OpenMechanic Drivers — Estimates & Service Booking'`
     - `short_name: 'OpenMechanic'`
     - `start_url: '/drivers'`
     - `scope: '/drivers'`
     - `display: 'standalone'`
     - `background_color: '#FFFFFF'`, `theme_color: '#1D4ED8'`
     - `icons`: existing `/icons/icon-192.png` (`any`), `/icons/icon-512.png` (`maskable`), `/icons/icon.svg`.
   - Update `apps/web/public/sw.js` cautiously: retain network-first navigation caching for static shell & icons, and **strictly preserve** `if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/')) return;` so customer bookings, estimates, and tokens are never served stale from Service Worker cache.

2. **Cross-Platform Install Banner (`DriverInstallPrompt`):**
   Because Chromium supports `beforeinstallprompt` while iOS/iPadOS WebKit explicitly does **not** ([MDN `beforeinstallprompt`](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeinstallprompt_event)):
   - **Step 1 — Standalone Suppressor:** Check `window.matchMedia('(display-mode: standalone)').matches || (window.navigator as { standalone?: boolean }).standalone === true`. When `true`, render nothing (already installed).
   - **Step 2 — Chromium / Android / Edge (`beforeinstallprompt`):**
     - Register listener on mount: `e.preventDefault()`, store `BeforeInstallPromptEvent` in React state/ref, and display a compact, non-blocking `48px+` install bar (*"Install OpenMechanic Drivers for quick booking & service updates"* + `[Install App]` + `[Dismiss]`).
     - On tap, call `await deferredPrompt.prompt()`, inspect `outcome`, and clear the ref.
   - **Step 3 — iOS / iPadOS Safari Guidance:**
     - Detect iOS/iPadOS Safari (`(/iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))` and not `CriOS`/`FxiOS` if Safari-specific, or show general iOS Share sheet instruction since all iOS browsers use WebKit Share $\rightarrow$ Add to Home Screen).
     - Render an accessible inline guidance pill/drawer (*"Add to iPhone Home Screen: 1. Tap Share (`Share` icon) $\rightarrow$ 2. Tap 'Add to Home Screen'"*) with `48px` dismiss button persisted in `localStorage` (`om-driver-install-dismissed`) for 14 days.
   - **Apple Meta Tags:** Leverage existing `appleWebApp` (`capable: true`, `statusBarStyle: 'black-translucent'`) and `apple-touch-icon.png` (`180×180`) already configured in `apps/web/src/app/layout.tsx`.

---

## Architectural Blueprint for `@driver-architect` & `@critic-gate`

### Summary of Recommended Database, API & UI Contracts

1. **PostgreSQL 17 Schema Additions (`0010_driver_companion_app.sql`):**
   - `shops` additions: `amenities_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb`, `business_hours_jsonb JSONB NOT NULL DEFAULT '{"mon":"08:00-17:00","tue":"08:00-17:00","wed":"08:00-17:00","thu":"08:00-17:00","fri":"08:00-17:00","sat":"08:30-14:00","sun":null}'::jsonb`.
   - `technician_public_profiles`: `(id, shop_id, user_id UNIQUE(shop_id, user_id), display_name, title, years_experience, ase_certifications_jsonb, specialties_jsonb, bio_short, is_published, created_at, updated_at)` — `ENABLE + FORCE RLS` (`om_app`), `REVOKE ALL FROM om_portal`.
   - `customer_reviews`: `(id, shop_id, ro_id, tech_user_id, overall_rating, communication_rating, transparency_rating, workmanship_rating, timeliness_rating, reviewer_display_name, vehicle_summary, service_summary, comment, is_verified_ro, is_published, created_at)` with **`CONSTRAINT uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)`**, `ENABLE + FORCE RLS` (`om_app`), `REVOKE ALL FROM om_portal`, `REVOKE DELETE FROM om_app`.
   - `appointments` optional non-breaking columns: `safety_triage_level TEXT CHECK (safety_triage_level IN ('ROUTINE', 'SERVICE_SOON', 'DO_NOT_DRIVE'))`, `preferred_tier TEXT CHECK (preferred_tier IN ('GOOD', 'BETTER', 'BEST'))`, `virtual_estimate_jsonb JSONB`.
   - Audited `SECURITY DEFINER` RPCs (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`):
     - `public.list_public_driver_shops()`
     - `public.resolve_public_driver_shop(p_slug TEXT)`
     - `public.resolve_driver_review_token(p_token_hash BYTEA)`

2. **Public `/v1/public/drivers/*` API Endpoints (Strict Zod `.strict()` DTOs, Zero Cost/PII):**
   - `GET /v1/public/drivers/shops` — Geo/amenity/service-filtered directory + aggregate verified ratings + next slot preview.
   - `GET /v1/public/drivers/shops/:slug` — Shop profile, BAR/state reg, warranty, published ASE mechanic cards + 4-category breakdowns, verified reviews (paginated), and live shop-timezone bay + per-mechanic slot windows.
   - `POST /v1/public/drivers/estimate` — Accepts `{ slug, vehicle: { year, make, model, trim?, vin?, mileage? }, symptom_id, followup_answers?, dtc_code? }`; runs deterministic safety triage (`DO_NOT_DRIVE` / `SERVICE_SOON` / `ROUTINE`), NHTSA vPIC/recalls lookup (with `ParkIt`/`ParkOutSide` override), SAE J2012 generic DTC classification, and `BigInt`-computed `Good / Better / Best` retail ballpark ranges + mandatory `16 CCR § 3353` `legal_disclaimer`.
   - `POST /v1/public/drivers/shops/:slug/book` — Advisory-locked slot check (`bay_labels_jsonb` + optional `preferred_tech_user_id`), inserts `REQUESTED` appointment (`ONLINE_BOOKING`) + `audit_logs`, returns sanitized confirmation DTO (no CRM customer/vehicle enumeration, no internal IDs).
   - `GET /v1/public/drivers/reviews/eligibility/:token` & `POST /v1/public/drivers/reviews` — Token-verified RO check + `uq_customer_reviews_shop_ro` anti-Sybil insert + `audit_logs`.

3. **Authenticated Shop Management Endpoints (`/v1/settings/driver-profiles` / `/v1/reviews`):**
   - Allow `OWNER`/`MANAGER` to publish/edit `technician_public_profiles` (ASE certs, bio, specialties, display name), toggle `amenities_jsonb` / `business_hours_jsonb`, and respond to or audit-hide (`is_published`) `customer_reviews` with mandatory `audit_logs` entries.

---

## Sources & Citations

1. **California Bureau of Automotive Repair — Written Estimates & 16 CCR § 3353:** [Cornell LII — 16 CCR § 3353](https://www.law.cornell.edu/regulations/california/16-CCR-3353), [CA BAR — Write It Right Guide](https://www.bar.ca.gov/ar-writeitright), [CA Business & Professions Code § 9884.9](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=9884.9.)
2. **Consumer Auto-Repair Platforms & Trust UX:** [RepairPal Fair Price Estimator & Certified Network](https://repairpal.com/), [Openbay Marketplace](https://www.openbay.com/), [YourMechanic](https://www.yourmechanic.com/)
3. **ASE Technician Certifications:** [National Institute for Automotive Service Excellence (ASE) Test Series](https://www.ase.com/test-series)
4. **U.S. Copyright & Public-Domain Automotive Data Boundaries:** [17 U.S.C. § 102(b)](https://www.law.cornell.edu/uscode/text/17/102), [17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105), [NHTSA Datasets & Recalls API](https://www.nhtsa.gov/nhtsa-datasets-and-apis), [SAE J2012 OBD-II Standard](https://www.sae.org/standards/content/j2012_201612/)
5. **PWA Installability & iOS Safari Limitations:** [MDN — `Window: beforeinstallprompt` event](https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeinstallprompt_event), [MDN — Making PWAs Installable](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)
6. **W3C WCAG 2.2 Accessibility & Touch Targets:** [WCAG 2.2 SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [WCAG 2.2 SC 2.5.8 Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [WCAG 2.2 SC 2.5.5 Target Size (Enhanced)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)
7. **OpenMechanic Inspected Codebase Baselines:**
   - [apps/api/src/routes/booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts)
   - [apps/api/src/routes/portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts)
   - [packages/contracts/src/portal.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/portal.ts)
   - [packages/contracts/src/entities.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/entities.ts#L939-L1206)
   - [packages/db/migrations/0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql)
   - [packages/db/migrations/0005_retention_booking_and_backups.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0005_retention_booking_and_backups.sql)
   - [packages/db/migrations/0008_parts_marketplace_and_job_intel.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0008_parts_marketplace_and_job_intel.sql)
   - [apps/web/src/app/(portal)/layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/layout.tsx)
   - [apps/web/src/app/manifest.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/manifest.ts)
   - [apps/web/src/styles/tokens.css](file:///Users/zacharyzell/OpenMechanic/apps/web/src/styles/tokens.css)
