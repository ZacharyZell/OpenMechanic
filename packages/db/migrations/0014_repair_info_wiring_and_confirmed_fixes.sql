-- OpenMechanic V1.14 Migration: Interactive Wiring Diagrams, Step-by-Step Repair Procedures,
-- RO Procedure Torque Progress, DTC Diagnostic Trees & Confirmed Fixes

-- ============================================================================
-- 1. repair_wiring_diagrams (shop_id NULL = built-in generic reference SVGs)
-- ============================================================================
CREATE TABLE public.repair_wiring_diagrams (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  system_category TEXT NOT NULL CHECK (
    system_category IN (
      'POWER_DISTRIBUTION',
      'CHARGING_STARTING',
      'NETWORK_CAN',
      'COOLING',
      'FUEL_SYSTEM',
      'OBD_DLC',
      'ENGINE_CONTROLS',
      'ABS_CHASSIS',
      'LIGHTING',
      'HVAC',
      'GENERAL'
    )
  ),
  make TEXT,
  model TEXT,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1900 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1900 AND year_to <= 2100)),
  engine TEXT,
  diagram_format TEXT NOT NULL DEFAULT 'SVG' CHECK (diagram_format IN ('SVG', 'PDF_REF')),
  svg_content TEXT,
  fsm_document_id UUID REFERENCES public.shop_fsm_documents(id) ON DELETE SET NULL,
  fsm_page_number INTEGER CHECK (fsm_page_number IS NULL OR fsm_page_number >= 1),
  pinouts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  wire_legend_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_type TEXT NOT NULL DEFAULT 'SHOP_AUTHORED' CHECK (
    source_type IN ('BUILT_IN', 'SHOP_AUTHORED', 'FSM_IMPORT', 'PARTNER_API')
  ),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((diagram_format = 'SVG' AND svg_content IS NOT NULL) OR diagram_format = 'PDF_REF')
);

CREATE UNIQUE INDEX uq_repair_wiring_diagrams_scope_title
  ON public.repair_wiring_diagrams (
    coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(title),
    lower(coalesce(make, '')),
    lower(coalesce(model, '')),
    coalesce(year_from, 0),
    coalesce(year_to, 0)
  );

CREATE INDEX idx_repair_wiring_diagrams_lookup
  ON public.repair_wiring_diagrams (system_category, lower(coalesce(make, '')), lower(coalesce(model, '')), updated_at DESC)
  WHERE is_active = true;

CREATE INDEX idx_repair_wiring_diagrams_shop_cat
  ON public.repair_wiring_diagrams (shop_id, system_category, updated_at DESC);

CREATE INDEX idx_repair_wiring_diagrams_title_trgm
  ON public.repair_wiring_diagrams USING GIN (title gin_trgm_ops);

-- ============================================================================
-- 2. repair_procedures (shop_id NULL = built-in generic SOP templates)
-- ============================================================================
CREATE TABLE public.repair_procedures (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  system_category TEXT NOT NULL CHECK (
    system_category IN (
      'BRAKES',
      'ENGINE',
      'CHARGING_STARTING',
      'COOLING',
      'IGNITION',
      'DRIVETRAIN',
      'SUSPENSION_HUB',
      'EMISSIONS_EVAP',
      'DIAGNOSTICS',
      'MAINTENANCE',
      'FUEL_SYSTEM',
      'GENERAL'
    )
  ),
  make TEXT,
  model TEXT,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1900 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1900 AND year_to <= 2100)),
  engine TEXT,
  estimated_hours NUMERIC(5,2) NOT NULL DEFAULT 1.00 CHECK (estimated_hours >= 0),
  special_tools_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  torque_specs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  cautions_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_type TEXT NOT NULL DEFAULT 'SHOP_AUTHORED' CHECK (
    source_type IN ('BUILT_IN', 'SHOP_AUTHORED', 'FSM_IMPORT', 'PARTNER_API')
  ),
  source_fsm_document_id UUID REFERENCES public.shop_fsm_documents(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_repair_procedures_scope_title
  ON public.repair_procedures (
    coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(title),
    lower(coalesce(make, '')),
    lower(coalesce(model, '')),
    coalesce(year_from, 0),
    coalesce(year_to, 0)
  );

CREATE INDEX idx_repair_procedures_lookup
  ON public.repair_procedures (system_category, lower(coalesce(make, '')), lower(coalesce(model, '')), updated_at DESC)
  WHERE is_active = true;

CREATE INDEX idx_repair_procedures_shop_cat
  ON public.repair_procedures (shop_id, system_category, updated_at DESC);

CREATE INDEX idx_repair_procedures_title_trgm
  ON public.repair_procedures USING GIN (title gin_trgm_ops);

-- ============================================================================
-- 3. ro_procedure_progress (strictly shop-scoped per RO & procedure)
-- ============================================================================
CREATE TABLE public.ro_procedure_progress (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  ro_id UUID NOT NULL REFERENCES public.repair_orders(id) ON DELETE CASCADE,
  procedure_id UUID NOT NULL REFERENCES public.repair_procedures(id) ON DELETE CASCADE,
  job_id UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
  completed_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  recorded_torques_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  updated_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shop_id, ro_id, procedure_id)
);

