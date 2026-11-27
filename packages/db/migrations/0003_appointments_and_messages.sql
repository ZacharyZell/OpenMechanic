-- OpenMechanic V1.2 — 0003_appointments_and_messages.sql
-- Bay Capacity & Appointment Scheduler + Advisor-Routed 2-Way Customer Comms

-- ============================================================================
-- 1. Appointments (Bay Capacity & Scheduling)
-- ============================================================================

CREATE TABLE appointments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE RESTRICT,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  advisor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  tech_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  bay_label TEXT,
  scheduled_start TIMESTAMPTZ NOT NULL,
  scheduled_end TIMESTAMPTZ NOT NULL,
  estimated_hours NUMERIC(8,2) NOT NULL DEFAULT 1.00 CHECK (estimated_hours >= 0),
  is_waiter BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'BOOKED' CHECK (status IN ('BOOKED', 'CONFIRMED', 'CHECKED_IN', 'NO_SHOW', 'CANCELLED')),
  concern_summary TEXT,
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_appointments_shop_start ON appointments (shop_id, scheduled_start);

ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.appointments
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.appointments TO om_app;
REVOKE ALL ON public.appointments FROM om_portal;

-- ============================================================================
-- 2. Customer Messages (Audit-Grade Advisor-Routed Comms)
-- ============================================================================

CREATE TABLE customer_messages (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  advisor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  channel TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('SMS', 'CALL_NOTE', 'EMAIL', 'PORTAL')),
  body TEXT NOT NULL,
  from_contact TEXT,
  to_contact TEXT,
  provider_message_sid TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_customer_messages_shop_ro ON customer_messages (shop_id, ro_id, created_at DESC);
CREATE INDEX idx_customer_messages_shop_inbox ON customer_messages (shop_id, advisor_user_id, created_at DESC);

ALTER TABLE public.customer_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_messages FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.customer_messages
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.customer_messages TO om_app;
REVOKE DELETE ON public.customer_messages FROM om_app;
REVOKE ALL ON public.customer_messages FROM om_portal;
