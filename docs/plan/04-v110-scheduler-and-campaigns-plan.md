# OpenMechanic V1.10 Architecture & Implementation Plan: Business Scheduler App, Lifecycle Retention, Campaigns & Messaging Compliance

> **Owner:** Growth & Scheduler Architect (`@growth-sched-architect`)  
> **Stage:** V1.10 Stage 1 Longview Strategic Plan (Pre-Build Gate 1 Target)  
> **Research Input:** [docs/research/07-scheduler-campaigns-retention.md](file:///Users/zacharyzell/OpenMechanic/docs/research/07-scheduler-campaigns-retention.md)  
> **Baseline Codebase Inspected:** `packages/contracts/src/{index,drivers,enums}.ts`, `packages/finance/src/{index,tax,line-calc,matrices}.ts`, `packages/db/src/{schema,seed,client.test}.ts`, `packages/db/migrations/{0001..0010}*.sql`, `apps/worker/src/{index.ts,jobs/retention-scanner.ts}`, `apps/adapters/src/providers/sms.ts`, `apps/api/src/{server,db,financial-service}.ts`, `apps/api/src/routes/{drivers,booking,webhooks,repair-orders,schedule-comms,retention,integrations,settings,intake,portal}.ts`, `apps/web/src/components/counter/CounterShell.tsx`, `apps/web/src/app/(counter)/counter/{ro/[id],schedule,followups}/page.tsx`, `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx`, `apps/web/src/app/(portal)/book/[slug]/page.tsx`, `tests/rls/rls-penetration.test.ts`.

---

## 1. Executive Summary & V1.10 Scope Boundaries

OpenMechanic V1.10 expands the platform from reactive repair order management and consumer discovery into a full **Shop Operating Scheduler + Automated Lifecycle Retention & Promotional Attribution Engine** with fail-closed TCPA and CAN-SPAM compliance:

1. **Business Scheduler App & Employee Shift Roster (`Z47` `/counter/scheduler`):**
   - Visual Mon–Sun shop operating hours (`shops.business_hours_jsonb`), future holiday/closure exceptions (`shop_schedule_exceptions`: `CLOSED | MODIFIED_HOURS`), per-employee weekly shifts + lunch windows + primary bay assignments (`employee_weekly_schedules`), and lightweight PTO/time-off request & Owner/Manager approval (`employee_time_off`: `PENDING | APPROVED | DENIED`).
   - Deterministic **7-day Tech-Hour vs. Booked-Bay capacity meter** (`effectiveTechHours` vs. `bookedApptHours` + utilization %).
   - **Zero-Config Backward Compatibility:** Employees with zero `employee_weekly_schedules` rows default to shop hours inside `buildDriverSlotsForShop()` (`apps/api/src/routes/drivers.ts`) and `booking.ts`, guaranteeing all existing V1.4–V1.9 shops, `v14.test.ts`, `v19.test.ts`, `stage6-v14.spec.ts`, and `stage11-v19.spec.ts` suites continue passing without extra setup.
2. **Lifecycle Retention, Automated Rules, Promo Coupons & Closed-RO ROI (`Z48` `/counter/campaigns`, Counter RO, `Z49` `/drivers/[slug]`):**
   - Configurable automated rules (`automation_rules`: `APPT_REMINDER_48H`, `APPT_REMINDER_2H`, `OIL_SERVICE_DUE`, `DECLINED_JOB_FOLLOWUP`, `POST_VISIT_REVIEW` feeding `/approve/[token]`, `WIN_BACK_INACTIVE`) executed via `apps/worker/src/jobs/campaign-dispatcher.ts`.
   - Audience-segmented broadcast campaigns (`campaigns`, `campaign_deliveries`) with live opt-in & frequency-cap reachability previews.
   - Trackable `BigInt` promo coupons (`promo_coupons`: `FIXED_CENTS | PERCENT_BPS`) calculated by `calculatePromoDiscountCents` (`packages/finance/src/promotions.ts`), displayed on `/drivers/[slug]` (`Z49` Current Shop Specials with `?promo=CODE` pre-fill -> `appointments.promo_code`), applied idempotently to Repair Orders as `DISCOUNT` line items (`POST /v1/repair-orders/:id/apply-promo` + Counter RO `ro-apply-promo-btn`), and attributed to closed/invoiced RO revenue via `calculateCampaignRoiMetrics`.
3. **Fail-Closed TCPA & CAN-SPAM Compliance (`Z50` `/unsubscribe/[token]` & `webhooks.ts`):**
   - Strict architectural firewall between **Transactional** (`customers.sms_opt_in`) and **Marketing** (`customers.marketing_sms_opt_in`, `customers.marketing_email_opt_in`, defaulting `false` and **never** auto-backfilled from `sms_opt_in`).
   - Shop-local quiet hours (`08:00`–`20:00` in `shops.timezone`) and `14d` marketing frequency cap enforced across worker & API dispatchers.
   - Automatic Twilio inbound `STOP`/`UNSUBSCRIBE`/`CANCEL`/`END`/`QUIT` and `START`/`UNSTOP` handling in `webhooks.ts`.
   - Zero-PII 1-click public `/unsubscribe/[token]` (`Z50`) backed by `om_portal` and `SECURITY DEFINER public.resolve_unsubscribe_token(BYTEA)`.
   - Triple delivery support: BYO Twilio SMS, BYO SMTP Email (`shop_integrations` extended to allow `'smtp'`), and zero-config `sms:` URI / clipboard fallback.

### Explicit Non-Goals (YAGNI Guardrails for V1.10)
- **No consumer login accounts:** Unsubscribe and storefront special redemption remain 100% token/slug-based (`om_portal` via `SECURITY DEFINER` RPCs).
- **No complex payroll accrual rules:** `employee_time_off` models operational shop-floor availability (`VACATION | SICK | TRAINING | PERSONAL`), not PTO hour banks or tax withholding.
- **No external third-party ad-network tracking pixels:** All campaign ROI attribution stays first-party inside PostgreSQL (`repair_orders.promo_coupon_id`, `repair_orders.attributed_campaign_id`, `appointments.promo_code`).

---

## 2. Database Migration Contract (`packages/db/migrations/0011_scheduler_campaigns_and_retention.sql`)

All DDL below belongs in `packages/db/migrations/0011_scheduler_campaigns_and_retention.sql` and must be mirrored identically in `packages/db/src/schema.ts`.

### 2.1 `customers` Marketing Consent & Unsubscribe Token Extensions
> [!CAUTION]
> `marketing_sms_opt_in` and `marketing_email_opt_in` **MUST** default to `false` and **MUST NOT** be backfilled from `customers.sms_opt_in`. Under TCPA (`47 CFR § 64.1200`), prior express written consent for marketing cannot be inferred from transactional consent.

```sql
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_email_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_opt_in_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unsubscribe_token_hash BYTEA;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_unsubscribe_token_hash
  ON public.customers (unsubscribe_token_hash)
  WHERE unsubscribe_token_hash IS NOT NULL;
```

### 2.2 Preserve `idempotency_keys.scope` CHECK + Add `'CAMPAIGN_SEND'` & `'PROMO_REDEEM'`
Preserves all 5 existing scopes from `0001`/`0008`/`0009` (`'PO_SUBMIT'`, `'MARKETPLACE_ORDER'`, `'PAYMENT'`, `'PORTAL_AUTH'`, `'BATCH_PAYMENT'`) and adds `'CAMPAIGN_SEND'` & `'PROMO_REDEEM'`:

```sql
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.idempotency_keys'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%PO_SUBMIT%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.idempotency_keys DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_scope_check
  CHECK (scope IN (
    'PO_SUBMIT',
    'MARKETPLACE_ORDER',
    'PAYMENT',
    'PORTAL_AUTH',
    'BATCH_PAYMENT',
    'CAMPAIGN_SEND',
    'PROMO_REDEEM'
  ));
```

### 2.3 Extend `shop_integrations.provider` CHECK for `'smtp'`
`0004_vendor_catalog_and_adapters.sql:52` enforces an inline CHECK on `shop_integrations.provider`. Extend it cleanly to add `'smtp'` while preserving all 6 existing providers:

```sql
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.shop_integrations'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%twilio%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.shop_integrations DROP CONSTRAINT %I', c_name);
  END IF;
END
$$;

ALTER TABLE public.shop_integrations
  ADD CONSTRAINT shop_integrations_provider_check
  CHECK (lower(provider) IN ('twilio', 'stripe', 'partstech', 'worldpac', 'nexpart', 'carfax', 'smtp'));
```

### 2.4 Business Scheduler Tables (`shop_schedule_exceptions`, `employee_weekly_schedules`, `employee_time_off`)

```sql
CREATE TABLE public.shop_schedule_exceptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  exception_date DATE NOT NULL,
  exception_type TEXT NOT NULL CHECK (exception_type IN ('CLOSED', 'MODIFIED_HOURS')),
  open_time TIME,
  close_time TIME,
  label TEXT NOT NULL,
  notes TEXT,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_shop_schedule_exceptions_shop_date UNIQUE (shop_id, exception_date),
  CONSTRAINT chk_shop_schedule_exception_window CHECK (
    (exception_type = 'CLOSED' AND open_time IS NULL AND close_time IS NULL)
    OR (
      exception_type = 'MODIFIED_HOURS'
      AND open_time IS NOT NULL
      AND close_time IS NOT NULL
      AND close_time > open_time
    )
  )
);

CREATE INDEX idx_shop_schedule_exceptions_shop_date
  ON public.shop_schedule_exceptions (shop_id, exception_date);

CREATE TABLE public.employee_weekly_schedules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  is_working BOOLEAN NOT NULL DEFAULT true,
  shift_start_local TIME NOT NULL DEFAULT '08:00:00',
  shift_end_local TIME NOT NULL DEFAULT '17:00:00',
  lunch_start_local TIME,
  lunch_end_local TIME,
  primary_bay_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_employee_weekly_schedules_shop_user_dow UNIQUE (shop_id, user_id, day_of_week),
  CONSTRAINT chk_employee_shift_window CHECK (NOT is_working OR shift_end_local > shift_start_local),
  CONSTRAINT chk_employee_lunch_window CHECK (
    (lunch_start_local IS NULL AND lunch_end_local IS NULL)
    OR (
      lunch_start_local IS NOT NULL
      AND lunch_end_local IS NOT NULL
      AND lunch_end_local > lunch_start_local
      AND lunch_start_local >= shift_start_local
      AND lunch_end_local <= shift_end_local
    )
  )
);

CREATE INDEX idx_employee_weekly_schedules_shop_user
  ON public.employee_weekly_schedules (shop_id, user_id, day_of_week);

CREATE TABLE public.employee_time_off (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  time_off_type TEXT NOT NULL DEFAULT 'VACATION'
    CHECK (time_off_type IN ('VACATION', 'SICK', 'TRAINING', 'PERSONAL')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'DENIED')),
  reason TEXT,
  reviewed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_employee_time_off_dates CHECK (end_date >= start_date)
);

CREATE INDEX idx_employee_time_off_shop_status_dates
  ON public.employee_time_off (shop_id, status, start_date, end_date);

CREATE INDEX idx_employee_time_off_shop_user
  ON public.employee_time_off (shop_id, user_id, start_date, end_date);
```

### 2.5 Promotions, Automation Rules, Campaigns & Deliveries (`promo_coupons`, `automation_rules`, `campaigns`, `campaign_deliveries`)

```sql
CREATE TABLE public.promo_coupons (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('FIXED_CENTS', 'PERCENT_BPS')),
  discount_value BIGINT NOT NULL CHECK (discount_value > 0),
  min_ro_subtotal_cents BIGINT NOT NULL DEFAULT 0 CHECK (min_ro_subtotal_cents >= 0),
  max_discount_cents BIGINT CHECK (max_discount_cents IS NULL OR max_discount_cents > 0),
  applies_to_scope TEXT NOT NULL DEFAULT 'ALL'
    CHECK (applies_to_scope IN ('ALL', 'LABOR_ONLY', 'PARTS_ONLY')),
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  max_redemptions INTEGER CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  redemption_count INTEGER NOT NULL DEFAULT 0 CHECK (redemption_count >= 0),
  show_on_storefront BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_promo_coupons_shop_code UNIQUE (shop_id, code),
  CONSTRAINT chk_promo_coupons_code_norm CHECK (code = upper(btrim(code)) AND char_length(code) BETWEEN 2 AND 32),
  CONSTRAINT chk_promo_coupons_pct_cap CHECK (discount_type <> 'PERCENT_BPS' OR discount_value <= 10000),
  CONSTRAINT chk_promo_coupons_dates CHECK (starts_at IS NULL OR expires_at IS NULL OR expires_at > starts_at)
);

CREATE INDEX idx_promo_coupons_shop_storefront
  ON public.promo_coupons (shop_id, is_active, show_on_storefront, expires_at);

CREATE TABLE public.automation_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL CHECK (
    rule_type IN (
      'APPT_REMINDER_48H',
      'APPT_REMINDER_2H',
      'OIL_SERVICE_DUE',
      'DECLINED_JOB_FOLLOWUP',
      'POST_VISIT_REVIEW',
      'WIN_BACK_INACTIVE'
    )
  ),
  name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('SMS', 'EMAIL', 'BOTH')),
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  delay_hours INTEGER NOT NULL DEFAULT 0 CHECK (delay_hours >= 0),
  delay_days INTEGER NOT NULL DEFAULT 0 CHECK (delay_days >= 0),
  cadence_days INTEGER NOT NULL DEFAULT 90 CHECK (cadence_days >= 0),
  cadence_miles INTEGER CHECK (cadence_miles IS NULL OR cadence_miles > 0),
  message_template TEXT NOT NULL,
  promo_coupon_id UUID REFERENCES promo_coupons(id) ON DELETE SET NULL,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_automation_rules_shop_type UNIQUE (shop_id, rule_type)
);

CREATE TABLE public.campaigns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('SMS', 'EMAIL')),
  segment_type TEXT NOT NULL CHECK (
    segment_type IN (
      'ALL_OPTED_IN',
      'DECLINED_WORK',
      'DUE_OIL_SERVICE',
      'INACTIVE_180D',
      'VEHICLE_MAKE',
      'FLEET_ACCOUNTS',
      'RETAIL_ONLY'
    )
  ),
  segment_filter_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  subject_line TEXT,
  message_body TEXT NOT NULL,
  promo_coupon_id UUID REFERENCES promo_coupons(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED')),
  scheduled_for TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  recipients_targeted INTEGER NOT NULL DEFAULT 0 CHECK (recipients_targeted >= 0),
  sent_count INTEGER NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  suppressed_count INTEGER NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_campaigns_shop_status
  ON public.campaigns (shop_id, status, created_at DESC);

CREATE TABLE public.campaign_deliveries (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES campaigns(id) ON DELETE CASCADE,
  automation_rule_id UUID REFERENCES automation_rules(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  vehicle_id UUID REFERENCES vehicles(id) ON DELETE SET NULL,
  appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  message_class TEXT NOT NULL CHECK (message_class IN ('TRANSACTIONAL', 'MARKETING')),
  channel TEXT NOT NULL CHECK (channel IN ('SMS', 'EMAIL')),
  status TEXT NOT NULL CHECK (
    status IN (
      'QUEUED',
      'SENT',
      'MANUAL_URI',
      'FAILED',
      'SKIPPED_OPT_OUT',
      'SKIPPED_FREQUENCY_CAP',
      'DEFERRED_QUIET_HOURS',
      'SKIPPED_MISSING_CONTACT'
    )
  ),
  dedup_key TEXT NOT NULL,
  rendered_body TEXT NOT NULL,
  provider_message_id TEXT,
  sms_share_uri TEXT,
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_campaign_deliveries_source CHECK (campaign_id IS NOT NULL OR automation_rule_id IS NOT NULL),
  CONSTRAINT uq_campaign_deliveries_shop_dedup UNIQUE (shop_id, dedup_key)
);

CREATE INDEX idx_campaign_deliveries_customer_marketing_cap
  ON public.campaign_deliveries (shop_id, customer_id, message_class, sent_at DESC)
  WHERE message_class = 'MARKETING' AND status IN ('SENT', 'MANUAL_URI');

CREATE INDEX idx_campaign_deliveries_campaign
  ON public.campaign_deliveries (shop_id, campaign_id, status)
  WHERE campaign_id IS NOT NULL;

CREATE INDEX idx_campaign_deliveries_deferred_quiet_hours
  ON public.campaign_deliveries (shop_id, created_at ASC)
  WHERE status = 'DEFERRED_QUIET_HOURS';
```

### 2.6 `repair_orders` & `appointments` Attribution Extensions

```sql
ALTER TABLE public.repair_orders
  ADD COLUMN IF NOT EXISTS promo_coupon_id UUID REFERENCES promo_coupons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS attributed_campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_repair_orders_shop_promo_coupon
  ON public.repair_orders (shop_id, promo_coupon_id)
  WHERE promo_coupon_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_repair_orders_shop_attributed_campaign
  ON public.repair_orders (shop_id, attributed_campaign_id)
  WHERE attributed_campaign_id IS NOT NULL;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS promo_code TEXT;
```

### 2.7 Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` & `om_portal` Isolation
Every new table enforces `ENABLE + FORCE ROW LEVEL SECURITY` (passing `tests/rls/rls-penetration.test.ts`), symmetric `om_app` tenant isolation, and `REVOKE ALL FROM om_portal`:

```sql
DO $$
DECLARE
  tbl TEXT;
  v110_tables TEXT[] := ARRAY[
    'shop_schedule_exceptions',
    'employee_weekly_schedules',
    'employee_time_off',
    'promo_coupons',
    'automation_rules',
    'campaigns',
    'campaign_deliveries'
  ];
BEGIN
  FOREACH tbl IN ARRAY v110_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation ON public.%I FOR ALL TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END
$$;
```

### 2.8 Audited `SECURITY DEFINER` Zero-PII RPC: `public.resolve_unsubscribe_token(BYTEA)`
Callable by `om_portal` and `om_app` to resolve an unsubscribe link without exposing any customer PII (`first_name`, `last_name`, `email`, `phone_e164` are NEVER selected or returned):

```sql
CREATE OR REPLACE FUNCTION public.resolve_unsubscribe_token(p_token_hash BYTEA)
RETURNS TABLE (
  shop_id UUID,
  customer_id UUID,
  shop_name TEXT,
  marketing_sms_opt_in BOOLEAN,
  marketing_email_opt_in BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.shop_id,
    c.id AS customer_id,
    s.name AS shop_name,
    c.marketing_sms_opt_in,
    c.marketing_email_opt_in
  FROM public.customers c
  JOIN public.shops s ON s.id = c.shop_id
  WHERE c.unsubscribe_token_hash = p_token_hash
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.resolve_unsubscribe_token(BYTEA) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_unsubscribe_token(BYTEA) TO om_portal, om_app;
```

### 2.9 Seed Guardrail (`seedTwoShops()` Untouched; V1.10 Fixtures in `seedGenuineMotorsDemoExtras()`)
- **`seedTwoShops(pool)` MUST remain 100% untouched.** Specifically, Shop A's customer count remains `1` (`Elena Vance`) and `users` list remains `['advisor@shopa.local', 'owner@multishop.local', 'tech@shopa.local']` so `tests/rls/rls-penetration.test.ts:80-88` continues passing untouched.
- **All V1.10 demo fixtures live inside `seedGenuineMotorsDemoExtras(pool, seed)`** (idempotent):
  1. **Future Holiday (`> 30d` out):** Insert 1 `shop_schedule_exceptions` row on Shop A (`exception_date = (now() AT TIME ZONE 'America/Los_Angeles')::date + 45`, `exception_type = 'CLOSED'`, `label = 'Shop Appreciation & Equipment Calibration Day'`). **Strictly `> 30` days out** so near-term booking slots (`next 7-18 days`) in `v14`, `v19`, `stage6`, and `stage11` tests remain 100% open!
  2. **Employee Weekly Schedules:** Seed Mon–Fri `08:00-17:00` (`lunch 12:00-13:00`, `Bay 1`) + Sat `08:30-14:00` (`lunch null`, `Bay 1`) for `seed.techAId` (`Casey C.`), and Mon–Fri `08:30-17:30` (**staggered `lunch 14:00-15:00`**, `Bay 2`) + Sat `08:30-14:00` (`lunch null`, `Bay 2`) for `marcusTechId` (`Marcus R.`), with `day_of_week = 0` `is_working = false` for both. Staggering lunches (`12:00–13:00` vs. `14:00–15:00`) guarantees **every** Shop A public slot (`08:30–10:00`, `10:30–12:00`, `12:30–14:00`, `14:30–16:00`) always retains `>= 1` available technician (`v19.test.ts:266` passes regardless of wall-clock execution hour!).
  3. **Pending PTO Request:** Insert 1 `PENDING` `employee_time_off` row (`> 21d` out so it does not block near-term booking slots, e.g. `+25d`..`+26d`) for `marcusTechId` so the Manager Approval queue is immediately populated in `/counter/scheduler`.
  4. **Explicit Marketing Opt-Ins & Unsubscribe Token Hash:** Update 3 Shop A demo customers (`Elena Vance`, `David Keller`, `Sarah Bennett`) with `marketing_sms_opt_in = true`, `marketing_email_opt_in = true`, `marketing_opt_in_updated_at = now()`, and deterministic SHA-256 `unsubscribe_token_hash` for `'shopA_unsub_elena_seed_token_value'` on `seed.customerAId` (leaving Shop B and other customers at `false` to demonstrate opt-in filtering).
  5. **Storefront Promo Coupons:** Seed 2 active `promo_coupons` on Shop A (`BRAKE25`: `FIXED_CENTS` `2500` off `>= 15000`, `show_on_storefront = true`, `expires_at = now() + interval '60 days'`; `OIL15`: `PERCENT_BPS` `1500` (`15%`, max `3000` cents), `show_on_storefront = true`).
  6. **Default Automation Rules & Attributed Campaign:** Seed the 6 `automation_rules` (`APPT_REMINDER_48H` & `POST_VISIT_REVIEW` enabled, others ready to toggle), 1 completed `campaigns` row (`'Spring Brake Safety & Filter Check'`, `status = 'SENT'`, `sent_count = 3`) linked to `BRAKE25`, and 1 closed RO attribution link on a closed Shop A RO (`ro_number = 1010` or `closedRo17`) with `promo_coupon_id` + `attributed_campaign_id` + matching `invoices` row so `/counter/campaigns` ROI KPIs render real `BigInt` numbers out of the box.

---

## 3. Pure Contracts, `BigInt` Math & Worker Dispatcher

### 3.1 `packages/contracts/src/scheduler.ts` (Re-exported from `packages/contracts/src/index.ts`)
- **Enums & Literals:**
  - `ScheduleExceptionTypeValues = ['CLOSED', 'MODIFIED_HOURS'] as const`
  - `TimeOffTypeValues = ['VACATION', 'SICK', 'TRAINING', 'PERSONAL'] as const`
  - `TimeOffStatusValues = ['PENDING', 'APPROVED', 'DENIED'] as const`
  - `DayKeyValues = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const`
- **Zod Validation & DTO Schemas:**
  - `LocalTimeStringSchema`: `z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)`
  - `IsoDateOnlySchema`: `z.string().regex(/^\d{4}-\d{2}-\d{2}$/)`
  - `UpsertScheduleExceptionBodySchema` (`.strict()`): `{ exception_date: IsoDateOnlySchema, exception_type: ScheduleExceptionTypeSchema, open_time: LocalTimeStringSchema.nullable().optional(), close_time: LocalTimeStringSchema.nullable().optional(), label: z.string().trim().min(1).max(120), notes: z.string().trim().max(400).nullable().optional() }` (refined so `CLOSED` forbids times and `MODIFIED_HOURS` requires `close_time > open_time`).
  - `EmployeeDayScheduleInputSchema` (`.strict()`): `{ day_of_week: z.number().int().min(0).max(6), is_working: z.boolean(), shift_start_local: LocalTimeStringSchema, shift_end_local: LocalTimeStringSchema, lunch_start_local: LocalTimeStringSchema.nullable().optional(), lunch_end_local: LocalTimeStringSchema.nullable().optional(), primary_bay_label: z.string().trim().max(40).nullable().optional() }`
  - `UpsertEmployeeWeeklyScheduleBodySchema` (`.strict()`): `{ days: z.array(EmployeeDayScheduleInputSchema).min(1).max(7) }`
  - `CreateTimeOffBodySchema` (`.strict()`): `{ user_id: UuidSchema.optional(), start_date: IsoDateOnlySchema, end_date: IsoDateOnlySchema, time_off_type: TimeOffTypeSchema.optional().default('VACATION'), reason: z.string().trim().max(400).nullable().optional() }`
  - `ReviewTimeOffBodySchema` (`.strict()`): `{ status: z.enum(['APPROVED', 'DENIED']), review_note: z.string().trim().max(400).nullable().optional() }`
  - `DailyCapacityBarSchema` (`.strict()`): `{ date: IsoDateOnlySchema, day_label: z.string(), is_closed: z.boolean(), exception_label: z.string().nullable(), shop_open_hours: z.string().nullable(), bay_capacity_hours: z.number().nonnegative(), tech_scheduled_hours: z.number().nonnegative(), booked_hours: z.number().nonnegative(), effective_capacity_hours: z.number().nonnegative(), utilization_pct: z.number().int().nonnegative(), pending_time_off_count: z.number().int().nonnegative(), overbooked: z.boolean() }`
  - `SchedulerWorkspaceResponseSchema`: `{ shop_timezone, business_hours, bay_labels, exceptions, team_schedules, time_off_requests, capacity_7d }`
- **Pure Capacity & Slot Helpers (optional pure functions in `contracts` or `finance` / `api`):**
  - `parseTimeToMinutes(hhmm: string): number` and `formatMinutesWindow(openMin, closeMin)` shared cleanly without float drift.

### 3.2 `packages/contracts/src/campaigns.ts` (Re-exported from `packages/contracts/src/index.ts`)
- **Enums:**
  - `IdempotencyScopeValues` in `packages/contracts/src/enums.ts`: update to include `'BATCH_PAYMENT'`, `'CAMPAIGN_SEND'`, and `'PROMO_REDEEM'` alongside `'PO_SUBMIT'`, `'MARKETPLACE_ORDER'`, `'PAYMENT'`, `'PORTAL_AUTH'`.
  - `PromoDiscountTypeSchema = z.enum(['FIXED_CENTS', 'PERCENT_BPS'])`
  - `PromoAppliesToScopeSchema = z.enum(['ALL', 'LABOR_ONLY', 'PARTS_ONLY'])`
  - `AutomationRuleTypeSchema = z.enum(['APPT_REMINDER_48H', 'APPT_REMINDER_2H', 'OIL_SERVICE_DUE', 'DECLINED_JOB_FOLLOWUP', 'POST_VISIT_REVIEW', 'WIN_BACK_INACTIVE'])`
  - `AutomationChannelSchema = z.enum(['SMS', 'EMAIL', 'BOTH'])`
  - `CampaignChannelSchema = z.enum(['SMS', 'EMAIL'])`
  - `CampaignSegmentTypeSchema = z.enum(['ALL_OPTED_IN', 'DECLINED_WORK', 'DUE_OIL_SERVICE', 'INACTIVE_180D', 'VEHICLE_MAKE', 'FLEET_ACCOUNTS', 'RETAIL_ONLY'])`
  - `CampaignStatusSchema = z.enum(['DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED'])`
  - `DeliveryMessageClassSchema = z.enum(['TRANSACTIONAL', 'MARKETING'])`
  - `DeliveryStatusSchema = z.enum(['QUEUED', 'SENT', 'MANUAL_URI', 'FAILED', 'SKIPPED_OPT_OUT', 'SKIPPED_FREQUENCY_CAP', 'DEFERRED_QUIET_HOURS', 'SKIPPED_MISSING_CONTACT'])`
- **DTOs & Request Schemas (all public DTOs `.strict()`):**
  - `CreatePromoCouponBodySchema` (`.strict()`): `{ code: z.string().trim().min(2).max(32).transform((v) => v.toUpperCase()), title: z.string().trim().min(1).max(120), description: z.string().trim().max(400).nullable().optional(), discount_type: PromoDiscountTypeSchema, discount_value: z.number().int().positive(), min_ro_subtotal_cents: z.number().int().nonnegative().optional().default(0), max_discount_cents: z.number().int().positive().nullable().optional(), applies_to_scope: PromoAppliesToScopeSchema.optional().default('ALL'), starts_at: IsoDateTimeSchema.nullable().optional(), expires_at: IsoDateTimeSchema.nullable().optional(), max_redemptions: z.number().int().positive().nullable().optional(), show_on_storefront: z.boolean().optional().default(false), is_active: z.boolean().optional().default(true) }` (plus `.refine` enforcing `discount_value <= 10000` when `PERCENT_BPS`).
  - `UpdatePromoCouponBodySchema` (`.strict()`): partial editable fields (`title`, `description`, `expires_at`, `max_redemptions`, `show_on_storefront`, `is_active`).
  - `UpsertAutomationRuleBodySchema` (`.strict()`): `{ is_enabled: z.boolean().optional(), channel: AutomationChannelSchema.optional(), delay_hours: z.number().int().nonnegative().max(720).optional(), delay_days: z.number().int().nonnegative().max(3650).optional(), cadence_days: z.number().int().nonnegative().max(3650).optional(), cadence_miles: z.number().int().positive().max(200_000).nullable().optional(), message_template: z.string().trim().min(5).max(1000).optional(), promo_coupon_id: UuidSchema.nullable().optional() }`
  - `CreateCampaignBodySchema` (`.strict()`): `{ name: z.string().trim().min(1).max(120), channel: CampaignChannelSchema, segment_type: CampaignSegmentTypeSchema, segment_filter_jsonb: z.object({ make: z.string().trim().max(60).optional(), min_days_since_visit: z.number().int().positive().optional(), customer_type: z.enum(['RETAIL', 'FLEET']).optional() }).strict().optional().default({}), subject_line: z.string().trim().max(160).nullable().optional(), message_body: z.string().trim().min(5).max(1200), promo_coupon_id: UuidSchema.nullable().optional(), scheduled_for: IsoDateTimeSchema.nullable().optional() }`
  - `ApplyRoPromoBodySchema` (`.strict()`): `{ promo_code: z.string().trim().min(2).max(32), job_id: UuidSchema.optional(), campaign_id: UuidSchema.nullable().optional(), expected_version: z.number().int().positive().optional(), idempotency_key: z.string().trim().min(1).max(128).optional() }`
  - **`PublicShopSpecialDTOSchema` (`.strict()`):** `{ id: UuidSchema, code: z.string().min(2), title: z.string().min(1), description: z.string().nullable(), discount_type: PromoDiscountTypeSchema, discount_value: z.number().int().positive(), discount_badge: z.string().min(1), min_ro_subtotal_cents: NonNegativeCentsSchema, max_discount_cents: NonNegativeCentsSchema.nullable(), applies_to_scope: PromoAppliesToScopeSchema, expires_at: IsoDateTimeSchema.nullable() }` (Zero `redemption_count`, `max_redemptions`, `created_by_user_id`, or customer PII!).
  - **`PublicUnsubscribeStatusDTOSchema` (`.strict()`):** `{ valid: z.literal(true), shop_name: z.string().min(1), marketing_sms_opt_in: z.boolean(), marketing_email_opt_in: z.boolean() }` (Zero PII!).
  - **`PublicUnsubscribeActionBodySchema` (`.strict()`):** `{ channel: z.enum(['EMAIL', 'SMS', 'ALL']).optional().default('ALL') }`
- **Also update `packages/contracts/src/drivers.ts`:**
  - Extend `PublicShopDetailDTOSchema` with optional `specials: z.array(PublicShopSpecialDTOSchema).optional().default([])` and `upcoming_closures: z.array(z.object({ exception_date: IsoDateOnlySchema, exception_type: ScheduleExceptionTypeSchema, label: z.string(), open_time: z.string().nullable(), close_time: z.string().nullable() }).strict()).optional().default([])` so `/drivers/[slug]` renders specials and closure alerts in a single round-trip while remaining backward compatible with `PublicShopDetailDTOSchema.parse(...)`.

### 3.3 `packages/finance/src/promotions.ts` (Re-exported from `packages/finance/src/index.ts`)
Pure **`BigInt` cents** promotion & ROI math (zero IEEE-754 floating-point math for money):

```ts
export interface PromoCouponCalcInput {
  discountType: 'FIXED_CENTS' | 'PERCENT_BPS';
  discountValue: bigint;       // cents for FIXED_CENTS, 1..10000 bps for PERCENT_BPS
  minRoSubtotalCents: bigint;  // >= 0n
  maxDiscountCents: bigint | null;
  appliesToScope: 'ALL' | 'LABOR_ONLY' | 'PARTS_ONLY';
  lines: readonly {
    lineType: LineType;
    lineSubtotalCents: bigint;
  }[];
}

export interface PromoCouponCalcResult {
  eligibleSubtotalCents: bigint;
  discountCents: bigint;
  discountTaxScope: DiscountTaxScope; // 'PRO_RATA_BY_SUBTOTAL' | 'LABOR_ONLY' | 'PARTS_ONLY'
}
```
**Invariants in `calculatePromoDiscountCents`:**
1. Validates `discountValue > 0n`, `minRoSubtotalCents >= 0n`, `maxDiscountCents === null || maxDiscountCents > 0n`, and if `PERCENT_BPS`, `discountValue <= 10_000n` (throws `FinanceMathError` on invalid bounds).
2. Sums positive `lineSubtotalCents` across lines matching `appliesToScope`:
   - `'PARTS_ONLY'`: `lineType === 'PART'` (`discountTaxScope = 'PARTS_ONLY'`)
   - `'LABOR_ONLY'`: `lineType === 'REPAIR_LABOR' || lineType === 'DIAGNOSTIC_LABOR'` (`discountTaxScope = 'LABOR_ONLY'`)
   - `'ALL'`: `lineType !== 'DISCOUNT' && lineType !== 'CORE_DEPOSIT'` (`discountTaxScope = 'PRO_RATA_BY_SUBTOTAL'`)
3. Accounts for existing `DISCOUNT` line items already present on the RO so multiple/manual discounts + a promo coupon can **never** sum above the RO's eligible subtotal:
   - Sums existing `DISCOUNT` line magnitudes (`existingDiscountCents`, using `abs(lineSubtotalCents)`) — specifically discounts matching the target `discountTaxScope` or `'PRO_RATA_BY_SUBTOTAL'` (or all existing RO `DISCOUNT` lines for conservative safety when `appliesToScope === 'ALL'`).
   - Computes `remainingEligibleCents = eligibleSubtotalCents > existingDiscountCents ? eligibleSubtotalCents - existingDiscountCents : 0n`.
4. Checks `eligibleSubtotalCents >= minRoSubtotalCents` AND `remainingEligibleCents > 0n`; if below minimum or zero remaining eligible subtotal after prior discounts, throws `FinanceMathError('RO eligible subtotal does not meet coupon minimum or remaining balance')`.
5. Computes raw discount:
   - `FIXED_CENTS`: `raw = discountValue`
   - `PERCENT_BPS`: `raw = mulDivHalfUp(remainingEligibleCents, discountValue, 10_000n)`
6. Applies optional cap: `capped = maxDiscountCents !== null && raw > maxDiscountCents ? maxDiscountCents : raw`.
7. **Mandatory Clamp:** `discountCents = minBigInt(capped, remainingEligibleCents)` so a coupon combined with any existing RO `DISCOUNT` lines can never push an RO subtotal negative!

**Pure `BigInt` ROI Metrics (`calculateCampaignRoiMetrics`):**
```ts
export interface CampaignRoiInput {
  recipientsTargeted: bigint;
  sentCount: bigint;
  suppressedCount: bigint;
  failedCount: bigint;
  attributedRos: readonly {
    invoiceGrandTotalCents: bigint;
    promoDiscountCents: bigint;
  }[];
}

export interface CampaignRoiMetricsResult {
  sentCount: bigint;
  attributedRoCount: bigint;
  attributedGrossRevenueCents: bigint; // sum(invoiceGrandTotalCents)
  attributedDiscountCents: bigint;     // sum(promoDiscountCents)
  conversionRateBps: bigint;           // sentCount > 0n ? mulDivHalfUp(attributedRoCount, 10_000n, sentCount) : 0n
  revenuePerSentCents: bigint;         // sentCount > 0n ? mulDivHalfUp(attributedGrossRevenueCents, 1n, sentCount) : 0n
}
```
All values validated non-negative, raising `FinanceMathError` on negative inputs.

### 3.4 Pure Compliance Helpers & Worker (`apps/worker/src/jobs/campaign-dispatcher.ts`)
Exported cleanly from `apps/worker/src/index.ts` and usable by both worker cron ticks and API dispatch routes:
1. **`isWithinShopQuietHours(now: Date, timeZone: string): { allowed: boolean; localHour: number; localMinute: number }`:**
   - Uses `Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', ... })` (falling back to `'America/Los_Angeles'` only if invalid timezone).
   - `localMinutes = localHour * 60 + localMinute`; `allowed = localMinutes >= 8 * 60 && localMinutes < 20 * 60` (`08:00`–`19:59:59`, strictly inside `08:00`–`20:00`).
2. **`evaluateRecipientComplianceGate(input)`:**
   - **Transactional (`APPT_REMINDER_48H`, `APPT_REMINDER_2H`, or `POST_VISIT_REVIEW` with NO `promo_coupon_id`):**
     - Requires `customer.sms_opt_in` (for `SMS`) or `Boolean(customer.email)` (for `EMAIL`).
     - Exempt from 14d marketing frequency cap (`APPT_REMINDER_*` also allowed when appointment is upcoming).
   - **Marketing (`OIL_SERVICE_DUE`, `DECLINED_JOB_FOLLOWUP`, `WIN_BACK_INACTIVE`, `POST_VISIT_REVIEW` WITH `promo_coupon_id`, and all `campaigns`):**
     - Requires `customer.marketing_sms_opt_in === true` (for `SMS`) or `customer.marketing_email_opt_in === true` (for `EMAIL`) -> else `'SKIPPED_OPT_OUT'`.
     - Requires valid phone/email -> else `'SKIPPED_MISSING_CONTACT'`.
     - Requires `!withinQuietHours` -> else `'DEFERRED_QUIET_HOURS'`.
     - Requires no `campaign_deliveries` row for `customer_id` with `message_class = 'MARKETING' AND status IN ('SENT', 'MANUAL_URI') AND sent_at >= now - 14 days` -> else `'SKIPPED_FREQUENCY_CAP'`.
3. **`dispatchShopCampaignOrRules(client, ctx, shopId, options)` & `dispatchDeferredQuietHoursDeliveries(client, ctx, shopId, now)`:**
   - Runs inside `withTenantTx` (RLS enforced), resolves shop's BYO Twilio (`shop_integrations` `'twilio'`), BYO SMTP (`shop_integrations` `'smtp'`), or zero-config `sms:` URI fallback (`SmsUriFallbackNotifier`), lazily creates SHA-256 `unsubscribe_token_hash` for customers receiving marketing links/emails, and **must NOT deadlock `DEFERRED_QUIET_HOURS` rows**:
     - Inserts/upserts `campaign_deliveries` using:
       ```sql
       INSERT INTO public.campaign_deliveries (...) VALUES (...)
       ON CONFLICT (shop_id, dedup_key) DO UPDATE SET
         status = EXCLUDED.status,
         rendered_body = EXCLUDED.rendered_body,
         provider_message_id = EXCLUDED.provider_message_id,
         sms_share_uri = EXCLUDED.sms_share_uri,
         error_message = EXCLUDED.error_message,
         sent_at = EXCLUDED.sent_at
       WHERE public.campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'
       RETURNING id, status;
       ```
       Rows already in `'SENT'`, `'MANUAL_URI'`, `'SKIPPED_*'`, or `'FAILED'` are **never** overwritten or re-sent.
     - **`dispatchDeferredQuietHoursDeliveries`:** When `isWithinShopQuietHours(now, shop.timezone).allowed === true`, scans `campaign_deliveries WHERE status = 'DEFERRED_QUIET_HOURS' FOR UPDATE SKIP LOCKED`, re-verifies current `marketing_sms_opt_in`/`marketing_email_opt_in` and `14d` frequency cap (transitioning opted-out customers to `'SKIPPED_OPT_OUT'` or capped customers to `'SKIPPED_FREQUENCY_CAP'`), dispatches eligible deliveries, logs `customer_messages`, and reconciles parent `campaigns.{sent_count, suppressed_count, failed_count, status}` from exact `GROUP BY status` counts (never blind `+=` double-counting!).
   - **TCPA/CAN-SPAM Footer Injection:** Automatically appends `"Reply STOP to opt out"` to SMS and `List-Unsubscribe` + `${appOrigin}/unsubscribe/${rawToken}` to marketing emails.

---

## 4. Backend API Routes (`apps/api`)

All new route modules registered in `apps/api/src/server.ts`.

### 4.1 `apps/api/src/routes/scheduler.ts`
1. **`GET /v1/scheduler/workspace`** (`requireAuth`):
   - Query: `from?` (`YYYY-MM-DD`, default today in `shops.timezone`), `days?` (`1..31`, default `7`).
   - Returns:
     - `shop_timezone`, `business_hours` (`sanitizeBusinessHours(shop.business_hours_jsonb)`), `bay_labels` (`Array.isArray(shop.bay_labels_jsonb) ? shop.bay_labels_jsonb : ['Bay 1','Bay 2','Bay 3','Bay 4']`).
     - `exceptions` from `shop_schedule_exceptions` (`ORDER BY exception_date ASC`).
     - `team_schedules`: all active team members (`users` joined via `user_shop_roles` in `session.shopId`) with `role_code`, `is_public_mechanic`, `has_explicit_schedule`, and `days` (`employee_weekly_schedules`).
     - `time_off_requests` from `employee_time_off` joined with `users.full_name` & reviewer name (`ORDER BY start_date ASC, created_at DESC`).
     - `capacity_7d`: 7-day deterministic capacity array (`DailyCapacityBarSchema`) computing `bay_capacity_hours`, `tech_scheduled_hours` (using zero-config fallback when tech has 0 `employee_weekly_schedules` rows, subtracting `lunch` and `APPROVED` PTO), `booked_hours` (from `appointments` `status NOT IN ('CANCELLED', 'NO_SHOW')`), `effective_capacity_hours = min(bay, tech)`, `utilization_pct`, `pending_time_off_count`, and `overbooked`.
2. **`PUT /v1/scheduler/business-hours`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`):
   - Body: `{ business_hours: BusinessHoursMapSchema }`.
   - Validates each non-null window (`HH:MM-HH:MM` with `close > open`), updates `shops.business_hours_jsonb`, logs `UPDATE_BUSINESS_HOURS` to `audit_logs`, publishes `scheduler.updated` SSE event, returns updated workspace hours.
3. **`POST /v1/scheduler/exceptions`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`):
   - Body: `UpsertScheduleExceptionBodySchema`.
   - Upserts `shop_schedule_exceptions` (`ON CONFLICT (shop_id, exception_date) DO UPDATE`), appends `audit_logs` (`UPSERT_SCHEDULE_EXCEPTION`), publishes `scheduler.updated`, returns `201` `{ exception }`.
