# OpenMechanic V1.10 Research: Business Scheduler App, Lifecycle Retention, Campaigns & Messaging Compliance

**Owner:** `growth-ux-researcher`  
**Target Artifact:** `docs/research/07-scheduler-campaigns-retention.md`  
**Audience:** `@growth-sched-architect`, `@critic-gate`, `@coordinator`, and V1.10 Engineering Swarm  
**Scope:** Primary-source UX, operational capacity math, promotional attribution, regulatory compliance (TCPA & CAN-SPAM), and responsive accessibility research for OpenMechanic V1.10 across four pillars:
1. **Business Scheduler App & Employee Shift Roster UX**: Mon–Sun shop operating hours, future holiday/closure exceptions (`CLOSED | MODIFIED_HOURS`), per-employee weekly shifts + lunch breaks + primary bay assignments, PTO/time-off request & approval workflow, 7-day tech-hour vs. booked-bay capacity math, and zero-config backward compatibility in `buildDriverSlotsForShop` for `/drivers/[slug]` and `/book/[slug]`.
2. **Automated Planned-Service & Lifecycle Retention Rules**: 48h/2h appointment reminders, mileage/time maintenance (`OIL_SERVICE_DUE`), declined-work nudges (`DECLINED_JOB_FOLLOWUP`), 24h post-visit verified review requests (`POST_VISIT_REVIEW` feeding `/approve/[token]`), win-back campaigns (`WIN_BACK_INACTIVE`), audience segment filters, trackable `BigInt` promo coupons, `/drivers/[slug]` Current Shop Specials, and closed-RO revenue ROI attribution.
3. **TCPA & CAN-SPAM Messaging Compliance**: Strict separation of Transactional vs. Marketing consent (`sms_opt_in` vs. `marketing_sms_opt_in` / `marketing_email_opt_in`), shop-local quiet hours (`08:00`–`20:00`), `14d` marketing frequency caps, `STOP`/`UNSUBSCRIBE`/`CANCEL`/`END`/`QUIT` + `START`/`UNSTOP` Twilio inbound webhook handling, 1-click public `/unsubscribe/[token]` via `om_portal` + audited `SECURITY DEFINER` RPC (zero PII leakage), and BYO Twilio / SMTP / zero-config `sms:` fallback.
4. **Boomer-Proof Multi-Viewport UX (`1440px`, `720px`, `344px`)**: Daylight & Under-Lift WCAG 2.2 contrast parity, `44px+` touch targets, `0px` horizontal overflow, and strict `DEBRAND_CLEAN` hygiene.

---

## Executive Summary & Baseline Codebase Audit

### Inspected OpenMechanic Baselines (V1.1–V1.9)
OpenMechanic already has durable relational primitives for bays, appointments, follow-ups, RO discounts, webhooks, and public storefront booking—but key scheduling, automation, and marketing compliance pieces are currently missing or hardcoded:

1. **Public Slot & Shop Hours Engine (`apps/api/src/routes/drivers.ts:39–319`, `apps/api/src/routes/booking.ts:83–223`):**
   - `shops.business_hours_jsonb` (`0010_customer_companion_app.sql:11`) stores a Mon–Sun map (`{"mon":"08:00-17:00",...,"sat":"08:30-14:00","sun":null}`), and `shops.bay_labels_jsonb` (`0009:10`) stores bay names (default `["Bay 1","Bay 2","Bay 3","Bay 4"]`).
   - `buildDriverSlotsForShop()` (`drivers.ts:197–319`) computes 90-minute slots in `shops.timezone` with a 90-minute lead buffer and checks overlapping `appointments` against `bayCount` and `acceptingTechIds`.
   - **Current V1.10 Gaps:**
     - There are **no holiday or closure exceptions** (`CLOSED` or `MODIFIED_HOURS` for specific dates).
     - There are **no per-employee shift rosters, lunch breaks, or PTO/time-off records**; `buildDriverSlotsForShop` treats every `accepting_requests = true` mechanic as working all shop hours every day.
     - On the Counter Schedule page (`apps/web/src/app/(counter)/counter/schedule/page.tsx:155, 671–672`), bay capacity (`daily_capacity_hours: 8`) and bay columns (`['Bay 1', 'Bay 2', 'Bay 3', 'Bay 4']`) are hardcoded instead of driven by `shops.bay_labels_jsonb`, employee shift hours, and PTO exclusions.

2. **Retention Follow-Ups & Worker Scanner (`apps/api/src/routes/retention.ts`, `apps/worker/src/jobs/retention-scanner.ts`, `0005_retention_booking_and_backups.sql`):**
   - `retention_followups` (`0005:76–106`) supports `DECLINED_JOB`, `OIL_SERVICE_DUE`, `ANNUAL_INSPECTION`, and `POST_VISIT_CHECKIN` with deduplication index `idx_retention_followups_dedup`.
   - `scanShopRetentionFollowups()` (`retention-scanner.ts:21–200`) scans declined/deferred jobs and ROs closed $\ge 90$ days ago, using pure `BigInt` cent math, and `retention.ts` exposes manual scan, 1-click SMS (`sms:` URI fallback), snooze, dismiss, and follow-up-to-appointment booking.
   - **Current V1.10 Gaps:**
     - No automated scheduled rule engine (48h/2h appointment reminders, 24h post-visit review triggers feeding `/approve/[token]`, mileage-aware oil reminders, win-back inactive customer rules).
     - No audience segmentation, broadcast/drip campaigns, trackable promo coupons (`DISCOUNT` line item integration), storefront specials on `/drivers/[slug]`, or closed-RO ROI attribution.

