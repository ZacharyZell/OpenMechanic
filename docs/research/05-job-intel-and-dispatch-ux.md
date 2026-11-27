# OpenMechanic V1.7 Research: Legal Job Intelligence & Glanceable Dispatch Status UX

**Owner:** `tech-intel-researcher`  
**Stage:** V1.7 Stage 1 Research Deliverable (for `@strategic-architect`)  
**Scope:**
1. **Pillar 1 — Legal, High-Value Job Bidding & Mechanic Diagnostic Intelligence:** Surfacing likely problems, common root causes, pre-bid gotchas (seized bolts, single-use TTY stretch hardware, ADAS calibration triggers), companion parts, and data-driven labor time during estimating and inspection—without infringing copyrighted OEM repair manuals (ALLDATA / Mitchell 1 ProDemand / factory PDFs).
2. **Pillar 2 — Color-Coded Shop Status UX & WCAG 2.2 SC 1.4.1 / 1.4.3 / 1.4.11 Compliance:** Synthesizing leading shop dispatch patterns (Shop-Ware, Tekmetric, Shopmonkey) into a 1-second-glanceable 4-state visual system (**To Start**, **Waiting on Parts + ETA/Late Alerts**, **In Progress**, **Finished / Ready**) verified `>= 4.5:1` across Daylight Light and Under-Lift Dark themes.

---

## Executive Summary

Independent repair shops lose margin and bay throughput in two places every day:
1. **Under-bid estimates and mid-job surprises:** A service advisor quotes 1.8 hours for a control arm or water pump, only to discover halfway through teardown that the vehicle has a known NHTSA TSB, a rusted subframe bolt, single-use torque-to-yield (TTY) stretch hardware, an o-ring kit not included with the primary part, or a mandatory post-alignment ADAS radar/camera calibration.
2. **Dispatch board blindness:** Service advisors and owners scanning a 15–30 vehicle dispatch board need under **1 second** to separate vehicles waiting to start, vehicles stalled on parts (especially **overdue vendor deliveries**), vehicles actively being wrenched, and finished vehicles ready for customer pickup—both at the bright front counter (`Daylight`) and under a dark lift (`Under-Lift`).

OpenMechanic V1.7 solves both problems legally and deterministically:
- **Zero-copyright-risk Job Intelligence:** Combines (a) U.S. public-domain **NHTSA ODI** recalls, complaints, and TSB summaries (`api.nhtsa.gov` + `static.nhtsa.gov`), (b) **SAE J2012** 5-character OBD-II DTC pattern matching tied to `inspection_dtcs`, (c) structured **shop-authored and CC-BY-SA 4.0 community playbooks** (`job_intel_playbooks`), and (d) **median/IQR historical labor-time learning** directly from the shop's own `tech_time_entries` (`JOB_WORK` clocked minutes vs. billed flat-rate hours).
- **Tri-Modal 4-State Dispatch UX:** Maps OpenMechanic's 7 active RO lanes (`INTAKE`..`READY_PICKUP`) plus real-time `purchase_orders` delivery SLAs onto 4 high-contrast macro-statuses using **4px color rails + subtle tinted card surfaces + distinct Lucide icons + explicit text labels**, achieving **6.81:1 to 12.30:1** text contrast and **4.79:1 to 11.67:1** rail/border contrast across both themes.

---

## Pillar 1: Legal, High-Value Job Bidding & Mechanic Diagnostic Intelligence

### 1.1 Copyright & Licensing Guardrails (Why This Approach Is Legally Clean)