4. **`DELETE /v1/scheduler/exceptions/:id`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`):
   - Deletes exception inside RLS, appends `audit_logs`, publishes `scheduler.updated`, returns `{ ok: true }`.
5. **`PUT /v1/scheduler/employees/:userId/weekly-schedule`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`):
   - Verifies `userId` belongs to `session.shopId` via `user_shop_roles` (`404 TEAM_MEMBER_NOT_FOUND`).
   - Parses `UpsertEmployeeWeeklyScheduleBodySchema`, upserts each day (`ON CONFLICT (shop_id, user_id, day_of_week) DO UPDATE`), appends `audit_logs` (`UPSERT_EMPLOYEE_SCHEDULE`), publishes `scheduler.updated`, returns `{ user_id, days }`.
6. **`POST /v1/scheduler/time-off`** (`requireAuth` — any active shop team member):
   - Body: `CreateTimeOffBodySchema`. If `body.user_id` is passed and differs from `session.userId`, requires `OWNER` or `MANAGER` (`403 FORBIDDEN`).
   - Inserts `employee_time_off` with `status = 'PENDING'`, appends `audit_logs` (`REQUEST_TIME_OFF`), returns `201` `{ time_off }`.
7. **`PATCH /v1/scheduler/time-off/:id/review`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`):
   - Body: `ReviewTimeOffBodySchema`. Locks row `FOR UPDATE`, sets `status` (`APPROVED | DENIED`), `reviewed_by_user_id = session.userId`, `reviewed_at = now()`, `review_note`, appends `audit_logs` (`REVIEW_TIME_OFF`), publishes `scheduler.updated`, returns `{ time_off }`.

### 4.2 `apps/api/src/routes/campaigns.ts`
1. **Promos:**
   - `GET /v1/campaigns/promos` (`requireAuth`): lists `promo_coupons` for active shop + redemption counts.
   - `POST /v1/campaigns/promos` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): creates coupon (`409 DUPLICATE_PROMO_CODE` on `uq_promo_coupons_shop_code`), logs `audit_logs`.
   - `PATCH /v1/campaigns/promos/:id` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): toggles `is_active`, `show_on_storefront`, `expires_at`, `max_redemptions`, logs `audit_logs`.
2. **Automation Rules:**
   - `GET /v1/campaigns/automations` (`requireAuth`): auto-provisions default disabled `automation_rules` templates (`ensureDefaultAutomationRules`) if shop has 0 rows yet, returns all 6 rules joined with promo code info + delivery counts.
   - `PUT /v1/campaigns/automations/:ruleType` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER'])`): updates `is_enabled`, `channel`, cadence, template, `promo_coupon_id`, logs `audit_logs`.
   - `POST /v1/campaigns/automations/run` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): runs `dispatchAutomationRulesForShop(...)` deterministically (accepts optional `now_override_iso` ONLY in non-production/test or uses `new Date()`, evaluates quiet hours & 14d cap, returns delivery breakdown).
