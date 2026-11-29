# OpenMechanic V1.14 Research: ALLDATA Repair Info Software Engine (Wiring Diagrams, Step-by-Step SOPs, Confirmed Fixes, DTC Trees & Commercial Adapter Hydration)

**Owner:** `v114-researcher`  
**Target Artifact:** `docs/research/11-alldata-repair-engine.md`  
**Audience:** `@v114-architect`, `@critic-gate`, `@coordinator`, and V1.14 (`v0.14.0`) Engineering Swarm  
**Scope:** Codebase baseline audit and technical architecture across four V1.14 pillars:
1. **Interactive SVG/PDF Wiring Diagram & Pinout Viewer (`Z57`) + SVG XSS Firewall**
2. **Step-by-Step Repair Procedure & Torque Workspace (`Z58`) + FSM Parser Reuse**
3. **Confirmed-Fixes & DTC Diagnostic Tree Engine (`Z59`)**
4. **Full Commercial Adapter Hydration (`KnowledgeAndLaborProvider`)**

---

## Executive Summary & Verified Codebase Baseline

| Pillar | Existing Verified Baseline | Critical V1.14 Gaps to Close |
| :--- | :--- | :--- |
| **1. Wiring Diagrams (`Z57`) & SVG XSS Firewall** | `apps/api/src/routes/manuals.ts` (`shop_fsm_documents` PDF/text upload & chunk search), `apps/web/src/components/ui/VehicleHealthVisualCard.tsx` (inline static SVG diagram), `apps/web/src/components/counter/CounterShell.tsx` (`Data Hub` nav), `apps/web/src/components/bay/BayWorkbench.tsx` (`Repair Info` modal with external BYO deep-links) | No `repair_wiring_diagrams` table or interactive pan/zoom/wire-highlight SVG viewer; no server-side + client-side allowlist SVG XSS firewall (`422 UNSAFE_SVG_CONTENT` rejecting `<script>`, `on*`, `<foreignObject>`, `javascript:`/`data:text/html`, external `<use>`, `<iframe`/`object`/`embed`); no Apache-2.0 generic educational reference wiring SVGs (`17 U.S.C. § 102(b)`). |
| **2. Step-by-Step Procedures (`Z58`) & FSM Import** | `packages/db/migrations/0001_initial_schema.sql:854–867` (`shop_fsm_documents`), `apps/api/src/routes/manuals.ts:28–66, 148–158` (`StoredManualIndex` chunks stored at `${s3Key}.index.json`), `packages/db/migrations/0009_setup_specs_and_fleet_ar.sql` (`vehicle_service_specs`) | No structured `repair_procedures` (`special_tools_jsonb`, `torque_specs_jsonb`, `cautions_jsonb`, `steps_jsonb`) or per-RO `ro_procedure_progress` step check-off & actual torque reading capture; `manuals.ts` chunks are only keyword-searched, not parsed into shop-owned structured repair SOPs; no bundled generic automotive SOP templates (`>= 10`). |
| **3. Confirmed Fixes & DTC Diagnostic Trees (`Z59`)** | `packages/db/migrations/0006_dvi_measurements_and_dtcs.sql:15–48` (`inspection_dtcs`), `packages/db/migrations/0008_parts_marketplace_and_job_intel.sql:190–233` (`job_intel_playbooks`), `apps/api/src/routes/job-intel.ts:57–388` (historical `tech_time_entries` P25/P50/P75 + `classifySaeJ2012Dtc`), `apps/api/src/routes/invoices-exports.ts:109–566` (`finalize-invoice` -> `INVOICED`, `payments` -> `CLOSED`) | No `dtc_diagnostic_trees` (branching pass/fail multimeter, fuel-trim, pressure test flows) or `confirmed_fixes` table; RO transitions to `INVOICED`/`CLOSED` (`invoices-exports.ts` & `repair-orders.ts`) do not automatically harvest RO DTCs + replaced `PART` items + actual `tech_time_entries` hours into `confirmed_fixes`; no 1-click "Add Confirmed Fix to RO Estimate"; no seeded generic DTC trees (`>= 12`). |
| **4. Commercial Adapter Hydration (`KnowledgeAndLaborProvider`)** | `packages/contracts/src/adapters.ts:133–146` (`KnowledgeAndLaborProvider` with `searchLaborTimes`, `lookupDtc`, `searchLocalManuals`, `buildExternalDeepLinks`), `apps/adapters/src/providers/labor-data.ts:16–444` (`assertOfficialLaborApiOnly`, `MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter`), `apps/api/src/routes/data-hub.ts:400–505, 1204–1431` (`428 PARTNER_CREDENTIALS_REQUIRED`) | `KnowledgeAndLaborProvider` lacks `getRepairProcedure`, `listWiringDiagrams`, and `getComponentLocations`; `MotorDaasAdapter`, `AutodataAdapter`, and `HaynesProAdapter` only implement labor times + DTC lookup; no `SANDBOX` preview mode on commercial repair info queries for offline UI/E2E testing alongside `428` `LIVE` gating. |

---

## Pillar 1: Interactive SVG/PDF Wiring Diagram & Pinout Viewer (`Z57`) + SVG XSS Firewall

### 1.1 Verified Codebase Baseline
- **Existing Manual/Media Infrastructure:**
  - `shop_fsm_documents` (`0001_initial_schema.sql:854–867`) stores shop-uploaded PDF/text manuals in `ctx.mediaStore` (`shops/${session.shopId}/manuals/${docId}/${filename}`) with `ENABLE + FORCE ROW LEVEL SECURITY` (`0002_rls_and_triggers.sql:158`).
  - `apps/web/src/app/(counter)/counter/ro/[id]/page.tsx:836–846` and `apps/web/src/components/bay/DviBuilder.tsx:1116–1128` render `VehicleQuickSpecsCard` (`apps/web/src/components/counter/VehicleQuickSpecsCard.tsx`) with external BYO `repairLinks`.
  - `apps/web/src/components/bay/BayWorkbench.tsx:273–287, 865–940` opens a `Repair Info` modal showing `buildExternalRepairLinks` (`ALLDATA`, `PRO_DEMAND`, `IDENTIFIX`) and NHTSA alerts, without an internal wiring viewer or repair SOP workspace.