3. **Messaging, Consent & Webhooks (`0001_initial_schema.sql:227`, `0003_appointments_and_messages.sql:46–75`, `apps/api/src/routes/webhooks.ts`, `apps/adapters/src/providers/sms.ts`, `apps/api/src/routes/integrations.ts`):**
   - `customers` currently has a single boolean `sms_opt_in` (`0001:227`, defaulted `true` in `booking.ts:244`!). There is **no** separate `marketing_sms_opt_in`, **no** `marketing_email_opt_in`, **no** consent timestamp, and **no** unsubscribe token hash.
   - `webhooks.ts:142–264` verifies `X-Twilio-Signature` (`HMAC-SHA1`) and logs inbound SMS to `customer_messages`, but does **not** parse TCPA/CTIA opt-out keywords (`STOP`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`) or opt-in keywords (`START`, `UNSTOP`) to automatically suppress/re-enable marketing outreach.
   - `integrations.ts:11–18` supports `'twilio' | 'stripe' | 'partstech' | 'worldpac' | 'nexpart' | 'carfax'` via AES-256-GCM encrypted `shop_integrations`, and `apps/adapters/src/providers/sms.ts` provides `ByoTwilioSmsNotifier` + `SmsUriFallbackNotifier`. Email (`smtp`) is not yet wired as a first-class shop integration or fallback.

4. **Counter Navigation & Public Storefront (`CounterShell.tsx:342–402`, `drivers/[slug]/page.tsx`, `approve/[token]/page.tsx`):**
   - `CounterShell.tsx` groups navigation under **Daily Desk** (`Cars in Shop`, `Appointments`, `Customers & Cars`, `Parts & Orders`, `Follow-Up Calls`) and **Shop Office** (`Money & Reports`, `Shop Settings`, `Import Old Data`).
   - `/approve/[token]` (`apps/web/src/app/(portal)/approve/[token]/page.tsx:59`) already renders `<VerifiedReviewCard token={token} />` backed by `POST /v1/portal/:token/review` (`portal.ts:782–936`) and `public.resolve_driver_review_token(BYTEA)` (`0010:313–336`), giving V1.10 a ready-made verified review destination for automated 24h post-visit requests!

### Key Strategic Conclusions for V1.10
1. **Backward-Compatible Shift Layering:** Keep `shops.business_hours_jsonb` as the single source of truth for shop open/close windows, layer `shop_schedule_exceptions` (`CLOSED | MODIFIED_HOURS`) on top, and layer `employee_weekly_schedules` + approved `employee_time_off` on top **only when an employee has explicit shift rows**—defaulting zero-config employees to shop hours so every existing V1.4–V1.9 shop and test passes untouched.
2. **Closed-Loop Retention & Promo Attribution:** Connect automated lifecycle rules (`APPT_REMINDER_48H`, `APPT_REMINDER_2H`, `OIL_SERVICE_DUE`, `DECLINED_JOB_FOLLOWUP`, `POST_VISIT_REVIEW`, `WIN_BACK_INACTIVE`), trackable `promo_coupons`, `/drivers/[slug]` Current Shop Specials, Counter RO promo application (`DISCOUNT` line item via `BigInt` `mulDivHalfUp`), and closed/invoiced RO revenue attribution.
3. **Fail-Closed TCPA & CAN-SPAM Guardrails:** Strictly separate **Transactional** (`sms_opt_in`) from **Marketing** (`marketing_sms_opt_in`, `marketing_email_opt_in`) consent; enforce `08:00`–`20:00` shop-local quiet hours and a `14d` marketing frequency cap before every outbound marketing dispatch; automate Twilio `STOP`/`START` webhook enforcement; and provide a zero-PII 1-click `/unsubscribe/[token]` route via `om_portal` + `SECURITY DEFINER` RPC.

---

## Pillar 1: Business Scheduler App & Employee Shift Roster UX

### 1.1 Competitor Benchmarking & Independent Shop Ergonomics
Independent auto repair shops (2–12 bays, 1–3 advisors, 2–8 techs) fail with enterprise HR suites (7shifts, When I Work) because those tools disconnect technician shifts from **lift/bay capacity** and **online consumer booking slots**, while shop tools (Tekmetric, Shop-Ware, Mitchell 1) often bury hours in Settings or ignore technician PTO when customers book online.

| Capability | Generic Shift Tools (When I Work / 7shifts) | Legacy SMS Tools (Tekmetric / Mitchell 1) | OpenMechanic V1.10 Business Scheduler (`/counter/scheduler`) |
| :--- | :--- | :--- | :--- |
| **Shop Hours + Holidays** | Separate location hours; no bay tie-in | Static open/close hours; manual block-off appointments for holidays | Visual **Mon–Sun Hours Grid** + **Holiday/Closure Exceptions** (`CLOSED` or `MODIFIED_HOURS`) synced live to `/drivers/[slug]` & `/book/[slug]` |
| **Tech Shifts + Lunches + Bays** | Shift start/end only | Usually global bay count only; no per-tech lunch window | Per-employee **Mon–Sun shift + unpaid lunch window + primary bay** (`Bay 1..N`), blocking lunch overlap on public slots |
| **PTO / Time-Off Workflow** | Full HR accrual suite (overkill) | No self-service request/approval flow | Lightweight **Request $\rightarrow$ Owner/Manager Approve/Deny** (`PENDING \| APPROVED \| DENIED`), instantly subtracting approved PTO from capacity & tech slots |
| **Capacity Math** | Headcount hours only | Booked hours vs. static `8h` per bay | **7-Day Tech-Hour vs. Booked-Bay Capacity Meter** (`effectiveTechHours` vs. `bookedApptHours` + utilization %) |
| **Zero-Config Onboarding** | Requires setting up every employee before scheduling works | Works out of the box | **Zero-config fallback:** Employee with `0` `employee_weekly_schedules` rows defaults to shop hours (never blocks existing shops!) |

### 1.2 Visual Mon–Sun Operating Hours & Holiday Exceptions
Service advisors and owners need a single visual workspace (`/counter/scheduler`) rather than hunting through JSON or Settings sub-tabs:
1. **Mon–Sun Operating Hours Matrix:**
   - Reads and updates `shops.business_hours_jsonb` (`{"mon":"08:00-17:00",...,"sun":null}`) using native time selectors (`Open`, `Close`, and an explicit `Closed` toggle pill per day) with `44px+` touch targets.
   - Displays local timezone badge (`shops.timezone`, e.g., `America/Los_Angeles`) so owners know exact wall-clock enforcement.
2. **Holiday & Special Closure Exceptions (`shop_schedule_exceptions`):**
   - Each exception targets a calendar date (`exception_date DATE`, unique per `(shop_id, exception_date)`):
     - `exception_type = 'CLOSED'`: Shop is closed all day (e.g., *Thanksgiving*, *Inventory Day*, *Shop Training*). Public slots for that date drop to `[]` and `/drivers/[slug]` displays a clear `"Closed on <date> (<label>)"` notice.
     - `exception_type = 'MODIFIED_HOURS'`: Overrides that day's window with `open_time` and `close_time` (e.g., `08:00-12:00` for *Day Before Holiday* or *Saturday Tire Clinic*).
   - **Seed Hygiene Rule (`> 30d` Future Holiday):** In `seedGenuineMotorsDemoExtras()`, any seeded holiday exception must be **more than 30 days in the future** (`CURRENT_DATE + 45 days` or similar) so it never suppresses near-term (next 7–14 days) public booking slots tested by `stage6-v14.spec.ts` or `stage11-v19.spec.ts`!

### 1.3 Per-Employee Weekly Shift Roster, Lunch & Primary Bay Assignment
1. **Roster Coverage (`employee_weekly_schedules`):**
   - Keyed by `(shop_id, user_id, day_of_week)` (`0 = Sun .. 6 = Sat`, matching JS `Date.getDay()` and `drivers.ts:62` `WEEKDAY_KEYS` order `['sun','mon','tue','wed','thu','fri','sat']`).
   - Fields per working day:
     - `is_working BOOLEAN`
     - `shift_start_local TIME` (e.g. `08:00`) & `shift_end_local TIME` (e.g. `17:00`)
     - `lunch_start_local TIME` (nullable, e.g. `12:00`) & `lunch_end_local TIME` (nullable, e.g. `13:00`)
     - `primary_bay_label TEXT` (nullable, referencing shop's `bay_labels_jsonb`, e.g., `'Bay 1'`)
   - **Boomer-Proof Quick Actions:** `"Copy Mon–Fri (8:00–5:00 + 12:00–1:00 Lunch)"` 1-click preset button per employee so an owner sets up a whole week in 2 taps instead of 35 dropdown clicks.
2. **PTO / Time-Off Approval Workflow (`employee_time_off`):**
   - **Request:** Any active team member (`TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `MANAGER`, `OWNER`) can submit a time-off request (`start_date`, `end_date`, `time_off_type`: `'VACATION' | 'SICK' | 'TRAINING' | 'PERSONAL'`, optional `reason`), defaulting to `status = 'PENDING'`.
   - **Approve / Deny:** Restricted via `requireRoles(session, ['OWNER', 'MANAGER'])` with mandatory `audit_logs` entry (`reviewed_by_user_id`, `reviewed_at`, `review_note`).
   - **Live Impact:** Only `status = 'APPROVED'` entries block technician availability and subtract from daily scheduled capacity; `PENDING` requests display an amber badge on the 7-day capacity bar so managers see upcoming staffing risks before approving.