3. **Campaigns, Segment Preview & ROI:**
   - `GET /v1/campaigns` (`requireAuth`): returns `campaigns` + aggregated `BigInt` ROI summary (`calculateCampaignRoiMetrics` across `repair_orders` with `attributed_campaign_id` / `promo_coupon_id` and non-voided `invoices`).
   - `POST /v1/campaigns` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): creates `DRAFT` campaign, logs `audit_logs`.
   - `POST /v1/campaigns/preview-audience` (`requireAuth`): evaluates `segment_type` + `segment_filter_jsonb` + `channel`, returning `{ total_matching, reachable_count, opted_out_count, frequency_capped_count, missing_contact_count, within_quiet_hours }`.
   - `POST /v1/campaigns/:id/send` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`):
     - Requires `Idempotency-Key` header (or `body.idempotency_key`), acquires `pg_advisory_xact_lock(pg_catalog.hashtext(session.shopId || ':campaign:' || id))`, checks `idempotency_keys` (`scope = 'CAMPAIGN_SEND'`) first (replaying stored response if duplicate key), locks `campaigns` row `FOR UPDATE`, and rejects non-replayed calls with **`409 CAMPAIGN_ALREADY_SENT`** if `campaign.status IN ('SENT', 'CANCELLED', 'SENDING')`.
     - Enforces TCPA marketing consent (`marketing_sms_opt_in` / `marketing_email_opt_in`), shop-local quiet hours (`08:00`–`20:00`), and `14d` marketing frequency cap:
       - If launched during quiet hours, records recipient `campaign_deliveries` with `status = 'DEFERRED_QUIET_HOURS'` and sets `campaign.status = 'SCHEDULED'` so `dispatchDeferredQuietHoursDeliveries` (on worker tick or `POST /v1/campaigns/:id/drain-deferred` / `POST /v1/campaigns/automations/run`) drains them cleanly once inside `08:00`–`20:00` and promotes `campaign.status` to `'SENT'` via exact `GROUP BY status` count reconciliation.
       - If inside `08:00`–`20:00`, dispatches immediately using `ON CONFLICT (shop_id, dedup_key) DO UPDATE ... WHERE status = 'DEFERRED_QUIET_HOURS'`, reconciles counters, sets `campaign.status = 'SENT'`, `sent_at = now()`, and persists `idempotency_keys` response.
   - `POST /v1/campaigns/drain-deferred` (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`): invokes `dispatchDeferredQuietHoursDeliveries(client, ctx, session.shopId, now)` and returns updated campaign/rule delivery counts.