- **Security Gap:** Currently there is **no** SVG upload/storage table and **no** SVG sanitizer anywhere in `packages/contracts` or `apps/api`. Rendering untrusted shop-uploaded SVGs via `dangerouslySetInnerHTML` or `<img src="data:image/svg+xml...">` / inline DOM injection without strict allowlist sanitization creates a direct Stored XSS vector (`<script>`, `onload=`, `<foreignObject>`, `xlink:href="javascript:..."`, external `<use href="https://...">`).

### 1.2 SVG XSS Firewall (`validateAndSanitizeWiringSvg` — Server + Client Defense-in-Depth)
1. **Explicit Rejection on Upload (`422 UNSAFE_SVG_CONTENT`), Never Silent Stripping:**
   - When a shop creates or updates a diagram (`POST /v1/repair-info/wiring-diagrams`, `PATCH /v1/repair-info/wiring-diagrams/:id`) or imports an SVG payload, the shared deterministic validator `validateAndSanitizeWiringSvg(rawSvg)` in `packages/contracts` **MUST reject** dangerous payloads with **`422 UNSAFE_SVG_CONTENT`** rather than silently stripping `<script>` tags and storing a mutated file. Silent stripping hides malicious upload attempts and breaks audit expectations; explicit `422` ensures malicious uploads fail loudly and are rejected before persistence.
2. **Allowlist Grammar (Not Just Blocklist):**
   - **Max Size & Root Check:** Bound SVG payload length (e.g. `<= 512 KB`), strip XML declaration/comments safely or reject `<!DOCTYPE` / `<!ENTITY` (XXE protection — forbid entity expansion and DTD declarations outright with `422 UNSAFE_SVG_CONTENT`), and verify root element is `<svg ...>` (optionally with `xmlns="http://www.w3.org/2000/svg"`).
   - **Explicit Forbidden Constructs (Trigger Immediate `422 UNSAFE_SVG_CONTENT`):**
     - Tags: `<script>`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<applet>`, `<meta>`, `<base>`, `<link>`, `<title>` containing HTML/script payloads? (keep safe `<title>` plain text only if allowed, or strip/reject child elements), `<animate>`/`<set>` targeting `href`/`xlink:href`/`on*` (`attributeName="href"` or `on*`), and any HTML namespace elements (`xhtml:*`).
     - Attributes: **all** `on*` event handler attributes (`onload`, `onclick`, `onmouseover`, `onerror`, `onfocus`, `onbegin`, `onend`, etc., case-insensitive), `formaction`, `action`, `srcdoc`.
     - Dangerous URIs in `href`, `xlink:href`, `src`, `style`, or CSS `url(...)`: `javascript:`, `vbscript:`, `data:text/html`, `data:application/`, or **any external URL** (`http://`, `https://`, `//`, `ftp:`). Specifically, `<use>` is either **blocked** when `href`/`xlink:href` is anything other than a local `#id` fragment (`^#[A-Za-z_][A-Za-z0-9_:-]*$`) — external `<use href="https://evil.example/sprite.svg#x">` MUST trigger `422 UNSAFE_SVG_CONTENT`.
     - CSS Injection: inside `<style>` or `style=""`, reject `@import`, `expression(`, `-moz-binding`, `behavior:`, `javascript:`, or any non-fragment `url(...)` (only `url(#local-id)` for gradients/markers is permitted).
   - **Allowed Element Set:** `svg`, `g`, `defs`, `symbol`, `use` (local `#id` only), `marker`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `pattern`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `text`, `tspan`, `title`, `desc`, `style` (validated CSS subset).
   - **Allowed Attribute Set:** Structural & geometry (`id`, `class`, `viewBox`, `width`, `height`, `preserveAspectRatio`, `xmlns`, `x`, `y`, `x1`, `y1`, `x2`, `y2`, `cx`, `cy`, `r`, `rx`, `ry`, `d`, `points`, `transform`, `dx`, `dy`, `text-anchor`, `dominant-baseline`), presentation (`fill`, `fill-opacity`, `stroke`, `stroke-width`, `stroke-dasharray`, `stroke-linecap`, `stroke-linejoin`, `stroke-opacity`, `opacity`, `font-family`, `font-size`, `font-weight`, `letter-spacing`, `marker-start`, `marker-mid`, `marker-end`, `clip-path`, `mask`), safe local fragment `href`/`xlink:href` (`#id` only on `<use>` / gradients), and OpenMechanic interactive metadata (`data-wire-id`, `data-circuit`, `data-pin-id`, `data-connector-id`, `data-color`, `tabindex="0"`, `role`, `aria-label`).
3. **Dual Enforcement (Server + Client):**
   - **Server-side:** Call `validateAndSanitizeWiringSvg(svg_content)` on write (`422 UNSAFE_SVG_CONTENT`) AND re-run `sanitizeWiringSvgForRender(svg_content)` on API read (`GET /v1/repair-info/wiring-diagrams/:id`) as defense-in-depth against DB tampering.
   - **Client-side (`InteractiveWiringViewer.tsx`):** Before rendering into the viewer container, execute the exact shared `sanitizeWiringSvgForRender(svgContent)` (plus browser `DOMParser` `image/svg+xml` parse check stripping any non-allowlisted node/attribute if an anomaly ever occurred, never passing raw unvalidated strings to `dangerouslySetInnerHTML`).