### 1.4 7-Day Tech-Hour vs. Booked-Bay Capacity Math
Independent shops care about two simultaneous constraints: **Do we have an open lift (bay)?** and **Do we have technician labor hours to turn wrenches?**

For each day $d \in [0..6]$ in `shops.timezone`:
1. **Shop Window Minutes ($W_d$):**
   - If `shop_schedule_exceptions` has `CLOSED` on date $d$: $W_d = 0$ (shop closed).
   - Else if `MODIFIED_HOURS` on date $d$: $W_d = \max(0, \text{closeMin} - \text{openMin})$.
   - Else from `shops.business_hours_jsonb[dayKey]`: $W_d = \max(0, \text{closeMin} - \text{openMin})$ (or `0` if `null`).
2. **Bay Capacity Hours ($B_d$):**
   - $\text{activeBayCount} = \max(1, \text{len}(\text{shops.bay\_labels\_jsonb}))$.
   - $B_d = \text{activeBayCount} \times (W_d / 60)$.
3. **Technician Scheduled Hours ($T_d$):**
   - For each active technician (`role_code = 'TECH'` or `mechanic_profiles` active user):
     - If technician has an `APPROVED` row in `employee_time_off` covering date $d$: $\text{techMin}_d = 0$.
     - Else if technician has explicit `employee_weekly_schedules` rows for the shop:
       - Look up row for `day_of_week`: if `!is_working`, $\text{techMin}_d = 0$; else clamp `[shift_start, shift_end]` within shop open window `[shopOpen, shopClose]` (if $W_d > 0$, otherwise `0`), and subtract `[lunch_start, lunch_end]` overlap.
     - Else (**Zero-Config Fallback**): Technician has **0** explicit `employee_weekly_schedules` rows $\rightarrow$ inherits shop open window $W_d$ (`techMin_d = W_d`).
   - $T_d = \sum \text{techMin}_d / 60$.
4. **Booked Hours ($A_d$) & Utilization Status:**
   - $A_d = \sum \text{appointments.estimated\_hours}$ where `status NOT IN ('CANCELLED', 'NO_SHOW')` and appointment falls on local date $d$.
   - **Effective Capacity Denominator:** $\text{effectiveCap}_d = \min(B_d, T_d)$ when $T_d > 0$ (or $B_d$ if no techs configured yet), with `booked_pct = round((A_d / effectiveCap_d) * 100)`:
     - `< 70%`: **Open Capacity** (`--pass-bg` / `--pass-fg`) — ideal target for automated lifecycle/win-back outreach!
     - `70%–95%`: **Healthy Load** (`--dispatch-inprogress-bg` / `--dispatch-inprogress-fg`).
     - `> 95%` or $A_d > T_d$: **Overbooked / Tight Staffing** (`--monitor-bg` / `--monitor-fg` or `--urgent-bg` / `--urgent-fg` with warning `"Booked hours exceed available tech hours"`).

### 1.5 Zero-Config Backward Compatibility in `/drivers/[slug]` and `/book/[slug]`
Inspecting `buildDriverSlotsForShop()` (`apps/api/src/routes/drivers.ts:197–319`) and `booking.ts:83–223`:
- **Existing Invariant:** Tests (`v14.test.ts`, `v19.test.ts`, `stage6-v14.spec.ts`, `stage11-v19.spec.ts`) create shops with default `business_hours_jsonb` (`Mon–Fri 08:00–17:00`, `Sat 08:30–14:00`, `Sun null`) and **zero** rows in `employee_weekly_schedules` or `shop_schedule_exceptions`.
- **Mandatory Compatibility Contract:**
  1. `buildDriverSlotsForShop` accepts optional `scheduleExceptions`, `employeeSchedulesByUser`, and `approvedTimeOffByUser` (defaulting to empty collections so existing unit tests calling `buildDriverSlotsForShop` with existing args continue to compile and pass identically).
  2. When a date has a `CLOSED` exception, skip that day in the 7-day slot search (`offset < 18`). When a date has `MODIFIED_HOURS`, use `open_time..close_time` instead of `businessHours[dayKey]`.
  3. For each `techId` in `acceptingTechIds`, when filtering `available_tech_user_ids` for slot `[startMin, startMin + 90]`:
     - If `approvedTimeOffByUser.get(techId)` covers that local date $\rightarrow$ tech is **unavailable** for that slot.
     - Else if `employeeSchedulesByUser.get(techId)` has **at least 1 row** (explicit roster configured for that tech) $\rightarrow$ tech is available **only** if `is_working = true`, slot `[startMin, endMin]` fits within `[shift_start, shift_end]`, and slot does **not** overlap `[lunch_start, lunch_end]`.
     - Else (`0` explicit schedule rows for that tech) $\rightarrow$ **Zero-Config Fallback**: tech is available whenever the shop is open and the tech has no overlapping appointment!
  4. Inside `POST /v1/public/book/:slug/requests` (`booking.ts:169–223`), apply the exact same exception/shift/PTO guard under `pg_advisory_xact_lock` when `preferred_tech_user_id` is passed (returning `409 SLOT_UNAVAILABLE` if shop is closed on that date or `409 TECH_SLOT_UNAVAILABLE` if that mechanic is off/on lunch/on PTO).