4. **Public 1-Click Unsubscribe (`om_portal` + zero PII):**
   - `GET /v1/public/unsubscribe/:token`: hashes `token` via SHA-256 (`createHash('sha256').update(token).digest()`), queries `ctx.portalPool` -> `SELECT * FROM public.resolve_unsubscribe_token($1)` (`404 UNSUBSCRIBE_TOKEN_INVALID` if not found), returns `PublicUnsubscribeStatusDTOSchema.parse({ valid: true, shop_name, marketing_sms_opt_in, marketing_email_opt_in })` — **zero PII!**
   - `POST /v1/public/unsubscribe/:token`: hashes `token`, resolves via `ctx.portalPool` -> `public.resolve_unsubscribe_token($1)`, opens `runTenantTx(ctx, resolved.shop_id, 'portal_guest', ...)`, updates `customers` (`marketing_sms_opt_in = false` if `SMS|ALL`, `marketing_email_opt_in = false` if `EMAIL|ALL`, `marketing_opt_in_updated_at = now()`), appends `audit_logs` (`PUBLIC_UNSUBSCRIBE`, `actor_role = 'PUBLIC_UNSUBSCRIBE'`), returns `{ unsubscribed: true, shop_name, marketing_sms_opt_in, marketing_email_opt_in }` — **zero PII!**