Commercial repair databases (ALLDATA, Mitchell 1 ProDemand, Identifix Direct-Hit) differ sharply in how they handle OEM intellectual property:
- **Fact vs. Expression Dichotomy (17 U.S.C. § 102(b)):** Under U.S. copyright law, copyright protects original *expression* (OEM prose, factory illustrations, wiring-diagram artwork, PDF layouts) and **never** protects underlying mechanical *facts, procedures, systems, or measurements* (e.g., bolt sizes, fluid capacities, torque values, pinout voltages, diagnostic logic, or empirical labor-time measurements) ([17 U.S.C. § 102](https://www.law.cornell.edu/uscode/text/17/102)).
- **Federal Government Public Domain (17 U.S.C. § 105):** Works prepared by U.S. government agencies—including NHTSA ODI datasets, recall/complaint compilations, and DOT Open Data feeds—are in the **public domain** inside the United States ([17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105); [NHTSA Datasets & APIs](https://www.nhtsa.gov/nhtsa-datasets-and-apis)).
  - **Critical boundary:** While NHTSA's structured metadata, complaint narratives, and ODI TSB summaries are public domain, full-text OEM service bulletin PDFs attached to NHTSA Manufacturer Communications may still carry automaker copyright ([49 CFR Part 579.5](https://www.ecfr.gov/current/title-49/subtitle-B/chapter-V/part-579/subpart-A/section-579.5)). Therefore, OpenMechanic **must only ingest and display NHTSA ODI structured fields and summaries**, never redistribute or mirror full-text OEM PDFs. (Shop-owned PDFs uploaded privately by the shop remain isolated per-tenant in `shop_fsm_documents` and are never shared across tenants.)
- **Community Playbook Licensing (`CC-BY-SA 4.0` vs. `CC-BY-NC-SA`):** Community repair ecosystems such as iFixit famously use **CC-BY-NC-SA** (NonCommercial), which blocks commercial SaaS redistribution without a separate commercial license ([iFixit Licensing](https://www.ifixit.com/Info/Licensing); [Creative Commons CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)). By contrast, **CC-BY-SA 4.0** permits commercial SaaS distribution with attribution and ShareAlike ([Creative Commons CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). OpenMechanic should tag every playbook row with an explicit `source_type` (`SHOP_AUTHORED`, `COMMUNITY_CC_BY_SA`, `NHTSA_DERIVED`, `HISTORICAL_LEARNED`) and enforce a clear UI guardrail: *enter original field observations and factual checklists; do not paste copyrighted OEM manual text or diagrams.*

| Intelligence Source | Legal Basis | What OpenMechanic Can Surface Safely | Strictly Prohibited |
| :--- | :--- | :--- | :--- |
| **NHTSA vPIC, Recalls, Complaints & ODI TSB Summaries** | U.S. Gov Public Domain (17 U.S.C. § 105) | VIN decode specs, YMM recalls, `ParkIt`/`ParkOutSide` flags, ODI complaint counts & component clusters, TSB bulletin numbers + ODI summaries | Bulk scraping/mirroring full-text OEM-authored PDF attachments |
| **SAE J2012 DTC Pattern Rules** | Standardized OBD-II taxonomy (SAE J2012 / ISO 15031-6) | Generic `P0/P2/C0/B0/U0` system/subsystem classification + generic fault meanings + shop playbook links | Redistributing OEM-proprietary `P1/C1/B1/U1` manual diagnostic flowcharts verbatim |
| **Shop-Authored & CC-BY-SA 4.0 Playbooks** | Shop ownership / CC-BY-SA 4.0 | Likely causes, pre-bid gotchas, TTY bolts, companion parts, shop-written verification steps | Copying prose, photos, or wiring diagrams from ALLDATA, Mitchell 1, or factory PDFs |
| **Shop Historical Labor (`tech_time_entries`)** | First-party shop operational telemetry | Shop-specific median actual hours, IQR range (`P25–P75`), variance vs. billed hours | Scraping or redistributing third-party copyrighted labor-time books (MOTOR/Mitchell/ALLDATA) |

---

### 1.2 NHTSA ODI Public Endpoints & Bulk Datasets

OpenMechanic already ships `NhtsaVehicleProvider` (`packages/contracts/src/nhtsa.ts`) calling `vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues` and `api.nhtsa.gov/recalls/recallsByVehicle`, plus `apps/worker/src/jobs/nhtsa-tsb-sync.ts` ingesting `TSBS_RECEIVED_2020-2024.txt`. To power **Job Bidding Intelligence**, V1.7 should add **ODI Complaints** and **Manufacturer Communications** aggregation:

1. **Live REST Endpoints (`api.nhtsa.gov`, no API key required; [NHTSA Datasets & APIs](https://www.nhtsa.gov/nhtsa-datasets-and-apis)):**
   - **Recalls by YMM:** `https://api.nhtsa.gov/recalls/recallsByVehicle?make={make}&model={model}&modelYear={year}` (already integrated; includes `NHTSACampaignNumber`, `Component`, `Summary`, `Consequence`, `Remedy`, `ParkIt`, `ParkOutSide`).
   - **Complaints by YMM:** `https://api.nhtsa.gov/complaints/complaintsByVehicle?make={make}&model={model}&modelYear={year}` — returns ODI owner complaint records (`odiNumber`, `components`, `summary`, `crash`, `fire`, `numberOfInjuries`, `numberOfDeaths`, `dateComplaintFiled`). Aggregating complaints by `components` (e.g., *"SERVICE BRAKES: 47 complaints"*, *"ENGINE AND ENGINE COOLING: 31 complaints"*) gives service advisors instant **likely-problem signals** during intake and estimating.
   - **Manufacturer Communications / DOT Open Data:** Socrata API on DOT Open Data (`https://data.transportation.gov/d/3pds-7tk9` and TSBS dataset `https://data.transportation.gov/d/hczg-qbhf`) ([DOT Open Data TSBS](https://data.transportation.gov/d/hczg-qbhf)).
2. **Bulk ODI Flat Files (`https://static.nhtsa.gov/odi/ffdd/`) for Worker Sync:**
   - **Complaints:** `https://static.nhtsa.gov/odi/ffdd/cmpl/FLAT_CMPL.zip` (schema `CMPL.txt`: `CMPLID`, `ODINO`, `MFR_NAME`, `MAKETXT`, `MODELTXT`, `YEARTXT`, `CRASH`, `FIRE`, `INJURED`, `DEATHS`, `COMPDESC`, `CDESCR`) ([NHTSA ODI Flat Files](https://www.nhtsa.gov/nhtsa-datasets-and-apis)).
   - **Recalls:** `https://static.nhtsa.gov/odi/ffdd/rcl/FLAT_RCL_POST_2010.zip`.
   - **TSBs:** `https://static.nhtsa.gov/odi/ffdd/tsbs/FLAT_TSBS.zip` / `TSBS_RECEIVED_2020-2024.txt` (already supported in `apps/worker/src/jobs/nhtsa-tsb-sync.ts`).
   - **Implementation note:** ODI flat files are tab- or pipe-delimited and narrative columns can contain quotes/newlines; continue using defensive streaming/timeout guards (`2.5s` `AbortController` on live API calls) and cache aggregated YMM component counts locally so `/v1/job-intel/lookup` stays sub-50ms even when offline.

---

### 1.3 SAE J2012 OBD-II DTC Pattern Matching

OpenMechanic's V1.5 `inspection_dtcs` table (`packages/db/migrations/0006_dvi_measurements_and_dtcs.sql`) already enforces `code ~ '^[PBCU][0-9A-F]{4}$'` and maps `system` (`POWERTRAIN`, `BODY`, `CHASSIS`, `NETWORK`). Under **SAE J2012 / ISO 15031-6** ([SAE J2012](https://www.sae.org/standards/content/j2012_201612/)):
- **Position 1 (System):** `P` = Powertrain, `C` = Chassis, `B` = Body, `U` = Network/CAN.
- **Position 2 (Standardization):** `0` and `2` (for `P2xxx`) = SAE/ISO **generic** standardized codes uniform across makes; `1` and `3` = **manufacturer-specific** codes (`P1xxx`, `P3xxx`, `C1xxx`, `B1xxx`, `U1xxx`) whose meaning depends on `make` (and often model/year).
- **Position 3 (Subsystem):** e.g., within `P0xxx`: `1`/`2` = Fuel & Air Metering, `3` = Ignition / Misfire (`P0300–P0308`), `4` = Auxiliary Emissions / EVAP (`P0420`, `P0440–P0456`), `5` = Speed / Idle Control, `6` = Computer / Output Circuits, `7`/`8`/`9` = Transmission.
- **Positions 4–5:** Specific circuit/range/performance fault.

**Job Intel Matching Strategy:**
1. **Exact DTC + YMM match (highest confidence):** e.g. `2018 Ford F-150` + `P0456` (small EVAP leak) -> surfaces shop/community playbook for purge valve vs. capless fuel filler neck cleaning.
2. **DTC Prefix / Family Fallback (`P030%` / `P042%` / `U01%`):** Matches subsystem families when an exact YMM+code playbook doesn't exist yet (e.g., `P030x` -> coil/plug/compression/injector test tree + companion spark-plug/boot parts; `U01xx` -> battery/ground/CAN bus voltage-drop pre-check before quoting a module).
3. **Generic vs. OEM-Specific Flag:** When Position 2 is `1` or `3`, require `make` match in `job_intel_playbooks` so a Ford `P1450` rule never falsely fires on a Honda.

---

### 1.4 Pre-Bid Gotchas, Companion Parts & Calibration Triggers

During estimating, the highest-ROI intelligence is **preventing hidden labor and missing-part stalls** before the customer signs an estimate (especially under strict BAR revision-locking rules where any post-auth price increase requires a new revision and re-authorization):

| Gotcha Category | Real-World Failure Mode | Pre-Bid Advisor Alert & Companion Part Pattern |
| :--- | :--- | :--- |
| **Torque-to-Yield (TTY) / Single-Use Stretch Hardware** | Aluminum-engine head bolts, subframe bolts, axle nuts, flywheel bolts, and strut pinch bolts permanently deform past yield ([Wikipedia: Torque-to-yield](https://en.wikipedia.org/wiki/Torque-to-yield_fastener)). Reusing risks shear or loss of clamp load. | Flag `"SINGLE-USE TTY HARDWARE REQUIRED"` in `pre_bid_gotchas` and attach bolt/nut kit to `companion_parts_jsonb` so advisor bids them upfront. |
| **Rust-Belt / Seized Fastener Risk** | Rear camber/toe eccentric bolts, exhaust manifold studs, hub-bearing bolts, and pinch bolts on northern/high-mileage vehicles routinely seize and require torch/extraction time. | Flag `"HIGH SEIZE RISK (>7 yrs / Rust Belt)"` with suggested `+0.5h–1.0h` contingency or teardown authorization note before locking estimate. |
| **Mandatory Companion Seals & Fluids** | Water pump without thermostat/o-rings/coolant; turbo/fuel-rail R&I without crush washers; transmission pan drop without filter/gasket/OEM-spec ATF. | `companion_parts_jsonb` lists `name`, `part_category`, `qty`, `required: true|recommended`, `reason` (e.g. `"Single-use crush washers"`). |
| **ADAS Calibration & Pre/Post-Scan Triggers** | Front radar, windshield camera, steering-angle sensor, or blind-spot radar recalibration triggered by **4-wheel alignment, subframe drop, strut/control-arm R&R, or bumper removal** ([Mitchell 1 ADAS](https://mitchell1.com/shopconnection/adas-calibration-and-mechanical-repairs/)). | Flag `"ADAS CALIBRATION / STEERING ANGLE RESET LIKELY"` + suggest `PRE_SCAN`, `POST_SCAN`, and `ADAS_CAL` companion labor/sublet lines. |
| **One-Time Programming / Security Reset** | Replacement throttle bodies, batteries (BMS reset on BMW/Ford/VAG), injectors (coding), or TPMS sensors require bi-directional scan tool relearn. | Include `tech_steps_jsonb` verification step (`"Reset BMS / perform idle relearn"`) and add `0.3–0.5h` programming/relearn allowance. |

---

### 1.5 Learning Real Labor Time from Shop `tech_time_entries`

OpenMechanic already captures rich, immutable technician time telemetry in `tech_time_entries` (`packages/db/migrations/0001_initial_schema.sql` lines 764–790):
- `entry_kind IN ('SHIFT_CLOCK', 'JOB_WORK', 'NON_PRODUCTIVE_BREAK', 'FLAT_RATE_FLAG', 'FLAG_ADJUSTMENT')`
- `ro_id`, `job_id`, `line_item_id`, `clocked_minutes`, `flagged_hours`, `started_at`, `ended_at`

And `line_items` holds customer `billed_hours` (for `line_type IN ('REPAIR_LABOR', 'DIAGNOSTIC_LABOR')`).

**Why Naive Averages Fail & How to Compute Clean Historical Labor Intel:**
Industry shop-management analyses show arithmetic means are severely distorted by two common extremes: (1) a single 12-hour electrical intermittent ghost-hunt, or (2) an RO left clocked-in overnight / across parts waits ([Workshop Software](https://www.workshopsoftware.com/blog/automotive-workshop-efficiency/); [The Workshop Whisperer](https://www.workshopwhisperer.com/)).

**Recommended Statistical Pipeline (Pure SQL / TypeScript over Tenant-Scoped Data):**
1. **Filter Clean Completed Job Samples:**
   - Join `jobs j` + `repair_orders ro` + `vehicles v` + `tech_time_entries t` (where `t.entry_kind = 'JOB_WORK' AND t.ended_at IS NOT NULL AND t.clocked_minutes > 0`) + labor `line_items li`.
   - Exclude voided/open ROs (`ro.lane_status IN ('READY_PICKUP', 'INVOICED', 'CLOSED')`) and exclude extreme clock-error anomalies (e.g. `clocked_minutes < 5` or `clocked_minutes > 1440` for a single session unless multi-session summed cleanly).
   - Group by `(shop_id, normalized_job_key, make, model)` (falling back to `(shop_id, normalized_job_key)` across all makes if YMM sample count `< 3`).
2. **Compute Robust Order Statistics (PostgreSQL `percentile_cont`):**
   - `sample_count = COUNT(*)`
   - `actual_p25_hours = percentile_cont(0.25) WITHIN GROUP (ORDER BY total_clocked_hours)`
   - `actual_median_hours = percentile_cont(0.50) WITHIN GROUP (ORDER BY total_clocked_hours)`
   - `actual_p75_hours = percentile_cont(0.75) WITHIN GROUP (ORDER BY total_clocked_hours)`
   - `billed_median_hours = percentile_cont(0.50) WITHIN GROUP (ORDER BY job_billed_hours)`
   - **Efficiency / Variance Signal:** `variance_ratio = actual_median_hours / NULLIF(billed_median_hours, 0)`. If `actual_median_hours > billed_median_hours * 1.20` (shop takes >20% longer than it bills), surface an amber **"Under-Billed Historically"** warning during bidding!
3. **Confidence Gating (Avoid Bad Data from `n = 1`):**
   - `n < 3`: Do not recommend a time override; show *"Insufficient shop history (`n = 1–2`)"* or rely on playbook `typical_hours`.
   - `3 <= n < 5`: Badge **`LOW CONFIDENCE (n=3)`** — display range softly alongside playbook `typical_hours`.
   - `n >= 5`: Badge **`SHOP VERIFIED (n=12)`** — prominently display **`Median Actual: 2.4h (IQR 2.0–2.9h) · Avg Billed: 1.8h`**.

---

### 1.6 Concrete Schema & API Recommendations (`@strategic-architect`)

Aligning directly with the V1.7 roadmap (`0008_parts_marketplace_and_job_intel.sql`):

#### Table: `job_intel_playbooks`
```sql
CREATE TABLE public.job_intel_playbooks (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v7(),
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  make TEXT,                                   -- NULL = generic/all makes (only allowed for P0/P2/C0/B0/U0 or generic job)
  model TEXT,                                  -- NULL = make-wide
  year_from INTEGER CHECK (year_from IS NULL OR (year_from >= 1950 AND year_from <= 2100)),
  year_to INTEGER CHECK (year_to IS NULL OR (year_to >= 1950 AND year_to <= 2100)),
  engine_pattern TEXT,                         -- e.g. '3.5L EcoBoost', '2.0L Turbo'
  dtc_code TEXT CHECK (dtc_code IS NULL OR dtc_code ~ '^[PBCU][0-9A-FX]{4}$'), -- allows 'X' wildcard in pos 3-5 e.g. P030X
  job_keyword TEXT NOT NULL,                   -- normalized search phrase e.g. 'water pump', 'control arm', 'evap leak'
  title TEXT NOT NULL,
  likely_causes_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,     -- [{ cause, likelihood, verify_hint }]
  pre_bid_gotchas TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],    -- e.g. ['TTY subframe bolts', 'ADAS alignment calibration']
  companion_parts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,   -- [{ name, qty, required, reason }]
  tech_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,        -- [{ step, tool_or_spec }]
  typical_hours NUMERIC(6,2) CHECK (typical_hours IS NULL OR typical_hours >= 0),
  source_type TEXT NOT NULL CHECK (
    source_type IN ('SHOP_AUTHORED', 'COMMUNITY_CC_BY_SA', 'NHTSA_DERIVED', 'HISTORICAL_LEARNED')
  ),
  attribution_text TEXT,                       -- Required when source_type = 'COMMUNITY_CC_BY_SA'
  verified_count INTEGER NOT NULL DEFAULT 0 CHECK (verified_count >= 0),
  last_verified_at TIMESTAMPTZ,
  last_verified_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (year_from IS NULL OR year_to IS NULL OR year_from <= year_to)
);
```
- **Indexes:**
  - `CREATE INDEX idx_job_intel_playbooks_shop_dtc ON job_intel_playbooks (shop_id, dtc_code) WHERE dtc_code IS NOT NULL;`
  - `CREATE INDEX idx_job_intel_playbooks_shop_ymm ON job_intel_playbooks (shop_id, lower(make), lower(model), year_from, year_to);`
  - `CREATE INDEX idx_job_intel_playbooks_keyword_trgm ON job_intel_playbooks USING GIN (job_keyword gin_trgm_ops);` (if `pg_trgm` enabled, matching `part_interchange_codes`) + `to_tsvector('english', title || ' ' || job_keyword)` fallback.
- **RLS & Portal Isolation (Mandatory):**
  - `ALTER TABLE public.job_intel_playbooks ENABLE ROW LEVEL SECURITY;`
  - `ALTER TABLE public.job_intel_playbooks FORCE ROW LEVEL SECURITY;`
  - `CREATE POLICY tenant_isolation ON public.job_intel_playbooks FOR ALL TO om_app USING (shop_id = NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid) WITH CHECK (...);`
  - `GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_intel_playbooks TO om_app;`
  - `REVOKE ALL ON public.job_intel_playbooks FROM om_portal;` (tech playbooks & internal shop labor medians must never leak to customer portal).

#### Endpoints for `@strategic-architect`
1. `GET /v1/job-intel/lookup?year=&make=&model=&engine=&dtc=&q=&ro_id=`
   - Returns unified, ranked intelligence bundle in one call for the Counter RO right-hand pane (`Repair Info` tab) and Bay DVI DTC drawer:
     - `playbooks[]`: Ranked `job_intel_playbooks` (exact YMM+DTC > YMM+keyword > make+DTC > generic SAE J2012 `P0/P2/C0/B0/U0` family).
     - `historical_labor`: Computed from `tech_time_entries` (`sample_count`, `confidence`: `'NONE' | 'LOW' | 'VERIFIED'`, `actual_median_hours`, `actual_p25_hours`, `actual_p75_hours`, `billed_median_hours`, `underbilled_warning: boolean`).
     - `nhtsa_signals`: Cached/live `recalls`, aggregated `complaint_clusters` by `component` (`count`, `has_crash_or_fire`, top 3 summaries), and `tsb_summaries` (filtered by `q` or `dtc` when provided).
     - `dtc_classification`: Parsed SAE J2012 metadata (`system`, `is_generic`, `subsystem_hint`) for any supplied `dtc`.
2. `POST /v1/job-intel/playbooks`
   - Create a structured `SHOP_AUTHORED` playbook (from Advisor RO pane or Tech Bay after completing a job; validates non-empty `title`, `job_keyword`, `source_type`).
3. `POST /v1/job-intel/playbooks/:id/verify`
   - Increments `verified_count`, sets `last_verified_at = now()`, `last_verified_by_user_id = session.userId`, and optionally updates `typical_hours` if the tech confirms actual hours worked.

---

## Pillar 2: Color-Coded Shop Status UX & WCAG 2.2 SC 1.4.1 Compliance

### 2.1 Competitor Teardown: How Leading Shop Boards Signal Status

| Platform | Dispatch / Workflow Visual Model | Parts Readiness & Bottleneck Cues | Strengths & UX Pitfalls |
| :--- | :--- | :--- | :--- |
| **Tekmetric** | Dynamic column Job Board (*Estimates -> Work-In-Progress -> Completed*) + custom **RO Labels** with user color picker ([Tekmetric Job Board](https://help.tekmetric.com/hc/en-us/articles/360037116751-The-Job-Board)) | Line-level *"Waiting on Parts"* vs. *"All Parts Received"* badges; icon state shifts (gray -> green clipboard); optional timer escalation (green -> orange -> red) | **Strength:** Line-level parts readiness clarity.<br>**Pitfall:** Unconstrained custom label colors frequently fail `4.5:1` contrast and create inconsistent color meanings across advisors. |
| **Shop-Ware** | Columnar digital workflow + automated parts summary modal ([Shop-Ware](https://shop-ware.com/)) | 3-state automated parts pipeline (*Not on premises / On the way / On premises*) with color-coded batching + RO priority labels | **Strength:** Automated parts-to-workflow transitions eliminate manual tag maintenance.<br>**Pitfall:** Color-only batch indicators risk failing WCAG 1.4.1 for deuteranopia/protanopia (~8% of male technicians). |
| **Shopmonkey** | Customizable workflow columns + cards with labor-hour completion bars ([Shopmonkey Workflow](https://www.shopmonkey.io/product/workflow)) | Color-coded custom workflow tags (*"Waiting on Parts"*, *"Parts Arrived"*) + red inventory reservation shortage alerts | **Strength:** Visual labor progress bars & filterable bottleneck tags.<br>**Pitfall:** Relying on flat tag pills without consistent left-border rails makes 20+ card boards hard to scan in `< 1 second`. |

**Key Takeaway for OpenMechanic:** Do **not** replace OpenMechanic's 7 active workflow lanes (`INTAKE`, `INSPECTION`, `AWAITING_AUTH`, `WAITING_PARTS`, `IN_BAY`, `QC_ROAD_TEST`, `READY_PICKUP`), because advisors still move cards across those exact operational steps (`apps/web/src/app/(counter)/counter/page.tsx`). Instead, unify all 7 lanes + live `purchase_orders` delivery SLAs into **4 glanceable macro-visual statuses** rendered on every dispatch card and table row!

---

### 2.2 The 4-State Shop Floor Visual Grammar (1-Second Scan)

To make any advisor, dispatcher, or shop owner read the entire shop floor in **under 1 second**—even in direct bay-door sunlight or with red-green color blindness—every card must use **redundant 4-channel encoding** (**4px Left Color Rail** + **Subtle Card Tint / 2px Border on Alert** + **Distinct Lucide Icon Shape** + **Explicit Text Pill**):

| Macro-Status | Mapped RO Lanes & PO Triggers | Color Family (Hue) | Distinct Icon (`lucide-react`) | Explicit Text Label | 1-Second Visual Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. To Start** | `INTAKE`, `INSPECTION`, `AWAITING_AUTH` (when no parts are late/backordered) | **Cool Slate** | `CircleDashed` (or `Clock` when `is_waiter`) | `TO START` (+ lane sub-pill e.g. `DVI Insp`) | Calm, neutral queue—shows work waiting for bay/tech/auth without false alarm noise |
| **2a. Waiting on Parts (On-Time)** | `WAITING_PARTS` **OR** any active RO with open PO (`SUBMITTED` / `ACKNOWLEDGED` / `PARTIALLY_RECEIVED` / `IN_TRANSIT`) where `eta >= now()` | **High-Vis Amber** | `Hourglass` (or `Truck` if in transit) | `WAIT PARTS · ETA 2:15p` (`tabular-nums`) | Immediate yellow/amber attention signal; ETA time tells advisor when bay unlocks |
| **2b. Waiting on Parts (Late / Backordered Escalation)** | Open PO with `sla_status = 'LATE'` (`now() > promised_eta_at`) **OR** `sla_status = 'BACKORDERED'` / `CANCELLED` | **Urgent Crimson** | `OctagonAlert` | `PARTS LATE +45m` or `BACKORDERED` | Breaks visual monotony immediately—`2px` crimson border + solid badge forces dispatcher action (call vendor / reassign bay) |
| **3. In Progress** | `IN_BAY`, `QC_ROAD_TEST` (all required parts received or no parts needed) | **Active Cobalt Blue** | `Wrench` (`IN_BAY`) / `Gauge` (`QC_ROAD_TEST`) | `IN PROGRESS` (+ bay/tech chip) | Signals active revenue production; calm high-contrast blue separates active wrenching from holds |
| **4. Finished / Ready** | `READY_PICKUP`, `INVOICED` | **Forest / Emerald Green** | `CheckCircle2` | `FINISHED / READY` | Clear completion signal—advisor immediately spots cars ready to call customer & collect payment |

---

### 2.3 WCAG 2.2 SC 1.4.1, 1.4.3 & 1.4.11 Verification Matrix

Per W3C WCAG 2.2:
- **SC 1.4.1 Use of Color (Level A):** Color is never the sole means of conveying status ([WCAG 2.2 SC 1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)). Every status binds **color + unique icon geometry (`CircleDashed`, `Hourglass`, `OctagonAlert`, `Wrench`, `CheckCircle2`) + uppercase text label**.
- **SC 1.4.3 Contrast (Minimum) (Level AA):** Normal text inside status pills, ETA timestamps, and card headers must achieve **`>= 4.5:1`** contrast ([WCAG 2.2 SC 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)).
- **SC 1.4.11 Non-Text Contrast (Level AA):** The **4px left status rail**, **2px alert card borders**, and **status icons** must achieve **`>= 3.0:1`** contrast against adjacent card/canvas backgrounds ([WCAG 2.2 SC 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)).
- **Hard Guardrail from OpenMechanic V1.5 QA (`#110`):** Never apply `opacity-80` / `opacity-85` on semantic foreground text (`--pass-fg`, `--monitor-fg`, `--urgent-fg`), which previously caused `axe-core` failures (`4.33:1` / `4.41:1`). All semantic foreground tokens must render at `100%` opacity.

#### Verified CSS Token Palette (Compatible with `apps/web/src/styles/tokens.css`)

Existing base surfaces in `tokens.css`:
- **Daylight Light:** `--bg-canvas: #FFFFFF`, `--bg-surface: #F8FAFC`, `--bg-surface-alt: #F1F5F9`
- **Under-Lift Dark:** `--bg-canvas: #090D12`, `--bg-surface: #111827`, `--bg-surface-alt: #1E293B`

All contrast ratios below were verified against W3C relative luminance:

| Dispatch Status Token Group | Theme | Card Tint (`--dispatch-*-bg`) | Pill Text (`--dispatch-*-fg`) | Contrast (Text / Tint) | Rail & Icon (`--dispatch-*-rail`) | Contrast (Rail / Canvas & Surface) | Solid Escalation (`bg` / `fg`) | Contrast (Solid) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`TO_START`** (Slate) | **Daylight** | `#F1F5F9` | `#334155` | **9.45:1** (AAA) | `#475569` | **7.58:1** / **7.24:1** | `#475569` / `#FFFFFF` | **7.58:1** |
| **`TO_START`** (Slate) | **Under-Lift** | `#1E293B` | `#E2E8F0` | **11.87:1** (AAA) | `#94A3B8` | **7.60:1** / **6.92:1** | `#94A3B8` / `#090D12` | **7.60:1** |
| **`WAIT_PARTS`** (Amber) | **Daylight** | `#FFFBEB` | `#92400E` | **6.84:1** (AA+) | `#B45309` | **5.02:1** / **4.80:1** | `#B45309` / `#FFFFFF` | **5.02:1** |
| **`WAIT_PARTS`** (Amber) | **Under-Lift** | `#3B2305` | `#FDE68A` | **11.80:1** (AAA) | `#FBBF24` | **11.67:1** / **10.63:1** | `#FBBF24` / `#090D12` | **11.67:1** |
| **`PARTS_LATE`** (Crimson) | **Daylight** | `#FEF2F2` | `#991B1B` | **7.60:1** (AAA) | `#B91C1C` | **6.47:1** / **6.18:1** | `#B91C1C` / `#FFFFFF` | **6.47:1** |
| **`PARTS_LATE`** (Crimson) | **Under-Lift** | `#3B0D12` | `#FECACA` | **11.59:1** (AAA) | `#F87171` | **7.04:1** / **6.41:1** | `#DC2626` / `#FFFFFF` | **4.83:1** |
| **`IN_PROGRESS`** (Cobalt) | **Daylight** | `#EFF6FF` | `#1E40AF` | **8.01:1** (AAA) | `#1D4ED8` | **6.70:1** / **6.41:1** | `#1D4ED8` / `#FFFFFF` | **6.70:1** |
| **`IN_PROGRESS`** (Cobalt) | **Under-Lift** | `#172554` | `#BFDBFE` | **10.34:1** (AAA) | `#60A5FA` | **7.66:1** / **6.98:1** | `#2563EB` / `#FFFFFF` | **5.17:1** |
| **`FINISHED`** (Green) | **Daylight** | `#F0FDF4` | `#166534` | **6.81:1** (AA+) | `#15803D` | **5.02:1** / **4.79:1** | `#15803D` / `#FFFFFF` | **5.02:1** |
| **`FINISHED`** (Green) | **Under-Lift** | `#052E16` | `#BBF7D0` | **12.30:1** (AAA) | `#22C55E` | **8.55:1** / **7.79:1** | `#22C55E` / `#090D12` | **8.55:1** |

*Note:* Notice that reusing `--monitor-bg`/`--monitor-fg` (`#FFFBEB`/`#92400E` Daylight, `#3B2305`/`#FDE68A` Under-Lift), `--urgent-*`, and `--pass-*` keeps `tokens.css` compact while upgrading the Amber **rail/solid** token in Daylight from `#F59E0B` (`2.15:1` on white—unsafe for non-text border/rail!) to **`#B45309`** (`5.02:1` on `#FFFFFF` and `4.80:1` on `#F8FAFC`) so the 4px left rail and border strictly pass WCAG SC 1.4.11 (`>= 3.0:1`) and SC 1.4.3 (`>= 4.5:1`).

---

### 2.4 Dispatch Board Card & `/v1/dispatch` Payload Recommendations

Currently, `apps/api/src/routes/repair-orders.ts` (`/v1/dispatch`) returns RO/customer/vehicle/subtotal fields without `purchase_orders` ETA or delivery SLA aggregation (while `/v1/bay/queue` in `bay-timecard.ts` has `parts_readiness` and `parts_eta: null`).

#### Recommended `/v1/dispatch` Card Fields
Add a single grouped PO aggregation query per `ro_id` in `/v1/dispatch`:
- `dispatch_stage`: `'TO_START' | 'WAITING_PARTS' | 'IN_PROGRESS' | 'FINISHED'` (derived deterministically from `lane_status` + open PO override if `WAITING_PARTS` or open PO exists).
- `parts_eta_summary`:
  - `open_po_count`: `number` (POs in `SUBMITTED | ACKNOWLEDGED | PARTIALLY_RECEIVED | IN_TRANSIT | BACKORDERED`)
  - `received_po_count`: `number`
  - `earliest_eta_at`: `string | null` (ISO timestamp from earliest open PO `promised_eta_at`)
  - `sla_status`: `'NONE' | 'ON_TRACK' | 'DUE_SOON' | 'LATE' | 'BACKORDERED' | 'DELIVERED'`
  - `late_minutes`: `number` (`> 0` when `now() > promised_eta_at` and not delivered)
  - `primary_vendor_name`: `string | null` (e.g., `"NAPA"`)

#### 1-Second Card Anatomy (Preserving Existing `data-testid` Hooks)
Keep existing `data-testid="dispatch-card-${card.id}"` and `data-testid="ro-card-${card.ro_number}"`, adding:
1. **Top-bar Status Summary Strip** above the Kanban columns (4 clickable filter pills with counts in `tabular-nums`: `[● To Start (4)] [⧗ Wait Parts (3 · 1 Late)] [🔧 In Progress (5)] [✓ Ready (2)]`). Clicking a pill filters the board to that macro-state in 1 click.
2. **Card Visual Structure (`border-l-4` Rail + Subtle Tinted Header/Card):**
   - Left rail: `border-l-4` using `--dispatch-*-rail`. When `sla_status === 'LATE'`, upgrade outer border to `border-2 border-[var(--dispatch-late-rail)]` so overdue parts cards pop out across the room.
   - Row 1: `#RO_NUMBER` · `Macro-Status Badge (Icon + Text)` · `WAITER` / `Key Tag`
   - Row 2: `Vehicle YMM` · `Customer Name`
   - Row 3 (Conditional Parts ETA Strip, only if `open_po_count > 0` or `lane_status === 'WAITING_PARTS'`):
     - On-time: Amber pill `[Hourglass] NAPA · ETA 2:15 PM`
     - Late: Solid Crimson pill `[OctagonAlert] NAPA LATE +45m`
   - Row 4: `Bay / Tech` · `Subtotal ($)` (`tabular-nums`) + Lane move controls.

---

## Sources & Citations

1. **U.S. Copyright Act — Fact vs. Expression (17 U.S.C. § 102(b)):** [Cornell LII — 17 U.S.C. § 102](https://www.law.cornell.edu/uscode/text/17/102)
2. **U.S. Federal Government Works Public Domain (17 U.S.C. § 105):** [Cornell LII — 17 U.S.C. § 105](https://www.law.cornell.edu/uscode/text/17/105)
3. **NHTSA Early Warning Reporting / Manufacturer Communications Mandate:** [eCFR — 49 CFR § 579.5](https://www.ecfr.gov/current/title-49/subtitle-B/chapter-V/part-579/subpart-A/section-579.5)
4. **NHTSA Public Datasets, vPIC, Recalls, Complaints & ODI Flat Files:** [NHTSA Datasets and APIs](https://www.nhtsa.gov/nhtsa-datasets-and-apis), [DOT Open Data — TSBs (`hczg-qbhf`)](https://data.transportation.gov/d/hczg-qbhf), [DOT Open Data — Manufacturer Communications (`3pds-7tk9`)](https://data.transportation.gov/d/3pds-7tk9)
5. **Creative Commons Open Repair Licensing:** [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), [iFixit Licensing](https://www.ifixit.com/Info/Licensing)
6. **SAE J2012 OBD-II Diagnostic Trouble Code Standard:** [SAE International — J2012](https://www.sae.org/standards/content/j2012_201612/)
7. **Torque-to-Yield (TTY) Stretch Hardware & ADAS Calibration Triggers:** [Wikipedia — Torque-to-yield fastener](https://en.wikipedia.org/wiki/Torque-to-yield_fastener), [Mitchell 1 — ADAS Calibration & Mechanical Repairs](https://mitchell1.com/shopconnection/adas-calibration-and-mechanical-repairs/)
8. **Shop Labor Efficiency & Outlier Analysis:** [Workshop Software — Workshop Efficiency](https://www.workshopsoftware.com/blog/automotive-workshop-efficiency/), [The Workshop Whisperer](https://www.workshopwhisperer.com/)
9. **Competitor Dispatch & Parts Workflows:** [Tekmetric Job Board](https://help.tekmetric.com/hc/en-us/articles/360037116751-The-Job-Board), [Shop-Ware](https://shop-ware.com/), [Shopmonkey Workflow](https://www.shopmonkey.io/product/workflow)
10. **W3C WCAG 2.2 Accessibility Standards:** [SC 1.4.1 Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html), [SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [SC 1.4.11 Non-text Contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)
