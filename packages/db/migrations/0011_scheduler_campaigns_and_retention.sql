-- OpenMechanic V1.10 Migration: Business Scheduler, Employee Shifts/Time-Off,
-- Automated Lifecycle Retention, Promo Coupons, Campaigns & TCPA Compliance

-- ============================================================================
-- 1. Customers: Explicit Marketing Opt-In Firewall & Unsubscribe Token Hash
--    NEVER backfill marketing_sms_opt_in from transactional sms_opt_in.
-- ============================================================================

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_email_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_opt_in_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unsubscribe_token_hash BYTEA;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_unsubscribe_token_hash
  ON public.customers (unsubscribe_token_hash)
  WHERE unsubscribe_token_hash IS NOT NULL;

-- ============================================================================
-- 2. Extend idempotency_keys.scope CHECK (preserve all 5 existing + V1.10 scopes)
-- ============================================================================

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

-- ============================================================================
-- 3. Extend shop_integrations.provider CHECK (preserve 6 existing + 'smtp')
-- ============================================================================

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

-- ============================================================================
-- 4. Business Scheduler Tables
-- ============================================================================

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

-- ============================================================================
-- 5. Promotions, Automation Rules, Campaigns & Deliveries
-- ============================================================================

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
  CONSTRAINT chk_promo_coupons_code_norm CHECK (
    code = upper(pg_catalog.btrim(code)) AND char_length(code) BETWEEN 2 AND 32
  ),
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

-- ============================================================================
-- 6. Repair Orders & Appointments Attribution Extensions
-- ============================================================================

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

-- ============================================================================
-- 7. Mandatory ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================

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

-- ============================================================================
-- 8. Audited SECURITY DEFINER Zero-PII Unsubscribe Token Lookup
-- ============================================================================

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