### 1.3 Schema & Interactive Viewer UX (`Z57`)
- **Table `repair_wiring_diagrams` (`0014_repair_info_wiring_and_confirmed_fixes.sql`):**
  - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
  - `shop_id UUID REFERENCES shops(id) ON DELETE CASCADE` (`NULL` for built-in Apache-2.0 reference schematics; non-null for shop-authored / partner-cached diagrams)
  - `title TEXT NOT NULL`, `system_category TEXT NOT NULL` (e.g. `'POWER_DISTRIBUTION'`, `'CHARGING_STARTING'`, `'NETWORK_CAN'`, `'COOLING'`, `'FUEL_SYSTEM'`, `'OBD_DLC'`, `'ENGINE_CONTROLS'`, `'ABS_CHASSIS'`, `'LIGHTING'`, `'HVAC'`)
  - `make TEXT`, `model TEXT`, `year_from INTEGER`, `year_to INTEGER`, `engine TEXT`
  - `diagram_format TEXT NOT NULL DEFAULT 'SVG' CHECK (diagram_format IN ('SVG', 'PDF_REF'))`
  - `svg_content TEXT` (sanitized SVG markup for `SVG` diagrams)
  - `fsm_document_id UUID REFERENCES shop_fsm_documents(id) ON DELETE SET NULL` + `fsm_page_number INTEGER` (for optional shop-owned PDF manual deep-reference)
  - `pinouts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ connector_id, connector_name, pin_number, wire_id, wire_color, circuit_name, signal_type, expected_voltage, expected_ohms, notes }`)
  - `wire_legend_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ wire_id, color_code, color_hex, gauge_awg, circuit_label, fuse_rating }`)
  - `source_type TEXT NOT NULL CHECK (source_type IN ('BUILT_IN', 'SHOP_AUTHORED', 'FSM_IMPORT', 'PARTNER_API'))`
  - `is_active BOOLEAN NOT NULL DEFAULT true`, `created_by_user_id UUID`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
  - **RLS (`0014`):** `ENABLE + FORCE ROW LEVEL SECURITY`; `om_app` `SELECT` allows `NULLIF(current_setting('app.current_shop_id', true), '')::uuid IS NOT NULL AND (shop_id IS NULL OR shop_id = ...::uuid)`; `om_app` `INSERT/UPDATE/DELETE` strictly requires `shop_id = ...::uuid`; `REVOKE ALL FROM om_portal`.
- **Interactive Pan/Zoom/Wire-Highlight UX (`1440px` / `720px` / `344px`, Daylight & Under-Lift):**
  - **Pan & Zoom:** Controlled SVG viewport wrapper with `zoom` (`0.5x` to `4.0x`, `0.25x` steps), pointer-drag pan (`pointerdown`/`pointermove`/`pointerup` with `touch-action: none` inside the canvas while preserving page scroll outside), `-`, `+`, `Fit`, and `Reset` buttons (`>= 44px` touch targets, `48px` on bay/mobile).
  - **Interactive Wire Highlight (`data-wire-id`):** Clicking a wire path with `[data-wire-id]` in the SVG, a circuit pill in the wire legend, or a row in the **Pinout Drawer** sets `selectedWireId`. CSS rules highlight matching `[data-wire-id="${selectedWireId}"]` (`stroke-width: +2.5px`, high-contrast glow/outline) and dim unrelated wires (`opacity: 0.28`), displaying the selected pin's expected voltage/resistance (`pinouts_jsonb`) in a live status bar.
  - **Responsive Breakpoints (`0px` horizontal overflow):**
    - `1440px` (Desktop): 8-col interactive SVG canvas + 4-col sticky Pinout & Wire Legend side drawer.
    - `720px` (Foldable Unfolded): Full-width SVG canvas above a 2-column Pinout & Wire Legend grid.
    - `344px` (Phone): Full-width SVG canvas with bottom floating zoom/reset bar + collapsible accordion Pinout cards (`overflow-x-clip`, zero horizontal page overflow).
  - **Light (`Daylight`) & Dark (`Under-Lift`) Modes + Print:** Use semantic CSS tokens (`--bg-canvas`, `--bg-surface`, `--text-primary`, `--border-strong`, `--accent-primary`) for the viewer chrome, and ensure SVG label text/ground buses automatically adapt via `currentColor` or high-contrast dark/light canvas surface toggle (`Light Schematic Paper` vs `Dark Bay Contrast`) + `@media print` clean white schematic output.

### 1.4 Five Original Apache-2.0 Generic Reference Wiring SVG Designs (`17 U.S.C. § 102(b)`)
All 5 reference schematics represent standard SAE/ISO/physics electrical topologies — **zero** OEM-copyrighted connector art, OEM harness routing, or OEM proprietary pinouts:
1. **`OBD-II J1962 16-Pin DLC Pinout & Bus Topology`** (`OBD_DLC`): Trapezoidal 16-pin J1962 connector diagram with `data-wire-id` circuits for Pin 4 (Chassis Ground `BLK`), Pin 5 (Signal Ground `BRN/BLK`), Pin 6 (`CAN-H` `YEL`), Pin 14 (`CAN-L` `GRN`), Pin 16 (`B+ 12V Constant via 15A Fuse` `RED`), plus SAE J1850 / ISO 9141-2 K/L-line reference notes.
2. **`Generic 12V Starter & Alternator Charging Circuit`** (`CHARGING_STARTING`): Battery (`+12.6V`), Fusible Link (`100A`), Ignition Switch (`OFF/ACC/RUN/ST`), Park/Neutral Safety Switch, Starter Relay (`85/86/30/87`), Solenoid `S`-terminal, Starter Motor, and 4-wire Alternator (`B+` output, `IG` switched 12V, `L` charge indicator lamp, `S` voltage sense).
3. **`CAN-Bus High/Low 60-Ohm Dual-Termination Network`** (`NETWORK_CAN`): Twisted-pair `CAN-H` (`2.5V–3.5V` dominant) and `CAN-L` (`2.5V–1.5V` dominant) backbone connecting `PCM/ECM` (internal `120Ω` R1), `TCM`, `ABS/ESC`, and `OBD-II J1962 DLC` (Pins 6 & 14) to Body Gateway/Cluster (internal `120Ω` R2), illustrating `60Ω` parallel resistance test across Pins 6–14 with battery disconnected.
4. **`Dual Cooling Fan 3-Relay Series/Parallel Control Circuit`** (`COOLING`): Classic 3-relay low-speed (series) / high-speed (parallel) architecture (`Fan Relay 1`, `Fan Relay 2`, `Fan Relay 3`, `40A` main fuses, `ECM Low Trigger`, `ECM High Trigger`, `Fan Motor 1`, `Fan Motor 2`), showing current paths for Low Speed (`6V` per motor in series) vs High Speed (`12V` per motor in parallel).
5. **`Fuel Pump Relay & Inertia Cutoff Circuit`** (`FUEL_SYSTEM`): `20A` Fuel Pump Fuse, `Fuel Pump Relay` (`30/87/85/86`), `ECM Fuel Pump Driver` (low-side or high-side prime/run control), `Inertia Fuel Shutoff (IFS) Switch` (NC impact reset switch), and `In-Tank Fuel Pump Motor` to `G201` chassis ground (`data-wire-id` color-coded for voltage drop testing).

