# OpenMechanic V1.12 Architecture & Implementation Plan: Automotive Data Hub, NHTSA Bulk TSBs, Wholesaler Punchout & Commercial Labor-Guide Adapters

> **Owner:** Data Hub Architect (`@datahub-architect`)  
> **Stage:** V1.12 Stage 1 Longview Strategic Plan (Pre-Build Gate 1 Target)  
> **Research Input:** [docs/research/09-automotive-data-hub-and-wholesalers.md](file:///Users/zacharyzell/OpenMechanic/docs/research/09-automotive-data-hub-and-wholesalers.md)  
> **Baseline Codebase Inspected:** `packages/db/migrations/{0004,0008,0009,0011}*.sql`, `packages/db/src/{schema,seed,index,client.test}.ts`, `packages/contracts/src/{index,enums,adapters,marketplace,nhtsa,job-intel}.ts`, `packages/finance/src/{matrices,marketplace}.ts`, `apps/worker/src/{index,jobs/nhtsa-tsb-sync}.ts`, `apps/adapters/src/{index,server,providers/parts}.ts`, `apps/api/src/{server,routes/{integrations,vehicle-specs,job-intel,parts,marketplace,settings}}.ts`, `apps/web/src/components/counter/{CounterShell,VehicleQuickSpecsCard,MarketplacePartsTab,RoRightSplitPane}.tsx`, `apps/web/src/app/(counter)/counter/{parts,settings}/page.tsx`, `apps/web/src/lib/api-client.ts`, `tests/rls/rls-penetration.test.ts`.

---

## 1. Executive Summary & V1.12 Scope Boundaries

OpenMechanic V1.12 unifies vehicle mechanical data, federal safety intelligence, partner-gated wholesale parts procurement, and commercial labor-time adapters into a legally clean **Automotive Data Hub & Wholesaler Punchout Platform**:

1. **Legally Safe Objective Mechanical Specs & Maintenance Intervals (`Z52` `/counter/data-hub` & `VehicleQuickSpecsCard.tsx`):**
   - Extends `vehicle_service_specs` with `transmission_fluid_spec`, `brake_fluid_spec`, and `fuel_type` (`17 U.S.C. § 102(b)` objective numerical/fluid facts—zero copyrighted OEM repair prose).
   - Adds `vehicle_maintenance_schedules` (global baseline intervals + optional shop-custom overrides under RLS) and deterministic `evaluateMaintenanceIntervals(mileage, intervals)` (`DUE_NOW | UPCOMING | OK`).
   - Seeds **120+ US vehicle trims**, **40+ objective maintenance intervals**, and **25+ real public-domain NHTSA ODI TSBs** via idempotent `seedObjectiveCatalogs()` called inside `seedGenuineMotorsDemoExtras()`, keeping `seedTwoShops()` **100% untouched** (`1` Shop A customer invariant).
2. **NHTSA ODI Bulk TSB Streaming & Tenant-Safe Recall Caching (`apps/worker/src/jobs/nhtsa-tsb-sync.ts` & `nhtsa_*` tables):**
   - Hardens `syncNhtsaTsbs` with strict `assertAllowedNhtsaFeedUrl` SSRF allowlisting (`https://static.nhtsa.gov/odi/ffdd/...` only, `redirect: 'manual'`), `finally`-guarded `onStats`, intra-batch deduplication, and `UNNEST` batch `ON CONFLICT` upserts into `nhtsa_tsb_records` + `nhtsa_sync_runs`.
   - Adds `(lower(make), lower(model), model_year)` B-tree indexes on `nhtsa_tsb_records` and `nhtsa_recall_records` plus `pg_trgm` GIN index on `nhtsa_tsb_records.summary`.
   - Caches live `api.nhtsa.gov` recall metadata (`24h` stale-while-revalidate) in `nhtsa_recall_records` with zero tenant PII (`vin_specific_recall_verified: false` always preserved).
3. **Official Partner-Gated Wholesaler Punchout & Commission Ledger (`Z53` `/counter/parts` & `wholesaler-punchout.ts`):**
   - Adds `wholesaler_punchout_sessions` + `'WHOLESALER_CART_IMPORT'` idempotency scope (preserving all 7 existing scopes) + `purchase_orders.is_sandbox`.
   - Normalizes `shop_integrations` credential keys for `partstech`, `nexpart`, and `worldpac`; enforces **`428 PARTNER_CREDENTIALS_REQUIRED`** by default in `LIVE` mode when unconfigured; supports an explicitly opt-in **`SANDBOX`** preview mode (`SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER` badge).
   - Imports punchout carts idempotently into RO `line_items` (calculating customer retail price strictly via `BigInt` `calculatePartSellPrice` with **zero markup on `core_cost_cents`**) and linked `purchase_orders` (`po_source = 'PARTSTECH' | 'NEXPART' | 'WORLDPAC'`) with `BigInt` `calculatePoPartsSubtotalCents` + `calculateMarketplaceFeeCents` commission ledger accounting.
4. **Commercial Labor-Guide Adapters Paired with Shop Historical Intelligence (`apps/adapters/src/providers/labor-data.ts` & `GET /v1/data-hub/labor/search`):**
   - Implements `MotorDaasAdapter`, `AutodataAdapter`, and `HaynesProAdapter` (`KnowledgeAndLaborProvider`) gated by `shop_integrations` (`428 PARTNER_CREDENTIALS_REQUIRED` when unconfigured; zero global caching of licensed commercial labor times).
   - Extends `shop_integrations.provider` CHECK (preserving all 7 existing providers + `'motor_daas'`, `'autodata'`, `'haynespro'`).
   - Pairs configured commercial labor times side-by-side with automatic closed-RO `percentile_cont(0.50)` / `percentile_cont(0.75)` actual labor times, `job_intel_playbooks`, `canned_jobs`, and `vehicle_maintenance_schedules`.

### Explicit Non-Goals (Legal & Scope Guardrails)
- **Zero copyrighted OEM repair procedures, wiring diagrams, or ACES/PIES taxonomy dumps:** Only objective fluid/torque/PSI/gap/BCI specs, mileage/month intervals, and U.S. public-domain NHTSA ODI metadata/summaries (`17 U.S.C. § 105`) are bundled.
- **Zero unauthorized portal scraping:** `assertOfficialPartsApiOnly` (`403 SCRAPING_FORBIDDEN`) and `assertOfficialLaborApiOnly` remain strictly enforced.
- **Zero `om_portal` exposure:** All 5 new tables enforce `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL ... FROM om_portal`.

---

## 2. Contracts (`packages/contracts/src/`)

### 2.1 `packages/contracts/src/enums.ts`
Preserve **all 7 existing** `IdempotencyScopeValues` and append `'WHOLESALER_CART_IMPORT'`:
```ts
export const IdempotencyScopeValues = [
  'PO_SUBMIT',
  'MARKETPLACE_ORDER',
  'PAYMENT',
  'PORTAL_AUTH',
  'BATCH_PAYMENT',
  'CAMPAIGN_SEND',
  'PROMO_REDEEM',
  'WHOLESALER_CART_IMPORT',
] as const;
export const IdempotencyScopeSchema = z.enum(IdempotencyScopeValues);
export type IdempotencyScope = z.infer<typeof IdempotencyScopeSchema>;
```

Add V1.12 enums:
```ts
export const ShopIntegrationProviderValues = [
  'twilio',
  'stripe',
  'partstech',
  'worldpac',
  'nexpart',
  'carfax',
  'smtp',
  'motor_daas',
  'autodata',
  'haynespro',
] as const;
export const ShopIntegrationProviderSchema = z.enum(ShopIntegrationProviderValues);
export type ShopIntegrationProvider = z.infer<typeof ShopIntegrationProviderSchema>;

export const WholesalerProviderValues = ['partstech', 'nexpart', 'worldpac'] as const;
export const WholesalerProviderSchema = z.enum(WholesalerProviderValues);
export type WholesalerProvider = z.infer<typeof WholesalerProviderSchema>;

export const CommercialLaborProviderValues = ['motor_daas', 'autodata', 'haynespro'] as const;
export const CommercialLaborProviderSchema = z.enum(CommercialLaborProviderValues);
export type CommercialLaborProvider = z.infer<typeof CommercialLaborProviderSchema>;

export const PunchoutModeValues = ['LIVE', 'SANDBOX'] as const;
export const PunchoutModeSchema = z.enum(PunchoutModeValues);
export type PunchoutMode = z.infer<typeof PunchoutModeSchema>;

export const PunchoutSessionStatusValues = ['OPEN', 'IMPORTED', 'EXPIRED', 'CANCELLED'] as const;
export const PunchoutSessionStatusSchema = z.enum(PunchoutSessionStatusValues);
export type PunchoutSessionStatus = z.infer<typeof PunchoutSessionStatusSchema>;

export const MaintenanceDueStatusValues = ['DUE_NOW', 'UPCOMING', 'OK'] as const;
export const MaintenanceDueStatusSchema = z.enum(MaintenanceDueStatusValues);
export type MaintenanceDueStatus = z.infer<typeof MaintenanceDueStatusSchema>;

export const UnifiedLaborSourceValues = [
  'MOTOR_DAAS',
  'AUTODATA',
  'HAYNESPRO',
  'HISTORICAL_P50',
  'HISTORICAL_P75',
  'PLAYBOOK',
  'CANNED_JOB',
] as const;
export const UnifiedLaborSourceSchema = z.enum(UnifiedLaborSourceValues);
export type UnifiedLaborSource = z.infer<typeof UnifiedLaborSourceSchema>;

export const NhtsaSyncRunStatusValues = ['RUNNING', 'SUCCEEDED', 'FAILED'] as const;
export const NhtsaSyncRunStatusSchema = z.enum(NhtsaSyncRunStatusValues);
export type NhtsaSyncRunStatus = z.infer<typeof NhtsaSyncRunStatusSchema>;
```

### 2.2 `packages/contracts/src/adapters.ts`
Preserve all 7 existing adapter interfaces unchanged (`VehicleDataProvider`, `KnowledgeAndLaborProvider`, `PartsProcurementProvider`, `PaymentProvider`, `AccountingExporter`, `ImportMigrationProvider`, `SmsApprovalNotifier`). Add optional `WholesalerCartItem` / `WholesalerCartResult` supporting types and optional `fetchPunchoutCart?(sessionToken, vendorCreds)` on `PartsProcurementProvider` so existing implementations remain 100% source-compatible:
```ts
export interface WholesalerCartItem {
  sku: string;
  partNumber?: string | null;
  brand: string | null;
  description: string;
  partCondition: z.infer<typeof PartConditionSchema>;
  qty: number;
  unitCostCents: number;
  coreCostCents: number;
  listPriceCents: number | null;
  vendorName?: string | null;
  binLocation?: string | null;
}
```

### 2.3 `packages/contracts/src/data-hub.ts` & `packages/contracts/src/index.ts`
Export `* from './data-hub.js'` in `packages/contracts/src/index.ts`.

#### A. Objective Vehicle Service Specs & Maintenance Interval Schemas
```ts
export const VehicleServiceSpecRecordSchema = z.object({
  id: UuidSchema,
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  make: z.string(),
  model: z.string(),
  engine: z.string().nullable(),
  oil_viscosity: z.string().nullable(),
  oil_capacity_quarts: z.string().nullable(),
  oil_filter_part: z.string().nullable(),
  drain_plug_torque_ft_lb: z.number().int().nullable(),
  lug_nut_torque_ft_lb: z.number().int().nullable(),
  tire_psi_front: z.number().int().nullable(),
  tire_psi_rear: z.number().int().nullable(),
  coolant_spec: z.string().nullable(),
  transmission_fluid_spec: z.string().nullable(),
  brake_fluid_spec: z.string().nullable(),
  fuel_type: z.string().nullable(),
  spark_plug_gap_in: z.string().nullable(),
  battery_bci_group: z.string().nullable(),
  notes: z.string().nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const MaintenanceIntervalRecordSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  make: z.string(),
  model: z.string(),
  engine: z.string().nullable(),
  fuel_type: z.string().nullable(),
  service_code: z.string(),
  title: z.string(),
  category: z.string(),
  interval_miles: z.number().int().positive().nullable(),
  interval_months: z.number().int().positive().nullable(),
  is_severe_duty: z.boolean(),
  notes: z.string().nullable(),
});

export const EvaluatedMaintenanceItemSchema = MaintenanceIntervalRecordSchema.extend({
  due_status: MaintenanceDueStatusSchema,
  next_due_miles: z.number().int().nonnegative().nullable(),
  miles_until_due: z.number().int().nullable(),
  overdue_miles: z.number().int().nonnegative(),
  reason: z.string(),
});
```

#### B. Pure Deterministic `evaluateMaintenanceIntervals(mileage, intervals, options?)`
```ts
export interface MaintenanceIntervalInput {
  id: string;
  shop_id: string | null;
  year_from: number | null;
  year_to: number | null;
  make: string;
  model: string;
  engine: string | null;
  fuel_type: string | null;
  service_code: string;
  title: string;
  category: string;
  interval_miles: number | null;
  interval_months: number | null;
  is_severe_duty: boolean;
  notes: string | null;
  last_service_miles?: number | null;
  last_service_months_ago?: number | null;
}

export interface EvaluateMaintenanceOptions {
  upcomingWindowMiles?: number;     // default 3000
  upcomingWindowMonths?: number;    // default 2
  monthsSinceLastService?: number | null;
}
```
**Deterministic Evaluation Rules:**
1. Validate/normalize `mileage`: if `mileage === null || mileage === undefined || !Number.isFinite(mileage) || mileage < 0`, return `due_status: 'OK'`, `next_due_miles: interval.interval_miles`, `miles_until_due: interval.interval_miles`, `overdue_miles: 0`, `reason: 'Enter current odometer reading to calculate service window'`.
2. Let `odo = Math.trunc(mileage)`, `upcomingMiles = Math.max(0, Math.trunc(options?.upcomingWindowMiles ?? 3000))`, `upcomingMonths = Math.max(0, Math.trunc(options?.upcomingWindowMonths ?? 2))`.
3. **If `interval.interval_miles !== null && interval.interval_miles > 0`:**
   - **Explicit prior service mileage (`interval.last_service_miles != null`):**
     - `elapsed = Math.max(0, odo - Math.trunc(interval.last_service_miles))`
     - `nextDue = Math.trunc(interval.last_service_miles) + interval.interval_miles`
     - If `elapsed >= interval.interval_miles`: `due_status = 'DUE_NOW'`, `overdue_miles = elapsed - interval.interval_miles`, `miles_until_due = 0`.
     - Else if `interval.interval_miles - elapsed <= upcomingMiles`: `due_status = 'UPCOMING'`, `overdue_miles = 0`, `miles_until_due = interval.interval_miles - elapsed`.
     - Else: `due_status = 'OK'`, `overdue_miles = 0`, `miles_until_due = interval.interval_miles - elapsed`.
   - **Odometer-cycle evaluation (no prior service record):**
     - `step = interval.interval_miles`
     - `dueGraceWindow = Math.max(500, Math.min(5000, Math.round(step * 0.15)))`
     - `remainder = odo % step`
     - If `odo >= step && remainder <= dueGraceWindow`:
       - `due_status = 'DUE_NOW'`
       - `overdue_miles = remainder`
       - `next_due_miles = odo - remainder` (the milestone currently due/recently crossed)
       - `miles_until_due = 0`
     - Else:
       - `next_due_miles = odo < step ? step : (Math.floor(odo / step) + 1) * step`
       - `miles_until_due = next_due_miles - odo`
       - `overdue_miles = 0`
       - `due_status = miles_until_due <= upcomingMiles ? 'UPCOMING' : 'OK'`
4. **Time-based fallback/escalation (`interval.interval_months !== null && interval.interval_months > 0`):**
   - Check `monthsElapsed = interval.last_service_months_ago ?? options?.monthsSinceLastService ?? null`.
   - If `monthsElapsed !== null && monthsElapsed >= interval.interval_months`, escalate `due_status` to `'DUE_NOW'`.
   - Else if `monthsElapsed !== null && interval.interval_months - monthsElapsed <= upcomingMonths && due_status === 'OK'`, promote `due_status` to `'UPCOMING'`.
5. **Sort deterministically:** `DUE_NOW` (0) $\to$ `UPCOMING` (1) $\to$ `OK` (2), then ascending `miles_until_due ?? Number.MAX_SAFE_INTEGER`, then `service_code` ascending.

#### C. NHTSA TSB/Recall, Unified Labor, Vehicle Dossier, Wholesaler Punchout & Commission Schemas
- `NhtsaTsbRecordSchema`: `{ id, tsb_id, nhtsa_id, document_id, make, model, model_year, component, summary, issue_date, mfr_comm_type, source_url }`
- `NhtsaRecallRecordSchema`: `{ id?, make, model, model_year, campaign_number, component, summary, consequence, remedy, report_received_date, park_it, park_outside, fetched_at? }`
- `NhtsaSyncRunSchema`: `{ id, shop_id, feed_url, status, total_lines_read, parsed_count, upserted_count, skipped_malformed_count, error_message, started_at, finished_at }`
- `TriggerNhtsaSyncBodySchema`:
  ```ts
  export const TriggerNhtsaSyncBodySchema = z.object({
    feed_url: z
      .string()
      .trim()
      .url()
      .refine(
        (raw) => {
          try {
            const u = new URL(raw);
            return (
              u.protocol === 'https:' &&
              u.hostname.toLowerCase() === 'static.nhtsa.gov' &&
              (u.port === '' || u.port === '443') &&
              u.username === '' &&
              u.password === '' &&
              u.pathname.startsWith('/odi/ffdd/')
            );
          } catch {
            return false;
          }
        },
        { message: 'feed_url must be an https://static.nhtsa.gov/odi/ffdd/... public-domain NHTSA feed' },
      )
      .optional(),
    max_records: z.number().int().min(1).max(50000).optional().default(5000),
    make: z.string().trim().max(80).optional(),
    model: z.string().trim().max(120).optional(),
    year: z.number().int().min(1950).max(2100).optional(),
    sync_recalls: z.boolean().optional().default(false),
  });
  ```
- `UnifiedLaborEntrySchema`:
  ```ts
  export const UnifiedLaborEntrySchema = z.object({
    id: z.string(),
    source: UnifiedLaborSourceSchema,
    source_label: z.string(),
    provider_id: z.string().nullable(),
    operation_code: z.string().nullable(),
    title: z.string(),
    category: z.string().nullable(),
    labor_hours: z.number().nonnegative(),
    p50_hours: z.number().nonnegative().nullable().optional(),
    p75_hours: z.number().nonnegative().nullable().optional(),
    billed_median_hours: z.number().nonnegative().nullable().optional(),
    sample_count: z.number().int().nonnegative().optional(),
    underbilled_warning: z.boolean().optional(),
    notes: z.string().nullable(),
    is_commercial: z.boolean(),
  });
  ```
- `CommercialProviderStatusSchema`: `{ provider: CommercialLaborProviderSchema, name: z.string(), configured: z.boolean(), masked_preview: z.string().nullable(), error?: z.string() }`
- `UnifiedLaborSearchResponseSchema`: `{ vehicle: { year, make, model, engine, vin }, keyword: z.string(), entries: z.array(UnifiedLaborEntrySchema), provider_statuses: z.array(CommercialProviderStatusSchema) }`
- `VehicleDossierResponseSchema`: `{ vehicle, specs, spec_candidates, maintenance_intervals, recalls, vin_specific_recall_verified: z.literal(false), recalls_cache_hit: z.boolean(), recalls_degraded: z.boolean(), tsbs, complaint_clusters, playbooks, canned_jobs, historical_labor, external_repair_links }`
- `SafeHttpUrlSchema`:
  ```ts
  export const SafeHttpUrlSchema = z
    .string()
    .trim()
    .url()
    .refine(
      (raw) => {
        try {
          const u = new URL(raw);
          const host = u.hostname.toLowerCase();
          if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
          if (u.username !== '' || u.password !== '') return false;
          if (
            host === '0.0.0.0' ||
            host === '169.254.169.254' ||
            host.startsWith('169.254.') ||
            host === 'metadata.google.internal'
          ) {
            return false;
          }
          return true;
        } catch {
          return false;
        }
      },
      { message: 'URL must use http(s) without embedded credentials or link-local metadata hosts' },
    );
  ```
- `CreateWholesalerPunchoutBodySchema`:
  ```ts
  export const CreateWholesalerPunchoutBodySchema = z.object({
    provider: WholesalerProviderSchema,
    mode: PunchoutModeSchema.optional().default('LIVE'),
    ro_id: UuidSchema.nullable().optional(),
    job_id: UuidSchema.nullable().optional(),
    vin: z.string().trim().max(17).nullable().optional(),
    year: z.number().int().min(1950).max(2100).nullable().optional(),
    make: z.string().trim().max(80).nullable().optional(),
    model: z.string().trim().max(120).nullable().optional(),
    callback_url: SafeHttpUrlSchema.optional(),
  });
  ```
- `WholesalerCartItemInputSchema`:
  ```ts
  export const WholesalerCartItemInputSchema = z.object({
    sku: z.string().trim().min(1).max(80),
    part_number: z.string().trim().max(80).nullable().optional(),
    brand: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().min(1).max(300),
    part_condition: PartConditionSchema.optional().default('NEW'),
    qty: z.number().finite().positive().max(1000),
    unit_cost_cents: NonNegativeCentsSchema,
    core_cost_cents: NonNegativeCentsSchema.optional().default(0),
    list_price_cents: NonNegativeCentsSchema.nullable().optional(),
    bin_location: z.string().trim().max(80).nullable().optional(),
  });
  ```
- `ImportWholesalerCartBodySchema`:
  ```ts
  export const ImportWholesalerCartBodySchema = z.object({
    ro_id: UuidSchema.nullable().optional(),
    job_id: UuidSchema.nullable().optional(),
    vendor_id: UuidSchema.nullable().optional(),
    supplier_branch_id: UuidSchema.nullable().optional(),
    delivery_method: DeliveryMethodSchema.optional().default('HOTSHOT_VAN'),
    auto_submit_po: z.boolean().optional().default(true),
    idempotency_key: z.string().trim().min(1).optional(),
    items: z.array(WholesalerCartItemInputSchema).min(1).max(100),
  });
  ```
- `WholesalerPunchoutSessionSchema`, `ImportWholesalerCartResponseSchema`, `WholesalerCommissionLedgerRowSchema`, `WholesalerCommissionLedgerResponseSchema` (including `summary` totals for `live_parts_spend_cents`, `live_estimated_fee_cents`, `sandbox_parts_spend_cents`, `sandbox_estimated_fee_cents`, `total_po_count`).

---

## 3. Database Migration (`packages/db/migrations/0012_automotive_data_hub.sql`), Schema & Seed Data

All DDL below belongs in `packages/db/migrations/0012_automotive_data_hub.sql` and must be mirrored in `packages/db/src/schema.ts`.

### 3.1 Extend `vehicle_service_specs` & `purchase_orders`
```sql
ALTER TABLE public.vehicle_service_specs
  ADD COLUMN IF NOT EXISTS transmission_fluid_spec TEXT,
  ADD COLUMN IF NOT EXISTS brake_fluid_spec TEXT,
  ADD COLUMN IF NOT EXISTS fuel_type TEXT;

ALTER TABLE public.purchase_orders
  ADD COLUMN IF NOT EXISTS is_sandbox BOOLEAN NOT NULL DEFAULT false;
```

### 3.2 Extend `idempotency_keys.scope` CHECK (Preserve All 7 Existing + `'WHOLESALER_CART_IMPORT'`)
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
    'PROMO_REDEEM',
    'WHOLESALER_CART_IMPORT'
  ));