---

## Pillar 2: Automated Planned-Service & Lifecycle Retention Rules

### 2.1 Complete Lifecycle Automation Matrix
Extending OpenMechanic's existing `retention_followups` + `retention-scanner.ts` foundation (`0005`, `retention.ts`), V1.10 introduces configurable per-shop `automation_rules` executed cleanly by a background worker dispatcher (`apps/worker/src/jobs/campaign-dispatcher.ts`) and manual Counter triggers:

| Rule Type (`rule_type`) | Trigger Condition & Timing | Message Classification (TCPA) | Default Copy & Destination Link | Dedup / Idempotency Strategy |
| :--- | :--- | :--- | :--- | :--- |
| **`APPT_REMINDER_48H`** | Appointment `status IN ('BOOKED', 'CONFIRMED')` starting in `44h–52h` | **Transactional** (`sms_opt_in` or transactional email; exempt from 14d marketing cap) | *"Reminder from {shop_name}: your {vehicle} is scheduled {date_time}. Reply or call {shop_phone} if you need to reschedule."* | Unique per `(shop_id, rule_id, appointment_id, '48H')` |
| **`APPT_REMINDER_2H`** | Appointment `status IN ('BOOKED', 'CONFIRMED')` starting in `1.5h–2.5h` | **Transactional** (`sms_opt_in`) | *"See you soon at {shop_name}! Your {vehicle} bay is reserved for {time}. Address: {shop_address}."* | Unique per `(shop_id, rule_id, appointment_id, '2H')` |
| **`OIL_SERVICE_DUE`** | Vehicle last completed RO $\ge 90$–$180$ days ago (configurable `delay_days` / mileage cadence) with no newer RO/appointment | **Marketing / Promotional** (requires `marketing_sms_opt_in` or `marketing_email_opt_in` + quiet hours + 14d cap) | *"Hi {first_name}, your {vehicle} is due for oil & safety service at {shop_name}. {promo_snippet} Book: /drivers/{slug}?promo={code}"* | Dedup per `(shop_id, customer_id, vehicle_id, rule_id)` within cooldown window |
| **`DECLINED_JOB_FOLLOWUP`** | Job `approval_status IN ('DECLINED', 'DEFERRED')` on non-voided RO updated $\ge 7$ days ago, not yet re-booked | **Marketing / Promotional** (requires marketing opt-in + quiet hours + 14d cap) | *"Following up on your {vehicle} ({job_title}) from RO #{ro_number}. {promo_snippet} Book anytime: /drivers/{slug}?promo={code}"* | Links to `retention_followups` + `source_job_id` dedup |
| **`POST_VISIT_REVIEW`** | RO transitions to `READY_PICKUP` / `INVOICED` / `CLOSED` $\ge 24\text{h}$ ago, active `approval_tokens` exists, and **no row** in `customer_reviews` for `ro_id` | **Transactional / Service Survey** (or **Marketing** if promo/incentive attached — **must** enforce marketing opt-in if any promo code is included!) | *"Thanks for visiting {shop_name} with your {vehicle}! Share quick verified feedback on your visit: /approve/{token}#review"* | Unique per `(shop_id, ro_id)` (respects `uq_customer_reviews_shop_ro`) |
| **`WIN_BACK_INACTIVE`** | Customer's latest completed RO was $\ge 180$ days ago (`inactive_days`, default `180`) with zero upcoming appointments | **Marketing / Promotional** (strictly requires `marketing_sms_opt_in` / `marketing_email_opt_in` + quiet hours + 14d cap) | *"We miss seeing your {vehicle} at {shop_name}! Enjoy {offer_label} on your next visit: /drivers/{slug}?promo={code}"* | Dedup per `(shop_id, customer_id, rule_id)` within `90d` |

> [!IMPORTANT]
> **Critical Legal Nuance on `POST_VISIT_REVIEW`:** Under FCC TCPA interpretations, a pure informational service follow-up (*"How was your repair?"* with zero coupon or promotional upsell) is informational, **whereas adding a discount/coupon turns it into a dual-purpose telemarketing message** requiring marketing consent. Therefore, OpenMechanic should treat `POST_VISIT_REVIEW` as **marketing-gated whenever a promo coupon is attached** (or require marketing opt-in uniformly on all automated post-visit solicitations to stay maximally conservative).

### 2.2 Audience Segment Filters & Campaign Builder
Shops run seasonal specials (e.g., *"Fall Brake Safety Check"*, *"Pre-Summer A/C Service"*, *"Inactive Customers Win-Back"*). A Boomer-proof campaign builder (`/counter/campaigns`) provides **clear, plain-English audience segments** with live eligible recipient counts (separating **Total Matching Customers** vs. **Opted-In Reachable via SMS / Email**):
- **`ALL_OPTED_IN`**: All retail/fleet customers with active marketing opt-in.
- **`DECLINED_WORK`**: Customers with open `DECLINED` / `DEFERRED` jobs in the past `N` days.
- **`DUE_OIL_SERVICE`**: Customers whose vehicles are overdue for routine maintenance (`>= 90d` or `>= 180d`).
- **`INACTIVE_180D`**: Customers with no completed RO in the last `180+` days (`WIN_BACK`).
- **`VEHICLE_MAKE`** / **`FLEET_ACCOUNTS`** / **`RETAIL_ONLY`**: Optional filters by vehicle make (e.g. `Toyota`, `Ford`) or `customer_type` (`RETAIL | FLEET`).
- **Live Reachability Preview:** Before launching, the counter shows:
  `42 customers match segment · 28 opted in for Marketing SMS · 31 opted in for Marketing Email · 14 skipped (no marketing consent or 14d frequency cap)` — zero guesswork!

### 2.3 Trackable Promo Coupons & `BigInt` Financial Integration
Inspecting `packages/finance/src/line-calc.ts:54–70` and `packages/db/migrations/0001_initial_schema.sql:554–585`:
- OpenMechanic already has first-class `line_type = 'DISCOUNT'` with `discount_tax_scope` (`'PRO_RATA_BY_SUBTOTAL' | 'PARTS_ONLY' | 'LABOR_ONLY' | 'PRE_TAX_NON_TAXABLE'`) and `BigInt` `mulDivHalfUp`.
- **Promo Coupon Design (`promo_coupons`):**
  - `code TEXT` (normalized uppercase, e.g., `BRAKE25`, `WELCOME15`, unique per `(shop_id, upper(code))`).
  - `title TEXT`, `description TEXT`, `discount_type`: `'FIXED_CENTS' | 'PERCENT_BPS'`.
  - `discount_value BIGINT` (cents when `FIXED_CENTS`; basis points `0..10000` when `PERCENT_BPS`, e.g., `1000` = `10%`).
  - `min_ro_subtotal_cents BIGINT` (default `0`), `max_discount_cents BIGINT` (nullable cap for percentage promos, e.g. `$50.00` max off `10%`).
  - `applies_to_scope`: `'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY'` (maps cleanly to `discount_tax_scope`: `'PRO_RATA_BY_SUBTOTAL' | 'LABOR_ONLY' | 'PARTS_ONLY'`).
  - `starts_at TIMESTAMPTZ`, `expires_at TIMESTAMPTZ`, `max_redemptions INTEGER` (nullable), `redemption_count INTEGER`, `show_on_storefront BOOLEAN`, `is_active BOOLEAN`.