---

## Pillar 2: Step-by-Step Repair Procedure & Torque Workspace (`Z58`) + FSM Parser Reuse

### 2.1 Verified Codebase Baseline
- `manuals.ts` (`apps/api/src/routes/manuals.ts:16–66, 147–158`) extracts text from shop-uploaded PDFs/text files (`extractReadableTextFromPdfOrText`), splits into 1,400-char `ManualPageChunk` pages (`splitIntoChunks`), and persists `${s3Key}.index.json` (`StoredManualIndex`) alongside the `shop_fsm_documents` DB row.
- `GET /v1/manuals/search` (`manuals.ts:195–277`) reads ONLY the active tenant's `shop_fsm_documents` under RLS (`runTenantTx`), loads each `.index.json` from `ctx.mediaStore`, and returns matching excerpts.
- **Gap:** Technicians cannot convert a shop-owned `shop_fsm_documents` entry into structured checklists with torque specs, nor can they check off steps or record actual torque readings (`ft-lb` / `Nm`) against an active RO.

### 2.2 Schema: `repair_procedures` & `ro_procedure_progress`
1. **`repair_procedures` (`0014`):**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID REFERENCES shops(id) ON DELETE CASCADE` (`NULL` for built-in generic automotive SOPs; non-null for shop-authored, FSM-imported, or partner-cached procedures)
   - `title TEXT NOT NULL`, `system_category TEXT NOT NULL` (`'BRAKES'`, `'ENGINE'`, `'CHARGING_STARTING'`, `'COOLING'`, `'IGNITION'`, `'DRIVETRAIN'`, `'SUSPENSION_HUB'`, `'EMISSIONS_EVAP'`, `'DIAGNOSTICS'`, `'MAINTENANCE'`)
   - `make TEXT`, `model TEXT`, `year_from INTEGER`, `year_to INTEGER`, `engine TEXT`
   - `estimated_hours NUMERIC(5,2)`
   - `special_tools_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of strings or `{ name, note }`)
   - `torque_specs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ fastener, spec_ft_lb, spec_nm, sequence_note, step_number }`)
   - `cautions_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ severity: 'WARNING' | 'CAUTION' | 'NOTE', text }`)
   - `steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (ordered array of `{ step_number, title, instruction, torque_key?, tool_hint?, verification_note? }`)
   - `source_type TEXT NOT NULL CHECK (source_type IN ('BUILT_IN', 'SHOP_AUTHORED', 'FSM_IMPORT', 'PARTNER_API'))`
   - `source_fsm_document_id UUID REFERENCES shop_fsm_documents(id) ON DELETE SET NULL`
   - `is_active BOOLEAN NOT NULL DEFAULT true`, `created_by_user_id UUID`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
2. **`ro_procedure_progress` (`0014`):**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE`
   - `ro_id UUID NOT NULL REFERENCES repair_orders(id) ON DELETE CASCADE`
   - `procedure_id UUID NOT NULL REFERENCES repair_procedures(id) ON DELETE CASCADE`
   - `job_id UUID REFERENCES jobs(id) ON DELETE SET NULL`
   - `completed_steps_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ step_number, completed_at, completed_by_user_id }`)
   - `recorded_torques_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ fastener, target_spec, actual_value, unit: 'FT_LB' | 'NM' | 'IN_LB', in_spec: boolean, recorded_at, recorded_by_user_id }`)
   - `notes TEXT`
   - `updated_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL`
   - `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
   - `UNIQUE (shop_id, ro_id, procedure_id)`
   - **RLS (`0014`):** `ENABLE + FORCE ROW LEVEL SECURITY` (`shop_id = current_setting('app.current_shop_id', true)::uuid`), `REVOKE ALL FROM om_portal`.

### 2.3 Reusing `manuals.ts` (`shop_fsm_documents`) for Tenant-Isolated FSM Import
- **Workflow (`POST /v1/repair-info/procedures/import-fsm`):**
  1. Accepts `{ fsm_document_id, title?, system_category?, make?, model?, year_from?, year_to?, page_from?, page_to?, query? }` inside `runTenantTx(ctx, session.shopId, session.userId, ...)`.
  2. Queries `SELECT * FROM shop_fsm_documents WHERE id = $1` under RLS — guaranteeing **zero cross-tenant leakage** (if Shop B passes Shop A's `fsm_document_id`, RLS returns 0 rows -> `404 MANUAL_NOT_FOUND`).
  3. Reads `${doc.s3_key}.index.json` (`StoredManualIndex`) from `ctx.mediaStore` (falling back to extracting text from `doc.s3_key` if `.index.json` is missing).
  4. Filters chunks by optional `page_from`/`page_to` or `query`, then runs a deterministic rule-based **FSM Chunk Parser** (`parseFsmChunksToProcedure`):
     - **Cautions/Warnings:** Detects lines starting with or containing `WARNING:`, `CAUTION:`, `NOTICE:`, `DANGER:`.
     - **Torque Specs:** Extracts torque values via regex (`(\d+(?:\.\d+)?)\s*(ft[- ]?lbs?|lb[- ]?ft|in[- ]?lbs?|lb[- ]?in|N[·\s-]*m)`), capturing the preceding fastener phrase into `torque_specs_jsonb`.
     - **Special Tools:** Detects `Special Tool`, `SST`, `J-\d+`, `T\d+`, or `Tools Required:`.
     - **Ordered Steps:** Splits numbered steps (`1.`, `Step 1:`, `a)`, bulleted action lines) into structured `steps_jsonb` entries (capped safely, e.g. up to 60 steps).
  5. Inserts a new `repair_procedures` row with `shop_id = session.shopId`, `source_type = 'FSM_IMPORT'`, and `source_fsm_document_id = doc.id`. No copyrighted OEM data ever enters global `shop_id IS NULL` rows.

### 2.4 Ten+ Original General Automotive SOP Procedure Templates (`17 U.S.C. § 102(b)`)
Seeded globally (`shop_id IS NULL`, `source_type = 'BUILT_IN'`) via `seedObjectiveCatalogs` / V1.14 demo seed — strictly generic industry-standard mechanical procedures and representative reference torque/verification notes (always instructing technicians to verify vehicle-specific fastener values in Vehicle Specs):
1. **Disc Brake Pad & Rotor Replacement (Front/Rear)** — wheel chock, brake fluid reservoir check, caliper/bracket removal, hub face rust cleanup & lateral runout check, caliper slide pin servicing, torque bracket & wheel lugs in star pattern, pump pedal before shifting.
2. **Brake Caliper Slide Pin & Bracket Hardware Service** — boot inspection, old grease solvent flush, silicone/synthetic high-temp pin lube, stainless abutment clip seating, zero-bind slide verification.
3. **Serpentine Drive Belt & Tensioner Replacement** — routing diagram sketch check, spring-loaded tensioner deflection, idler/tensioner bearing spin & wobble check, rib alignment verification.
4. **Cooling System Drain, Vacuum Fill & Air Bleed** — cold-system verification, petcock/lower hose drain, vacuum test for leaks (`-20 to -25 inHg` hold), OEM-spec coolant refill (`50/50`), thermostat opening & heater core hot-air verification.
5. **Alternator R&R & Charging System Output Verification** — negative battery cable disconnect, B+ & regulator connector inspection, belt tension, post-install ripple (`< 50 mV AC`) & loaded voltage (`13.8V–14.7V`) test.
6. **Battery Load, Cranking & Alternator Ripple Test** — surface charge removal, CCA conductance/load test, starter draw & voltage drop (`< 0.5V` pos/neg cables), parasitic draw check (`< 50 mA` after module sleep).
7. **Ignition Coils & Spark Plug Replacement** — compressed-air spark plug well blow-out, cold aluminum head rule, pre-gap check (iridium/platinum wire gauge), torque wrench seating (avoid over-torquing crush washers), dielectric boot seal.
8. **Automatic Transmission Drain & Fill (Thermal Level Procedure)** — drain plug crush washer replacement, measured refill with vehicle-specific ATF/CVT spec, scan-tool trans fluid temp window check (`35°C–45°C` / spec), overflow check-plug verification.
9. **PCV Valve & Intake Vacuum Smoke Leak Test** — intake boot sealoff, regulated `1–2 psi` smoke injection, inspect throttle shaft, brake booster check valve, intake gaskets & PCV grommet, verify PCV rattle/check-valve flow.
10. **Bolt-In Wheel Hub & Bearing Assembly R&R** — axle nut stake/torque pre-break, ABS wheel speed sensor removal/protection, knuckle bore corrosion cleanup, flange bolt torque, final axle nut torque on ground or hub-lock.
11. **Engine Oil & Filter Service + Drain Plug Torque SOP** — warm drain, verify old oil filter gasket removed (prevent double-gasket), clean drain plug & new crush washer, torque drain plug to spec (`Vehicle Specs`), prime/fill exact quart capacity, inspect for leaks at idle.
12. **Oxygen (O2 / A/F) Sensor Replacement & Circuit Check** — penetrating oil soak, 22mm slotted O2 socket, inspect harness away from exhaust manifold, anti-seize on threads only (keep tip clean), verify heater resistance & live fuel-trim response.

---

## Pillar 3: Confirmed-Fixes & DTC Diagnostic Tree Engine (`Z59`)

### 3.1 Verified Codebase Baseline
- `inspection_dtcs` (`0006_dvi_measurements_and_dtcs.sql:15–48`) captures `code` (`^[PBCU][0-9A-F]{4}$`), `system`, `severity`, `status` (`'ACTIVE' | 'PENDING' | 'HISTORY' | 'CLEARED'`), `description`, `freeze_frame_note`, `linked_job_id` per `ro_id`.
- `job_intel_playbooks` (`0008_parts_marketplace_and_job_intel.sql:190–233`) stores manual/community playbooks, and `apps/api/src/routes/job-intel.ts:239–293` already aggregates `tech_time_entries` (`entry_kind = 'JOB_WORK'`, `ended_at IS NOT NULL`, `clocked_minutes BETWEEN 5 AND 1440`) for `READY_PICKUP`/`INVOICED`/`CLOSED` ROs.
- **RO Transition Points (`INVOICED` / `CLOSED`):**
  1. `POST /v1/repair-orders/:id/finalize-invoice` (`apps/api/src/routes/invoices-exports.ts:325–350`) transitions `ro.lane_status` to `'INVOICED'`.
  2. `POST /v1/invoices/:id/payments` (`invoices-exports.ts:509–518`) transitions `'INVOICED'` -> `'CLOSED'` when `bal.derivedStatus === 'PAID' || body.tender_type === 'FLEET_ON_ACCOUNT'`.
  3. `PATCH /v1/repair-orders/:id` (`apps/api/src/routes/repair-orders.ts:813–888`) can transition `lane_status` via `assertTransitionRepairOrder`.
- **Gap:** None of these transitions harvest confirmed repairs into a structured `confirmed_fixes` index, and there are no interactive pass/fail DTC diagnostic decision trees.

### 3.2 Schema & Indexing (`dtc_diagnostic_trees` + `confirmed_fixes`)
1. **`dtc_diagnostic_trees` (`0014`):**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID REFERENCES shops(id) ON DELETE CASCADE` (`NULL` for built-in generic SAE J2012 trees)
   - `dtc_code TEXT NOT NULL CHECK (dtc_code ~ '^[PBCU][0-9A-FX]{4}$')`
   - `make TEXT`, `model TEXT`, `year_from INTEGER`, `year_to INTEGER`
   - `title TEXT NOT NULL`, `system_category TEXT NOT NULL`
   - `summary TEXT NOT NULL`
   - `symptoms_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb`
   - `branches_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` — structured tree nodes:
     - `node_id`, `step_order`, `test_type` (`'VISUAL' | 'MULTIMETER' | 'FUEL_TRIM' | 'PRESSURE_VACUUM' | 'SCAN_DATA' | 'SMOKE_TEST' | 'OSCILLOSCOPE'`), `instruction`, `expected_spec` (e.g., `60 Ω ± 5 Ω`, `STFT + LTFT within ±10%`, `55–62 PSI`), `pass_next_node_id` / `pass_conclusion`, `fail_next_node_id` / `fail_conclusion`, `recommended_fix_title`, `recommended_parts_jsonb`, `typical_hours`
   - `source_type TEXT NOT NULL DEFAULT 'BUILT_IN'`
   - `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
   - **Indexes:**
     - `CREATE INDEX idx_dtc_trees_code_ymm ON public.dtc_diagnostic_trees (lower(dtc_code), lower(coalesce(make, '')), lower(coalesce(model, '')));`
     - `CREATE INDEX idx_dtc_trees_title_trgm ON public.dtc_diagnostic_trees USING GIN (title gin_trgm_ops);`
2. **`confirmed_fixes` (`0014`):**
   - `id UUID PRIMARY KEY DEFAULT uuid_generate_v7()`
   - `shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE`
   - `dtc_code TEXT NOT NULL CHECK (dtc_code ~ '^[PBCU][0-9A-FX]{4}$')`
   - `make TEXT NOT NULL`, `model TEXT NOT NULL`
   - `year_from INTEGER`, `year_to INTEGER`, `engine TEXT`
   - `symptom TEXT NOT NULL`, `fix_title TEXT NOT NULL`
   - `verified_parts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb` (array of `{ sku, brand, description, qty, unit_price_cents? }` — **never store or expose `unit_cost_cents` or `core_cost_cents` in public/summary DTOs!**)
   - `median_labor_hours NUMERIC(5,2) NOT NULL DEFAULT 1.00 CHECK (median_labor_hours >= 0)`
   - `success_count INTEGER NOT NULL DEFAULT 1 CHECK (success_count >= 1)`
   - `source_ro_id UUID REFERENCES repair_orders(id) ON DELETE SET NULL`
   - `is_auto_harvested BOOLEAN NOT NULL DEFAULT false`
   - `last_confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL`
   - `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ`
   - **Indexes (Mandatory `< 15 ms`, zero `Seq Scan`):**
     - `CREATE INDEX idx_confirmed_fixes_dtc_ymm ON public.confirmed_fixes (lower(dtc_code), lower(make), lower(model));`
     - `CREATE INDEX idx_confirmed_fixes_shop_dtc_ymm ON public.confirmed_fixes (shop_id, lower(dtc_code), lower(make), lower(model));`
     - `CREATE INDEX idx_confirmed_fixes_symptom_trgm ON public.confirmed_fixes USING GIN (symptom gin_trgm_ops);`
     - `CREATE INDEX idx_confirmed_fixes_title_trgm ON public.confirmed_fixes USING GIN (fix_title gin_trgm_ops);`
     - `CREATE UNIQUE INDEX uq_confirmed_fixes_shop_ro_dtc ON public.confirmed_fixes (shop_id, source_ro_id, lower(dtc_code)) WHERE source_ro_id IS NOT NULL;` (prevents duplicate harvesting when an RO transitions `INVOICED` then `CLOSED`!)
   - **RLS (`0014`):** `ENABLE + FORCE ROW LEVEL SECURITY`; `confirmed_fixes` strictly `shop_id = current_setting('app.current_shop_id', true)::uuid` (`om_app` only, `REVOKE ALL FROM om_portal`). `dtc_diagnostic_trees` allows `om_app` `SELECT` where `shop_id IS NULL OR shop_id = ...` and writes strictly for own `shop_id`.

### 3.3 Automatic Confirmed-Fix Harvesting & 1-Click "Add Confirmed Fix to RO Estimate"
1. **Automatic Harvesting Service (`harvestConfirmedFixesForRo(client, shopId, roId, userId)`):**
   - Triggered inside the exact `runTenantTx` transaction whenever an RO transitions to `'INVOICED'` or `'CLOSED'` (specifically in `invoices-exports.ts` `finalize-invoice` & `payments` auto-close, and `repair-orders.ts` `PATCH /v1/repair-orders/:id` if `lane_status IN ('INVOICED', 'CLOSED')`).
   - Queries:
     1. `vehicles` joined with `repair_orders` (`year`, `make`, `model`, `engine`, `customer_concern`).
     2. `inspection_dtcs WHERE ro_id = $1 AND status IN ('ACTIVE', 'HISTORY', 'PENDING')`. If the RO has 0 DTCs, no-op cleanly.
     3. Active non-declined `jobs` + `line_items` (`line_type = 'PART'`, excluding `DECLINED` jobs) — aggregates `{ sku, brand, description, qty }` **omitting `unit_cost_cents` and `core_cost_cents`**, plus `customer_concern` / `job.title` as `fix_title`.
     4. Actual technician hours from `tech_time_entries` (`entry_kind = 'JOB_WORK' AND ended_at IS NOT NULL`) if present, otherwise `SUM(billed_hours)` from `REPAIR_LABOR`/`DIAGNOSTIC_LABOR` lines (clamped to `>= 0.25h`).
   - Performs idempotent `INSERT ... ON CONFLICT (shop_id, source_ro_id, lower(dtc_code)) WHERE source_ro_id IS NOT NULL DO UPDATE` (updating `verified_parts_jsonb`, `median_labor_hours`, `last_confirmed_at = now()`) — guaranteeing strict per-shop RLS isolation and zero customer/VIN PII stored in `confirmed_fixes`.
2. **1-Click "Add Confirmed Fix to RO Estimate" (`POST /v1/repair-info/confirmed-fixes/:id/add-to-ro`):**
   - Accepts `{ ro_id, expected_version? }`.
   - Locks `repair_orders` (`FOR UPDATE`), verifies RO is not `'INVOICED' | 'CLOSED' | 'VOIDED'` (`422 RO_ALREADY_INVOICED` matching `repair-orders.ts:2141`), creates a new `jobs` row (`title: fix.fix_title`, `customer_description: 'Confirmed fix for ' + fix.dtc_code`), adds a `REPAIR_LABOR` line using `median_labor_hours` + shop labor rate (`loadShopPricingContext` + `resolveNewLineItemFinancials`), adds `PART` lines from `verified_parts_jsonb` (matching shop `inventory_items` by SKU if available, or creating priced catalog/estimate part lines via `resolveNewLineItemFinancials` without leaking cost to customer views), increments `ro.version`, and appends an `audit_logs` entry.

### 3.4 Twelve+ Classic DTC Diagnostic Trees (`17 U.S.C. § 102(b)`)
Seeded globally (`shop_id IS NULL`) with structured pass/fail `branches_jsonb` covering multimeter, fuel-trim, and pressure/smoke checks:
1. **`P0420`** — Catalyst System Efficiency Below Threshold (Bank 1): exhaust leak check -> upstream vs downstream O2 sensor waveform switching frequency (`< 0.5 Hz` steady vs mirroring) -> fuel-trim/misfire root cause check -> converter replacement.
2. **`P0171`** — System Too Lean (Bank 1): freeze-frame `LTFT + STFT > +10%` -> idle vs `2,500 RPM` trim split (high idle / drops at load = vacuum leak; rises under load = fuel pressure/MAF) -> smoke test & fuel pressure gauge (`spec PSI`).
3. **`P0174`** — System Too Lean (Bank 2): paired with `P0171` (common intake/MAF/fuel supply) vs isolated Bank 2 (Bank 2 intake runner gasket, exhaust leak pre-O2, Bank 2 injector balance).
4. **`P0300`** — Random/Multiple Cylinder Misfire Detected: Mode $06 cylinder misfire counters -> fuel pressure & volume check -> secondary ignition/coil dwell + spark plug gap -> relative compression / leak-down test.
5. **`P0455`** — Evaporative Emission System Leak Detected (Large Leak): fuel cap seal inspection -> EVAP vent valve `12V` actuation seal test -> low-pressure EVAP smoke test (`0.5–1.0 PSI`) -> purge valve stuck-open vacuum check.
6. **`P0442`** — Evaporative Emission System Leak Detected (Small Leak): fuel cap gasket -> ultrasonic/smoke inspection of filler neck, canister O-rings, purge/vent solenoid seals (`0.040"` orifice equivalent).
7. **`P0128`** — Coolant Thermostat (Coolant Temp Below Thermostat Regulating Temp): infrared temp gun at upper radiator hose vs ECT PID (`195°F / 90°C` warm-up curve) -> ECT sensor resistance check -> stuck-open thermostat replacement.
8. **`P0401`** — Exhaust Gas Recirculation Flow Insufficient Detected: vacuum/stepper EGR actuation at idle (engine should stumble/stall) -> DPFE/MAP delta check -> clogged intake manifold EGR passages & valve pintle.
9. **`P0340`** — Camshaft Position Sensor "A" Circuit (Bank 1): `5V` reference & ground multimeter check at sensor connector -> signal waveform/hall toggle check -> timing chain/belt correlation & reluctor wheel inspection.
10. **`P0562`** — System Voltage Low: battery resting OCV (`>= 12.4V`) -> alternator output at `2,000 RPM` (`13.8V–14.7V`) -> B+ and ground voltage-drop test (`< 0.5V`) -> parasitic draw check.
11. **`C0035`** — Left Front Wheel Speed Sensor Circuit: scan-tool WSS live km/h comparison -> multimeter sensor resistance/bias voltage (`1.1–1.6 kΩ` passive / `7–14 mA` active) -> tone ring debris/air gap & harness flex test.
12. **`U0100`** — Lost Communication With ECM/PCM "A": DLC Pin 16 (`12V`) & Pins 4/5 (`< 0.1V` ground drop) -> Pin 6–14 CAN termination (`60Ω`) -> CAN-H (`2.6–3.5V`) / CAN-L (`1.5–2.4V`) bias voltage -> ECM main relay power/ground check.