```

### 3.3 Extend `shop_integrations.provider` CHECK (Preserve All 7 Existing + 3 Commercial Labor Providers)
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
  CHECK (lower(provider) IN (
    'twilio',
    'stripe',
    'partstech',
    'worldpac',
    'nexpart',
    'carfax',
    'smtp',
    'motor_daas',
    'autodata',
    'haynespro'
  ));
```

### 3.4 Five New Tables (`vehicle_maintenance_schedules`, `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, `wholesaler_punchout_sessions`)

```sql
-- 1. Objective Vehicle Maintenance Schedules (global defaults shop_id IS NULL + shop overrides)
CREATE TABLE public.vehicle_maintenance_schedules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  engine TEXT,
  fuel_type TEXT,
  service_code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'MAINTENANCE',
  interval_miles INTEGER CHECK (interval_miles IS NULL OR interval_miles > 0),
  interval_months INTEGER CHECK (interval_months IS NULL OR interval_months > 0),
  is_severe_duty BOOLEAN NOT NULL DEFAULT false,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to),
  CHECK (interval_miles IS NOT NULL OR interval_months IS NOT NULL)
);

CREATE UNIQUE INDEX uq_vehicle_maintenance_schedules_key
  ON public.vehicle_maintenance_schedules (
    coalesce(shop_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(make),
    lower(model),
    coalesce(year_from, 0),
    coalesce(year_to, 0),
    coalesce(lower(fuel_type), ''),
    coalesce(lower(engine), ''),
    service_code,
    is_severe_duty
  );

CREATE INDEX idx_vehicle_maintenance_schedules_ymm
  ON public.vehicle_maintenance_schedules (lower(make), lower(model), year_from, year_to);

-- 2. Public-Domain NHTSA ODI TSB Records (Zero Tenant PII)
CREATE TABLE public.nhtsa_tsb_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  tsb_id TEXT NOT NULL,
  nhtsa_id TEXT,
  document_id TEXT,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  model_year INTEGER CHECK (model_year IS NULL OR (model_year >= 1900 AND model_year <= 2100)),
  component TEXT,
  summary TEXT NOT NULL,
  issue_date TEXT,
  mfr_comm_type TEXT,
  source_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_nhtsa_tsb_records_natural_key
  ON public.nhtsa_tsb_records (
    lower(make),
    lower(model),
    coalesce(model_year, 0),
    tsb_id,
    coalesce(nhtsa_id, '')
  );

CREATE INDEX idx_nhtsa_tsb_records_ymm
  ON public.nhtsa_tsb_records (lower(make), lower(model), model_year);

CREATE INDEX idx_nhtsa_tsb_records_summary_trgm
  ON public.nhtsa_tsb_records USING GIN (summary gin_trgm_ops);

-- 3. Public-Domain NHTSA Recall Cache (Zero Tenant PII)
CREATE TABLE public.nhtsa_recall_records (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  model_year INTEGER NOT NULL CHECK (model_year >= 1900 AND model_year <= 2100),
  campaign_number TEXT NOT NULL,
  component TEXT NOT NULL,
  summary TEXT NOT NULL,
  consequence TEXT,
  remedy TEXT,
  report_received_date TEXT,
  park_it BOOLEAN NOT NULL DEFAULT false,
  park_outside BOOLEAN NOT NULL DEFAULT false,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_nhtsa_recall_records_ymm_campaign
  ON public.nhtsa_recall_records (lower(make), lower(model), model_year, campaign_number);

CREATE INDEX idx_nhtsa_recall_records_ymm
  ON public.nhtsa_recall_records (lower(make), lower(model), model_year);

-- 4. NHTSA ODI Sync Run Audit Trail
CREATE TABLE public.nhtsa_sync_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID REFERENCES shops(id) ON DELETE CASCADE,
  triggered_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  feed_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
  total_lines_read INTEGER NOT NULL DEFAULT 0 CHECK (total_lines_read >= 0),
  parsed_count INTEGER NOT NULL DEFAULT 0 CHECK (parsed_count >= 0),
  upserted_count INTEGER NOT NULL DEFAULT 0 CHECK (upserted_count >= 0),
  skipped_malformed_count INTEGER NOT NULL DEFAULT 0 CHECK (skipped_malformed_count >= 0),
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX idx_nhtsa_sync_runs_started
  ON public.nhtsa_sync_runs (started_at DESC);

-- 5. Partner-Gated Wholesaler Punchout Sessions (Strictly Tenant-Scoped)
CREATE TABLE public.wholesaler_punchout_sessions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL,
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('partstech', 'nexpart', 'worldpac')),
  mode TEXT NOT NULL DEFAULT 'LIVE' CHECK (mode IN ('LIVE', 'SANDBOX')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IMPORTED', 'EXPIRED', 'CANCELLED')),
  session_token TEXT NOT NULL,
  launch_url TEXT,
  callback_url TEXT,
  vin VARCHAR(17),
  year INTEGER,
  make TEXT,
  model TEXT,
  cart_items_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  imported_po_id UUID REFERENCES purchase_orders(id) ON DELETE SET NULL,
  idempotency_key TEXT,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  imported_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_wholesaler_punchout_sessions_shop_created
  ON public.wholesaler_punchout_sessions (shop_id, created_at DESC);

CREATE INDEX idx_wholesaler_punchout_sessions_shop_ro
  ON public.wholesaler_punchout_sessions (shop_id, ro_id)
  WHERE ro_id IS NOT NULL;
```