### 4.3 Updates to Existing Routes (`drivers.ts`, `booking.ts`, `repair-orders.ts`, `webhooks.ts`, `integrations.ts`, `intake.ts`, `server.ts`)
1. **`apps/api/src/routes/drivers.ts` & `booking.ts`:**
   - Extend `buildDriverSlotsForShop()` with optional `scheduleExceptions`, `employeeSchedulesByUser`, and `approvedTimeOffByUser`.
   - On `CLOSED` exception dates: skip day (`addedDays` does not increment). On `MODIFIED_HOURS`: override day's `openMin`/`closeMin`.
   - For each slot's `available_tech_user_ids`: exclude techs with `APPROVED` `employee_time_off` covering that date; for techs with `>= 1` `employee_weekly_schedules` rows, require `is_working = true`, slot within `[shift_start, shift_end]`, and no overlap with `[lunch_start, lunch_end]`. Techs with `0` schedule rows keep **Zero-Config Fallback**!
   - `GET /v1/public/drivers/shops/:slug`: also load `specials` (`promo_coupons` where `is_active = true AND show_on_storefront = true AND (starts_at IS NULL OR starts_at <= now()) AND (expires_at IS NULL OR expires_at > now()) AND (max_redemptions IS NULL OR redemption_count < max_redemptions)`) projected into `PublicShopSpecialDTOSchema` + `upcoming_closures` (`shop_schedule_exceptions` next 60 days).
   - `POST /v1/public/book/:slug/requests`:
     - Under `pg_advisory_xact_lock`, also verify the requested date is not `CLOSED` (`409 SLOT_UNAVAILABLE`) and if `preferred_tech_user_id` is passed, verify tech is not on `APPROVED` PTO and slot fits their explicit shift without lunch overlap (`409 TECH_SLOT_UNAVAILABLE`).
     - Accept optional `promo_code`, `marketing_sms_opt_in`, `marketing_email_opt_in`. Store normalized `promo_code` on `appointments.promo_code`; persist explicit opt-ins (`marketing_opt_in_updated_at = now()`) only when checked `true` (never auto-setting `marketing_sms_opt_in = true` from `sms_opt_in`).