---

## Pillar 4: Full Commercial Adapter Hydration (`KnowledgeAndLaborProvider`)

### 4.1 Verified Codebase Baseline
- `packages/contracts/src/adapters.ts:133–146` defines `KnowledgeAndLaborProvider` with:
  - `searchLaborTimes(q, ctx)`
  - `lookupDtc(code, ymm?)`
  - `searchLocalManuals?(shopId, query, ymm?)`
  - `buildExternalDeepLinks(vehicle, dtc?)`
- `apps/adapters/src/providers/labor-data.ts` implements `MotorDaasAdapter` (`https://api.motor.com`), `AutodataAdapter` (`https://api.autodata-group.com`), and `HaynesProAdapter` (`https://api.haynespro.com`), enforcing `assertOfficialLaborApiOnly(this.baseUrl)` (`lines 16–39`, blocking `alldata.com`, `prodemand.com`, `identifix.com`, `chiltonlibrary.com`, `charm.li` with `403 SCRAPING_FORBIDDEN`) and throwing `PartnerCredentialsRequiredError` (`428 PARTNER_CREDENTIALS_REQUIRED`) when shop credentials are missing.
- `apps/api/src/routes/data-hub.ts:400–505` resolves credentials via `loadDecryptedIntegrationCredentials(client, ctx, shopId, provider)` from `shop_integrations` (with env var fallback) and exposes `428 PARTNER_CREDENTIALS_REQUIRED` cleanly.