### 3.5 Mandatory `ENABLE + FORCE ROW LEVEL SECURITY` & `om_portal` Revocation

```sql
-- A. Global + Optional Shop Override Table: vehicle_maintenance_schedules
ALTER TABLE public.vehicle_maintenance_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_maintenance_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.vehicle_maintenance_schedules
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  );
CREATE POLICY tenant_isolation_insert ON public.vehicle_maintenance_schedules
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_update ON public.vehicle_maintenance_schedules
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_delete ON public.vehicle_maintenance_schedules
  FOR DELETE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vehicle_maintenance_schedules TO om_app;
REVOKE ALL ON public.vehicle_maintenance_schedules FROM om_portal;

-- B. Public-Domain NHTSA Catalog Tables: nhtsa_tsb_records & nhtsa_recall_records
DO $$
DECLARE
  tbl TEXT;
  public_catalog_tables TEXT[] := ARRAY['nhtsa_tsb_records', 'nhtsa_recall_records'];
BEGIN
  FOREACH tbl IN ARRAY public_catalog_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_select ON public.%I FOR SELECT TO om_app
        USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_insert ON public.%I FOR INSERT TO om_app
        WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format(
      $pol$CREATE POLICY tenant_auth_update ON public.%I FOR UPDATE TO om_app
        USING (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL)
        WITH CHECK (NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL);$pol$,
      tbl
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO om_app;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM om_portal;', tbl);
  END LOOP;
END
$$;

-- C. nhtsa_sync_runs (nullable shop_id for global worker runs; tenant-scoped writes for om_app)
ALTER TABLE public.nhtsa_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nhtsa_sync_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_auth_select ON public.nhtsa_sync_runs
  FOR SELECT TO om_app
  USING (
    NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL
    AND (shop_id IS NULL OR shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  );
CREATE POLICY tenant_isolation_insert ON public.nhtsa_sync_runs
  FOR INSERT TO om_app
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);
CREATE POLICY tenant_isolation_update ON public.nhtsa_sync_runs
  FOR UPDATE TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON public.nhtsa_sync_runs TO om_app;
REVOKE ALL ON public.nhtsa_sync_runs FROM om_portal;

-- D. Strictly Tenant-Scoped Table: wholesaler_punchout_sessions
ALTER TABLE public.wholesaler_punchout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wholesaler_punchout_sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.wholesaler_punchout_sessions
  FOR ALL TO om_app
  USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid)
  WITH CHECK (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.wholesaler_punchout_sessions TO om_app;
REVOKE ALL ON public.wholesaler_punchout_sessions FROM om_portal;
```
*(Note: `tests/rls/rls-penetration.test.ts` checks `relrowsecurity = true` and `relforcerowsecurity = true` on every `public` table, and `om_portal` fails closed with SQLSTATE `42501` on all 5 new tables!)*

