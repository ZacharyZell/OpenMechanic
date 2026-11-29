# OpenMechanic V1.14 Architecture & Implementation Plan: ALLDATA Repair Info Software Engine (`v0.14.0`)

> **Owner:** V1.14 Architect (`@v114-architect`)  
> **Target Release:** OpenMechanic V1.14 (`v0.14.0` — ALLDATA Repair Info Software Engine)  
> **Stage:** V1.14 Stage 1 Longview Strategic Plan (Gate 1 Target)  
> **Research Input:** [docs/research/11-alldata-repair-engine.md](file:///Users/zacharyzell/OpenMechanic/docs/research/11-alldata-repair-engine.md)  
> **Baseline Codebase Inspected:** [packages/contracts/src/adapters.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/adapters.ts), [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [packages/db/migrations/0012_automotive_data_hub.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0012_automotive_data_hub.sql), [packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql), [packages/db/src/schema.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/schema.ts), [packages/db/src/seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), [apps/adapters/src/providers/labor-data.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/providers/labor-data.ts), [apps/api/src/routes/manuals.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/manuals.ts), [apps/api/src/routes/data-hub.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/data-hub.ts), [apps/api/src/routes/repair-orders.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-orders.ts), [apps/api/src/routes/invoices-exports.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/invoices-exports.ts), [apps/web/src/components/counter/CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [apps/web/src/app/(counter)/counter/ro/[id]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/ro/[id]/page.tsx), [apps/web/src/components/bay/DviBuilder.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/DviBuilder.tsx), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/explain-latency.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/explain-latency.test.ts).

---

## 1. Executive Summary & V1.14 Scope Boundaries

OpenMechanic V1.14 (`v0.14.0`) delivers a complete in-app Repair Information Engine—wiring diagrams with interactive pinouts, step-by-step SOPs with per-RO torque tracking, pass/fail DTC diagnostic trees, automatic shop confirmed-fix harvesting, and commercial repair-data adapter hydration—while preserving strict multi-tenant RLS, XSS/SSRF/IP boundaries, and zero seat taxes:

1. **`Z57` Interactive Wiring Diagram & Pinout Viewer + Shared SVG XSS Firewall:**
   - Adds `repair_wiring_diagrams` (`shop_id` nullable for built-in Apache-2.0 generic reference schematics; non-null for shop-authored, FSM-referenced, or partner-hydrated diagrams).
   - Enforces deterministic allowlist SVG validation (`validateAndSanitizeWiringSvg`) on server upload (`422 UNSAFE_SVG_CONTENT`—never silent stripping) plus defense-in-depth re-sanitization (`sanitizeWiringSvgForRender`) on API read and inside `InteractiveWiringViewer.tsx`.
   - Ships 5 original Apache-2.0 generic reference schematics (`17 U.S.C. § 102(b)`) with zoom/pan, click-to-highlight wire paths (`data-wire-id`), pinout drawer, wire legend, and print-safe layout.
2. **`Z58` Step-by-Step Repair Procedure & Torque Workspace + FSM Import:**
   - Adds `repair_procedures` (`shop_id` nullable) and `ro_procedure_progress` (`shop_id NOT NULL`) to capture technician step check-offs and actual torque readings (`FT_LB`, `NM`, `IN_LB`) with automatic `in_spec` evaluation against an active RO.
   - Reuses `shop_fsm_documents` and `StoredManualIndex` chunks from [manuals.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/manuals.ts) via `POST /v1/repair-info/procedures/import-fsm` under strict RLS (`404 MANUAL_NOT_FOUND` on cross-tenant manual IDs).
   - Ships 12 original generic automotive SOP procedures (`>= 10` required).
3. **`Z59` Confirmed-Fixes & DTC Diagnostic Tree Engine:**
   - Adds `dtc_diagnostic_trees` (`shop_id` nullable; 12 classic SAE J2012 trees seeded globally) and `confirmed_fixes` (`shop_id NOT NULL`, strict tenant isolation, zero `unit_cost_cents`/`core_cost_cents` or customer/VIN PII).
   - Automatically harvests confirmed fixes inside the active `runTenantTx` transaction when an RO transitions to `'INVOICED'` or `'CLOSED'` (`invoices-exports.ts` & `repair-orders.ts`) with idempotent `(shop_id, source_ro_id, lower(dtc_code))` deduplication.
   - Provides 1-click **"Add Confirmed Fix to RO Estimate"** (`POST /v1/repair-info/confirmed-fixes/:id/add-to-ro`) creating an RO job with priced `REPAIR_LABOR` and `PART` lines.
4. **Full Commercial Adapter Hydration (`KnowledgeAndLaborProvider`):**
   - Extends `KnowledgeAndLaborProvider` in [packages/contracts/src/adapters.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/adapters.ts) and `MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter` in [apps/adapters/src/providers/labor-data.ts](file:///Users/zacharyzell/OpenMechanic/apps/adapters/src/providers/labor-data.ts) with `getRepairProcedure`, `listWiringDiagrams`, and `getComponentLocations`.
   - Enforces `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without configured shop keys, `assertOfficialLaborApiOnly` (`403 SCRAPING_FORBIDDEN` on non-partner scraping hosts), and explicit opt-in `SANDBOX` preview mode (`is_sandbox: true`, `SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA`).

### Explicit Invariants & Non-Goals
- **`seedTwoShops()` 100% Untouched:** Zero rows added, updated, or removed in `seedTwoShops()`, preserving the exact `1` customer, `100` ROs, and `210` line items invariants on Shop A enforced by [rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts). Built-in global catalogs and Shop A demo `confirmed_fixes` are seeded solely via `seedV114RepairCatalogs` and `seedV114DemoExtras` invoked from `seedGenuineMotorsDemoExtras`.
- **Zero Proprietary OEM Content:** All built-in diagrams, SOPs, and DTC trees express standard SAE/ISO/mechanical principles (`17 U.S.C. § 102(b)`).
- **`DEBRAND_CLEAN` & `NO_SECRET_LITERALS`:** Zero banned demo strings or hardcoded credential literals anywhere in migrations, seeds, contracts, API, adapters, UI, or tests.

---

## 2. Database Migration `0014_repair_info_wiring_and_confirmed_fixes.sql`

Target migration: `packages/db/migrations/0014_repair_info_wiring_and_confirmed_fixes.sql`  
Corresponding Drizzle schema: `packages/db/src/schema.ts`

### 2.1 Five New Tables & Indexes

```sql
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
```

### 2.2 Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` & `om_portal` Isolation

Every one of the 5 new tables MUST enable and force RLS, lock `om_app` policies, and revoke all privileges from `om_portal`:

```sql
-- A. Hybrid global-read + tenant-write tables:
--    repair_wiring_diagrams, repair_procedures, dtc_diagnostic_trees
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
```

### 2.3 Seed Isolation Policy (`packages/db/src/seed.ts`)
- **`seedTwoShops()` MUST remain 100% untouched** (zero additions/deletions).
- Add idempotent `seedV114RepairCatalogs(poolOrClient)` (inserts the 5 built-in SVG wiring diagrams, 12 built-in SOP procedures, and 12 built-in DTC diagnostic trees with `shop_id = NULL`, `source_type = 'BUILT_IN'` via `ON CONFLICT DO NOTHING`) and `seedV114DemoExtras(poolOrClient, seed)` (inserts Shop A demo `confirmed_fixes` rows such as `P0420` Toyota Camry, `P0171` Honda CR-V, `P0300` GMC Yukon Denali using `uq_confirmed_fixes_shop_seed_key` `ON CONFLICT DO NOTHING`).
- Call `await seedV114RepairCatalogs(pool);` and `await seedV114DemoExtras(pool, seed);` at the end of `seedGenuineMotorsDemoExtras(pool, seed)`.

---

## 3. Stage 2A Specifications (`db-v12-builder`)

### 3.1 Zod Contracts & Shared SVG XSS Firewall (`packages/contracts/src/v114.ts`, `index.ts`)

Create `packages/contracts/src/v114.ts` and re-export from `packages/contracts/src/index.ts`:

1. **Shared Deterministic SVG XSS Validator (`validateAndSanitizeWiringSvg` & `sanitizeWiringSvgForRender`):**
   - `MAX_WIRING_SVG_BYTES = 512 * 1024` (512 KB).
   - **Strict Allowlist + Explicit Rejection (`SvgValidationResult` / `SvgValidationError`):**
     - `validateAndSanitizeWiringSvg(rawSvg: string): { ok: true; sanitizedSvg: string } | { ok: false; code: 'UNSAFE_SVG_CONTENT'; reason: string }`
     - **Immediate `UNSAFE_SVG_CONTENT` rejection triggers (never silently stripped on upload):**
       1. Non-string, empty, or byte length `> 512 KB`, or missing `<svg ...>...</svg>` root element.
       2. Any XML DTD/entity declaration: `<!DOCTYPE`, `<!ENTITY`, `<!ELEMENT`, `<!ATTLIST`.
       3. Any forbidden element (case-insensitive, including prefixed forms like `svg:script` or `xhtml:*`): `script`, `foreignobject`, `iframe`, `object`, `embed`, `applet`, `meta`, `base`, `link`, `html`, `body`, `audio`, `video`, `canvas`, `animate`, `animatemotion`, `animatetransform`, `set`.
       4. Any event-handler attribute matching `/^on[a-z0-9_-]+$/i` (e.g. `onload`, `onclick`, `onerror`, `onmouseover`, `onfocus`, `onbegin`, `onend`) or `formaction` / `srcdoc` / `action`.
       5. Any unsafe URI inside `href`, `xlink:href`, `src`, `style`, or `<style>` block:
          - `javascript:`, `vbscript:`, `data:text/html`, `data:application/`, `http://`, `https://`, `ftp:`, or protocol-relative `//`.
          - `<use>` `href`/`xlink:href` MUST match `^#[A-Za-z_][A-Za-z0-9_:-]*$` (local fragment ID only; external `<use href="https://...">` -> `UNSAFE_SVG_CONTENT`).
       6. Unsafe CSS inside `<style>` or `style="..."`: `@import`, `expression(`, `-moz-binding`, `behavior:`, `javascript:`, or any `url(...)` not matching `^url\(#[-A-Za-z0-9_:]+\)$`.
       7. Any tag or attribute outside the explicit allowlist:
          - **Allowed Tags:** `svg`, `g`, `defs`, `symbol`, `use`, `marker`, `lineargradient`, `radialgradient`, `stop`, `clippath`, `mask`, `pattern`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `title`, `desc`, `style`.
          - **Allowed Attributes:** `id`, `class`, `viewbox`, `width`, `height`, `preserveaspectratio`, `xmlns`, `xmlns:xlink`, `x`, `y`, `x1`, `y1`, `x2`, `y2`, `cx`, `cy`, `r`, `rx`, `ry`, `d`, `points`, `transform`, `dx`, `dy`, `text-anchor`, `dominant-baseline`, `fill`, `fill-opacity`, `fill-rule`, `stroke`, `stroke-width`, `stroke-dasharray`, `stroke-dashoffset`, `stroke-linecap`, `stroke-linejoin`, `stroke-opacity`, `opacity`, `stop-color`, `stop-opacity`, `offset`, `gradientunits`, `markerwidth`, `markerheight`, `refx`, `refy`, `orient`, `font-family`, `font-size`, `font-weight`, `letter-spacing`, `marker-start`, `marker-mid`, `marker-end`, `clip-path`, `mask`, `style`, `href`, `xlink:href`, `tabindex`, `role`, `aria-label`, `data-wire-id`, `data-circuit`, `data-pin-id`, `data-connector-id`, `data-color`.
     - **Client/Read Defense-in-Depth (`sanitizeWiringSvgForRender(rawSvg: string): string`):** Re-runs `validateAndSanitizeWiringSvg(rawSvg)`; if valid returns `sanitizedSvg`, otherwise returns an inert placeholder `<svg viewBox="0 0 400 80" xmlns="http://www.w3.org/2000/svg"><text x="16" y="44" fill="currentColor" font-size="14">Blocked unsafe SVG content</text></svg>`.

2. **Zod Schemas (`packages/contracts/src/v114.ts`):**
   - `WiringSystemCategorySchema`: `'POWER_DISTRIBUTION' | 'CHARGING_STARTING' | 'NETWORK_CAN' | 'COOLING' | 'FUEL_SYSTEM' | 'OBD_DLC' | 'ENGINE_CONTROLS' | 'ABS_CHASSIS' | 'LIGHTING' | 'HVAC' | 'GENERAL'`
   - `ProcedureSystemCategorySchema`: `'BRAKES' | 'ENGINE' | 'CHARGING_STARTING' | 'COOLING' | 'IGNITION' | 'DRIVETRAIN' | 'SUSPENSION_HUB' | 'EMISSIONS_EVAP' | 'DIAGNOSTICS' | 'MAINTENANCE' | 'FUEL_SYSTEM' | 'GENERAL'`
   - `RepairInfoSourceTypeSchema`: `'BUILT_IN' | 'SHOP_AUTHORED' | 'FSM_IMPORT' | 'PARTNER_API'`
   - `TorqueUnitSchema`: `'FT_LB' | 'NM' | 'IN_LB'`
   - `DtcTestTypeSchema`: `'VISUAL' | 'MULTIMETER' | 'FUEL_TRIM' | 'PRESSURE_VACUUM' | 'SCAN_DATA' | 'SMOKE_TEST' | 'OSCILLOSCOPE'`
   - `WiringPinoutEntrySchema`: `{ connector_id, connector_name, pin_number, wire_id, wire_color, circuit_name, signal_type, expected_voltage?, expected_ohms?, notes? }`
   - `WiringWireLegendEntrySchema`: `{ wire_id, color_code, color_hex, gauge_awg?, circuit_label, fuse_rating? }`
   - `CreateWiringDiagramBodySchema` (`.strict()`), `WiringDiagramDtoSchema`
   - `ProcedureTorqueSpecSchema`: `{ fastener, spec_ft_lb?, spec_nm?, spec_in_lb?, sequence_note?, step_number? }`
   - `ProcedureCautionSchema`: `{ severity: 'WARNING' | 'CAUTION' | 'NOTE', text }`
   - `ProcedureStepSchema`: `{ step_number, title, instruction, torque_key?, tool_hint?, verification_note? }`
   - `CreateRepairProcedureBodySchema` (`.strict()`), `ImportFsmProcedureBodySchema` (`.strict()`), `RepairProcedureDtoSchema`
   - `RoCompletedStepSchema`: `{ step_number, completed_at, completed_by_user_id? }`
   - `RoRecordedTorqueSchema`: `{ fastener, target_spec, actual_value, unit: TorqueUnitSchema, in_spec: boolean, recorded_at, recorded_by_user_id? }`
   - `UpsertRoProcedureProgressBodySchema` (`.strict()`), `RoProcedureProgressDtoSchema`
   - `DtcBranchNodeSchema`: `{ node_id, step_order, test_type, instruction, expected_spec, pass_next_node_id?, pass_conclusion?, fail_next_node_id?, fail_conclusion?, recommended_fix_title?, recommended_parts_jsonb?, typical_hours? }`
   - `DtcDiagnosticTreeDtoSchema`
   - `VerifiedFixPartSchema`: `{ sku?, brand?, description, qty, unit_price_cents? }` (explicitly `.strict()` — forbids `unit_cost_cents` and `core_cost_cents`!)
   - `CreateConfirmedFixBodySchema` (`.strict()`), `AddConfirmedFixToRoBodySchema` (`.strict()`), `ConfirmedFixDtoSchema`
   - `CommercialHydrateModeSchema` (`'LIVE' | 'SANDBOX'`), `CommercialHydrateKindSchema` (`'all' | 'procedure' | 'wiring' | 'locations'`), `CommercialHydrateBodySchema`, `CommercialProcedureEntrySchema`, `CommercialWiringDiagramEntrySchema`, `CommercialComponentLocationEntrySchema`, `CommercialHydrateResponseSchema`.

### 3.2 `KnowledgeAndLaborProvider` Extensions (`packages/contracts/src/adapters.ts` & `apps/adapters/src/providers/labor-data.ts`)

1. **`packages/contracts/src/adapters.ts`:**
   - Import `CommercialProcedureEntry`, `CommercialWiringDiagramEntry`, `CommercialComponentLocationEntry` (or define matching interfaces and align with `v114.ts`).
   - Extend `KnowledgeAndLaborProvider`:
     ```ts
     export interface KnowledgeAndLaborProvider {
       readonly id: string;
       searchLaborTimes(
         q: { vin?: string; ymm: VehicleYmm; keyword: string },
         ctx: TenantCtx,
       ): Promise<LaborGuideEntry[]>;
       lookupDtc(code: string, ymm?: VehicleYmm): Promise<DtcEntry[]>;
       searchLocalManuals?(
         shopId: string,
         query: string,
         ymm?: VehicleYmm,
       ): Promise<FsmSnippet[]>;
       getRepairProcedure?(
         q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
         ctx: TenantCtx,
         shopCreds?: ShopCreds | ShopVendorCreds,
       ): Promise<CommercialProcedureEntry[]>;
       listWiringDiagrams?(
         q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' },
         ctx: TenantCtx,
         shopCreds?: ShopCreds | ShopVendorCreds,
       ): Promise<CommercialWiringDiagramEntry[]>;
       getComponentLocations?(
         q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' },
         ctx: TenantCtx,
         shopCreds?: ShopCreds | ShopVendorCreds,
       ): Promise<CommercialComponentLocationEntry[]>;
       buildExternalDeepLinks(vehicle: VehicleRef, dtc?: string): ExternalRepairLink[];
     }
     ```
2. **`apps/adapters/src/providers/labor-data.ts`:**
   - Implement `getRepairProcedure`, `listWiringDiagrams`, and `getComponentLocations` on `MotorDaasAdapter`, `AutodataAdapter`, and `HaynesProAdapter`:
     - **`mode !== 'SANDBOX'` (`LIVE` default):** Calls `this.resolveCreds(ctx, shopCreds)` which throws `PartnerCredentialsRequiredError` (**HTTP `428 PARTNER_CREDENTIALS_REQUIRED`**) if partner credentials are absent. When present, calls official partner endpoints (`${this.baseUrl}/v1/procedures`, `/v1/wiring-diagrams`, `/v1/component-locations` or provider-specific paths, always validated via `assertOfficialLaborApiOnly`), validates any returned `svg_content` with `validateAndSanitizeWiringSvg` (throwing `PartsAdapterError('UNSAFE_SVG_CONTENT', ..., 422)` if unsafe), and returns normalized entries (`is_sandbox: false`).
     - **`mode === 'SANDBOX'`:** Skips external HTTP calls and returns deterministic generic educational preview entries tagged with `is_sandbox: true` and `sandbox_warning: 'SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA'` (with sanitized reference SVG in `listWiringDiagrams` so `InteractiveWiringViewer` can render it cleanly).

### 3.3 Built-In Reference Data Modules (`packages/db/src/data/`)

1. **`packages/db/src/data/repair-wiring-diagrams.ts` (5 Original Generic SVG Schematics):**
   Every SVG uses clean geometric paths, `currentColor` labels where paper-neutral, explicit wire colors, `[data-wire-id="..."]` attributes on interactive wire `<path>`/`<line>`/`<polyline>` elements, and passes `validateAndSanitizeWiringSvg`:
   - `OBD-II J1962 16-Pin DLC Pinout & Bus Topology` (`OBD_DLC`)
   - `Generic 12V Starter & Alternator Charging Circuit` (`CHARGING_STARTING`)
   - `CAN-Bus High/Low 60-Ohm Dual-Termination Network` (`NETWORK_CAN`)
   - `Dual Cooling Fan 3-Relay Series/Parallel Control Circuit` (`COOLING`)
   - `Fuel Pump Relay & Inertia Cutoff Circuit` (`FUEL_SYSTEM`)
2. **`packages/db/src/data/repair-procedures.ts` (12 Generic SOP Templates):**
   - `Disc Brake Pad & Rotor Replacement (Front/Rear)` (`BRAKES`)
   - `Brake Caliper Slide Pin & Bracket Hardware Service` (`BRAKES`)
   - `Serpentine Drive Belt & Tensioner Replacement` (`ENGINE`)
   - `Cooling System Drain, Vacuum Fill & Air Bleed` (`COOLING`)
   - `Alternator R&R & Charging System Output Verification` (`CHARGING_STARTING`)
   - `Battery Load, Cranking & Alternator Ripple Test` (`CHARGING_STARTING`)
   - `Ignition Coils & Spark Plug Replacement` (`IGNITION`)
   - `Automatic Transmission Drain & Fill (Thermal Level Procedure)` (`DRIVETRAIN`)
   - `PCV Valve & Intake Vacuum Smoke Leak Test` (`EMISSIONS_EVAP`)
   - `Bolt-In Wheel Hub & Bearing Assembly R&R` (`SUSPENSION_HUB`)
   - `Engine Oil & Filter Service + Drain Plug Torque SOP` (`MAINTENANCE`)
   - `Oxygen (O2 / A/F) Sensor Replacement & Circuit Check` (`EMISSIONS_EVAP`)
3. **`packages/db/src/data/dtc-diagnostic-trees.ts` (12 Classic DTC Trees):**
   - `P0420`, `P0171`, `P0174`, `P0300`, `P0455`, `P0442`, `P0128`, `P0401`, `P0340`, `P0562`, `C0035`, `U0100` — each with 3–4 structured pass/fail diagnostic nodes (`MULTIMETER`, `FUEL_TRIM`, `PRESSURE_VACUUM`, `SMOKE_TEST`, `SCAN_DATA`, `VISUAL`, `OSCILLOSCOPE`), expected specifications, recommended fix titles, and typical labor hours.

---

## 4. Stage 2B Disjoint Ownership & Component Contracts

### 4.1 Disjoint File Ownership Matrix

| Agent | Exclusive Write Scope (Zero Overlap) |
| :--- | :--- |
| **Stage 2A (`db-v12-builder`)** | `packages/db/migrations/0014_repair_info_wiring_and_confirmed_fixes.sql`, `packages/db/src/{schema,seed,index}.ts`, `packages/db/src/data/{repair-wiring-diagrams,repair-procedures,dtc-diagnostic-trees}.ts`, `packages/contracts/src/{v114,adapters,index}.ts`, `apps/adapters/src/providers/labor-data.ts`, plus unit tests in `packages/{contracts,db}/` & `apps/adapters/` |
| **Stage 2B (`design-system-owner`)** | `apps/web/src/components/ui/InteractiveWiringViewer.tsx`, `apps/web/src/components/ui/index.ts`, `apps/web/src/app/globals.css` |
| **Stage 2B (`api-builder`)** | `apps/api/src/routes/repair-info.ts`, `apps/api/src/repair-info-harvester.ts`, `apps/api/src/server.ts`, `apps/api/src/routes/{invoices-exports,repair-orders}.ts`, `apps/api/tests/v114.test.ts` |
| **Stage 2B (`counter-ui-builder`)** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/counter/CounterShell.tsx`, `apps/web/src/app/(counter)/counter/repair-info/page.tsx`, `apps/web/src/app/(counter)/counter/ro/[id]/page.tsx`, `apps/web/src/components/bay/{DviBuilder,BayWorkbench}.tsx` |
| **Stage 3 (`qa-security-verifier`)** | `tests/rls/{rls-penetration,explain-latency}.test.ts`, `tests/e2e/stage16-v114.spec.ts` |

---

### 4.2 `@design-system-owner` Spec: `InteractiveWiringViewer.tsx` + Print-Safe CSS

- **File:** `apps/web/src/components/ui/InteractiveWiringViewer.tsx` (exported via `apps/web/src/components/ui/index.ts`).
- **Print CSS (`apps/web/src/app/globals.css`):** Add `@media print` `.wiring-print-sheet` and `.wiring-no-print` rules ensuring white paper background (`#ffffff`), black border/text (`#000000`), full-width schematic SVG + pinout table without clipped scroll containers or dark-mode ink waste.
- **Sanitized SVG Rendering:**
  - Validate/sanitize incoming `svg_content` using `sanitizeWiringSvgForRender` from `@openmechanic/contracts`, then parse with `DOMParser().parseFromString(safeSvg, 'image/svg+xml')`, strip any unexpected node/attribute as a secondary browser-DOM guard, and render safely into the stage container (attaching click handlers on `[data-wire-id]` elements).
- **Interactive Controls & Touch Targets:**
  - Zoom (`0.50x` to `4.00x`, step `0.25x`): `wiring-zoom-out-btn`, `wiring-zoom-in-btn`, `wiring-zoom-fit-btn`, `wiring-zoom-reset-btn`, `wiring-zoom-level` (`100%`), `wiring-print-btn` (`window.print()`), `wiring-paper-toggle-btn` (`Light Paper` vs `Dark Contrast` schematic canvas). All action buttons `>= 44px` height/width (`min-h-[44px]`).
  - Pan: Pointer drag (`onPointerDown`, `onPointerMove`, `onPointerUp`) with `touch-action: none` inside `wiring-canvas`, resetting smoothly on `Fit` / `Reset`.
  - Wire-Color Highlight Toggle: Clicking a `[data-wire-id]` element inside the SVG, a legend chip (`data-testid="wiring-legend-pill-<wireId>"`), or a pinout row (`data-testid="wiring-pinout-row-<pinNumber>"`) selects `selectedWireId`, highlights matching paths (higher stroke-width + outer glow ring, dimming non-selected `[data-wire-id]` paths to `opacity: 0.25`), and shows `wiring-active-pin-banner` with circuit name, color, gauge, fuse rating, and expected voltage/resistance. Clicking the active wire again clears the highlight.
  - Responsive Layout (`0px` overflow at `1440px`, `720px`, `344px`): `grid-cols-1 lg:grid-cols-12` (`lg:col-span-8` SVG canvas + `lg:col-span-4` sticky pinout/legend drawer; full-width stacked with collapsible accordion/compact cards at `344px`).
- **Required `data-testid`s:** `z57-interactive-wiring-viewer`, `wiring-zoom-in-btn`, `wiring-zoom-out-btn`, `wiring-zoom-fit-btn`, `wiring-zoom-reset-btn`, `wiring-zoom-level`, `wiring-print-btn`, `wiring-paper-toggle-btn`, `wiring-canvas`, `wiring-svg-stage`, `wiring-active-pin-banner`, `wiring-wire-legend`, `wiring-pinout-drawer`, `wiring-legend-pill-<wireId>`, `wiring-pinout-row-<pinNumber>`.

---

### 4.3 `@api-builder` Spec: `repair-info.ts`, Confirmed-Fix Harvesting & `v114.test.ts`

#### A. Endpoints (`apps/api/src/routes/repair-info.ts`, registered in `apps/api/src/server.ts`)
All routes require `requireAuth(request, ctx.config)` and execute inside `runTenantTx(ctx, session.shopId, session.userId, ...)`:

1. **Wiring Diagrams (`Z57`):**
   - `GET /v1/repair-info/wiring-diagrams`: Filter by `system_category`, `make`, `model`, `year`, `q` (using `ILIKE` / `pg_trgm` GIN on `title`), `limit` (default `25`, max `100`), `offset`. Returns `{ items, total }`.
   - `GET /v1/repair-info/wiring-diagrams/:id`: Returns `{ diagram }` with `svg_content` passed through `sanitizeWiringSvgForRender` as defense-in-depth. `404 WIRING_DIAGRAM_NOT_FOUND` if missing.
   - `POST /v1/repair-info/wiring-diagrams`: Validates body with `CreateWiringDiagramBodySchema`. For `diagram_format === 'SVG'`, runs `validateAndSanitizeWiringSvg(body.svg_content)`; on failure throws `ApiError(422, 'UNSAFE_SVG_CONTENT', res.reason)`. Inserts with `shop_id = session.shopId`, `source_type = body.source_type ?? 'SHOP_AUTHORED'`, audits `CREATE_WIRING_DIAGRAM`, returns `201 { diagram }`.
   - `DELETE /v1/repair-info/wiring-diagrams/:id`: Deletes only shop-owned diagram (`shop_id = session.shopId` via RLS; returns `404 WIRING_DIAGRAM_NOT_FOUND` for global built-ins or cross-tenant IDs).
2. **Repair Procedures & RO Torque Progress (`Z58`):**
   - `GET /v1/repair-info/procedures`: Filter by `system_category`, `make`, `model`, `year`, `q`, `limit`, `offset`. Returns `{ items, total }`.
   - `GET /v1/repair-info/procedures/:id`: Returns `{ procedure }`.
   - `POST /v1/repair-info/procedures`: Creates shop-authored `repair_procedures` row (`201 { procedure }`).
   - `POST /v1/repair-info/procedures/import-fsm`: Validates with `ImportFsmProcedureBodySchema`. Queries `SELECT * FROM shop_fsm_documents WHERE id = $1` under RLS (`404 MANUAL_NOT_FOUND` if absent or owned by another shop). Loads `${doc.s3_key}.index.json` from `ctx.mediaStore` (falling back to extracting text from `doc.s3_key`), runs deterministic `parseFsmChunksToProcedure` (extracting `WARNING`/`CAUTION`/`NOTICE` into `cautions_jsonb`, fastener torque regex into `torque_specs_jsonb`, `SST`/`Special Tool` lines into `special_tools_jsonb`, and numbered/bulleted steps into `steps_jsonb`), inserts a shop-owned `repair_procedures` row (`source_type = 'FSM_IMPORT'`, `source_fsm_document_id = doc.id`), audits `IMPORT_FSM_PROCEDURE`, and returns `201 { procedure }`.
   - `GET /v1/repair-info/ros/:roId/procedures/:procedureId/progress`: Verifies RO & procedure visibility under RLS (`404` if missing), returns `{ progress }` (or default empty progress object `{ ro_id, procedure_id, completed_steps_jsonb: [], recorded_torques_jsonb: [], notes: null }` if none saved yet).
   - `PUT /v1/repair-info/ros/:roId/procedures/:procedureId/progress`: Validates with `UpsertRoProcedureProgressBodySchema`, verifies RO & procedure under RLS, upserts `ro_procedure_progress` (`ON CONFLICT (shop_id, ro_id, procedure_id) DO UPDATE`), audits `UPSERT_RO_PROCEDURE_PROGRESS`, returns `{ progress }`.
3. **DTC Diagnostic Trees & Confirmed Fixes (`Z59`):**
   - `GET /v1/repair-info/dtc-trees`: Filter by `dtc_code`, `make`, `model`, `q`. Returns `{ items }`.
   - `GET /v1/repair-info/dtc-trees/:id`: Returns `{ tree }`.
   - `GET /v1/repair-info/confirmed-fixes`: Filter by `dtc_code`, `make`, `model`, `year`, `q`, `limit`, `offset`. Strictly scoped to active shop via RLS; strips any legacy cost keys from `verified_parts_jsonb`. Returns `{ items, total }`.
   - `POST /v1/repair-info/confirmed-fixes`: Validates with `CreateConfirmedFixBodySchema` (forbidding cost fields), inserts shop-scoped `confirmed_fixes` row (`201 { confirmed_fix }`).
   - `POST /v1/repair-info/confirmed-fixes/:id/add-to-ro`: Validates with `AddConfirmedFixToRoBodySchema`. Locks `repair_orders WHERE id = $1 FOR UPDATE`, rejects `'INVOICED' | 'CLOSED' | 'VOIDED'` with `422 RO_LOCKED`, checks `expected_version` (`409 VERSION_CONFLICT`), inserts a `jobs` row (`title: fix.fix_title`, `customer_description: 'Confirmed fix for ' + fix.dtc_code`), adds `REPAIR_LABOR` line (`billed_hours = fix.median_labor_hours`) and `PART` lines from `fix.verified_parts_jsonb` via `loadShopPricingContext` + `loadCustomerAndVehiclePricing` + `resolveNewLineItemFinancials`, increments `repair_orders.version`, audits `ADD_CONFIRMED_FIX_TO_RO`, and returns `201 { ok: true, job_id, ro_id, added_lines_count, version }`.
4. **Commercial Adapter Hydration (`KnowledgeAndLaborProvider`):**
   - `POST /v1/repair-info/commercial/hydrate`: Validates with `CommercialHydrateBodySchema` (`provider`, `mode` default `'LIVE'`, `kind` default `'all'`, `year`, `make`, `model`, `engine?`, `vin?`, `keyword?`, `system?`).
   - Resolves shop credentials via `loadDecryptedIntegrationCredentials(client, ctx, session.shopId, body.provider)`.
   - In `LIVE` mode without configured credentials: throws **`ApiError(428, 'PARTNER_CREDENTIALS_REQUIRED', ...)`**.
   - Calls `resolveLaborDataAdapter(body.provider)` (`getRepairProcedure`, `listWiringDiagrams`, `getComponentLocations`) passing `mode: body.mode` and `shopCreds`.
   - Any `PartsAdapterError` (`428`, `422 UNSAFE_SVG_CONTENT`, `403 SCRAPING_FORBIDDEN`, `502`) maps cleanly to its HTTP status code.

#### B. Automatic Confirmed-Fix Harvester (`apps/api/src/repair-info-harvester.ts`)
- Export `harvestConfirmedFixesForRo({ client, shopId, roId, userId }): Promise<number>`.
- Invoked **inside the existing `runTenantTx` transaction** in:
  1. `apps/api/src/routes/invoices-exports.ts` (`POST /v1/repair-orders/:id/finalize-invoice` right after updating `repair_orders.lane_status` to `'INVOICED'`, AND `POST /v1/invoices/:id/payments` right after transitioning `'INVOICED'` -> `'CLOSED'`).
  2. `apps/api/src/routes/repair-orders.ts` (`PATCH /v1/repair-orders/:id` when `body.lane_status === 'INVOICED' || body.lane_status === 'CLOSED'`).
- Harvesting logic:
  - Queries `repair_orders` + `vehicles` (`year`, `make`, `model`, `engine`, `customer_concern`) and `inspection_dtcs WHERE ro_id = $1 AND status IN ('ACTIVE', 'HISTORY', 'PENDING')`. Returns `0` immediately if 0 DTCs or missing make/model.
  - Collects non-declined `jobs` (`approval_status NOT IN ('DECLINED', 'DEFERRED')`) and `PART` `line_items` (`sku`, `brand`, `description`, `qty`, `unit_price_cents` — **explicitly excluding `unit_cost_cents` and `core_cost_cents`**).
  - Computes actual hours from `tech_time_entries` (`entry_kind = 'JOB_WORK' AND ended_at IS NOT NULL`) if `> 0`, otherwise sums `billed_hours` from `REPAIR_LABOR` / `DIAGNOSTIC_LABOR` lines (clamped to `>= 0.25`).
  - Upserts per DTC via `INSERT INTO confirmed_fixes (...) VALUES (...) ON CONFLICT (shop_id, source_ro_id, lower(dtc_code)) WHERE source_ro_id IS NOT NULL DO UPDATE SET verified_parts_jsonb = EXCLUDED.verified_parts_jsonb, median_labor_hours = EXCLUDED.median_labor_hours, last_confirmed_at = now(), updated_at = now()`.

#### C. API Integration Tests (`apps/api/tests/v114.test.ts`)
Must verify:
1. Malicious SVG upload rejection (`422 UNSAFE_SVG_CONTENT`) for ALL four required attack vectors: `<script>alert(1)</script>`, `<path onload="alert(1)"/>`, `<foreignObject><body>...</body></foreignObject>`, and `href="javascript:alert(1)"` / external `<use href="https://evil.example/x.svg#a"/>` / `<!DOCTYPE`.
2. Valid SVG upload persistence, defense-in-depth read, and deletion (and `404` when attempting to delete built-in global diagram or Shop A diagram from Shop B).
3. Cross-shop RLS isolation across all 5 tables (`repair_wiring_diagrams`, `repair_procedures`, `ro_procedure_progress`, `dtc_diagnostic_trees`, `confirmed_fixes`) + cross-tenant `import-fsm` rejection (`404 MANUAL_NOT_FOUND`).
4. RO procedure progress persistence (`PUT` & `GET` step completion + `FT_LB`/`NM` torque `in_spec` calculation).
5. Automatic confirmed-fix harvesting on `finalize-invoice` (`INVOICED`) and `payments` (`CLOSED`) with zero duplicate rows across both transitions, zero leaked `unit_cost_cents`/customer PII, and 1-click `add-to-ro` pricing + version increment.
6. Commercial adapter hydration: `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without credentials vs explicit `SANDBOX` preview (`is_sandbox: true`, `sandbox_warning`).

---

### 4.4 `@counter-ui-builder` Spec: `repairInfoApi`, `CounterShell`, `/counter/repair-info` (`Z57`–`Z59`) & Deep Links

#### A. API Client (`apps/web/src/lib/api-client.ts`)
Add `repairInfoApi` and TypeScript DTOs matching `packages/contracts/src/v114.ts`:
- `listWiringDiagrams(params)`, `getWiringDiagram(id)`, `createWiringDiagram(body)`, `deleteWiringDiagram(id)`
- `listProcedures(params)`, `getProcedure(id)`, `createProcedure(body)`, `importFsmProcedure(body)`
- `getRoProcedureProgress(roId, procedureId)`, `upsertRoProcedureProgress(roId, procedureId, body)`
- `listDtcTrees(params)`, `getDtcTree(id)`
- `listConfirmedFixes(params)`, `createConfirmedFix(body)`, `addConfirmedFixToRo(id, body)`
- `hydrateCommercialRepairInfo(body)`

#### B. Navigation (`apps/web/src/components/counter/CounterShell.tsx`)
- Add `Repair Info` to `dailyDeskLinks` right after `Data Hub` (`href: '/counter/repair-info'`, `label: 'Repair Info'`, `Icon: BookOpenCheck` or `Wrench`, `testId: 'nav-repair-info'`).
- Map `pathname.startsWith('/counter/repair-info')` to `sectionLabel = 'Repair Info Engine'`.

#### C. Dedicated Workspace (`apps/web/src/app/(counter)/counter/repair-info/page.tsx`)
Reads optional query params: `ro_id`, `make`, `model`, `year`, `engine`, `dtc`, `tab` (`wiring` | `procedures` | `fixes`), `q`. Loads active shop ROs (to bind RO context for step progress & Add-to-RO) and shop `manualsApi.list()` (for FSM Import).

- **Top Vehicle & RO Context Bar (`data-testid="repair-info-context-bar"`):**
  - RO selector (`data-testid="repair-info-ro-select"`), Year/Make/Model/DTC filter inputs (`repair-info-year-input`, `repair-info-make-input`, `repair-info-model-input`, `repair-info-dtc-input`, `repair-info-search-input`), and 3 tabs:
    - `Wiring Diagrams` (`data-testid="repair-info-tab-wiring"`)
    - `Repair Procedures & Torque` (`data-testid="repair-info-tab-procedures"`)
    - `DTC Trees & Confirmed Fixes` (`data-testid="repair-info-tab-fixes"`)

- **`Z57` Wiring Diagrams Tab (`data-testid="z57-wiring-panel"`):**
  - Left/top schematic selector list (`wiring-diagram-list`, `wiring-diagram-item-<id>`, category filter `wiring-category-select`) + **"Upload Custom SVG"** modal/drawer (`wiring-upload-open-btn`, `wiring-upload-title-input`, `wiring-upload-category-select`, `wiring-upload-svg-input`, `wiring-upload-submit-btn`, `wiring-upload-error-banner` showing `UNSAFE_SVG_CONTENT` on `422`).
  - Renders `<InteractiveWiringViewer />` (`z57-interactive-wiring-viewer`) with zoom/pan/wire-highlight/pinout drawer & print button.

- **`Z58` Step-by-Step Repair Procedure & Torque Workspace (`data-testid="z58-procedures-panel"`):**
  - Procedure list (`procedure-list`, `procedure-item-<id>`, category filter `procedure-category-select`) + **"Import from FSM Manual"** modal/drawer (`fsm-import-open-btn`, `fsm-import-manual-select`, `fsm-import-title-input`, `fsm-import-category-select`, `fsm-import-submit-btn`).
  - Active Procedure Workspace:
    - Cautions/Warnings banner (`procedure-cautions-list`) & Special Tools chips (`procedure-special-tools`).
    - **Ordered Step Checklist (`procedure-steps-list`):** Checkbox per step (`procedure-step-toggle-<stepNumber>`) bound to `ro_procedure_progress` when an RO is selected (`procedure-progress-summary`).
    - **Torque Spec & Actual Reading Recorder (`procedure-torque-table`):** Target `ft-lb`/`Nm` spec alongside actual torque input (`torque-actual-input-<idx>`), unit selector (`torque-unit-select-<idx>`), Save Progress button (`procedure-save-progress-btn`), and live `In Spec` / `Out of Spec` badge (`torque-spec-badge-<idx>`).

- **`Z59` DTC Diagnostic Trees, Confirmed Fixes & Commercial Adapter Hydration (`data-testid="z59-fixes-panel"`):**
  - **Interactive DTC Decision Tree (`dtc-tree-selector`, `dtc-tree-node-card`):** Displays current diagnostic step (`test_type`, `instruction`, `expected_spec`), **Pass** (`dtc-branch-pass-btn`) and **Fail** (`dtc-branch-fail-btn`) action buttons, **Reset Tree** (`dtc-branch-reset-btn`), and leaf conclusion card (`dtc-tree-conclusion-card`) with recommended fix & parts.
  - **Shop Confirmed Fixes (`confirmed-fixes-list`):** Searchable cards (`confirmed-fix-card-<id>`) showing DTC badge, YMM, symptom, `fix_title`, `median_labor_hours`, `success_count`, verified parts (zero cost fields), and **1-Click "Add to RO Estimate"** button (`confirmed-fix-add-to-ro-btn-<id>`, `confirmed-fix-added-banner`).
  - **Commercial Adapter Hydration Panel (`commercial-hydrate-panel`):** Provider selector (`motor_daas` | `autodata` | `haynespro`, `commercial-provider-select`), Mode selector (`LIVE` | `SANDBOX`, `commercial-mode-select`), Hydrate button (`commercial-hydrate-btn`), explicit `428 PARTNER_CREDENTIALS_REQUIRED` banner (`commercial-428-banner` linking to `/counter/settings`) in `LIVE` mode without keys, explicit `SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA` badge (`commercial-sandbox-badge`) in `SANDBOX` mode, and hydrated tabs/cards for Procedures, Wiring Diagrams (renderable in `InteractiveWiringViewer`), and Component Locations (`commercial-results-list`).

#### D. Deep Links from `/counter/ro/[id]` & `/bay/dvi/[roId]`
1. **`apps/web/src/app/(counter)/counter/ro/[id]/page.tsx`:**
   - Add a `Repair Info` link button in the RO header action bar (next to `2x2 Sticker` / `80mm Receipt`) navigating to `/counter/repair-info?ro_id=${ro.id}&make=...&model=...&year=...&engine=...` with `data-testid="ro-repair-info-link"`.
2. **`apps/web/src/components/bay/DviBuilder.tsx`:**
   - Inside each `dtc-row-${dtc.code}` action strip (alongside `Tech Intel & Tip` and `+ Add Diag Job`), add a deep link `<Link href={...}>` to `/counter/repair-info?ro_id=${roId}&dtc=${dtc.code}&make=...&model=...&year=...&tab=fixes` with `data-testid={`dtc-repair-info-${dtc.code}`}`.
3. **`apps/web/src/components/bay/BayWorkbench.tsx`:**
   - Inside the `Repair Info` modal, add a link button (`data-testid="bay-open-repair-info-engine"`) opening `/counter/repair-info?ro_id=${repairInfoRo.ro_id}&...` so techs can jump directly to wiring diagrams and SOP torque sheets from the bay queue.

---

## 5. Stage 3 & Gate 2 Verification Criteria

### 5.1 RLS & `EXPLAIN ANALYZE` Proofs (`tests/rls/rls-penetration.test.ts`, `explain-latency.test.ts`)
- **`rls-penetration.test.ts`:**
  - Verify `relrowsecurity = true` and `relforcerowsecurity = true` on `repair_wiring_diagrams`, `repair_procedures`, `ro_procedure_progress`, `dtc_diagnostic_trees`, and `confirmed_fixes`.
  - Verify `om_portal` `SELECT` fails with SQLSTATE `42501` on all 5 new tables.
  - Verify cross-tenant `INSERT` and `UPDATE` fail with SQLSTATE `42501` across all 5 tables, and Shop B cannot read Shop A's `SHOP_AUTHORED` diagrams/procedures or Shop A's `confirmed_fixes` / `ro_procedure_progress` while both shops can read global `shop_id IS NULL` built-ins.
  - Verify `seedTwoShops()` Shop A invariants (`1` customer, `100` ROs, `210` line items) remain unchanged.
- **`explain-latency.test.ts`:**
  - Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` `< 15 ms` with **zero `Seq Scan`** on:
    - `repair_wiring_diagrams` lookup (`idx_repair_wiring_diagrams_lookup` / `idx_repair_wiring_diagrams_title_trgm`)
    - `repair_procedures` lookup (`idx_repair_procedures_lookup` / `idx_repair_procedures_title_trgm`)
    - `dtc_diagnostic_trees` DTC lookup (`idx_dtc_trees_code_ymm`)
    - `confirmed_fixes` shop + DTC + YMM lookup (`idx_confirmed_fixes_shop_dtc_ymm`) and trigram search (`idx_confirmed_fixes_symptom_trgm`).

### 5.2 Full-Stack Playwright E2E & Visual Matrix (`tests/e2e/stage16-v114.spec.ts`)
- **`Z57` Wiring Diagrams & SVG XSS Guard:**
  - Open `/counter/repair-info` via `nav-repair-info`, select built-in `OBD-II J1962 16-Pin DLC Pinout & Bus Topology`, zoom in/out/fit, click a `[data-wire-id]` path or legend pill and verify `wiring-active-pin-banner` displays pin voltage/circuit, verify print preview layout (`wiring-print-btn`), and submit a malicious `<script>` SVG upload confirming `422 UNSAFE_SVG_CONTENT` error banner and zero script execution.
- **`Z58` Procedures, Torque Recording & FSM Import:**
  - Select built-in SOP, bind active RO, check off step checkboxes, enter actual torque reading (`ft-lb` -> verify `In Spec` badge), save progress, reload page and assert persisted progress; import an existing Shop A `shop_fsm_documents` manual via `fsm-import-open-btn` and verify the newly created `FSM_IMPORT` SOP appears with parsed steps/torques.
- **`Z59` DTC Trees, Confirmed Fixes, Auto-Harvest & Commercial Hydration:**
  - Walk `P0420` DTC decision tree via Pass/Fail branch buttons to leaf conclusion; search Shop A `confirmed_fixes`, click `confirmed-fix-add-to-ro-btn-<id>` and verify the new job + labor + part lines on `/counter/ro/[id]` (without cost leak); verify Commercial Hydration returns `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode and explicitly badged `SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA` results in `SANDBOX` mode; verify deep links from `/counter/ro/[id]` (`ro-repair-info-link`) and `/bay/dvi/[roId]` (`dtc-repair-info-<CODE>`) load `/counter/repair-info` pre-filtered.
- **Visual & Accessibility Matrix (Light & Dark Modes, Zero Exceptions):**
  - Capture screenshots at **`1440px`**, **`720px`**, and **`344px`** in both **Light (`Daylight`)** and **Dark (`Under-Lift`)** modes across `Z57`, `Z58`, and `Z59`, plus **1:1 cropped close-ups** of:
    1. `Z57` highlighted wire + pinout drawer
    2. `Z58` step checklist + torque `In Spec` row
    3. `Z59` DTC pass/fail branch card & `SANDBOX` badge / Add-to-RO button.
  - Assert **`0px` horizontal overflow** (`scrollWidth <= clientWidth`) at `1440px`, `720px`, and `344px`.
  - Assert **`0` `axe-core` `color-contrast` violations** in Light & Dark modes.

### 5.3 Gate 2 Command & Hygiene Checklist
- `pnpm typecheck` (all packages pass)
- `pnpm build` (all apps build cleanly)
- `pnpm test` (unit + `apps/api/tests/v114.test.ts` pass)
- `pnpm --filter @openmechanic/rls-tests test` (RLS + `< 15 ms` EXPLAIN ANALYZE pass)
- `pnpm --filter @openmechanic/e2e test:e2e` (all specs including `stage16-v114.spec.ts` pass)
- **`DEBRAND_CLEAN`:** `rg -rn -i` against banned demo strings across `apps/web/src`, `apps/api/src`, `apps/worker/src`, `apps/adapters/src`, `packages/contracts/src`, `packages/db/src/data`, and `tests/` returns **0 matches**.
- **`NO_SECRET_LITERALS` & Hygiene:** Zero hardcoded API secrets, zero leaked `/tmp` directories, zero tracked build/APK artifacts.
