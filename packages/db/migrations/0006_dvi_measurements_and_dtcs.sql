-- OpenMechanic V1.5 — 0006_dvi_measurements_and_dtcs.sql
-- DVI Tire/Brake/Battery Health Measurements + OBD-II Diagnostic Trouble Codes (DTCs)

-- ============================================================================
-- 1. Inspections: Structured Vehicle Health Measurements JSONB
-- ============================================================================

ALTER TABLE public.inspections
  ADD COLUMN IF NOT EXISTS measurements_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ============================================================================
-- 2. Inspection OBD-II Diagnostic Trouble Codes (DTCs)
-- ============================================================================

CREATE TABLE public.inspection_dtcs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  inspection_id UUID NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE,
  vehicle_id UUID NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code ~ '^[PBCU][0-9A-F]{4}$'),
  system TEXT NOT NULL CHECK (system IN ('POWERTRAIN', 'BODY', 'CHASSIS', 'NETWORK')),
  severity TEXT NOT NULL DEFAULT 'WARNING' CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PENDING', 'HISTORY', 'CLEARED')),
  description TEXT NOT NULL,
  freeze_frame_note TEXT,
  scan_tool_source TEXT,
  linked_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_inspection_dtcs_dedup
  ON public.inspection_dtcs (shop_id, inspection_id, code, status);

CREATE INDEX idx_inspection_dtcs_shop_ro
  ON public.inspection_dtcs (shop_id, ro_id);

ALTER TABLE public.inspection_dtcs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inspection_dtcs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.inspection_dtcs
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.inspection_dtcs TO om_app;
REVOKE ALL ON public.inspection_dtcs FROM om_portal;