### 3.6 Objective Data Modules & Seed Guardrail (`packages/db/src/data/` & `seed.ts`)
1. **`packages/db/src/data/us-vehicle-specs.ts` (`US_VEHICLE_SERVICE_SPECS` — 120+ trims):**
   - Array of `120+` curated North American vehicle trim/engine entries spanning popular cars, SUVs, crossovers, light-duty/HD pickups, minivans, and hybrids (Honda, Toyota, Ford, Chevrolet, GMC, Ram, Subaru, Nissan, Hyundai, Kia, Mazda, Volkswagen, BMW, Mercedes-Benz, Jeep, Dodge, Lexus, Acura, Audi, Buick, Cadillac).
   - Every row supplies objective facts only: `yearFrom`, `yearTo`, `make`, `model`, `engine`, `fuelType` (`Gasoline`, `Diesel`, `Hybrid`, `Plug-In Hybrid`, `Flex Fuel`), `oilViscosity`, `oilCapacityQuarts`, `oilFilterPart`, `drainPlugTorqueFtLb`, `lugNutTorqueFtLb`, `tirePsiFront`, `tirePsiRear`, `coolantSpec`, `transmissionFluidSpec` (e.g., `Honda HCF-2 CVT`, `Toyota ATF WS`, `Dexron VI / HP`, `Mercon LV / ULV`), `brakeFluidSpec` (e.g., `DOT 3`, `DOT 4 LV`), `sparkPlugGapIn`, `batteryBciGroup`, `notes`.
2. **`packages/db/src/data/maintenance-schedules.ts` (`US_MAINTENANCE_SCHEDULES` — 40+ intervals):**
   - Array of `40+` objective mileage/month maintenance intervals covering baseline universal North American intervals (`make: '*', model: '*'` or specific high-volume makes/models like `Honda Accord`, `Toyota 4Runner`, `Toyota Camry`, `Ford F-150`, `Chevrolet Silverado 1500/2500HD`, `GMC Yukon`, `Subaru Outback`, `Ram 1500`) across oil & filter (`5,000`/`7,500` mi), tire rotation (`5,000`/`7,500` mi), cabin & engine air filters (`15,000`/`30,000` mi), brake fluid flush (`30,000` mi / `24` mo), CVT/ATF fluid exchange (`30,000`/`60,000` mi), spark plugs (`60,000`/`100,000` mi), coolant service (`60,000`/`100,000` mi), transfer case & differential (`30,000`/`45,000` mi), diesel fuel filter (`15,000` mi), and hybrid inverter coolant/HV filter.