- **Pure `BigInt` Discount Calculation (`packages/finance/src/promotions.ts`):**
  - `calculatePromoDiscountCents(input)`:
    - Computes `eligibleSubtotalCents` (sum of positive non-discount line subtotals matching `applies_to_scope`).
    - Rejects if `eligibleSubtotalCents < minRoSubtotalCents` or coupon expired / max redemptions reached.
    - If `FIXED_CENTS`: `raw = discountValue`.
    - If `PERCENT_BPS`: `raw = mulDivHalfUp(eligibleSubtotalCents, discountValue, 10_000n)`.
    - Applies `maxDiscountCents` cap if set: `capped = maxDiscountCents !== null && raw > maxDiscountCents ? maxDiscountCents : raw`.
    - **Mandatory Safety Clamp:** `finalDiscountCents = capped > eligibleSubtotalCents ? eligibleSubtotalCents : capped` (never negative RO total!).
  - **Idempotent Counter RO Application (`POST /v1/repair-orders/:id/apply-promo`):**
    - Uses `idempotency_keys` (`scope = 'PROMO_REDEEM'`) + `FOR UPDATE` row lock on both `repair_orders` and `promo_coupons`.
    - Inserts a `DISCOUNT` line item on the target job (or first non-declined job) using `resolveNewLineItemFinancials`, sets `repair_orders.promo_coupon_id` (and `attributed_campaign_id` if linked), increments `promo_coupons.redemption_count`, and writes `audit_logs`.

### 2.4 `/drivers/[slug]` Current Shop Specials & Closed-RO ROI Attribution
1. **Storefront "Current Shop Specials" (`Z49` on `/drivers/[slug]`):**
   - `GET /v1/public/drivers/shops/:slug` projects active, non-expired, `show_on_storefront = true` coupons into a strict `.strict()` public `PublicShopSpecialDTO` (`id`, `code`, `title`, `description`, `discount_badge`, `expires_at`, `min_spend_cents`) — **never** exposing internal `redemption_count` limits, campaign budgets, or customer PII.
   - Clicking **`Apply Offer & Book`** pre-fills `promo_code` in the booking form (`?promo=CODE`) and stores `appointments.promo_code` on the `REQUESTED` appointment (`booking.ts`). When the advisor checks in that appointment (`schedule-comms.ts:364`), `promo_code` carries directly onto the intake RO banner so the advisor can apply it in 1 click!
2. **Closed-RO Revenue ROI Attribution (`calculateCampaignRoiMetrics`):**
   - Every `campaigns` row tracks `recipients_targeted`, `sent_count`, `failed_count`, `suppressed_count`, `redemption_count`, and attributed closed/invoiced ROs (`repair_orders.attributed_campaign_id` or `repair_orders.promo_coupon_id` where `lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')` and non-voided `invoices`).
   - Using pure `BigInt` cent math (`packages/finance/src/promotions.ts`):
     - `attributed_gross_cents`: sum of non-voided invoice `grand_total_cents` (or RO net subtotal before tax) for attributed ROs.
     - `attributed_discount_cents`: sum of promo discounts granted.
     - `attributed_net_revenue_cents`: `attributed_gross_cents` (net of discounts, since `grand_total_cents` already reflects discounts; or `subtotal_cents - discount_cents` pre-tax).
     - `conversion_rate_bps`: `sentCount > 0n ? mulDivHalfUp(bookedOrClosedCount, 10_000n, sentCount) : 0n`.
     - `revenue_per_message_cents`: `sentCount > 0n ? mulDivHalfUp(attributedRevenueCents, 1n, sentCount) : 0n`.

---

## Pillar 3: TCPA & CAN-SPAM Messaging Compliance