### 4.2 Contract & Adapter Extensions
1. **New DTOs & `KnowledgeAndLaborProvider` Methods (`packages/contracts/src/adapters.ts` & `v114.ts`):**
   - `CommercialProcedureEntry`: `{ source, procedureId, title, systemCategory, estimatedHours, specialTools, torqueSpecs, cautions, steps, isSandbox, sandboxWarning? }`
   - `CommercialWiringDiagramEntry`: `{ source, diagramId, title, systemCategory, format: 'SVG' | 'LINK', svgContent?, pinouts, wireLegend, isSandbox, sandboxWarning? }`
   - `CommercialComponentLocationEntry`: `{ source, componentId, componentName, locationSummary, accessNotes, connectorPinCount?, connectorLabel?, isSandbox, sandboxWarning? }`
   - Extend `KnowledgeAndLaborProvider` with optional/hydrated methods:
     - `getRepairProcedure?(q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' }, ctx: CommercialLaborTenantCtx, shopCreds?: ShopCreds | ShopVendorCreds): Promise<CommercialProcedureEntry[]>`
     - `listWiringDiagrams?(q: { vin?: string; ymm: VehicleYmm; system?: string; mode?: 'LIVE' | 'SANDBOX' }, ctx: CommercialLaborTenantCtx, shopCreds?: ShopCreds | ShopVendorCreds): Promise<CommercialWiringDiagramEntry[]>`
     - `getComponentLocations?(q: { vin?: string; ymm: VehicleYmm; keyword: string; mode?: 'LIVE' | 'SANDBOX' }, ctx: CommercialLaborTenantCtx, shopCreds?: ShopCreds | ShopVendorCreds): Promise<CommercialComponentLocationEntry[]>`