3. **`packages/db/src/data/nhtsa-tsb-sample.ts` (`NHTSA_ODI_TSB_SAMPLES` — 25+ public-domain TSBs):**
   - Array of `25+` real U.S. public-domain NHTSA ODI TSB metadata entries (`tsbId`, `nhtsaId`, `documentId`, `make`, `model`, `modelYear`, `component`, `summary`, `issueDate`, `mfrCommType`, `sourceUrl: 'https://static.nhtsa.gov/odi/ffdd/tsbs/TSBS_RECEIVED_2020-2024.txt'`) matching popular U.S. vehicles including the seeded demo vehicles (`2019 Honda Accord`, `2018 GMC Yukon`, `2021 Toyota 4Runner`, `2020 Subaru Outback`, `2020 Ford F-150`, `2019 Chevrolet Silverado 1500`, `2022 Chevrolet Silverado 2500HD`, `2018 Toyota Camry`, `2019 Ram 1500`, etc.).
4. **`seedObjectiveCatalogs(poolOrClient)` in `packages/db/src/seed.ts`:**
   - Idempotent batch/loop upserts (`ON CONFLICT ... DO UPDATE` on `vehicle_service_specs` populating `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type` via `COALESCE` without clobbering shop edits; `ON CONFLICT DO NOTHING` on `vehicle_maintenance_schedules` and `nhtsa_tsb_records`), exported from `packages/db/src/seed.ts` and `packages/db/src/index.ts`.
   - **Called inside `seedGenuineMotorsDemoExtras(pool, seed)`**, while **`seedTwoShops(pool)` remains 100% untouched** (`1` Shop A customer invariant in `tests/rls/rls-penetration.test.ts:80` preserved!).

---

## 4. Worker (`apps/worker`) & Adapters (`apps/adapters`)

### 4.1 Worker NHTSA TSB Sync (`apps/worker/src/jobs/nhtsa-tsb-sync.ts`)
1. **Strict `https://static.nhtsa.gov/` SSRF Allowlisting (`assertAllowedNhtsaFeedUrl`):**
   ```ts
   export function assertAllowedNhtsaFeedUrl(rawUrl: string): URL {
     let parsed: URL;
     try {
       parsed = new URL(rawUrl);
     } catch {
       throw new NhtsaSyncError('INVALID_FEED_URL', `Invalid NHTSA feed URL: ${rawUrl}`, 400);
     }
     if (
       parsed.protocol !== 'https:' ||
       parsed.hostname.toLowerCase() !== 'static.nhtsa.gov' ||
       (parsed.port !== '' && parsed.port !== '443') ||
       parsed.username !== '' ||
       parsed.password !== '' ||
       !parsed.pathname.startsWith('/odi/ffdd/')
     ) {
       throw new NhtsaSyncError(
         'INVALID_FEED_URL',
         'NHTSA feed URL must target https://static.nhtsa.gov/odi/ffdd/',
         400,
       );
     }
     return parsed;
   }
   ```
   - Mark `'INVALID_FEED_URL'` non-retryable in `isRetryableError` (`err.code === 'HTTP_CLIENT_ERROR' || err.code === 'INVALID_FEED_URL'`).
   - Pass `redirect: 'manual'` in `fetchFn(feedUrl, { ... })`. If `response.status >= 300 && response.status < 400`, resolve `Location`, re-validate with `assertAllowedNhtsaFeedUrl` (max 2 redirects), and never follow redirects off `static.nhtsa.gov`.
2. **Fix Early-Break Stats (`parseNhtsaTsbStream`):**
   - Wrap the `for await` consumption in `try { ... } finally { options.onStats?.({ totalLinesRead, skippedMalformedCount }); }` so `maxRecords` breaks always report accurate `totalLinesRead` and `skippedMalformedCount`.
3. **Batch `ON CONFLICT` Persistence (`upsertNhtsaTsbBatch` & `syncNhtsaTsbsToDatabase`):**
   - Deduplicate `records` inside each batch (`batchSize = 250`) by `${r.make.toLowerCase()}|${r.model.toLowerCase()}|${r.modelYear ?? 0}|${r.tsbId}|${r.nhtsaId ?? ''}` in a `Map` before running a single `UNNEST` query:
     ```sql
     INSERT INTO public.nhtsa_tsb_records (
       tsb_id, nhtsa_id, document_id, make, model, model_year,
       component, summary, issue_date, mfr_comm_type, source_url
     )
     SELECT * FROM UNNEST(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int[],
       $7::text[], $8::text[], $9::text[], $10::text[], $11::text[]
     )
     ON CONFLICT (lower(make), lower(model), coalesce(model_year, 0), tsb_id, coalesce(nhtsa_id, ''))
     DO UPDATE SET
       document_id = COALESCE(EXCLUDED.document_id, nhtsa_tsb_records.document_id),
       component = COALESCE(EXCLUDED.component, nhtsa_tsb_records.component),
       summary = EXCLUDED.summary,
       issue_date = COALESCE(EXCLUDED.issue_date, nhtsa_tsb_records.issue_date),
       mfr_comm_type = COALESCE(EXCLUDED.mfr_comm_type, nhtsa_tsb_records.mfr_comm_type),
       source_url = EXCLUDED.source_url,
       updated_at = now()
     ```
   - `syncNhtsaTsbsToDatabase(poolOrClient, options)` inserts a `RUNNING` row in `nhtsa_sync_runs`, runs `syncNhtsaTsbs` with `onBatch`, and updates `nhtsa_sync_runs` to `'SUCCEEDED'` or `'FAILED'` with exact counts (`total_lines_read`, `parsed_count`, `upserted_count`, `skipped_malformed_count`).
   - Re-export `assertAllowedNhtsaFeedUrl`, `upsertNhtsaTsbBatch`, and `syncNhtsaTsbsToDatabase` from `apps/worker/src/index.ts`.

### 4.2 Wholesaler Adapter Credential Normalization (`apps/adapters/src/providers/parts.ts`)
Normalize `ShopVendorCreds.plaintextCredentials` aliases inside `PartsTechAdapter`, `NexpartAdapter`, and `WorldpacAdapter` while preserving `428 PARTNER_CREDENTIALS_REQUIRED` (`PartnerCredentialsRequiredError`) and `403 SCRAPING_FORBIDDEN` (`assertOfficialPartsApiOnly`):
- **`PartsTechAdapter`:** accepts `{ apiKey | api_key }` + `{ partnerKey | partner_key | account_number }` (or `process.env.PARTSTECH_PARTNER_KEY`).
- **`NexpartAdapter`:** accepts `{ partnerId | partner_id | seller_id }` (or `process.env.NEXPART_PARTNER_ID`) + `{ username }` + `{ password }`.
- **`WorldpacAdapter`:** accepts `{ apiToken | api_token | api_key | password }` + `{ accountNumber | account_number }`.

### 4.3 Commercial Labor-Guide Adapters (`apps/adapters/src/providers/labor-data.ts`, `server.ts`, `index.ts`)
Implement 3 partner-gated `KnowledgeAndLaborProvider` classes reusing `PartnerCredentialsRequiredError` (`428`) and `assertOfficialLaborApiOnly`:
1. **`MotorDaasAdapter` (`id = 'motor_daas'`):**
   - Base URL: `https://api.motor.com` (overridable in constructor).
   - Required creds: `apiKey` (`api_key`), `partnerId` (`partner_id` / `secret_key`).
   - `searchLaborTimes(q, ctx)` queries MOTOR Estimated Work Times endpoint and maps to `LaborGuideEntry` (`source: 'MOTOR_DAAS'`); `lookupDtc(code, ymm)` queries MOTOR DTC endpoint; `buildExternalDeepLinks` delegates to `buildExternalRepairLinks`.
2. **`AutodataAdapter` (`id = 'autodata'`):**
   - Base URL: `https://api.autodata-group.com`.
   - Required creds: `apiKey` (`api_key`) or `clientId` + `clientSecret` (`client_id`, `client_secret`).
   - `searchLaborTimes(q, ctx)` maps to `LaborGuideEntry` (`source: 'AUTODATA'`).
3. **`HaynesProAdapter` (`id = 'haynespro'`):**
   - Base URL: `https://api.haynespro.com`.
   - Required creds: `apiKey` (`api_key`), `distributorId` (`distributor_id` | `username`).
   - `searchLaborTimes(q, ctx)` maps to `LaborGuideEntry` (`source: 'HAYNESPRO'`).
4. **Expose via `apps/adapters/src/server.ts` & `index.ts`:**
   - Add `POST /v1/adapters/labor/:provider/search` and `POST /v1/adapters/labor/:provider/dtc` in `apps/adapters/src/server.ts`.
   - Export `* from './providers/labor-data.js'` in `apps/adapters/src/index.ts`.

---

## 5. Backend API Routes (`apps/api`)

Register `registerDataHubRoutes(app, ctx, options.nhtsaProvider)` and `registerWholesalerPunchoutRoutes(app, ctx)` in `apps/api/src/server.ts`.