2. **`apps/api/src/routes/repair-orders.ts`:**
   - Extend `buildFullRoDetail` to include `promo_coupon_id`, `attributed_campaign_id`, applied `promo_coupon` summary (if linked), and `booked_promo_code` (from linked `appointments.promo_code`).
   - Add **`POST /v1/repair-orders/:id/apply-promo`** (`requireAuth`):
     - Requires `Idempotency-Key` header or `body.idempotency_key`, acquires `pg_advisory_xact_lock(pg_catalog.hashtext(session.shopId || ':promo:' || id))`, checks `idempotency_keys` (`scope = 'PROMO_REDEEM'`) first, locks `repair_orders` (`FOR UPDATE`) and `promo_coupons` (`FOR UPDATE`).
     - Enforces optimistic concurrency (`if (body.expected_version !== undefined && ro.version !== body.expected_version) throw new ApiError(409, 'VERSION_CONFLICT', ...)`).
     - Enforces RO state (`422 RO_LOCKED` if `INVOICED`/`CLOSED`/`VOIDED`) and single-promo-per-RO invariant (**`if (ro.promo_coupon_id !== null) throw new ApiError(409, 'PROMO_ALREADY_APPLIED', ...)`**).
     - Verifies coupon `is_active`, date window (`starts_at`/`expires_at`), and `max_redemptions`, calls `calculatePromoDiscountCents(...)` (`@openmechanic/finance`, accounting for any existing `DISCOUNT` line items on the RO), inserts `DISCOUNT` `line_items` row via `resolveNewLineItemFinancials`, updates `repair_orders` (`promo_coupon_id`, `attributed_campaign_id`, **`version = version + 1`**, `updated_at = now()`), increments `promo_coupons.redemption_count`, writes `audit_logs`, saves `idempotency_keys`, publishes `ro.updated`, and returns full RO detail + `applied_promo`.
3. **`apps/api/src/routes/webhooks.ts`:**
   - Inside verified Twilio webhook handler (`signatureVerified === true`), after deduplicating `webhook_events`:
     - **Shared-Phone Multi-Customer Matching (NO `LIMIT 1`):** Normalize `From` digits (`const digits = fromRaw.replace(/\D/g, '')`); when `digits.length >= 10`, match **all** shop customers using `right(regexp_replace(COALESCE(phone_e164, ''), '\D', '', 'g'), 10) = $1` (`digits.slice(-10)`) without `LIMIT 1` (falling back to exact normalized E.164 match only when `< 10` digits).
     - Normalize `Body`: extract uppercase alphanumeric token (`const cleanToken = bodyText.trim().toUpperCase().replace(/[^A-Z]/g, '')` and first word).
     - If opt-out (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, `REVOKE`, `OPTOUT`):
       - Update **all** matched shop customers (`WHERE id = ANY($1::uuid[])`): `SET marketing_sms_opt_in = false, sms_opt_in = false, marketing_opt_in_updated_at = now()`.
       - Write `audit_logs` (`action = 'TWILIO_SMS_OPT_OUT'`, `actor_role = 'WEBHOOK_TWILIO'`) for every affected customer row.
     - If opt-in (`START`, `UNSTOP`, `YES`):
       - Update **all** matched shop customers (`WHERE id = ANY($1::uuid[])`): `SET marketing_sms_opt_in = true, sms_opt_in = true, marketing_opt_in_updated_at = now()`.
       - Write `audit_logs` (`action = 'TWILIO_SMS_OPT_IN'`, `actor_role = 'WEBHOOK_TWILIO'`) for every affected customer row.