CREATE INDEX idx_ro_procedure_progress_shop_ro
  ON public.ro_procedure_progress (shop_id, ro_id, updated_at DESC);

-- ============================================================================
-- 4. dtc_diagnostic_trees (shop_id NULL = built-in generic SAE J2012 trees)
-- ============================================================================
CREATE TABLE public.dtc_diagnostic_trees (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES public.shops(id) ON DELETE CASCADE,
  dtc_code TEXT NOT NULL CHECK (dtc_code ~ '^[PBCU][0-9A-FX]{4}$'),
  make TEXT,
  model TEXT,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1900 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1900 AND year_to <= 2100)),
  title TEXT NOT NULL,
  system_category TEXT NOT NULL,
  summary TEXT NOT NULL,
  symptoms_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  branches_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_type TEXT NOT NULL DEFAULT 'BUILT_IN' CHECK (
    source_type IN ('BUILT_IN', 'SHOP_AUTHORED', 'FSM_IMPORT', 'PARTNER_API')
  ),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_dtc_trees_scope_code_ymm
  ON public.dtc_diagnostic_trees (
    coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(dtc_code),
    lower(coalesce(make, '')),
    lower(coalesce(model, '')),
    coalesce(year_from, 0),
    coalesce(year_to, 0)
  );

CREATE INDEX idx_dtc_trees_code_ymm
  ON public.dtc_diagnostic_trees (lower(dtc_code), lower(coalesce(make, '')), lower(coalesce(model, '')));

CREATE INDEX idx_dtc_trees_active_code
  ON public.dtc_diagnostic_trees (shop_id, dtc_code);

CREATE INDEX idx_dtc_trees_title_trgm
  ON public.dtc_diagnostic_trees USING GIN (title gin_trgm_ops);

-- ============================================================================
-- 5. confirmed_fixes (strictly shop-scoped; zero cost or customer/VIN PII)
-- ============================================================================
CREATE TABLE public.confirmed_fixes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  dtc_code TEXT NOT NULL CHECK (dtc_code ~ '^[PBCU][0-9A-FX]{4}$'),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1900 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1900 AND year_to <= 2100)),
  engine TEXT,
  symptom TEXT NOT NULL,
  fix_title TEXT NOT NULL,
  verified_parts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  median_labor_hours NUMERIC(5,2) NOT NULL DEFAULT 1.00 CHECK (median_labor_hours >= 0),
  success_count INTEGER NOT NULL DEFAULT 1 CHECK (success_count >= 1),
  source_ro_id UUID REFERENCES public.repair_orders(id) ON DELETE SET NULL,
  is_auto_harvested BOOLEAN NOT NULL DEFAULT false,
  last_confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_confirmed_fixes_dtc_ymm
  ON public.confirmed_fixes (lower(dtc_code), lower(make), lower(model));

CREATE INDEX idx_confirmed_fixes_shop_dtc_ymm
  ON public.confirmed_fixes (shop_id, lower(dtc_code), lower(make), lower(model), success_count DESC);

CREATE INDEX idx_confirmed_fixes_symptom_trgm
  ON public.confirmed_fixes USING GIN (symptom gin_trgm_ops);

CREATE INDEX idx_confirmed_fixes_title_trgm
  ON public.confirmed_fixes USING GIN (fix_title gin_trgm_ops);

CREATE UNIQUE INDEX uq_confirmed_fixes_shop_ro_dtc
  ON public.confirmed_fixes (shop_id, source_ro_id, lower(dtc_code))
  WHERE source_ro_id IS NOT NULL;

CREATE UNIQUE INDEX uq_confirmed_fixes_shop_seed_key
  ON public.confirmed_fixes (shop_id, lower(dtc_code), lower(make), lower(model), lower(fix_title))
  WHERE source_ro_id IS NULL;

-- ============================================================================
-- 6. ENABLE + FORCE ROW LEVEL SECURITY & om_portal Isolation
-- ============================================================================

-- A. Hybrid global-read (shop_id IS NULL) + strict tenant write tables
DO $$
DECLARE
  tbl TEXT;
  hybrid_tables TEXT[] := ARRAY[
    'repair_wiring_diagrams',
    'repair_procedures',
    'dtc_diagnostic_trees'
  ];
BEGIN
  FOREACH tbl IN ARRAY hybrid_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_select ON public.%I FOR SELECT TO om_app
        USING (
          NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
          AND (
            shop_id IS NULL
            OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid
          )
        );$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation_insert ON public.%I FOR INSERT TO om_app
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation_update ON public.%I FOR UPDATE TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
        WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_isolation_delete ON public.%I FOR DELETE TO om_app
        USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END $$;

-- B. Strictly tenant-isolated tables: ro_procedure_progress, confirmed_fixes
DO $$
DECLARE
  tbl TEXT;
  strict_tables TEXT[] := ARRAY['ro_procedure_progress', 'confirmed_fixes'];
BEGIN
  FOREACH tbl IN ARRAY strict_tables LOOP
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
END $$;