### 5.1 `apps/api/src/routes/integrations.ts` & `settings.ts` & `vehicle-specs.ts`
1. **`integrations.ts`:**
   - Extend `INTEGRATION_PROVIDERS` to all 10 providers: `['twilio', 'stripe', 'partstech', 'worldpac', 'nexpart', 'carfax', 'smtp', 'motor_daas', 'autodata', 'haynespro']`.
   - Extend `PutIntegrationBodySchema` flat optional keys (`partner_key`, `partner_id`, `client_id`, `client_secret`, `distributor_id`, `api_token`, `seller_id`) and `buildMaskedPreview` for `motor_daas`, `autodata`, `haynespro`.
2. **`settings.ts`:**
   - Include `'motor_daas'`, `'autodata'`, `'haynespro'` (`category: 'LABOR_DATA'`, `mode: 'BYO_CREDENTIALS'`) and `'nhtsa-tsb-sync'` (`category: 'VEHICLE_DATA'`, `mode: 'BUILT_IN_FREE'`, `configured: true`) in `adapters` / `adapters_status`.
3. **`vehicle-specs.ts`:**
   - Extend `UpsertVehicleSpecBodySchema` and `POST /v1/vehicle-specs` SQL (`INSERT ... ON CONFLICT DO UPDATE`) to read/write `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type`.
   - Preserve the exact existing `GET /v1/vehicle-specs/lookup` response contract so all V1.8 tests pass unchanged.

### 5.2 `apps/api/src/routes/data-hub.ts`
All endpoints require `requireAuth` and run inside `runTenantTx` (`om_app` RLS enforced):

1. **`GET /v1/data-hub/dossier`**
   - Query: `ro_id?`, `vehicle_id?`, `year?`, `make?`, `model?`, `engine?`, `vin?`, `mileage?`, `q?`, `dtc?`.
   - If `ro_id` or `vehicle_id` is passed, resolves `year`, `make`, `model`, `engine`, `vin`, `odometer_last` from `repair_orders`/`vehicles` (404 if not found in active shop).
   - Loads matching `vehicle_service_specs` (same scoring logic as `vehicle-specs.ts` + new `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type`).
   - Loads `vehicle_maintenance_schedules` (`(lower(make) = lower($1) AND lower(model) = lower($2)) OR (make = '*' AND model = '*')`, filtered cleanly by resolved `fuel_type` via `(fuel_type IS NULL OR $fuelType::text IS NULL OR lower(fuel_type) = lower($fuelType))` and year/engine match, preferring shop overrides over global defaults) and evaluates with **`evaluateMaintenanceIntervals(mileage, schedules)`**.
   - Queries `nhtsa_tsb_records` using `(lower(make), lower(model), model_year)` B-tree + optional `q` `ILIKE` using `pg_trgm` GIN (`LIMIT 30`).
   - Queries `nhtsa_recall_records` for `(lower(make), lower(model), model_year)`:
     - If fresh (`max(fetched_at) >= now() - interval '24 hours'`), returns cached recalls (`recalls_cache_hit: true`, `recalls_degraded: false`).
     - If stale/empty, calls `nhtsaProvider.getSafetyAlerts(ymm)` outside/after quick read, upserts fresh recalls into `nhtsa_recall_records` (`ON CONFLICT (lower(make), lower(model), model_year, campaign_number) DO UPDATE`), or falls back gracefully to any cached rows (`recalls_degraded: true`) if live NHTSA times out/fails. Always returns **`vin_specific_recall_verified: false`**.
   - Loads matching `job_intel_playbooks`, matching `canned_jobs` + `canned_job_lines`, closed-RO historical labor percentiles (`percentile_cont(0.25/0.50/0.75)`), and `buildExternalRepairLinks`.

2. **`GET /v1/data-hub/specs` & `GET /v1/data-hub/tsbs`**
   - `GET /v1/data-hub/specs`: paginated/filtered search (`q`, `make`, `model`, `year`, `fuel_type`, `limit <= 150`) over `vehicle_service_specs` (`total` count + `items`).
   - `GET /v1/data-hub/tsbs`: search `nhtsa_tsb_records` (`make`, `model`, `year`, `component`, `q`, `limit <= 100`) + latest `nhtsa_sync_runs` row (`last_sync_run`).

3. **`POST /v1/data-hub/nhtsa/sync`** (`requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER'])`)
   - Parses `TriggerNhtsaSyncBodySchema` (`400 INVALID_FEED_URL` if `feed_url` is not `https://static.nhtsa.gov/odi/ffdd/...`).
   - Also explicitly invokes `assertAllowedNhtsaFeedUrl` inside the worker helper (`syncNhtsaTsbsToDatabase`).
   - Optionally refreshes `nhtsa_recall_records` for `(make, model, year)` when `sync_recalls: true`.
   - Appends `audit_logs` (`SYNC_NHTSA_DATA_HUB`) and returns `{ sync_run, recalls_refreshed }`.

4. **`GET /v1/data-hub/labor/search`**
   - Query: `year?`, `make?`, `model?`, `engine?`, `vin?`, `q` (required keyword), `provider?` (`motor_daas | autodata | haynespro`).
   - **Explicit commercial `provider` gate:** if `query.provider` is specified and active credentials do not exist in `shop_integrations` (or env), immediately throw **`428 PARTNER_CREDENTIALS_REQUIRED`**.
   - **Unified aggregation (`200 OK`):**
     1. Query closed-RO historical actuals (`tech_time_entries` `JOB_WORK` + `repair_orders` `READY_PICKUP/INVOICED/CLOSED`) using `percentile_cont(0.50)` (`HISTORICAL_P50`) and `percentile_cont(0.75)` (`HISTORICAL_P75`).
     2. Query `job_intel_playbooks` (`PLAYBOOK`) and `canned_jobs` (`CANNED_JOB`) matching `q` / YMM.
     3. For each commercial provider (`motor_daas`, `autodata`, `haynespro`): decrypt `shop_integrations` credentials; if active, call `MotorDaasAdapter` / `AutodataAdapter` / `HaynesProAdapter` `searchLaborTimes` (degrading gracefully on upstream timeout); if unconfigured, record `configured: false` in `provider_statuses` without failing built-in results.

### 5.3 `apps/api/src/routes/wholesaler-punchout.ts`
1. **`GET /v1/wholesaler/status`** (`requireAuth`):
   - Returns status of `'partstech'`, `'nexpart'`, `'worldpac'` (`configured`, `masked_preview`, `scraping_forbidden: true`, `sandbox_available: true`) + recent 20 `wholesaler_punchout_sessions`.