### 3.1 Regulatory Framework & Strict Transactional vs. Marketing Separation
Auto repair shops face **$500–$1,500 per unsolicited text** statutory damages under the **Telephone Consumer Protection Act (TCPA, 47 U.S.C. § 227; 47 CFR § 64.1200)** ([FCC TCPA Rules — 47 CFR § 64.1200](https://www.ecfr.gov/current/title-47/chapter-I/subchapter-B/part-64/subpart-L/section-64.1200)) and up to **$51,744 per violating email** under the **CAN-SPAM Act (15 U.S.C. § 7704; 16 CFR Part 316)** ([FTC CAN-SPAM Compliance Guide](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)).

OpenMechanic V1.10 **must enforce an architectural firewall** between **Transactional Service Messages** and **Marketing / Promotional Messages**:

| Dimension | Transactional Messages | Marketing / Promotional Messages |
| :--- | :--- | :--- |
| **Examples** | Digital Vehicle Inspection (DVI) & estimate approval link (`/approve/:token`), `"Car is ready for pickup"`, `48h / 2h` confirmed appointment reminders, invoice receipt | `WIN_BACK_INACTIVE` promos, seasonal specials (`"Save $25 on Brakes"`), `OIL_SERVICE_DUE` / `DECLINED_JOB_FOLLOWUP` automated outreach, `POST_VISIT_REVIEW` with coupon/incentive |
| **Consent Column** | `customers.sms_opt_in` (transactional SMS) | **`customers.marketing_sms_opt_in`** (SMS) and **`customers.marketing_email_opt_in`** (Email) — **default `false`** on all new and existing customers! |
| **How Consent Is Captured** | Verbal/intake check-in or online booking mobile confirmation (cannot be bundled as forced marketing consent) | **Explicit, unbundled opt-in checkbox** on Counter Intake/CRM & Online Booking (`/drivers/[slug]` / `/book/[slug]`): *"Yes, send me occasional service reminders & shop specials (Reply STOP anytime)"* — **unchecked by default** |
| **Quiet Hours (`08:00`–`20:00`)** | Allowed when customer is actively in bay / pickup / confirmed appointment window | **Strictly blocked** outside **`08:00`–`20:00` in `shops.timezone`** (TCPA safe harbor is 8 AM–9 PM local; `08:00`–`20:00` is even safer against DST/border edge cases!) |
| **Frequency Cap (`14d`)** | Exempt (e.g., 48h + 2h reminders for the same appointment are expected) | **Strictly capped:** max **1 marketing message per customer per `14` days** (`last_marketing_sent_at` / `campaign_deliveries` check) |
| **Opt-Out Handling** | `STOP` disables *both* `marketing_sms_opt_in` and `sms_opt_in` on SMS to strictly honor carrier/CTIA blocking | `STOP` / `UNSUBSCRIBE` / `CANCEL` / `END` / `QUIT` or 1-click `/unsubscribe/[token]` sets marketing opt-in to `false` **immediately** (beats CAN-SPAM's 10-business-day ceiling & FCC's 2024/2025 10-business-day revocation rule!) |

> [!CAUTION]
> **Critical Migration Rule:** Existing `customers.sms_opt_in` is already `true` for seeded demo customers and online booking customers (`booking.ts:244`). Migration `0011` **must NOT** auto-backfill `marketing_sms_opt_in = true` from `sms_opt_in`! Under TCPA `47 CFR § 64.1200(f)(9)`, Prior Express Written Consent (PEWC) for marketing cannot be inferred from transactional consent. `marketing_sms_opt_in` and `marketing_email_opt_in` **must default to `false`** on `ALTER TABLE customers`, with explicit opt-in only (or seeded explicitly on select demo fixtures inside `seedGenuineMotorsDemoExtras()`).

### 3.2 Quiet Hours (`08:00`–`20:00` Shop-Local) & `14d` Frequency Cap Mechanics
1. **Shop-Local Time Evaluation:**
   - Never use UTC hours or server local clock! Compute local hour (`0..23`) and minute (`0..59`) in `shops.timezone` (using the `getLocalDateParts(now, shopTimezone)` pattern already proven in `drivers.ts:130–166`, defaulting safely to `'America/Los_Angeles'` only if invalid).
   - Marketing dispatch is permitted **only** when `localMinutes >= 8 * 60` (`08:00`) and `localMinutes < 20 * 60` (`20:00`).
   - Outside `08:00`–`20:00`, the worker/dispatcher marks deliveries as `DEFERRED_QUIET_HOURS` (or skips with `QUIET_HOURS_BLOCKED` reason on immediate preview/dispatch API), never firing late-night or pre-dawn texts/emails.
   - Note on area-code timezone vs. shop timezone: Because independent auto repair shops serve local drive-in neighborhoods, `shops.timezone` covers 99% of customers; for extra safety, if a customer's phone area code maps to a different continental US zone, `08:00`–`20:00` shop-local still provides a 1-hour buffer on one side, and shops should be warned to keep schedules daytime (`10:00`–`16:00` local).
2. **`14d` Marketing Frequency Cap:**
   - Before queuing or sending any `MARKETING` delivery to `customer_id`, check `campaign_deliveries` where `customer_id = $1`, `message_class = 'MARKETING'`, `status IN ('SENT', 'MANUAL_URI')`, and `sent_at >= now() - interval '14 days'`.
   - If found, record/skip with `status = 'SKIPPED_FREQUENCY_CAP'` (counted transparently in campaign diagnostics so owners understand why 10 of 50 recipients were held back!).

### 3.3 Twilio Inbound `STOP` / `START` Webhook Compliance
Under **CTIA Messaging Principles** and **FCC TCPA Consent Revocation Rules** ([FCC Report and Order FCC 24-24](https://www.fcc.gov/document/fcc-adopts-rules-strengthening-consumer-ability-revoke-consent)):
- Every outbound marketing SMS must append clear opt-out phrasing (e.g., `"Reply STOP to opt out"`).
- In `apps/api/src/routes/webhooks.ts` (`POST /v1/webhooks/twilio/:shopId` and `/v1/webhooks/twilio`), **after** verifying `X-Twilio-Signature` and deduplicating via `webhook_events`:
  - Normalize `Body`: `const keyword = String(payload['Body'] ?? '').trim().toUpperCase().replace(/[^A-Z]/g, '')` (also matching first token if whitespace/punctuation follows).
  - **Opt-Out Keywords (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REVOKE`, `OPTOUT`):**
    - Match customer(s) by last 10 digits of `From` within the tenant `shop_id`.
    - Immediately update `customers SET marketing_sms_opt_in = false, sms_opt_in = false, marketing_opt_in_updated_at = now() WHERE id = ANY(...)`.
    - Log `audit_logs` (`action = 'TWILIO_SMS_OPT_OUT'`, `actor_role = 'WEBHOOK_TWILIO'`) and persist the inbound `customer_messages` row.
    - Return TwiML or JSON confirmation (`opt_out_processed: true`). (Note: if Twilio Advanced Opt-Out is enabled on the shop's Twilio Messaging Service, Twilio sends the carrier confirmation automatically; updating OpenMechanic's DB guarantees OpenMechanic never attempts another send or queues them again.)
  - **Opt-In Keywords (`START`, `UNSTOP`, `YES`):**
    - Immediately update `customers SET marketing_sms_opt_in = true, sms_opt_in = true, marketing_opt_in_updated_at = now() WHERE id = ANY(...)`.
    - Log `audit_logs` (`action = 'TWILIO_SMS_OPT_IN'`, `actor_role = 'WEBHOOK_TWILIO'`).

### 3.4 1-Click Public `/unsubscribe/[token]` (CAN-SPAM & Zero-PII `om_portal`)
CAN-SPAM (`15 U.S.C. § 7704(a)(3)`) requires a working, no-login, no-fee, 1-click (no multi-step survey wall) opt-out link in every marketing email, honored without requiring the recipient to log in or provide extra information:
1. **Token Storage & Security:**
   - Store **only** `unsubscribe_token_hash BYTEA` (SHA-256 of 256-bit `randomBytes(32).toString('base64url')`, indexed uniquely on `customers(unsubscribe_token_hash) WHERE unsubscribe_token_hash IS NOT NULL`), generated lazily when preparing a marketing email/link. Never store plaintext tokens in the DB.
2. **Audited `SECURITY DEFINER` RPC (`public.resolve_unsubscribe_token(p_token_hash BYTEA)`):**
   - Callable by `om_portal` and `om_app` (`LANGUAGE sql STABLE SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`).
   - Joins `customers c` + `shops s` on `c.unsubscribe_token_hash = p_token_hash`.
   - **Zero PII Leakage:** Returns **only**:
     - `shop_id UUID`
     - `customer_id UUID` (used strictly inside `runTenantTx` on the server; **stripped** from the HTTP JSON response!)
     - `shop_name TEXT`
     - `marketing_sms_opt_in BOOLEAN`
     - `marketing_email_opt_in BOOLEAN`
   - **Never** returns `first_name`, `last_name`, `email`, `phone_e164`, `address`, or vehicle data on `GET /v1/public/unsubscribe/:token` or `POST /v1/public/unsubscribe/:token`! Anyone who intercepts or guesses a URL sees zero personal details.
3. **Public Unsubscribe Endpoints & UI (`Z50` `/unsubscribe/[token]`):**
   - `GET /v1/public/unsubscribe/:token`: Returns `{ valid: true, shop_name, marketing_email_opt_in, marketing_sms_opt_in }` (or `404 UNSUBSCRIBE_TOKEN_INVALID`).
   - `POST /v1/public/unsubscribe/:token`: Accepts optional `{ channel: 'EMAIL' | 'SMS' | 'ALL' }` (defaults to `'ALL'` for true 1-click opt-out!), updates `customers` inside `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`, records `audit_logs` (`PUBLIC_UNSUBSCRIBE`), and returns `{ unsubscribed: true, shop_name, marketing_email_opt_in, marketing_sms_opt_in }` with zero PII.
   - **RFC 8058 One-Click Header:** Outbound marketing emails sent via BYO SMTP should include `List-Unsubscribe: <${appOrigin}/unsubscribe/${rawToken}>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.

### 3.5 Distribution Modes: BYO Twilio / BYO SMTP / Zero-Config `sms:` Fallback
OpenMechanic must work both for a zero-budget 1-bay shop on Day 1 and a high-volume multi-bay shop with automated dispatch:
1. **BYO Twilio SMS (`shop_integrations` `provider = 'twilio'`):**
   - Uses existing encrypted `shop_integrations` (`account_sid`, `auth_token`, `from_number`, optional `messaging_service_sid`) and `buildTwilioSmsRequest` / `ByoTwilioSmsNotifier` pattern (`apps/adapters/src/providers/sms.ts`).
2. **BYO SMTP Email (`shop_integrations` `provider = 'smtp'`):**
   - Extend `INTEGRATION_PROVIDERS` in `integrations.ts` with `'smtp'` storing AES-256-GCM encrypted `{ host, port, secure, username, password, from_email, from_name }`.
   - Every CAN-SPAM email payload must include:
     - Physical shop postal address (`shops.address`) in footer
     - Accurate `From` & `Subject` (no deceptive headers)
     - 1-click `/unsubscribe/[token]` link + `List-Unsubscribe` header.
3. **Zero-Config Manual `sms:` & Copy-Paste Fallback:**
   - When neither Twilio nor SMTP is configured (or when the user clicks **"Send via Phone / Copy Text"**), generate cross-platform `sms:` URIs (`buildSmsShareUri`) and `mailto:` / clipboard text per recipient—while **still** logging `campaign_deliveries` (`status = 'MANUAL_URI'`) and enforcing consent + quiet hours + 14d cap!

---

## Pillar 4: Boomer-Proof UX (`1440px` / `720px` / `344px`, Daylight & Under-Lift, `DEBRAND_CLEAN`)

### 4.1 Responsive Ergonomics & Touch Targets Across Breakpoints
Every new V1.10 route (`/counter/scheduler`, `/counter/campaigns`, `/drivers/[slug]` specials section, and `/unsubscribe/[token]`) must pass `0px` horizontal overflow and `axe-core` WCAG 2.2 AA (`0` violations) at **`1440px`**, **`720px`**, and **`344px`** in both **Daylight** and **Under-Lift** themes:

| Surface | `344px` (Narrow Foldable Cover) | `720px` (Tablet / Unfolded) | `1440px` (Desktop Counter / Browser) | Boomer-Proof Clarity Rules |
| :--- | :--- | :--- | :--- | :--- |
| **Counter Nav (`CounterShell.tsx`)** | Slide-over mobile drawer (`w-[256px] max-w-[82vw]`); topbar section title truncates cleanly | Slide-over drawer (`lg:hidden`) | Collapsible left rail (`228px` / `64px`) with clear labels: **`Hours & Staff`** (`/counter/scheduler`) and **`Specials & Campaigns`** (`/counter/campaigns`) | Plain-English labels; keep existing **`Appointments`** (`/counter/schedule`) and **`Follow-Up Calls`** (`/counter/followups`) intact for existing flows |
| **Business Scheduler (`/counter/scheduler`)** | Stacked single-column cards (`grid-cols-1`): Shop Hours day rows stack Day + Open/Close controls; 7-Day Capacity cards in `grid-cols-2` (`tabular-nums`); Employee shift cards stack cleanly | `grid-cols-2` summary cards; 2-col employee roster cards; horizontal scroll wrapper (`overflow-x-auto`) only around dense weekly matrix if needed | `grid-cols-7` 7-day capacity strip + 2-pane layout (Shop Hours & Holidays left, Employee Shifts & PTO Approvals right) | `44px+` inputs & toggle pills; 1-click *"Apply Mon–Fri 8–5"* preset; big green/amber/red utilization bars (`100%` opacity tokens!) |
| **Campaigns & Retention (`/counter/campaigns`)** | Single-column KPI cards (`grid-cols-2` max), stacked Rule toggles, stacked Promo Coupon cards, full-width `48px` primary buttons | `grid-cols-2 md:grid-cols-4` ROI cards; 2-col rule/coupon cards | `grid-cols-4` ROI strip (`Messages Sent`, `Redemptions`, `Attributed ROs`, `Attributed Revenue`) + tabbed/sectioned Rules, Coupons, and Campaign Launcher | Clear plain English: *"Automatic Reminders"*, *"Discount Coupons"*, *"Customer Messages"*; live preview of eligible vs. skipped (opted-out / quiet-hours / 14d-cap) counts |
| **Storefront Specials (`/drivers/[slug]`)** | Full-width stacked Special cards (`min-h-[48px]` `"Apply Offer"` button, `break-words` descriptions) | `grid-cols-2` Special cards | `grid-cols-2 lg:grid-cols-3` Special cards above booking form | Shows savings clearly (`"$25 OFF"` or `"10% OFF"`), expiration date, and minimum spend; tapping pre-fills `promo_code` without page reload |
| **Public Unsubscribe (`/unsubscribe/[token]`)** | Centered single card (`px-3`, `.density-portal`, `48px`–`52px` primary button) | Centered `max-w-lg` card | Centered `max-w-lg` card | Zero login, zero guilt/dark patterns, 1-click **`Unsubscribe from Promotional Messages`** (`min-h-[52px]`), clear distinction from repair updates |

### 4.2 Contrast, Typography & `DEBRAND_CLEAN` Guardrails
1. **100% Opacity Semantic Tokens (`apps/web/src/styles/tokens.css`):**
   - Never apply `opacity-80` or `opacity-65` on foreground text/badges. Use verified Daylight & Under-Lift token pairs (`--text-primary`, `--text-secondary`, `--pass-bg`/`--pass-fg`, `--monitor-bg`/`--monitor-fg`, `--urgent-bg`/`--urgent-fg`, `--accent-solid`/`--accent-solid-fg`).
2. **Numeric Alignment & Overflow Prevention:**
   - All hours (`8.0h / 32.0h`), percentages (`75%`), coupon values (`$25.00`), and ROI revenue (`$4,250.00`) use `tabular-nums`.
   - Every page root uses `min-w-0 overflow-x-clip`; every flex/grid child uses `min-w-0`; multi-word titles and legal disclaimers use `break-words` (never `whitespace-nowrap` on long copy).
3. **Strict `DEBRAND_CLEAN`:**
   - Zero hardcoded shop brand names (and zero occurrences of `"genuine"` anywhere in `apps/web/src` or `apps/api/src`) — all shop names, addresses, phone numbers, and coupon offers load dynamically from tenant DB records.
   - All V1.10 demo data (future holiday exception `> 30d` out, sample mechanic weekly shifts, sample promo coupon, sample automation rules, sample campaign + attributed RO) lives **strictly** in `seedGenuineMotorsDemoExtras()`, leaving `seedTwoShops()` (`1` customer invariant for `tests/rls/rls-penetration.test.ts:80`) 100% untouched.

---

## Architectural Handoff Summary for `@growth-sched-architect` & `@critic-gate`

1. **Database Migration (`0011_scheduler_campaigns_and_retention.sql`):**
   - `customers`: `marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT false`, `marketing_email_opt_in BOOLEAN NOT NULL DEFAULT false`, `marketing_opt_in_updated_at TIMESTAMPTZ`, `unsubscribe_token_hash BYTEA` + unique partial index.
   - `idempotency_keys.scope` CHECK: preserve **all** existing scopes (`'PO_SUBMIT'`, `'MARKETPLACE_ORDER'`, `'PAYMENT'`, `'PORTAL_AUTH'`, `'BATCH_PAYMENT'`) + add `'CAMPAIGN_SEND'` and `'PROMO_REDEEM'`.
   - New tenant tables (`ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`, `REVOKE ALL FROM om_portal`):
     - `shop_schedule_exceptions`, `employee_weekly_schedules`, `employee_time_off`, `promo_coupons`, `automation_rules`, `campaigns`, `campaign_deliveries`.
   - Additive nullable FKs: `repair_orders.{promo_coupon_id, attributed_campaign_id}`, `appointments.promo_code`.
   - Audited `SECURITY DEFINER` RPC `public.resolve_unsubscribe_token(p_token_hash BYTEA)` (`SET search_path = pg_catalog, public`, zero PII).
2. **Pure Contracts & `BigInt` Math:**
   - `@openmechanic/contracts`: `scheduler.ts`, `campaigns.ts` (including `.strict()` public `PublicShopSpecialDTO` and `PublicUnsubscribeStatusDTO`).
   - `@openmechanic/finance`: `promotions.ts` (`calculatePromoDiscountCents` using `mulDivHalfUp` and clamping `<= eligibleSubtotalCents`; `calculateCampaignRoiMetrics` in pure `BigInt`).
   - `@openmechanic/worker`: `campaign-dispatcher.ts` evaluating automation rules + TCPA quiet hours + `14d` frequency cap + marketing vs. transactional opt-in gates.
3. **API & Frontend:**
   - `apps/api/src/routes/{scheduler,campaigns}.ts` + updates to `drivers.ts`, `booking.ts`, `repair-orders.ts`, `webhooks.ts`, `integrations.ts`, `server.ts`.
   - `CounterShell.tsx` nav links, `/counter/scheduler` (`Z47`), `/counter/campaigns` (`Z48`), Counter RO `ro-apply-promo-btn`, `/drivers/[slug]` Current Shop Specials (`Z49`), `/unsubscribe/[token]` (`Z50`).

---

## Sources & Citations

1. **FCC Telephone Consumer Protection Act (TCPA) Rules:** [47 CFR § 64.1200 — Delivery Restrictions (eCFR)](https://www.ecfr.gov/current/title-47/chapter-I/subchapter-B/part-64/subpart-L/section-64.1200), [47 U.S.C. § 227 (Cornell LII)](https://www.law.cornell.edu/uscode/text/47/227), [FCC 24-24 Report & Order on Revocation of Consent](https://www.fcc.gov/document/fcc-adopts-rules-strengthening-consumer-ability-revoke-consent)
2. **FTC CAN-SPAM Act & One-Click Email Compliance:** [FTC CAN-SPAM Act Compliance Guide for Business](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business), [15 U.S.C. § 7704 (Cornell LII)](https://www.law.cornell.edu/uscode/text/15/7704), [RFC 8058 — Signaling One-Click Functionality for List Email Headers](https://datatracker.ietf.org/doc/html/rfc8058)
3. **W3C WCAG 2.2 Accessibility & Touch Targets:** [WCAG 2.2 SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [WCAG 2.2 SC 2.5.8 Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [WCAG 2.2 SC 2.5.5 Target Size (Enhanced)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)
4. **OpenMechanic Inspected Codebase Baselines:**
   - [apps/api/src/routes/drivers.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/drivers.ts)
   - [apps/api/src/routes/booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts)
   - [apps/api/src/routes/retention.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/retention.ts)
   - [apps/api/src/routes/schedule-comms.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/schedule-comms.ts)
   - [apps/api/src/routes/webhooks.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/webhooks.ts)
   - [apps/api/src/routes/repair-orders.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-orders.ts)
   - [apps/api/src/routes/integrations.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/integrations.ts)
   - [apps/api/src/routes/portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts)
   - [apps/worker/src/jobs/retention-scanner.ts](file:///Users/zacharyzell/OpenMechanic/apps/worker/src/jobs/retention-scanner.ts)
   - [apps/adapters/src/providers/sms.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/providers/sms.ts)
   - [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx)
   - [apps/web/src/app/(counter)/counter/schedule/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/schedule/page.tsx)
   - [apps/web/src/app/(counter)/counter/followups/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/followups/page.tsx)
   - [apps/web/src/app/(drivers)/drivers/[slug]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/[slug]/page.tsx)
   - [apps/web/src/app/(portal)/approve/[token]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(portal)/approve/[token]/page.tsx)
   - [apps/web/src/styles/tokens.css](file:///Users/zacharyzell/OpenMechanic/apps/web/src/styles/tokens.css)
   - [packages/finance/src/line-calc.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/line-calc.ts)
   - [packages/db/migrations/0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql)
   - [packages/db/migrations/0005_retention_booking_and_backups.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0005_retention_booking_and_backups.sql)
   - [packages/db/migrations/0008_parts_marketplace_and_job_intel.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0008_parts_marketplace_and_job_intel.sql)
   - [packages/db/migrations/0009_setup_specs_and_fleet_ar.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0009_setup_specs_and_fleet_ar.sql)
   - [packages/db/migrations/0010_customer_companion_app.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0010_customer_companion_app.sql)