4. **`apps/api/src/routes/integrations.ts` & `intake.ts` & `schedule-comms.ts`:**
   - Add `'smtp'` to `INTEGRATION_PROVIDERS` in `integrations.ts` (and `from_email`, `from_name`, `host`, `port`, `secure` masked preview support).
   - `intake.ts`: allow optional `marketing_sms_opt_in` / `marketing_email_opt_in` (default `false`) on `POST /v1/customers` and optional `promo_code` / `attributed_campaign_id` on `POST /v1/repair-orders`.
   - `schedule-comms.ts`: update `GET /v1/appointments` bay capacity fallback to read `shops.bay_labels_jsonb` (while preserving `bay_capacity` array shape for V1.2 tests) and include `promo_code` on appointments.
5. **`apps/api/src/server.ts`:**
   - Import and call `registerSchedulerRoutes(app, ctx)` and `registerCampaignRoutes(app, ctx)`.

---

## 5. Frontend UI Routes, Components & `DEBRAND_CLEAN` Standards (`apps/web`)

### 5.1 `CounterShell.tsx` Navigation Updates
- Add two plain-English items to `CounterShell.tsx` while keeping **`Appointments`** (`/counter/schedule`) and **`Follow-Up Calls`** (`/counter/followups`) intact:
  - Under **Daily Desk**: **`Hours & Staff`** (`/counter/scheduler`, icon `CalendarRange` or `Clock`, `data-testid="nav-counter-scheduler"`).
  - Under **Shop Office**: **`Specials & Campaigns`** (`/counter/campaigns`, icon `Megaphone`, `data-testid="nav-counter-campaigns"`).
- Add `sectionLabel` mappings:
  - `pathname.startsWith('/counter/scheduler')` -> `'Shop Hours & Staff Roster'`
  - `pathname.startsWith('/counter/campaigns')` -> `'Specials, Retention & Campaigns'`

### 5.2 Dedicated Frontend Pages (`Z47`–`Z50` & Counter RO)
1. **`Z47`: `apps/web/src/app/(counter)/counter/scheduler/page.tsx` (`/counter/scheduler`):**
   - Root container `data-testid="z47-business-scheduler" className="flex flex-col gap-4 min-w-0 overflow-x-clip"`.
   - **7-Day Tech-Hour vs. Booked-Bay Capacity Strip (`data-testid="scheduler-capacity-strip"`):** `grid-cols-2 md:grid-cols-4 lg:grid-cols-7` cards showing date, `booked_hours / effective_capacity_hours`, `utilization_pct%` (`tabular-nums`), and 100%-opacity semantic status badges (`Open`, `Healthy`, `Overbooked`, or `Closed`), plus pending PTO alert indicator.
   - **Mon–Sun Shop Operating Hours Editor (`data-testid="scheduler-hours-form"`):** Per-day Open/Close time inputs + Closed toggle pill (`min-h-[44px]`), `Save Shop Hours` button (`PUT /v1/scheduler/business-hours`).
   - **Holiday & Closure Exceptions (`data-testid="scheduler-exceptions-card"`):** Add exception form (`exception_date`, `CLOSED | MODIFIED_HOURS`, `open_time`, `close_time`, `label`) + list of upcoming exceptions with delete action.
   - **Employee Weekly Shifts & Lunch Roster (`data-testid="scheduler-staff-roster"`):** Per-tech weekly shift editor (`is_working`, `shift_start_local`, `shift_end_local`, `lunch_start_local`, `lunch_end_local`, `primary_bay_label`) with 1-click **`Apply Mon–Fri 8–5 + Lunch`** preset (`min-h-[44px]`) and `Save Shift Roster` button (`PUT /v1/scheduler/employees/:userId/weekly-schedule`).
   - **PTO / Time-Off Approval Queue (`data-testid="scheduler-timeoff-queue"`):** Submit time-off request modal/form (`POST /v1/scheduler/time-off`) + Owner/Manager `Approve` / `Deny` buttons (`min-h-[44px]`, `PATCH /v1/scheduler/time-off/:id/review`).

2. **`Z48`: `apps/web/src/app/(counter)/counter/campaigns/page.tsx` (`/counter/campaigns`):**
   - Root container `data-testid="z48-campaigns-hub" className="flex flex-col gap-4 min-w-0 overflow-x-clip"`.
   - **Closed-RO Attribution ROI Strip (`data-testid="campaigns-roi-strip"`):** 4 `tabular-nums` cards (`Messages Sent`, `Promo Redemptions`, `Attributed Closed ROs`, `Attributed Revenue`).
   - **Automated Lifecycle Rules (`data-testid="campaigns-automations-section"`):** 6 plain-English cards (`48h Appt Reminder`, `2h Appt Reminder`, `Oil Service Due`, `Declined Job Follow-Up`, `24h Post-Visit Review`, `180d Win-Back`) with enable toggle, channel (`SMS | EMAIL | BOTH`), cadence/delay inputs, promo coupon selector, TCPA badge (`Transactional` vs `Marketing Consent Required`), and **`Run Eligible Rules Now`** button (`POST /v1/campaigns/automations/run`).
   - **Promo Coupons & Storefront Specials (`data-testid="campaigns-promos-section"`):** Create coupon form (`code`, `title`, `FIXED_CENTS | PERCENT_BPS`, `discount_value`, `min_ro_subtotal_cents`, `applies_to_scope`, `show_on_storefront`, `expires_at`) + active coupon cards with storefront visibility & active toggles (`POST/PATCH /v1/campaigns/promos`).
   - **Segmented Campaign Launcher (`data-testid="campaigns-launcher-section"`):** Segment picker (`ALL_OPTED_IN`, `DECLINED_WORK`, `DUE_OIL_SERVICE`, `INACTIVE_180D`, `VEHICLE_MAKE`, `FLEET_ACCOUNTS`, `RETAIL_ONLY`), channel (`SMS | EMAIL`), promo attachment, live **Reachability & Compliance Preview** (`total_matching`, `reachable_count`, `opted_out_count`, `frequency_capped_count`, `within_quiet_hours`), and **`Launch Campaign`** button (`POST /v1/campaigns` + `POST /v1/campaigns/:id/send` with `Idempotency-Key` and manual `sms:` fallback links when Twilio/SMTP not configured).

3. **Counter RO Promo Application (`apps/web/src/app/(counter)/counter/ro/[id]/page.tsx`):**
   - Add **`ro-apply-promo-btn`** (`data-testid="ro-apply-promo-btn"`) in the RO Builder action/header bar (plus booked promo badge if `detail.booked_promo_code` is present), opening a clean inline bar or `<ModalSheet>` with promo code input + active shop coupon selector that calls `POST /v1/repair-orders/:id/apply-promo` with `Idempotency-Key` and reloads the RO showing the new `DISCOUNT` line item and updated `BigInt` tax/total.

4. **`Z49`: `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx` (`/drivers/[slug]`):**
   - **Upcoming Closure Notice (if any within next 14 days):** Plain-English notice card above slot picker.
   - **Current Shop Specials (`data-testid="driver-shop-specials"`):** Responsive grid (`grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3`) displaying `detail.specials` (badge e.g. `$25 OFF` or `15% OFF`, title, description, expiration date, min spend) with **`Apply Offer`** button (`min-h-[48px]`, `data-testid="driver-special-apply-${sp.code}"`). Tapping sets `promoCode` state (also initialized from `?promo=` URL query param) and scrolls smoothly to the booking form.
   - **Booking Form Updates (`driver-booking-form`):**
     - Promo code input (`data-testid="driver-booking-promo-code"`, pre-filled by `?promo=` or `Apply Offer`).
     - **Unbundled Marketing Consent Checkbox (`data-testid="driver-booking-marketing-optin"`):** Unchecked by default (`false`), plain-English label: *"Yes, send me occasional maintenance reminders & shop specials (optional — reply STOP or unsubscribe anytime)"*.

5. **`Z50`: `apps/web/src/app/(portal)/unsubscribe/[token]/page.tsx` (`/unsubscribe/[token]`):**
   - Root container `data-testid="z50-public-unsubscribe"`.
   - Zero-login, zero-PII `.density-portal` centered `max-w-lg` card (`px-3`, `min-w-0`):
     - On mount calls `GET /v1/public/unsubscribe/:token` (renders `shop_name` and current SMS/Email marketing opt-in status).
     - Displays prominent **`Unsubscribe from All Promotional Messages`** button (`min-h-[52px]`, `data-testid="unsubscribe-confirm-btn"`) plus optional channel-specific buttons (`Email Only`, `SMS Only`), calling `POST /v1/public/unsubscribe/:token`.
     - Displays immediate confirmation state (`data-testid="unsubscribe-confirmed-banner"`) noting that essential repair/inspection updates for active vehicles are unaffected unless requested via `STOP`.