2. **`POST /v1/wholesaler/punchout/sessions`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'PARTS_MANAGER', 'SERVICE_ADVISOR'])`):
   - Parses `CreateWholesalerPunchoutBodySchema`.
   - If `body.ro_id` provided, verifies RO exists in shop (`404 RO_NOT_FOUND`) and resolves `vin`/`year`/`make`/`model` if omitted.
   - If **`mode === 'LIVE'`**:
     - Decrypts `shop_integrations` for `body.provider` (plus env fallback) and normalizes keys.
     - If missing required keys, throws **`428 PARTNER_CREDENTIALS_REQUIRED`** with `{ provider: body.provider, missing_fields, scraping_forbidden: true, sandbox_available: true }`.
     - For `partstech`/`nexpart`, calls `createPunchoutSession`; for `worldpac`, calls `searchCatalog` or issues direct OMS session token. Persists `wholesaler_punchout_sessions` (`mode = 'LIVE'`, `status = 'OPEN'`), logs `audit_logs`, returns `201` `{ session }`.
   - If **`mode === 'SANDBOX'`**:
     - Inserts `wholesaler_punchout_sessions` (`mode = 'SANDBOX'`, `status = 'OPEN'`, deterministic `session_token`, curated `DEBRAND_CLEAN` vehicle-aware sample `cart_items_jsonb` containing parts with `unit_cost_cents` AND `core_cost_cents > 0` so core exclusion is immediately testable), logs `audit_logs`, returns `201` `{ session, sandbox_warning: 'SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER' }`.
3. **`POST /v1/wholesaler/punchout/sessions/:id/import`** (`requireAuth`, `requireRoles(session, ['OWNER', 'MANAGER', 'PARTS_MANAGER', 'SERVICE_ADVISOR'])`):
   - **Mandatory `Idempotency-Key`:** checks `request.headers['idempotency-key']` or `body.idempotency_key` (`400 IDEMPOTENCY_KEY_REQUIRED`).
   - Acquires `pg_advisory_xact_lock(hashtext('whs:' || session.shopId || ':' || idempotencyKey))`.
   - Checks `idempotency_keys` (`scope = 'WHOLESALER_CART_IMPORT'`):
     - Hash mismatch $\to$ `409 IDEMPOTENCY_KEY_REUSED`.
     - Hash match $\to$ returns `200` with `{ ...storedPayload, idempotent_replay: true }`.
   - Locks `wholesaler_punchout_sessions` (`FOR UPDATE`, `404` if missing):
     - **Single-Import Guard:** if `punchout.status === 'IMPORTED'`, reject with **`409 PUNCHOUT_ALREADY_IMPORTED`** (so a different `Idempotency-Key` can never double-import a session into duplicate POs or RO line items).
     - If `punchout.status === 'CANCELLED' || punchout.status === 'EXPIRED'`, reject with **`422 PUNCHOUT_SESSION_CLOSED`**.
   - Loads `loadShopPricingContext(client, session.shopId)`.
   - If target `ro_id` (and `job_id`) is supplied:
     - Locks `repair_orders` (`FOR UPDATE`, `404 RO_NOT_FOUND`) and verifies `lane_status NOT IN ('INVOICED', 'CLOSED', 'VOIDED')` (`422 RO_LOCKED`), verifies `job_id` belongs to `ro_id` (`404 JOB_NOT_FOUND`), and calls `loadCustomerAndVehiclePricing(client, ro.customer_id, ro.vehicle_id)`.
     - Computes each imported `PART` line strictly via **`resolveNewLineItemFinancials(...)`** (`pricingCtx`, `customerPartsMatrix`, `unitCostCents: item.unit_cost_cents`, `corePriceCents: 0` on `lineSubtotalCents` while persisting `core_cost_cents` & `core_price_cents = item.core_cost_cents` pass-through so **`calculatePartSellPrice` never marks up core charges** and `is_taxable` obeys `pricingCtx.taxProfile.partsTaxable` + `customerTaxExempt`).
     - Inserts `PART` `line_items`, increments `repair_orders.version = version + 1, updated_at = now()`, and publishes **`ro.updated`** SSE event after commit.
   - When `ro_id` is omitted (stock/shop-counter PO import without RO line items), calculates preview retail sell price per line strictly via `BigInt` `calculatePartSellPrice(BigInt(item.unit_cost_cents), pricingCtx.defaultPartsMatrix)` (zero core markup).
   - Resolves shop `vendors` row (`body.vendor_id`, or `adapter_type = upper(punchout.provider)`, or creates a shop vendor row for `PartsTech`/`Nexpart`/`Worldpac` if none exists), optional `supplier_branch_id`, computes `partsSubtotalCents = calculatePoPartsSubtotalCents(...)` and `estimatedFeeCents = calculateMarketplaceFeeCents({ partsSubtotalCents, commissionBps })`, generates explicit `po_number` (`WHS-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 6).toUpperCase()}`) and unique `purchase_orders.idempotency_key` (`whs:${idempotencyKey}`), inserts `purchase_orders` (`po_source: upper(punchout.provider)`, `is_sandbox: punchout.mode === 'SANDBOX'`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`) + `po_lines` (cross-linking `line_items.po_line_id`), updates `wholesaler_punchout_sessions` (`status = 'IMPORTED'`, `imported_po_id`, `idempotency_key: idempotencyKey`, `cart_items_jsonb`, `imported_at = now()`), writes `audit_logs`, persists `idempotency_keys` (`scope = 'WHOLESALER_CART_IMPORT'`), publishes `po.submitted`, and returns `201`.
4. **`GET /v1/wholesaler/commissions`** (`requireAuth`):
   - Queries `purchase_orders` (`WHERE po_source IN ('MARKETPLACE', 'PARTSTECH', 'NEXPART', 'WORLDPAC') AND status <> 'CANCELLED'`) joined with `vendors`, `supplier_branches`, and `po_lines` aggregates (`parts_subtotal_cents`, `core_total_cents`), returning per-PO rows + `BigInt`-summed `summary` (`live_parts_spend_cents`, `live_estimated_fee_cents`, `sandbox_parts_spend_cents`, `sandbox_estimated_fee_cents`, `total_po_count`).

---

## 6. Frontend UI Routes & `DEBRAND_CLEAN` Standards (`apps/web`)

### 6.1 Navigation & Shared Component Updates
1. **`apps/web/src/components/counter/CounterShell.tsx`:**
   - Under **Daily Desk**, add **`Data Hub`** (`/counter/data-hub`, icon `Database`, `data-testid="nav-data-hub"`).
   - Update `sectionLabel`: `pathname.startsWith('/counter/data-hub')` $\to$ `'Automotive Data Hub'`.
2. **`apps/web/src/components/counter/VehicleQuickSpecsCard.tsx`:**
   - Render `transmission_fluid_spec` (`Transmission Fluid`), `brake_fluid_spec` (`Brake Fluid`), and `fuel_type` (`Fuel Type`) copyable metric chips alongside existing chips.
   - Add `Transmission Fluid Spec`, `Brake Fluid Spec`, and `Fuel Type` inputs to the `Save Objective Vehicle Service Specs` modal and submit them via `vehicleSpecsApi.upsert`.
3. **`apps/web/src/app/(counter)/counter/settings/page.tsx`:**
   - Update `BYO_PROVIDER_SPECS`:
     - Add `partner_key` field to `partstech`, `partner_id` to `nexpart`, and `api_token` to `worldpac`.
     - Add **`motor_daas`** (`MOTOR DaaS`), **`autodata`** (`Autodata Repair Times`), and **`haynespro`** (`HaynesPro WebService`) under `Labor & Repair Data` with `428`-gated BYO credential inputs.

### 6.2 Dedicated V1.12 Screens (`Z52` & `Z53`)
1. **`Z52`: `apps/web/src/app/(counter)/counter/data-hub/page.tsx` (`/counter/data-hub`):**
   - Root container `data-testid="z52-automotive-data-hub"` (`flex flex-col gap-4 min-w-0 overflow-x-clip`).
   - **IP Firewall Notice Banner:** Explains objective mechanical specs (`17 U.S.C. § 102(b)`), public-domain NHTSA ODI safety/TSB metadata (`17 U.S.C. § 105`), and BYO commercial labor guides (`428` gated; zero bundled OEM manuals).
   - **Vehicle Selector & Lookup Bar:** Pick an active shop vehicle/RO or enter `Year / Make / Model / Engine / Current Mileage` + `Keyword` (`data-testid="datahub-search-form"`).
   - **4-Section Responsive Dossier Grid:**
     1. **Objective Fluid, Torque & Tire Specs (`data-testid="datahub-specs-panel"`):** Displays all specs incl. `transmission_fluid_spec`, `brake_fluid_spec`, `fuel_type` + searchable 120+ trim catalog browser (`GET /v1/data-hub/specs`).
     2. **Mileage Maintenance Intervals (`data-testid="datahub-maintenance-panel"`):** Live odometer input evaluating `DUE_NOW` (`urgent` badge), `UPCOMING` (`monitor` badge), and `OK` (`pass` badge) intervals.
     3. **NHTSA Public-Domain Recalls & Bulk ODI TSBs (`data-testid="datahub-nhtsa-panel"`):** Shows `vin_specific_recall_verified: false` NHTSA recall verification reminder + cached recalls + searchable ODI TSB list + **`Sync NHTSA ODI TSBs`** button (`POST /v1/data-hub/nhtsa/sync`) with last sync run stats.
     4. **Unified Labor Guide & Shop Actuals (`data-testid="datahub-labor-panel"`):** Keyword search (`GET /v1/data-hub/labor/search`) showing commercial adapter status cards (`MOTOR DaaS`, `Autodata`, `HaynesPro` — `Connected` or `BYO Subscription Required` link to `/counter/settings?tab=byo_integrations`) paired side-by-side with `Shop Actual P50 / P75`, `Playbooks`, and `Canned Jobs`.
2. **`Z53`: `apps/web/src/app/(counter)/counter/parts/page.tsx` + `WholesalerPunchoutPanel.tsx` + `CommissionLedgerCard.tsx` (`/counter/parts`):**
   - Add two tabs in `/counter/parts` (`parts-tab-punchout` `Wholesaler Punchout` and `parts-tab-commissions` `Commission Ledger`):
   - **Wholesaler Punchout (`data-testid="z53-wholesaler-punchout"`):**
     - Provider cards for `PartsTech`, `WHI Nexpart`, and `Worldpac speedDIAL` showing `LIVE` status (`Connected` vs `Partner Keys Required` $\to$ `/counter/settings?tab=byo_integrations`).
     - **`Launch Live Punchout`** button (triggers `POST /v1/wholesaler/punchout/sessions` with `mode: 'LIVE'`, displaying clean `428 PARTNER_CREDENTIALS_REQUIRED` guidance banner when unconfigured; any returned `launch_url` is strictly validated in the browser to `http:` / `https:` only via `new URL(...)` before rendering or opening) + clearly separated **`Launch Sandbox Preview`** opt-in button (`mode: 'SANDBOX'`).
     - Active Cart Review & Import Drawer displaying high-contrast **`SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER`** badge whenever `mode === 'SANDBOX'`, cost vs core vs `Parts Matrix Sell Price` preview (explicitly showing `Core Pass-Through: No Markup`), optional RO/Job selector, and **`Import Cart & Create PO`** button (`Idempotency-Key` `WHOLESALER_CART_IMPORT`).
   - **Commission & Rebate Ledger (`data-testid="z53-commission-ledger"`):**
     - `tabular-nums` summary KPI strip (`Live Attributable Spend`, `Live Est. Rebate/Fee`, `Sandbox Preview Spend`, `Attributed PO Count`) + PO ledger table with `po_source` and `SANDBOX` badges.