2. **`LIVE` vs `SANDBOX` Hydration Behavior (`apps/adapters/src/providers/labor-data.ts`):**
   - **`LIVE` Mode (Default):** Calls `resolveCreds(ctx, shopCreds)`. If credentials are missing in `shop_integrations` and environment, throws `PartnerCredentialsRequiredError` (**HTTP `428 PARTNER_CREDENTIALS_REQUIRED`**). When configured, calls official commercial REST endpoints (`api.motor.com`, `api.autodata-group.com`, `api.haynespro.com` — always validated by `assertOfficialLaborApiOnly`), sanitizes any returned `svgContent` through `validateAndSanitizeWiringSvg` (rejecting unsafe SVG payloads with `422 UNSAFE_SVG_CONTENT`), and returns normalized DTOs.
   - **`SANDBOX` Preview Mode (Explicit Opt-In):** When `mode === 'SANDBOX'`, skips external partner HTTP calls and returns deterministic, clearly badged synthetic preview entries (`isSandbox: true`, `sandboxWarning: 'SANDBOX PREVIEW — NOT LIVE COMMERCIAL OEM DATA'`) referencing safe generic procedure/schematic/location previews so shops and E2E tests can verify the hydration pipeline offline without partner API keys.
   - **API Route (`POST /v1/repair-info/commercial/hydrate`):** Reads `shop_integrations` under `runTenantTx`, returns `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without keys, or executes the selected `resolveLaborDataAdapter(provider)` method in `LIVE` (with keys) or `SANDBOX` (explicit opt-in), surfacing `is_sandbox` and `sandbox_warning` clearly in the UI.

---

## Cross-Cutting Guardrails & Integration Map

1. **`DEBRAND_CLEAN` & Copyright Firewall (`17 U.S.C. § 102(b)`):**
   - All bundled SVGs, SOP templates, DTC diagnostic trees, and `SANDBOX` adapter previews MUST pass `DEBRAND_CLEAN` (zero banned demo strings across `apps/web/src`, `apps/api/src`, `apps/worker/src`, `apps/adapters/src`, `packages/contracts/src`, `packages/db/src/data`, and `tests/`) and contain zero proprietary OEM repair prose or copyrighted schematics.
2. **Seed Isolation (`packages/db/src/seed.ts`):**
   - **Leave `seedTwoShops()` 100% untouched** (`1` Shop A customer, `100` ROs, `210` line items invariant enforced by `tests/rls/rls-penetration.test.ts:76–88`).
   - Seed global built-in wiring SVGs, SOP templates, DTC diagnostic trees (`shop_id IS NULL`), and Shop A demo `confirmed_fixes` only in `seedV114DemoExtras` / demo extra seeding.
3. **UI Surfaces & Deep Links (`apps/web`):**
   - Add **`Repair Info`** (`href="/counter/repair-info"`, `data-testid="nav-repair-info"`) to `CounterShell.tsx` featuring three focused tabs/zones:
     - `Z57`: Interactive Wiring Diagram & Pinout Viewer (`InteractiveWiringViewer.tsx` + Shop SVG Upload with `422 UNSAFE_SVG_CONTENT` guard + Pinout Drawer)
     - `Z58`: Step-by-Step Repair Procedure & Torque Workspace (SOP library, FSM Import from `shop_fsm_documents`, per-RO step check-offs & actual torque reading recorder)
     - `Z59`: Confirmed Fixes & DTC Diagnostic Trees (pass/fail interactive decision tree, shop `confirmed_fixes` search, 1-click "Add Confirmed Fix to RO Estimate", and Commercial Adapter Hydration panel with `LIVE` `428` vs `SANDBOX` preview)
   - Add deep links into `/counter/repair-info?ro_id=...&make=...&model=...&year=...&dtc=...` from `/counter/ro/[id]` (`VehicleQuickSpecsCard` / RO header), `/bay` (`BayWorkbench.tsx` Repair Info modal), and `/bay/dvi/[roId]` (`DviBuilder.tsx` DTC cards).
4. **PostgreSQL RLS & Query Performance (`0014`):**
   - All 5 new tables (`repair_wiring_diagrams`, `repair_procedures`, `ro_procedure_progress`, `dtc_diagnostic_trees`, `confirmed_fixes`) MUST enable and `FORCE ROW LEVEL SECURITY`, revoke all privileges from `om_portal`, and use composite + `pg_trgm` GIN indexes verified under `EXPLAIN ANALYZE` (`< 15 ms`, zero `Seq Scan`).