---

## 6. Disjoint Stage 2 Ownership Map & Gate Acceptance Criteria

### 6.1 Disjoint Stage 2 Ownership Matrix
Every Stage 2 worker has an **exclusively owned** file set with zero overlap:

| Stage 2 Worker | Exclusive Write Scope | Must NOT Touch |
| :--- | :--- | :--- |
| **`db-rls-builder`** | `packages/db/migrations/0011_scheduler_campaigns_and_retention.sql`, `packages/db/src/{schema.ts,seed.ts,client.test.ts}` | `packages/contracts/**`, `packages/finance/**`, `apps/**` |
| **`contracts-finance-builder`** | `packages/contracts/src/{enums.ts,drivers.ts,scheduler.ts,campaigns.ts,index.ts}`, `packages/contracts/tests/contracts.test.ts`, `packages/finance/src/{promotions.ts,index.ts}`, `packages/finance/tests/{finance.test.ts,finance.property.test.ts}` | `packages/db/**`, `apps/**` |
| **`worker-api-builder`** | `apps/worker/src/{index.ts,jobs/campaign-dispatcher.ts}`, `apps/worker/tests/*.test.ts`, `apps/api/src/server.ts`, `apps/api/src/routes/{scheduler.ts,campaigns.ts,drivers.ts,booking.ts,repair-orders.ts,webhooks.ts,integrations.ts,intake.ts,schedule-comms.ts}`, `apps/api/tests/v110.test.ts` | `packages/db/**`, `packages/contracts/**`, `packages/finance/**`, `apps/web/**` |
| **`scheduler-ui-builder`** | `apps/web/src/lib/scheduler-api.ts`, `apps/web/src/components/counter/CounterShell.tsx`, `apps/web/src/app/(counter)/counter/scheduler/page.tsx`, `apps/web/src/components/scheduler/**` | `apps/api/**`, `packages/**`, `campaigns/**`, `ro/[id]/**`, `(drivers)/**`, `(portal)/**` |
| **`campaigns-ui-builder`** | `apps/web/src/lib/campaigns-api.ts`, `apps/web/src/app/(counter)/counter/campaigns/page.tsx`, `apps/web/src/components/campaigns/**`, `apps/web/src/app/(counter)/counter/ro/[id]/page.tsx`, `apps/web/src/app/(counter)/counter/settings/page.tsx` *(SMTP adapter card if added)* | `apps/api/**`, `packages/**`, `apps/web/src/lib/api-client.ts`, `CounterShell.tsx`, `scheduler/**`, `(drivers)/**`, `(portal)/**` |
| **`drivers-unsub-ui-builder`** | `apps/web/src/lib/api-client.ts` *(booking/driver DTO extensions only)*, `apps/web/src/lib/unsubscribe-api.ts`, `apps/web/src/app/(drivers)/drivers/[slug]/page.tsx`, `apps/web/src/app/(portal)/unsubscribe/[token]/page.tsx` | `apps/api/**`, `packages/**`, `(counter)/**` |
| **`qa-security-verifier`** | `tests/e2e/stage12-v110.spec.ts`, `tests/rls/rls-penetration.test.ts` *(if extending `0011` assertions)* | Production source files |

*(Note: Separating `apps/web/src/lib/scheduler-api.ts`, `campaigns-api.ts`, and `unsubscribe-api.ts` ensures zero merge conflicts across parallel Stage 2B UI builders, leaving `api-client.ts` exclusively with `drivers-unsub-ui-builder`!)*

### 6.2 Stage 3 & Gate 2 Verification Acceptance Criteria
1. **Database & RLS Verification (`tests/rls/rls-penetration.test.ts` & `apps/api/tests/v110.test.ts`):**
   - All 7 new tables (`shop_schedule_exceptions`, `employee_weekly_schedules`, `employee_time_off`, `promo_coupons`, `automation_rules`, `campaigns`, `campaign_deliveries`) pass `ENABLE + FORCE ROW LEVEL SECURITY` assertion; `om_portal` gets SQLSTATE `42501` on direct `SELECT/INSERT/UPDATE/DELETE`.
   - `seedTwoShops()` stays 100% untouched (`customers.rows.length === 1` on Shop A in `tests/rls/rls-penetration.test.ts:80`).
   - Seeded holiday exception in `seedGenuineMotorsDemoExtras()` is `> 30` days in the future so existing `v14`, `v19`, `stage6`, and `stage11` tests pass without regression.
   - `idempotency_keys.scope` CHECK permits all 7 scopes (`PO_SUBMIT`, `MARKETPLACE_ORDER`, `PAYMENT`, `PORTAL_AUTH`, `BATCH_PAYMENT`, `CAMPAIGN_SEND`, `PROMO_REDEEM`).
   - `customers.marketing_sms_opt_in` and `customers.marketing_email_opt_in` default to `false` on migration and are NOT auto-enabled by `sms_opt_in`.
   - `public.resolve_unsubscribe_token(BYTEA)` executes cleanly as `om_portal` and returns zero PII (`first_name`, `last_name`, `email`, `phone_e164` absent).
2. **Pure Contracts & `BigInt` Property Tests (`packages/contracts` & `packages/finance`):**
   - `calculatePromoDiscountCents` tested with unit & 10,000-run property tests proving exact `mulDivHalfUp` rounding, `minRoSubtotalCents` enforcement, `maxDiscountCents` capping, and mandatory `0n <= discountCents <= eligibleSubtotalCents` clamp.
   - `calculateCampaignRoiMetrics` tested for deterministic `BigInt` conversions and zero division-by-zero when `sentCount === 0n`.
   - `PublicShopSpecialDTOSchema` and `PublicUnsubscribeStatusDTOSchema` enforce `.strict()` zero-PII/zero-internal-metrics guarantees.
3. **API & Worker Integration Tests (`apps/api/tests/v110.test.ts` & `apps/worker/tests/`):**
   - **Zero-Config Shift Compatibility:** Shops with `0` `employee_weekly_schedules` rows generate full open slots; adding an `APPROVED` PTO or lunch window or `CLOSED` exception immediately removes the corresponding slot/tech from `GET /v1/public/drivers/shops/:slug` and rejects `POST /v1/public/book/:slug/requests` with `409 SLOT_UNAVAILABLE` / `409 TECH_SLOT_UNAVAILABLE`.
   - **TCPA & CAN-SPAM Enforcement:** Marketing campaign/rule dispatch skips `marketing_sms_opt_in = false` (`SKIPPED_OPT_OUT`), defers outside `08:00`–`20:00` shop-local (`DEFERRED_QUIET_HOURS`), drains deferred rows cleanly once inside `08:00`–`20:00` without double-counting or re-sending already-`'SENT'` rows, rejects already-`'SENT'`/`'CANCELLED'` campaigns with `409 CAMPAIGN_ALREADY_SENT`, enforces `14d` frequency cap (`SKIPPED_FREQUENCY_CAP`), and enforces idempotency (`CAMPAIGN_SEND`) while transactional `48h`/`2h` reminders still obey `sms_opt_in`.
   - **Twilio Webhook `STOP`/`START`:** Signed `STOP` sets `marketing_sms_opt_in = false` & `sms_opt_in = false` across **all** shop customers sharing that phone number (no `LIMIT 1`); signed `START` re-enables; unsigned requests fail `401`.
   - **Promo Redemption & Attribution:** `POST /v1/repair-orders/:id/apply-promo` enforces `PROMO_REDEEM` idempotency, `expected_version` (`409 VERSION_CONFLICT`), `409 PROMO_ALREADY_APPLIED` on duplicate promo, `calculatePromoDiscountCents` clamping against remaining eligible subtotal after existing `DISCOUNT` lines, recalculates `BigInt` tax/total, sets `repair_orders.{promo_coupon_id, attributed_campaign_id}`, increments `version`, and updates `GET /v1/campaigns` ROI metrics once RO is invoiced/closed.
4. **Playwright E2E & Dual-Theme Visual QA (`tests/e2e/stage12-v110.spec.ts` `Z47`–`Z50`):**
   - **`Z47` (`/counter/scheduler`):** Configure Mon–Sun hours, add future holiday exception, set employee weekly shift + lunch + primary bay via preset, submit & approve PTO, verify 7-day capacity bar updates.
   - **`Z48` (`/counter/campaigns` + Counter RO `ro-apply-promo-btn`):** Create storefront promo coupon, toggle automation rule, preview audience & launch campaign, apply promo on Counter RO via `ro-apply-promo-btn`, verify `DISCOUNT` line item & ROI attribution.
   - **`Z49` (`/drivers/[slug]`):** Verify **Current Shop Specials** renders `PublicShopSpecialDTO` cards, click `Apply Offer`, verify `?promo=CODE` pre-fills booking form with unchecked-by-default marketing opt-in checkbox, submit booking, verify `appointments.promo_code` saved.
   - **`Z50` (`/unsubscribe/[token]`):** Open public unsubscribe link, verify zero customer PII in DOM/API response, click 1-click unsubscribe button, verify confirmation banner & DB suppression.
   - **Multi-Viewport & Theme Sweep:** `0px` horizontal overflow and `0` `axe-core` `color-contrast` violations across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes.
   - **`DEBRAND_CLEAN`:** `rg -rn -i "genuine" apps/web/src apps/api/src` returns zero matches.