---

## 7. Disjoint Stage 2 Ownership Map & Stage 3 / Gate 2 Criteria

### 7.1 Disjoint Stage 2 File Ownership Matrix
Every Stage 2 worker edits an **exclusively owned** file set with zero overlap:

| Stage 2 Worker | Exclusive Write Scope | Must NOT Touch |
| :--- | :--- | :--- |
| **`contracts-builder`** | `packages/contracts/src/{enums.ts,adapters.ts,data-hub.ts,index.ts}`, `packages/contracts/tests/*.test.ts` | `packages/db/**`, `packages/finance/**`, `apps/**` |
| **`db-seed-builder`** | `packages/db/migrations/0012_automotive_data_hub.sql`, `packages/db/src/{schema.ts,seed.ts}`, `packages/db/src/data/{us-vehicle-specs.ts,maintenance-schedules.ts,nhtsa-tsb-sample.ts}`, `packages/db/src/client.test.ts` | `packages/contracts/**`, `packages/finance/**`, `apps/**` |
| **`worker-adapters-builder`** | `apps/worker/src/{index.ts,jobs/nhtsa-tsb-sync.ts}`, `apps/worker/tests/*.test.ts`, `apps/adapters/src/{index.ts,server.ts,providers/{parts.ts,labor-data.ts}}`, `apps/adapters/tests/*.test.ts` | `packages/db/**`, `packages/contracts/**`, `apps/api/**`, `apps/web/**` |
| **`api-datahub-builder`** | `apps/api/src/server.ts`, `apps/api/src/routes/{data-hub.ts,wholesaler-punchout.ts,integrations.ts,vehicle-specs.ts,settings.ts}`, `apps/api/tests/v112.test.ts` | `packages/db/**`, `packages/contracts/**`, `apps/worker/**`, `apps/adapters/**`, `apps/web/**` |
| **`datahub-ui-builder`** | `apps/web/src/lib/api-client.ts`, `apps/web/src/components/counter/{CounterShell.tsx,VehicleQuickSpecsCard.tsx}`, `apps/web/src/app/(counter)/counter/data-hub/page.tsx` | `apps/api/**`, `packages/**`, `apps/web/src/app/(counter)/counter/{parts,settings}/**`, `apps/web/src/lib/wholesaler-api.ts` |
| **`wholesaler-ui-builder`** | `apps/web/src/lib/wholesaler-api.ts`, `apps/web/src/components/counter/{WholesalerPunchoutPanel.tsx,CommissionLedgerCard.tsx}`, `apps/web/src/app/(counter)/counter/{parts,settings}/page.tsx` | `apps/api/**`, `packages/**`, `apps/web/src/lib/api-client.ts`, `CounterShell.tsx`, `VehicleQuickSpecsCard.tsx`, `data-hub/**` |
| **`qa-security-verifier`** | `tests/e2e/stage14-v112.spec.ts`, `tests/rls/rls-penetration.test.ts` *(if extending 0012 RLS assertions)* | Production source files |

*(Note: `wholesaler-ui-builder` uses `apps/web/src/lib/wholesaler-api.ts` + imports `ShopIntegrationProvider` directly from `@openmechanic/contracts`, leaving `apps/web/src/lib/api-client.ts` exclusively to `datahub-ui-builder` for zero merge conflicts.)*

### 7.2 Stage 3 & Gate 2 Verification Acceptance Criteria
1. **Database, Catalog Seed & RLS Verification (`packages/db`, `tests/rls/rls-penetration.test.ts`, `apps/api/tests/v112.test.ts`):**
   - Migration `0012_automotive_data_hub.sql` preserves all **8** `idempotency_keys.scope` values and all **10** `shop_integrations.provider` values.
   - All 5 new tables (`vehicle_maintenance_schedules`, `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, `wholesaler_punchout_sessions`) pass `ENABLE + FORCE ROW LEVEL SECURITY` checks and deny `om_portal` with SQLSTATE `42501`.
   - `seedTwoShops()` stays 100% untouched (`customers.rows.length === 1` on Shop A in `rls-penetration.test.ts:80`).
   - `seedObjectiveCatalogs()` is idempotent and seeds **120+ US vehicle trims**, **40+ maintenance intervals**, and **25+ NHTSA ODI TSBs**.
2. **Contracts, Worker SSRF & Adapter Tests (`packages/contracts`, `apps/worker`, `apps/adapters`):**
   - `evaluateMaintenanceIntervals` deterministically classifies `DUE_NOW`, `UPCOMING`, and `OK` across edge-case mileages and sorts consistently.
   - `assertAllowedNhtsaFeedUrl` rejects `http://`, `https://static.nhtsa.gov.evil.com/`, `http://169.254.169.254/`, and non-`/odi/ffdd/` paths with `INVALID_FEED_URL`, and `parseNhtsaTsbStream` reports accurate `totalLinesRead` even on `maxRecords` early break.
   - `MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter`, and normalized `PartsTech`/`Nexpart`/`Worldpac` adapters enforce `428 PARTNER_CREDENTIALS_REQUIRED` when keys are missing and `403 SCRAPING_FORBIDDEN` against forbidden domains.
3. **API Integration Tests (`apps/api/tests/v112.test.ts`):**
   - `SafeHttpUrlSchema` rejects `javascript:`, `file:`, `data:`, embedded-credential URLs, and `169.254.169.254` / `0.0.0.0` SSRF hosts on `callback_url`.
   - `GET /v1/data-hub/dossier` returns extended `vehicle_service_specs`, `fuel_type`-aware evaluated maintenance intervals, cached NHTSA recalls (`vin_specific_recall_verified: false`) with offline fallback, ODI TSBs, playbooks, canned jobs, and historical labor times.
   - `POST /v1/data-hub/nhtsa/sync` rejects SSRF URLs (`400 INVALID_FEED_URL`) and persists TSBs + `nhtsa_sync_runs` for valid `https://static.nhtsa.gov/odi/ffdd/...` feeds.
   - `GET /v1/data-hub/labor/search` returns `428 PARTNER_CREDENTIALS_REQUIRED` when an unconfigured commercial provider is requested directly, and returns unified built-in + configured commercial labor entries when aggregated.
   - `POST /v1/wholesaler/punchout/sessions` returns `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without keys and creates clearly-badged `SANDBOX` sessions when opted in.
   - `POST /v1/wholesaler/punchout/sessions/:id/import` enforces `WHOLESALER_CART_IMPORT` idempotency (`409 IDEMPOTENCY_KEY_REUSED` on mismatch, `200 idempotent_replay: true` on replay), **`409 PUNCHOUT_ALREADY_IMPORTED`** on second import with a new key, `resolveNewLineItemFinancials` taxability + `BigInt` `calculatePartSellPrice` with **core charges excluded from markup**, `repair_orders.version` increment + `ro.updated` SSE event, linked PO (`po_number`, `po_source`, `is_sandbox`), and `calculateMarketplaceFeeCents` reflected in `GET /v1/wholesaler/commissions`.
4. **Stage 3 E2E, Full 13-Spec Regression, Accessibility & Hygiene (`tests/e2e/stage14-v112.spec.ts`):**
   - Playwright E2E verifies `Z52` (`/counter/data-hub`), `Z53` (`/counter/parts` punchout `428` LIVE vs `SANDBOX` import + commission ledger), `VehicleQuickSpecsCard` new fluid/fuel fields, and `/counter/settings` commercial labor/parts integration cards.
   - Full **13-spec Playwright regression** (`stage3`–`stage14`), `0` `axe-core` `color-contrast` violations, and `0px` horizontal overflow across `1440px`, `720px`, and `344px` in both `daylight` and `underlift` themes.
   - `pnpm typecheck`, `pnpm build`, full `pnpm test` across all workspace packages, and `DEBRAND_CLEAN` (`rg -rn -i "genuine" apps/web/src apps/api/src apps/worker/src apps/adapters/src packages/contracts/src packages/db/src/data`) pass with zero violations.
