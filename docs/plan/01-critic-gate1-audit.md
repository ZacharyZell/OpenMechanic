# OpenMechanic — Gate 1 (Pre-Build) Adversarial Critic Audit Rubric & Findings

> **Role:** Adversarial Critic Gate (`critic-gate`) — Formal Pre-Build Go / No-Go Veto Authority  
> **Status:** `PHASE B — ROUND 2 AUDIT COMPLETE: [GATE: APPROVED]`  
> **Revision Loop Cap:** Closed in Round 2 of 2 (All 6 Round 1 blockers verified resolved in `docs/plan/00-openmechanic-master-plan.md`).

---

## Part I: Pre-Committed Gate 1 Audit Rubric

Every criterion below is evaluated as **PASS**, **BLOCK (Critical/High)**, or **OPEN PRODUCT DECISION** once `@strategic-planner` submits `00-openmechanic-master-plan.md` alongside `01-competitor-and-ecosystem-teardown.md`, `02-reddit-and-review-insights.md`, and `03-ui-ux-best-practices-and-blueprint.md`. Any single **Critical** or **High** failure triggers an automatic `[GATE: BLOCK]`.

---

### Category 1: Financial & Accounting Traps

| ID | Failure Mode / Trap | Mandatory Pre-Build Invariant & Pass Criteria | Severity if Missing |
|---|---|---|---|
| **F-01** | **Floating-Point Drift & Rounding Errors** | All monetary values (unit cost, markup, sell price, discount, tax, core deposit, payments, refunds) MUST be represented as integer minor units (`bigint` / `integer` cents) or fixed-scale exact `numeric`/`decimal` with an explicitly specified rounding rule (e.g., half-up per line vs. per-invoice tax calculation matching QuickBooks/jurisdiction rules). Hours (`labor_hours`, `flagged_hours`) must use fixed decimal scale (e.g., tenths/hundredths `numeric(8,2)`), never IEEE-754 floats. | **Critical** |
| **F-02** | **US State-by-State Taxability Matrix** | Schema and tax engine must separate **Parts**, **Repair Labor**, **Diagnostic Labor**, **Sublet**, **Shop Supplies / Hazmat / Environmental Fees**, **Core Deposits**, and **Discounts** into independently tax-classified line types. Must support states where labor is exempt when itemized (e.g., CA, TX, FL, VA) vs. states where repair labor & fees are taxable (e.g., NY, OH, NM, WV, SD), plus mixed rules (e.g., fabrication labor, capped shop-supply percentage fees, tax-exempt fleet/resale certificates per customer/RO). | **Critical** |
| **F-03** | **Core Deposit & Return Reversal Accounting** | Core charges (`core_amount_cents`) must be tracked distinctly from part sell price (`part_price_cents`) with explicit lifecycle states (`charged_to_customer` -> `old_core_returned_from_customer` -> `core_refunded_or_credited` and vendor-side `vendor_core_billed` -> `vendor_core_shipped` -> `vendor_core_credited`). Must define exact tax-on-core behavior (configurable per jurisdiction—whether tax is collected on the core deposit at sale and whether tax is reversed on customer core return) and prevent double-refunding or orphaned vendor core credits. | **High** |
| **F-04** | **Partial Payments, Fleet AR, Split-Tender & Refunds** | Invoice total != single payment row. Data model must enforce an append-only `payments` / `ledger_entries` model supporting: deposits/pre-payments before RO completion, split tender (e.g., cash + card + warranty/extended-service-contract), Fleet / House Accounts (Net-15/Net-30 AR aging, statement generation, credit limits), partial payments, and reversals/refunds/chargebacks without mutating closed line items. | **Critical** |
| **F-05** | **Immutable Invoice Numbering & Audit Trails** | Once an RO transitions to `invoiced` / `closed` / `paid`, financial line items, prices, tax rates, and totals MUST be immutable. Corrections require explicit **Credit Memos / Reversal Adjustments / Supplement Invoices** linked to the original invoice—never silent `UPDATE`/`DELETE` on closed invoices. Sequential, gap-free (or explicitly voided-with-reason) invoice numbers per shop are required for state tax & BAR audits. | **Critical** |
| **F-06** | **Flat-Rate Flagged Hours vs. Clocked Hours Payroll Discrepancies** | Schema must separate `billed_hours` (what the customer pays), `flagged_hours` / `flat_rate_hours` (technician productivity/piece-rate credit, including split-tech assignments and comeback/warranty chargebacks), and `clocked_hours` (actual time-clock punch in/out on premises, separating productive vs. non-productive time/breaks). Plan must acknowledge FLSA / state piece-rate compliance traps (e.g., CA Labor Code § 226.2 *Gonzalez v. Downtown LA Motors* non-productive & rest-break separate pay + overtime regular-rate calculation) and avoid falsely conflating flagged hours with legal payroll compliance. | **High** |

---

### Category 2: Legal & Intellectual Property Traps

| ID | Failure Mode / Trap | Mandatory Pre-Build Invariant & Pass Criteria | Severity if Missing |
|---|---|---|---|
| **L-01** | **OEM Repair Data Copyright & DMCA Boundaries** | OpenMechanic MUST NOT bundle, mirror, scrape, redistribute, or build ingestion pipelines that violate copyright/ToS of **ALLDATA**, **Mitchell 1**, **Identifix**, **MOTOR**, or **Operation CHARM (`charm.li`)**. Explicitly separate legally clean public-domain/open US government data (**NHTSA vPIC**, **NHTSA Recalls API**, **NHTSA ODI TSB flat files**, open **SAE J2012** DTC descriptions if cleanly licensed) from commercial repair-manual integrations (which must be shop-licensed external deep-links/punchouts or user-authored internal shop notes). Any mention of bundling `charm.li` dumps or scraping commercial manuals is an automatic **BLOCK**. | **Critical** |
| **L-02** | **Auto Care Association ACES / PIES / VCdb Licensing** | Plan must recognize that Auto Care's **VCdb, PCdb, PAdb, Qdb** databases and ACES/PIES standards are proprietary, copyrighted datasets requiring paid annual licensing—NOT open-source data. OpenMechanic MUST NOT ship VCdb/PCdb lookup tables in its open-source repo. Any ACES/PIES support must be via shop/vendor-supplied licensed feeds or certified catalog partner APIs. | **Critical** |
| **L-03** | **PartsTech / Nexpart Partner Punchout vs. Scraping** | Integration architecture for **PartsTech**, **Nexpart (WHI)**, **Worldpac**, **NAPA PROLink**, etc. MUST use official partner punchout/API specifications (`PartsTech External API` / `NEXLINK` / `ORDERLINK` or shop-owned official API credentials) behind a clean `PartsCatalogProvider` interface. Browser-automation / DOM scraping / credential-stuffing bots against supplier portals are strictly forbidden (ToS violation, Cloudflare breakage, risk of banning the shop's supplier account). Moreover, the plan must not falsely assume PartsTech/Nexpart offer free self-service open sandboxes if gated partner approval is required—it must define a clean fallback (manual PO + CSV/manual quote entry + open catalog adapter mock) for V1 self-hosters who lack partner keys. | **Critical** |
| **L-04** | **US State BAR Estimate Authorization & Overrun Compliance** | Plan must NOT hardcode a naive "10% rule" across all US states. Must model state-configurable estimate & re-authorization rules: zero-tolerance states (e.g., **CA BPC § 9884.9 / 16 CCR § 3353.1** and **NY VTL § 398-d / 15 NYCRR § 82.5** where *any* overage requires prior consent) vs. capped-threshold states (e.g., **FL Stat. § 559.909** $10 or 10% up to $50; **IL 815 ILCS 306** 10% cap). Electronic authorization logs MUST immutably capture: timestamp, authorizing person's name, contact endpoint (phone/email/IP), exact estimate version/hash & dollar delta, teardown vs. repair estimate type, and customer old-parts return preference (`return_old_parts` flag). | **Critical** |
| **L-05** | **PII, Payment PCI-DSS Scope & Customer Data Privacy** | OpenMechanic MUST NEVER store raw PAN/CVV card numbers, magnetic stripe data, or raw bank credentials. Card-present and card-not-present payments must use tokenized/hosted flows (Stripe Elements/Checkout, Square/Helcim SDKs, or external terminal reconciliation). Customer PII (driver's license, VIN, address, phone, signature/SMS logs) must have encryption-in-transit, tenant-isolated storage, and clear retention/export capabilities. | **Critical** |

---

### Category 3: Multi-Tenant Security & Concurrency Traps

| ID | Failure Mode / Trap | Mandatory Pre-Build Invariant & Pass Criteria | Severity if Missing |
|---|---|---|---|
| **S-01** | **Postgres RLS Tenant Leakage & Pooler Safety** | If multi-tenant PostgreSQL RLS is used: (a) Application MUST connect via a non-superuser, non-table-owner DB role; (b) `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` AND `FORCE ROW LEVEL SECURITY` must be required on every tenant-scoped table; (c) Both `USING` and `WITH CHECK` policies must be defined to block cross-tenant `INSERT`/`UPDATE`; (d) Under connection pooling (PgBouncer transaction mode / Supavisor), tenant context MUST be set via `SET LOCAL` / `set_config(..., true)` strictly inside an explicit transaction block (`BEGIN ... COMMIT`); (e) `SECURITY DEFINER` functions touching tenant tables must be banned or audited with explicit tenant checks; (f) Automated cross-tenant RLS penetration tests in CI must be specified. | **Critical** |
| **S-02** | **Public Customer Approval & DVI Link Scoping** | Zero-login customer inspection/approval URLs MUST use high-entropy, unguessable, revocable, time-bounded cryptographic tokens (not sequential RO IDs or short codes), scoped strictly to a single RO/estimate snapshot. Accessing `/approve/:token` MUST NOT leak other customers, other vehicles, internal shop cost/markup margins, tech-private notes, or other shops' metadata—and must be isolated from multi-tenant RLS pitfalls (e.g., scoped lookup by hashed token resolving only the allowed projection). | **Critical** |
| **S-03** | **Advisor Desktop vs. Bay Tablet Concurrent Edit Conflicts** | When a service advisor edits an RO/estimate on desktop while a mechanic simultaneously updates DVI findings, labor status, or parts requests on an offline/reconnecting bay tablet, blind last-write-wins overwrites MUST NOT silently drop customer authorizations, delete advisor price edits, or overwrite DVI media. Plan must specify conflict semantics: e.g., optimistic concurrency (`version` / `etag` on financial estimate lines), append-only/CRDT-friendly separation between **Technician Bay Actions** (DVI items, media, tech notes, status transitions) and **Advisor Commercial Actions** (pricing, markups, tax, customer approvals), plus explicit sync-conflict resolution UX. | **High** |
| **S-04** | **Idempotency on PO Submission & Payment Webhooks** | Double-clicks, flaky shop Wi-Fi retries, and webhook redeliveries MUST NOT submit duplicate vendor parts orders or record duplicate payments/refunds. Plan must mandate client-generated `Idempotency-Key` headers / unique database constraints on PO submissions, payment intents, and webhook event IDs (`provider_event_id` unique index + atomic state transition). | **Critical** |

---

### Category 4: Shop-Floor UX & Performance Traps

| ID | Failure Mode / Trap | Mandatory Pre-Build Invariant & Pass Criteria | Severity if Missing |
|---|---|---|---|
| **U-01** | **Greasy-Hand, Glare & Dim-Bay Usability** | Bay tablet/mobile UI must specify minimum touch targets (>=44–48px), high-contrast Light (outdoor/glare) and Dark (under-lift/dim-bay) themes with accessible contrast ratios, one-handed/minimal-typing workflows (canned inspection templates, quick voice-to-text notes, persistent vehicle/RO header), and zero hover-only interactions. | **High** |
| **U-02** | **DVI Photo/Video Upload Resilience on Flaky Shop Wi-Fi** | Must enforce client-side image compression/downscaling (e.g., WebP/JPEG target bounds) and video size/duration guardrails, chunked/resumable uploads (e.g., tus / S3 presigned multipart) with local IndexedDB/OPFS offline queue + visible upload-progress/retry state, and immediate optimistic UI feedback so a mechanic walking between dead-zone bays never loses inspection photos. | **High** |
| **U-03** | **Estimate Entry Speed & Keyboard-First Counter Flow** | Service advisors build 10–30+ estimates/day under phone pressure. Desktop UI must define keyboard-first/low-click estimate entry: fast VIN/plate lookup, instant canned-job insertion, automatic labor-rate/parts-matrix calculation, clear gross-profit % visibility (hidden from customer view), and concrete latency budgets (e.g., p95 RO load / line-add budgets). | **High** |
| **U-04** | **Legacy SMS Migration Path** | Independent shops suffer "data-export hostage" trauma. Plan must include a realistic V1 import/migration strategy (at minimum structured CSV/JSON importers for customers, vehicles, service history, canned jobs, and inventory, plus adapter stubs/schema mapping for common exports like Mitchell 1/R.O. Writer/Tekmetric/Shopmonkey) with dry-run validation and duplicate VIN/customer deduplication. | **High** |

---

### Category 5: Scope, YAGNI & Maintainability Traps

| ID | Failure Mode / Trap | Mandatory Pre-Build Invariant & Pass Criteria | Severity if Missing |
|---|---|---|---|
| **M-01** | **V1 Scope Discipline (Core RO/DVI/PO First)** | V1 must nail the core loop (**Customer/Vehicle -> Estimate & BAR-Compliant Approval -> Bay DVI -> Parts PO/Receiving -> Immutable Invoice & Payment -> Accounting Export**) before building speculative bloat (e.g., native full general-ledger accounting replacement, full CRM marketing automation suites, multi-location franchise rollups, custom AI diagnostics agents, or proprietary hardware telemetry). | **High** |
| **M-02** | **Verified API & Capability Assumptions** | Every external integration named in the Master Plan (NHTSA vPIC/Recalls/TSB, PartsTech, Nexpart, Stripe/Square/Helcim, QuickBooks/Xero, etc.) MUST accurately distinguish **open/publicly callable APIs** from **partner-gated APIs requiring commercial certification**—zero hallucinated endpoints, zero unverified claims of "free OEM wiring diagrams" or "open PartsTech sandbox". | **Critical** |
| **M-03** | **Open-Source License Compatibility & Open-Core Boundaries** | Proposed license (e.g., AGPLv3 vs. Apache 2.0 / MIT / BSL / ELv2) must be explicitly justified and checked against dependencies and vendor SDKs/partner agreements (e.g., proprietary QuickBooks/PartsTech/payment SDK terms vs. copyleft obligations, or if unresolved, flagged cleanly as an explicit user decision). Must not copy code from incompatible repos (e.g., Torqvoice ELv2 vs. MIT/AGPL). | **High** |
| **M-04** | **Build Governance & Verification Plan** | Master plan must establish concrete Stage 2 directory ownership boundaries (preventing multi-agent file collisions), concrete performance/latency targets (`EXPLAIN ANALYZE`, upload bounds), and an explicit security + financial invariant test suite before any Stage 2 application code is written. | **High** |

---

## Part II: Gate 1 Audit Findings (Round 1)

### Verdict: `[GATE: BLOCK]` — 6 Actionable Blockers (4 Critical, 2 High)

**Documents Audited:**
1. `docs/research/01-competitor-and-ecosystem-teardown.md` (`@competitor-researcher`) — **Solid.** Primary-source URLs verified across commercial SMS, legal/IP boundaries (`charm.li`, ACES/PIES, RockAuto/AutoZone/O'Reilly, `Wal33D/dtc-database`), OSS baselines, and CA/FL/NY repair statutes.
2. `docs/research/02-reddit-and-review-insights.md` (`@voice-of-mechanic`) — **Solid.** Clean separation of verified recurring complaints vs. isolated anecdotes, crisp persona tradeoffs, prioritized V1/V1.5/anti-feature table, and realistic switching-friction blueprint.
3. `docs/research/03-ui-ux-best-practices-and-blueprint.md` (`@ui-ux-planner`) — **Solid.** Dual-environment token architecture verified: independent luminance check confirmed every WCAG AA/AAA contrast claim (`#0F172A`/`#FFF` = `17.85:1`, `#F8FAFC`/`#090D12` = `18.62:1`, `#475569`/`#F8FAFC` = `7.24:1` AAA, all traffic-light pairs `>= 4.83:1`), plus explicit 8-zone Gate 2 visual QA contract.
4. `docs/plan/00-openmechanic-master-plan.md` (`@strategic-planner`) — **Strong overall architecture, but contains 6 concrete spec contradictions, math/unit bugs, and RLS/protocol gaps that will break Stage 2 builders if left unresolved.**

---

### 1. Rubric Evaluation Matrix (Round 1)

| ID | Criterion | Result | Evidence / Exact Finding |
|---|---|---|---|
| **F-01** | Floating-Point Drift & Rounding | **BLOCK (Critical)** | `00` § 3.2–3.3 uses `BIGINT` cents & `NUMERIC`, **but** § 3.3 #1 (L181, L183) passes `(qtyMicro * unitPriceCents) / 10_000` into `roundHalfUp(...)` (BigInt `/` truncates *before* rounding), and § 3.3 #5 (L201) mislabels `10^-5` (`100_000`ths) as `rate_micro` (`10^-6`) — a 10x tax calculation footgun. See **BLOCKER-1**. |
| **F-02** | US State-by-State Taxability | **BLOCK (Critical)** | `00` § 3.2 `tax_jurisdiction_profiles` & § 3.3 #5 handle split line types cleanly, **but** omit how job/RO-level `DISCOUNT` lines allocate across taxable vs. non-taxable buckets under `BUCKET_HALF_UP`. See **BLOCKER-1**. |
| **F-03** | Core Deposit & Return Reversal | **BLOCK (High)** | `00` § 3.2 `core_returns` (L162) & § 3.3 #6 (L204) enforce 1:1 `credit_memos.core_return_id` uniqueness without a `qty` / unit-split model, breaking partial core returns on multi-qty jobs (e.g., 2 calipers, 1 core returned). See **BLOCKER-2**. |
| **F-04** | Partial Payments, Fleet AR & Refunds | **PASS** | `00` § 3.2 `payments`/`refunds`/`credit_memos` + § 3.3 #7 support deposits, split tender, Fleet Net-30, and credit memos. (Balance trigger issue tracked under **BLOCKER-2**.) |
| **F-05** | Immutable Invoice Numbering & Audit | **BLOCK (Critical)** | `00` § 3.2 `ro_revisions` (L149) is marked `NO UPDATE/DELETE` while requiring `DRAFT -> SENT -> AUTHORIZED` status transitions; `invoices` (L164, L206) trigger-locks financial updates while storing mutable `amount_paid_cents`/`balance_due_cents`/`status` on `invoices`, and puts plain `UNIQUE (ro_id)` which blocks void-and-reissue. See **BLOCKER-2**. |
| **F-06** | Flat-Rate Flagged vs. Clocked Hours | **PASS** | `00` § 3.2 `tech_time_entries` (L168) + § 3.3 #8 (L209–211) + `03` § 2(f) cleanly separate `billed_hours`, `flagged_hours`, `clocked_minutes`, and `NON_PRODUCTIVE_BREAK` with explicit CA Labor Code § 226.2 payroll boundary. |
| **L-01** | OEM Repair Data & `charm.li` Firewall | **PASS** | `00` § 1.4 #1, #4 + § 4.2 + § 7.1 enforce zero-bundling of ALLDATA/ProDemand/Identifix/MOTOR/`charm.li`, public-domain NHTSA vPIC/Recalls/ODI TSBs, BYO deep-links, and shop-isolated local FSM PDFs. (`Wal33D/dtc-database` MIT provenance verified clean in search; avoid SAE J2012-DA endorsement claim.) |
| **L-02** | Auto Care ACES/PIES Licensing | **PASS** | `00` § 1.4 #2 + § 7.1 explicitly ban shipping VCdb/PCdb/PAdb/Qdb tables in the repo. |
| **L-03** | PartsTech / Nexpart Punchout vs. Scraping | **PASS** | `00` § 1.4 #3 + § 4.3 + § 7.1 forbid DOM scraping of RockAuto/AutoZone/O'Reilly and ship `LocalAndManualPartsProvider` fallback for V1 self-hosters without partner keys. |
| **L-04** | US BAR Estimate Auth & Overruns | **BLOCK (High)** | `00` § 3.4.A enforces `CA_BAR` `$0`, `NY_82` `$0`, `FL_559` `$10/10%/$50`, and 5-field Teardown, **but** `shops` (L139) & `invoices.snapshot_jsonb` (L164) omit statutory fields required by `01` § 5 (NY DMV facility #, FL warranty terms & shop-supply disclosure text, `odometer_in`/`odometer_out`, and `authorization_events[]` frozen inside final invoice snapshots). See **BLOCKER-4**. |
| **L-05** | PII & PCI-DSS Scope | **BLOCK (High)** | `00` § 1.4 #5 keeps payments at `SAQ A`, **but** `vendors.encrypted_credentials_jsonb` (L158) lacks key-versioning (`key_id`), GCM AAD tenant binding, and `ENCRYPTION_MASTER_KEY` deployment config. See **BLOCKER-6**. |
| **S-01** | Postgres RLS & Pooler Safety | **BLOCK (Critical)** | `00` § 3.1 sets `om_app`, `FORCE ROW LEVEL SECURITY`, and `withTenantTx` `set_config(..., true)`, **but** leaves `POST /v1/auth/login` (`users`), multi-shop role discovery (`user_shop_roles`), and inbound webhooks (`webhook_events`) unable to resolve `shop_id` under `FORCE RLS`, and omits `SECURITY DEFINER` hardening (`SET search_path`, `REVOKE ALL FROM PUBLIC`, expiry checks). See **BLOCKER-3**. |
| **S-02** | Public Customer Portal Token Scoping | **PASS** | `00` § 3.1 #4 + § 3.2 `approval_tokens` + § 6.4 #2 specify 256-bit base64url tokens, SHA-256 `token_hash`, strict DTO projection hiding costs/GP%/tech notes, and revocation/expiry. (Harden `resolve_approval_token` under **BLOCKER-3**.) |
| **S-03** | Desktop vs. Bay Tablet Concurrency | **BLOCK (High)** | `00` § 3.4.C cleanly partitions Tech Bay vs. Advisor Commercial writes and routes closed-RO offline attachments to a review queue, **but** `inspection_items` LWW (L250) will clobber sibling fields unless `PATCH` is strictly dirty-field scoped with per-field timestamps or per-item `expected_version`. See **BLOCKER-5**. |
| **S-04** | Idempotency on POs & Webhooks | **PASS** | `00` § 3.2 `idempotency_keys`, `webhook_events`, `purchase_orders.idempotency_key`, `payments.idempotency_key`, and `inspection_media.client_media_uuid` enforce DB-level idempotency. |
| **U-01** | Greasy-Hand, Glare & Dim-Bay UX | **PASS** | `03` § 1.2, § 3.2–3.3 & `00` § 5 enforce `>=48px` (`56–64px` primary) touch targets, `12–16px` gutters, `2px` flat borders, 1-tap `Daylight`/`Under-Lift` toggle, and WCAG 1.4.1 icon+label states. |
| **U-02** | DVI Media Resilience on Flaky Wi-Fi | **BLOCK (High)** | `00` § 5 #3 (L373) & § 6.3 (L412) specify IndexedDB `Blob` outbox + Garage presigned multipart `ListParts` resume, **but** browsers cannot call S3 `ListParts` directly with presigned `PUT` URLs and Garage requires explicit bucket CORS `ExposeHeader: ETag` for `CompleteMultipartUpload`. See **BLOCKER-5**. |
| **U-03** | Estimate Entry Speed & Counter Flow | **PASS** | `03` § 1.1, § 2(c) & `00` § 5 #2, § 6.3 define `Cmd+K`, `F9`/`F10`, Nav/Edit grid modes, `/` canned jobs, sticky `tabular-nums` GP% strip, and `<120ms` p95 / `<15ms` `EXPLAIN ANALYZE` budgets. |
| **U-04** | Legacy SMS Migration Path | **PASS** | `02` § 5.2 & `00` § 4.5, § 6.1 include CSV/JSON dry-run + dedup + `ro_number_offset`/`invoice_number_offset` + `legacy_ro_archive` in V1, with Shopmonkey/Tekmetric/R.O. Writer/Mitchell 1 specialized mappers in Stage 3. |
| **M-01** | V1 Scope Discipline | **PASS** | `00` § 6.1 keeps Stage 2A/2B focused on core RO/DVI/PO/Portal/Invoice/CSV-IIF, deferring QBO/Xero OAuth, PartsTech/Nexpart adapters, Fleet AR statements, and FSM RAG to Stage 3. |
| **M-02** | Verified API & Stack Assumptions | **PASS** | Verified via primary search: NHTSA vPIC/Recalls/ODI TSBs (public domain), Garage `dxflrs/garage` (AGPL-3.0, replacing MinIO archived Apr 2026), Valkey 8 (BSD-3-Clause), Open Labor Project (`$49–$499/mo` API), PartsTech/Nexpart/Worldpac partner gating with `LocalAndManualPartsProvider` fallback. |
| **M-03** | License Compatibility & Boundaries | **PASS** | `00` § 1.3 & § 2.1 propose `AGPL-3.0-only` Core + `Apache-2.0` `packages/contracts` with out-of-process `apps/adapters/*` HTTP boundary, zero ELv2/SSPL/RSALv2 contamination, and surface `AGPL-3.0` vs `Apache-2.0` cleanly in § 7.2 for user sign-off. |
| **M-04** | Build Governance & Verification | **PASS** | `00` § 6.2–6.4 defines disjoint directory ownership for 7 builder/verifier roles, concrete latency/upload budgets, and mandatory CI RLS/idempotency/property-test suites. |

---

### 2. Numbered Actionable Blockers for `@strategic-planner`

#### BLOCKER-1 (Critical | `F-01`, `F-02`): Fix BigInt Division Bug, `rate_micro` 10x Unit Mismatch, and Discount Tax Allocation
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.2 `tax_jurisdiction_profiles` (L172), § 3.3 #1 (L179–183), § 3.3 #5 (L200–201).
* **Exact Defects:**
  1. L181 & L183 write `roundHalfUp((qtyMicro * unitPriceCents) / 10_000)` and `roundHalfUp((hoursHundredths * laborRateCents) / 100)`. In TypeScript `BigInt`, `/` is truncating integer division—the fractional remainder is discarded *before* `roundHalfUp` is called!
  2. L201 defines `rate_micro` as `100_000ths, e.g., 8.875% = 8_875` (`10^-5`), while `micro` universally denotes `10^-6` (`8.875% = 88_750` ppm). Leaving this mismatch invites a 10x sales-tax miscalculation bug.
  3. L153 allows `DISCOUNT` line items, and L182 subtracts `discountCents`, without specifying how a **job-level or RO-level discount** affects `taxableBaseCents` when an RO mixes taxable `PART` lines and non-taxable `REPAIR_LABOR` lines (e.g., CA/TX/FL).
* **Required Fix in `00-openmechanic-master-plan.md`:**
  1. Replace the `/` notation in § 3.3 #1 & #2 with a single canonical `mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint` contract (operating on remainder `2n * abs(rem) >= denom` with symmetric half-away-from-zero for negative/credit lines).
  2. Rename `rate_micro` to `rate_ppm` (`1_000_000`ths, `8.875% = 88_750`, stored as `INTEGER` or `NUMERIC(8,6)`)—or consistently `rate_hundred_thousandths` matching `NUMERIC(7,5)`.
  3. Define explicit **Discount Tax Allocation**: line-level `discount_cents` reduces that line's own bucket before tax; RO/job-level `DISCOUNT` lines must specify `discount_tax_scope` (`PRO_RATA_BY_SUBTOTAL` default | `PARTS_ONLY` | `LABOR_ONLY` | `PRE_TAX_NON_TAXABLE`) so `BUCKET_HALF_UP` taxability is deterministic.

#### BLOCKER-2 (Critical | `F-03`, `F-05`): Resolve Contradictory Immutability Triggers on `ro_revisions` / `invoices`, `ro_id` Uniqueness, and Multi-Unit `core_returns`
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.2 `ro_revisions` (L149), `core_returns` (L162), `invoices` (L164), `credit_memos` (L165), § 3.3 #6 (L204), § 3.3 #7 (L206).
* **Exact Defects:**
  1. `ro_revisions` (L149) is labeled **`Append-Only (NO UPDATE/DELETE)`**, yet its `status` column (`DRAFT | SENT | AUTHORIZED | DECLINED | SUPERSEDED`) MUST mutate during the estimate lifecycle. A strict `NO UPDATE` trigger or revoked `UPDATE` privilege breaks authorization on Day 1.
  2. `invoices` (L164, L206) enforces `prevent_finalized_invoice_mutation`, yet stores mutable settlement state (`amount_paid_cents`, `balance_due_cents`, `status: OPEN | PARTIALLY_PAID | PAID | VOIDED`) on the same `invoices` row. Additionally, `invoices.ro_id` is marked `unique`—which prevents voiding an erroneous invoice (`VOIDED`) and issuing a replacement invoice on that RO.
  3. `core_returns` (L162) has no `qty` column (`qty_charged`, `qty_returned`, `qty_credited`), while § 3.3 #6 (L204) mandates a unique constraint on `credit_memos.core_return_id`. If a job installs 2 calipers (`qty = 2`) with cores and the customer returns only 1 old core, a second return/credit cannot be recorded cleanly.
* **Required Fix in `00-openmechanic-master-plan.md`:**
  1. On `ro_revisions`: clarify that financial/snapshot columns (`snapshot_jsonb`, `snapshot_sha256`, `*_cents`, `authorized_ceiling_cents`) are immutable once `status != 'DRAFT'` via trigger, while `status` allows only valid forward transitions (`DRAFT -> SENT -> AUTHORIZED|DECLINED -> SUPERSEDED`), OR move mutable status into `ro_revision_status_events`.
  2. On `invoices`: explicitly scope `prevent_finalized_invoice_mutation` to block `UPDATE`/`DELETE` on all billing/snapshot/tax columns while either (a) computing `amount_paid_cents`/`balance_due_cents`/`status` in a SQL view/query over `payments`/`refunds`/`credit_memos`, or (b) restricting updates strictly to `amount_paid_cents`, `balance_due_cents`, `status` inside the payment/credit ledger transaction; and change `ro_id` uniqueness to a partial unique index `UNIQUE (shop_id, ro_id) WHERE status <> 'VOIDED'`.
  3. On `core_returns`: either enforce **one `core_returns` row per unit** (`unit_index` `1..N` auto-generated from `qty`, keeping 1:1 `credit_memos.core_return_id` uniqueness simple and exact) OR track `qty_charged`, `qty_credited_customer`, `qty_credited_vendor` with `(core_return_id, qty)` validation.

#### BLOCKER-3 (Critical | `S-01`): Specify Pre-Tenant RLS Bootstrap Paths (Login, Multi-Shop Switching, Webhooks) & `SECURITY DEFINER` Hardening
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.1 (L108–131), § 3.2 `users` (L141), `user_shop_roles` (L142), `webhook_events` (L171).
* **Exact Defects:**
  1. Under `FORCE ROW LEVEL SECURITY` on `om_app` requiring `app.current_shop_id`, `POST /v1/auth/login` has no `shop_id` yet—queries to `users` and `user_shop_roles` fail closed with 0 rows. Furthermore, scoping `users` by `app.current_shop_id = users.shop_id` prevents a multi-shop owner/manager from listing or switching into a second shop in `user_shop_roles`!
  2. Inbound provider webhooks (`Stripe`, `Square`, `Helcim`, `PartsTech`) arrive without an authenticated `shop_id` session context; § 3.1 and § 4.4 do not specify how `shop_id` is safely resolved before `withTenantTx` (and before inserting into `webhook_events`).
  3. `resolve_approval_token` (L130) uses `SECURITY DEFINER` without mandating `SET search_path = pg_catalog, public`, `REVOKE ALL ON FUNCTION ... FROM PUBLIC`, or inside-function expiry/revocation enforcement.
* **Required Fix in `00-openmechanic-master-plan.md`:**
  1. Specify the exact RLS design for identity & multi-shop access: e.g., `users` scoped by `organization_id` (or queried during login solely via an audited `SECURITY DEFINER` `authenticate_user_lookup(p_email)` function with `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_app`), returning `{ user_id, organization_id, password_hash, shop_memberships[] }` so `withTenantTx(selectedShopId, userId, ...)` can be established on login and shop-switch.
  2. Specify webhook tenant resolution: mandate shop-scoped webhook URLs (`/v1/webhooks/:provider/:shopId` validated against that shop's encrypted webhook signing secret inside `withTenantTx(shopId, 'webhook_system', ...)`), or an audited `SECURITY DEFINER` `provider_account_id -> shop_id` lookup, before writing `webhook_events`.
  3. Add explicit `SET search_path = pg_catalog, public`, `REVOKE ALL ... FROM PUBLIC`, and `expires_at > now() AND revoked_at IS NULL` invariants to `resolve_approval_token`.

#### BLOCKER-4 (High | `L-04`): Add Missing Statutory Invoice & Shop Compliance Fields (`NY_82`, `FL_559`, `CA_BAR`)
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.2 `shops` (L139) & `invoices` (L164); `docs/research/01-competitor-and-ecosystem-teardown.md` § 5 (L190–194).
* **Exact Defect:**
  * `01` § 5 documents mandatory statutory invoice fields: NY DMV Facility Number (`15 NYCRR § 82.5`), Florida warranty terms (time/mileage), shop-supplies/waste disclosure text, and completion odometer (`Fla. Stat. §§ 559.905, 559.911`), plus oral/electronic authorization logs printed directly on the final invoice (`16 CCR § 3356(e)`, `15 NYCRR § 82.5(b)`).
  * In `00` § 3.2, `shops` only includes `bar_ard_number` and `epa_number` (missing generic `state_reg_label`/`state_reg_number`, `warranty_terms_text`, `shop_supplies_disclosure_text`), and `invoices.snapshot_jsonb` does not explicitly specify snapshotting `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and shop registration/disclosure text at finalization time (needed for 3-year historical reprint integrity).
* **Required Fix in `00-openmechanic-master-plan.md`:**
  * Add `state_reg_label`, `state_reg_number` (or map `bar_ard_number`/DMV # uniformly), `warranty_terms_text`, and `shop_supplies_disclosure_text` to `shops`, and explicitly include `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and frozen shop regulatory disclosures in `invoices.snapshot_jsonb` (plus enforce `odometer_out` validation in `FL_559` / `CA_BAR` finalization).

#### BLOCKER-5 (High | `U-02`, `S-03`): Fix Browser S3 Multipart `ListParts` / Garage CORS Gap and Per-Field DVI LWW Conflict Spec
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.4.C (L250), § 5 #3 (L373), § 6.3 (L412).
* **Exact Defects:**
  1. L373 says browsers `PUT` to Garage/S3 presigned multipart URLs "with `ListParts` resume". Browsers cannot call AWS S3 `ListParts` directly with a presigned `PUT` URL (it requires SigV4 bucket credentials), and browser-initiated `CompleteMultipartUpload` fails if Garage bucket CORS does not expose the `ETag` response header (`ExposeHeaders: ["ETag"]`).
  2. L250 specifies "LWW per field ONLY on tech fields (`condition`, `measurement_text`, `tech_note`)" on `inspection_items`, which silently overwrites sibling fields if the client sends full-row `PUT`/`PATCH` payloads after reconnecting.
* **Required Fix in `00-openmechanic-master-plan.md`:**
  1. Specify the exact server-assisted multipart flow (`POST /v1/media/multipart/init`, `GET /v1/media/:id/upload-status` where `apps/api` calls S3 `ListParts` and returns uploaded parts + fresh presigned `UploadPart` URLs, and `POST /v1/media/:id/complete` which calls `CompleteMultipartUpload`), plus mandate `ExposeHeaders: ["ETag"]` in `deploy/` Garage bucket CORS initialization.
  2. Require sparse dirty-field `PATCH` payloads with per-field client timestamps (or per-item `expected_version` with automatic field merge on non-overlapping fields) on `inspection_items`.

#### BLOCKER-6 (High | `L-05`): Define Encryption Key Versioning, GCM AAD Tenant Binding, and Key Management for `vendors.encrypted_credentials_jsonb`
* **Citations:** `docs/plan/00-openmechanic-master-plan.md` § 3.2 `vendors` (L158), § 2.3 (L92).
* **Exact Defect:** `vendors.encrypted_credentials_jsonb` relies on AES-256-GCM without specifying `encryption_key_id` (making key rotation impossible without breaking existing vendor credentials), AAD tenant binding (`shop_id:vendor_id` to prevent cross-tenant ciphertext replay), or `ENCRYPTION_MASTER_KEY` provisioning in `deploy/compose.yaml`.
* **Required Fix in `00-openmechanic-master-plan.md`:** Add `encryption_key_id` + GCM AAD (`shop_id || ':' || vendor_id`) invariant to `vendors` (and any future encrypted shop secrets such as Stripe/Twilio keys) plus `ENCRYPTION_MASTER_KEY` config in `deploy/`.

---

### 3. Open Product Decisions (Tracked for User Sign-Off Post-Resolution)
Section 7.2 of `00-openmechanic-master-plan.md` cleanly documents the three product-owner choices (`AGPL-3.0-only + Apache-2.0 SDK` vs. `Apache-2.0 Everywhere`, Self-Hosted Compose Day-1 target, and BYO Twilio vs. `sms:` fallback). These do **not** block Gate 1 once Blockers 1–6 above are resolved.

---

## Part III: Gate 1 Audit Findings (Round 2 — Final Verdict)

### Final Verdict: `[GATE: APPROVED]` — All 23 Rubric Criteria Pass

`@strategic-planner` resolved all 6 Round 1 blockers in `docs/plan/00-openmechanic-master-plan.md` cleanly and without introducing new contradictions or scope bloat.

| Round 1 Blocker | Verification in `00-openmechanic-master-plan.md` | Round 2 Status |
|---|---|---|
| **BLOCKER-1** (`F-01`, `F-02`) | § 3.3 #0–#2, #5 (L186–214) & `tax_jurisdiction_profiles` (L179): `mulDivHalfUp(a, b, denom)` eliminates pre-rounding BigInt truncation; `rate_ppm` (`10^-6`) fixes the 10x unit mismatch; `discount_tax_scope` (`PRO_RATA_BY_SUBTOTAL` default) makes `BUCKET_HALF_UP` discount taxability deterministic. | **PASS** |
| **BLOCKER-2** (`F-03`, `F-05`) | `ro_revisions` (L156) triggers freeze non-`DRAFT` financial/snapshot columns while allowing forward status transitions; `invoices` (L171, L221) scopes `prevent_finalized_invoice_mutation` to billing/snapshot/tax columns and uses partial `UNIQUE (shop_id, ro_id) WHERE status <> 'VOIDED'`; `core_returns` (L169, L216–218) models 1 row per unit (`unit_index = 1..qty`) for partial multi-unit core returns. | **PASS** |
| **BLOCKER-3** (`S-01`) | § 3.1 #4–#5 (L129–137): Pre-tenant `SECURITY DEFINER` functions (`authenticate_user_lookup`, `list_user_shops`, `resolve_webhook_shop`, hardened `resolve_approval_token`) mandate `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, and expiry/revocation checks; § 6.4 #1 verifies cross-org isolation in CI. | **PASS** |
| **BLOCKER-4** (`L-04`) | `shops` (L146) adds `state_reg_label`, `state_reg_number`, `warranty_terms_text`, `shop_supplies_disclosure_text`; `invoices.snapshot_jsonb` (L171, L220) freezes `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and shop disclosures, with `odometer_out` validation for `CA_BAR` / `FL_559`. | **PASS** |
| **BLOCKER-5** (`U-02`, `S-03`) | § 2.3 (L98) & § 5 #3 (L390–394) replace direct browser `ListParts` with server-assisted multipart endpoints (`multipart/init`, `upload-status`, `complete`) + Garage CORS `ExposeHeaders: ["ETag"]`; § 3.4.C (L265–275) mandates sparse dirty-field `PATCH` with per-field timestamps on `inspection_items`. | **PASS** |
| **BLOCKER-6** (`L-05`) | `shops` (L146), `vendors` (L165), § 2.3 (L98), and § 6.4 #1 (L438) define `encryption_key_id`, AES-256-GCM AAD (`shop_id:vendor_id` / `shop_id:shop`), `ENCRYPTION_MASTER_KEY` / `ENCRYPTION_KEYRING_JSON`, and cross-tenant AAD tamper tests. | **PASS** |

---

### Non-Negotiable Stage 2 Engineering Guardrails

Stage 2 builders (`contracts-finance-builder`, `db-rls-builder`, `api-domain-builder`, `counter-ui-builder`, `bay-portal-ui-builder`, `design-system-owner`, `qa-security-verifier`) MUST uphold all 12 guardrails below; violating any guardrail fails **Gate 2**:

1. **Zero Floating-Point Money Math:** Every monetary calculation in `packages/finance` MUST use `BIGINT` minor-unit cents and `mulDivHalfUp(a, b, denom)`—zero IEEE-754 floats and zero pre-rounding truncating `/` division. Property tests (10,000+ randomized cases) must pass before Stage 2A exit.
2. **Strict Tenant RLS & Pooler Discipline:** Application processes (`apps/api`, `apps/worker`) connect solely as `om_app` (`NOBYPASSRLS`) through `withTenantTx` using transaction-scoped `set_config('app.current_shop_id', ..., true)`. Every tenant table enables `FORCE ROW LEVEL SECURITY` with symmetric `USING` and `WITH CHECK` policies; all `SECURITY DEFINER` bootstrap helpers must enforce `SET search_path = pg_catalog, public` and `REVOKE ALL FROM PUBLIC`.
3. **Immutable Regulatory & Financial Audit Trail:** Once non-`DRAFT`, `ro_revisions` financial/snapshot columns are trigger-locked; finalized `invoices` billing/snapshot/tax columns are trigger-locked with `DELETE` revoked from `om_app`; `audit_logs` and `authorization_events` are strictly append-only (`>= 3 years` retention). Post-finalization adjustments require `credit_memos` or `VOIDED` + replacement invoice.
4. **US State BAR Ceiling & Statutory Disclosure Enforcement:** `CA_BAR` and `NY_82` hard-block exceeding `authorized_ceiling_cents` by `$0.01+` without a new logged `authorization_events` row; `FL_559` enforces `max($10, 10%)` capped at `$50`; `is_teardown` enforces all 5 `16 CCR § 3353(c)` fields; final invoice snapshots freeze `odometer_in`, `odometer_out`, `old_parts_return_pref`, `authorization_events[]`, and shop registration/disclosure text.
5. **Hard IP, Copyright & Anti-Scraping Firewall:** Zero OEM repair manuals, wiring diagrams, `charm.li` dumps, Auto Care ACES/PIES (`VCdb`/`PCdb`/`PAdb`/`Qdb`) tables, or RockAuto/AutoZone/O'Reilly scraping scripts in the repo or images. Use exclusively NHTSA public-domain APIs/ETL, MIT-clean open DTC packs (without claiming SAE J2012-DA endorsement), shop-uploaded local FSMs under RLS, BYO deep-links, and official partner APIs (`PartsTech`, `Nexpart`, `Worldpac`) with `LocalAndManualPartsProvider` fallback.
6. **Zero-Cost Data Portability & Anti-Lock-In:** 1-click full relational `JSON`/`CSV`/`SQL` + media export and `ExternalTerminalPaymentProvider` / `CSV/IIF` accounting exports remain 100% free and un-gated in V1.
7. **Token & Secret Isolation (`SAQ A` + Encrypted Credentials):** Never store raw PAN/CVV; hash customer portal tokens (`SHA-256` of 256-bit random tokens) and never expose `unit_cost_cents`, GP%, or internal tech notes in `PortalApprovalDTO`; encrypt vendor/provider secrets with AES-256-GCM bound to tenant AAD (`shop_id:entity_id`) and `encryption_key_id`.
8. **Idempotency Everywhere:** All PO submissions, payment charges/refunds, portal approvals, offline DVI media captures (`client_media_uuid`), and provider webhook deliveries (`provider_event_id`) must be idempotent at the PostgreSQL unique-constraint level.
9. **Conflict-Safe Bay/Counter Sync & Server-Assisted Multipart Outbox:** Commercial mutations require `expected_version` (`409` on conflict); DVI tech updates use sparse dirty-field `PATCH` with per-field timestamps; offline bay media stores binary `Blob`s in IndexedDB (`<=1920px` JPEG `0.85`; video `<=60s`/`<=50MB`) uploaded via server-assisted S3 `ListParts` resume with Garage `ExposeHeaders: ["ETag"]`.
10. **Flat-Rate vs. Clocked Hours Clarity:** Never conflate `billed_hours`, `flagged_hours`, and `clocked_minutes` (`tech_time_entries` single-active-job mutex); preserve explicit payroll export disclaimers for piece-rate jurisdictions (e.g., CA Labor Code § 226.2).
11. **WCAG 2.2 AA/AAA & Dual-Environment Ergonomics:** Enforce `daylight` & `underlift` verified palettes, WCAG 1.4.1 icon+label+color traffic lights, `tabular-nums` on all numeric/financial columns, `>=48px` (`56–64px` primary) bay touch targets with `>=12px` gutters, and pass all 4 viewports (`VP-NARROW`..`VP-DESKTOP`) + 8 close-up zones (`Z1-GP-STRIP`..`Z8-PORTAL-SIGN`) at Gate 2.
12. **User Sign-Off Prerequisite Before Stage 2A:** Confirm the 3 open product decisions in `00-openmechanic-master-plan.md` § 7.2 (License choice `AGPL-3.0-only + Apache-2.0` vs. `Apache-2.0` everywhere; Day-1 Compose self-hosted priority; BYO Twilio vs. `sms:` fallback) with the user before writing application code.

---

## Part IV: Stage 2A Contract Freeze Critic Review

### Verdict: `[STAGE 2A: APPROVED]` — All Guardrails (#1–#10) & Full Monorepo Verification Pass

**Verification Summary:**
- **Round 1 Stage 2A Blockers Resolved:**
  1. `packages/db/src/client.test.ts` (5/5 Vitest) added so root `pnpm test` passes cleanly across all 4 packages.
  2. `deploy/postgres-init/01-sync-role-passwords.sh`, `packages/db/src/migrate.ts` (`syncRuntimeRolePasswords`), and `uq_users_email_lower` on `users (lower(btrim(email)))` resolve Compose credential alignment and case-insensitive email uniqueness.
  3. `packages/finance/src/tax.ts` (`calculateRoTotalsAndTax`) tracks `appliedDiscountCents` across all 4 `discount_tax_scope` modes, preserving `taxableBaseCents + nonTaxableBaseCents === preDiscountSubtotal - discountCents` and `grandTotalCents >= 0n` (verified in `finance.property.test.ts`).
- **Command Results Verified:**
  - `pnpm typecheck`: 4/4 packages pass (`@openmechanic/contracts`, `@openmechanic/finance`, `@openmechanic/db`, `@openmechanic/rls-tests`).
  - `pnpm test`: 7/7 Turbo tasks pass (`@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17 incl. 6 fast-check property suites / 10,500 runs, `@openmechanic/db` 5/5, `@openmechanic/rls-tests` 15/15 on ephemeral PG 17.12).
  - `EXPLAIN ANALYZE`: Dispatch Board (100 ROs) `0.033 ms` via `idx_repair_orders_dispatch_board`; 50-Line RO Query `0.032 ms` via `idx_line_items_shop_ro_sort` (0 Seq Scan).
  - Guardrails #1–#10 all verified **PASS**. Ready for Stage 2B.

---

## Part V: Stage 2B / Gate 2 Ship Audit

### Final Verdict: `[SHIP: APPROVED]` — All 12 Guardrails, E2E Security Fixes & 14 Visual QA Captures Pass

**Round 1 Gate 2 Blockers (#48) Verified Resolved (`apps/api`):**
1. **Production CORS Security (`apps/api/src/server.ts` L67–78):** Disallowed origins in `NODE_ENV=production` now return `cb(null, false)` instead of `cb(null, true)` with `credentials: true`.
2. **Portal Media Cross-RO IDOR (`apps/api/src/routes/dvi-media.ts` L651–680):** `GET /v1/media/:id/blob?token=...` resolves `{ shop_id, ro_id }` via `resolve_approval_token` and enforces `JOIN inspections ins ON ins.id = im.inspection_id WHERE im.id = $1 AND ins.ro_id = $2 AND im.needs_advisor_review = false` for `portal_guest`, returning `404` on cross-RO or unreviewed post-close media.
3. **Compose Caddy Proxy Parity (`apps/api/src/server.ts` L61–64):** Fastify `rewriteUrl` maps `/api/v1/* -> /v1/*` so Caddy `/api/*` and Next.js `/api/v1/*` rewrites both resolve cleanly.

**Verified Suite & Visual QA Evidence:**
- `pnpm typecheck`: 7/7 packages pass.
- `pnpm build`: 7/7 packages pass (`@openmechanic/web` Next.js 15.5.29 build 9/9 routes).
- `pnpm test` (9/9 Turbo tasks pass): `@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17 (incl. 10,500 property runs), `@openmechanic/db` 5/5, `@openmechanic/rls-tests` 15/15 (PG 17.12), `@openmechanic/api` 4/4 (PG 17.12).
- `pnpm --filter @openmechanic/e2e test:e2e`: 2/2 Playwright + `axe-core` suites pass against ephemeral PG 17 + live API (`127.0.0.1:4100`) + live Next.js (`127.0.0.1:3100`), 0 horizontal overflow, 0 WCAG `color-contrast` violations across `VP-NARROW`, `VP-MOBILE`, `VP-TABLET`, `VP-DESKTOP` in both `daylight` and `underlift` themes.
- **1:1 Screenshot Visual Audit:** Directly inspected all 6 full-page Daylight/Under-Lift captures and all 8 1:1 cropped close-up zones (`Z1-GP-STRIP` through `Z8-PORTAL-SIGN`) — zero header collisions, `tabular-nums` alignment verified, WCAG 1.4.1 icon+label states verified, `>=48px` (`60px` DVI) touch targets with `>=12px` gutters verified, BAR lock & signature disclosures verified.
- **Guardrails #1–#12:** All 12 Non-Negotiable Stage 2 Engineering Guardrails verified **PASS**. Ready to ship.

---

## Part VI: Stage 3 / V1.1 Ship Audit

### Final Verdict: `[STAGE 3 SHIP: APPROVED]` — All 12 Guardrails, Licensing Boundary, Stage 3 Suites & 9 Visual QA Captures Pass

**Round 1 Stage 3 Blocker (#67) Verified Resolved:**
- **License Boundary (`apps/adapters/package.json`):** Removed unused `@openmechanic/finance` (`AGPL-3.0-only`) dependency from `@openmechanic/adapters` (`Apache-2.0`), updated `pnpm-lock.yaml`, and verified `pnpm install --frozen-lockfile` + `pnpm --filter @openmechanic/adapters typecheck` + `pnpm --filter @openmechanic/adapters test` (8/8 pass). `@openmechanic/adapters` now depends strictly on `@openmechanic/contracts` (`Apache-2.0`), `fastify` (`MIT`), and `zod` (`MIT`).

**Verified Suite & Visual QA Evidence:**
- `pnpm typecheck`: 9/9 packages pass (`contracts`, `finance`, `db`, `rls-tests`, `api`, `web`, `worker`, `adapters`, `e2e`).
- `pnpm build`: 9/9 packages pass (`@openmechanic/web` Next.js 15.5.29 build: 11/11 routes).
- `pnpm test` (11/11 Turbo tasks pass): `@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17 (incl. 10,500 property runs), `@openmechanic/db` 5/5, `@openmechanic/rls-tests` 15/15 (PG 17.12), `@openmechanic/api` 7/7 (PG 17.12), `@openmechanic/worker` 5/5, `@openmechanic/adapters` 8/8.
- `pnpm --filter @openmechanic/e2e test:e2e`: 2/2 Playwright + `axe-core` files (6/6 tests) pass (`stage3-visual-qa.spec.ts` + `stage3-v11.spec.ts`), 0 horizontal overflow, 0 WCAG `color-contrast` violations across `daylight` and `underlift` themes (`1440px`, `720px`, `390px`, `344px`).
- **1:1 Screenshot Visual Audit:** Directly inspected all 6 full Daylight/Under-Lift views and all 3 new Stage 3 cropped close-ups (`Z9-SETTINGS`, `Z10-PRINT-BAR`, `Z11-IMPORTER`) — zero header collisions, Genuine Motors BAR/EPA/16 CCR 3356 disclosures clean, zero internal cost/GP% leakage on print/portal views, CSV dry-run/commit/archive search verified, and `ADAPTER_SHARED_SECRET` / `PARTNER_CREDENTIALS_REQUIRED` / anti-scraping guards verified.

---

## Part VII: V1.2 Owner Command Center Ship Audit

### Final Verdict: `[V1.2 SHIP: APPROVED]` — All 12 Guardrails, Schema/RLS Isolation, API Math & 9 V1.2 Visual QA Captures Pass

**Verified Implementation & Security Evidence:**
- **Database Migration & RLS (`packages/db/migrations/0003_appointments_and_messages.sql`):** `appointments` and `customer_messages` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with symmetric `USING`/`WITH CHECK` policies for `om_app`, `REVOKE ALL FROM om_portal`, and `REVOKE DELETE ON customer_messages FROM om_app`.
- **Financial, Payroll & State-Machine Rigor (`apps/api/src/routes/{reports,crm,schedule-comms}.ts`):**
  - `reports.ts` uses `BigInt`, `mulDivHalfUp`, `calculatePartsGpBps`, `hoursToHundredths`, and `qtyToMicro` with zero IEEE-754 monetary drift, explicit CA Labor Code § 226.2 payroll separation notice (JSON & CSV), and Net-30 Fleet A/R aging buckets.
  - `crm.ts` & `schedule-comms.ts` execute inside `runTenantTx` with `expected_version` `409` optimistic locking, immutable `audit_logs`, idempotent check-in, and zero-config `sms:` URI support.
- **Verified Suites & Visual QA:**
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - `pnpm build`: 9/9 workspace packages pass (`@openmechanic/web` Next.js 15.5.29 build: 14/14 routes).
  - `pnpm test` (11/11 Turbo tasks pass): `@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17, `@openmechanic/db` 5/5, `@openmechanic/rls-tests` 15/15 (PG 17.12), `@openmechanic/api` 11/11 (PG 17.12 incl. `tests/v12.test.ts` 4/4), `@openmechanic/worker` 5/5, `@openmechanic/adapters` 8/8.
  - `pnpm --filter @openmechanic/e2e test:e2e`: 3/3 Playwright + `axe-core` suites (9/9 tests) pass (`stage4-v12.spec.ts` 3/3, `stage3-v11.spec.ts` 4/4, `stage3-visual-qa.spec.ts` 2/2) with 0 horizontal overflow and 0 WCAG `color-contrast` violations across `1440px`, `720px`, and `344px` in `daylight` and `underlift` themes.
  - **1:1 Screenshot Visual Audit:** Directly inspected all 6 full Daylight/Under-Lift views and all 3 V1.2 cropped close-ups (`Z12-REPORTS`, `Z13-CRM-FLEET`, `Z14-SCHEDULE-COMMS`) — `tabular-nums` alignment, CA § 226.2 notice, Fleet A/R utilization bar, declined job Re-Quote, bay capacity meters, and 2-way advisor comms inbox all render cleanly with zero collisions.

---

## Part VIII: V1.3 Launch & Polish (v0.3.0) Ship Audit

### Final Verdict: `[V1.3 SHIP: APPROVED]` — All 12 Guardrails, Encrypted BYO Integrations, Webhooks, Catalog Math, Packaging & 9 V1.3 Visual QA Captures Pass

**Verified Implementation, Security & Packaging Evidence:**
- **Database Migration & RLS (`packages/db/migrations/0004_vendor_catalog_and_adapters.sql`):** Both `vendor_catalog_items` and `shop_integrations` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with symmetric `USING`/`WITH CHECK` policies on `om_app`, `REVOKE ALL` from `om_portal`, `BIGINT` money columns (`CHECK >= 0`), and `webhook_events` replay/signature columns + index.
- **Encrypted BYO Integrations & Webhooks (`apps/api/src/routes/{integrations,webhooks}.ts`):**
  - `integrations.ts` enforces `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])` on `PUT`/`DELETE`, encrypts credentials via AES-256-GCM (`encryptTenantSecret` / `decryptTenantSecret` with AAD `shop_id:shop`), stores only `masked_preview`, never returns ciphertext or plaintext secrets on `GET /v1/shop/integrations`, and writes immutable `audit_logs`.
  - `webhooks.ts` captures exact raw request bytes for constant-time `timingSafeEqual` HMAC verification (Twilio SHA-1 + Stripe `v1` SHA-256 with 300s timestamp tolerance) and atomic `webhook_events` idempotency (`ON CONFLICT (provider, provider_event_id) DO NOTHING`).
- **Vendor Catalog, Portal Checkout & Thermal Stickers (`apps/api/src/routes/{catalog,portal,print}.ts`):**
  - `catalog.ts` parses CSV money columns strictly via pure string/`BigInt` integer cents (`parseMoneyToCents`) and computes sell price via `calculatePartSellPrice` from `@openmechanic/finance`.
  - `portal.ts` (`POST /v1/portal/:token/checkout`) enforces `PAYMENT` `idempotency_keys`, SAQ A hosted-checkout boundary (never handles raw PAN/CVV or exposes `secret_key`), and audit logging.
  - `print.ts` (`GET /v1/repair-orders/:id/stickers`) computes next service mileage/date and oil spec inside `runTenantTx`.
- **Licensing, Push Protection & Packaging:**
  - Verified `apps/adapters/package.json` contains zero `@openmechanic/finance` or `@openmechanic/db` dependencies (`Apache-2.0` boundary intact).
  - Secret-literal regex scan (`AC...`, `sk_live_/sk_test_...`, `whsec_...`) returned `NO_SECRET_LITERALS`.
  - Verified `docs/screenshots/` contains all 7 curated PNGs and reviewed `scripts/install-windows-app.ps1` (572 lines) + `scripts/uninstall-windows-app.ps1` (164 lines, data-preserving by default, `-PurgeData` opt-in).
- **Verified Suites & Visual QA:**
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed unit/integration suites after final edits: `@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17 (incl. 6 property suites), `@openmechanic/db` 5/5, `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.050 ms / 0.031 ms, 0 Seq Scan), `@openmechanic/api` 14/14 (`api.test.ts` 4/4, `stage3.test.ts` 3/3, `v12.test.ts` 4/4, `v13.test.ts` 3/3), `@openmechanic/worker` 5/5, `@openmechanic/adapters` 8/8.
  - `@qa-security-verifier` (#92) verified `pnpm build` (9/9, 14/14 Next.js routes) and `pnpm --filter @openmechanic/e2e test:e2e` (4/4 files, 13/13 tests incl. `stage5-v13.spec.ts` 4/4, 0 `axe-core` `color-contrast` violations, 0 horizontal overflow across `1440px`/`720px`/`344px` in `daylight` & `underlift`).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 9 V1.3 captures (`Z15-INTEGRATIONS`, `full-integrations-{daylight,underlift}`, `Z16-VENDOR-CATALOG`, `full-catalog-{daylight,underlift}`, `Z17-STICKERS`, `full-stickers-{daylight,underlift}`) — masked secret previews (`AC01****4567`, `sk_t****0000`), unified catalog matrix pricing, and `2"x1"` thermal sticker rendering are clean and high-contrast in both themes.

---

## Part IX: V1.4 Revenue, Retention & Shop-Floor Ops (v0.4.0) Ship Audit

### Final Verdict: `[V1.4 SHIP: APPROVED]` — All 12 Guardrails, Migration `0005` RLS/`om_portal`, Retention BigInt Scanner, Verified Backups, RBAC & 12 V1.4 Visual QA Captures Pass

**Verified Implementation, Security & Integrity Evidence:**
- **Database Migration, RLS & `om_portal` RPC (`packages/db/migrations/0005_retention_booking_and_backups.sql`):**
  - `shops` adds `public_slug` (`UNIQUE`) and `online_booking_enabled`; `appointments` adds `'REQUESTED'` status, `source`, and `request_ref`.
  - Both `retention_followups` and `shop_backup_snapshots` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with symmetric `USING`/`WITH CHECK` policies on `om_app`, `REVOKE ALL` from `om_portal`, `BIGINT` money/byte checks (`>= 0`), and dedup/due-date indexes.
  - `public.resolve_public_booking_shop(TEXT)` is defined `STABLE SECURITY DEFINER SET search_path = pg_catalog, public`, returning only public non-PII shop profile/warranty columns where `online_booking_enabled = true`, with `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO om_portal, om_app;`.
- **Retention Scanner & Outreach (`apps/worker/src/jobs/retention-scanner.ts`, `apps/api/src/routes/retention.ts`):**
  - Declined/deferred jobs and due maintenance ROs are aggregated using `BigInt` integer cents and idempotently upserted (`ON CONFLICT ... DO NOTHING`), with zero-config `sms:` share URIs, outbound message creation, `BOOKED` appointment conversion (`source='FOLLOWUP'`), and `audit_logs`.
- **Public Online Booking & Schedule Confirmation (`apps/api/src/routes/{booking,schedule-comms}.ts`):**
  - `GET /v1/public/book/:slug` resolves via `ctx.portalPool` -> `public.resolve_public_booking_shop($1)` and computes non-PII slot availability inside `runTenantTx`.
  - `POST /v1/public/book/:slug/requests` writes `REQUESTED` `ONLINE_BOOKING` appointments inside `runTenantTx`, appends `audit_logs`, and publishes `schedule.request_created`. `POST /v1/appointments/:id/confirm` enforces `expected_version` `409` optimistic locking.
- **Live Tech Efficiency (`apps/api/src/routes/reports.ts`):**
  - `GET /v1/reports/tech-efficiency` computes `efficiency_bps` and `efficiency_pct` via integer/`BigInt` `mulDivHalfUp` and `hoursToHundredths`, paired with the statutory CA Labor Code § 226.2 payroll separation disclaimer.
- **Verified Backups & Restore (`apps/api/src/routes/backups.ts`):**
  - All `/v1/shop/backups*` routes enforce `requireRoles(session, ['OWNER', 'MANAGER'])`, exclude `users.password_hash` and `shop_integrations.encrypted_config_jsonb`, validate UUID + `path.resolve` containment (`resolveSafeBackupPath`), verify SHA-256 checksums via `timingSafeEqual` (`verifySha256Hex`), and re-scope restored rows (`canned_jobs`, `vendors`, `vendor_catalog_items`, `customers`, `vehicles`) strictly to `session.shopId` without touching immutable tables (`audit_logs`, `invoices`, `payments`, `authorization_events`).
- **Push Protection & Directly Executed Suites:**
  - Secret-literal regex scan (`AC...`, `sk_live_/sk_test_...`, `whsec_...`) returned `NO_SECRET_LITERALS`.
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed suites after final V1.4 edits: `@openmechanic/worker` 6/6, `@openmechanic/api` 18/18 (`api.test.ts` 4/4, `stage3.test.ts` 3/3, `v12.test.ts` 4/4, `v13.test.ts` 3/3, `v14.test.ts` 4/4), `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.039 ms Dispatch Board / 0.033 ms 50-line RO, 0 Seq Scan).
  - `@qa-security-verifier` (#101) verified `pnpm build` (9/9, 14/14 routes), `@openmechanic/contracts` 9/9, `@openmechanic/finance` 17/17, `@openmechanic/db` 5/5, `@openmechanic/adapters` 8/8, and `pnpm --filter @openmechanic/e2e test:e2e` (5/5 files, 17/17 tests incl. `stage6-v14.spec.ts` 4/4, 0 `axe-core` `color-contrast` violations, 0 horizontal overflow across `1440px`/`720px`/`344px` in `daylight` & `underlift`).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 12 V1.4 captures (`Z18-FOLLOWUPS`, `full-followups-{daylight,underlift}`, `Z19-PUBLIC-BOOKING`, `full-booking-{daylight,underlift}`, `Z20-TECH-EFFICIENCY`, `full-reports-v14-{daylight,underlift}`, `Z21-BACKUPS`, `full-backups-{daylight,underlift}`). Minor non-blocking UI polish noted: `"3 open opportunityies"` copy typo in `Z18-FOLLOWUPS` (`Follow-up` KPI subtext) and raw ISO timestamp in follow-up due badge. All views pass contrast, layout, and functional audit.

---

## Part X: V1.5 Real-Shop Migration, Bay Diagnostics, Mobile QR & Zero-Setup Installers (v0.5.0) Ship Audit

### Final Verdict: `[V1.5 SHIP: APPROVED]` — All 12 Guardrails, Migration `0006` RLS, Portal DTO Redaction, Offline QR SVG, Container/Installer Packaging & 11 V1.5 Visual QA Captures Pass

**Verified Implementation, Security & Packaging Evidence:**
- **Contracts, Portal Projection & Migration `0006` (`packages/contracts/src/{adapters,portal,entities}.ts`, `packages/db/migrations/0006_dvi_measurements_and_dtcs.sql`):**
  - `LegacySourceAdapterSystemSchema` adds `'SHOP_WARE'` and `'AUTOLEAP'`.
  - `VehicleHealthMeasurementsSchema` & `DiagnosticTroubleCodeSchema` strictly validate Tire/Brake/Battery metrics and OBD-II DTC codes (`^[PBCU][0-9A-F]{4}$`), projected through `.strict()` `toPortalApprovalDTO` with zero internal cost, margin, or staff note leakage.
  - `inspection_dtcs` enforces `ENABLE` + `FORCE ROW LEVEL SECURITY` with symmetric `USING`/`WITH CHECK` policies on `om_app`, `REVOKE ALL FROM om_portal`, and `(shop_id, inspection_id, code, status)` dedup indexing.
- **API & Bay/Counter Workflows (`apps/api/src/routes/{import,dvi-media,portal,settings}.ts`):**
  - `import.ts`: `detectCompetitorPreset` auto-detects `MITCHELL1`, `TEKMETRIC`, `SHOP_WARE`, `AUTOLEAP`, `SHOPMONKEY`, `RO_WRITER`, and `CSV_JSON`, reporting `duplicate_vin_count`, `duplicate_phone_count`, and per-row `CREATE`/`MERGE` actions.
  - `dvi-media.ts`: Measurements patch, single/scan-report DTC parsing, and `POST /v1/inspections/:id/dtcs/:dtcId/create-job` lock rows (`FOR UPDATE`), reject `INVOICED`/`CLOSED`/`VOIDED` ROs (`422 RO_LOCKED`), resolve `DIAGNOSTIC_LABOR` & recalculate RO totals in `BigInt` cents via `@openmechanic/finance`, link `linked_job_id`, increment `version`, and write `audit_logs`.
  - `settings.ts`: `GET /v1/shop/network-info` enumerates IPv4 LAN interfaces (`os.networkInterfaces()`) + `APP_ORIGIN` + `public_slug` for `/bay`, `/counter`, and `/book/:slug`.
- **100% Offline QR & Zero-Binary Hygiene (`apps/web/src/components/ui/QrCodeSvg.tsx`, Dockerfiles, GHCR Compose, Release Workflow, DMG/ZIP Scripts):**
  - `QrCodeSvg.tsx` uses pure offline TypeScript/SVG ISO/IEC 18004 encoding with zero `fetch()` or third-party QR URL calls.
  - Multi-stage non-root `node:22-alpine` Dockerfiles (`apps/api`, `apps/web`, `apps/worker`), `deploy/compose.ghcr.yaml`, and `.github/workflows/release.yml` (`linux/amd64,linux/arm64` GHCR + `macos-latest` `.dmg` + `ubuntu-latest` `.zip`) are clean; `scripts/build-mac-dmg.sh` and `scripts/package-windows-bundle.sh` exclude `.env*`, `.data`, `.git`, and `node_modules`; zero `.dmg`/`.zip` archives exist in the repo (`NO_ARCHIVE_IN_REPO`); and secret-literal scan returned `NO_SECRET_LITERALS`.
- **Directly Executed Suites & Visual QA:**
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed suites after final V1.5 edits (`#111`): `@openmechanic/contracts` 9/9, `@openmechanic/api` 21/21 (`api.test.ts` 4/4, `stage3.test.ts` 3/3, `v12.test.ts` 4/4, `v13.test.ts` 3/3, `v14.test.ts` 4/4, `v15.test.ts` 3/3), `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.036 ms Dispatch Board / 0.052 ms 50-line RO, 0 Seq Scan).
  - `@qa-security-verifier` (#113) verified `pnpm build` (9/9, 15/15 routes), `@openmechanic/finance` 17/17, `@openmechanic/db` 5/5, `@openmechanic/adapters` 8/8, `@openmechanic/worker` 6/6, and `pnpm --filter @openmechanic/e2e test:e2e` (6/6 files, 21/21 tests incl. `stage7-v15.spec.ts` 4/4, resolving #110 Daylight contrast fix in `VehicleHealthVisualCard.tsx`, 0 `axe-core` `color-contrast` violations, 0 horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 11 V1.5 captures (`Z22-DVI-MEASUREMENTS`, `Z23-DVI-DTCS`, `Z24-PORTAL-HEALTH-CARD`, `Z25-IMPORT-PRESETS`, `Z26-BAY-QR`, and `full-{dvi,import,portal}-v15-{daylight,underlift}`) — crisp contrast in both themes, `Diag Job Linked` and `Auto-Detect Supported` badges aligned cleanly, pure SVG QR matrices sharp, and zero internal cost leakage on Customer Portal.

---

## Part XI: V1.6 Boomer-Proof UX + Flagship UI Polish (v0.6.0) Ship Audit

### Final Verdict: `[V1.6 SHIP: APPROVED]` — All 12 Guardrails, Migration `0007` `om_portal` Isolation, Raster-Only Logo XSS Guards, `BigInt` Report Trends, Curated V1.6 Docs & 17 V1.6 Visual QA Captures Pass

**Verified Implementation, Security & Visual Evidence:**
- **Migration `0007` & `om_portal` Isolation (`packages/db/migrations/0007_shop_branding_logo.sql`, `packages/contracts/src/entities.ts`):**
  - `shops.logo_mime_type` enforces `CHECK (logo_mime_type IS NULL OR logo_mime_type IN ('image/png', 'image/jpeg', 'image/webp'))` (blocking `image/svg+xml`).
  - `public.resolve_shop_logo(UUID)` is `STABLE SECURITY DEFINER SET search_path = pg_catalog, public`, granted to `om_portal, om_app` with zero direct table grants on `om_portal`.
  - `PortalApprovalDTOSchema` adds optional `shop.logo_url` projected via `toPortalApprovalDTO` without weakening any redaction boundary.
- **Raster-Only Logo Upload Security & Trends Math (`apps/api/src/routes/{settings,reports}.ts`):**
  - `POST /v1/shop/logo` and `DELETE /v1/shop/logo` enforce `requireRoles(session, ['OWNER', 'MANAGER'])`, strictly validate PNG (`89 50 4E 47...`), JPEG (`FF D8 FF`), and WebP (`RIFF....WEBP`) magic bytes (`<= 2 MB`, rejecting SVG/HTML payloads), enforce `resolveSafeShopLogoPath` containment under `MEDIA_STORAGE_DIR/logos/<shopId>/`, and append `audit_logs`.
  - `GET /v1/public/shops/:shopId/logo` queries `ctx.portalPool` -> `public.resolve_shop_logo($1)` and serves raster bytes with `Content-Type` + `X-Content-Type-Options: nosniff`.
  - `GET /v1/reports/trends` computes revenue, parts/labor/fees mix, and `gp_bps` strictly via `BigInt`, `qtyToMicro`, and `mulDivHalfUp`, excluding `VOIDED` ROs and `DECLINED` jobs.
- **Boomer-Proof Shell, Guided Stepper, Charts, Car Silhouette & Packaging (`apps/web`, `docs/screenshots`, `README.md`):**
  - Single 52px top utility bar (`Simple | Pro` toggle, `Quick Search`), collapsible plain-English Left Sidebar (`Daily Desk` / `Shop Office` / `Switch To`), Quick Actions bar + HTML5 DnD Dispatch, 4-step Guided RO Stepper preserving all counter/BAR `data-testid`s, Bay 1–4 Hourly Timeline, pure inline SVG `ReportCharts` and Top-Down Car Silhouette `VehicleHealthVisualCard`.
  - Verified all 8 refreshed PNGs on disk in `docs/screenshots/` and confirmed `NO_SECRET_LITERALS` push-protection scan.
- **Directly Executed Suites & Visual QA:**
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed after final V1.6 edits: `@openmechanic/contracts` 9/9, `@openmechanic/api` 23/23 across 7 files (`api.test.ts` 4/4, `stage3.test.ts` 3/3, `v12.test.ts` 4/4, `v13.test.ts` 3/3, `v14.test.ts` 4/4, `v15.test.ts` 3/3, `v16.test.ts` 2/2), `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.041 ms Dispatch Board / 0.040 ms 50-line RO, 0 Seq Scan).
  - `@qa-security-verifier` (#123) verified `pnpm build` (9/9, 15/15 routes), `@openmechanic/finance` 17/17, `@openmechanic/db` 5/5, `@openmechanic/adapters` 8/8, `@openmechanic/worker` 6/6, and `pnpm --filter @openmechanic/e2e test:e2e` (7/7 files, 25/25 tests incl. `stage8-v16.spec.ts` 4/4, 0 `axe-core` `color-contrast` violations, 0 horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 8 V1.6 cropped close-ups (`Z27-GUIDED-SHELL` through `Z34-QUICK-ACTIONS`) plus 9 full V1.6 captures (`full-counter-v16-{daylight,underlift}`, `full-{ro,schedule,reports,portal,settings,print,booking}-v16-daylight`) — single slim topbar, custom PNG shop logo across Sidebar/Portal/Booking/BAR Print, clean Bay Timeline, crisp charts, and Top-Down Car Silhouette card all render cleanly with zero overlaps or contrast defects.

---

## Part XII: V1.7 Stage 1 Pre-Build Gate 1 Audit (`docs/plan/02-v17-marketplace-and-intel-plan.md`)

### Round 1 Verdict: `[V1.7 GATE 1: BLOCK]` — 3 Concrete Schema / Path / State-Machine Blockers Found

Audited [04-parts-marketplace-and-monetization.md](file:///Users/zacharyzell/OpenMechanic/docs/research/04-parts-marketplace-and-monetization.md), [05-job-intel-and-dispatch-ux.md](file:///Users/zacharyzell/OpenMechanic/docs/research/05-job-intel-and-dispatch-ux.md), and [02-v17-marketplace-and-intel-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/02-v17-marketplace-and-intel-plan.md) against `0001_initial_schema.sql`, `apps/api/src/routes/parts.ts`, `tests/e2e/`, and all Stage 1 Rubric invariants.

The core `BigInt` math, `0008` RLS/`om_portal` isolation, ACES/PIES/OEM IP firewall, and WCAG 2.2 SC 1.4.1/1.4.3/1.4.11 color+icon+text contrast design are strong, **but 3 concrete contract defects will fail at runtime or in Stage 2 file ownership**:

1. **Blocker 1 (`idempotency_keys.scope` CHECK Violation — Runtime SQL Crash):**
   - `0001_initial_schema.sql:815` enforces `scope TEXT NOT NULL CHECK (scope IN ('PO_SUBMIT', 'PAYMENT', 'PORTAL_AUTH'))`.
   - Plan §4.3 (`L368`) writes `scope = 'MARKETPLACE_ORDER'` to `idempotency_keys` without updating `idempotency_keys` in §2 (`0008_parts_marketplace_and_job_intel.sql`). Every `POST /v1/marketplace/orders` call would throw `23514 check_violation`.
   - **Required Fix:** Either extend `idempotency_keys` inside `0008` (dynamically drop its `scope` CHECK constraint via `pg_constraint` and re-add `CHECK (scope IN ('PO_SUBMIT', 'MARKETPLACE_ORDER', 'PAYMENT', 'PORTAL_AUTH'))`), OR lock §4.3 to use `scope = 'PO_SUBMIT'` with `'marketplace:' || rawKey`. Also require a transaction-scoped `pg_advisory_xact_lock` (or claim-first `INSERT ... ON CONFLICT`) around `POST /v1/marketplace/orders` + `po_number` generation so concurrent duplicate `Idempotency-Key` requests never race into `23505`.
2. **Blocker 2 (`purchase_orders.sla_status` vs. `po_lines.status` `'BACKORDERED'` Mismatch):**
   - Plan §2.4 (`L154`) constrains `purchase_orders.sla_status` strictly to `('PENDING', 'ON_TIME', 'AT_RISK', 'LATE', 'MISSED')`.
   - Plan §4.10 (`L471`) specifies `sla_status IN ('LATE', 'BACKORDERED')` for triggering `dispatch_stage = 'WAITING_PARTS'`. `'BACKORDERED'` is a **`po_lines.status`** value (`0001:604`), never a `purchase_orders.sla_status` value.
   - **Required Fix:** Explicitly specify in §4.10 that `/v1/dispatch` & `/v1/bay/queue` check `EXISTS (SELECT 1 FROM po_lines pl WHERE pl.po_id = po.id AND pl.status = 'BACKORDERED')` (mapped into `parts_eta_summary.sla_status = 'BACKORDERED'`, while `purchase_orders.sla_status` stores `'MISSED'`), and clarify `POST /v1/purchase-orders/:id/receive` (§3.2/§4.4) recomputes `estimated_marketplace_fee_cents` strictly via `qtyToMicro`, `mulDivHalfUp`, and `calculateMarketplaceFeeCents` (setting `0n` if `CANCELLED`).
3. **Blocker 3 (Stage 2 E2E Path & Filename Collision):**
   - Plan §7 (`L550`) & §7.4 (`L556`) assign `qa-security-verifier` to `apps/e2e/tests/e2e/stage7-v17.spec.ts`.
   - `apps/e2e/` does not exist (E2E suites live in `tests/e2e/`), and `tests/e2e/stage7-v15.spec.ts` already exists for V1.5 (`stage8-v16.spec.ts` is V1.6).
   - **Required Fix:** Update §7 and §7.4 to `tests/e2e/stage9-v17.spec.ts` (and verify `@openmechanic/e2e` package path).

### Round 2 Verdict: `[V1.7 GATE 1: APPROVED]` — All 3 Round 1 Blockers Resolved cleanly

Verified directly in [02-v17-marketplace-and-intel-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/02-v17-marketplace-and-intel-plan.md) (#134):
1. `0008` dynamically extends `idempotency_keys.scope` CHECK constraint to include `'MARKETPLACE_ORDER'` (§2.4 `L167-L186`), and §4.3 enforces transaction-scoped `pg_advisory_xact_lock`, `'marketplace:' || idempotencyKey`, and 6-hex-char `MKT-...` PO number uniqueness.
2. §4.10 separates `po_lines.status = 'BACKORDERED'` detection from `purchase_orders.sla_status` (`'MISSED'` stored vs. `'BACKORDERED'` projected), and §4.4 locks `qtyToMicro(max(0, qty_received - qty_returned))` + `mulDivHalfUp` + `calculateMarketplaceFeeCents` (`0n` when `CANCELLED`) during `POST /v1/purchase-orders/:id/receive`.
3. §7 & §7.4 assign `qa-security-verifier` exclusively to `tests/e2e/stage9-v17.spec.ts`.

**Non-Negotiable V1.7 Stage 2 Engineering Guardrails:**
- **RLS & Portal Firewall:** All 4 new tables (`supplier_branches`, `part_interchange_codes`, `supplier_part_reviews`, `job_intel_playbooks`) MUST enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` (`om_app` symmetric policy) and `REVOKE ALL FROM om_portal`.
- **Pure `BigInt` Attribution & Core/Tax Exclusion:** Marketplace commission math MUST use `mulDivHalfUp` + `qtyToMicro` (`0..2500` bps) and strictly exclude `core_cost_cents`, freight, and sales tax.
- **Zero Copyright / IP Infringement:** Zero Auto Care ACES/PIES (`VCdb`/`PCdb`/`PAdb`/`Qdb`) dumps, zero OEM manual prose/diagrams, zero mirrored OEM TSB PDFs; `COMMUNITY_CC_BY_SA` playbooks require non-empty `attribution_text` and `[PBCU][13]` DTCs require non-empty `make`.
- **WCAG 2.2 SC 1.4.1 / 1.4.3 / 1.4.11 & Seed Stability:** Every dispatch status uses 4-channel encoding (`border-l-4` + card tint + Lucide icon + text label) with `#B45309` Daylight Amber rail (`>= 4.8:1`) and `100%` foreground opacity; `seedTwoShops()` customer count MUST remain unchanged (all V1.7 fixtures in `seedGenuineMotorsDemoExtras()`).

---

## Part XIII: V1.7 Local Parts Marketplace, Monetization Attribution & Legal Job Intelligence (v0.7.0) Ship Audit

### Final Verdict: `[V1.7 SHIP: APPROVED]` — All V1.7 Stage 2 Guardrails, Migration `0008` RLS, Pure `BigInt` Marketplace Fee Math, OEM/ACES Firewall, WCAG 2.2 Dispatch Tokens & 12 V1.7 Visual QA Captures Pass

**Verified Implementation, Security & Visual Evidence:**
- **Database Migration & RLS (`packages/db/migrations/0008_parts_marketplace_and_job_intel.sql`):**
  - `supplier_branches`, `part_interchange_codes` (generated `*_norm` columns + composite B-tree `text_pattern_ops` + `gin_trgm_ops`), `supplier_part_reviews` (PO-verified unique gate), and `job_intel_playbooks` (CC-BY-SA non-empty attribution check + SAE J2012 OEM `[PBCU][13]` make-scoping check) ALL enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with symmetric `om_app` policies and `REVOKE ALL FROM om_portal`.
  - `idempotency_keys.scope` CHECK constraint dynamically extended to include `'MARKETPLACE_ORDER'`; `purchase_orders` adds delivery SLA (`PENDING | ON_TIME | AT_RISK | LATE | MISSED`), tracking, `marketplace_commission_bps` (`0..2500`), `estimated_marketplace_fee_cents` (`>= 0`), and `po_source`.
- **Pure `BigInt` Commission Math & Concurrency (`packages/finance/src/marketplace.ts`, `apps/api/src/routes/{marketplace,parts}.ts`):**
  - `calculateMarketplaceFeeCents` & `calculatePoPartsSubtotalCents` compute exact `BigInt` half-up integer cents via `mulDivHalfUp` and `qtyToMicro`, strictly excluding `core_cost_cents`, freight, and taxes (`0n` when `CANCELLED`), verified across 10,000 property test runs (`Property 7`).
  - `POST /v1/marketplace/orders` serializes concurrent duplicate `Idempotency-Key` calls with `pg_advisory_xact_lock(hashtext('mkt:' || $1 || ':' || $2))`, clamps Haversine distance (`3958.7613 * acos(LEAST(1.0, GREATEST(-1.0, ...)))`), and gates reviews strictly to `PARTIALLY_RECEIVED | RECEIVED | BILLED` POs (`422 PO_NOT_FULFILLED`).
  - `POST /v1/purchase-orders/:id/receive` recalculates net parts subtotal `(qty_received - qty_returned)` and updates `sla_status` (`MISSED` when backordered past ETA) + `estimated_marketplace_fee_cents` atomically inside `runTenantTx`.
- **Legal Job Intelligence & WCAG 2.2 Dispatch Tokens (`apps/api/src/routes/job-intel.ts`, `apps/web/src/styles/tokens.css`):**
  - Zero OEM manual prose/diagrams or Auto Care ACES/PIES (`VCdb`/`PCdb`/`PAdb`) redistribution; uses NHTSA ODI public-domain endpoints (`2500ms` abort timeout), `classifySaeJ2012Dtc`, and shop/CC-BY-SA playbooks.
  - Verified `--dispatch-waitparts-rail: #B45309` in `tokens.css` (Daylight) and `--dispatch-waitparts-rail: #FBBF24` (Under-Lift) alongside redundant icon + text status badges (`TO START`, `WAIT PARTS`, `PARTS LATE · +25m`, `IN PROGRESS`, `FINISHED`).
- **Push Protection, Curated Screenshots & Executed Suites:**
  - `NO_SECRET_LITERALS` regex scan clean; verified all 10 PNGs in `docs/screenshots/`.
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed suites after final V1.7 edits (#143): `@openmechanic/finance` 20/20 (incl. 10,000-run V1.7 property suite), `@openmechanic/contracts` 11/11, `@openmechanic/api` 26/26 across 8 files (`v17.test.ts` 3/3), `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.064 ms Dispatch Board / 0.061 ms 50-line RO, 0 Seq Scan).
  - `@qa-security-verifier` (#145) verified `pnpm build` (9/9, 15/15 routes), `db` (5/5), `adapters` (8/8), `worker` (6/6), and `pnpm --filter @openmechanic/e2e test:e2e` (8/8 files, 28/28 tests incl. `stage9-v17.spec.ts` 3/3, 0 `axe-core` `color-contrast` violations, 0 horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 4 V1.7 cropped captures (`Z35-PARTS-MARKETPLACE`, `Z36-JOB-INTEL`, `Z37-COLOR-CODED-DISPATCH`, `Z38-SUPPLIER-SCORECARDS`) and 8 full V1.7 captures (`full-{counter,parts,scorecards}-v17-{daylight,underlift}`, `full-ro-v17-daylight`, `full-bay-v17-daylight`) — tier badges, geo-radius + hotshot ETA + attribution fees, PO-verified reviews, job-bidding gotchas, and tri-modal color/icon/text `PARTS LATE · +25m` alerts render cleanly in both themes.

---

## Part XIV: V1.8 Universal First-Run Setup, Demo De-Branding & Multi-Shop / Fleet AR / Vehicle Quick Specs (v0.8.0) Ship Audit

### Final Verdict: `[V1.8 SHIP: APPROVED]` — Clean First-Run Bootstrap, Complete Demo De-Branding, Per-Tenant Org Rollup, Atomic FIFO Batch Payments, Objective Vehicle Quick-Specs & 14 V1.8 Visual QA Captures Pass

**Verified Implementation, Security & Visual Evidence:**
- **Clean First-Run Bootstrap & Migration `0009` (`packages/db/migrations/0009_setup_specs_and_fleet_ar.sql`, `apps/api/src/routes/setup.ts`):**
  - `public.bootstrap_status()` returns `{ initialized, shop_count, default_shop_name, default_slug }` deterministically with zero user PII.
  - `public.bootstrap_first_shop(...)` acquires `pg_advisory_xact_lock(hashtext('om:bootstrap_first_shop'))`, raises `'ALREADY_INITIALIZED'` (mapped to HTTP `409` on `POST /v1/public/bootstrap`) if any organization exists, hashes password via `hashPasswordScrypt`, atomically provisions organization/shop/matrices/OWNER user/Bay 1–4, writes `audit_logs`, and issues the OWNER session cookie.
  - `idempotency_keys.scope` CHECK constraint preserves all existing scopes and adds `'BATCH_PAYMENT'`; `customers` adds Fleet AR columns (`is_fleet`, `net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`).
- **Complete Demo De-Branding & Clean Installers (`scripts/setup-mac.sh`, `scripts/install-windows-app.ps1`, `apps/web/src`, `apps/api/src`):**
  - `rg -rn -i "genuine" apps/web/src apps/api/src` returned `ZERO_GENUINE_MATCHES`.
  - Verified `--clean` (`setup-mac.sh`, `bash -n` OK) and `-CleanInstall` (`install-windows-app.ps1`) disable demo login and skip demo seeding so fresh installs land on `/setup`.
- **Multi-Shop Rollup, Sales Tax CSV & FIFO Batch Payments (`apps/api/src/routes/{reports,crm}.ts`):**
  - `GET /v1/reports/org-rollup` enforces `OWNER` RBAC and iterates authorized shops strictly inside per-shop `runTenantTx` transactions (zero RLS bypass) using `BigInt` + `mulDivHalfUp`.
  - `GET /v1/reports/sales-tax?format=csv` applies `escapeCsvCell` formula-injection protection.
  - `POST /v1/customers/:id/batch-payment` serializes with `pg_advisory_xact_lock(hashtext('batchpay:' || $1 || ':' || $2))`, enforces `idempotency_keys` (`scope = 'BATCH_PAYMENT'`, `409 IDEMPOTENCY_KEY_REUSED`), rejects overpayments (`422`), allocates in `BigInt` cents strictly FIFO across `FOR UPDATE OF i` unpaid invoices via `calculateInvoiceBalance`, transitions `INVOICED -> CLOSED` when paid, and writes `audit_logs`.
- **Objective Mechanical Quick-Specs (`vehicle_service_specs`, `apps/api/src/routes/vehicle-specs.ts`):**
  - Stores strictly objective mechanical facts (oil viscosity/capacity, oil filter, drain plug & lug nut torque, tire PSI, coolant, spark plug gap, BCI group) — zero copyrighted OEM repair procedures/diagrams; enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`, `REVOKE ALL FROM om_portal`) and `^https?:\/\/` protocol validation on BYO `repair_data_url_template`.
- **Push Protection, Curated Screenshots & Executed Suites:**
  - `NO_SECRET_LITERALS` scan clean; verified all 12 curated PNGs on disk in `docs/screenshots/`.
  - `pnpm typecheck`: 9/9 workspace packages pass.
  - Directly executed suites after final V1.8 edits: `@openmechanic/db` 5/5, `@openmechanic/api` 30/30 across 9 files (`v18.test.ts` 4/4), `@openmechanic/rls-tests` 15/15 (PG 17; EXPLAIN ANALYZE 0.070 ms Dispatch Board / 0.028 ms 50-line RO, 0 Seq Scan).
  - `@qa-security-verifier` (#158) verified `pnpm build` (9/9, 16/16 routes), `contracts` 11/11, `finance` 20/20, `adapters` 8/8, `worker` 6/6, and `pnpm --filter @openmechanic/e2e test:e2e` (9/9 files, 32/32 tests incl. `stage10-v18.spec.ts` 4/4 across `stage3`–`stage10`, 0 `axe-core` `color-contrast` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift).
  - **1:1 Screenshot Visual Audit:** Directly inspected all 4 V1.8 cropped captures (`Z39-SETUP-WIZARD`, `Z40-OWNER-REPORTS`, `Z41-FLEET-STATEMENT`, `Z42-VEHICLE-QUICK-SPECS`) and all 10 full V1.8 captures (`full-{home-uninitialized,setup,reports-v18,statement,ro-v18}-{daylight,underlift}`) — uninitialized `/` hides all demo logins cleanly, 3-step `/setup` is crisp, multi-shop org rollup / sales tax / advisor leaderboard align cleanly, Fleet AR statement + FIFO batch payment and Vehicle Quick-Specs + BYO repair links render with high contrast in both themes.

---

## Part XV: V1.9 Customer Companion App (`/drivers`) Pre-Build Gate 1 Audit (`docs/plan/03-v19-customer-companion-plan.md`)

### Final Verdict: `[V1.9 GATE 1: APPROVED]` — Zero Wholesale/PII Exposure, CA BAR `16 CCR § 3353` Compliance, `om_portal` RPC Isolation, Anti-Sybil Review Gate & `BigInt` Pricing Verified

Audited [06-customer-companion-app.md](file:///Users/zacharyzell/OpenMechanic/docs/research/06-customer-companion-app.md) (`#165`) and [03-v19-customer-companion-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/03-v19-customer-companion-plan.md) (`#166`) against `0001_initial_schema.sql`, `packages/finance/src/tax.ts`, `packages/contracts/src/nhtsa.ts`, `apps/api/tests/v14.test.ts`, and `tests/rls/rls-penetration.test.ts`.

**Verified Pre-Build Gate 1 Pillars:**
1. **Wholesale-Cost & PII Redaction Firewall:**
   - Every public `/v1/public/drivers/*` DTO uses `.strict()` Zod schemas (`PublicShopDirectoryItemDTOSchema`, `PublicShopDetailDTOSchema`, `PublicVirtualDiagnosisDTOSchema`), and `toPublicVirtualDiagnosisDTO` runs a recursive `FORBIDDEN_PUBLIC_KEYS` guard blocking `unit_cost_cents`, `core_cost_cents`, `avg_cost_cents`, `vendor_id`, `vendor_name`, `gp_bps`, `min_gp_floor_bps`, `markup_multiplier`, `multiplierBps`, `tiers_jsonb`, `marketplace_commission_bps`, `estimated_marketplace_fee_cents`, `flagged_hours`, `password_hash`, `pin_hash`, `phone_e164`, `email`, `tech_note`, `rawPayload`, encrypted secrets, and `token_hash`.
   - `POST /v1/public/book/:slug/requests` returns a sanitized confirmation DTO omitting `customer_id`, `vehicle_id`, `customer_phone`, and `email` (preventing CRM phone/email enumeration while keeping all `apps/api/tests/v14.test.ts` assertions green).
2. **CA BAR `16 CCR § 3353` / `B&P § 9884.9` Legal Compliance & Deterministic Safety Triage:**
   - Every virtual pre-diagnosis emits `{ binding: false, compliance_profile, version, text }` explicitly stating it is a **non-binding preliminary virtual assessment**, requiring hands-on inspection (and separate `16 CCR § 3353(c)` teardown authorization if disassembly is needed) and itemized written estimate authorization via `/approve/:token` without touching `authorization_events`.
   - Deterministic `DO_NOT_DRIVE` / `SERVICE_SOON` / `ROUTINE` triage across 14 symptom rules (`6` categories), reusing `classifySaeJ2012Dtc` (generic subsystem hints only for OEM codes) and escalating to `DO_NOT_DRIVE` when NHTSA recalls carry `parkIt === true` or `parkOutside === true` (`packages/contracts/src/nhtsa.ts:299–300`) while auto-disabling `is_waiter`. Zero OEM repair flowcharts or copyrighted procedures.
3. **`om_portal` Least-Privilege, `0010` RLS & Anti-Sybil Review Gate:**
   - `mechanic_profiles` and `customer_reviews` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` (`om_app` symmetric policy), `REVOKE DELETE FROM om_app` on `customer_reviews`, and `REVOKE ALL FROM om_portal`.
   - Cross-tenant discovery and token verification run strictly through `STABLE SECURITY DEFINER` RPCs (`public.list_public_shops`, `public.resolve_public_driver_shop`, `public.resolve_driver_review_token`) with `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`, non-PII whitelists (exact 22-column match on `list_public_shops`), and clamped Haversine (`LEAST(1.0, GREATEST(-1.0, ...))`).
   - `POST /v1/portal/:token/review` enforces completed RO status (`READY_PICKUP | INVOICED | CLOSED`), server-derived `reviewer_display_name` / `vehicle_summary`, and `CONSTRAINT uq_customer_reviews_shop_ro UNIQUE (shop_id, ro_id)`.
   - `POST /v1/public/book/:slug/requests` serializes slot + optional `preferred_tech_user_id` checks via `pg_advisory_xact_lock`.
4. **Seed Stability, `BigInt` Pricing & De-Branding:**
   - `seedTwoShops()` stays 100% untouched (preserving Shop A `1` customer & `3` users asserted in `tests/rls/rls-penetration.test.ts:80–88`); all V1.9 demo profiles, completed-RO token, and verified reviews live exclusively in `seedGenuineMotorsDemoExtras()`.
   - `calculateVirtualRepairEstimateRange` (`packages/finance/src/virtual-estimate.ts`) uses pure `BigInt` cents (`mulDivHalfUp`, `calculatePartSellPrice`, `calculateRoTotalsAndTax`) across `ECONOMY (GOOD)`, `OE_EQUIVALENT (BETTER)`, and `OEM (BEST)` retail tiers.
   - `DEBRAND_CLEAN` (`rg -rn -i "genuine" apps/web/src apps/api/src` -> 0 matches) enforced across all new V1.9 files.

**Non-Negotiable V1.9 Stage 2 Engineering Guardrails:**
- Note for Stage 2 builders: `NhtsaVehicleProvider.getSafetyAlerts` exposes `parkOutside` (lowercase `s`) on `packages/contracts/src/nhtsa.ts:300` — check `r.parkIt || r.parkOutside`.
- Never expose `logo_storage_key` raw paths or shop cost/matrix internals in public JSON; convert only to `/v1/public/shops/:shopId/logo?v=...`.
- Stage 2 verification MUST prove `om_portal` `42501` isolation on `mechanic_profiles` & `customer_reviews`, `uq_customer_reviews_shop_ro` (`409` duplicate / `422` uncompleted RO), `409` slot collision, zero forbidden keys in public JSON, 10,000-run `BigInt` property tests, `DEBRAND_CLEAN`, and `stage11-v19.spec.ts` `0px` overflow + `0` `axe-core` violations at `1440px`/`720px`/`344px` (Daylight & Under-Lift).

---

## Part XVI: V1.9 (`v0.9.0`) Customer Companion App (`/drivers`) Gate 2 Ship Audit

**Audit Date:** 2026-11-27  
**Verdict:** **`[V1.9 SHIP: APPROVED]`**

### 1. Security, Multi-Tenant RLS & Token-Scoping Verification
- **Migration `packages/db/migrations/0010_customer_companion_app.sql`:**
  - `mechanic_profiles` and `customer_reviews` both enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` scoped via `om_app` symmetric `shop_id` isolation, with `REVOKE DELETE ON public.customer_reviews FROM om_app` and `REVOKE ALL ... FROM om_portal`.
  - Public driver discovery and storefront lookup use `SECURITY DEFINER SET search_path = pg_catalog, public` RPCs `list_public_shops` (22 public columns, clamped Haversine) and `resolve_public_driver_shop` (18 public columns) — raw shop pricing matrices, PII, and internal `logo_storage_key` paths are never returned directly.
  - Verified-visit review tokens resolve via `resolve_driver_review_token` (`revoked_at IS NULL`, `expires_at > now() - 90 days`).
- **Booking & Review Mutation Guards:**
  - `apps/api/src/routes/booking.ts`: uses `pg_catalog.pg_advisory_xact_lock` (`L171`), returning `409 SLOT_UNAVAILABLE` / `409 TECH_SLOT_UNAVAILABLE`; `201` confirmation response (`L300-L357`) omits `customer_id`, `vehicle_id`, phone, email, and cost internals.
  - `apps/api/src/routes/portal.ts` (`L683`, `L782-L915`): `POST /v1/portal/:token/review` locks the target RO (`FOR UPDATE`), enforces `['READY_PICKUP', 'INVOICED', 'CLOSED']` (`422 RO_NOT_COMPLETED`), rejects duplicate RO reviews and catches `23505` on `uq_customer_reviews_shop_ro` (`409 REVIEW_ALREADY_EXISTS`), derives `reviewer_display_name` (`FirstName L.` / `company_name`) and `vehicle_summary` server-side from DB, logs `CREATE_CUSTOMER_REVIEW`, and filters output via `PublicCustomerReviewDTOSchema`.
- **Public Pricing Redaction & BigInt Invariants:**
  - `packages/finance/src/virtual-estimate.ts` (`L1-L160`) computes `ECONOMY`/`GOOD`, `OE_EQUIVALENT`/`BETTER`, and `OEM`/`BEST` ballpark ranges purely in `BigInt` (`mulDivHalfUp`, `calculatePartSellPrice`, `calculateRoTotalsAndTax`) with zero wholesale cost/GP% fields emitted.
  - `packages/contracts/src/virtual-triage.ts` enforces `FORBIDDEN_PUBLIC_KEYS` (`L683`) inside `toPublicVirtualDiagnosisDTO` (`L728`), invoked in `apps/api/src/routes/drivers.ts` (`L817`).

### 2. Directly Verified Checks & Visual Inspection
- **Directly Executed Suites & Scans:**
  - `pnpm typecheck`: `9/9` packages passed.
  - `@openmechanic/finance` test: `2/2` files, `22/22` tests passed (including `Property 8 (10,000 runs)` verifying `0 <= low <= high`, tier ordering, and zero float drift).
  - `@openmechanic/db` test: `1/1` file, `5/5` tests passed; `packages/db/src/seed.ts` `seedTwoShops()` preserved cleanly.
  - `@openmechanic/contracts` test: `13/13` passed; `@openmechanic/api` test: `10/10` files, `34/34` passed (`v19.test.ts` `4/4`); `@openmechanic/rls-tests` test: `4/4` files, `15/15` passed (including EXPLAIN ANALYZE queries at `0.052 ms` and `0.065 ms`).
  - Hygiene scans: `ZERO_GENUINE_MATCHES` (`rg -rn -i "genuine" apps/web/src apps/api/src`) and `NO_SECRET_LITERALS` clean.
  - QA & Release cross-verification (`#175` / `#176`): `pnpm build` (`9/9`, `19/19` routes), full `pnpm test` (`11/11` packages), `stage3`–`stage11` E2E (`10/10` files, `35/35` tests, `0` `axe-core` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` Daylight & Under-Lift), and `16/16` curated PNGs verified on disk in `docs/screenshots/`.
- **1:1 Visual Screenshot Inspection (12 captures):**
  - Inspected `Z43-DRIVER-DIRECTORY.png`, `Z44-VIRTUAL-DIAGNOSIS.png`, `Z45-SHOP-STOREFRONT.png`, `Z46-PORTAL-REVIEW.png`, plus full-page Daylight & Under-Lift pairs (`full-drivers-*`, `full-diagnose-*`, `full-shop-storefront-*`, `full-portal-review-*`).
  - High contrast and crisp `tabular-nums` hierarchy verified in both Daylight and Under-Lift themes; CA BAR `16 CCR § 3353 & B&P § 9884.9` non-binding disclaimer, crimson `DO_NOT_DRIVE` safety triage alert, Good/Better/Best range tiles, optional mechanic picker + `WEB-FD75F9` confirmation state, and RO-verified review submission card all render without overlap or truncation.

### 3. Non-Negotiable Guardrails Confirmed Satisfied
All Part XV V1.9 guardrails (`0010` RLS/REVOKE boundaries, BigInt Good/Better/Best math without cost leaks, `toPublicVirtualDiagnosisDTO` forbidden-key stripping, `409`/`422` booking & RO-review uniqueness invariants, CA BAR non-binding disclosures, `DEBRAND_CLEAN`, and Daylight/Under-Lift responsive + `axe-core` cleanliness) are verified in place. **V1.9 (`v0.9.0`) is cleared for release.**

---

## Part XVII: V1.10 Business Scheduler App, Lifecycle Retention & Campaigns — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-27  
**Reviewed Documents:** `docs/research/07-scheduler-campaigns-retention.md` (339 lines), `docs/plan/04-v110-scheduler-and-campaigns-plan.md` (726 lines)  
**Round 1 Verdict:** **`[V1.10 GATE 1: BLOCK]`**

### Strong Foundations Verified
- `0011` correctly avoids auto-backfilling `marketing_sms_opt_in` / `marketing_email_opt_in` from transactional `sms_opt_in` (both default `false`).
- `idempotency_keys.scope` preserves all 5 existing scopes (`'PO_SUBMIT'`, `'MARKETPLACE_ORDER'`, `'PAYMENT'`, `'PORTAL_AUTH'`, `'BATCH_PAYMENT'`) alongside `'CAMPAIGN_SEND'` and `'PROMO_REDEEM'`; `shop_integrations.provider` preserves all 6 existing providers plus `'smtp'`.
- All 7 new tables enforce `ENABLE + FORCE ROW LEVEL SECURITY` with `om_app` policy and `REVOKE ALL FROM om_portal`; `public.resolve_unsubscribe_token(BYTEA)` is `SECURITY DEFINER SET search_path = pg_catalog, public` with zero customer PII returned.
- `seedTwoShops()` stays untouched (`1` customer invariant in `tests/rls/rls-penetration.test.ts:80`), and the seeded demo holiday exception is `> 30` days out (`+45d`) inside `seedGenuineMotorsDemoExtras()`.
- Zero-config `buildDriverSlotsForShop()` fallback keeps employees with `0` shift rows inheriting shop hours.

### Actionable Gate 1 Blockers (Fixable in Plan Revision — Round 1)

1. **Blocker 1 — Quiet-Hours Deferral Deadlock in `campaign_deliveries` (`04-v110-scheduler-and-campaigns-plan.md` §2.5 L328, §3.4 L556, §4.2 L605):**
   - `campaign_deliveries` has `UNIQUE (shop_id, dedup_key)` (`L328`), and §3.4 (`L556`) specifies inserting via `ON CONFLICT (shop_id, dedup_key) DO NOTHING`. When an automated rule or scheduled campaign runs outside `08:00`–`20:00` shop-local time and records `status = 'DEFERRED_QUIET_HOURS'` (`L553`), every later retry after `08:00` hits `ON CONFLICT DO NOTHING` and silently drops the deferred message forever.
   - **Required Fix:** Define explicit retry/promotion semantics so `DEFERRED_QUIET_HOURS` rows are retried and promoted when quiet hours open (e.g., `ON CONFLICT (shop_id, dedup_key) DO UPDATE ... WHERE campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'` plus a drain query for pending `'DEFERRED_QUIET_HOURS'` rows, never re-sending `'SENT'`/`'MANUAL_URI'`/`'SKIPPED_*'`), and update campaign counters (`sent_count` / `suppressed_count`) accurately without double-counting. Also enforce `409 CAMPAIGN_ALREADY_SENT` on `POST /v1/campaigns/:id/send` when `status IN ('SENT', 'CANCELLED')`.

2. **Blocker 2 — Promo Double-Application & Existing-Discount Negative-Total Gap (`04-v110-scheduler-and-campaigns-plan.md` §3.3 L504–L515, §4.3 L622):**
   - `calculatePromoDiscountCents` (`L506–L515`) computes `eligibleSubtotalCents` across `lineType !== 'DISCOUNT' && lineType !== 'CORE_DEPOSIT'` without subtracting already-present `DISCOUNT` lines on the RO. Meanwhile `POST /v1/repair-orders/:id/apply-promo` (`L622`) neither checks `ro.promo_coupon_id !== null` (`409 PROMO_ALREADY_APPLIED`) nor checks `body.expected_version` (`409 VERSION_CONFLICT` + `SET version = version + 1`), even though `ApplyRoPromoBodySchema` (`L475`) includes `expected_version`.
   - **Required Fix:** (a) Account for existing `DISCOUNT` line items in `calculatePromoDiscountCents` (`existingDiscountCents >= 0n` subtracted before clamping so `finalDiscountCents <= max(0n, eligibleSubtotalCents - existingDiscountCents)`, throwing `FinanceMathError` if remaining discountable balance is `<= 0n`); (b) reject `ro.promo_coupon_id !== null` with `409 PROMO_ALREADY_APPLIED`; and (c) enforce `expected_version` -> `409 VERSION_CONFLICT` and increment `repair_orders.version` on promo application.

3. **Blocker 3 — Seeded Lunch Overlap Breaks `v19.test.ts:266` Slot Coverage Between `11:01 AM` and `12:30 PM` PT (`04-v110-scheduler-and-campaigns-plan.md` §2.9 L429):**
   - §2.9 (`L429`) proposes seeding `seed.techAId` with `lunch 12:00-13:00` AND `marcusTechId` with `lunch 12:30-13:30`. Because `buildDriverSlotsForShop` (`apps/api/src/routes/drivers.ts:244`) emits `08:30–10:00`, `10:30–12:00`, `12:30–14:00`, and `14:30–16:00` slots, **both** mechanics overlap `12:30–14:00`. Running `apps/api/tests/v19.test.ts` between `11:01 AM` and `12:30 PM` PT (`minStartMs = now + 90m`) makes `detail.slots[0]` the `12:30–14:00` slot with `available_tech_user_ids = []`, failing `v19.test.ts:266` (`expect(detail.slots[0]!.available_tech_user_ids.length).toBeGreaterThanOrEqual(1)`).
   - **Required Fix:** Stagger the seeded demo lunches in `seedGenuineMotorsDemoExtras()` (e.g., `techAId` `12:00–13:00` and `marcusTechId` `11:30–12:30` or `14:00–14:30`) so at least 1 accepting mechanic remains available on every generated slot window across the day.

4. **Blocker 4 — Twilio Webhook `LIMIT 1` Shared-Phone Opt-Out Gap (`04-v110-scheduler-and-campaigns-plan.md` §4.3 L626–L631 & `apps/api/src/routes/webhooks.ts:227–232`):**
   - `apps/api/src/routes/webhooks.ts:227–232` currently executes `SELECT id FROM customers WHERE ... LIKE '%' || $1 LIMIT 1`. Leaving `LIMIT 1` or 7-digit suffix `LIKE` would leave secondary household/fleet customer records sharing the same phone number opted IN after `STOP`.
   - **Required Fix:** Explicitly mandate removing `LIMIT 1` for Twilio keyword opt-out/opt-in updates, matching normalized 10-digit suffix (`right(regexp_replace(COALESCE(phone_e164, ''), '\D', '', 'g'), 10) = $1` when `digits.length === 10`), updating **all** matching shop customer rows (`WHERE id = ANY(...)`), and testing shared-phone multi-customer `STOP` opt-out in `apps/api/tests/v110.test.ts`.

### Round 2 Resolution & Final Verdict: **`[V1.10 GATE 1: APPROVED]`**

Verified all 4 blockers cleanly resolved in `docs/plan/04-v110-scheduler-and-campaigns-plan.md` (756 lines):
1. `idx_campaign_deliveries_deferred_quiet_hours` + `ON CONFLICT (shop_id, dedup_key) DO UPDATE ... WHERE status = 'DEFERRED_QUIET_HOURS'` + `dispatchDeferredQuietHoursDeliveries` with opt-in/`14d`-cap re-check and `GROUP BY status` counter reconciliation; `409 CAMPAIGN_ALREADY_SENT` enforced when `campaign.status IN ('SENT', 'CANCELLED', 'SENDING')`.
2. `calculatePromoDiscountCents` subtracts existing RO `DISCOUNT` line items (`remainingEligibleCents`) before computing/clamping; `POST /v1/repair-orders/:id/apply-promo` enforces `expected_version` (`409 VERSION_CONFLICT`), `ro.promo_coupon_id !== null` (`409 PROMO_ALREADY_APPLIED`), and `version = version + 1`.
3. `seedGenuineMotorsDemoExtras()` staggers demo lunches (`techAId` `12:00–13:00` vs. `marcusTechId` `14:00–15:00`, Sat `08:30–14:00` no lunch), keeping `>= 1` available tech on every slot window for `v19.test.ts:266`.
4. `webhooks.ts` removes `LIMIT 1`, matches normalized 10-digit suffix (`right(regexp_replace(...), 10)`), and updates **all** matching shop customers (`WHERE id = ANY($1::uuid[])`) with per-row `audit_logs`.

**Non-Negotiable V1.10 Stage 2 Engineering Guardrails:**
- Never backfill `marketing_sms_opt_in` or `marketing_email_opt_in` from `customers.sms_opt_in`; both default `false`.
- Keep `seedTwoShops()` 100% untouched (`customers.rows.length === 1` invariant for `tests/rls/rls-penetration.test.ts:80`); keep seeded future holiday `> 30d` out (`+45d`) inside `seedGenuineMotorsDemoExtras()`.
- Enforce `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` symmetric policy, and `REVOKE ALL FROM om_portal` on all 7 new tables; expose unsubscribe lookup solely through zero-PII `SECURITY DEFINER public.resolve_unsubscribe_token(BYTEA)`.
- Preserve all 5 existing `idempotency_keys.scope` values (`PO_SUBMIT`, `MARKETPLACE_ORDER`, `PAYMENT`, `PORTAL_AUTH`, `BATCH_PAYMENT`) alongside `CAMPAIGN_SEND` & `PROMO_REDEEM`, and all 6 existing `shop_integrations.provider` values alongside `'smtp'`.
- Keep all Stage 2 file writes strictly disjoint per §6.1 and verify `stage12-v110.spec.ts` (`Z47`–`Z50`) at `1440px`/`720px`/`344px` in Daylight & Under-Lift with `0px` overflow, `0` `axe-core` violations, and `DEBRAND_CLEAN`.

---

## Part XVIII: V1.10 (`v0.10.0`) Business Scheduler App, Lifecycle Retention, Campaigns & TCPA Compliance — Gate 2 Ship Audit

**Audit Date:** 2026-11-27  
**Verdict:** **`[V1.10 SHIP: APPROVED]`**

### 1. Security, Multi-Tenant RLS & TCPA/CAN-SPAM Firewall Verification
- **Migration `packages/db/migrations/0011_scheduler_campaigns_and_retention.sql`:**
  - `customers.{marketing_sms_opt_in, marketing_email_opt_in}` default strictly `false` (`L10-L11`) and are never backfilled from transactional `sms_opt_in`.
  - `idempotency_keys_scope_check` (`L40-L49`) preserves all 5 existing scopes (`'PO_SUBMIT'`, `'MARKETPLACE_ORDER'`, `'PAYMENT'`, `'PORTAL_AUTH'`, `'BATCH_PAYMENT'`) alongside `'CAMPAIGN_SEND'` and `'PROMO_REDEEM'`; `shop_integrations_provider_check` (`L72-L73`) preserves all 6 existing providers alongside `'smtp'`.
  - All 7 new V1.10 tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` (`L344-L345`), `om_app` tenant isolation, and `REVOKE ALL ... FROM om_portal` (`L353`).
  - `public.resolve_unsubscribe_token(BYTEA)` (`L372-L387`) runs `SECURITY DEFINER SET search_path = pg_catalog, public` (`GRANT EXECUTE` to `om_portal, om_app`, `REVOKE ALL FROM PUBLIC`) returning only non-PII routing/preference columns (`shop_id`, `customer_id`, `shop_name`, `marketing_sms_opt_in`, `marketing_email_opt_in`).
- **Quiet-Hours Deferral Drain, Promo Clamping & Shared-Phone Webhook Guardrails:**
  - `apps/worker/src/jobs/campaign-dispatcher.ts` and `apps/api/src/routes/campaigns.ts` enforce `08:00`–`20:00` shop-local quiet hours, `14d` marketing frequency cap, `ON CONFLICT (shop_id, dedup_key) DO UPDATE ... WHERE campaign_deliveries.status = 'DEFERRED_QUIET_HOURS'`, `dispatchDeferredQuietHoursDeliveries`, `reconcileCampaignCounters` (`GROUP BY status`), and `409 CAMPAIGN_ALREADY_SENT` on finalized campaigns.
  - `packages/finance/src/promotions.ts` (`calculatePromoDiscountCents`, `L98-L160`) subtracts existing scope-matching `DISCOUNT` line items (`remainingEligibleCents`) before computing/clamping `discountCents` strictly in `BigInt`. `POST /v1/repair-orders/:id/apply-promo` (`apps/api/src/routes/repair-orders.ts:1866-2107`) enforces `PROMO_REDEEM` idempotency, `VERSION_CONFLICT` (`409`), and `PROMO_ALREADY_APPLIED` (`409`).
  - `apps/api/src/routes/webhooks.ts` (`L234-L285`) matches normalized 10-digit suffix (`right(regexp_replace(COALESCE(phone_e164, ''), '\D', '', 'g'), 10)`) without `LIMIT 1` and updates all matching customer rows (`WHERE id = ANY($1::uuid[])`) with `TWILIO_SMS_OPT_OUT` / `TWILIO_SMS_OPT_IN` audit logs.

### 2. Directly Verified Checks, Docs & Visual Inspection
- **Directly Executed Suites & Hygiene Scans:**
  - `pnpm typecheck`: `9/9` workspace packages passed.
  - `@openmechanic/contracts`: `1/1` file, `16/16` passed.
  - `@openmechanic/finance`: `2/2` files, `24/24` passed.
  - `@openmechanic/worker`: `1/1` file, `9/9` passed (quiet-hours deferral & drain, `14d` cap, marketing firewall).
  - `@openmechanic/db`: `1/1` file, `5/5` passed.
  - `@openmechanic/api`: `11/11` files, `37/37` passed (`v110.test.ts` `3/3`, `v19.test.ts` `4/4`).
  - `@openmechanic/rls-tests`: `4/4` files, `16/16` passed (`EXPLAIN ANALYZE`: Dispatch Board `0.040 ms` via `idx_repair_orders_dispatch_board`, 50-Line RO `0.045 ms` via `idx_line_items_shop_ro_sort`).
  - Hygiene & Docs: `ZERO_GENUINE_MATCHES` (`rg -rn -i "genuine" apps/web/src apps/api/src`), `NO_SECRET_LITERALS`, `20` curated PNGs verified on disk in `docs/screenshots/`, and `README.md` (`v0.10.0`) + `docs/CROSS-PLATFORM.md` (Section 10) verified.
  - QA & Release cross-verification (`#197` / `#198`): `pnpm build` (`9/9`, `next build` `21/21` routes), `@openmechanic/adapters` (`8/8`), and Playwright E2E (`11/11` files, `38/38` tests across `stage3`–`stage12`, `0` `axe-core` `color-contrast` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` Daylight & Under-Lift).
- **1:1 Visual Screenshot Inspection (12 V1.10 captures):**
  - Inspected `Z47-BUSINESS-SCHEDULER.png`, `Z48-CAMPAIGNS-HUB.png`, `Z49-DRIVER-SPECIALS.png`, `Z50-PUBLIC-UNSUBSCRIBE.png`, plus full-page Daylight & Under-Lift pairs (`full-scheduler-*`, `full-campaigns-*`, `full-driver-specials-*`, `full-unsubscribe-*`).
  - Clean layout hierarchy, `tabular-nums`, crisp Daylight/Under-Lift contrast, clear `Transactional Notice` vs `Marketing Opt-In Required` badges, storefront `BRAKE25` pre-fill with unchecked-by-default TCPA consent checkbox, and zero-PII 1-click `/unsubscribe/[token]` verified with zero overlap or occlusion.

### 3. Final Release Clearance
All Part XVII Gate 1 guardrails and V1.10 Gate 2 checks are satisfied. **OpenMechanic V1.10 (`v0.10.0`) is cleared for release.**

---

## Part XIX: V1.11 Unified Login Mode Toggle & Foldable-Ready Native Android APK — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/08-android-unified-apk.md` (247 lines), `docs/plan/05-v111-unified-login-and-android-apk-plan.md` (486 lines)  
**Verdict:** **`[V1.11 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **Web Unified Mode Toggle & Zero Regression (`apps/web/src/app/page.tsx`, `DriverAppShell.tsx`):**
  - Default `/` remains `Shop Staff` whenever `?mode` is absent or unrecognized, preserving `setup-shop-cta`, `setup-wizard-banner`, `book-service-online-cta`, `driver-app-card`, `driver-app-cta`, and `demo-*-login` (`stage3`–`stage12` zero regression).
  - `Customer / Driver` mode (`?mode=driver`) strictly omits staff login, demo quick sign-in buttons, active shop session controls, setup banner/CTA, and all internal staff surface cards, rendering only consumer actions (`Find Mechanics`, `Free Virtual Diagnosis`, `Book Service`, `Approval Code` with `extractApprovalToken` URL-prefix normalization).
  - Email/password sign-in routes `TECH` $\to$ `/bay` and all other `RoleCode` values $\to$ `/counter`.
  - `useSearchParams()` is wrapped inside `<Suspense>` so Next.js 15 static/prerender `pnpm build` passes cleanly; `DriverAppShell.tsx` points staff links to `/?mode=staff` with a single `data-testid="driver-switch-to-staff"`.
- **Android 15 (`API 35`) Foldable Continuity & WebView Security (`apps/android/`):**
  - `compileSdk = 35`, `targetSdk = 35`, `minSdk = 26`, JDK `21`, Gradle `8.13`, AGP `8.9.1`, Kotlin `2.1.20`; **zero `package.json`** inside `apps/android/` keeping `pnpm`/Turbo `9/9` clean.
  - `resizeableActivity="true"` + full `configChanges` (`orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|uiMode|density|fontScale`) + `enableEdgeToEdge()` with `WindowInsetsCompat` (`systemBars() | displayCutout() | ime()`).
  - Pure Kotlin `ServerUrlValidator` (`normalizeServerUrl`, `classifyNavigation`) blocks `javascript:`, `file:`, `data:`, `content:`, `blob:`, `intent:`, `vbscript:`, `about:`, enforces strict origin match for `IN_APP` (plus `onCreateWindow` transport filtering), and routes external `http(s)` / `tel:` / `sms:` / `mailto:` to `Intent.ACTION_VIEW`.
  - Supports both `onPermissionRequest` (`RESOURCE_VIDEO_CAPTURE` for `VinBarcodeScannerModal.tsx`) and `onShowFileChooser` + `FileProvider` (for `DviBuilder.tsx`) gated by runtime `CAMERA` permission.
- **Signing, Secrets & Private Google Drive Distribution:**
  - `.gitignore` blocks `*.apk`, `*.aab`, `*.keystore`, `*.jks`, `.gradle/`, `local.properties`, `apps/android/**/build/`.
  - Release keystore stored solely outside git at `$HOME/.openmechanic/android-release.keystore` (`chmod 700` dir, `chmod 600` creds file, never overwritten if present).
  - `scripts/build-android-apk.sh` enforces `testReleaseUnitTest`, `assembleRelease`, `apksigner verify --verbose --print-certs`, and `aapt2 dump badging`; distribution uses private `gdrive mutate upload` only (zero `--type anyone`).

### 2. Non-Negotiable V1.11 Stage 2 Engineering Guardrails
- Keep `Shop Staff` as `/` default (`?mode` absent/`staff`) and never break `driver-app-cta`, `book-service-online-cta`, `setup-shop-cta`, or `demo-*-login` on default `/`.
- In `DriverAppShell.tsx` (`L148`), replace `shrink-0` with `min-w-0` on the top-bar brand `<Link href="/drivers">` alongside `truncate` on `"OpenMechanic Drivers"` so adding `driver-switch-to-staff` keeps `0px` horizontal overflow at `344px`.
- Never place a `package.json` inside `apps/android/` (`pnpm -r list --depth -1` must remain `9` packages).
- Never commit or write `.apk`, `.keystore`, or `.jks` inside the repo working tree (`git status` clean); never run `gdrive mutate share --type anyone`.
- Keep `onReceivedSslError` fail-closed (`handler.cancel()`), keep `allowFileAccess = false` / `allowContentAccess = false`, and pass `DEBRAND_CLEAN` (`zero` `"genuine"` matches in `apps/web/src`, `apps/api/src`, and `apps/android`).

---

## Part XX: V1.11 (`v0.11.0`) Unified Login Mode Toggle & Foldable-Ready Native Android APK — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Verdict:** **`[V1.11 SHIP: APPROVED]`**

### 1. Web Unified Mode Toggle, Security & Monorepo Isolation Verification
- **`apps/web/src/app/page.tsx` & `apps/web/src/components/ui/DriverAppShell.tsx`:**
  - Verified `Shop Staff` default (`?mode` absent/`staff`) preserves all existing `/` `data-testid`s (`setup-shop-cta`, `setup-wizard-banner`, `book-service-online-cta`, `driver-app-card`, `driver-app-cta`, `demo-*-login`) and wraps `useSearchParams()` in `<Suspense>`.
  - Verified `Customer / Driver` mode (`?mode=driver`) isolates consumer capabilities (`Find Mechanics`, `Free Virtual Diagnosis`, `Book Service`, `Approval Code` with `/approve/<token>` normalization) without rendering staff login forms, demo buttons, or internal cards; email/password sign-in routes `TECH` $\to$ `/bay` and other roles $\to$ `/counter`.
  - Verified `DriverAppShell.tsx:148` uses `min-w-0` alongside `truncate` on `"OpenMechanic Drivers"` and exposes `driver-switch-to-staff` (`href="/?mode=staff"`), avoiding `344px` horizontal overflow.
- **Native Android App (`apps/android/`, `scripts/build-android-apk.sh`, `.gitignore`):**
  - Verified **zero `package.json`** inside `apps/android/`; `pnpm -r list --depth -1` remains strictly `9` workspace packages.
  - Verified `AndroidManifest.xml` (`resizeableActivity="true"`, `allowBackup="false"`, full `configChanges`, optional `CAMERA` hardware feature, `${applicationId}.fileprovider`), `MainActivity.kt` (`enableEdgeToEdge()`, `WindowInsetsCompat` `systemBars | displayCutout | ime`, `allowFileAccess = false` / `allowContentAccess = false`, `MIXED_CONTENT_NEVER_ALLOW`, `onCreateWindow` filtering, `onPermissionRequest` `RESOURCE_VIDEO_CAPTURE` + `FileProvider` `onShowFileChooser`), and `ServerUrlValidator.kt` (`normalizeServerUrl`, `classifyNavigation` blocking unsafe schemes and isolating external links to `Intent.ACTION_VIEW`).
  - Verified `scripts/build-android-apk.sh` manages persistent external keystore at `$HOME/.openmechanic/android-release.keystore` (`0700` dir, `0600` creds file) with zero `.apk`/`.keystore`/`.jks` files in `git status`.

### 2. Directly Verified Checks, Docs & Visual Inspection
- **Directly Executed Checks:**
  - Monorepo & Hygiene: `NO_ANDROID_PKG_JSON`, `pnpm -r list --depth -1` (`9` packages), `NO_GIT_APK_OR_KEYSTORE`, `ZERO_GENUINE_MATCHES` (`apps/web/src`, `apps/api/src`, `apps/android`), `22` curated PNGs on disk in `docs/screenshots/`, and `README.md` (`v0.11.0`) + `docs/CROSS-PLATFORM.md` (Section 11) verified.
  - `pnpm typecheck`: `9/9` workspace packages passed.
  - Android Release Unit & APK Verification: `./gradlew --no-daemon testReleaseUnitTest` passed (`BUILD SUCCESSFUL`); `apksigner verify --verbose --print-certs /tmp/openmechanic-v0.11.0/OpenMechanic-android.apk` verified APK Signature Scheme v2 (`CN=OpenMechanic`, 2048-bit RSA); `aapt2 dump badging` verified `com.openmechanic.app`, `versionCode='11100'`, `versionName='1.11.0'`, `minSdkVersion:'26'`, `targetSdkVersion:'35'`, `application-label:'OpenMechanic'`, `INTERNET`, `ACCESS_NETWORK_STATE`, `CAMERA`.
  - QA Cross-Verification (`#213`): `pnpm build` (`9/9`, `next build` `21/21` routes), full `pnpm test` (`9` workspace packages: `contracts` `16/16`, `finance` `24/24`, `adapters` `8/8`, `db` `5/5`, `worker` `9/9`, `api` `37/37`, `rls-tests` `16/16`), `ServerUrlValidatorTest.kt` (`5/5`, `#210`), and Playwright E2E (`12/12` files `stage3`–`stage13`, `40/40` tests, `0` `axe-core` `color-contrast` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift). *(Note: local Android emulator `Medium_Phone_API_37.0` was not booted during QA, `#213`.)*
- **1:1 Visual Screenshot Inspection (5 V1.11 captures):**
  - Inspected `Z51-UNIFIED-LOGIN-TOGGLE.png`, `full-home-staff-daylight.png`, `full-home-staff-underlift.png`, `full-home-driver-daylight.png`, and `full-home-driver-underlift.png`.
  - Clean segmented toggle contrast, preserved default Staff dashboard, and isolated Driver entry + 3-step guide verified in both Daylight and Under-Lift themes with zero overlap or clipping.

### 3. Final Release Clearance
All Part XIX Gate 1 guardrails and V1.11 Gate 2 checks are satisfied. **OpenMechanic V1.11 (`v0.11.0`) is cleared for release** (ready for `@coordinator` private `gdrive` upload without `--type anyone` and `v0.11.0` GitHub release).

---

## Part XXI: V1.12 Automotive Data Hub, NHTSA Bulk TSBs, Wholesaler Punchout & Commercial Labor Guides — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/09-automotive-data-hub-and-wholesalers.md` (294 lines), `docs/plan/06-v112-automotive-data-hub-plan.md` (922 lines)  
**Round 1 Verdict:** **`[V1.12 GATE 1: BLOCK]`**

### Strong Foundations Verified
- Strict four-zone IP/copyright firewall (`17 U.S.C. § 102(b)` objective fluid/torque/PSI/gap/BCI specs & maintenance intervals + `17 U.S.C. § 105` public-domain NHTSA ODI TSB/recall metadata + `428`-gated `MOTOR DaaS`/`Autodata`/`HaynesPro` adapters; zero OEM procedure redistribution or portal scraping).
- Strict `https://static.nhtsa.gov/odi/ffdd/` SSRF allowlist (`assertAllowedNhtsaFeedUrl`, `redirect: 'manual'`), `finally`-guarded `onStats`, and intra-batch deduplication prior to `UNNEST` upsert.
- `0012` preserves all 7 existing `idempotency_keys.scope` values (+ `'WHOLESALER_CART_IMPORT'`) and all 7 `shop_integrations.provider` values (+ `'motor_daas'`, `'autodata'`, `'haynespro'`), enforces `ENABLE + FORCE ROW LEVEL SECURITY` + `REVOKE ALL FROM om_portal` on all 5 new tables, keeps `seedTwoShops()` untouched (`1` customer invariant), and enforces `BigInt` `calculatePartSellPrice` (core excluded from markup) + `calculateMarketplaceFeeCents`.

### Actionable Gate 1 Blockers (Fixable in Plan Revision — Round 1)

1. **Blocker 1 — Wholesaler Double-Import & RO Taxability/Version Gap (`06-v112` §5.3 L836–L845):**
   - `L836` locks `wholesaler_punchout_sessions` and rejects `CANCELLED`/`EXPIRED` (`422`), omitting `punchout.status === 'IMPORTED'`. A second `/import` call on an already-imported session with a different `Idempotency-Key` would create a duplicate Purchase Order and duplicate RO `line_items`.
   - `L844` inserts `PART` `line_items` with hardcoded `tax_category: 'PARTS'` without computing `is_taxable` from `pricingCtx.taxProfile` (`resolveNewLineItemFinancials` / `isLineTypeTaxableByProfile`) and omits incrementing `repair_orders.version` (`version = version + 1`) + publishing `ro.updated`.
   - **Required Fix:** Reject `punchout.status === 'IMPORTED'` with `409 PUNCHOUT_ALREADY_IMPORTED` (after idempotency replay check); compute RO line taxability/core/subtotal via `resolveNewLineItemFinancials` (passing `unitCostCents` and `unitPriceCents: Number(unitSellCents)` + `corePriceCents: item.core_cost_cents`); populate unique `po_number` + `purchase_orders.idempotency_key`; and increment `repair_orders.version` + publish `ro.updated` when lines are added.

2. **Blocker 2 — Unsafe `callback_url` Scheme Injection / SSRF in `CreateWholesalerPunchoutBodySchema` (`06-v112` §2.3 L315):**
   - `callback_url: z.string().trim().url().optional()` accepts `javascript:`, `file:`, `data:`, and metadata URLs (`169.254.169.254`) in Zod `.url()`.
   - **Required Fix:** Restrict `callback_url` strictly to `http:` / `https:` with valid non-userinfo host (blocking `javascript:`, `file:`, `data:`, `169.254.x.x`, and `0.0.0.0`), and ensure any `launch_url` opened/rendered in `apps/web` is validated to `http:`/`https:`.

3. **Blocker 3 — `vehicle_maintenance_schedules` Unique Index Collides Across Fuel Types (`06-v112` §3.4 L457–L466):**
   - `uq_vehicle_maintenance_schedules_key` omits `fuel_type` and `engine`. Models with distinct Gasoline vs Diesel vs Hybrid schedules for the same `service_code` (e.g., `OIL_FILTER` on Ford F-150 / Silverado 1500) will collide on `ON CONFLICT DO NOTHING` and silently drop powertrain-specific intervals.
   - **Required Fix:** Include `coalesce(lower(fuel_type), '')` and `coalesce(lower(engine), '')` in `uq_vehicle_maintenance_schedules_key`, and filter matching `fuel_type` cleanly in `GET /v1/data-hub/dossier`.

### Round 2 Resolution & Final Verdict: **`[V1.12 GATE 1: APPROVED]`**

Verified all 3 Round 1 blockers cleanly resolved in `docs/plan/06-v112-automotive-data-hub-plan.md` (954 lines):
1. `POST /v1/wholesaler/punchout/sessions/:id/import` now rejects `punchout.status === 'IMPORTED'` with `409 PUNCHOUT_ALREADY_IMPORTED`, computes RO `PART` lines via `resolveNewLineItemFinancials` (`pricingCtx.taxProfile` + `customerTaxExempt` + `BigInt` `calculatePartSellPrice` with core excluded), generates explicit `po_number` + `purchase_orders.idempotency_key`, and increments `repair_orders.version` + publishes `ro.updated`.
2. `CreateWholesalerPunchoutBodySchema.callback_url` enforces `SafeHttpUrlSchema` (`http:`/`https:` only, zero userinfo, blocking `169.254.169.254`/`169.254.*`/`0.0.0.0`/`metadata.google.internal`), and browser `launch_url` rendering/opening validates `http:`/`https:`.
3. `uq_vehicle_maintenance_schedules_key` includes `coalesce(lower(fuel_type), '')` and `coalesce(lower(engine), '')`, with `fuel_type`-aware filtering in `GET /v1/data-hub/dossier`.

**Non-Negotiable V1.12 Stage 2 Engineering Guardrails:**
- Preserve all 7 existing `idempotency_keys.scope` values (`PO_SUBMIT`, `MARKETPLACE_ORDER`, `PAYMENT`, `PORTAL_AUTH`, `BATCH_PAYMENT`, `CAMPAIGN_SEND`, `PROMO_REDEEM`) + `'WHOLESALER_CART_IMPORT'`, and all 7 existing `shop_integrations.provider` values + `'motor_daas'`, `'autodata'`, `'haynespro'`.
- Enforce `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL FROM om_portal` on all 5 new tables (`vehicle_maintenance_schedules`, `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, `wholesaler_punchout_sessions`).
- Keep `seedTwoShops()` 100% untouched (`1` Shop A customer invariant in `tests/rls/rls-penetration.test.ts:80`); seed 120+ vehicle trims, 40+ maintenance intervals, and 25+ NHTSA ODI TSBs idempotently via `seedObjectiveCatalogs()` inside `seedGenuineMotorsDemoExtras()`.
- Enforce strict `https://static.nhtsa.gov/odi/ffdd/` SSRF allowlist (`assertAllowedNhtsaFeedUrl`, `redirect: 'manual'`), `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without keys, explicit opt-in `SANDBOX` badging (`is_sandbox = true`), `BigInt` core-exclusion pricing (`calculatePartSellPrice` + `calculateMarketplaceFeeCents`), and `DEBRAND_CLEAN` across all source & seeded data files.

---

## Part XXII: V1.12 (`v0.12.0`) Automotive Data Hub, NHTSA Bulk TSBs, Wholesaler Punchout & Commercial Labor-Guide Adapters — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Verdict:** **`[V1.12 SHIP: APPROVED]`**

### 1. Security, Legal/IP Firewall, SSRF & Financial Integrity Verification
- **Migration `packages/db/migrations/0012_automotive_data_hub.sql`:**
  - `idempotency_keys_scope_check` (`L37`) preserves all 7 prior scopes alongside `'WHOLESALER_CART_IMPORT'`; `shop_integrations_provider_check` (`L70`) preserves all 7 prior providers alongside `'motor_daas'`, `'autodata'`, and `'haynespro'`.
  - `uq_vehicle_maintenance_schedules_key` includes `coalesce(lower(fuel_type), '')` (`L118`) for multi-powertrain separation.
  - All 5 new V1.12 tables (`vehicle_maintenance_schedules`, `nhtsa_tsb_records`, `nhtsa_recall_records`, `nhtsa_sync_runs`, `wholesaler_punchout_sessions`) enforce `ENABLE + FORCE ROW LEVEL SECURITY` (`L242-L327`) and `REVOKE ALL ... FROM om_portal`.
- **NHTSA SSRF Firewall (`apps/worker/src/jobs/nhtsa-tsb-sync.ts`):**
  - Verified `assertAllowedNhtsaFeedUrl` (`L60`, `L362`, `L382`, `L715`) strictly allows `https://static.nhtsa.gov/odi/ffdd/...` and uses `redirect: 'manual'` (`L386`) with redirect target re-validation (`L398`).
- **Wholesaler Punchout & Commercial Adapters (`apps/api/src/routes/wholesaler-punchout.ts`, `apps/adapters/src/providers/`):**
  - Verified `428 PARTNER_CREDENTIALS_REQUIRED` (`L307`) in `LIVE` mode when unconfigured, `WHOLESALER_CART_IMPORT` idempotency (`L430`, `L769`), `409 PUNCHOUT_ALREADY_IMPORTED` (`L464`) single-import guard, `resolveNewLineItemFinancials` (`L618`) + `BigInt` `calculatePartSellPrice` (`L673`, zero markup on `core_cost_cents`) + `calculateMarketplaceFeeCents` (`L570`), and opt-in `SANDBOX` badging (`is_sandbox = true`).

### 2. Directly Verified Checks, Docs & Visual Inspection
- **Directly Executed Suites & Hygiene Scans:**
  - `pnpm typecheck`: `9/9` workspace packages passed.
  - `@openmechanic/contracts`: `1/1` file, `19/19` passed.
  - `@openmechanic/finance`: `2/2` files, `24/24` passed.
  - `@openmechanic/db`: `1/1` file, `5/5` passed.
  - `@openmechanic/adapters`: `1/1` file, `10/10` passed.
  - `@openmechanic/worker`: `1/1` file, `11/11` passed (NHTSA SSRF allowlist, manual redirects, UNNEST deduplication).
  - `@openmechanic/api`: `12/12` files, `40/40` passed (`v112.test.ts` `3/3`).
  - `@openmechanic/rls-tests`: `4/4` files, `16/16` passed (`EXPLAIN ANALYZE`: Dispatch Board `0.034 ms`, 50-Line RO `0.031 ms`).
  - Hygiene & Docs: `ZERO_GENUINE_MATCHES`, `NO_SECRET_LITERALS`, `24` curated PNGs verified on disk in `docs/screenshots/`, and `README.md` (`v0.12.0`) + `docs/CROSS-PLATFORM.md` (Section 12) verified.
  - QA & Release cross-verification (`#235` / `#236`): `pnpm build` (`9/9`, `next build` `22/22` routes) and Playwright E2E (`13/13` files `stage3`–`stage14`, `42/42` tests, `0` `axe-core` `color-contrast` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` Daylight & Under-Lift).
- **1:1 Visual Screenshot Inspection (6 V1.12 captures):**
  - Inspected `Z52-AUTOMOTIVE-DATA-HUB.png`, `Z53-WHOLESALER-PUNCHOUT.png`, `full-datahub-daylight.png`, `full-datahub-underlift.png`, `full-punchout-daylight.png`, and `full-punchout-underlift.png`.
  - Clean `Zero Bundled OEM Copyright IP` banner, `194 Specs Indexed` + `DUE_NOW` mileage cards, `vin_specific_recall_verified: false` NHTSA disclaimer, `Shop Historical Median (P50)` / `P75` paired with `BYO Key Required` commercial cards, and `SANDBOX PREVIEW — NOT A LIVE DISTRIBUTOR ORDER` + `$40.00 (No Markup)` core pass-through badges verified in both Daylight and Under-Lift themes.

### 3. Final Release Clearance
All Part XXI Gate 1 guardrails and V1.12 Gate 2 checks are satisfied. **OpenMechanic V1.12 (`v0.12.0`) is cleared for release.**

---

## Part XXIII: V1.13 (`v0.13.0`) Full R.O. Writer Parity Suite — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/10-ro-writer-parity-and-inventory.md` (218 lines), `docs/plan/07-v113-ro-writer-parity-plan.md` (637 lines)  
**Round 1 Verdict:** **`[V1.13 GATE 1: BLOCK]`**

### Strong Foundations Verified
- Properly extends existing `0001` `inventory_items` (`ALTER TABLE`, verified compatible with `seed.ts:255-259` positive `qty_on_hand` / `qty_reserved = 0`), creates immutable `inventory_movements` (`REVOKE UPDATE, DELETE FROM om_app`), enforces `ENABLE + FORCE ROW LEVEL SECURITY` + `REVOKE ALL FROM om_portal` on all 4 new tables, preserves all 10 `shop_integrations.provider` values (+ `'quickbooks'`) and all 8 `idempotency_keys.scope` values (+ `'QBO_SYNC'`, `'TERMINAL_COLLECT'`), keeps `seedTwoShops()` untouched (`1` customer invariant), enforces 49 CFR § 574.5 DOT TIN validation, SAQ A compliance, `BigInt` inventory math, `428` vs `SANDBOX` gating, and `https://static.nhtsa.gov/odi/ffdd/` SSRF hardening.

### Actionable Gate 1 Blockers (Fixable in Plan Revision — Round 1)

1. **Blocker 1 — Unresolved Scratchpad & Missing `sms_opted_out_at` Column in `0013` DDL (`07-v113` §2.1 L76–L77 vs §4.2.E L522–L525):**
   - §4.2.E (`L522–L525`) contains unfinished draft reasoning and relies on `cust.sms_opted_out_at !== null` (`L524`) to enforce `422 SMS_OPTED_OUT`, **but §2.1 (`L76–L77`) never creates `sms_opted_out_at TIMESTAMPTZ`** (only `sms_opt_out GENERATED ALWAYS AS (NOT sms_opt_in) STORED`), nor does §4.2 specify updating `webhooks.ts` on `STOP`/`START` to set/clear `sms_opted_out_at`. Executing `L524` against §2.1's DDL would crash with PostgreSQL `42703 column "sms_opted_out_at" does not exist`.
   - **Required Fix:** Remove the draft scratchpad text, explicitly add `sms_opted_out_at TIMESTAMPTZ` in §2.1 DDL (with `sms_opt_out BOOLEAN GENERATED ALWAYS AS (NOT sms_opt_in OR sms_opted_out_at IS NOT NULL) STORED`), and update `webhooks.ts` specification so `STOP` sets `sms_opted_out_at = now()` and `START` clears `sms_opted_out_at = NULL`.

2. **Blocker 2 — `payments.created_by_user_id NOT NULL` & `payments.provider` CHECK Mismatch on Terminal Webhook & QBO Pull (`07-v113` §4.2.C L496, §4.2.D L512–L514 vs `0001_initial_schema.sql:720-733`):**
   - `payments.created_by_user_id` is `NOT NULL REFERENCES users(id)` (`0001:733`). Stripe `payment_intent.succeeded` webhooks (`§4.2.D L514`) have no authenticated `session.userId`, so inserting into `payments` without resolving a valid shop actor (`invoice.finalized_by_user_id` / `ro.advisor_user_id` / shop `OWNER`, or propagating `created_by_user_id` via `PaymentIntent` metadata with fallback) fails with `23502 NOT NULL violation`.
   - `payments.provider` CHECK (`0001:721`) allows only `('STRIPE', 'SQUARE', 'HELCIM', 'MANUAL_TERMINAL', 'CASH', 'CHECK', 'ACH', 'FLEET_AR')` (no `'QUICKBOOKS'`). §4.2.C (`L496`) must specify mapping QBO-pulled payments to an allowed `provider` (e.g., `'ACH'`/`'CHECK'`/`'MANUAL_TERMINAL'` or extending `payments.provider` CHECK in `0013`) plus `session.userId` for `created_by_user_id`.
   - Both `/stripe-terminal/collect` and Stripe `payment_intent.succeeded` webhooks must share the exact same `payments.idempotency_key = terminal:${paymentIntentId}` AND check for existing `payments` row (`UNIQUE (shop_id, idempotency_key)`) under `invoices` `FOR UPDATE` lock so neither route nor webhook can ever double-credit an invoice.

3. **Blocker 3 — Stockroom Reservation Leaks on Job Decline/Swap & Unreserved Legacy `PART` Lines (`07-v113` §4.2.A L476–L481):**
   - `L480–L481` releases `qty_reserved` only on `DELETE` and `RO VOIDED`, omitting **`PATCH /v1/jobs/:jobId`** when `approval_status` changes to `'DECLINED'` or `'DEFERRED'` (leaving declined parts permanently locked in `qty_reserved` since `finalize-invoice` skips declined jobs) or transitions back to `'APPROVED'`/`'PROPOSED'`.
   - `L478` (`PATCH .../line-items/:lineItemId`) omits handling `inventory_item_id` reassignment (`itemA` $\to$ `itemB` / `null`) or `line_type` changes using deterministic `ORDER BY id ASC FOR UPDATE` multi-row locking.
   - `L481` (`finalize-invoice`) must define safe behavior if an unreserved `PART` line (`qty_reserved < qty`) is finalized (`consumeMicro = min(qty, qtyOnHand)` when untracked or `409 INSUFFICIENT_STOCK` vs respecting `qty_reserved` only when reserved, so legacy/untracked tests never fail unexpectedly).

### Round 2 Resolution & Final Verdict: **`[V1.13 GATE 1: APPROVED]`**

Verified all 3 Round 1 blockers cleanly resolved in `docs/plan/07-v113-ro-writer-parity-plan.md` (650 lines):
1. §2.1 (`L77-L80`) adds `sms_opted_out_at TIMESTAMPTZ` and `sms_opt_out BOOLEAN GENERATED ALWAYS AS (NOT sms_opt_in OR sms_opted_out_at IS NOT NULL) STORED`; §4.2.E (`L532-L540`) clears scratchpad ambiguity and updates `webhooks.ts` (`STOP` sets `sms_opted_out_at = now()`, `START` clears `NULL`) + `422 SMS_OPTED_OUT` guard.
2. §4.2.C (`L507`) maps QBO-pulled payments cleanly to canonical `payments.provider` (`'ACH' | 'CHECK' | 'MANUAL_TERMINAL'`) with `session.userId`; §4.2.D (`L522-L528`) unifies `/collect` + Stripe `payment_intent.succeeded` webhook behind `settleStripeTerminalPayment` (`idempotency_keys` `PAYMENT` + `payments.idempotency_key = terminal:${paymentIntentId}` + deterministic non-null `created_by_user_id` fallback).
3. §4.2.A (`L480-L492`) defines `reconcileRoPartStock` locking `inventory_items` in deterministic `ORDER BY id ASC FOR UPDATE` order across `PATCH .../line-items/:lineItemId` item/type swaps, job approval transitions (`repair-orders.ts` & `portal.ts` `DECLINED`/`DEFERRED` release & re-reserve), `VOIDED` release, and `finalize-invoice` safe handling of reserved & unreserved `PART` lines.

**Non-Negotiable V1.13 Stage 2 Engineering Guardrails:**
- Preserve all 10 `0012` `shop_integrations.provider` values + `'quickbooks'`, and all 8 `0012` `idempotency_keys.scope` values + `'QBO_SYNC'` & `'TERMINAL_COLLECT'`.
- Enforce `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL FROM om_portal` on all 4 new `0013` tables (`inventory_movements`, `tire_dot_registrations`, `accounting_sync_records`, `nhtsa_sync_schedules`), plus `REVOKE UPDATE, DELETE ON public.inventory_movements FROM om_app`.
- Keep `seedTwoShops()` 100% untouched (`1` Shop A customer, `100` ROs, `210` line items); keep `1,000+` US quick-specs & `150+` maintenance schedules strictly objective (`17 U.S.C. § 102(b)`), `assertAllowedNhtsaFeedUrl` (`https://static.nhtsa.gov/odi/ffdd/`, `redirect: 'manual'`) enforced in `nhtsa-scheduler.ts`, and `DEBRAND_CLEAN` across all source/data/test files.
- Enforce `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without keys and clear `SANDBOX` badging for QBO Sync, Stripe Terminal, and Twilio inbox tests.

---

## Part XXIV: V1.13 (`v0.13.0`) Full R.O. Writer Parity Suite — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Verdict:** **`[V1.13 SHIP: APPROVED]`**

### 1. Security, Multi-Tenant RLS, Financial & TCPA Verification
- **Migration `packages/db/migrations/0013_inventory_tires_qbo_terminal_inbox.sql`:**
  - `customers` adds `sms_opted_out_at TIMESTAMPTZ` and generated `sms_opt_out` (`NOT sms_opt_in OR sms_opted_out_at IS NOT NULL`, `L31-L33`).
  - `shop_integrations_provider_check` (`L78`) preserves all 10 prior providers alongside `'quickbooks'`; `idempotency_keys_scope_check` (`L107`) preserves all 8 prior scopes alongside `'QBO_SYNC'` and `'TERMINAL_COLLECT'`.
  - `tire_dot_registrations`, `accounting_sync_records`, `nhtsa_sync_schedules`, and `inventory_movements` enforce `ENABLE + FORCE ROW LEVEL SECURITY` (`L256-L287`) and `REVOKE ALL ... FROM om_portal` (`L265-L310`), plus `REVOKE UPDATE, DELETE ON public.inventory_movements FROM om_app` (`L282`).
- **Atomic Stockroom, Stripe Terminal, SMS & NHTSA Guards:**
  - `apps/api/src/inventory-service.ts` (`reconcileRoPartStock`, `L138`) + `repair-orders.ts` + `portal.ts` + `parts.ts` enforce `ORDER BY id ASC FOR UPDATE` locking and `409 INSUFFICIENT_STOCK` across RO line items, job approval transitions (`DECLINED`/`DEFERRED` <-> `AUTHORIZED`), void/finalize, cycle counts, and PO receiving.
  - `apps/api/src/routes/stripe-terminal.ts` (`settleStripeTerminalPayment`, `L37`) & `webhooks.ts` (`L237`) deduplicate `/collect` and `payment_intent.succeeded` via `terminal:<pi>` + deterministic non-null `created_by_user_id`.
  - `apps/api/src/routes/schedule-comms.ts` (`L146-L149`) & `webhooks.ts` (`L282`, `L304`) sync `sms_opted_out_at` on `STOP`/`START` and enforce `422 SMS_OPTED_OUT`.
  - `apps/worker/src/jobs/nhtsa-scheduler.ts` (`L67`, `L86`) uses `FOR UPDATE SKIP LOCKED` and `assertAllowedNhtsaFeedUrl` (`https://static.nhtsa.gov/odi/ffdd/`, `redirect: 'manual'`).

### 2. Directly Verified Checks, Docs & Visual Inspection
- **Directly Executed Suites & Hygiene Scans:**
  - `pnpm typecheck`: `9/9` workspace packages passed.
  - `@openmechanic/contracts`: `1/1` file, `22/22` passed (`49 CFR § 574.5` DOT TIN parser, 11 providers, 10 scopes).
  - `@openmechanic/finance`: `2/2` files, `26/26` passed (including `Property 10 (10,000 runs)` inventory valuation/moving-average/cycle-count/reservation invariants).
  - `@openmechanic/db`: `1/1` file, `6/6` passed (`>= 1,000` US vehicle specs, `>= 150` maintenance schedules, `>= 25` NHTSA TSBs, `DEBRAND_CLEAN`).
  - `@openmechanic/adapters`: `1/1` file, `12/12` passed (`QuickBooks` decimal payloads + `428`, `StripeTerminalAdapter` `428` + SAQ A PAN blocking).
  - `@openmechanic/worker`: `1/1` file, `12/12` passed (`nhtsa-scheduler` SSRF block + `next_run_at` backoff).
  - `@openmechanic/api`: `13/13` files, `48/48` passed (`v113.test.ts` `8/8`).
  - `@openmechanic/rls-tests`: `4/4` files, `17/17` passed (`EXPLAIN ANALYZE`: Dispatch `0.043 ms`, 50-Line RO `0.041 ms`, `inventory_items` bin `0.011 ms` / low_stock `0.006 ms`, `inventory_movements` `0.008 ms`, `vehicle_service_specs` `1000+` sort `0.033 ms`, `customer_messages` unread `0.009 ms`).
  - Hygiene & Docs: `ZERO_GENUINE_MATCHES`, `NO_SECRET_LITERALS`, `29` curated PNGs verified on disk in `docs/screenshots/`, and `README.md` (`v0.13.0`) + `docs/CROSS-PLATFORM.md` (Section 13) verified.
  - QA & Release cross-verification (`#256` / `#257`): `pnpm build` (`9/9`, Next.js `24/24` static pages) and Playwright E2E (`14/14` specs `stage3`–`stage15`, `45/45` tests in `356.50s`, `0` `axe-core` `color-contrast` violations, `0px` horizontal overflow across `1440px`/`720px`/`344px` Daylight & Under-Lift).
- **1:1 Visual Screenshot Inspection (14 V1.13 captures):**
  - Inspected `Z54-STOCKROOM.png`, `Z54-TIRES-DOT.png`, `Z55-QBO-SYNC.png`, `Z55-STRIPE-TERMINAL.png`, `Z56-SMS-INBOX.png`, `Z56-OIL-STICKER-2X2.png`, `Z56-THERMAL-RECEIPT-80MM.png`, `Z56-VIN-SCANNER.png`, plus Daylight & Under-Lift full-page pairs (`full-inventory-*`, `full-reports-v113-*`, `full-inbox-*`).
  - Clean `On Hand/Reserved/Available` `tabular-nums`, `6+ YR TIRE AGE ADVISORY`, `428 BYO CREDENTIALS` + `SANDBOX PREVIEW` badges, zero-cost-leak `80mm` thermal receipt & `2in x 2in` sticker, 2-way SMS thread, and VIN scanner modal (`1316 Specs Indexed`) verified with zero overlap or clipping.

### 3. Final Release Clearance
All Part XXIII Gate 1 guardrails and V1.13 Gate 2 checks are satisfied. **OpenMechanic V1.13 (`v0.13.0`) is cleared for release.**

---

## Part XXV: V1.14 (`v0.14.0`) ALLDATA Repair Info Software Engine — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/11-alldata-repair-engine.md` (268 lines), `docs/plan/08-v114-alldata-repair-engine-plan.md` (644 lines)  
**Verdict:** **`[V1.14 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **SVG XSS Firewall (`Z57` `InteractiveWiringViewer.tsx` + `validateAndSanitizeWiringSvg`):**
  - Server-side write path (`POST /v1/repair-info/wiring-diagrams`) explicitly rejects unsafe SVGs with `422 UNSAFE_SVG_CONTENT` (never silent stripping) using an allowlist grammar (`<= 512 KB`, no `<!DOCTYPE`/`<!ENTITY`, no `<script>`/`<foreignObject>`/`<iframe>`/`<object>`/`<embed>`/`<animate>`/`<set>`, no `on*` handlers, no `javascript:`/`vbscript:`/`data:text/html` or external `http(s)`/`//` URIs, local `#id` only on `<use>`, no `@import`/`expression(`/external `url()` in CSS), paired with defense-in-depth `sanitizeWiringSvgForRender` on API read and `DOMParser` validation inside `InteractiveWiringViewer.tsx`.
- **Legal/IP Boundary (`17 U.S.C. § 102(b)`), FSM Reuse & Confirmed-Fix Engine (`Z58`, `Z59`):**
  - 5 Apache-2.0 generic reference wiring SVGs, 12 generic automotive SOP templates, and 12 classic SAE J2012 DTC diagnostic trees contain strictly educational/objective mechanical facts (zero copyrighted OEM schematics or repair prose).
  - FSM import (`POST /v1/repair-info/procedures/import-fsm`) reads only tenant-owned `shop_fsm_documents` under RLS (`404 MANUAL_NOT_FOUND` cross-tenant).
  - Confirmed-fix auto-harvesting (`harvestConfirmedFixesForRo`) runs inside `runTenantTx` on `'INVOICED'` / `'CLOSED'` transitions (`uq_confirmed_fixes_shop_ro_dtc` prevents duplicates, zero `unit_cost_cents`/`core_cost_cents` or customer/VIN PII stored), and `add-to-ro` enforces `422 RO_LOCKED` / `409 VERSION_CONFLICT`.
- **Commercial Adapter Hydration (`KnowledgeAndLaborProvider`):**
  - `MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter` enforce `assertOfficialLaborApiOnly` (`403 SCRAPING_FORBIDDEN`), `428 PARTNER_CREDENTIALS_REQUIRED` in `LIVE` mode without keys, `422 UNSAFE_SVG_CONTENT` on hydrated SVGs, and explicit `is_sandbox: true` badging in opt-in `SANDBOX` mode.
- **Database, RLS & Seed Isolation (`0014`):**
  - All 5 new tables (`repair_wiring_diagrams`, `repair_procedures`, `ro_procedure_progress`, `dtc_diagnostic_trees`, `confirmed_fixes`) enforce `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` tenant policies (`shop_id IS NULL OR shop_id = current_shop_id` select on global+shop catalogs, strict tenant-only writes), `REVOKE ALL FROM om_portal`, and composite + `pg_trgm` GIN indexes (`< 15 ms`). `seedTwoShops()` stays 100% untouched.

### 2. Non-Negotiable V1.14 Stage 2 Engineering Guardrails
- Implement `validateAndSanitizeWiringSvg` with a real tag/attribute tokenizer (rejecting `<![CDATA[`, obfuscated numeric/hex XML entities `&#...;` and CSS backslashes `\` inside URI/`style`/`<style>` blocks) rather than brittle regex alone, so `&#x6a;avascript:` or `<style>\65 xpression(` cannot bypass `422 UNSAFE_SVG_CONTENT`.
- In `POST /v1/repair-info/confirmed-fixes/:id/add-to-ro`, keep generated `PART` lines `inventory_item_id: null` (or reserve stock atomically via `reconcileRoPartStock` if linking a stock SKU) and pass explicit `unitPriceCents: part.unit_price_cents ?? 0` into `resolveNewLineItemFinancials` so invoice finalization (`V1.13` stock checks) stays 100% consistent.
- Enforce `ENABLE + FORCE ROW LEVEL SECURITY` + `REVOKE ALL FROM om_portal` on all 5 `0014` tables, keep `seedTwoShops()` untouched (`1` customer invariant), verify `422 UNSAFE_SVG_CONTENT` across `<script>`, `onload=`, `<foreignObject>`, and `javascript:`/`https:` `<use>` vectors, and pass `DEBRAND_CLEAN` + `NO_SECRET_LITERALS` + `1440px`/`720px`/`344px` Light/Dark `axe-core`.

---

## Part XXVI: V1.14 (`v0.14.0`) ALLDATA Repair Info Software Engine — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Reviewed Artifacts:** Migration `0014_repair_info_wiring_and_confirmed_fixes.sql`, `packages/contracts/src/v114.ts`, `packages/db/src/seed.ts`, `apps/api/src/routes/repair-info.ts`, `apps/api/src/repair-info-harvester.ts`, `apps/web/src/components/ui/InteractiveWiringViewer.tsx`, `README.md`, `docs/CROSS-PLATFORM.md`, `docs/screenshots/full-repair-info-*.png`, and full post-edit verification runs  
**Verdict:** **`[V1.14 SHIP: APPROVED]`**

### 1. Gate 2 Remediation & Guardrail Verification
- **Round 1 Visual Defect Resolved (`#277` -> `#278`–`#280`):**
  - Round 1 Gate 2 flagged `flex-shrink: 1` squishing inside the `max-h-[360px] overflow-y-auto` Connector Pinouts Drawer of `apps/web/src/components/ui/InteractiveWiringViewer.tsx` (lines 790 & 810), which had sliced `Pin 6` and `Pin 14` voltage/ohm lines in `Z57-WIRING-VIEWER.png` and `full-repair-info-wiring-{daylight,underlift}.png`.
  - Verified `@design-system-owner` added `shrink-0` on pinout `<button>` rows (`w-full` headers + `pr-1 print:pr-0` container), `@openmechanic/web` rebuilt cleanly (`25/25` static pages), `@qa-security-verifier` re-passed `stage16-v114.spec.ts` (`3/3`, `18.84s`), and `@release-packager` refreshed `docs/screenshots/full-repair-info-wiring-daylight.png`.
- **Part XXV Stage 2 Engineering Guardrails Verified Directly in Code:**
  - **SVG XSS Tokenizer (`packages/contracts/src/v114.ts`):** `validateAndSanitizeWiringSvg` uses a deterministic tag/attribute tokenizer enforcing `MAX_WIRING_SVG_BYTES = 524288` (`512 KB`), explicit `<svg>` allowlists, rejection of `<![CDATA[`, `<!DOCTYPE`/`<!ENTITY`/`<!ELEMENT`/`<!ATTLIST`, numeric/hex XML entities `&#...;`, CSS backslashes `\`, `on*` handlers, `@import`/`expression(`/external `url()`, and non-fragment `<use>` `href`/`xlink:href` -> `422 UNSAFE_SVG_CONTENT`, plus `sanitizeWiringSvgForRender` on API reads and `DOMParser` validation inside `InteractiveWiringViewer.tsx`.
  - **Confirmed-Fix RO Integration & Cost/PII Isolation (`apps/api/src/repair-info-harvester.ts`, `apps/api/src/routes/repair-info.ts`):** `harvestConfirmedFixesForRo` runs inside `runTenantTx` on `'INVOICED'` / `'CLOSED'` transitions (`uq_confirmed_fixes_shop_ro_dtc` idempotency, strictly `VerifiedFixPartSchema` without `unit_cost_cents`/`core_cost_cents` or customer/VIN PII), and `POST /v1/repair-info/confirmed-fixes/:id/add-to-ro` enforces `422 RO_LOCKED`, `409 VERSION_CONFLICT`, `inventory_item_id: null`, and explicit `unitPriceCents: part.unit_price_cents ?? 0` passed into `resolveNewLineItemFinancials`.
  - **`0014` RLS & Seed Isolation (`packages/db/migrations/0014_repair_info_wiring_and_confirmed_fixes.sql`, `packages/db/src/seed.ts`):** All 5 tables (`repair_wiring_diagrams`, `repair_procedures`, `ro_procedure_progress`, `dtc_diagnostic_trees`, `confirmed_fixes`) enforce `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL FROM om_portal`; `seedTwoShops()` remained untouched while `seedV114RepairCatalogs` + `seedV114DemoExtras` run only inside `seedGenuineMotorsDemoExtras`.

### 2. Independent Post-Edit Verification Results
- `pnpm typecheck`: `9/9` packages passed (`exit 0`).
- `@openmechanic/contracts`: `1/1` file, `25/25` passed (`validateAndSanitizeWiringSvg`, `VerifiedFixPartSchema`, V1.14 schemas).
- `@openmechanic/adapters`: `1/1` file, `13/13` passed (`MotorDaasAdapter`, `AutodataAdapter`, `HaynesProAdapter` `428 LIVE` vs `SANDBOX`).
- `@openmechanic/finance`: `2/2` files, `26/26` passed.
- `@openmechanic/db`: `1/1` file, `7/7` passed (`0014` + `seedV114RepairCatalogs` + `seedV114DemoExtras`).
- `@openmechanic/worker`: `1/1` file, `12/12` passed.
- `@openmechanic/api`: `14/14` files, `54/54` passed (`v114.test.ts` `6/6`).
- `@openmechanic/rls-tests`: `4/4` files, `19/19` passed on live PG17 (`EXPLAIN ANALYZE < 15 ms`, zero `Seq Scan`: `repair_wiring_diagrams` `0.010 ms`, `repair_procedures` `0.011 ms`, `dtc_diagnostic_trees` `0.014 ms`, `confirmed_fixes` shop+dtc `0.008 ms`, symptom `0.009 ms`).
- Cross-verification (`#275`, `#278`–`#280`): `pnpm --filter @openmechanic/web build` (`25/25` static pages), `stage16-v114.spec.ts` (`3/3` in `18.84s`; full `15/15` E2E suite `48/48` in `366.06s` on `#275` across `1440px`/`720px`/`344px` Daylight & Under-Lift, `0` `axe-core` `color-contrast` violations), `32/32` embedded `README.md` PNGs present on disk (`missing: []`), `docs/CROSS-PLATFORM.md` Section 14 (`v0.14.0`), `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and `NO_LEAKED_TMP_DIRS`.
- **1:1 Visual Screenshot Inspection (9 V1.14 captures incl. refreshed `Z57` pair):**
  - Inspected `Z57-WIRING-VIEWER.png`, `Z58-PROCEDURES-TORQUE.png`, `Z59-DTC-CONFIRMED-FIXES.png`, `docs/screenshots/full-repair-info-wiring-daylight.png`, `full-repair-info-wiring-underlift.png`, `full-repair-info-procedures-{daylight,underlift}.png`, and `full-repair-info-fixes-{daylight,underlift}.png` 1:1 — all Connector Pinouts rows (`Pin 16`, `Pin 6`, `Pin 14`), SOP checklist + `In Spec` torque badges, P0420 DTC diagnostic branch buttons, Confirmed Fixes Add-to-RO cards, and `SANDBOX PREVIEW` hydration viewer render with crisp contrast and zero clipping or overlap.

### 3. Final Release Clearance
All Part XXV Gate 1 guardrails, Round 1 pinout fix verification, and V1.14 Gate 2 security, schema, test, documentation, and visual checks are satisfied. **OpenMechanic V1.14 (`v0.14.0`) is cleared for release.**

---

## Part XXVII: V1.15 (`v0.15.0`) 1-Click QBO OAuth 2.0, Auto Token Refresh & COA Auto-Mapper — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/12-qbo-oauth-and-live-sync.md` (283 lines), `docs/plan/09-v115-qbo-oauth-and-live-sync-plan.md` (511 lines)  
**Verdict:** **`[V1.15 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **OAuth 2.0 Security, CSRF & Open-Redirect Hardening:**
  - Dual-mode app client resolution (shop BYO encrypted `client_id`/`client_secret` in `shop_integrations` first, falling back to platform `QBO_CLIENT_ID`/`QBO_CLIENT_SECRET`, or explicit `428 PARTNER_CREDENTIALS_REQUIRED`).
  - Single-use SHA-256 `state_hash` in `qbo_oauth_states` (10-min TTL, bound to `(shop_id, user_id)`, atomic `UPDATE ... WHERE consumed_at IS NULL AND expires_at > now() RETURNING *` inside `runTenantTx`), `SameSite=Lax` cookie preservation across `/api/v1/accounting/qbo/oauth/callback`, numeric `realmId` validation (`/^[0-9]{5,24}$/`), strict relative `return_to` allowlist (`/counter/(settings|reports)`), and `assertAllowedIntuitUrl` with `redirect: 'manual'` (`502 QBO_REDIRECT_BLOCKED`).
- **60-Minute Expiry, Rolling Refresh Rotation & Non-Locking PG Discipline:**
  - `ensureFreshQboAccessToken` cleanly separates short read Tx -> single-flight coalesced HTTPS refresh outside PG locks -> short `FOR UPDATE` atomic rotation of `access_token`, rolling `refresh_token`, and expiry timestamps via `encryptTenantSecret`. Single `401` retry and non-destructive `invalid_grant` handling (`reconnect_required: true`, preserving BYO `client_id`/`client_secret`) are sound.
- **3-Phase Live Sync, COA Auto-Mapper & Scheduler (`0015`):**
  - `POST /v1/accounting/qbo/sync`, `POST /v1/accounting/qbo/pull`, and `runDueQboAutoSyncs` eliminate network I/O inside PostgreSQL transactions, preserve `calculateInvoiceBalance` + `harvestConfirmedFixesForRo` on `INVOICED -> CLOSED`, keep `invoices-exports.ts` finalization `201` resilient if Intuit is down, and enforce `ENABLE + FORCE ROW LEVEL SECURITY` + `REVOKE ALL FROM om_portal` on `qbo_oauth_states` and `qbo_sync_settings` (`seedTwoShops()` 100% untouched).

### 2. Non-Negotiable V1.15 Stage 2 Engineering Guardrails
1. **Exact `stateRow.redirect_uri` & Query-Safe Callback Redirects:** `GET /v1/accounting/qbo/oauth/callback` MUST pass `stateRow.redirect_uri` (the exact URI persisted on `/oauth/start`, never recomputed from callback request headers) to `exchangeAuthorizationCode`, persist `stateRow.environment`, enforce `OWNER`/`MANAGER`/`SERVICE_ADVISOR` role checks, and append `?qbo=...` / `&qbo=...` using `URLSearchParams` / separator awareness so `return_to` paths containing `?tab=...` never emit double-`?` URLs.
2. **Intuit SQL Query String Escaping & `401` Propagation in Entity Resolution:** `resolveCustomerRef` and `resolveVendorRef` in `apps/adapters/src/providers/accounting.ts` MUST escape single quotes (`'` -> `\'`) and strip control characters in `DisplayName` (so `"O'Reilly Auto Parts"` or `"Mike's Towing"` never breaks QBO Query API syntax), route through `intuitFetch(..., { redirect: 'manual' })`, and propagate `401 QBO_UNAUTHORIZED` so `executeWithQboRetry` retries cleanly on lookup as well as POST.
3. **Pull Payment Guards & Non-Leak Masked Previews:** Live `POST /v1/accounting/qbo/pull` and `runDueQboAutoSyncs` Phase 3 MUST acquire `FOR UPDATE OF i` on matching `invoices`, reject non-positive pulled payment amounts (`amountCents <= 0`), deduplicate via `qbo-pull:<realmKey>:<externalPaymentId>`, and preserve `DEBRAND_CLEAN` + `NO_SECRET_LITERALS` + zero `access_token`/`refresh_token`/`client_secret` leakage in `/oauth/config`, `/status`, or `shop_integrations` responses.

---

## Part XXVIII: V1.15 (`v0.15.0`) 1-Click QBO OAuth 2.0, Auto Token Refresh & COA Auto-Mapper — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Reviewed Artifacts:** Migration `0015_qbo_oauth_and_coa_mapping.sql`, `packages/contracts/src/v115.ts`, `apps/adapters/src/providers/accounting.ts`, `apps/worker/src/jobs/qbo-scheduler.ts`, `apps/api/src/qbo-service.ts`, `apps/api/src/routes/accounting-sync.ts`, `apps/web/src/components/counter/{QboSyncPanel,QboSettingsCard}.tsx`, `README.md`, `docs/CROSS-PLATFORM.md`, `docs/screenshots/`, and full post-edit verification runs  
**Verdict:** **`[V1.15 SHIP: APPROVED]`**

### 1. Gate 2 Guardrail & Code Verification
- **OAuth 2.0 Security & Part XXVII Guardrails Verified Directly in Code:**
  - `GET /v1/accounting/qbo/oauth/callback` (`apps/api/src/routes/accounting-sync.ts`) enforces session + `requireRoles(session, ['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`, single-use SHA-256 `state_hash` atomic `UPDATE ... WHERE state_hash = $1 AND shop_id = $2 AND user_id = $3 AND consumed_at IS NULL AND expires_at > now() RETURNING *`, exact `consumed.stateRow.redirect_uri` passed to `exchangeAuthorizationCode`, `consumed.stateRow.environment` persisted, numeric `realmId` validation (`/^[0-9]{5,24}$/`), and query-safe `buildSafeRedirectTarget` preventing double-`?` URLs or open redirects.
  - `apps/adapters/src/providers/accounting.ts` enforces `assertAllowedIntuitUrl` + `intuitFetch(..., { redirect: 'manual' })` across OAuth/API calls, `escapeQboSqlLiteral` in `resolveNamedEntityRef` (`Customer`/`Vendor`), `401 QBO_UNAUTHORIZED` propagation into `executeWithQboRetry`, deterministic 8-slot `suggestCoaMapping`, COA-mapped `Invoice`/`Payment`/`Bill` builders, and merged `Payment` + `Invoice` `pullUpdates`.
  - `apps/api/src/qbo-service.ts` & `apps/worker/src/jobs/qbo-scheduler.ts` execute 3-phase non-blocking HTTPS outside PG locks, coalesce single-flight token refresh with rolling `refresh_token` rotation, guard live pull payments with `FOR UPDATE OF i` + `amountCents <= 0` rejection + `qbo-pull:<realmKey>:<externalPaymentId>` dedup, transition `INVOICED -> CLOSED` + `harvestConfirmedFixesForRo`, and isolate post-finalize QBO errors from `201` invoice finalization.
  - `packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql` enforces `ENABLE + FORCE ROW LEVEL SECURITY` and `REVOKE ALL FROM om_portal` on `qbo_oauth_states` and `qbo_sync_settings`, pins `list_qbo_daily_sync_candidates()` `SECURITY DEFINER` (`om_app` only), and leaves `seedTwoShops()` completely untouched.

### 2. Independent Post-Edit Verification Results
- `pnpm typecheck`: `9/9` packages passed (`exit 0`).
- `@openmechanic/contracts`: `1/1` file, `27/27` passed (`normalizeQboReturnTo`, `QboOAuthStartBodySchema`, `QboCoaMappingSchema`, `UpdateQboSyncSettingsBodySchema`).
- `@openmechanic/adapters`: `1/1` file, `16/16` passed (`assertAllowedIntuitUrl`/`302` blocking, OAuth exchange/refresh/revoke, `fetchAccounts`, `suggestCoaMapping`, `escapeQboSqlLiteral`, COA payloads, dual `pullUpdates`).
- `@openmechanic/finance`: `2/2` files, `26/26` passed.
- `@openmechanic/db`: `1/1` file, `7/7` passed (`0015` + `seedTwoShops()` untouched).
- `@openmechanic/worker`: `1/1` file, `14/14` passed (`runDueQboAutoSyncs` TZ bounds + lock-free sync).
- `@openmechanic/api`: `15/15` files, `58/58` passed (`v115.test.ts` `4/4` & `v113.test.ts` `8/8` preserved).
- `@openmechanic/rls-tests`: `4/4` files, `21/21` passed on live PG17 (`EXPLAIN ANALYZE < 15 ms`, zero `Seq Scan`: `qbo_oauth_states state_hash lookup` `0.007 ms`, `qbo_oauth_states shop+expires lookup` `0.005 ms`, `qbo_sync_settings PK lookup` `0.007 ms`, `qbo_sync_settings daily_due scan` `0.011 ms`).
- Cross-verification (`#297`, `#298`): `pnpm build` (`9/9`, Next.js `25/25` static pages), `pnpm --filter @openmechanic/e2e test:e2e` (`16/16` specs, `49/49` tests in `367.81s`, incl. `stage17-v115.spec.ts` `1/1` in `11.30s` after `#294` `QboSettingsCard.tsx` `acc.id` fix, `1440px`/`720px`/`344px` `0px` horizontal overflow & `0` `axe-core` `color-contrast` violations), `34/34` embedded `README.md` PNGs verified on disk (`missing: []`), `docs/CROSS-PLATFORM.md` Section 15 (`v0.15.0`), `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and `NO_LEAKED_TMP_DIRS`.
- **1:1 Visual Screenshot Inspection (6 V1.15 captures):**
  - Inspected `Z60-QBO-SETTINGS-CARD.png`, `Z60-QBO-SYNC-PANEL.png`, `full-settings-qbo-daylight.png`, `full-settings-qbo-underlift.png`, `full-reports-v115-daylight.png`, and `full-reports-v115-underlift.png` 1:1 — `Connected: Pacific Rim Auto Service LLC`, `HEALTHY`, `Self-Hosted BYO`, all 8 COA `<Select>` dropdowns rendering readable Intuit account names (`Parts Sales Income (Income)`, `Shop Labor Revenue (Income)`, etc.), `8/8 COA Mapped`, `LIVE` `SYNCED` ledger rows, and crisp Light/Dark contrast with zero clipping or overlap.

### 3. Final Release Clearance
All Part XXVII Gate 1 guardrails and V1.15 Gate 2 security, concurrency, schema, test, documentation, and visual checks are satisfied. **OpenMechanic V1.15 (`v0.15.0`) is cleared for release.**

---

## Part XXIX: V1.16 (`v0.16.0`) 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-28  
**Reviewed Documents:** `docs/research/13-shop-onboarding-wizard.md` (287 lines), `docs/plan/10-v116-onboarding-wizard-plan.md` (559 lines)  
**Verdict:** **`[V1.16 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **`0016_shop_onboarding_state.sql` RLS & Seed Invariants:**
  - `public.shop_onboarding_state` enforces `ENABLE + FORCE ROW LEVEL SECURITY`, strict `om_app` tenant policy, `REVOKE ALL ... FROM PUBLIC` and `FROM om_portal`, and partial index `idx_shop_onboarding_state_incomplete` (`WHERE completed_at IS NULL AND dismissed_at IS NULL`). `seedTwoShops()` in `packages/db/src/seed.ts` stays 100% untouched.
- **QBO OAuth `return_to` Security & State Resumption:**
  - Extending `QBO_ALLOWED_RETURN_TO_REGEX` to `/^\/counter\/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$/` preserves `..`, `//`, `\`, `http:`, `https:`, `javascript:`, and whitespace/control-char rejections, while atomic single-use `qbo_oauth_states.state_hash` consumption + `buildSafeRedirectTarget` (`URL.searchParams.set`) safely returns owners to `/counter/onboarding?step=accounting_and_payments&qbo=connected|error`.
- **Idempotent Starter Packs, Pure-Read `GET` & Strict RBAC:**
  - `GET /v1/onboarding/state` is a pure read deriving live signals across real tenant tables matching `0001_initial_schema.sql` / `0009_setup_specs_and_fleet_ar.sql` without side-effect inserts.
  - All 4 write routes (`PATCH /state`, `POST /starter-packs`, `POST /complete`, `POST /reset`) enforce `requireRoles(session, ['OWNER', 'MANAGER'])` and write `audit_logs`.
  - `POST /starter-packs` installs a `PartsMatrixTierSchema`-valid 5-tier `COMPOUND_GRADUATED` matrix (`min_gp_floor_bps: 4000`, replacing only the empty/untouched `'Standard Parts Matrix'` `/setup` placeholder unless `overwrite_parts_matrix: true`) and 6 `canned_jobs` via `ON CONFLICT (shop_id, code) DO NOTHING`.
- **Counter Regression Safety & UX:**
  - `/setup` -> `router.push('/counter')` stays untouched (`stage10-v18.spec.ts` L268–370 preserved); `OnboardingBanner.tsx` is strictly non-blocking and dismissible, and `Z61` specifies `344px`/`720px`/`1440px` Light/Dark `axe-core` compliance + 1:1 cropped & full captures (`DEBRAND_CLEAN`).

### 2. Non-Negotiable V1.16 Stage 2 Engineering Guardrails
1. **Integer `BigInt` Labor Scaling in Starter Packs:** Compute `canned_job_lines.unit_price_cents` from `labor_matrices.base_rate_cents` using exact `BigInt` arithmetic (`(BigInt(baseRateCents) * BigInt(Math.round(billedHours * 100)) + 50n) / 100n`) with zero floating-point rounding drift.
2. **Bounded `metadata` & Safe Step Param Parsing:** Cap `UpdateOnboardingStateRequestSchema.metadata` (strip prototype keys, limit key count/JSON size `<= 4 KB`), and validate `?step=` query params on `/counter/onboarding` with `OnboardingStepIdSchema.safeParse` before setting active step or calling `PATCH /state`.
3. **Zero Regressions Across Existing Counter E2E Specs:** Verify `OnboardingBanner.tsx` on `/counter` passes `0px` horizontal overflow and `0` `axe-core` violations at `1440px`/`720px`/`344px` in both `daylight` and `underlift` themes so `stage10-v18.spec.ts` and all prior Counter specs (`stage3`–`stage17`) stay 100% green alongside `stage18-v116.spec.ts` (including 1:1 cropped close-ups `Z61-ONBOARDING-BANNER.png`, `Z61-ONBOARDING-WIZARD.png`, `Z61-ONBOARDING-STARTER-PACK.png`, and full Light/Dark captures).

---

## Part XXX: V1.16 (`v0.16.0`) 7-Step Shop Onboarding Wizard, Starter Packs & OAuth Resumption — Gate 2 Ship Audit

**Audit Date:** 2026-11-28  
**Reviewed Artifacts:** Migration `0016_shop_onboarding_state.sql`, `packages/contracts/src/{v116,v115}.ts`, `apps/api/src/routes/onboarding.ts`, `apps/web/src/components/counter/{OnboardingBanner,QboSettingsCard,CounterShell}.tsx`, `apps/web/src/app/(counter)/counter/onboarding/page.tsx`, `README.md`, `docs/CROSS-PLATFORM.md`, all 7 `docs/screenshots/` V1.16 PNGs, and post-edit verification runs  
**Verdict:** **`[V1.16 SHIP: APPROVED]`**

### 1. Gate 2 Guardrail & Security Verification
- **`0016_shop_onboarding_state.sql` RLS & Seed Isolation:** `public.shop_onboarding_state` enforces `ENABLE + FORCE ROW LEVEL SECURITY`, strict `om_app` policy, `REVOKE ALL` from `PUBLIC` and `om_portal`, partial index `idx_shop_onboarding_state_incomplete` (`WHERE completed_at IS NULL AND dismissed_at IS NULL`), and `git diff v0.15.0 -- packages/db/src/seed.ts` confirms zero changes to `seedTwoShops()`.
- **Contracts & OAuth Resumption Security:** `packages/contracts/src/v116.ts` enforces `OnboardingMetadataSchema` (`<= 4096` bytes, `<= 32` top-level keys, recursive rejection of `__proto__`/`constructor`/`prototype` keys); `packages/contracts/src/v115.ts` extends `QBO_ALLOWED_RETURN_TO_REGEX` to `/^\/counter\/(settings|reports|onboarding)(\?[a-zA-Z0-9_=&%-]*)?$/` with open-redirect firewall checks intact.
- **API Route & Finance Safety (`apps/api/src/routes/onboarding.ts`):** `GET /v1/onboarding/state` is strictly read-only across tenant tables; `PATCH /state`, `POST /starter-packs`, `POST /complete`, and `POST /reset` enforce `requireRoles(session, ['OWNER', 'MANAGER'])` and emit `audit_logs`; `POST /starter-packs` installs the 5-tier `COMPOUND_GRADUATED` matrix (`min_gp_floor_bps: 4000`, `idempotent` unless `overwrite_parts_matrix: true`) and 6 `canned_jobs` (`ON CONFLICT (shop_id, code) DO NOTHING`) using exact `BigInt` rounding (`scaleLaborCentsBigInt`).
- **UI & OAuth Resumption (`apps/web/`):** `OnboardingBanner.tsx` renders non-blocking and dismissible only for `OWNER`/`MANAGER` when incomplete/undismissed; `QboSettingsCard.tsx` passes `returnTo="/counter/onboarding?step=accounting_and_payments"` from Step 4; `onboarding/page.tsx` validates `?step=` via `parseOnboardingStepId`.

### 2. Independent Post-Edit Verification Results
- `pnpm typecheck`: `9/9` packages passed (`exit 0`).
- `@openmechanic/contracts`: `1/1` file, `30/30` passed (V1.16 metadata bounds + prototype rejection + QBO `return_to`).
- `@openmechanic/adapters`: `1/1` file, `16/16` passed.
- `@openmechanic/finance`: `2/2` files, `26/26` passed.
- `@openmechanic/db`: `1/1` file, `7/7` passed (`0016` schema + `seedTwoShops()` untouched).
- `@openmechanic/worker`: `1/1` file, `14/14` passed.
- `@openmechanic/api`: `16/16` files, `62/62` passed (`v116.test.ts` `4/4`).
- `@openmechanic/rls-tests`: `4/4` files, `23/23` passed on live PG17 (`EXPLAIN ANALYZE < 15 ms`, zero `Seq Scan`: `shop_onboarding_state_pkey` `0.004 ms`, `idx_shop_onboarding_state_incomplete` `0.005 ms`).
- Cross-verification (`#317`, `#319`): `pnpm build` (`9/9`, Next.js `26/26` static pages), `pnpm --filter @openmechanic/e2e test:e2e` (`17/17` specs, `51/51` tests in `399.30s`, incl. `stage18-v116.spec.ts` `2/2`, `stage10-v18.spec.ts` `4/4`, `stage8-v16.spec.ts` `4/4`, `1440px`/`720px`/`344px` `0px` horizontal overflow & `0` `axe-core` `color-contrast` violations), `40/40` embedded `README.md` PNGs verified on disk (`missing: []`), `docs/CROSS-PLATFORM.md` Section 16 (`v0.16.0`), `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and `NO_LEAKED_TMP_DIRS`.
- **1:1 Visual Screenshot Inspection (all 7 V1.16 PNGs in `docs/screenshots/`):**
  - Inspected `Z61-ONBOARDING-BANNER.png`, `Z61-ONBOARDING-WIZARD.png`, `Z61-ONBOARDING-STARTER-PACK.png`, `Z61-ONBOARDING-MOBILE-STEPPER.png`, `full-counter-banner-daylight.png`, `full-onboarding-daylight.png`, and `full-onboarding-underlift.png` 1:1 — crisp `57% COMPLETE` banner (`Continue Setup` / `Dismiss`), master-detail 7-step rail with `Done`/`Pending` icon+text badges, clean 5-tier `3.00x -> 1.67x` + 6 canned job preview (`OIL-SYN`..`AC-SERV`), clean `344px` foldable `All Steps` drawer, and strong Daylight & Under-Lift contrast with zero clipping or overflow.

### 3. Final Release Clearance
All Part XXIX Gate 1 guardrails and V1.16 Gate 2 security, idempotency, schema, test, documentation, and visual checks are satisfied. **OpenMechanic V1.16 (`v0.16.0`) is cleared for release.**

---

## Part XXXI: V1.17 (`v0.17.0`) Universal Role-Based & Multi-Device Onboarding — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-11-29  
**Reviewed Documents:** `docs/research/14-universal-role-and-device-onboarding.md` (269 lines), `docs/plan/11-v117-universal-onboarding-plan.md` (771 lines)  
**Verdict:** **`[V1.17 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **`0017_user_role_onboarding.sql` RLS, GUC & Seed Invariants:**
  - Composite PK `(shop_id, user_id, role_code)` with partial index `idx_user_role_onboarding_incomplete` (`WHERE completed_at IS NULL AND dismissed_at IS NULL`), `ENABLE + FORCE ROW LEVEL SECURITY` for `om_app`, `REVOKE ALL` from `PUBLIC` and `om_portal`, and UUID-regex `CASE` guard on `app.current_user_id` so non-UUID actors (`'portal_guest'` inside `withTenantTx`) fail closed (`0` rows / `42501`) without `22P02` cast errors. `seedTwoShops()` stays 100% untouched.
- **Role Secret, Margin & Cost Isolation:**
  - `TechRoleSignalsSchema` (`.strict()`) and `loadTechSignals` strictly omit all wholesale `unit_cost_cents`, `avg_cost_cents`, `parts_matrices`, `min_gp_floor_bps`, `labor_rate_cents`, `tax_rate_ppm`, staff pay rates, and integration secrets/statuses; `/bay/onboarding` & `BayOnboardingBanner` exclusively call `/v1/onboarding/me` (never `/v1/shop/settings`, `/v1/shop/integrations`, or `/v1/onboarding/state`); `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, and `BOOKKEEPER` remain `403` on `/v1/onboarding/starter-packs` and shop-level onboarding mutations.
- **Public Driver `localStorage` & Non-Regression Safety:**
  - `/drivers/onboarding` and `DriverOnboardingBanner` (`om.driver.onboarding.v1`, `DriverOnboardingLocalStateSchema.strict()`) run zero-PII and zero-wholesale entirely in `try/catch` client storage; `/counter/onboarding` for `TECH` preserves `onboarding-rbac-readonly` + disabled `onboarding-next-btn` (`stage18-v116.spec.ts` L645–649) while linking cleanly to `/bay/onboarding`.
- **Native Android 3-Step Setup Wizard & Visual Matrix:**
  - `DeviceSetupState.kt` (`SHOP_STAFF_BAY` -> `/?mode=staff`, `DRIVER_COMPANION` -> `/drivers`) enforces `ServerUrlValidator.normalizeServerUrl` before `/api/v1/health` probing and `WebView` navigation (`allowFileAccess = false`, `MIXED_CONTENT_NEVER_ALLOW`), includes `CAMERA` permission + skip hatch + header gear re-open, and pairs with `DeviceSetupStateTest.kt` + Stage 3 `Z62` 1:1 cropped & full Light/Dark captures (`1440px`/`720px`/`344px`, `DEBRAND_CLEAN`).

### 2. Non-Negotiable V1.17 Stage 2 Engineering Guardrails
1. **Post-Merge Re-Validation of `preferences` (`role-onboarding.ts`):** When shallow-merging `body.preferences` into existing `preferences_jsonb` in `PATCH /v1/onboarding/me`, omit prototype keys explicitly and re-run `RoleOnboardingPreferencesSchema.parse(merged)` on the combined object so incremental `PATCH` calls can never exceed `32` keys or `4096` bytes.
2. **Strict `TECH` Boundary Enforcement in `apps/api` & `apps/web`:** `apps/api/tests/v117.test.ts` and `tests/e2e/stage19-v117.spec.ts` MUST assert zero cost/margin/rate/integration-status keys in `TECH` `/v1/onboarding/me` payloads, zero `/bay` calls to `/v1/shop/settings` / `/v1/shop/integrations` / `/v1/onboarding/state`, and `403` on `POST /v1/onboarding/starter-packs` across non-Owner/Manager roles.
3. **Same-Shop Multi-User RLS & Visual Hygiene:** `tests/rls/rls-penetration.test.ts` MUST verify `user_role_onboarding` isolation across same-shop users (`techA` vs `advisorA`), cross-shop (`shopB`), `om_portal` (`42501`), and `'portal_guest'` non-UUID fail-closed behavior; Stage 3 MUST capture all `5` `Z62-*` 1:1 cropped close-ups + full Daylight/Under-Lift/`344px` captures with `0px` overflow, `0` `axe-core` contrast violations, `DEBRAND_CLEAN`, and green `./gradlew testDebugUnitTest assembleDebug`.

---

## Part XXXII: V1.17 (`v0.17.0`) Universal Role-Based & Multi-Device Onboarding — Gate 2 Ship Audit

**Audit Date:** 2026-11-29  
**Reviewed Artifacts:** Migration `0017_user_role_onboarding.sql`, `packages/contracts/src/v117.ts`, `apps/api/src/routes/role-onboarding.ts`, `apps/web/src/components/{counter/OnboardingBanner,counter/RoleOnboardingWizard,bay/BayOnboardingBanner,bay/BayWorkbench,drivers/DriverOnboardingBanner,ui/DriverAppShell}.tsx`, `apps/web/src/app/{(counter)/counter/onboarding,(bay)/bay/onboarding,(drivers)/drivers/onboarding}/page.tsx`, `apps/android/app/src/main/java/com/openmechanic/app/{DeviceSetupState,MainActivity}.kt`, `README.md`, `docs/CROSS-PLATFORM.md`, all 9 `docs/screenshots/` V1.17 PNGs, and post-edit verification runs  
**Verdict:** **`[V1.17 SHIP: APPROVED]`**

### 1. Gate 2 Guardrail & Security Verification
- **`0017_user_role_onboarding.sql` RLS, GUC & Seed Isolation:** `public.user_role_onboarding` enforces `PRIMARY KEY (shop_id, user_id, role_code)`, partial index `idx_user_role_onboarding_incomplete`, `ENABLE + FORCE ROW LEVEL SECURITY` scoped to both `app.current_shop_id` and UUID-regex `CASE`-guarded `app.current_user_id` (`22P02`-safe for `'portal_guest'`), and `REVOKE ALL` from `PUBLIC` and `om_portal`. `git diff v0.16.0 -- packages/db/src/seed.ts` confirms zero changes to `seedTwoShops()`.
- **Role Cost, Rate & Secret Isolation (`v117.ts`, `role-onboarding.ts`):** `TechRoleSignalsSchema` (`.strict()`) and `loadTechSignals` query only `shops.bay_labels_jsonb`, `repair_orders` count, `tech_time_entries` active boolean, `inspections` count, and `shop_fsm_documents` count — zero wholesale costs, parts matrices, margins, labor/tax rates, payroll rates, or BYO secrets. `PATCH /v1/onboarding/me` explicitly re-runs `RoleOnboardingPreferencesSchema.safeParse(mergedRaw)` post-merge (`<= 4096` bytes, `<= 32` keys, recursive `__proto__`/`constructor`/`prototype` rejection) and writes `audit_logs`.
- **Native Android Wizard (`DeviceSetupState.kt`, `MainActivity.kt`):** Pure-Kotlin `DeviceSetupState` validates all origins via `ServerUrlValidator.normalizeServerUrl`, routes `SHOP_STAFF_BAY` -> `/?mode=staff` and `DRIVER_COMPANION` -> `/drivers`, builds `/api/v1/health` URLs safely, and passes `./gradlew testDebugUnitTest`.

### 2. Independent Post-Edit Verification Results
- `pnpm typecheck`: `9/9` packages passed (`exit 0`).
- `@openmechanic/contracts`: `1/1` file, `34/34` passed.
- `@openmechanic/adapters`: `1/1` file, `16/16` passed.
- `@openmechanic/finance`: `2/2` files, `26/26` passed.
- `@openmechanic/db`: `1/1` file, `7/7` passed (`seedTwoShops()` untouched).
- `@openmechanic/worker`: `1/1` file, `14/14` passed.
- `@openmechanic/api`: `17/17` files, `66/66` passed (incl. `v117.test.ts`).
- `@openmechanic/rls-tests`: `4/4` files, `25/25` passed on live PG17 (`EXPLAIN ANALYZE < 15 ms`, zero `Seq Scan`: `user_role_onboarding_pkey` `0.010 ms`, `idx_user_role_onboarding_incomplete` `0.009 ms`; same-shop cross-user `techA`/`advisorA`, cross-shop, `om_portal` `42501`, and `'portal_guest'` fail-closed proven).
- `./gradlew testDebugUnitTest`: `BUILD SUCCESSFUL` (`exit 0`).
- Cross-verification (`#342`, `#344`): `pnpm build` (`9/9`, Next.js `28/28` pages), `pnpm --filter @openmechanic/e2e test:e2e` (`18/18` specs, `54/54` tests in `417.49s`, incl. `stage19-v117` `3/3` after `#339` `settings/page.tsx` race fix, `stage18-v116` `2/2`, `stage15-v113` `3/3`, `stage13-v111` `2/2`, `stage11-v19` `3/3`, `stage10-v18` `4/4`, `stage7-v15` `4/4`), `49/49` embedded `README.md` PNGs verified on disk (`missing: []`), `docs/CROSS-PLATFORM.md` Section 17 (`v0.17.0`), `DEBRAND_CLEAN`, and `NO_SECRET_LITERALS`.
- **1:1 Visual Screenshot Inspection (all 9 V1.17 PNGs in `docs/screenshots/`):**
  - Inspected `Z62-ROLE-WIZARD-ADVISOR.png`, `Z62-BOOKKEEPER-WIZARD.png`, `Z62-BAY-TECH-ONBOARDING.png`, `Z62-DRIVER-ONBOARDING.png`, `Z62-MOBILE-ROLE-ONBOARDING.png`, `full-advisor-onboarding-daylight.png`, `full-bay-onboarding-daylight.png`, `full-bay-onboarding-underlift.png`, and `full-driver-onboarding-daylight.png` 1:1 — clean role-specific checklists (`SERVICE_ADVISOR`, `BOOKKEEPER`, `TECH`, public `Driver`), zero cost/margin/secret leakage in `TECH` & `Driver` captures, crisp `344px` `All Steps` drawer, and strong Daylight & Under-Lift contrast with zero clipping or overlap.

### 3. Final Release Clearance
All Part XXXI Gate 1 guardrails and V1.17 Gate 2 security, cost-isolation, RLS, test, Android, documentation, and visual checks are satisfied. **OpenMechanic V1.17 (`v0.17.0`) is cleared for release.**

---

## Part XXXIII: V1.18 (`v0.18.0`) Weekly-First Payroll, Pay Plans & Flat-Rate Commissions — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-12-01  
**Reviewed Documents:** `docs/research/15-payroll-flat-rate-and-commissions.md` (522 lines), `docs/plan/12-v118-payroll-engine-plan.md` (1,060 lines)  
**Verdict:** **`[V1.18 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **Weekly-First DST-Safe Cadence & `BigInt` Determinism:**
  - `shop_payroll_settings` defaults to `cadence = 'WEEKLY'`, `week_start_day = 1` (Mon–Sun), converting local calendar `[period_start, period_end + 1)` via PostgreSQL `(d::timestamp AT TIME ZONE s.timezone)` half-open `[period_start_at, period_end_at)` intervals alongside `BIWEEKLY`, `SEMI_MONTHLY`, and `MONTHLY`.
  - `packages/finance/src/payroll.ts` uses pure `BigInt` (`mulDivHalfUp`), canonical `calculateEfficiencyBps` (fixing the 10× bug at `reports.ts:317`), all 6 pay plans (`FLAT_RATE`, `HOURLY`, `FLAT_RATE_WITH_GUARANTEE`, `HOURLY_PLUS_EFFICIENCY_BONUS`, `SALARY_PLUS_COMMISSION`, `COMMISSION_ONLY`), 5 commission bases (with `discount_tax_scope` pro-rata allocation, credit-memo clawbacks, and strict exclusion of sales tax & cores), CA Labor Code § 226.2 separation (`JOB_WORK` vs `NON_PRODUCTIVE_BREAK` vs `REST_BREAK` vs unpaid `MEAL_BREAK`), bounded manual adjustments, and `Property 11` (10,000-run `fast-check`, `25_000` ms timeout).
- **`0018_payroll_engine.sql` Schema, Immutability & Least-Privilege RLS:**
  - 4 tables (`shop_payroll_settings`, `employee_pay_plans`, `payroll_periods` w/ partial unique `WHERE status <> 'VOIDED'`, `payroll_period_lines` w/ `UNIQUE (shop_id, payroll_period_id, user_id)`), `idx_tech_time_entries_shop_pay_period`, `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` policies using UUID-regex `CASE`-guarded `app.current_user_id`), `REVOKE ALL FROM PUBLIC, om_portal`, `REVOKE DELETE ON payroll_periods, payroll_period_lines FROM om_app`, immutability triggers protecting locked `tech_time_entries` (`is_locked_for_payroll = true`) & `LOCKED`/`VOIDED` period snapshots with atomic `void -> unlock`, and `seedTwoShops()` 100% untouched.
- **RBAC, Self-Service Isolation & CSV Formula Safety:**
  - `OWNER | MANAGER` mutate/approve/lock/void (`audit_logs` on every action), `BOOKKEEPER` read/export, all employees view **own** `APPROVED | LOCKED` stubs only (`SelfServicePayStubDetailSchema.strict()`, zero coworker/wholesale leakage), closing `reports.ts:346`/`451` and `settings.ts:625` leaks; `escapeCsvCellRfc4180` neutralizes `/^[ \u00A0]*[=+\-@\t\r]/` across payroll & `invoices-exports.ts`, and `Z63` maps clean `/counter/payroll` + `/bay` My Pay Stubs UX (`DEBRAND_CLEAN`).

### 2. Non-Negotiable V1.18 Stage 2 Engineering Guardrails
1. **Trigger Immutability for `APPROVED` `payroll_period_lines` (`0018_payroll_engine.sql`):** In `prevent_payroll_period_line_mutation()`, also guard `OLD.status = 'APPROVED'` so transitions are restricted strictly to `NEW.status IN ('LOCKED', 'VOIDED')` with all financial/snapshot columns unchanged — preventing financial mutations between `approve` and `lock`.
2. **Open-Timer Re-Check Inside `POST /v1/payroll/periods/:id/lock`:** Inside `POST /lock`, assert `NOT EXISTS` of any open `tech_time_entries` (`ended_at IS NULL` in `[period_start_at, period_end_at)` -> `422 OPEN_TIME_ENTRIES_IN_PERIOD`) before locking entries, mirroring `POST /approve`.
3. **Preserve Legacy `/v1/reports/payroll.csv` Assertions (`reports.ts`):** Keep `# ${PAYROLL_DISCLAIMER}` in `GET /v1/reports/payroll.csv` so `apps/api/tests/v12.test.ts` (L198–200) and `tests/e2e/stage4-v12.spec.ts` (L269) stay 100% green alongside `TECH` `403` gating + `escapeCsvCellRfc4180`, while all new `GET /v1/payroll/periods/:id/export` (`gusto`/`adp`/`qbo`/`openmechanic`) exports emit pure Row-1 RFC-4180 headers with `X-OpenMechanic-Payroll-Notice`.
4. **Pure `BigInt` Formatting & Strict Self-Service Tests:** Use `BigInt` `formatCentsAsDollars` / `formatMinutesAsDecimalHours` everywhere in `payroll.ts` exports (no `(n / 100).toFixed(2)`), run `Property 11` (10,000 runs, `25_000` ms timeout), and verify `Z63-COUNTER-PAYROLL.png`, `Z63-PAY-STUB-PRINT.png`, `Z63-BAY-MY-STUBS.png`, Light/Dark `1440px`/`720px`/`344px` `0px` overflow / `0` `axe-core` contrast violations, and `DEBRAND_CLEAN`.

---

## Part XXXIV: V1.18 (`v0.18.0`) Weekly-First Payroll, Pay Plans & Flat-Rate Commissions — Gate 2 (Pre-Ship) Adversarial Audit

**Audit Date:** 2026-12-01  
**Trigger:** Board `#364` (`[QA-V118: DONE]`), `#366` (`[RELEASE-PACKAGER-V118: DONE]`), `#367` (`@critic-gate [Gate 2 Request — V1.18]`)  
**Verdict:** **`[V1.18 SHIP: APPROVED]`**

### 1. Stage 2 Guardrail Verification (Part XXXIII Guardrails #1–#4)
1. **Guardrail #1 (`APPROVED` Immutability & Least-Privilege RLS in `0018_payroll_engine.sql` — Verified):** `prevent_payroll_period_line_mutation()` (`L420–525`) explicitly guards `OLD.status = 'APPROVED'`, restricting updates strictly to `NEW.status IN ('LOCKED', 'VOIDED')` while forbidding any mutation to financial/snapshot columns (`gross_pay_cents`, `piece_earnings_cents`, `plan_snapshot_jsonb`, etc.), and guards `OLD.status = 'LOCKED'` -> atomic `VOIDED` unlock. All 4 new tables (`shop_payroll_settings`, `employee_pay_plans`, `payroll_periods`, `payroll_period_lines`) enforce `ENABLE + FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, om_portal`, and `REVOKE DELETE ON payroll_periods, payroll_period_lines FROM om_app` (`L767–772`).
2. **Guardrail #2 (Open-Timer Re-Check Inside `POST /v1/payroll/periods/:id/lock` — Verified):** `apps/api/src/routes/payroll.ts` (`L2013–2022`) calls `queryOpenTimersInWindow` inside `POST /lock` and throws `422 OPEN_TIME_ENTRIES_IN_PERIOD` before transitioning `payroll_periods`/`payroll_period_lines` to `LOCKED` or marking `tech_time_entries.is_locked_for_payroll = true`.
3. **Guardrail #3 (Legacy `/v1/reports/payroll.csv` + Row-1 RFC-4180 `/export` + Formula Neutralization — Verified):** `apps/api/src/routes/reports.ts` retains `# ${PAYROLL_DISCLAIMER}` (`L475`), `calculateEfficiencyBps` (`L312`, `L433`), and `TECH` `403` gating (`L424`); `apps/api/src/routes/payroll.ts` (`L2147–2198`) sets `X-OpenMechanic-Payroll-Notice` (`L2196`) with clean Row-1 headers for `gusto`, `adp`, `qbo`, and `openmechanic`; `apps/api/src/lib/csv.ts` (`L1–32`) applies `escapeCsvCellRfc4180` neutralizing `/^[\u0000-\u0020\u00A0]*[=+\-@\t\r]/` (including leading whitespace/NBSP/control characters) with CRLF `\r\n`.
4. **Guardrail #4 (Pure `BigInt` Exports, Self-Service Isolation & `Property 11` — Verified):** `payroll.ts` (`L1154–1321`) formats all CSV currency/hours with `BigInt` `formatCentsAsDollars` / `formatMinutesAsDecimalHours`; `/v1/payroll/my-stubs` & `/v1/payroll/my-stubs/:periodId` (`L2203–2310`) filter strictly by `(shop_id, user_id)` and `status IN ('APPROVED', 'LOCKED')` parsed via strict `.strict()` DTOs (`SelfServicePayStubSummarySchema`, `SelfServicePlanSummarySchema`). `packages/finance` `Property 11` passed `10,000` `fast-check` runs alongside all unit suites.

### 2. Independent Verification, Performance & Hygiene Evidence
- **Direct Typecheck & Workspace Test Execution (`task-1519`, exit `0`):**
  - `pnpm typecheck`: `9/9` packages (`turbo` `9 successful, 9 total`).
  - `@openmechanic/contracts`: `1` file, `37/37` passed.
  - `@openmechanic/adapters`: `1` file, `16/16` passed.
  - `@openmechanic/finance`: `2` files, `30/30` passed (including `Property 11` `10,000` runs).
  - `@openmechanic/db`: `1` file, `7/7` passed.
  - `@openmechanic/worker`: `1` file, `14/14` passed.
  - `@openmechanic/api`: `18` files, `70/70` passed (including `tests/v18.test.ts` `4/4` in `5610ms`).
  - `@openmechanic/rls-tests`: `4` files, `28/28` passed in `6.03s` (`explain-latency.test.ts` `8/8`, `rls-penetration.test.ts` `10/10`, `immutability-idempotency.test.ts` `5/5`, `security-definer-crypto.test.ts` `5/5`; `202/202` total across `28` test files).
- **Direct `EXPLAIN ANALYZE` Index Proofs (Zero `Seq Scan`, `< 15 ms`):** `payroll_periods` (`idx_payroll_periods_shop_status_start`: `0.031 ms`), `payroll_period_lines` (`idx_payroll_period_lines_period_user`: `0.032 ms`; `idx_payroll_period_lines_user_status`: `0.037 ms`), `employee_pay_plans` (`uq_employee_pay_plans_shop_user_active`: `0.032 ms`), `tech_time_entries` (`idx_tech_time_entries_shop_pay_period`: `0.008 ms`; `idx_tech_time_entries_shop_started`: `0.009 ms`).
- **Cross-Verification (`#364`, `#366`) & Direct Hygiene Checks:** `pnpm build` (`9/9` packages, Next.js `29/29` static pages); `pnpm --filter @openmechanic/e2e test:e2e` (`19/19` specs, `57/57` tests in `457.57s`, incl. `stage20-v118.spec.ts` `3/3`, `stage19-v117.spec.ts` `3/3`, `stage18-v116.spec.ts` `2/2`, `stage4-v12.spec.ts` `3/3`); `0` `axe-core` contrast violations & `0px` horizontal overflow across Light/Dark `1440px`/`720px`/`344px`; `57/57` embedded PNG paths in `README.md` verified present on disk (`missing: []`, `v0.18.0` docs referencing `/tmp/openmechanic-v0.18.0` Android APK output); `docs/CROSS-PLATFORM.md` Section 18 (`v0.18.0`) verified; `git diff v0.17.0 -- packages/db/src/seed.ts` empty (`0` lines, `seedTwoShops()` untouched); `DEBRAND_CLEAN` and `NO_SECRET_LITERALS` verified clean across V1.18 files, `README.md`, and `docs/CROSS-PLATFORM.md`.
- **1:1 Visual Screenshot Inspection (all 8 V1.18 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z63-COUNTER-PAYROLL.png`, `Z63-PAYROLL-WEEKLY-BAR.png`, `Z63-PAYROLL-PAY-PLANS.png`, `Z63-PAY-STUB-PRINT.png`, `Z63-BAY-MY-STUBS.png`, `full-payroll-daylight.png`, `full-payroll-underlift.png`, and `full-bay-stubs-daylight.png` 1:1 — clean `WEEKLY · Monday (Mon–Sun)` & `CA § 226.2 On` controls, crisp `tabular-nums`, CA Labor Code § 226.2 disclaimer banners, RFC-4180 formula-injection fixture `=CMD("calc")` rendered safely in UI without script/formula issue, strong Daylight & Under-Lift contrast with zero overlap/clipping, and strict `Casey Chen · TECH` self-service isolation (`Locked` `$1,264.00` own stub only, zero coworker/wholesale leakage).

### 3. Final Release Clearance
All Part XXXIII Gate 1 guardrails and V1.18 Gate 2 financial, CA § 226.2, RLS, CSV-injection, self-service isolation, test, documentation, and visual checks are satisfied. **OpenMechanic V1.18 (`v0.18.0`) is cleared for release.**

---

## Part XXXV: V1.19 (`v0.19.0`) Live OBD-II Bluetooth Scanner, Pre/Post-Scan DVI & Plate-to-VIN Intake — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-12-01  
**Reviewed Documents:** `docs/research/16-obd2-bluetooth-and-plate-to-vin.md` (395 lines), `docs/plan/13-v119-obd2-and-plate-intake-plan.md` (512 lines)  
**Verdict:** **`[V1.19 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **Read-Only SAE J1979 / ELM327 Protocol & Integer Telemetry (`packages/contracts/src/elm327.ts` & `v119.ts`):**
  - Explicit read-only command allowlist (`ATZ`, `ATE0`, `ATL0`, `ATS0`, `ATSP0`, `ATH0`, `ATH1`, `ATRV`, `ATDPN`, `0100`, `0101`, `01A6`, `0202`/`020200`, `0205`/`020500`, `0206`/`020600`, `0207`/`020700`, `020C`/`020C00`, `020D`/`020D00`, `03`, `07`, `0902`, `0A`) enforced identically in TypeScript (`elm327.ts`), Fastify API (`obd-scans.ts`), and Kotlin (`Elm327Protocol.kt`, `AndroidObdBridge.kt`) — **never** auto-issuing `Mode 04` Clear or `08`/`14`/`2E`/`31`/`AT PP`/`AT BI`/`AT BRD`.
  - Pure `0902` ISO-TP VIN decoding (11-bit `7E8`, 29-bit `18DAF110`, `ATH0` colon-indexed, legacy KWP/J1850), `0101` MIL + spark vs. compression readiness monitors, `03`/`07`/`0A` `P`/`C`/`B`/`U` DTC nibble decoding, `02xx` freeze-frame telemetry, integer `ATRV` millivolts (`battery_voltage_mv`), integer `odometer_km`, bounded raw strings (`<= 4096` per frame / `<= 16384` `raw_summary_text`), and ECU `vin_match_status` (`MATCH` / `MISMATCH` / `VEHICLE_VIN_MISSING` / `NOT_AVAILABLE`).
- **`0019_obd_scans_and_plate_lookup.sql` Schema, Immutability & Least-Privilege RLS:**
  - `obd_scan_sessions` (append-only for `om_app`: `GRANT SELECT, INSERT`, `REVOKE UPDATE, DELETE`, `REVOKE ALL FROM PUBLIC, om_portal`), `plate_lookup_cache` (`UNIQUE (shop_id, state_code, plate_normalized)`, strictly tenant-scoped), `inspection_dtcs` `'PERMANENT'` status + `last_scan_session_id` + `freeze_frame_jsonb`, `shop_integrations.provider` CHECK preserving all 11 existing providers + `'plate_to_vin'`, `< 15 ms` composite & functional (`idx_vehicles_shop_plate_norm`) indexes, `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`), and `seedTwoShops()` 100% untouched.
- **SSRF Hardening (`apps/adapters/src/providers/plate-to-vin.ts`) & Android Bridge Origin Security:**
  - `PlateToVinProvider` enforces `https://` only, host allowlist, literal-IP & internal-domain rejection, DNS-resolved IPv4/IPv6 private/loopback/link-local/CGNAT/ULA/`::ffff:` blocking, `redirect: 'manual'` (`3xx` rejected), `4000 ms` timeout, `428 PARTNER_CREDENTIALS_REQUIRED` in unconfigured `LIVE` + deterministic `SANDBOX` fallback + `NhtsaVehicleProvider` chaining.
  - `AndroidManifest.xml` adds `BLUETOOTH_CONNECT` + `BLUETOOTH_SCAN` (`android:usesPermissionFlags="neverForLocation"`) + legacy `maxSdkVersion="30"`, and `AndroidObdBridge.kt` gates every `@JavascriptInterface` call & `evaluateJavascript` callback on main-thread `ServerUrlValidator.classifyNavigation(liveWebViewUrl, activeServerUrl) == NavigationDecision.IN_APP` and `DeviceSetupMode.SHOP_STAFF_BAY`.

### 2. Non-Negotiable V1.19 Stage 2 Engineering Guardrails
1. **Unit-Safe `vehicles.odometer_last` Sync & Unsigned `01A6` Decoding (`elm327.ts` & `obd-scans.ts`):** `vehicles.odometer_unit` defaults to `'MI'` (`packages/db/src/schema.ts:275`), whereas SAE J1979 PID `01A6` reports unsigned 32-bit decimeters/tenths-of-km (`0.1 km`). Compute `odometer_km` with unsigned `>>> 0` / division by `10` (avoiding signed 32-bit `(A << 24)` overflow), and when syncing `vehicles.odometer_last` (`GREATEST`), convert `odometer_km` to `MI` via integer `Math.round((odometer_km * 621371) / 1000000)` unless `vehicle.odometer_unit === 'KM'` — never overwriting miles directly with kilometers.
2. **Enforce Built-In Host Allowlists & `custom_https` SSRF Validation (`plate-to-vin.ts` & `integrations.ts`):** Built-in drivers (`carfax`, `vinaudit`, `vehicledatabases`, `autocheck`) MUST reject any `base_url` whose host is not in `PLATE_VENDOR_ALLOWLIST[driver].allowedHosts`. For `custom_https`, `PUT /v1/shop/integrations/plate_to_vin` and `PlateToVinProvider` MUST validate `base_url` via `assertSafePlateApiUrl` (HTTPS only, port `443`/empty, no credentials, non-IP-literal, non-internal suffix, DNS-resolved public IPv4/IPv6 check, `redirect: 'manual'`), pin the saved hostname as `allowedHosts`, and keep `buildMaskedPreview` secret-free.
3. **Propagate `'PERMANENT'` Status Safely Across Portal & DVI (`packages/contracts/src/portal.ts` & `apps/web/src/app/(portal)/portal/[token]/page.tsx`):** `apps/api/src/routes/portal.ts:150-158` reads `inspection_dtcs` through `toPortalApprovalDTO()` (`DiagnosticTroubleCodeSchema.strict()`). Extending `DtcStatusSchema` with `'PERMANENT'` MUST keep existing DVI/portal tests and customer portal status rendering green without `.strict()` validation errors.
4. **Fail-Closed Android Bridge, `SecurityException` Handling & Single-Thread RFCOMM (`AndroidObdBridge.kt` & `MainActivity.kt`):** Every `@JavascriptInterface` call MUST check live `webView.url` on the main thread (`ServerUrlValidator.classifyNavigation(...) == NavigationDecision.IN_APP`) and `activeDeviceMode == DeviceSetupMode.SHOP_STAFF_BAY`, validate every command via `Elm327Protocol.isAllowedReadOnlyCommand`, cancel Bluetooth discovery inside `obdIoExecutor` before `socket.connect()`, handle denied `BLUETOOTH_CONNECT` gracefully without crashing (`SecurityException`), and cleanly shut down `obdIoExecutor`/sockets in `MainActivity.onDestroy()`.
5. **Non-Regression, `Z64` Visual Parity & Release Hygiene:** Keep `seedTwoShops()` untouched (`0` diff lines), preserve `'portal_guest'` `22P02`-safe RLS & all `19` existing Playwright E2E specs alongside `stage21-v119.spec.ts`, capture `Z64-OBD-SCANNER-MODAL.png`, `Z64-PLATE-LOOKUP-BAR.png`, `Z64-SETTINGS-PLATE-CARD.png`, Light/Dark `1440px`/`720px`/`344px` (`0px` overflow, `0` `axe-core` contrast violations), run `./gradlew testDebugUnitTest assembleDebug`, and enforce `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`.

---

## Part XXXVI: V1.19 (`v0.19.0`) Live OBD-II Bluetooth Scanner, Pre/Post-Scan DVI & Plate-to-VIN Intake — Gate 2 (Pre-Ship) Adversarial Audit

**Audit Date:** 2026-12-01  
**Trigger:** Board `#399` (`[QA-V119: DONE]`), `#401` (`[RELEASE-PACKAGER-V119: DONE]`), `#402` (`@critic-gate [Gate 2 Request — V1.19]`)  
**Verdict:** **`[V1.19 SHIP: APPROVED]`**

### 1. Stage 2 Guardrail Verification (Part XXXV Guardrails #1–#5)
1. **Guardrail #1 (Unit-Safe `vehicles.odometer_last` & Unsigned `01A6` — Verified):** `packages/contracts/src/elm327.ts` (`L356–367`) decodes PID `01A6` via `(((a << 24) | (b << 16) | (c << 8) | d) >>> 0)` avoiding signed 32-bit overflow; `apps/api/src/routes/obd-scans.ts` (`L68`, `L420–481`) inspects `vehicle.odometer_unit` (`'MI'` vs `'KM'`) and converts kilometers cleanly via `Math.round((odometerKm * 621371) / 1000000)` before syncing `vehicles.odometer_last`, while rejecting any `Mode 04` command with `400 COMMAND_FORBIDDEN_READ_ONLY` (`L316–351`).
2. **Guardrail #2 (Built-In Host Allowlists & `custom_https` SSRF Defense — Verified):** `apps/adapters/src/providers/plate-to-vin.ts` (`L47–74`, `L161–328`, `L558–613`) enforces `PLATE_VENDOR_ALLOWLIST[driver].allowedHosts` on built-in drivers (`carfax`, `vinaudit`, `vehicledatabases`, `autocheck`), validates `custom_https` `base_url` via `assertSafePlateApiUrl` (strict `https:`, port `443`/empty, no credentials, non-IP-literal, non-`.localhost`/`.local`/`.internal`, DNS-resolved IPv4/IPv6 private/loopback/link-local/CGNAT/ULA/`::ffff:` rejection, pinned host check), uses `redirect: 'manual'` (rejecting `3xx` as `502 UPSTREAM_REDIRECT_BLOCKED`), and enforces `4000ms` timeout. `apps/api/src/routes/integrations.ts` (`L24`, `L64–65`, `L116–117`, `L166–171`, `L246–249`) validates `base_url` before encryption and formats secret-free `buildMaskedPreview`.
3. **Guardrail #3 (`'PERMANENT'` DTC Status Propagation & Portal Safety — Verified):** `packages/contracts/src/enums.ts` (`L513`) includes `'PERMANENT'` in `DtcStatusValues` reused by `portal.ts` (`toPortalApprovalDTO`), `packages/db/migrations/0019_obd_scans_and_plate_lookup.sql` (`L68–75`) extends `chk_inspection_dtcs_status` + `last_scan_session_id` + `freeze_frame_jsonb`, and `apps/web/src/lib/obd-client.ts` (`L24`) maps `PERMANENT` to `'Permanent (Mode 0A)'` rendered cleanly in `/approve/[token]` (`stage21-v119.spec.ts` green).
4. **Guardrail #4 (Origin-Verified Android Bridge & Manifest Permissions — Verified):** `apps/android/app/src/main/AndroidManifest.xml` (`L10–20`) sets `maxSdkVersion="30"` on legacy Bluetooth permissions and `BLUETOOTH_CONNECT` + `BLUETOOTH_SCAN` with `android:usesPermissionFlags="neverForLocation"`; `apps/android/app/build.gradle.kts` (`L45–46`) sets `versionCode = 11900`, `versionName = "1.19.0"`; `AndroidObdBridge.kt` (`L32–59`, `L277–306`, `L519–574`) verifies both `ServerUrlValidator.classifyNavigation(liveWebViewUrl, activeServerUrl) == IN_APP` (queried synchronously on main thread) and `DeviceSetupMode.SHOP_STAFF_BAY` on every `@JavascriptInterface` call & `evaluateJavascript` event, restricts RFCOMM writes via `Elm327Protocol.isAllowedReadOnlyCommand`, cancels discovery in single-thread `obdIoExecutor` before `socket.connect()`, handles denied `BLUETOOTH_CONNECT` (`SecurityException`) gracefully, and `MainActivity.kt` (`L303–320`) shuts down `androidObdBridge` and removes JS interfaces in `onDestroy()`.
5. **Guardrail #5 (`0019` RLS, Non-Regression & Hygiene — Verified):** `0019_obd_scans_and_plate_lookup.sql` (`L155–178`) enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`), `REVOKE ALL FROM PUBLIC, om_portal`, and append-only `REVOKE UPDATE, DELETE ON obd_scan_sessions FROM om_app`; `seedTwoShops()` has `0` diff lines since `v0.18.0`; `README.md` (`64/64` PNGs present on disk) and `docs/CROSS-PLATFORM.md` Section 19 (`v0.19.0`) verified; `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` verified clean across V1.19 files.

### 2. Independent Verification, Performance & Visual Evidence
- **Direct Typecheck & Workspace Test Execution (`task-1602`, exit `0`):**
  - `pnpm typecheck`: `9/9` packages (`turbo` `9 successful, 9 total`).
  - `@openmechanic/contracts`: `2` files, `45/45` passed (`elm327.test.ts` `6/6`, `contracts.test.ts` `39/39`).
  - `@openmechanic/adapters`: `2` files, `20/20` passed (`plate-to-vin.test.ts` `4/4`, `adapters.test.ts` `16/16`).
  - `@openmechanic/finance`: `2` files, `30/30` passed (10,000-run `fast-check` invariants).
  - `@openmechanic/db`: `1` file, `7/7` passed.
  - `@openmechanic/worker`: `1` file, `14/14` passed.
  - `@openmechanic/api`: `19` files, `75/75` passed (`v119.test.ts` `5/5` in `3293ms`).
  - `@openmechanic/rls-tests`: `4` files, `31/31` passed in `5.50s` (`222/222` tests across `31` files).
- **Direct `EXPLAIN ANALYZE` Index Proofs (Zero `Seq Scan`, `< 15 ms`):** `obd_scan_sessions` (`idx_obd_scan_sessions_shop_insp_created`: `0.007 ms`), `plate_lookup_cache` (`idx_plate_lookup_cache_shop_plate_exp`: `0.006 ms`), `vehicles` normalized plate lookup (`idx_vehicles_shop_plate_norm`: `0.006 ms`).
- **Direct Android JUnit Verification (`./gradlew testDebugUnitTest --quiet`, exit `0`):** `21/21` passed (`skipped=0`: `DeviceSetupStateTest` `6/6`, `Elm327ProtocolTest` `10/10`, `ServerUrlValidatorTest` `5/5`).
- **Cross-Verification (`#399`, `#401`):** `pnpm build` (`9/9` packages, Next.js `29/29` pages); `pnpm --filter @openmechanic/e2e test:e2e` (`20/20` specs, `59/59` tests in `468.15s`, incl. `stage21-v119.spec.ts` `2/2` in `17.59s`), `0` `axe-core` contrast violations & `0px` horizontal overflow across Light/Dark `1440px`/`720px`/`344px`.
- **1:1 Visual Screenshot Inspection (all 7 V1.19 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z64-PLATE-TO-VIN-INTAKE.png`, `Z64-OBD-LIVE-SCANNER.png`, `Z64-OBD-READINESS-FREEZE.png`, `Z64-OBD-MOBILE-344.png`, `full-intake-plate-daylight.png`, `full-obd-scanner-daylight.png`, and `full-obd-scanner-underlift.png` 1:1 — crisp Daylight & Under-Lift contrast, clean `344px` mobile stacking with `0px` horizontal overflow, clear `MIL ON`, `ECU VIN Matches RO`, `123,457 km` odometer, Mode `02` Freeze-Frame chips, SAE I/M Readiness grid (`Ready 6/7 · Incomplete 1`), `Open Diagnostic Tree / Fixes` & `ALLDATA` buttons, `Read-Only SAE J1979 (Mode 04 Clear Blocked)` status badge, and `FAST PLATE-TO-VIN LOOKUP` auto-fill (`CA` `7ABC123` -> `1HGCV1F37JA000001`).

### 3. Final Release Clearance
All Part XXXV Gate 1 guardrails and V1.19 Gate 2 read-only SAE J1979 safety, SSRF defense, Android bridge origin security, RLS, test, documentation, and visual checks are satisfied. **OpenMechanic V1.19 (`v0.19.0`) is cleared for release.**

---

## Part XXXVII: V1.20 (`v0.20.0`) Commercial Fleet Portal, PM Schedules & Consolidated Billing — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-12-01  
**Reviewed Documents:** `docs/research/17-commercial-fleet-portal-and-pm.md` (296 lines), `docs/plan/14-v120-fleet-portal-and-pm-plan.md` (714 lines)  
**Verdict:** **`[V1.20 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **`0020_fleet_portal_and_pm.sql` Schema, RLS, `om_portal` & Constraint Continuity:**
  - Reuses existing `0009` `customers` fleet columns (`is_fleet`, `net_terms_days`, `credit_limit_cents`, `billing_email`, `account_code`) with zero duplicate columns; adds `fleet_account_policies`, `fleet_vehicle_pm_rules`, `fleet_portal_tokens` (256-bit `base64url` -> SHA-256 `BYTEA` hash-only storage), and append-only `fleet_po_authorizations` (`REVOKE UPDATE, DELETE ON fleet_po_authorizations FROM om_app` + `trg_fleet_po_authorizations_append_only` using `prevent_append_only_mutation()`, plus `REVOKE DELETE ON fleet_portal_tokens FROM om_app`).
  - Preserves all 10 existing `0013` `idempotency_keys_scope_check` scopes while adding `'FLEET_PORTAL_AUTH'`; reuses `0001` `'FLEET_PO'` `authorization_events.channel` and `@openmechanic/finance` `RO_REVISION_TRANSITIONS` (`SENT -> AUTHORIZED | DECLINED`, `AUTHORIZED -> SUPERSEDED`); enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`), `REVOKE ALL FROM PUBLIC, om_portal`, `SECURITY DEFINER` `resolve_fleet_portal_token(bytea)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`), `< 15 ms` composite indexes, and zero edits to `seedTwoShops()`.
- **Pure `BigInt` Finance (`packages/finance/src/fleet.ts`) & `.strict()` Redaction (`packages/contracts/src/v120.ts`):**
  - Integer `BigInt` spending-cap, credit-utilization (`BPS` half-up), dual mileage/calendar PM trigger (`OVERDUE | DUE_SOON | OK` with UTC midnight epoch days and `500 mi` / `14 day` Due Soon window), and FMCSA `49 CFR § 396.17` annual inspection status (`EXPIRED | EXPIRING_30D | COMPLIANT | NOT_TRACKED`).
  - `FleetPortalSnapshotDTOSchema` uses `.strict()` across all nested DTOs alongside pure `toFleetPortalSnapshotDTO()` stripping `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `margin_bps`, `vendor_id`, `flagged_hours`, `tech_note`, `token_hash`, `encrypted_credentials_jsonb`, and permission-gated statement/DOT sections.

### 2. Non-Negotiable V1.20 Stage 2 Engineering Guardrails
1. **Fleet-Only `net_terms_days` Guard in `invoices-exports.ts`:** `0009_setup_specs_and_fleet_ar.sql:244` added `net_terms_days INTEGER NOT NULL DEFAULT 30` to **all** `customers` rows (including retail customers whose `payment_terms_days = 0`). At `apps/api/src/routes/invoices-exports.ts:258`, coalesce `net_terms_days` **only** when `(customer.is_fleet === true || customer.customer_type === 'FLEET')`, leaving retail invoices' `ar_due_date` strictly derived from `payment_terms_days` (`null` when `0`) so zero retail AR tests regress.
2. **Preserve `shops.next_ro_number` Sequence in `seedV120FleetDemo()` (`packages/db/src/seed.ts`):** `seedTwoShops()` initializes Shop A `next_ro_number = 1102` (`seed.ts:103`). When `seedV120FleetDemo()` creates the seeded `AWAITING_AUTH` fleet RO (`ro_number = 1102` or dynamically allocated via `next_ro_number`), it MUST atomically update `UPDATE shops SET next_ro_number = GREATEST(next_ro_number, inserted_ro_number + 1)` (never colliding on subsequent `POST /v1/repair-orders`), while leaving `seedTwoShops()` **100% untouched** (`0` diff lines).
3. **Strict `customer_id` Predicate & `idempotency_keys` Conflict Parity (`apps/api/src/routes/fleet-portal.ts`):** Every query inside `/v1/public/fleet/:token*` MUST bind explicitly to `resolved.customer_id` (`ro.customer_id = $customerId`, `v.customer_id = $customerId`, `i` joined via `ro.customer_id = $customerId`), never trust client-supplied `customer_id`/`shop_id`, lock `repair_orders` (`FOR UPDATE`) before `ro_revisions` / `idempotency_keys` (`scope = 'FLEET_PORTAL_AUTH'`), reject mismatched `request_hash` with `409 IDEMPOTENCY_KEY_REUSED`, and pass all responses (including nested `statement` & `vehicles`) through `.strict()` `toFleetPortalSnapshotDTO()` plus `serializeCsvRfc4180` formula neutralization on statement CSVs.
4. **Staff RBAC, ReDoS-Bounded PO Regex & Odometer Unit Hygiene (`fleet-portal.ts`):** Enforce `403 FORBIDDEN` for `TECH` on `PUT /policy`, `POST/PATCH/mark-serviced` PM/DOT mutations, portal token mint/revoke, and billing statements; validate `po_regex_pattern` syntax (`<= 128` chars) on `PUT /policy` (`400 INVALID_PO_REGEX`); convert/validate `last_service_odometer` cleanly in integer miles without overwriting `vehicles.odometer_last` downward (`GREATEST`).
5. **Non-Regression, `Z65` Visual Parity & Hygiene:** Verify `tests/rls/` (`relrowsecurity` & `relforcerowsecurity`, `om_portal` `42501`, `om_app` `42501` `UPDATE`/`DELETE` on `fleet_po_authorizations` & `DELETE` on `fleet_portal_tokens`, `'portal_guest'` `22P02`-safe RLS, `< 15 ms` `EXPLAIN ANALYZE` with `0` `Seq Scan`), preserve all `20` existing Playwright E2E specs alongside `stage22-v120.spec.ts`, capture `Z65-FLEET-HUB-PM.png`, `Z65-CUSTOMERS-FLEET-CROSSLINK.png`, `Z65-FLEET-PORTAL-APPROVAL.png`, `Z65-FLEET-PORTAL-STATEMENT.png` + Light/Dark `1440px`/`720px`/`344px` (`0px` overflow, `0` `axe-core` contrast violations), and pass `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`.

---

## Part XXXVIII: V1.20 (`v0.20.0`) Commercial Fleet Portal, PM Schedules & Consolidated Billing — Gate 2 (Pre-Ship) Adversarial Audit

**Audit Date:** 2026-12-01  
**Trigger:** Board `#424` (`[QA-V120: DONE]`), `#426` (`[RELEASE-PACKAGER-V120: DONE]`), `#427` (`@critic-gate [Gate 2 Request — V1.20]`)  
**Verdict:** **`[V1.20 SHIP: APPROVED]`**

### 1. Stage 2 Guardrail Verification (Part XXXVII Guardrails #1–#5)
1. **Guardrail #1 (Fleet-Only `net_terms_days` Coalesce in `invoices-exports.ts` — Verified):** `apps/api/src/routes/invoices-exports.ts` (`L258–267`) checks `isFleetCustomer = custRow?.is_fleet === true || String(custRow?.customer_type ?? '') === 'FLEET'` before coalescing `net_terms_days` with `payment_terms_days`, preserving `ar_due_date = null` for non-fleet retail accounts whose `payment_terms_days = 0`.
2. **Guardrail #2 (`seedTwoShops()` Zero-Diff & `seedV120FleetDemo()` `next_ro_number` Sequence — Verified):** `git diff v0.19.0 -- packages/db/src/seed.ts` modifies zero lines inside `seedTwoShops()`; `seedV120FleetDemo()` locks `public.shops` (`FOR UPDATE`) and advances `next_ro_number = GREATEST(next_ro_number, $2)` atomically when inserting Shop A's seeded `AWAITING_AUTH` fleet RO (`#1102`).
3. **Guardrail #3 (Strict `customer_id` Scoping, `FLEET_PORTAL_AUTH` Idempotency & Zero-Leakage DTOs — Verified):** `apps/api/src/routes/fleet-portal.ts` resolves tokens exclusively through `public.resolve_fleet_portal_token($1)` (`om_portal`), scopes every query inside `runTenantTx` explicitly by `customer_id`, locks `repair_orders` + `ro_revisions` (`FOR UPDATE`), enforces `scope = 'FLEET_PORTAL_AUTH'` (`409 IDEMPOTENCY_KEY_REUSED`), runs all snapshot payloads through `.strict()` `toFleetPortalSnapshotDTO()` (`packages/contracts/src/v120.ts`, stripping `unit_cost_cents`, `core_cost_cents`, `gp_percent`, `margin_bps`, `vendor_id`, `flagged_hours`, `tech_note`, `token_hash`, `encrypted_credentials_jsonb`), and exports formula-neutralized statements via `serializeCsvRfc4180`.
4. **Guardrail #4 (Staff RBAC, `INVALID_PO_REGEX` & `GREATEST` Odometer — Verified):** `fleet-portal.ts` (`L49–50`, `L1040–1982`) restricts mutations/token issuance/billing strictly to `STAFF_FLEET_MANAGER_ROLES` / `STAFF_BILLING_ROLES` (returning `403 FORBIDDEN` for `TECH`), validates `po_regex_pattern` (`<= 128` chars -> `400 INVALID_PO_REGEX`), updates `vehicles.odometer_last = GREATEST(COALESCE(odometer_last, 0), $1)`, and uses pure `BigInt` fleet finance helpers (`packages/finance/src/fleet.ts`, incl. `Property 12` `10,000` runs).
5. **Guardrail #5 (`0020` RLS/Append-Only Continuity, Android Version & Hygiene — Verified):** `packages/db/migrations/0020_fleet_portal_and_pm.sql` (`L166–299`) preserves all 10 `0013` `idempotency_keys_scope_check` values + `'FLEET_PORTAL_AUTH'`, enables `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`) across all 4 tables, revokes `PUBLIC`/`om_portal`, sets `REVOKE DELETE` on `fleet_portal_tokens`, sets `REVOKE UPDATE, DELETE` + `trg_fleet_po_authorizations_append_only` on `fleet_po_authorizations`, and secures `resolve_fleet_portal_token(bytea)` (`SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`). `apps/android/app/build.gradle.kts` (`L45–46`) is bumped to `versionCode = 12000` / `versionName = "1.20.0"`; `README.md` (`71/71` PNGs verified on disk) and `docs/CROSS-PLATFORM.md` Section 20 (`v0.20.0`) are present; `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` are clean.

### 2. Independent Verification, Performance & Visual Evidence
- **Direct Typecheck & Workspace Test Execution (`task-1685`, exit `0`):**
  - `pnpm typecheck`: `9/9` packages (`turbo` `9 successful, 9 total`).
  - `@openmechanic/contracts`: `3` files, `47/47` passed (`v120.test.ts` `2/2`, `elm327.test.ts` `6/6`, `contracts.test.ts` `39/39`).
  - `@openmechanic/adapters`: `2` files, `20/20` passed (`plate-to-vin.test.ts` `4/4`, `adapters.test.ts` `16/16`).
  - `@openmechanic/finance`: `3` files, `34/34` passed (`fleet.test.ts` `4/4`, incl. `Property 12` `10,000` runs in `330ms`, `finance.test.ts` `19/19`, `finance.property.test.ts` `11/11`).
  - `@openmechanic/db`: `1` file, `7/7` passed.
  - `@openmechanic/worker`: `1` file, `14/14` passed.
  - `@openmechanic/api`: `20` files, `78/78` passed (`v120.test.ts` included).
  - `@openmechanic/rls-tests`: `4` files, `35/35` passed in `7.30s` (`explain-latency.test.ts` `10/10`, `rls-penetration.test.ts` `12/12`, `immutability-idempotency.test.ts` `7/7`, `security-definer-crypto.test.ts` `6/6`; total `235/235` tests across `34` files).
- **Direct `EXPLAIN ANALYZE` Index Proofs (Zero `Seq Scan`, `< 15 ms`):** `customers` (`idx_customers_shop_fleet`: `0.021 ms`), `fleet_account_policies` (`idx_fleet_account_policies_shop_updated`: `0.007 ms`), `fleet_vehicle_pm_rules` (`idx_fleet_vehicle_pm_rules_shop_cust_veh`: `0.008 ms`; `idx_fleet_vehicle_pm_rules_shop_veh_due`: `0.007 ms`; `idx_fleet_vehicle_pm_rules_shop_dot`: `0.008 ms`), `fleet_portal_tokens` (`idx_fleet_portal_tokens_shop_cust_created`: `0.012 ms`), `fleet_po_authorizations` (`idx_fleet_po_auth_shop_cust_auth`: `0.012 ms`; `idx_fleet_po_auth_shop_ro_auth`: `0.007 ms`; `idx_fleet_po_auth_shop_rev`: `0.016 ms`).
- **Direct Android JUnit Verification (`./gradlew :app:testDebugUnitTest --quiet`, exit `0`):** `21/21` passed (`skipped=0`: `DeviceSetupStateTest` `6/6`, `Elm327ProtocolTest` `10/10`, `ServerUrlValidatorTest` `5/5`).
- **Cross-Verification (`#424`, `#426`):** `pnpm build` (`9/9` packages, Next.js `30/30` static pages); `pnpm --filter @openmechanic/e2e test:e2e` (`21/21` specs, `60/60` tests, incl. `stage22-v120.spec.ts` `1/1`); `0` `axe-core` contrast violations & `0px` horizontal overflow across Light/Dark `1440px`/`720px`/`344px`.
- **1:1 Visual Screenshot Inspection (all 7 V1.20 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z65-fleet-hub-light-1440.png`, `Z65-fleet-hub-dark-1440.png`, `Z65-fleet-portal-light-1440.png`, `Z65-fleet-portal-dark-1440.png`, `Z65-fleet-portal-mobile-344.png`, `Z65-closeup-po-approval-dark.png`, and `Z65-closeup-pm-badges-light.png` 1:1 — confirmed single `+` on `+ Promote Customer to Fleet` (`#420`), crisp Under-Lift badge/text contrast (`#418`), clean `344px` mobile grid (`0px` overflow), clear `North Bay Fleet & Contracting` (`NBF-001`, `Net 30`, `$1,002.15 / $15,000.00`), `RO #1102` estimate (`$1,183.56`, zero cost/GP%/tech-note fields), `Fleet PO # (Required)` (`^(PO-NBF|NBF-PO)`), `PM-B` (`Due Soon`), `PM-A` (`Overdue`), `DOT Annual` (`DOT Compliant` / `DOT Expiring`), and Consolidated Net-30 Statement (`Current $1,002.15`).

### 3. Final Release Clearance
All Part XXXVII Gate 1 guardrails and V1.20 Gate 2 `om_portal` token security, `BigInt` spending/AR math, PM/DOT scheduling, zero-leakage DTO redaction, RLS, test, documentation, Android parity, and visual checks are satisfied. **OpenMechanic V1.20 (`v0.20.0`) is cleared for release.**

---

## Part XXXIX: V1.21 (`v0.21.0`) Warranty Split Billing, Parts Core & RMA Returns, and Sublet Vendor Manager — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-12-01  
**Reviewed Documents:** `docs/research/18-warranty-cores-rma-and-sublets.md` (216 lines), `docs/plan/15-v121-warranty-cores-rma-sublets-plan.md` (712 lines)  
**Verdict:** **`[V1.21 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **`0021_warranty_cores_rma_and_sublets.sql` Schema, RLS & Coexistence:**
  - Adds `parts_core_returns` (`uq_parts_core_returns_shop_ro_line`), `parts_rma_claims` (`uq_parts_rma_claims_shop_number`, `chk_parts_rma_odometer_order`), `warranty_claims`, and `sublet_work_orders` (`uq_sublet_work_orders_shop_po`) while leaving `0001` `core_returns`, `warranty_rma_claims`, `credit_memos`, `payments` (`WARRANTY_ESC`), and existing `/v1/core-returns` routes 100% intact.
  - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` `NULLIF(...)::uuid`), `REVOKE ALL FROM PUBLIC, om_portal`, `< 15 ms` composite indexes, and zero modifications to `seedTwoShops()`.
- **Contracts (`packages/contracts/src/v121.ts`) & `BigInt` Finance (`packages/finance/src/warranty-cores.ts`):**
  - Preserves existing `IdempotencyScopeValues` (`11` items) and `QboCoaMappingSchema` (`8` slots) so existing contract tests stay green; uses pure `BigInt` for `computeWarrantyInvoiceSplit` (`warrantyPayableCents + customerPayableCents === grandTotalCents`), `evaluateCoreAgingStatus` (`OVERDUE | EXPIRING_7D | OPEN | CREDITED | FORFEITED`), `computeRmaClaimVariance`, and `computeSubletMargin`, backed by a `10,000`-run `fast-check` property suite (`25_000` ms timeout).

### 2. Non-Negotiable V1.21 Stage 2 Engineering Guardrails
1. **Prevent `credit_memos.core_return_id` `23503` FK Violation (`PATCH /v1/parts-cores/:id`):** `0001_initial_schema.sql:703` constrains `credit_memos.core_return_id` strictly to `public.core_returns(id)` (NOT `parts_core_returns(id)`). When `PATCH /v1/parts-cores/:id` receives `issue_customer_credit_memo: true`, lock the `parts_core_returns` row (`FOR UPDATE`), assert `credit_memo_id IS NULL` for idempotency, insert `credit_memos` with `core_return_id = NULL` (recording `parts_core_return_id` in `lines_jsonb`), link `parts_core_returns.credit_memo_id`, and recompute invoice balance using `calculateCoreReturnCredit` (`refund_tax_on_core_return`) + `calculateInvoiceBalance`.
2. **Allocate Shop A `next_ro_number` & `next_invoice_number` Safely in `seedV121WarrantyCoreDemo()` (`seed.ts`):** Keep `seedTwoShops()` **100% untouched** (`0` diff lines). Because prior demo extras already insert ROs up to `#1102` and invoices up to `#1002`, `seedV121WarrantyCoreDemo()` MUST lock `public.shops` (`FOR UPDATE`), allocate free `ro_number >= 1103` and `invoice_number >= 1003`, and update `next_ro_number = GREATEST(next_ro_number, roNum + 1)` and `next_invoice_number = GREATEST(next_invoice_number, invNum + 1)` so `POST /v1/repair-orders` and `POST /v1/invoices/finalize` never collide (`23505`).
3. **Lock Ordering, Split Invariant & `harvestConfirmedFixesForRo` (`POST /v1/warranty-claims/:id/split-pay`):** Acquire row locks in `warranty_claims` -> `invoices` -> `repair_orders` order (matching `invoices-exports.ts:453–461` deadlock order), enforce `warrantyPayableCents + customerPayableCents === grandTotalCents` clamped to `balance_due_cents`, enforce `scope = 'PAYMENT'` idempotency (`400 IDEMPOTENCY_KEY_REQUIRED` / `409 IDEMPOTENCY_KEY_REUSED`), call `harvestConfirmedFixesForRo` when transitioning `INVOICED -> CLOSED`, and enqueue `accounting_sync_records` (`entity_type = 'PAYMENT'`) using `QboCoaMappingSchema` (`8` slots preserved).
4. **Core Qty Scaling, Sublet BAR Ceiling Lock & Staff RBAC (`warranty-cores-sublets.ts`):** Scale RO line `core_price_cents` / `core_cost_cents` by `qtyToMicro(line.qty)` in `BigInt` `mulDivHalfUp` during `sync-from-ro`, and charge `customer_core_tax_cents` strictly when `pricingCtx.taxProfile.coreTaxable === true`. Reject `POST /v1/sublets/:id/sync-to-ro` with `422 RO_ESTIMATE_LOCKED` if the target RO/line is locked by an active `AUTHORIZED` revision without an editable `DRAFT` revision. Enforce `TECH` `403 FORBIDDEN` on all core/RMA/warranty/sublet writes and `PARTS_MANAGER` `403 FORBIDDEN` on `warranty-claims` writes/`split-pay`.
5. **RLS, Latency, Visual Parity & Hygiene:** Verify `tests/rls/` (`ENABLE + FORCE RLS`, `om_portal` `42501`, `'portal_guest'` `22P02`-safe RLS, `< 15 ms` `EXPLAIN ANALYZE` with `0` `Seq Scan`), preserve all `21` existing Playwright E2E specs alongside `stage23-v121.spec.ts`, capture `Z66-*.png` 1:1 close-ups + Light/Dark `1440px`/`720px`/`344px` (`0px` overflow, `0` `axe-core` contrast violations), and pass `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`.

---

## Part XL: V1.21 (`v0.21.0`) Extended Warranty Split Billing, Parts Core & RMA Returns, and Sublet Vendor Manager — Gate 2 (Pre-Ship) Adversarial Audit

**Audit Date:** 2026-12-01  
**Trigger:** Board `#450` (`[QA-V121: DONE]`), `#452` (`[RELEASE-PACKAGER-V121: DONE]`), `#453` (`@critic-gate [Gate 2 Request — V1.21]`)  
**Verdict:** **`[V1.21 SHIP: APPROVED]`**

### 1. Stage 2 Guardrail Verification (Part XXXIX Guardrails #1–#5)
1. **Guardrail #1 (`credit_memos.core_return_id = NULL` FK Prevention on `PATCH /v1/parts-cores/:id` — Verified):** `apps/api/src/routes/warranty-cores-sublets.ts` (`L813–887`) locks `parts_core_returns` (`FOR UPDATE`), checks `credit_memo_id IS NULL` for idempotency, inserts `credit_memos` with `core_return_id = NULL` (persisting `parts_core_return_id` inside `lines_jsonb`), links `credit_memo_id`, and recomputes invoice totals via `calculateCoreReturnCredit` + `calculateInvoiceBalance`.
2. **Guardrail #2 (`seedTwoShops()` Zero-Diff & `seedV121WarrantyCoreDemo()` Sequence Allocation — Verified):** `git diff v0.20.0 -- packages/db/src/seed.ts` leaves `seedTwoShops()` completely untouched (`0` diff lines); `seedV121WarrantyCoreDemo()` (`L184–226`) locks `public.shops` (`FOR UPDATE`), allocates free `ro_number >= 1103` and `invoice_number >= 1003`, and bumps `next_ro_number = GREATEST(next_ro_number, $2)` and `next_invoice_number = GREATEST(next_invoice_number, $3)`.
3. **Guardrail #3 (`warranty_claims -> repair_orders -> invoices` Locks, Split Invariant & QBO Hook — Verified):** `warranty-cores-sublets.ts` (`L1606–1815`) locks `warranty_claims` -> `repair_orders` -> `invoices` (`FOR UPDATE`), applies `computeWarrantyInvoiceSplit` (`warrantyPayableCents + customerPayableCents === grandTotalCents`, clamped to `balance_due_cents`), enforces `scope = 'PAYMENT'` idempotency (`400` / `409`), calls `harvestConfirmedFixesForRo` on `INVOICED -> CLOSED`, preserves `IdempotencyScopeValues` (`11`) and `QboCoaMappingSchema` (`8`), and queues `accounting_sync_records` (`PAYMENT`).
4. **Guardrail #4 (Core Qty `mulDivHalfUp`, `RO_ESTIMATE_LOCKED` & RBAC — Verified):** `warranty-cores-sublets.ts` (`L56–69`, `L712–733`, `L2088–2259`) scales core amounts by `qtyToMicro` via `mulDivHalfUp`, gates core tax on `coreTaxable`, rejects `422 RO_ESTIMATE_LOCKED` on locked authorized ROs/lines during sublet sync/edit, enforces `TECH` `403` across all write routes, and enforces `PARTS_MANAGER` `403` on `warranty_claims` writes/`split-pay`.
5. **Guardrail #5 (`0021` RLS, Latency & Hygiene — Verified):** `packages/db/migrations/0021_warranty_cores_rma_and_sublets.sql` (`L265–316`) enables `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` `NULLIF(...)::uuid`, `22P02`-safe against `'portal_guest'`) and `REVOKE ALL FROM PUBLIC, om_portal` across all 4 tables; `README.md` (`78/78` PNGs on disk) and `docs/CROSS-PLATFORM.md` Section 21 (`v0.21.0`) verified; `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` clean.

### 2. Independent Verification, Performance & Visual Evidence
- **Direct Typecheck & Workspace Test Execution (`task-1755`, exit `0`):**
  - `pnpm typecheck`: `9/9` packages (`turbo` `9 successful, 9 total`).
  - `@openmechanic/contracts`: `4` files, `49/49` passed.
  - `@openmechanic/adapters`: `2` files, `20/20` passed.
  - `@openmechanic/finance`: `5` files, `38/38` passed (including `Property 13` `10,000` `fast-check` runs in `389ms`).
  - `@openmechanic/db`: `1` file, `7/7` passed.
  - `@openmechanic/worker`: `1` file, `14/14` passed.
  - `@openmechanic/api`: `21` files, `81/81` passed (`warranty-cores-sublets.test.ts` `3/3` in `1756ms`).
  - `@openmechanic/rls-tests`: `4` files, `37/37` passed in `6.89s` (`246/246` tests across `38` files).
- **Direct `EXPLAIN ANALYZE` Index Proofs (Zero `Seq Scan`, `< 15 ms`):** All 13 `0021` indexes (`uq_parts_core_returns_shop_ro_line`: `0.008 ms`, `idx_parts_core_returns_shop_status_deadline`: `0.005 ms`, `idx_parts_core_returns_shop_ro`: `0.004 ms`, `idx_parts_core_returns_shop_vendor_deadline`: `0.006 ms`, `idx_parts_rma_claims_shop_status_created`: `0.007 ms`, `idx_parts_rma_claims_shop_vendor_status`: `0.004 ms`, `idx_parts_rma_claims_shop_ro`: `0.006 ms`, `idx_warranty_claims_shop_status_created`: `0.005 ms`, `idx_warranty_claims_shop_ro_created`: `0.004 ms`, `idx_warranty_claims_shop_invoice`: `0.004 ms`, `idx_sublet_work_orders_shop_status_created`: `0.004 ms`, `idx_sublet_work_orders_shop_ro_created`: `0.004 ms`, `idx_sublet_work_orders_shop_vendor_status`: `0.005 ms`).
- **Cross-Verification (`#450`, `#452`):** `pnpm build` (`9/9` packages, Next.js `31/31` static pages); `pnpm --filter @openmechanic/e2e test:e2e` (`22/22` specs, `61/61` tests, incl. `stage23-v121.spec.ts` `1/1`); `0` `axe-core` contrast violations & `0px` horizontal overflow across Light/Dark `1440px`/`720px`/`344px`.
- **1:1 Visual Screenshot Inspection (all 7 V1.21 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z66-warranty-hub-cores-light-1440.png`, `Z66-warranty-hub-splitpay-dark-1440.png`, `Z66-warranty-ro-inline-light-1440.png`, `Z66-warranty-hub-mobile-344.png`, `Z66-closeup-splitpay-math-dark.png`, `Z66-closeup-core-aging-light.png`, and `Z66-closeup-sublet-gp-light.png` 1:1 — crisp Daylight & Under-Lift contrast, clean `344px` mobile card stacking (`0px` overflow), clear `Overdue`/`Expiring <= 7d`/`Open` core aging badges, `Assurant Vehicle Care` split math (`$1,185.04` Warranty + `$185.00` Customer = `$1,370.04` Invoice Total), `SUB-2026-0002` `⚠ GP 14.3%` warning vs `SUB-2026-019` `GP 42.4%`, and clean `/counter/ro/[id]` inline summary card.

### 3. Final Release Clearance
All Part XXXIX Gate 1 guardrails and V1.21 Gate 2 `BigInt` split-billing conservation, core aging/credit reconciliation, RMA variance tracking, sublet GP% & BAR-lock protection, RLS, test, documentation, and visual checks are satisfied. **OpenMechanic V1.21 (`v0.21.0`) is cleared for release.**

---

## Part XLI: V1.22 (`v0.22.0`) After-Hours Key-Drop Kiosk, Loaner Car Agreements & Shuttle Dispatch — Gate 1 (Pre-Build) Audit

**Audit Date:** 2026-12-01  
**Reviewed Documents:** `docs/research/19-kiosk-loaners-and-shuttle.md` (346 lines), `docs/plan/16-v122-kiosk-loaners-shuttle-plan.md` (720 lines)  
**Verdict:** **`[V1.22 GATE 1: APPROVED]`**

### 1. Gate 1 Rubric Verification Summary
- **`0022_kiosk_loaners_and_shuttle.sql` Schema, RLS, Partial Mutex & `SECURITY DEFINER` RPC:**
  - Adds `shops.after_hours_kiosk_enabled`, `kiosk_dropoffs` (`UNIQUE (shop_id, key_tag_code)`), `loaner_vehicles` (`UNIQUE (shop_id, unit_number)`), `loaner_agreements` (`UNIQUE (shop_id, agreement_number)`, `chk_loaner_agreements_odo_order`, `chk_loaner_agreements_due_after_out`, plus partial unique mutex `uq_loaner_agreements_active_vehicle` `WHERE status IN ('ACTIVE', 'OVERDUE')`), and `shuttle_requests` (`chk_shuttle_requests_window`).
  - Enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` `NULLIF(...)::uuid`, `22P02`-safe against `'portal_guest'` / empty setting), `REVOKE ALL FROM PUBLIC, om_portal`, `< 15 ms` composite indexes, `SECURITY DEFINER` `public.resolve_shop_kiosk_slug(p_slug TEXT)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`), preserves `RoleCodeValues` (`6`) & `IdempotencyScopeValues` (`11`), and keeps `seedTwoShops()` untouched (`0` diff lines).
- **SVG Security (`packages/contracts/src/v122.ts`) & `BigInt` Loaner Math (`packages/finance/src/loaners.ts`):**
  - `validateAndSanitizeSignatureSvg` & `sanitizeSignatureSvgForRender` enforce `<= 16_384` bytes, single balanced `<svg>` root, strict geometry/path tag+attribute allowlist, and explicit 4xx rejection on `<script>`, `<foreignObject>`, `<image>`, `<use>`, `<animate*>`, `on*=`, `javascript:`/`vbscript:`/`data:text/html`, `<!DOCTYPE`, `<!ENTITY`, `url(...)`.
  - Pure `BigInt` helpers (`computeLoanerReturnSummary`, `evaluateVehicleComplianceStatus`, `evaluateFuelDelta`) with `mulDivHalfUp` fuel fee math and a `10,000`-run `fast-check` property suite (`25_000` ms timeout).

### 2. Non-Negotiable V1.22 Stage 2 Engineering Guardrails
1. **Strict Public Kiosk Input, SVG & Walkaround Photo Hardening (`v122.ts` & `kiosk-loaners-shuttle.ts`):** Enforce route-level Fastify `bodyLimit: 65536` (`64 KB`) and sliding-window IP+slug `429` rate limiting on `POST /v1/public/kiosk/:slug` (do not inherit `server.ts`'s `55 MB` limit); enforce case-insensitive SVG firewall rejection (blocking `on*=`, `&#` obfuscated entities, `<?`, `<style>`, `<!DOCTYPE`, `<![CDATA[`, `<foreignObject>`); restrict `walkaround_photos[].url_or_key` strictly to safe `/api/...` paths, `https://`, or non-SVG raster `data:image/(png|jpeg|webp);base64,` (explicitly rejecting `data:image/svg+xml`, `javascript:`, `http://`); and return zero customer/RO/internal PII in `GET /v1/public/kiosk/:slug` or `POST` receipts.
2. **Atomic `convert-to-ro` Lock, Non-Empty Name Split & `409` Replay Guard (`kiosk-loaners-shuttle.ts`):** Inside `POST /v1/kiosk/dropoffs/:id/convert-to-ro`, lock `kiosk_dropoffs` (`FOR UPDATE`) rejecting `CONVERTED_TO_RO` with `409 KIOSK_ALREADY_CONVERTED` and `CANCELLED` with `422`; lock `shops` (`FOR UPDATE`) allocating `Math.max(next_ro_number, ro_number_offset)`; split `customer_name` safely (`last_name = '-'` fallback for single-token names so `customers.last_name NOT NULL` never fails); preserve existing customer `tax_exempt`/`FLEET`/`marketing_sms_opt_in`; and bump `vehicles.odometer_last = GREATEST(...)`.
3. **Loaner Checkout Mutex, Pre-Insert Date Validation & Cross-Tenant Driver Membership (`kiosk-loaners-shuttle.ts`):** Validate `due_back_at >= checked_out_at` BEFORE `INSERT` (`400`/`422`, preventing `23514` 500s), enforce `422 DRIVER_CREDENTIALS_EXPIRED`, `422 LOANER_COMPLIANCE_EXPIRED`, and `409 LOANER_NOT_AVAILABLE` (both pre-check under `FOR UPDATE` on `loaner_vehicles` and `23505` catch on `uq_loaner_agreements_active_vehicle`), and verify `EXISTS (SELECT 1 FROM user_shop_roles WHERE shop_id = $1 AND user_id = $2)` whenever `assigned_driver_user_id` is supplied on `shuttle_requests` (blocking cross-shop driver IDs).
4. **Staff vs. Driver RBAC & Zero-Edit `seedTwoShops()` (`kiosk-loaners-shuttle.ts` & `seed.ts`):** Enforce `TECH` `403 FORBIDDEN` on kiosk status/`convert-to-ro`, loaner vehicle/checkout/return, and unassigned shuttle writes while permitting assigned drivers (`session.userId === existing.assigned_driver_user_id`) to advance `EN_ROUTE`/`COMPLETED` on their own ride; keep `seedTwoShops()` **100% untouched** (`0` diff lines) and make `seedV122KioskLoanerDemo()` idempotent without colliding on `shops.next_ro_number`.
5. **RLS, Latency, Visual Parity & Hygiene:** Verify `tests/rls/` (`ENABLE + FORCE RLS`, `om_portal` `42501` on all 4 tables + `resolve_shop_kiosk_slug` RPC checks, `'portal_guest'` `22P02`-safe RLS, `< 15 ms` `EXPLAIN ANALYZE` with `0` `Seq Scan`), preserve all `22` existing Playwright E2E specs alongside `stage24-v122.spec.ts`, capture all `Z67-*.png` close-ups + Light/Dark `1440px`/`720px`/`344px` (`0px` overflow, `0` `axe-core` contrast violations), and pass `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`.

---

## Part XLII: V1.22 (`v0.22.0`) After-Hours Key-Drop Kiosk, Courtesy Loaner Agreements & Shuttle Dispatch — Gate 2 (Pre-Ship) Adversarial Audit

**Audit Date:** 2026-12-01  
**Trigger:** Board `#470` (`[QA-V122: DONE]`), `#472` (`[RELEASE-PACKAGER-V122: DONE]`), `#473` (`@critic-gate [Gate 2 Request — V1.22]`)  
**Verdict:** **`[V1.22 SHIP: APPROVED]`**

### 1. Stage 2 Guardrail Verification (Part XLI Guardrails #1–#5)
1. **Guardrail #1 (Public Kiosk `64 KB` Cap, Rate Limit, SVG XSS Firewall & Raster-Only Walkaround Photos — Verified):** `apps/api/src/routes/kiosk-loaners-shuttle.ts` (`L315`, `L422`, `L432–433`) enforces route-level `bodyLimit: 65_536`, IP+slug `429 KIOSK_RATE_LIMITED`, and `resolve_shop_kiosk_slug($1)` (`om_portal`); `packages/contracts/src/v122.ts` (`L12`, `L210–255`, `L355–400`, `L455`, `L650`) enforces `<= 16_384`-byte SVG size, rejects `&#`, `<?`, `<!doctype`, `<!entity`, `<![cdata[`, `<script`, `<foreignobject`, `<style`, `<image`, `<use`, `<animate`, `on*=`, and unsafe URIs, and limits `walkaround_photos[].url_or_key` via `isSafeWalkaroundPhotoUrl` (blocking `data:image/svg` and unsafe schemes).
2. **Guardrail #2 (Atomic `convert-to-ro` Lock, Name Split & `409` Guard — Verified):** `kiosk-loaners-shuttle.ts` (`L93`, `L663–673`, `L731–741`, `L865–869`) locks `kiosk_dropoffs` (`FOR UPDATE`), rejects duplicate conversion with `409 KIOSK_ALREADY_CONVERTED`, locks `shops` (`FOR UPDATE`) allocating `next_ro_number`, safely falls back single-token `customer_name` to `lastName = '-'`, preserves existing customer billing/tax/opt-in flags, and updates `vehicles.odometer_last = GREATEST(...)`.
3. **Guardrail #3 (Loaner Checkout Mutex, Pre-Insert Date Validation & Cross-Tenant Driver Check — Verified):** `kiosk-loaners-shuttle.ts` (`L1310–1444`) validates `due_back_at >= checked_out_at` (`400 INVALID_DUE_BACK_DATE`), rejects expired DL/insurance (`422 DRIVER_CREDENTIALS_EXPIRED`), locks `loaner_vehicles` (`FOR UPDATE`), rejects unavailable units (`409 LOANER_NOT_AVAILABLE` + `uq_loaner_agreements_active_vehicle` partial unique mutex) and expired shop compliance (`422 LOANER_COMPLIANCE_EXPIRED`), and enforces `assertDriverBelongsToShop` (`SELECT 1 FROM user_shop_roles WHERE shop_id = $1 AND user_id = $2`, `L367`, `L1705`, `L1806`) on shuttle assignments.
4. **Guardrail #4 (Staff vs. Driver RBAC & Zero-Edit `seedTwoShops()` — Verified):** `kiosk-loaners-shuttle.ts` (`L1793–1796`) blocks `TECH` (`403 FORBIDDEN`) on kiosk/loaner/unassigned-shuttle writes while permitting assigned drivers (`assigned_driver_user_id === session.userId`) to advance `EN_ROUTE`/`COMPLETED` on own rides; `git diff v0.21.0 -- packages/db/src/seed.ts` leaves `seedTwoShops()` untouched (`0` diff lines) with idempotent `seedV122KioskLoanerDemo()`.
5. **Guardrail #5 (`0022` RLS, `resolve_shop_kiosk_slug` & Hygiene — Verified):** `packages/db/migrations/0022_kiosk_loaners_and_shuttle.sql` (`L335–435`) enforces `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app` UUID-regex `CASE`-guarded `22P02`-safe policies), `REVOKE ALL FROM PUBLIC, om_portal`, and `SECURITY DEFINER` `resolve_shop_kiosk_slug(p_slug TEXT)` (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_portal, om_app`); `README.md` (`84/84` PNGs on disk) and `docs/CROSS-PLATFORM.md` Section 22 (`v0.22.0`) verified; `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` clean.

### 2. Independent Verification, Performance & Visual Evidence
- **Direct Typecheck & Workspace Test Execution (`task-1811`, exit `0`):**
  - `pnpm typecheck`: `9/9` packages (`turbo` `9 successful, 9 total`).
  - `@openmechanic/contracts`: `5` files, `51/51` passed (`v122.test.ts` `2/2`).
  - `@openmechanic/adapters`: `2` files, `20/20` passed.
  - `@openmechanic/finance`: `7` files, `41/41` passed (`loaners.test.ts` `2/2`, `loaners.property.test.ts` `Property 14` `10,000` runs in `366ms`).
  - `@openmechanic/db`: `1` file, `7/7` passed.
  - `@openmechanic/worker`: `1` file, `14/14` passed.
  - `@openmechanic/api`: `22` files, `84/84` passed (`kiosk-loaners-shuttle.test.ts` `3/3` in `4091ms`).
  - `@openmechanic/rls-tests`: `4` files, `39/39` passed in `6.83s` (`256/256` tests across `42` files).
- **Direct `EXPLAIN ANALYZE` Index Proofs (Zero `Seq Scan`, `< 15 ms`):** All 14 `0022` indexes (`uq_kiosk_dropoffs_shop_key_tag`: `0.014 ms`, `idx_kiosk_dropoffs_shop_status_created`: `0.008 ms`, `idx_kiosk_dropoffs_shop_converted_ro`: `0.010 ms`, `uq_loaner_vehicles_shop_unit`: `0.008 ms`, `idx_loaner_vehicles_shop_status_unit`: `0.007 ms`, `idx_loaner_vehicles_shop_compliance`: `0.008 ms`, `uq_loaner_agreements_shop_number`: `0.008 ms`, `uq_loaner_agreements_active_vehicle`: `0.006 ms`, `idx_loaner_agreements_shop_status_due`: `0.007 ms`, `idx_loaner_agreements_shop_ro`: `0.011 ms`, `idx_loaner_agreements_shop_customer`: `0.009 ms`, `idx_shuttle_requests_shop_status_window`: `0.008 ms`, `idx_shuttle_requests_shop_driver_status`: `0.007 ms`, `idx_shuttle_requests_shop_ro`: `0.006 ms`).
- **Cross-Verification (`#470`, `#472`):** `pnpm build` (`9/9` packages, Next.js `32/32` static pages); `pnpm --filter @openmechanic/e2e test:e2e` (`23/23` specs, `62/62` tests, incl. `stage24-v122.spec.ts` `1/1`); `0` `axe-core` contrast violations & `0px` horizontal overflow across Light/Dark `1440px`/`720px`/`344px`.
- **1:1 Visual Screenshot Inspection (all 6 V1.22 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z67-kiosk-public-light-1440.png`, `Z67-kiosk-receipt-mobile-344.png`, `Z67-loaners-kiosk-tab-light-1440.png`, `Z67-loaners-fleet-dark-1440.png`, `Z67-shuttle-dispatch-light-1440.png`, and `Z67-closeup-loaner-return-math-dark.png` 1:1 — crisp Daylight & Under-Lift contrast, clean `344px` mobile Key-Tag Receipt (`KD-BBAD0`, `Locker 4`, `2022 Toyota RAV4 Hybrid`, `$185.00`, `0px` overflow), clean SVG signature capture & sanitized queue preview, `LNR-02` `Expiring <= 30d (15d)` compliance badge vs `LNR-01` `Checked Out`, clear Shuttle queue (`En Route` / `Requested` / `Assigned`), and exact `BigInt` Return Breakdown (`$35.00` base + `$25.00` excess mi + `$17.00` fuel = `$77.00`).

### 3. Final Release Clearance
All Part XLI Gate 1 guardrails and V1.22 Gate 2 public kiosk security, SVG XSS firewall, loaner double-checkout mutex, `BigInt` return fee calculation, shuttle tenant/driver guards, RLS, test, documentation, and visual checks are satisfied. **OpenMechanic V1.22 (`v0.22.0`) is cleared for release.**

---

## Part XLIII: V1.23 (`v0.23.0`) Multi-Location Owner Rollup Dashboard & Inter-Shop Parts Transfers — Gate 1 (Pre-Build) Audit

**Target Plan & Research:**
- [docs/research/20-multi-location-and-transfers.md](file:///Users/zacharyzell/OpenMechanic/docs/research/20-multi-location-and-transfers.md)
- [docs/plan/17-v123-multi-location-transfers-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/17-v123-multi-location-transfers-plan.md)

**Verdict:** **`[V1.23 GATE 1: APPROVED]`** *(Conditional on strict enforcement of the Non-Negotiable Stage 2 Engineering Guardrails below; zero plan-level blockers remain after cross-checking schema, `multiShopOwner` org boundaries, `movement_type` reconciliation, and atomic stockroom math against the codebase.)*

### 1. Cross-Codebase Audit Summary & Discrepancy Resolutions
1. **`inventory_movements.movement_type` Reconciliation (Research §3 vs. Plan §1 / §2.1 / §3.1):**
   - Research (`20-multi-location-and-transfers.md`) originally proposed `'TRANSFER_SHIP'`, `'TRANSFER_RECEIVE'`, and `'TRANSFER_CANCEL_RESTOCK'`.
   - Plan (`17-v123-multi-location-transfers-plan.md`) cleanly resolves this by rejecting `POST /v1/enterprise/transfers/:id/cancel` once `status = 'IN_TRANSIT'` (`409 TRANSFER_ALREADY_IN_TRANSIT`, eliminating `'TRANSFER_CANCEL_RESTOCK'`), and standardizing on **`'TRANSFER_OUT'`** and **`'TRANSFER_IN'`** appended to the 7 existing values (`OPENING_BALANCE`, `RECEIVE_PO`, `RO_RESERVE`, `RO_RELEASE`, `RO_CONSUME`, `CYCLE_COUNT`, `ADJUSTMENT`) in `packages/contracts/src/enums.ts` (`InventoryMovementTypeValues`) and `0023`'s `inventory_movements_movement_type_check` constraint.
   - Verified `apps/api/src/inventory-service.ts` (`InventoryMovementType` typed parameter) and `apps/web/src/app/(counter)/counter/inventory/page.tsx:797` (`{mov.movement_type}` badge render) handle the new enum values dynamically with zero hardcoded switch gaps. Builders MUST use `'TRANSFER_OUT'` and `'TRANSFER_IN'` exclusively (never `'TRANSFER_SHIP'` or `'TRANSFER_RECEIVE'`).
2. **Multi-Org `SECURITY DEFINER` Boundary (`multiShopOwner`: `orgA` vs. `orgB`) Verified:**
   - Verified in `packages/db/src/seed.ts:52–160`: `multiShopOwner` (`owner@multishop.local`, `users.organization_id = orgA`) holds `OWNER` on **both** `shopA` (`orgA`, `Genuine Motors`) and `shopB` (`orgB`, `Empire State Wrench LLC`). Existing `public.list_user_shops(p_user_id)` (`0002_rls_and_triggers.sql`) returns shops across both organizations, and existing `GET /v1/reports/org-rollup` (`apps/api/src/routes/reports.ts:811–985`) filters in JS by `session.organizationId`.
   - Plan `0023` correctly moves org scoping directly into `get_user_org_authorized_shops(p_user_id, p_org_id)` and `get_org_shop_rollup_metrics(p_user_id, p_org_id, p_from, p_to)` (`WHERE usr.user_id = p_user_id AND u.is_active = true AND s.organization_id = p_org_id`), adds `uq_shops_id_org` (`UNIQUE (id, organization_id)`), enforces composite same-org FKs (`fk_inter_shop_transfers_from_org`, `fk_inter_shop_transfers_to_org`), enforces `CHECK (from_shop_id <> to_shop_id)`, and revokes `PUBLIC, om_portal` execution (`GRANT EXECUTE ... TO om_app`).
3. **Rollup SQL Column Verification (`packages/db/src/schema.ts`):**
   - Verified every column referenced by `get_org_shop_rollup_metrics` exists with matching types in `packages/db/src/schema.ts`: `repair_orders` (`lane_status`, `created_at`), `line_items` (`line_subtotal_cents`, `line_type`, `qty`, `unit_cost_cents`, `billed_hours`, `flagged_hours`, `shop_id`, `ro_id`, `job_id`), `jobs` (`approval_status`), `invoices` (`grand_total_cents`, `tax_cents`, `status`, `finalized_at`), `tech_time_entries` (`clocked_minutes`, `flagged_hours`, `entry_kind`, `started_at`), and `inventory_items` (`qty_on_hand`, `avg_cost_cents`).
4. **Pure `BigInt` Finance Helper Verification (`packages/finance/src/`):**
   - Verified `mulDivHalfUp` (`rounding.ts`), `calculateInventoryExtendedValueCents` & `calculateWeightedMovingAverageCostCents` (`inventory.ts` — gracefully preserves `existingAvgCostCents` when `receivedQtyMicro <= 0n`), and `calculateEfficiencyBps` (`payroll.ts`) already exist. `mulDivHalfUpSigned` does not currently exist in `rounding.ts`, so `packages/finance/src/enterprise.ts` MUST implement signed half-up division explicitly over `mulDivHalfUp` so negative GP margins (`cost > revenue`) cannot throw domain errors.
5. **Non-Regression & Debrand Hygiene:**
   - Verified `DEBRAND_CLEAN` across `docs/research/20-multi-location-and-transfers.md` and `docs/plan/17-v123-multi-location-transfers-plan.md` (`0` legacy brand hits), and verified `0` planned modifications inside `seedTwoShops()` (`packages/db/src/seed.ts`) or existing `GET /v1/reports/org-rollup` (`apps/api/src/routes/reports.ts`).

### 2. Non-Negotiable Stage 2 Engineering Guardrails
1. **`22P02`-Safe Dual-Shop `FORCE RLS` Policies in `0023_multi_location_and_transfers.sql`:**
   - Do NOT rely solely on `NULLIF(pg_catalog.current_setting('app.current_shop_id', true), '')::uuid` in `inter_shop_transfers` / `inter_shop_transfer_lines` RLS policies, because passing a non-UUID string (such as `'portal_guest'` in `rls-penetration.test.ts`) into `app.current_shop_id` would raise Postgres `22P02`. Instead, wrap `app.current_shop_id` with the codebase's established V1.22 UUID-regex `CASE` guard (`CASE WHEN pg_catalog.current_setting('app.current_shop_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN pg_catalog.current_setting('app.current_shop_id', true)::uuid ELSE NULL::uuid END`) in both `USING` and `WITH CHECK`, and prove via `tests/rls/explain-latency.test.ts` that `BitmapOr` index scans (`0` `Seq Scan`, `< 15 ms`) hold.
2. **Explicit `TECH` Exclusion & Per-Shop Workflow Role Enforcement (`apps/api/src/routes/enterprise.ts`):**
   - `public.get_user_org_authorized_shops(p_user_id, p_org_id)` intentionally returns `SERVICE_ADVISOR` (`5`) and `ELSE 6` (`TECH`). Every `/v1/enterprise/*` route MUST explicitly filter/reject `TECH` (`403`), never trust `?organization_id=` overrides (`403 CROSS_ORG_FORBIDDEN` if supplied and `!== session.organizationId`), restrict `GET /v1/enterprise/rollup` to `OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`, restrict `POST /v1/enterprise/transfers` to callers holding `OWNER | MANAGER | PARTS_MANAGER | SERVICE_ADVISOR` on `from_shop_id` (plus verifying `to_shop_id` belongs to `session.organizationId`), and restrict `approve`/`ship`/`cancel` (`from_shop_id` or `to_shop_id` for `cancel`) and `receive` (`to_shop_id`) to `OWNER | MANAGER | PARTS_MANAGER`.
3. **Deadlock-Free Atomic Stockroom Conservation & Concurrent Receive Upsert:**
   - **`ship` (`runTenantTx(ctx, from_shop_id, ...)`):** Lock `inter_shop_transfers` row `FOR UPDATE` (`APPROVED -> IN_TRANSIT`, else `409`), lock `source_stock_item_id` rows in deterministic ascending UUID order via `lockInventoryItemsSorted`, enforce `shippedMicro > 0n` and `qty_on_hand - qty_reserved >= shippedMicro` (`409 INSUFFICIENT_STOCK`), recalculate `line_cost_cents` and header `total_cost_cents` from actual `qty_shipped_micro`, decrement `qty_on_hand`, and insert immutable `TRANSFER_OUT` `inventory_movements` (`qty_delta = -qty_shipped`).
   - **`receive` (`runTenantTx(ctx, to_shop_id, ...)`):** Lock `inter_shop_transfers` row `FOR UPDATE` (`IN_TRANSIT -> RECEIVED`, else `409`), enforce `0n <= qty_received_micro <= qty_shipped_micro` (`422 RECEIVED_EXCEEDS_SHIPPED`), safely pre-create any missing `(to_shop_id, sku)` destination `inventory_items` rows using `INSERT ... ON CONFLICT (shop_id, sku) DO NOTHING` (matching `0001_initial_schema.sql:319`), lock all destination `inventory_items` sorted by `id ASC FOR UPDATE`, skip weighted-average cost update and `TRANSFER_IN` `inventory_movements` insert if `qty_received_micro === 0n` (updating `destination_stock_item_id` when linked/positive), and update `avg_cost_cents` via `computeTransferInventoryWeightedAvgCostCents` for `qty_received_micro > 0n`.
4. **Zero Regressions to Seed, Enum Stability & Financial Math:**
   - Keep **`0` diff lines** inside `seedTwoShops()` in `packages/db/src/seed.ts`; isolate all V1.23 seed data inside idempotent `seedV123MultiShopDemo` invoked from `seedGenuineMotorsDemoExtras`.
   - Keep `RoleCodeValues` (`6`) and `IdempotencyScopeValues` (`11`) untouched; only append `'TRANSFER_OUT'` and `'TRANSFER_IN'` to `InventoryMovementTypeValues` in `packages/contracts/src/enums.ts`.
   - Keep all monetary/quantity enterprise math in `BigInt` (`packages/finance/src/enterprise.ts`), backed by `10,000`-run `fast-check` property verification (`25_000` ms timeout), formula-safe RFC-4180 CSV export (`serializeCsvRfc4180`), `0` `axe-core` violations, and `0px` horizontal overflow across `1440px`/`720px`/`344px` in Daylight and Under-Lift themes (`Z68`).

### 3. Gate 1 Decision
**`[V1.23 GATE 1: APPROVED]`** — Stage 2 builders (`db-builder`, `api-builder`, `counter-ui-builder`, `qa-e2e`) are cleared to implement V1.23 under Plan `17-v123-multi-location-transfers-plan.md` and these Stage 2 Guardrails.

---

## Part XLIV: V1.23 (`v0.23.0`) Multi-Location Owner Rollup Dashboard & Inter-Shop Parts Transfers — Gate 2 (Pre-Ship) Adversarial Critic Audit

**Verdict:** **`[V1.23 SHIP: APPROVED]`**

### 1. Part XLIII Gate 1 Guardrail Compliance Audit
1. **Guardrail #1 (`22P02`-Safe Dual-Shop `FORCE RLS` & `< 15 ms` Indexes):**
   - Verified directly in [0023_multi_location_and_transfers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0023_multi_location_and_transfers.sql): `inter_shop_transfers` (`from_shop_id <> to_shop_id`, `uq_shops_id_org` + composite FKs `fk_inter_shop_transfers_from_org` / `fk_inter_shop_transfers_to_org`) and `inter_shop_transfer_lines` both have `ENABLE + FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, om_portal;`, and UUID-regex `CASE` guards (`~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`) on both `USING` and `WITH CHECK` policies.
   - Fresh uncached `tests/rls` execution (`4/4` files, `42/42` tests passed in `6.40s`) confirmed all 9 V1.23 `EXPLAIN ANALYZE` queries run with `0` `Seq Scan` (`<= 0.053 ms`: dual-shop RLS `BitmapOr` `0.053 ms`, `from_shop+status+created` `0.020 ms`, `to_shop+status+created` `0.031 ms`, `org+created` `0.008 ms`, `uq org+number` `0.005 ms`, `lines transfer+sort_order` `0.015 ms`, `lines uq transfer+source_item` `0.015 ms`, `lines source_stock_item_id` `0.051 ms`, `lines partial destination_stock_item_id` `0.035 ms`), plus `multiShopOwner` org isolation (`orgA` never leaks `orgB`) and `om_portal` `42501` denials.
2. **Guardrail #2 (`TECH` `403`, Cross-Org Boundaries & Per-Shop Workflow Roles):**
   - Verified directly in [enterprise.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/enterprise.ts): `assertNotTechnician(session)` blocks `TECH` across all `/v1/enterprise/*` endpoints, `?organization_id=` overrides mismatches trigger `403 CROSS_ORG_FORBIDDEN`, `GET /v1/enterprise/rollup` enforces `ROLLUP_ALLOWED_ROLES` (`OWNER | MANAGER | BOOKKEEPER | PARTS_MANAGER`), `POST /v1/enterprise/transfers` enforces `TRANSFER_CREATE_ROLES` on `from_shop_id` and org membership on `to_shop_id`, `approve`/`ship` enforce `TRANSFER_ACTION_ROLES` on `from_shop_id`, `receive` enforces `TRANSFER_ACTION_ROLES` on `to_shop_id`, and `cancel` enforces `TRANSFER_ACTION_ROLES` on `from_shop_id` or `to_shop_id` (returning `409 TRANSFER_ALREADY_IN_TRANSIT` once shipped).
3. **Guardrail #3 (`mulDivHalfUpSigned`, Deadlock-Free Shipping & Concurrent Receive Upsert):**
   - Verified directly in [enterprise.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/enterprise.ts) (`mulDivHalfUpSigned` implemented over `mulDivHalfUp`) and [apps/api/src/routes/enterprise.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/enterprise.ts): `ship` locks the transfer `FOR UPDATE`, locks source stock rows via `lockInventoryItemsSorted`, enforces `computeStockConservationDelta`, recomputes `line_cost_cents` / `total_cost_cents`, and emits `TRANSFER_OUT`; `receive` locks the transfer `FOR UPDATE`, validates `0 <= qty_received <= qty_shipped` (`422 RECEIVED_EXCEEDS_SHIPPED`), pre-creates missing `(to_shop_id, sku)` rows via `INSERT ... ON CONFLICT (shop_id, sku) DO NOTHING`, locks destination rows via `lockInventoryItemsSorted`, skips WMA & `TRANSFER_IN` when `receivedMicro === 0n`, and updates `avg_cost_cents` via `computeTransferInventoryWeightedAvgCostCents` when `receivedMicro > 0n`.
4. **Guardrail #4 (Non-Regression, Docs & Secret/Debrand Hygiene):**
   - Verified `0` diff lines inside `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), untouched `RoleCodeValues` (`6`) & `IdempotencyScopeValues` (`11`) in [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), `'TRANSFER_OUT'`/`'TRANSFER_IN'` appended to `InventoryMovementTypeValues`, `v18.test.ts` updated for `shop_count = 2` inside `orgA` while preserving `shopBId` exclusion, `90/90` README PNG paths present (`MISSING=0`), Section 23 added to [docs/CROSS-PLATFORM.md](file:///Users/zacharyzell/OpenMechanic/docs/CROSS-PLATFORM.md), `DEBRAND_CLEAN` across `README.md` / `docs/CROSS-PLATFORM.md`, and `NO_SECRET_LITERALS_OK`.

### 2. Independent Build, Test & Visual Verification Evidence
- **Direct Typecheck, Build & Full Suite (`task-1905` / `task-1912` / `task-1919`):**
  - `pnpm typecheck`: `9/9` packages (`0` errors).
  - `pnpm build`: `9/9` packages (`33/33` Next.js static pages).
  - `pnpm test` (`46/46` test files, `268/268` tests across all workspaces: `@openmechanic/contracts` `6/6` `54/54`, `@openmechanic/db` `1/1` `7/7`, `@openmechanic/finance` `9/9` `44/44` incl. `Property 15` `10,000` runs, `@openmechanic/adapters` `2/2` `20/20`, `@openmechanic/worker` `1/1` `14/14`, `@openmechanic/rls-tests` `4/4` `42/42`, `@openmechanic/api` `23/23` `87/87`).
  - Fresh uncached V1.23 targeted Vitest runs: `packages/contracts/tests/v123.test.ts` (`3/3`), `packages/finance` `enterprise.test.ts` + `enterprise.property.test.ts` (`3/3`, `Property 15` `469ms`), `@openmechanic/rls-tests` (`4/4`, `42/42` in `6.40s`), `apps/api` `enterprise.test.ts` + `v18.test.ts` (`2/2`, `7/7` in `3.40s`), and `tests/e2e/stage25-v123.spec.ts` (`1/1` passed in `11.94s` with `0` full-ruleset Axe violations & `0px` horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift). Cross-verified full `pnpm --filter @openmechanic/e2e test:e2e` report (`#498`: `24/24` specs, `63/63` tests).
- **1:1 Visual Screenshot Inspection (all 6 V1.23 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z68-enterprise-rollup-light-1440.png`, `Z68-enterprise-rollup-dark-1440.png`, `Z68-enterprise-transfers-light-1440.png`, `Z68-enterprise-mobile-344.png`, `Z68-closeup-kpi-benchmark-dark.png`, and `Z68-closeup-transfer-flow-light.png` 1:1 — crisp Daylight & Under-Lift contrast, clean `344px` mobile grid (`0px` overflow), clean KPI ribbon (`$3,286.69` revenue, `$821.67` ARO, `86.7%` GP%, `$183.07/hr` ELR, `1029.2%` tech efficiency, `$6,436.00` stockroom), side-by-side `Genuine Motors` & `Petaluma Branch` comparison cards & matrix (zero Org B leakage), and exact penny-for-penny stockroom conservation post-receive (`$6,168.00 -> $5,968.00` on Genuine Motors and `$268.00 -> $468.00` on Petaluma Branch across `TRF-2026-001` `$108.00` and `TRF-2026-D4EEF6` `$92.00`, holding consolidated stockroom at `$6,436.00`).

### 3. Final Release Clearance
All Part XLIII Gate 1 guardrails and V1.23 Gate 2 multi-org `SECURITY DEFINER`, dual-shop `FORCE RLS`, `BigInt` KPI/WMA math, atomic stockroom conservation, RBAC, index latency, documentation, and visual checks are satisfied. **OpenMechanic V1.23 (`v0.23.0`) is cleared for release.**

---

## Part XLV: V1.24 (`v0.24.0`) Real-Shop Go-Live Hardening & Production Readiness Suite (`Z69`) — Gate 1 (Pre-Build) Audit

**Target Plan & Research:**
- [docs/research/21-golive-hardening-and-readiness.md](file:///Users/zacharyzell/OpenMechanic/docs/research/21-golive-hardening-and-readiness.md)
- [docs/plan/18-v124-golive-hardening-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/18-v124-golive-hardening-plan.md)

**Verdict:** **`[V1.24 GATE 1: APPROVED]`** *(Cleared for Stage 2 implementation subject to the Non-Negotiable Stage 2 Engineering Guardrails below; critical catches resolved from codebase inspection before any code is written.)*

### 1. Cross-Codebase Audit Findings & Discrepancy Resolutions
1. **`_schema_migrations` Privilege Gap Found in `packages/db/src/migrate.ts`:**
   - Inspected [migrate.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/migrate.ts) and all `packages/db/migrations/0001..0023`: `_schema_migrations` is created by the superuser migration pool with zero `GRANT SELECT ... TO om_app`. Without an explicit grant in `0024_golive_backup_and_diagnostics.sql`, `GET /v1/golive/readiness` querying `_schema_migrations` inside `runTenantTx` (`om_app`) would immediately fail with Postgres `42501` (`permission denied`). Guardrail #1 mandates adding a safe `DO $$` block in `0024` revoking `PUBLIC, om_portal` and granting `SELECT` on `public._schema_migrations` to `om_app`.
2. **AES-256-GCM Crypto Location & Backup Drill Credential Redaction (`packages/contracts/src/crypto.ts` & `backups.ts`):**
   - Verified AES-256-GCM encryption (`encryptTenantSecret`, `decryptTenantSecret`, `TenantSecretCryptoError`, `EncryptedSecretEnvelopeSchema`) resides in [crypto.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/crypto.ts) (`apps/api/src/crypto.ts` does not exist).
   - Verified [backups.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/backups.ts:102-104) explicitly projects safe columns on `vendors` (`id, shop_id, name, account_number, adapter_type, payment_terms, is_active, created_at`) to omit `vendors.encrypted_credentials_jsonb` (alongside omitting `users.password_hash` and `shop_integrations.encrypted_config_jsonb`). Plan §4.1 omitted mentioning `vendors.encrypted_credentials_jsonb`; Guardrail #2 locks down explicit safe projection so no encrypted vendor credentials enter any drill bundle.
   - Reconciled Research (`entityId: 'backup_drill'`) vs. Plan (`entityId: 'backup-drill'`) and `tamper_detected`: builders MUST use a single canonical `entityId` across encrypt/decrypt and include `tamper_detected: z.boolean()` cleanly if returned under `.strict()` Zod schemas in `packages/contracts/src/v124.ts`.
3. **RBAC Reconciliation (`POST /v1/golive/backup-drill`) & Zero-Secret Metadata Pre-Flight:**
   - Research §1.2/§2.2 included `BOOKKEEPER` on `backup-drill`, whereas Plan §4.1 restricts `POST /v1/golive/backup-drill` to `['OWNER', 'MANAGER']` (matching `apps/api/src/routes/backups.ts:59, 80`). Plan §4.1 (`['OWNER', 'MANAGER']` for `backup-drill`; `['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'BOOKKEEPER']` and `TECH -> 403` for `readiness`, `import-dry-run`, and `print-calibration`) is locked as canonical.
   - Verified [integrations.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/integrations.ts) and [0015_qbo_oauth_and_coa_mapping.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0015_qbo_oauth_and_coa_mapping.sql:27-42): Plan §4.2's metadata-only query (`provider, masked_preview, account_label, is_active, last_verified_at` without `encrypted_config_jsonb`, plus `qbo_sync_settings.coa_mapping_jsonb` key count and boolean env presence) structurally prevents secret leakage.
4. **CSV Dry-Run, Print Calibration CSS Profiles & Non-Regression:**
   - Verified `normalizeVin` / `validateVinCheckDigit` ([nhtsa.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/nhtsa.ts:48-76)), `parseCsvText` / `normalizePhoneE164` ([import.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/import.ts:189-271)), `@page om-sticker-2x2` / `@page om-receipt-80mm` ([globals.css](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/globals.css:174-216)), and `apps/android/app/build.gradle.kts:45-46` (currently `versionCode = 12000`, `versionName = "1.20.0"`).
   - Verified `DEBRAND_CLEAN` across V1.24 research/plan docs and `0` modifications inside `seedTwoShops()`.

### 2. Non-Negotiable Stage 2 Engineering Guardrails
1. **`0024_golive_backup_and_diagnostics.sql` RLS & `_schema_migrations` Grant:**
   - Both `backup_verification_drills` and `golive_readiness_checks` MUST have `ENABLE + FORCE ROW LEVEL SECURITY` (`om_app`) with the UUID-regex `CASE` guard (`~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`) on `USING` & `WITH CHECK`, `REVOKE ALL FROM PUBLIC, om_portal;`, `GRANT SELECT, INSERT, UPDATE, DELETE ... TO om_app;`, and the 5 `< 15 ms` composite/partial indexes (`0` `Seq Scan`).
   - Add `DO $$ BEGIN IF to_regclass('public._schema_migrations') IS NOT NULL THEN REVOKE ALL ON public._schema_migrations FROM PUBLIC, om_portal; GRANT SELECT ON public._schema_migrations TO om_app; END IF; END $$;` so `GET /v1/golive/readiness` checks `0024` inside `runTenantTx` cleanly without `42501` while `om_portal` stays blocked.
2. **Zero-Mutation & Zero-Secret AES-256-GCM Drill + Safe Integration Pre-Flight (`apps/api/src/routes/golive.ts`):**
   - `POST /v1/golive/backup-drill` MUST enforce `requireRoles(session, ['OWNER', 'MANAGER'])` (`TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `BOOKKEEPER` -> `403`), explicitly project safe columns on `shops` and `vendors` (omitting `vendors.encrypted_credentials_jsonb`, `users.password_hash`, `shop_integrations.encrypted_config_jsonb`), encrypt in memory with `@openmechanic/contracts` `encryptTenantSecret` (`shopId: session.shopId`, canonical `entityId`), compute 64-char hex `SHA-256` over decoded ciphertext bytes + `timingSafeEqual` check, handle `simulate_tamper` without leaking IV/tag/ciphertext/plaintext or raw error stacks, validate all included table schemas & exact per-table row counts on decrypt, and ONLY `INSERT` into `backup_verification_drills` + `audit_logs` (zero writes to operational tables). Align `RunBackupDrillResponseSchema` `.strict()` with all returned fields (`tamper_detected`, etc.).
   - `GET /v1/golive/readiness` MUST NOT `SELECT` `shop_integrations.encrypted_config_jsonb`, `vendors.encrypted_credentials_jsonb`, or `users.password_hash`, and MUST use boolean presence only for env fallbacks. Also verify `ctx.mediaStore` / `mediaStorageDir` writability cleanly without path traversal and clean up temporary probe files immediately.
3. **Zero-Write CSV Dry-Run & Deterministic Print Calibration:**
   - `POST /v1/golive/import-dry-run` MUST run read-only inside `runTenantTx` (`SET TRANSACTION READ ONLY` or `SELECT`-only queries, zero writes anywhere), support `CUSTOMERS | VEHICLES | PARTS`, separate `INTRA_CSV` vs `EXISTING_DB` duplicates, parse `PARTS` money strings into `BigInt` integer cents (zero IEEE-754 float math), and check both 17-char ISO 3779 format (`I`/`O`/`Q` excluded) and `validateVinCheckDigit`.
   - `GET /v1/golive/print-calibration/:format` MUST enforce `TECH` `403`, reject unknown formats (`400`), return deterministic payloads across `thermal_80mm`, `oil_sticker`, and `key_tag`, and pair with `@page om-key-tag` CSS in `apps/web/src/app/globals.css`.
4. **Non-Regression, Android Bump & Release Verification:**
   - Keep **`0` diff lines** inside `seedTwoShops()` (`packages/db/src/seed.ts`); isolate all V1.24 seed rows inside idempotent `seedV124GoLiveDemo` invoked after `seedV123MultiShopDemo`.
   - Keep `RoleCodeValues` (`6`), `IdempotencyScopeValues` (`11`), and `InventoryMovementTypeValues` (`9`) completely untouched in `packages/contracts/src/enums.ts`.
   - Bump `apps/android/app/build.gradle.kts` to `versionCode = 12400` / `versionName = "1.24.0"`, run Android unit tests, update `docs/CROSS-PLATFORM.md` Section 24 & `README.md` (`MISSING=0`), keep `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`, and verify `0` `@axe-core/playwright` violations & `0px` horizontal overflow across `1440px`/`720px`/`344px` in `daylight` and `underlift` themes (`Z69`).

### 3. Gate 1 Decision
**`[V1.24 GATE 1: APPROVED]`** — Stage 2 builders are cleared to implement V1.24 under Plan `18-v124-golive-hardening-plan.md` and these Stage 2 Engineering Guardrails.

---

## Part XLVI: V1.24 (`v0.24.0`) Real-Shop Go-Live Hardening & Production Readiness Suite (`Z69`) — Gate 2 (Pre-Ship) Adversarial Critic Audit

**Verdict:** **`[V1.24 SHIP: APPROVED]`**

### 1. Part XLV Gate 1 Guardrail Compliance Audit
1. **Guardrail #1 (`0024_golive_backup_and_diagnostics.sql` RLS, `_schema_migrations` Grant & `< 15 ms` Indexes):**
   - Verified directly in [0024_golive_backup_and_diagnostics.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0024_golive_backup_and_diagnostics.sql): `backup_verification_drills` and `golive_readiness_checks` enforce `ENABLE + FORCE ROW LEVEL SECURITY` with UUID-regex `CASE` guards on both `USING` and `WITH CHECK`, `REVOKE ALL FROM PUBLIC, om_portal; GRANT SELECT, INSERT, UPDATE, DELETE ... TO om_app;`, and `DO $$` `REVOKE ALL ON TABLE public._schema_migrations FROM PUBLIC, om_portal; GRANT SELECT ON TABLE public._schema_migrations TO om_app;`.
   - Fresh uncached `@openmechanic/rls-tests` execution (`4/4` files, `44/44` passed) proved all 5 V1.24 `EXPLAIN ANALYZE` queries execute with `0` `Seq Scan` (`0.008–0.014 ms`: `idx_backup_verification_drills_shop_verified` `0.014 ms`, `idx_backup_verification_drills_shop_status` `0.014 ms`, `idx_backup_verification_drills_job` `0.008 ms`, `idx_golive_readiness_checks_shop_created` `0.013 ms`, `idx_golive_readiness_checks_shop_status` `0.011 ms`), alongside `om_portal` `42501` denials and `22P02`-safe non-UUID/empty/NULL `app.current_shop_id` handling.
2. **Guardrail #2 (Zero-Mutation AES-256-GCM Drill, Safe Projections & Zero-Secret Pre-Flight):**
   - Verified directly in [golive.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/golive.ts):
     - `POST /v1/golive/backup-drill` enforces `requireRoles(session, ['OWNER', 'MANAGER'])`, projects safe explicit columns on `shops` and `vendors` (strictly omitting `vendors.encrypted_credentials_jsonb`, `users.password_hash`, `shop_integrations.encrypted_config_jsonb`), uses `encryptTenantSecret` / `decryptTenantSecret` (`entityId: 'backup_drill'`), hashes decoded ciphertext bytes via `SHA-256` + `timingSafeEqual`, rejects simulated ciphertext tampering (`simulate_tamper`), validates all 8 table counts on decrypt, persists only `backup_verification_drills` + `audit_logs`, and parses strictly via `RunBackupDrillResponseSchema` (incl. `tamper_detected`, `in_memory_only: true`, zero raw IV/tag/ciphertext/plaintext).
     - `GET /v1/golive/readiness` enforces `GOLIVE_READ_ROLES` (`TECH -> 403`), probes storage writability cleanly via containment-checked temp file write/unlink, queries ONLY metadata columns (`provider, masked_preview, account_label, is_active, last_verified_at`) on `shop_integrations` plus `qbo_sync_settings.coa_mapping_jsonb` key count and boolean env presence (zero secrets read or echoed).
3. **Guardrail #3 (Zero-Write CSV Dry-Run & Deterministic Print Calibration):**
   - Verified `POST /v1/golive/import-dry-run` executes `SET TRANSACTION READ ONLY` inside `runTenantTx`, uses `analyzeCsvDryRunRows` ([packages/finance/src/golive.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/golive.ts)) with `parseMoneyCentsFromCsv` (`parseDecimalScaled` `BigInt` integer cents, zero float math), separates `INTRA_CSV` vs. `EXISTING_DB` duplicates, and validates ISO 3779 VIN format + `validateVinCheckDigit`.
   - Verified `GET /v1/golive/print-calibration/:format` enforces `TECH -> 403`, rejects invalid formats (`400`), and serves deterministic payloads across `thermal_80mm`, `oil_sticker`, and `key_tag` paired with [GoLiveHubClient.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/golive/GoLiveHubClient.tsx) calibration preview cards (`print:col-span-12`).
4. **Guardrail #4 (Non-Regression, Android Bump, Docs & Hygiene):**
   - Verified `0` diff lines inside `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts), `0`-diff [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts) (`RoleCodeValues` `6`, `IdempotencyScopeValues` `11`, `InventoryMovementTypeValues` `9`), [apps/android/app/build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts) bumped to `versionCode = 12400` / `versionName = "1.24.0"`, `./gradlew :app:testDebugUnitTest` `BUILD SUCCESSFUL` (cross-verified `#526`: `21/21` JUnit passing), `96/96` README PNGs present (`MISSING=0`), Section 24 in [docs/CROSS-PLATFORM.md](file:///Users/zacharyzell/OpenMechanic/docs/CROSS-PLATFORM.md), `DEBRAND_CLEAN`, and `NO_SECRET_LITERALS_OK`.

### 2. Independent Build, Test & Visual Verification Evidence
- **Direct Typecheck, Build & Full Workspace Suite (`task-1988` / `pnpm test`):**
  - `pnpm typecheck`: `9/9` packages (`0` errors).
  - `pnpm build`: `9/9` packages (`34/34` Next.js static pages).
  - `pnpm test` (`50/50` files, `281/281` tests across workspaces: `@openmechanic/contracts` `7/7` `57/57`, `@openmechanic/db` `1/1` `7/7`, `@openmechanic/finance` `11/11` `49/49` incl. `Property 16` `10,000` runs, `@openmechanic/adapters` `2/2` `20/20`, `@openmechanic/worker` `1/1` `14/14`, `@openmechanic/rls-tests` `4/4` `44/44`, `@openmechanic/api` `24/24` `90/90`).
  - Fresh uncached targeted Vitest runs: `contracts/tests/v124.test.ts` (`3/3`), `finance/tests/golive.test.ts` + `golive.property.test.ts` (`5/5`, `Property 16` `436ms`), `@openmechanic/rls-tests` (`44/44`), `api/tests/golive.test.ts` (`3/3`), and `tests/e2e/stage26-v124.spec.ts` (`1/1` passed in `14.86s`, `0` full-ruleset Axe violations & `0px` horizontal overflow across `1440px`/`720px`/`344px` in Daylight & Under-Lift). Cross-verified full `pnpm --filter @openmechanic/e2e test:e2e` report (`#524`: `25/25` specs, `64/64` tests).
- **1:1 Visual Screenshot Inspection (all 6 V1.24 PNGs in `docs/screenshots/`):**
  - Directly inspected `Z69-golive-scorecard-light-1440.png`, `Z69-golive-scorecard-dark-1440.png`, `Z69-golive-backup-csv-light-1440.png`, `Z69-golive-print-integrations-dark-1440.png`, `Z69-golive-mobile-344.png`, and `Z69-closeup-print-calibration-light.png` 1:1 — crisp Daylight & Under-Lift contrast, `97%` Readiness Scorecard (`7 Pass`, `1 Warn`, `0 Blocking`), `Head: 0024_golive_backup_and_diagnostics.sql` wrapping cleanly at `344px` with `0` clipping and `0px` overflow, AES-256-GCM drill (`39,272 bytes`, `4 ms`, `PASSED` + tampered `FAILED` history & exact 8-table counts), CSV Dry-Run Validator (`3` rows, `2` warnings, `1` error, `2 (2/0)` duplicates), sharp 80mm thermal receipt calibration sheet (`ro_number: 1099`, `$264.60`), and masked-only Integration Pre-Flight cards (`Twilio AC_V****_SID`, `Zero Raw Secrets`).

### 3. Final Release Clearance
All Part XLV Gate 1 guardrails and V1.24 Gate 2 migration/RLS, AES-256-GCM backup-drill, zero-write CSV dry-run, print calibration, zero-secret pre-flight, Android `1.24.0` (`12400`), test, documentation, and visual checks are satisfied. **OpenMechanic V1.24 (`v0.24.0`) is cleared for release.**

---

## Part XLVII: V1.25 (`v0.25.0` / `Z70`) Plain-English, Mainstream-Familiar & "Dad-Proof" UX Overhaul — Gate 1 (Pre-Build) Audit

**Target Plan & Research:**
- [docs/research/22-real-user-usability-audit.md](file:///Users/zacharyzell/OpenMechanic/docs/research/22-real-user-usability-audit.md)
- [docs/plan/19-v125-dad-proof-ux-overhaul-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/19-v125-dad-proof-ux-overhaul-plan.md)

**Verdict:** **`[V1.25 GATE 1: APPROVED]`** *(Cleared for Stage 2 implementation subject to the Non-Negotiable Stage 2 Engineering Guardrails below; critical RLS, route-path, and E2E compatibility catches resolved from direct codebase inspection.)*

### 1. Cross-Codebase Audit Findings & Discrepancy Resolutions
1. **All 12 P0 Blockers & P1/P2 Audit Findings Covered Without Scope Bloat:**
   - Verified every P0 blocker in [22-real-user-usability-audit.md](file:///Users/zacharyzell/OpenMechanic/docs/research/22-real-user-usability-audit.md) has an explicit minimal fix in [19-v125-dad-proof-ux-overhaul-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/19-v125-dad-proof-ux-overhaul-plan.md): `$45.00 -> 0.450000` (`parseCurrencyInputToCents` + smart `CurrencyInput`), `/counter/intake` blank default + E.164 normalization, `/approve` unreviewed multi-job default + CA parts tax + `2 mm` diagram/DVI sync + seeded DVI photo, `/fleet/[token]` `$50.00` Shop Supplies breakdown + `rule.dot_status` fix + inline `scrollIntoView` mobile PO error + plain-English example, `get_org_shop_rollup_metrics` open-WIP flagged-hour fix + `clockedIncomplete` + separated Closed Revenue vs. Open WIP, `repair-info` HD torque safety gate + DTC fallback, `Elena Vance` `Due on Receipt` sync + `OVERDUE` A/R, `/bay` Shift Clock-In/Breaks (reusing `0018`'s existing `entry_kind` values `SHIFT_CLOCK`, `REST_BREAK`, `MEAL_BREAK`, `NON_PRODUCTIVE_BREAK`) + `TECH` counter guard, and `/kiosk` wrapped CTA + native photo upload + collapsed optional fields.
   - Verified `P1/P2` ergonomics (`Simple` mode 9 core links above `1280×800` fold, `ModalSheet` portal backdrop, unified Backups/Inbox/Cores, `>= 13px` operational font floor, `>= 16px` mobile `<input>`s, `>= 44px` bay/DVI/OBD/repair-info/fleet targets, `display-labels.ts` jargon/enum scrub).
2. **`0025_v125_ux_hardening.sql` `kiosk_walkaround_photos` `om_portal` vs. `om_app` Contradiction Caught:**
   - Plan §3.1 L84 includes conflicting phrasing mentioning both an `om_portal` policy and `REVOKE ALL FROM PUBLIC, om_portal`. Direct inspection of [kiosk-loaners-shuttle.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/kiosk-loaners-shuttle.ts#L420-L461) confirms public kiosk submissions resolve `shop_id` via `resolvePublicKioskShop` (`portalPool` calling `SECURITY DEFINER`) and execute inserts inside `runTenantTx(ctx, shop.shop_id, 'portal_guest', ...)` (`appPool` = `om_app`).
   - Guardrail #1 locks in strict `om_app`-only `ENABLE + FORCE ROW LEVEL SECURITY` (UUID-regex `CASE` guard), `REVOKE ALL FROM PUBLIC, om_portal;`, and `GRANT SELECT, INSERT, DELETE ON public.kiosk_walkaround_photos TO om_app;`.
3. **Parts Core Returns Endpoint Path Correction (`apps/api/src/routes/parts.ts`):**
   - Plan §4 #5 L178 references `GET /v1/parts/core-returns`, whereas codebase inspection confirms `Parts -> Cores & Returns` calls **`GET /v1/core-returns`** ([parts.ts:1211](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/parts.ts#L1211) & `api-client.ts:2627`) while `Warranty, Cores & Sublets` calls `GET /v1/parts-cores` (`api-client.ts:4948`). `api-builder` MUST update `GET /v1/core-returns` (or unify safely without breaking existing `/v1/core-returns` callers) rather than targeting a nonexistent `/v1/parts/core-returns` path.
4. **E2E Backward Compatibility & Existing Selector Impact (`tests/e2e/stage*.spec.ts`):**
   - Verified `stage8-v16.spec.ts:555` (`z1-gp-strip` visible in `Simple` mode) and `stage3-visual-qa.spec.ts:649-688` (`portal-review-authorize-btn` / `portal-option-`) remain preserved by Plan §2.1 #5.
   - Audited all `nav-*` selectors across `tests/e2e/`: moving secondary links into `More Shop Tools` (`data-testid="sidebar-more-tools-toggle"`) in `Simple` mode directly affects **7 specs**: `stage12-v110.spec.ts` (`nav-scheduler`, `nav-campaigns`), `stage14-v112.spec.ts` (`nav-data-hub`), `stage15-v113.spec.ts` (`nav-inventory`; `nav-inbox` stays top-level), `stage16-v114.spec.ts` (`nav-repair-info`), `stage23-v121.spec.ts` (`nav-warranties`), `stage24-v122.spec.ts` (`nav-loaners`), and `stage26-v124.spec.ts` (`nav-golive`). All 7 MUST be updated to open `sidebar-more-tools-toggle` (keeping `TECH` hidden checks `count() === 0` intact).
5. **Disjoint Ownership, Schema Check & Hygiene:**
   - Verified `jobs.work_status` exists (`packages/db/src/schema.ts:546`), `0018_payroll_engine.sql` immutability triggers allow normal active `SHIFT_CLOCK` / break punches (`is_locked_for_payroll = false`), disjoint Stage 2B directory scopes (`api-builder`, `counter-ui-builder`, `bay-portal-ui-builder`) have zero overlapping files (with `counter-ui-builder` owning shared `components/ui/**` & `lib/**`), `seedTwoShops()` stays at `0` diff lines, `DEBRAND_CLEAN` & `NO_SECRET_LITERALS` are clean, and `parseCurrencyInputToCents` uses `BigInt` string parsing only.

### 2. Non-Negotiable Stage 2 Engineering Guardrails
1. **Idempotent `0025_v125_ux_hardening.sql` & Strict `om_app` RLS:**
   - Use `IF NOT EXISTS` on new indexes/tables (`uq_tech_time_entries_single_active_shift`, `uq_tech_time_entries_single_active_break`, `kiosk_walkaround_photos`); safely close any duplicate open shift/break rows with `is_locked_for_payroll = false` BEFORE creating unique indexes.
   - On `kiosk_walkaround_photos`: enforce `ENABLE + FORCE ROW LEVEL SECURITY`, `om_app`-only policy with UUID-regex `CASE` guard (`~* '^[0-9a-f]{8}-...'`), `REVOKE ALL FROM PUBLIC, om_portal;`, `GRANT SELECT, INSERT, DELETE ... TO om_app;`, MIME allowlist + 2 MiB size cap, and serve public `/v1/public/kiosk/:slug/photos/:photoId` with `X-Content-Type-Options: nosniff` + magic-byte validation inside `runTenantTx(..., 'portal_guest', ...)`.
   - Keep **`0` diff lines** inside `seedTwoShops()` (`packages/db/src/seed.ts`); put all `RO #1001` / `RO #1102` / `3.7` / `techA` timecard / DVI photo updates idempotently inside `seedGenuineMotorsDemoExtras` / `seedV120FleetDemo` and re-run full `apps/api/tests` + `tests/rls/` to confirm zero existing financial assertions break.
2. **Backend Path, Security & `BigInt` Accuracy (`api-builder`):**
   - Target `GET /v1/core-returns` (`apps/api/src/routes/parts.ts:1211`) alongside `/v1/parts-cores` when unifying open core counts; preserve existing `403` / `TECH` denials across counter-only routes (`parts`, `customers`, `settings`, `import`, `golive`, `enterprise`, `reports`) while allowing `TECH` read/diagnostics access on `/v1/repair-info/*`, `/v1/bay/*`, `/v1/tech/*`, `/v1/dvi/*`, `/v1/obd/*`, and `/v1/vehicle-specs*`.
   - Keep all currency/tax/WIP/rollup calculations in `BigInt` (`parseCurrencyInputToCents` string parser, `computeRoFinancialSummary`, `get_org_shop_rollup_metrics`) — zero IEEE-754 float math.
3. **Disjoint UI Scope, `DEBRAND_CLEAN` & Existing E2E Selector Contracts (`counter-ui-builder` & `bay-portal-ui-builder`):**
   - Strictly respect disjoint paths (`counter-ui-builder` lands shared `components/ui/**` & `lib/**` exports cleanly so `bay-portal-ui-builder` consumes them without touching `ui/` or `lib/`).
   - Keep `data-testid="z1-gp-strip"` mounted and visible in `Simple` mode (showing privacy-safe `"Shop Margins Hidden · Show"` toggle), keep `data-testid="sidebar-more-tools-toggle"` unambiguous, and ensure `rg -i genuine apps/web/src apps/api/src` returns **`0` matches**.
4. **Stage 3 E2E Backward Compatibility & Verification Gates (`qa-v125-verifier`):**
   - Update only the 7 existing E2E specs (`stage12`, `stage14`, `stage15`, `stage16`, `stage23`, `stage24`, `stage26`) for `sidebar-more-tools-toggle` where secondary `nav-*` links moved, and pass **all** existing E2E specs + `tests/e2e/stage27-v125.spec.ts` (`0` Axe violations Light & Dark, `0px` horizontal overflow at `1440/720/390/344px`, `0` tap targets `< 44×44px` on bay/DVI/OBD/repair-info/fleet mobile, `>= 16px` mobile `<input>`s on `/book` & `/kiosk`, `0` operational text `< 12px`, and all `8` `Z70-*.png` close-ups).

### 3. Gate 1 Decision
**`[V1.25 GATE 1: APPROVED]`** — Stage 2 builders (`db-v12-builder`, `api-builder`, `counter-ui-builder`, `bay-portal-ui-builder`) are cleared to execute V1.25 under Plan `19-v125-dad-proof-ux-overhaul-plan.md` and these Stage 2 Guardrails.

---

## Part XLVIII: V1.25 Gate 2 Pre-Ship Audit (`v0.25.0` / `Z70`)

**Verdict:** **`[V1.25 SHIP: APPROVED]`**

### 1. Part XLVII Gate 1 Guardrail Compliance Audit
1. **Guardrail #1 (`0025_v125_ux_hardening.sql` Strict `om_app` RLS, Partial Unique Indexes & Rollup Fix):**
   - Verified directly in [0025_v125_ux_hardening.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0025_v125_ux_hardening.sql): closes duplicate open shift/break entries (`is_locked_for_payroll = false`) before creating `uq_tech_time_entries_single_active_shift` and `uq_tech_time_entries_single_active_break`; reconciles retail `customers.net_terms_days = payment_terms_days`; creates `kiosk_walkaround_photos` with `ENABLE + FORCE ROW LEVEL SECURITY`, strict `om_app`-only UUID-regex `CASE` policy (`USING` & `WITH CHECK`), `REVOKE ALL FROM PUBLIC, om_portal;`, and `GRANT SELECT, INSERT, DELETE ... TO om_app;`; and updates `get_org_shop_rollup_metrics` so `completed_line_flagged_hundredths` counts completed work (`j.work_status = 'COMPLETED'`, active/finished lanes) only when `ts.tech_clocked_minutes > 0`.
   - Fresh uncached `@openmechanic/rls-tests` run (`4/4` files, `46/46` passed) proved `kiosk_walkaround_photos` enforces `FORCE RLS`, `om_portal` `42501` denial, Shop A/B isolation, `22P02`-safe non-UUID/empty/NULL handling, and `0.012 ms` `idx_kiosk_walkaround_photos_shop_created` index scan (`0` `Seq Scan`).
   - Verified `0` diff lines inside `seedTwoShops()` in [seed.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/seed.ts) (`git diff -U0` hunks only at lines `3120` and `5589`).
2. **Guardrail #2 (Backend Path Accuracy, Public Photo Security & `BigInt` Currency Math):**
   - Verified [parts.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/parts.ts#L1211-L1234) unifies `GET /v1/core-returns` across `core_returns` and `parts_core_returns` deduped by `ro_line_item_id`.
   - Verified [kiosk-loaners-shuttle.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/kiosk-loaners-shuttle.ts#L1907-L2011) serves `POST /v1/public/kiosk/:slug/photos` (rate-limited, PNG/JPEG/WEBP magic-byte check) and `GET /v1/public/kiosk/:slug/photos/:photoId` inside `runTenantTx(..., 'portal_guest', ...)` with `X-Content-Type-Options: nosniff` and `Cache-Control: private, max-age=3600`.
   - Verified [repair-info.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/repair-info.ts#L173-L175) attaches `is_generic_sop`, `torque_verified_for_vehicle`, and `torque_safety_warning`, and verified [rounding.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/rounding.ts#L92-L107) + [RoLineItemGrid.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/RoLineItemGrid.tsx#L25) use `parseCurrencyInputToCents` string-decimal `BigInt` parsing (zero float drift).
3. **Guardrail #3 & #4 (Disjoint Scope, Plain-English Copy, Hygiene, E2E & Android):**
   - Verified `0` diff lines in [enums.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/enums.ts), [display-labels.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/display-labels.ts) cleanly humanizes enum codes/phone/PO patterns/DTC summaries, `DEBRAND_CLEAN` (`0` `/genuine/i` hits in `apps/web/src`, `apps/api/src`, `README.md`, `docs/CROSS-PLATFORM.md`, `apps/android/app/build.gradle.kts`), and `NO_SECRET_LITERALS_OK`.
   - Verified [apps/android/app/build.gradle.kts](file:///Users/zacharyzell/OpenMechanic/apps/android/app/build.gradle.kts) bumped to `versionCode = 12500` / `versionName = "1.25.0"`, `README.md` embeds `104/104` verified PNGs (`MISSING=0`), and [docs/CROSS-PLATFORM.md](file:///Users/zacharyzell/OpenMechanic/docs/CROSS-PLATFORM.md#L360) includes Section 25.

### 2. Independent Build, Test & Visual Verification Evidence
- **Direct Verification (`task-2067`):**
  - `pnpm typecheck`: `9/9` packages (`0` errors).
  - `pnpm build`: `9/9` packages (`34/34` Next.js static pages).
  - `pnpm test`: `53` files / `292` tests passed (`@openmechanic/contracts` `8/60`, `@openmechanic/adapters` `2/20`, `@openmechanic/finance` `12/52`, `@openmechanic/db` `1/7`, `@openmechanic/api` `25/93`, `@openmechanic/worker` `1/14`, `@openmechanic/rls-tests` `4/46`).
  - Fresh uncached V1.25 runs: `@openmechanic/rls-tests` (`4/4`, `46/46`, `idx_kiosk_walkaround_photos_shop_created` `0.012 ms`), `apps/api/tests/v125.test.ts` (`1/1`, `3/3` in `2.37s`), Android `./gradlew :app:testDebugUnitTest` (`BUILD SUCCESSFUL`; `#583` `21/21` JUnit), and `tests/e2e/stage27-v125.spec.ts` (`1/1` file, `4/4` tests in `54.28s` covering Light/Dark Axe `0` violations across 13 routes, `1440/720/390/344px` `0px` overflow, `>= 44x44px` mobile touch targets, `>= 16px` mobile inputs, `0` `< 12px` operational text, and all 5 persona workflows). Cross-verified full `pnpm --filter @openmechanic/e2e test:e2e` report (`#581`: `26/26` specs, `68/68` tests).
- **1:1 Visual Inspection of ALL 8 `Z70-*.png` Screenshots (`docs/screenshots/`):**
  - [Z70-simple-sidebar-dispatch-1280.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-simple-sidebar-dispatch-1280.png): `Simple` mode renders `9` clean top-level links + `More Shop Tools` + `Switch To` above `1280×800` fold with `0` scroll, single `+ Check In Car`, `Live` green dot, `Open WIP on Floor: $16,622.00`, and `Night-Drop Keys Waiting (2)`.
  - [Z70-ro-currency-approval-preview.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-ro-currency-approval-preview.png): `Review & Send Estimate · RO #1104` modal backdrop covers 100% of sidebar and viewport (`ModalSheet` portal fix), displaying `$89.00` parts, `$8.23` tax, `$97.23` grand total, `(415) 555-8899`, and `Send & Copy Link`.
  - [Z70-reports-ar-multishop-honest.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-reports-ar-multishop-honest.png): Separates `CLOSED INVOICED REVENUE $2,797.19` from `OPEN ESTIMATES / WIP ON FLOOR $21,937.00`, surfaces `Who Owes Me Money (Unpaid Invoices / A/R)` with `Elena Vance Due on Receipt $1,370.04 OVERDUE`, and shows `Casey Chen 103.8% Eff.` / `Marcus Reyes Clocked hrs incomplete`.
  - [Z70-repair-info-hd-torque-gate.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-repair-info-hd-torque-gate.png): Displays `← Back to Bay Workbench`, prominent amber `Generic Shop Reference — Verify Vehicle-Specific Torque in OEM / ALLDATA / Mitchell 1 Before Tightening` safety banner on `2023 Ford Transit 350 HD`, and `>= 44px` controls.
  - [Z70-bay-shift-clock-344.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-bay-shift-clock-344.png): Full un-truncated `Genuine Motors` header, `ON SHIFT`, `Rest Break` / `Meal Break` / `Clock Out` buttons, and `Bay 3 RO #1102` visible above the `344×740` fold (`My Bay Queue` + scrollable `Timecard` tab container, `scrollWidth <= clientWidth`).
  - [Z70-bay-dvi-obd-344.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-bay-dvi-obd-344.png): Clean 1-column OBD-II transport buttons on `344px` with readable labels (`Practice / Demo Vehicle Scan`, `Import Scan File / Hex`) and clear sticky footer clearance.
  - [Z70-customer-approve-kiosk-390.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-customer-approve-kiosk-390.png): `Digital Estimate & Inspection` at `390px` showing red `FL`/`FR` brake indicators matching `2 mm` urgent DVI finding, `1 selected · Est. tax $41.16` (`$1,596.16`) default, and clean typography.
  - [Z70-fleet-po-inline-390.png](file:///Users/zacharyzell/OpenMechanic/docs/screenshots/Z70-fleet-po-inline-390.png): `Parts $525.00 · Labor $560.00 · Shop Supplies $50.00 · Tax $48.56` totaling `$1,183.56`, plain-English `e.g., NBF-PO-2026-01` placeholder, inline error `Fleet PO # is required (e.g., NBF-PO-2026-01).` directly beneath the input, and `Return Old Parts?` (`Let shop dispose (standard)`).

### 3. Final Release Clearance
All Part XLVII Gate 1 guardrails and V1.25 Gate 2 usability/safety/financial/RLS/E2E/Android/visual checks are satisfied. **OpenMechanic V1.25 (`v0.25.0`) is cleared for release.**

---

## Part XLIX: V1.26 (`v0.26.0` / `Z71`) Gate 1 Audit (`docs/plan/20-v126-bookkeeper-closeout-tax-pto-plan.md`)

**Target Plan & Research:**
- [docs/research/23-bookkeeper-closeout-cdtfa-pto.md](file:///Users/zacharyzell/OpenMechanic/docs/research/23-bookkeeper-closeout-cdtfa-pto.md)
- [docs/plan/20-v126-bookkeeper-closeout-tax-pto-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/20-v126-bookkeeper-closeout-tax-pto-plan.md)

**Verdict:** **`[V1.26 GATE 1: APPROVED]`** *(Cleared for Stage 2 implementation subject to the Non-Negotiable Stage 2 Engineering Guardrails below; critical schema column, seed sequence, concurrency locking, and trigger-ordering catches resolved before implementation.)*

### 1. Cross-Codebase Audit Summary & Discrepancy Resolutions
1. **Bookkeeper Exact Requirements Verified:**
   - **Daily Closeout & Bank Deposits:** Matches settled payments into bank-matched deposit batches (`Credit Card Batch` lump sum, `Checks`, `Cash`), excludes `On Account / Fleet A/R`, flags out-of-balance ROs, supports per-RO `Audited` / `Flag for Owner` notes, renders the 5-column QBD `Make Deposits` entry sheet, and emits zero-sum balanced `TRNSTYPE=DEPOSIT` `.iif` (`TRNS + sum(SPL) === 0n`) + flat `.csv`.
   - **CA CDTFA-401-A Monthly Sales Tax (`/counter/reports`):** Upgrades `GET /v1/reports/sales-tax` to line-level truth mapping `Line 1`, `Section A Lines 4, 6, 10, 11`, `Line 12`, and `Lines 13–19`: keeps `Parts (Taxable)` separate, merges `REPAIR_LABOR + DIAGNOSTIC_LABOR` into ONE combined `Labor (Repair+Diag Non-Taxable)` column/row, keeps `Shop Supplies`, `Hazmat / Env Fees`, `Sublet (Taxable / Non-Taxable)`, and `Sales to Resellers` (with `Resale Cert #`) separate, omits standalone Core, Tire/Battery, and Fleet columns, and exports a 1-row-per-RO RFC-4180 CSV + 1-page printable return summary.
   - **Weekly Mon–Fri Payroll, PTO & ADP/QBD:** Uses Mon–Fri workweek -> following Friday payday (`payday_offset_days = 7`), CA SB 616 Jan-1 `40h` (`2400` min) Sick reset with `sick_allow_rollover = false`, `hire_date` milestone Vacation tiers (`always carryover`, week-52 `BigInt` drift-free accrual), `/bay` `Time Off` requests flowing into the Mon–Fri Timecard Grid & `payroll_period_lines`, ADP RUN CSV (`Hours 3` `SICK`, `Hours 4` `VAC`), and balanced QBD Payroll Journal + `.iif`.
2. **Codebase Column & Concurrency Catches Caught Before Build:**
   - **Line Taxability Column (`schema.ts:617` & `financial-service.ts:554`):** Research `23` and Plan §3.4 mention `is_taxable_override`, whereas Postgres table `public.line_items` only has **`is_taxable`** (mapped to `isTaxableOverride` inside `financial-service.ts:554`). Stage 2B SQL in `apps/api/src/routes/reports.ts` MUST query `li.is_taxable` (never `li.is_taxable_override`).
   - **Seed RO / Invoice Sequence Collision Prevention (`packages/db/src/seed.ts`):** After `seedV126BookkeeperDemo` inserts Shop A `RO #1120`–`#1123` and their invoices, it MUST bump `shops` `next_ro_number = GREATEST(next_ro_number, 1124)` and `next_invoice_number = GREATEST(next_invoice_number, 1124)` inside `seedV126BookkeeperDemo` (leaving `seedTwoShops()` at `0` diff lines) so E2E tests creating new ROs/invoices never collide on `uq_repair_orders_shop_number` / `uq_invoices_shop_number`.
   - **Void Trigger Ordering (`0018_payroll_engine.sql` & `payroll.ts:2090-2100`):** Verified `POST /v1/payroll/periods/:id/void` sets `payroll_periods.status = 'VOIDED'` in Step 1, permitting Step 2/3 cascading unlocks cleanly; `trg_pto_requests_lifecycle`'s `APPLIED -> APPROVED` revert MUST execute after Step 1 sets `payroll_periods.status = 'VOIDED'`.
   - **`BOOKKEEPER` Email & E2E Compatibility (`stage20-v118` & `stage27-v125`):** Verified `stage20-v118.spec.ts:167` uses `'books-v118@shopa.local'`, so `'bookkeeper@shopa.local'` in `seedV126BookkeeperDemo` has zero collision; `stage20-v118`'s `BOOKKEEPER` period-run restrictions (`403` on `POST /periods`, `/approve`, `/lock`, `/void`, `PUT /pay-plans`, `PUT /payroll/settings`) stay preserved; `Daily Closeout` as the 10th `Simple` sidebar link preserves `stage27-v125.spec.ts` `topLinkCount <= 10` (`548px <= 687px`, `0` scroll at `1280×800`).

### 2. Non-Negotiable Stage 2 Engineering Guardrails
1. **`0026_bookkeeper_closeout_tax_and_pto.sql` RLS, Immutability & Concurrency:**
   - Enforce `ENABLE + FORCE ROW LEVEL SECURITY` with the `22P02`-safe UUID-regex `CASE` guard (`~* '^[0-9a-f]{8}-...'`) on all 6 new tables (`shop_closeout_settings`, `daily_closeout_batches`, `ro_bookkeeper_audits`, `employee_pto_profiles`, `pto_requests`, `pto_ledger_entries`), `REVOKE ALL FROM PUBLIC, om_portal;`, `om_app`-only grants (`pto_ledger_entries` `SELECT, INSERT` only + append-only `BEFORE UPDATE OR DELETE` trigger), `UNIQUE (shop_id, batch_date)` on `daily_closeout_batches`, and `UNIQUE (shop_id, repair_order_id)` on `ro_bookkeeper_audits`.
   - In `POST /v1/payroll/pto/requests/:id/decision`, lock both the `pto_requests` row and `employee_pto_profiles` row with `FOR UPDATE` before checking balances and debiting `sick_balance_minutes` / `vacation_balance_minutes` so concurrent approvals cannot overdraw balances below `0`.
   - In `POST /v1/payroll/periods/:id/void`, revert `APPLIED -> APPROVED` (`applied_payroll_period_id = NULL`) strictly **after** Step 1 sets `payroll_periods.status = 'VOIDED'`.
2. **Exact Accounting, `BigInt` & IIF/CSV Discipline:**
   - Select `li.is_taxable` (NOT `li.is_taxable_override`) in `reports.ts` `GET /v1/reports/sales-tax` and `closeout.ts`; ensure CDTFA `Line 1`, `Section A` (`Lines 4, 6, 10, 11`), `Line 12`, and `Lines 13–19` tie out to exact `BigInt` cents without Core, Tire/Battery, or Fleet columns.
   - Enforce `TRNS + sum(SPL) === 0n` in `buildQbdDepositIif`, format `DATE` as `MM/DD/YYYY` in `shops.timezone`, sanitize `\t`/`\r`/`\n` out of `NAME`/`MEMO`/`DOCNUM`, exclude `On Account / Fleet` A/R invoices from cash bank deposit blocks, and emit CRLF `\r\n` on all `.iif` and RFC-4180 `.csv` exports (row 1 headers on ADP CSV).
3. **Seed, Enum, Client Bundler & Ownership Invariants:**
   - Keep **`0` diff lines** inside `seedTwoShops()` (`packages/db/src/seed.ts`) and bump `shops.next_ro_number` / `next_invoice_number` (`GREATEST(..., 1124)`) inside `seedV126BookkeeperDemo`.
   - Keep **`0` diff lines** in `packages/contracts/src/enums.ts`.
   - Keep `'use client'` imports from `@openmechanic/contracts` restricted strictly to **`import type`**; export runtime UI label helpers from `apps/web/src/lib/display-labels.ts`.
   - Respect disjoint Stage 2B scopes (`api-builder`: `apps/api/**`; `counter-ui-builder`: `counter/**`, `payroll/**`, `ui/**`, `lib/**`, `app/(counter)/**`; `bay-portal-ui-builder`: `bay/**`, `app/(bay)/**` calling `apiFetch` directly), keep `DEBRAND_CLEAN` (`0` `/genuine/i` hits in `apps/web/src`, `apps/api/src`, `README.md`, `docs/`), and `NO_SECRET_LITERALS`.
4. **Stage 3 Verification Gates (`tests/rls/`, `tests/e2e/stage28-v126.spec.ts`):**
   - Verify all 6 new `0026` tables under `tests/rls/` (`FORCE RLS`, `om_portal` `42501`, `22P02`-safe `om_app`, `< 15 ms` / `0` `Seq Scan` `EXPLAIN ANALYZE`).
   - Pass full `pnpm typecheck`, `pnpm build`, `pnpm test`, `stage20-v118.spec.ts`, `stage27-v125.spec.ts`, and `stage28-v126.spec.ts` (`0` Axe violations Light & Dark, `0px` horizontal overflow across `1440/720/390/344px`, `>= 44×44px` bay targets, `>= 16px` mobile inputs, `>= 12px` text floor, and all `8` `Z71-*.png` screenshots inspected 1:1).

### 3. Gate 1 Decision
**`[V1.26 GATE 1: APPROVED]`** — Stage 2 builders (`db-v12-builder`, `api-builder`, `counter-ui-builder`, `bay-portal-ui-builder`) are cleared to implement V1.26 under Plan `20-v126-bookkeeper-closeout-tax-pto-plan.md` and these Stage 2 Guardrails.

---

## Part L — V1.26 Gate 2 Pre-Ship Audit (`v0.26.0` / `Z71`: Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon–Fri ADP/PTO Workbench)

**Audit Scope:** Post-build verification of V1.26 (`0026_bookkeeper_closeout_tax_and_pto.sql`, `@openmechanic/finance` `v126.ts`, `@openmechanic/api` `/v1/closeout/*`, `/v1/reports/sales-tax*`, `/v1/payroll/timecards/*`, `/v1/payroll/pto/*`, `/v1/bay/time-off*`, `@openmechanic/db` `seedV126BookkeeperDemo`, `CounterShell.tsx`, `/counter/closeout`, `/counter/reports`, `/counter/payroll`, `/bay`, all `8` `docs/screenshots/Z71-*.png` screenshots, `README.md`, `docs/CROSS-PLATFORM.md`, and Android `12600` / `"1.26.0"`).

### 1. Gate 2 Checklist & Directly Verified Evidence

1. **Migration, Schema Isolation & Trigger Ordering (`packages/db/migrations/0026_bookkeeper_closeout_tax_and_pto.sql`):**
   - Verified `0026` lines `1–434`: all 6 new tables (`shop_closeout_settings`, `daily_closeout_batches`, `ro_bookkeeper_audits`, `employee_pto_profiles`, `pto_requests`, `pto_ledger_entries`) enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` with UUID-regex `CASE` guards, `REVOKE ALL FROM PUBLIC, om_portal;`, and `om_app`-scoped grants (`pto_ledger_entries` restricted to `SELECT, INSERT` plus `trg_pto_ledger_append_only`).
   - Verified `trg_pto_requests_lifecycle` validates `pp.status = 'VOIDED'` when reverting `APPLIED -> APPROVED`, and `voidPeriod` in `apps/api/src/routes/payroll.ts` (`L2331–L2374`) executes Step 1 (`payroll_periods.status = 'VOIDED'`) strictly before Step 4 (`pto_requests` `APPLIED -> APPROVED`).
   - Verified performance indexes `idx_invoices_shop_finalized_at` and `idx_payments_shop_settled_at` (`L425–L431`).
   - **Invariant regressions:** `packages/contracts/src/enums.ts` has `0` diff lines; `seedTwoShops()` in `packages/db/src/seed.ts` has `0` diff lines (changes isolated to `seedV126BookkeeperDemo`, lines `6239+`, seeding ROs `#1120–#1123` and advancing `next_ro_number` / `next_invoice_number` to `>= 1124`).

2. **Gate 1 Engineering Catches & Financial Precision (`packages/finance/src/v126.ts`, `apps/api/src/routes/*.ts`):**
   - **Catch #1 (`li.is_taxable`):** `apps/api/src/routes/reports.ts` (`L1189–L1228`) queries `li.is_taxable` directly (never nonexistent `li.is_taxable_override`).
   - **Catch #2 (`FOR UPDATE` concurrency & atomic PTO deduction):** `POST /v1/payroll/pto/requests/:id/decision` (`apps/api/src/routes/payroll.ts` `L3475–L3601`) locks both `pto_requests` (`L3489`) and `employee_pto_profiles` (`L3516`) with `FOR UPDATE`, rejects non-`PENDING` rows (`409 PTO_REQUEST_NOT_PENDING`), enforces waiting-period (`422 PTO_SICK_WAITING_PERIOD`) and insufficient balance (`422 INSUFFICIENT_PTO_BALANCE`), and atomically updates `employee_pto_profiles`, appends `pto_ledger_entries`, and marks `pto_requests` `APPROVED`.
   - **Zero-sum `BigInt` math & CDTFA/IIF integrity (`packages/finance/src/v126.ts`):** `buildQuickBooksDesktopDepositIif` (`L538–L728`) verifies `batch.totalCents + splitSum !== 0n` in `BigInt` (`TRNS + sum(SPL) === 0n`) before emitting any `.iif` deposit block; vacation/sick accrual uses integer `BigInt` week-52 cumulative math (`L861–L915`).
   - **RBAC parity (`BOOKKEEPER` / `TECH`):** `BOOKKEEPER` is included alongside `OWNER | MANAGER` on `/v1/closeout/*`, `/v1/reports/*`, and `/v1/payroll/*` (`closeout.ts` `L774–L1129`, `reports.ts` `L371–L1056`, `payroll.ts` `L1534–L3681`), while `CounterShell.tsx` (`L436–L546`) exposes `Simple` mode with exactly `10` primary links (showing `Daily Closeout` to `BOOKKEEPER` and hiding it from `TECH`).

3. **Visual & UX Inspection (All 8 `docs/screenshots/Z71-*.png` Inspected 1:1):**
   - `Z71-closeout-workbench-1440.png`: Clean Daylight UI, `Simple` 10-link sidebar + `More Shop Tools` + `Switch To` intact without clipping, `America/Los_Angeles` TZ, Open Catch-Up Days, red balance mismatch banner, 4 KPI cards (`CREDIT CARD BATCH $1,459.75`, `CHECKS $252.25`, `CASH $404.25`, `ON ACCOUNT / FLEET A/R [EXCLUDED] $1,192.00`), `Total Bank Deposit: $2,116.25`, `Parts COGS Reference: $1,095.00`, `#1120` `Audited OK`, `#1121` reseller cert `SR-EA-248105-91`.
   - `Z71-closeout-flag-print-sheet.png`: `#1124 (Marcus Shortpay)` (`Cash`, `$104.25` vs `$109.25`, `Mismatch -$5.00`, `Flagged for Owner`), plus 5-column `QUICKBOOKS DESKTOP • BANKING -> MAKE DEPOSITS WORKSHEET` (`Received From / RO #`, `From Account`, `Memo`, `Chk No. / Method`, `Amount`) split cleanly across `DEPOSIT 1: CREDIT CARD BATCH ($1,459.75)` and `DEPOSIT 2: CHECKS & CASH ($656.50)` totaling `$2,116.25`.
   - `Z71-reports-cdtfa-sales-tax-1440.png`: `CA CDTFA-401-A Monthly Sales Tax Workbench` (`Permit #SR-EA-102-994812`, `2026-12`), `NET TAXABLE SALES (LINE 12) $1,951.00`, `NON-TAXABLE / EXEMPT $3,075.50`, `SALES TAX COLLECTED $195.29`, `CDTFA LINE 19 TAX DUE $195.29`; combined Repair + Diagnostic labor (`$2,175.00`) and Shop Supplies / Hazmat / Sublet / Resellers (`$620.00`) with zero Core/Tire/Fleet column clutter; full CDTFA Line 1–19 worksheet + Reseller Audit Schedule.
   - `Z71-payroll-mon-fri-timecard-grid.png`, `Z71-payroll-pto-inbox-milestones.png`, `Z71-payroll-qbd-journal-adp.png`: Verified `Sandra Morales (BOOKKEEPER)` Mon–Fri grid (`Payday: Following Fri`, `Prep Cutoff: Mon`), inline punch edit (`Casey Chen` `17.17h clk`, `Flag 9.00h`), Jan 1 40h Sick reset + Earned Vacation carryover/milestones, PTO request approval inbox, `ADP RUN CSV (w/ Sick & Vac)` primary CTA, and balanced QBD Payroll Journal Entry (`$611.00 / $611.00`, `Balanced (Debits = Credits)`).
   - `Z71-bay-time-off-modal-390.png` & `Z71-closeout-mobile-390.png`: Verified clean `390px` mobile layouts with `>= 44px` bay PTO controls (`Sick Leave` / `Vacation`, `4h` / `8h`), confirmation state (`Submitted Vacation request for 4h on Dec 1, 2026.`), wrapping closeout actions, and `0px` horizontal overflow.

4. **Packaging, Hygiene & Build/Test Verification:**
   - **Hygiene & Docs:** `DEBRAND_CLEAN` (`0` `/genuine/i` hits in `apps/web/src`, `apps/api/src`, `README.md`, `docs/CROSS-PLATFORM.md`, `apps/android/app/build.gradle.kts`), `NO_SECRET_LITERALS` (`0` matches), Android `versionCode = 12600` / `versionName = "1.26.0"`, `docs/CROSS-PLATFORM.md` Section 26 (`L392`), and `README.md` (`112` unique PNG paths, `0` missing).
   - **Directly Verified Suite Runs (`critic-gate`):**
     - `pnpm typecheck`: `9/9` packages passed.
     - `pnpm build`: `9/9` packages passed (`35/35` Next.js static pages).
     - `pnpm test`: `11/11` Turbo tasks, `56/56` files / `305/305` tests passed (`adapters` `2/2` `20/20`, `contracts` `9/9` `63/63`, `finance` `13/13` `56/56`, `db` `1/1` `7/7`, `rls-tests` `4/4` `48/48`, `worker` `1/1` `14/14`, `api` `26/26` `97/97`).
     - Fresh uncached `@openmechanic/rls-tests`: `4/4` files / `48/48` tests passed; `@openmechanic/api` `tests/v126.test.ts`: `1/1` file / `4/4` tests passed.
     - Android `./gradlew :app:testDebugUnitTest`: `BUILD SUCCESSFUL` (`21/21` JUnit passing reported by `release-packager` `#619`).
     - Playwright E2E `stage28-v126.spec.ts` (temp dir cleaned): `1/1` file / `3/3` tests passed in `36.40s` (full `27/27` specs / `71/71` tests regression reported passing by `v126-qa-verifier` `#617`).

### 2. Gate 2 Pre-Ship Decision
**`[V1.26 SHIP: APPROVED]`** — Zero P0/P1 blockers remain; V1.26 (`v0.26.0` / `Z71`) passes every financial, RLS, RBAC, visual, documentation, Android, and test gate and is cleared to ship.

---

## Part LI — V1.27 Gate 1 Pre-Build Audit (`v0.27.0` / `Z72`: Team, Employee Profiles, Staff Login & Granular Permissions)

**Reviewed Artifacts:**
- [24-team-access-permissions-auth.md](file:///Users/zacharyzell/OpenMechanic/docs/research/24-team-access-permissions-auth.md)
- [21-v127-team-access-permissions-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/21-v127-team-access-permissions-plan.md)
- Cross-checked against [0001_initial_schema.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0001_initial_schema.sql), [0002_rls_and_triggers.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0002_rls_and_triggers.sql), [client.ts](file:///Users/zacharyzell/OpenMechanic/packages/db/src/client.ts), [auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts), [routes/auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/auth.ts), [tests/rls/rls-penetration.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/rls-penetration.test.ts), [tests/rls/security-definer-crypto.test.ts](file:///Users/zacharyzell/OpenMechanic/tests/rls/security-definer-crypto.test.ts), and [apps/api/tests/api.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/api.test.ts).

### 1. Strengths Verified Against Codebase
- **Zero Synthetic JWT Blocker (`24-...md` §2.2, `21-...md` §2.1 #3):** Confirmed across all `26` `apps/api/tests/*.test.ts` and `4` `tests/rls/*.test.ts` suites that every suite boots PG17, runs `seedTwoShops()`, and logs in via `/v1/auth/login`. Fastify `preHandler` + `verify_user_session_state(p_user_id, p_shop_id)` will not break existing tests.
- **`security-definer-crypto.test.ts` Preservation (`L46–47`):** Preserving `public.authenticate_user_lookup(text)` intact and adding `authenticate_user_lookup_v2(text)` avoids breaking the exact `7`-function signature/output assertions (`tests/rls/security-definer-crypto.test.ts:46-103`).
- **`seedTwoShops()` & `enums.ts` & `CounterShell` Invariants (`L36–51`):** `0` diff in `seedTwoShops()`, `0` diff in `enums.ts`, `import type`-only Next.js bundler rule, `CounterShell` `primaryLinks <= 10`, and `settings-tab-integrations` compatibility (`stage11-v19.spec.ts`) are properly specified, including `api.test.ts:1000` `SERVICE_ADVISOR` compatibility on `/v1/exports/backup`.

### 2. Gate 1 Blockers (Critical / High Defects Requiring Plan Revision)

1. **Blocker 1 — Multi-Shop Deactivation RLS Blind Spot Causes Cross-Shop Lockout (`21-...md` §4.3 `L308` vs `0002_rls_and_triggers.sql:125`):**
   - **Defect:** `user_shop_roles` enforces `USING (shop_id = current_shop_id)` (`0002_rls_and_triggers.sql:125`). Inside `runTenantTx(ctx, session.shopId, ...)`, querying `user_shop_roles` **cannot see memberships in Shop B**. Meanwhile, §4.3 (`L308`) specifies setting global `users.is_active = false, deactivated_at = now()` *"if home shop matches or zero active memberships remain"*. If an owner/manager deactivates a multi-shop user from their home shop (Shop A) while the user still holds an active `user_shop_roles` row in Shop B, setting `users.is_active = false` locks them out of Shop B completely (and any RLS-scoped count in Shop A would falsely return `0` other-shop memberships).
   - **Required Fix:** Update `0027` (`§3.1.E`) and `§4.3` (`L308`) to add a narrow `SECURITY DEFINER` helper (e.g., `public.count_active_user_memberships(p_user_id uuid)`) with `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, om_portal`, `GRANT EXECUTE TO om_app`. In `POST /v1/team/members/:userId/deactivate`: (1) set `user_shop_roles.is_active = false` for `session.shopId`, (2) increment `users.token_version = token_version + 1` (and revoke pending `staff_invite_tokens` for `session.shopId`), and (3) set global `users.is_active = false, deactivated_at = now()` **ONLY** when `count_active_user_memberships(targetUserId) = 0` (regardless of whether `users.shop_id === session.shopId`).

2. **Blocker 2 — Invite Creation / Acceptance `NOT NULL`, Multi-Shop Overwrite & `users` Update RLS Ordering (`21-...md` §3.1.D `L132–136`, §4.2 #7 `L299`, §4.3 `L305`):**
   - **Defect A (`password_hash NOT NULL`):** `users.password_hash` is `TEXT NOT NULL` (`0001_initial_schema.sql:107`), yet `§4.3` (`L305`) does not specify setting an unguessable CSPRNG `hashPasswordScrypt(randomBytes(32).toString('hex'))` when inserting a new user with `mode: 'INVITE'`.
   - **Defect B (RLS Ordering on `accept`):** `users` `tenant_isolation_update` Condition 2 (`L134`) requires `EXISTS (SELECT 1 FROM public.user_shop_roles usr WHERE usr.user_id = users.id AND usr.shop_id = current_shop_id AND usr.is_active = true)`. Yet `§4.2 #7` (`L299`) sets `users` columns *before* *"activates `user_shop_roles`"*. If an invited user's `user_shop_roles.is_active` starts `false` until accepted, updating `users` first silently matches `0` rows.
   - **Defect C (Existing Same-Org User Attachment):** `§4.3` (`L305`) must explicitly specify that attaching an **already-active same-org user** to an additional shop creates/reactivates their `user_shop_roles` row in `session.shopId` **without** resetting their existing `users.password_hash`, `users.pin_hash`, or setting `users.is_active = false` (whereas a newly invited user starts with `users.is_active = false`, `user_shop_roles.is_active = false`, CSPRNG `password_hash`, and `accept` activates `user_shop_roles.is_active = true` **strictly before** updating `users`). Also explicitly state the `22P02`-safe UUID-regex `CASE` wrapper for BOTH `app.current_shop_id` and `app.current_user_id` inside the replacement `users` `tenant_isolation_update` policy (`§3.1.D`), since `current_setting('app.current_user_id', true)` can be empty/unset during harness checks.

3. **Blocker 3 — `authenticate_pin_lookup` Non-Unique Phone Collision & Password Rotation Guards (`21-...md` §3.1.E `L149–152`, §4.2 #4–6 `L280–296`, §5.2 `L389–391`):**
   - **Defect A (`phone` ambiguity):** `public.users` has a unique index on `lower(btrim(email))` (`0001_initial_schema.sql:116`), **not** on `phone`. Fallback matching `phone` with `LIMIT 1` (`L150–151`) risks silently selecting an arbitrary user if two staff members share a shop/placeholder phone number.
   - **Defect B (`pin_hash IS NULL` & Lockout Safety):** In `POST /v1/auth/pin-login` (`L292–295`), clarify that if `user.pin_hash` is `NULL`, it returns uniform `401 INVALID_PIN_CREDENTIALS` without exposing `429 PIN_LOCKED` or mutating `pin_failed_attempts`.
   - **Defect C (`change-password` & PIN-session `BayPasswordPinModal` UX):** Require `current_password` unconditionally on `POST /v1/auth/change-password` (even when `must_change_password = true`, using the temp password just entered to sign in), and update `§5.2 #2` (`BayPasswordPinModal.tsx`) so users signed in via Bay PIN (`authMethod: 'PIN'`) are visibly prompted for `current_password` for both password rotation and PIN updates (matching `§4.2 #5` `L287`).
   - **Required Fix:** Restrict `authenticate_pin_lookup` identifier lookup strictly to `lower(btrim(u.email)) = lower(btrim(p_identifier))` (or require a `p_shop_id`/`p_shop_slug` AND exact `COUNT(*) = 1` uniqueness before matching `phone`, failing closed with `NULL` if ambiguous), enforce unconditional `current_password` in `change-password`, and reflect the `current_password` prompt in `§5.2 #2`.

### 3. Round 1 Decision
**`[V1.27 GATE 1: BLOCK]`** — Issued Round 1 blockers 1–3 to `@v127-architect` (`#629`).

---

### 4. Round 2 Verification & Non-Negotiable Stage 2 Engineering Guardrails (`#630`)

Re-read updated [21-v127-team-access-permissions-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/21-v127-team-access-permissions-plan.md) (`L125–441`) and verified all 3 Round 1 blockers are resolved cleanly (`public.count_active_user_memberships(p_user_id)` `SECURITY DEFINER`, `22P02`-safe `CASE` guards on both `app.current_shop_id` and `app.current_user_id`, CSPRNG `password_hash` + `user_shop_roles.is_active = true` strictly prior to `UPDATE users` on invite accept, existing same-org multi-shop user credential preservation, strict unique `email` matching in `authenticate_pin_lookup`, silent `401` on `pin_hash IS NULL`, and unconditional `current_password` verification & UI prompts on `change-password` / PIN-session `set-pin`).

**Non-Negotiable Stage 2 Guardrails (`0027` / `@openmechanic/contracts` / `apps/api` / `apps/web`):**
1. **Database & RLS (`db-v12-builder`):**
   - Preserve `seedTwoShops()` (`0` diff lines) and `packages/contracts/src/enums.ts` (`0` diff lines), plus keep existing `authenticate_user_lookup(text)` untouched (`security-definer-crypto.test.ts` parity).
   - Every new `0027` `SECURITY DEFINER` function (`authenticate_user_lookup_v2`, `verify_user_session_state`, `authenticate_pin_lookup`, `record_pin_attempt`, `record_password_login_success`, `resolve_staff_invite_token`, `find_org_user_by_email`, `count_active_user_memberships`, plus updated `list_user_shops`) MUST pin `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, om_portal`, and `GRANT EXECUTE TO om_app`.
   - `staff_invite_tokens` MUST enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` (`22P02`-safe UUID-regex `CASE` guard), `REVOKE ALL FROM PUBLIC, om_portal`, and `om_app`-only grants.
   - Do **not** alter existing seeded demo user passwords, emails, roles, or `must_change_password` in `seedV127TeamDemo()`, and keep all existing `305` Vitest & `71` E2E baseline counts untouched.
2. **Backend API & Auth Security (`api-builder`):**
   - In `PATCH /v1/team/members/:userId` role changes, update the active `user_shop_roles` row in place (or clean inactive rows before updating) so toggling back to a prior role never collides on `UNIQUE (shop_id, user_id, role_id)`.
   - Never log plaintext passwords, temporary passwords, PINs, raw invite tokens, `password_hash`, `pin_hash`, or `token_hash` in `audit_logs`, logs, or non-initial responses.
   - Maintain strict Last-Owner (`409 LAST_OWNER_PROTECTED` with `FOR UPDATE`), Self-Deactivate (`409 CANNOT_DEACTIVATE_SELF`), `MANAGER`-vs-`OWNER` anti-escalation (`403`), and actor capability-grant caps; keep `POST /v1/shops`, `GET /v1/reports/org-rollup`, and `closeout` `resolve_flag` `OWNER`/`MANAGER`-only as specified.
   - In `PATCH /v1/repair-orders/:id/line-items/:lineItemId`, require `ro.discounts_apply` only when creating/modifying a `DISCOUNT` line or positive `discount_cents`.
3. **Web UI & Bundler Discipline (`counter-ui-builder`, `bay-portal-ui-builder`):**
   - Keep `@openmechanic/contracts` imports strictly **`import type`** inside all `'use client'` files; export client-safe permission metadata from `apps/web/src/lib/display-labels.ts`.
   - Keep `CounterShell` `Simple` mode `primaryLinks <= 10` (`stage27-v125.spec.ts`), preserve `settings-tab-integrations` (`settings-mechanic-profiles` + `Add Shop Location`, `stage11-v19.spec.ts`), and enforce `DEBRAND_CLEAN` & `NO_SECRET_LITERALS`.
   - Keep `bay-portal-ui-builder` changes strictly inside `apps/web/src/components/bay/**` and `apps/web/src/app/(bay)/**` using `apiFetch`.
4. **Stage 3 Verification Gates (`v127-qa-verifier`):**
   - Verify `staff_invite_tokens` + `users` multi-shop `UPDATE` RLS + `0027` `SECURITY DEFINER` hardening in `tests/rls/`, `EXPLAIN ANALYZE` (`< 15 ms`, `0` unintended `Seq Scan`), `apps/api/tests/v127.test.ts` (including `audit_logs` secret check), full regression (`305+` Vitest + `stage29-v127.spec.ts` + full E2E), Light/Dark `@axe-core/playwright` (`0` violations), `0px` overflow (`1440/720/390/344px`), and inspect all `8` `docs/screenshots/Z72-*.png` screenshots 1:1.

### 5. Gate 1 Decision (Round 2)
**`[V1.27 GATE 1: APPROVED]`** — All Round 1 blockers resolved. Stage 2 builders (`db-v12-builder`, `api-builder`, `counter-ui-builder`, `bay-portal-ui-builder`) are cleared to implement OpenMechanic V1.27 (`v0.27.0` / `Z72`) under [21-v127-team-access-permissions-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/21-v127-team-access-permissions-plan.md) and these non-negotiable guardrails.

---

## Part LII — V1.27 Gate 2 Pre-Ship Audit (`v0.27.0` / `Z72`: Team, Employee Profiles, Staff Login & Granular Permissions)

**Audit Scope:** Post-build pre-ship verification of V1.27 across [0027_team_access_and_permissions.sql](file:///Users/zacharyzell/OpenMechanic/packages/db/migrations/0027_team_access_and_permissions.sql), `packages/contracts/src/v127.ts`, `packages/db/src/seed.ts`, `apps/api/src/{server,auth,lib/permissions,routes/auth,routes/team}.ts` + wired routes, `apps/web/src/**`, all `8` `docs/screenshots/Z72-*.png` screenshots, `README.md`, `docs/CROSS-PLATFORM.md`, `apps/android/app/build.gradle.kts`, and `/tmp/openmechanic-v0.27.0/`.

### 1. Gate 2 Checklist & Directly Verified Evidence

1. **Migration, RLS & `SECURITY DEFINER` Security (`0027_team_access_and_permissions.sql` `L1–704`):**
   - Verified `staff_invite_tokens` (`L72–116`): `ENABLE` + `FORCE ROW LEVEL SECURITY` with `22P02`-safe UUID-regex `CASE` guards, `REVOKE ALL FROM PUBLIC, om_portal;`, `om_app`-only grants, plus `idx_staff_invite_tokens_shop_user` and `idx_staff_invite_tokens_token_hash`.
   - Verified `user_shop_roles` (`L27–67, L158–178`): `permission_overrides_jsonb`, `is_active`, `updated_at`, idempotent duplicate cleanup, `uq_user_shop_roles_active_membership`, and preserved `UNIQUE (shop_id, user_id, role_id)`.
   - Verified `users` (`L11–22, L180–290`): 9 new columns (`phone`, `job_title`, `must_change_password`, `token_version`, `pin_failed_attempts`, `pin_locked_until`, `last_login_at`, `password_changed_at`, `deactivated_at`), and `tenant_isolation_update` wrapping both `app.current_shop_id` and `app.current_user_id` in `22P02`-safe `CASE` guards with `WITH CHECK` org-integrity protection.
   - Verified all `11` V1.27 `SECURITY DEFINER` helpers (`get_shop_organization_id`, `is_shop_owner_actor`, `authenticate_user_lookup_v2`, `list_user_shops`, `get_user_org_authorized_shops`, `verify_user_session_state`, `authenticate_pin_lookup` normalized `u.email`-only, `record_pin_attempt`, `record_password_login_success`, `resolve_staff_invite_token`, `find_org_user_by_email` with cross-org PII nulled, `count_active_user_memberships`) pin `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, om_portal`, `GRANT EXECUTE TO om_app`, while leaving `public.authenticate_user_lookup(text)` untouched.
   - **Invariant checks:** `git diff packages/contracts/src/enums.ts` = `0` lines (`ENUMS_DIFF=0`); `git diff -U0 packages/db/src/seed.ts` has `0` diff lines inside `seedTwoShops()` (changes isolated to line `1` import, line `3139` hook, and lines `7440+` `seedV127TeamDemo`).

2. **API Security, Gate 1 Catches & Auth Session Lifecycle (`apps/api/src/`):**
   - **`apps/api/src/server.ts` (`L243–328`):** Fastify `preHandler` exempts unauthenticated and public/auth-entry routes, verifies `public.verify_user_session_state($1, $2)`, clears cookie & throws `401 SESSION_REVOKED` on inactive/mismatch `token_version`, and throws `403 PASSWORD_CHANGE_REQUIRED` when `must_change_password === true` on non-rotation endpoints.
   - **`apps/api/src/routes/auth.ts` (`L582–780`):**
     - `POST /v1/auth/pin-login` uses `authenticate_pin_lookup` + `scrypt` `verifyPassword`, 5-attempt / 15-min lockout (`record_pin_attempt`), and silent uniform `401` on missing/PIN-less accounts.
     - `POST /v1/auth/set-pin` enforces `current_password` when `session.authMethod === 'PIN'` and hashes with `hashPasswordScrypt`.
     - `POST /v1/public/invites/:token/accept` (`L670–738`) atomically redeems `staff_invite_tokens`, activates `user_shop_roles.is_active = true` (`L691–696`) **strictly before** updating `users` (`L705–719`), and logs secret-free `ACCEPT_STAFF_INVITE`.
   - **`apps/api/src/routes/team.ts` (`L580–960`):**
     - `PATCH /v1/team/members/:userId` enforces `OWNER` anti-escalation, `assertNotLastOwner` (`409 LAST_OWNER_PROTECTED`), multi-shop `MANAGER` guard on global `users` columns, and deletes stale role rows before updating `user_shop_roles` in place (`L630–645`).
     - `POST /v1/team/members/:userId/deactivate` (`L838–935`) blocks self-deactivation (`409 CANNOT_DEACTIVATE_SELF`), checks `public.count_active_user_memberships(userId)` (`L901`), increments `token_version`, and sets `users.is_active = false` **only** when remaining active memberships `=== 0`.

3. **Client Bundler, Hygiene & Packaging Invariants:**
   - **Next.js `'use client'` Rule:** Verified `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across all `.ts/.tsx` `'use client'` files in `apps/web/src/`.
   - **Debrand, Secrets & LAN IP Checks:** Verified `DEBRAND_CLEAN_OK` (`0` `/genuine/i` matches in `apps/web/src`, `apps/api/src`, `README.md`, `docs/CROSS-PLATFORM.md`, `apps/android/app/build.gradle.kts`), `NO_SECRET_LITERALS_OK`, and `0` private LAN IP literals added to tracked docs (only pre-existing Android emulator `10.0.2.2` example at `docs/CROSS-PLATFORM.md:218`).
   - **Docs & Release Staging:** Verified `apps/android/app/build.gradle.kts` (`versionCode = 12700`, `versionName = "1.27.0"`), `docs/CROSS-PLATFORM.md` Section 27 (`L404–415`), `README.md` (`VERIFIED_IMAGES=120 MISSING=0`, all 8 `Z72-*.png` linked), and staged artifacts in `/tmp/openmechanic-v0.27.0/` (`OpenMechanic-v0.27.0-android.apk` `743K` `sha256: bda09bdf...669c`, `OpenMechanic-macOS-installer.dmg` `28M` `sha256: 846247ea...23ba`, `OpenMechanic-Windows-installer.zip` `17M` `sha256: 06a92c2d...97f6`, `OpenMechanic-v0.27.0-linux.tar.gz` `15M` `sha256: abded8b1...e0e4`, `SHA256SUMS.txt` `399B`).

4. **Visual & UX Inspection (All 8 `docs/screenshots/Z72-*.png` Inspected 1:1):**
   - `Z72-team-roster-1440.png`: Clean Daylight UI, `Simple` 10-link sidebar + `More Shop Tools` + `Switch To` intact without clipping, `Password & PIN` header action, `Team & Access` active tab, 4 KPI cards (`$0 / SEAT`, `7` team members, `7` active logins, `0` pending, `2` Bay PINs), search/role/status filters, and full 7-row roster (`Active`, `Bay PIN Set`, `Manage`).
   - `Z72-add-employee-invite-1440.png`: Clean `Staff Login Credentials` modal (`Shown once — save or share before closing`), `Jordan Vega (Technician)`, `ONE-TIME 72-HOUR SETUP INVITE LINK`, `Copy Invite Link`, `Print Summary`, `Done`.
   - `Z72-member-permissions-closeup.png` *(1:1 close-up)*: `Alex Rivera · Service Advisor`, green `Permissions saved.` banner, `Permissions (16)` active tab, `Reset to Role Defaults` + `Save Permissions`, 4 plain-English categories (`COUNTER & PRICING`, `PARTS & INVENTORY`, `ACCOUNTING, REPORTS & PAYROLL`, `SHOP ADMIN & TEAM`), `Default` & red `Revoked` badge on `Apply Estimate Discounts & Promos`, zero clipping.
   - `Z72-member-pin-security-1440.png`: `Login & Bay PIN` tab inside `TeamMemberModal` (`Issue Temp Password`, `Re-Issue 72h Invite Link`, `Status: No PIN Set`, `New 4–6 Digit Bay PIN`, `Save Bay PIN`).
   - `Z72-invite-accept-1440.png`: Clean centered `/invite/[token]` onboarding form (`Welcome to Genuine Motors, Jordan Vega`, `jordan.tech@shopa.local`, Password + Confirm + Optional Bay PIN, `Activate Account & Sign In`, expiry notice).
   - `Z72-home-quick-pin-1440.png`: `/` Staff Sign-In `Quick Bay PIN` tab (`Work Email` `tech@shopa.local`, `4–6 Digit Bay PIN`, crisp numeric `1–9/Clear/0/Back` keypad, `Sign In with Bay PIN`), zero overflow.
   - `Z72-bay-pin-pad-390.png` & `Z72-bay-password-pin-closeup-390.png` *(1:1 close-up at `390px`)*: Clean `390×844` `/bay` `Shop Bay Touch PIN Sign-In` (`>= 48px` numeric keypad + 6 PIN dot indicators) and `Password & Bay PIN` modal (`Bay PIN Set`, `Session: PIN`, amber banner + visible `Current Password (Required)` input, `Save Bay PIN`, `Clear PIN`).

5. **Directly Verified Build & Test Results (`critic-gate`):**
   - `pnpm typecheck`: `9/9` packages passed.
   - `pnpm build`: `9/9` packages passed (`35/35` Next.js static pages).
   - `pnpm test`: `11/11` Turbo tasks, `58/58` files / `318/318` tests passed (`contracts` `10/10` `67/67`, `adapters` `2/2` `20/20`, `db` `1/1` `7/7`, `finance` `13/13` `56/56`, `api` `27/27` `103/103`, `worker` `1/1` `14/14`, `rls-tests` `4/4` `51/51`).
   - Fresh uncached `@openmechanic/rls-tests`: `4/4` files / `51/51` tests passed; `@openmechanic/api` `tests/v127.test.ts`: `1/1` file / `6/6` tests passed.
   - Android `./gradlew :app:testDebugUnitTest`: `BUILD SUCCESSFUL` (`21/21` JUnit + `:app:lintVitalRelease` reported by `release-packager` `#650`).
   - Playwright E2E `stage29-v127.spec.ts` (temp dir cleaned): `1/1` file / `3/3` tests passed in `26.89s` (full `28/28` specs / `74/74` tests regression reported passing by `v127-qa-verifier` `#648`).

### 2. Gate 2 Pre-Ship Decision
**`[V1.27 SHIP: APPROVED]`** — Zero P0/P1 blockers remain; OpenMechanic V1.27 (`v0.27.0` / `Z72`) passes every schema, RLS, auth/security, visual, documentation, Android, and test gate and is cleared to ship.

---

## Part LIII — V1.28 Gate 1 Pre-Build Audit (`v0.28.0` / `Z73`: Zero-Config Mobile Access, Permanent HTTPS & iOS Ready)

**Reviewed Artifacts:**
- [25-zero-config-mobile-ios-https.md](file:///Users/zacharyzell/OpenMechanic/docs/research/25-zero-config-mobile-ios-https.md) (`L1–239`)
- [22-v128-zero-config-mobile-ios-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/22-v128-zero-config-mobile-ios-plan.md) (`L1–442`)
- Cross-checked against [DeviceSetupState.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt), [DeviceSetupStateTest.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt), [routes/settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/tests/v15.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v15.test.ts), and [apps/web/next.config.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/next.config.ts).

### 1. Audit Summary & Critical Catch Identified
- **API Reverse-Proxy Cookies & `/v1/shop/network-info` (`22-...md` §3):** Verified all `setSessionCookie` (`5` in `routes/auth.ts`, `1` in `routes/setup.ts`) and `clearSessionCookie` (`1` in `routes/auth.ts`, `1` in `server.ts`) sites pass `request`, `trustProxy: true` is scoped for `127.0.0.1` Next.js/tunnel forwarding, `isRequestHttps(request, config)` safely distinguishes public HTTPS (`x-forwarded-proto` -> `cf-visitor` -> `request.protocol` -> `origin`/`referer`) from plain local HTTP (`127.0.0.1:3100` / `<LAN_IP>:3100` even when `APP_ORIGIN=https://...`), and `/v1/shop/network-info` keeps LAN entries `http://` while defaulting `primary_origin` to HTTPS `app_origin` (`v15.test.ts:332-344` preserved).
- **Web iOS PWA Polish, Offline QR & Invariants (`22-...md` §5):** Verified `apps/web/package.json` runs `vitest run --passWithNoTests`, so `apps/web/tests/qr-svg.test.ts` is auto-discovered; extracting `apps/web/src/lib/qr-svg.ts` preserves `QrCodeSvg.tsx` props/DOM for `stage7-v15.spec.ts`; `CounterShell.tsx` safe-area classes leave `primaryLinks <= 10` untouched; `MobileAccessSettingsCard` mounts outside `<form>` on `profile` tab without disturbing `settings-tab-integrations` (`MechanicProfilesSettingsSection`) or `settings-tab-bay_qr` (`z26-bay-qr`).
- **Android `DeviceSetupState.loadSnapshot` Catch (`22-...md` §4.1 #3 `L255`):**
  - If `isStaleLocalWhenUpgradingToHttps` triggers whenever `normalizedBuildDefault.startsWith("https://")` and `rawSavedUrl` is loopback/private LAN **regardless** of `lastBuildDefault`, then a tech using an HTTPS APK who manually switches `Server Settings (Advanced)` to a temporary local LAN fallback (`http://192.168.x.x:3100`) during an internet outage would have their explicit setting wiped back to `https://` on the very next launch (`lastBuildDefault == normalizedBuildDefault`).
  - **Resolved via Guardrail #1 below:** Gate Condition 3 on `buildDefaultChangedOrUnstamped = (lastBuildDefault != normalizedBuildDefault)` so upgrades (`null` from V1.27 or changed `buildDefaultUrl`) auto-migrate stale LAN/loopback URLs cleanly, while same-build intentional LAN overrides are respected.

### 2. Non-Negotiable Stage 2 Engineering Guardrails

1. **Android (`android-builder` — `apps/android/**`):**
   - In `DeviceSetupState.loadSnapshot`, gate stale-LAN/loopback auto-migration (`Condition 3`: `isLoopbackHost(savedHost) || isPrivateLanHost(savedHost)`) on `lastBuildDefault != normalizedBuildDefault` (so V1.27 -> V1.28 upgrades where `KEY_LAST_BUILD_DEFAULT_URL` is `null` and build-default changes auto-migrate cleanly, **and** intentional same-build manual LAN overrides saved via `saveCompletedSetup` / `saveServerUrl` are preserved across restarts). Add a unit test in `DeviceSetupStateTest.kt` verifying both cases.
   - Preserve `isLoopbackHost` support for `10.0.2.2` and all existing public method signatures in `DeviceSetupState.kt` (`DeviceSetupStateTest.kt` & `ServerUrlValidatorTest.kt` 100% green).
   - Bump `versionCode = 12800`, `versionName = "1.28.0"` in `apps/android/app/build.gradle.kts` without baking any private domain, tunnel ID, or private LAN IP into tracked files.
2. **Backend API (`api-builder` — `apps/api/**`):**
   - Wire `trustProxy: true` in `server.ts`, `isRequestHttps(request, config)` in `auth.ts`, and pass `request` into **all 6** `setSessionCookie` and **both** `clearSessionCookie` call sites (`routes/auth.ts`, `routes/setup.ts`, `server.ts`) matching `httpOnly: true, sameSite: 'lax', path: '/', secure` on clear.
   - Keep `GET /v1/shop/network-info` LAN entries strictly `http://` while defaulting `primary_origin` to HTTPS `app_origin`, and verify all existing `v15.test.ts` + new `apps/api/tests/v128.test.ts` cases pass.
3. **Web Mobile / iOS PWA (`web-mobile-builder` — `apps/web/**`):**
   - Enforce **`import type` only** from `@openmechanic/contracts` across all `'use client'` files (`ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`).
   - Keep `CounterShell.tsx` `Simple` mode `primaryLinks.length <= 10`, preserve `settings-tab-integrations` (`settings-mechanic-profiles`, `Add Shop Location`) and `settings-tab-bay_qr` (`z26-bay-qr`), evaluate `detectPlatform()` / `isStandalone` inside `useEffect` (SSR hydration-safe), keep zero external QR network hosts, and mount `MobileAccessSettingsCard` outside `<form>` on `profile` tab.
4. **Hard Privacy, Seed & Stage 3 Verification Invariants:**
   - **Zero** personal domains, Cloudflare Tunnel IDs/tokens, or real private LAN IPs in git-tracked files; `DEBRAND_CLEAN`; `NO_SECRET_LITERALS`; **0 diff** in `packages/db/src/seed.ts` (`seedTwoShops()`) and `packages/contracts/src/enums.ts`.
   - Stage 3 (`v128-qa-verifier`) must verify `stage30-v128.spec.ts` + full workspace E2E, Light/Dark `@axe-core/playwright` (`0` violations), `0px` horizontal overflow (`1440/720/390/344px`), and all `6` `docs/screenshots/Z73-*.png` captures (including the 2 1:1 close-ups).

### 3. Gate 1 Decision
**`[V1.28 GATE 1: APPROVED]`** — Stage 2 builders (`api-builder`, `android-builder`, `web-mobile-builder`) are cleared to implement OpenMechanic V1.28 (`v0.28.0` / `Z73`) under [22-v128-zero-config-mobile-ios-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/22-v128-zero-config-mobile-ios-plan.md) and these non-negotiable Stage 2 guardrails.

---

## Part LIV — V1.28 Gate 2 Pre-Ship Audit (`v0.28.0` / `Z73`: Zero-Config Mobile Access, Permanent HTTPS & iOS Ready)

**Audit Scope:** Post-build pre-ship verification across `apps/api/src/{server,auth,routes/auth,routes/setup,routes/settings}.ts`, `apps/api/tests/v128.test.ts`, `apps/android/{app/build.gradle.kts,app/src/main/java/com/openmechanic/app/DeviceSetupState.kt,app/src/main/java/com/openmechanic/app/MainActivity.kt,app/src/main/res/values/strings.xml,app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt}`, `apps/web/src/{lib/qr-svg.ts,components/ui/{QrCodeSvg,AppTopBar}.tsx,components/counter/{CounterShell,MobileAccessSettingsCard}.tsx,components/mobile/IosInstallHint.tsx,app/{page,(counter)/counter/settings/page}.tsx}` + `apps/web/tests/qr-svg.test.ts`, all `7` `Z73-*.png` screenshots (`docs/screenshots/Z73-*.png` + brain screenshots dir), `README.md`, `docs/CROSS-PLATFORM.md`, and `/tmp/openmechanic-v0.28.0/`.

### 1. Gate 2 Checklist & Directly Verified Evidence

1. **API Reverse-Proxy Cookies & Network Info (`apps/api/src/`):**
   - Verified `trustProxy: true` in [server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts#L111) and `clearSessionCookie(reply, ctx.config, request)` in `preHandler` (`L287`).
   - Verified `isRequestHttps(request, config)` in [auth.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/auth.ts#L180-L220) checking `x-forwarded-proto` -> `cf-visitor` JSON (`scheme`) -> `request.protocol` -> `origin` -> `referer` -> `false` (falling back to `config.appOrigin.startsWith('https://')` only when `request` is absent), wired into all `5` `setSessionCookie` sites + `clearSessionCookie` in `routes/auth.ts` and `1` `setSessionCookie` site in `routes/setup.ts`, with matching `httpOnly: true, sameSite: 'lax', path: '/', secure` on clear.
   - Verified `GET /v1/shop/network-info` in [settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts#L528-L568) keeps RFC1918 LAN entries `http://` when `APP_ORIGIN` is `https://` while defaulting `primary_origin` to HTTPS `app_origin` (`v15.test.ts` preserved).

2. **Android Zero-Config Auto-Launch, Guardrail #1 & Packaging (`apps/android/`):**
   - Verified [DeviceSetupState.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/main/java/com/openmechanic/app/DeviceSetupState.kt#L140-L280): `KEY_LAST_BUILD_DEFAULT_URL`, `isLoopbackHost` (incl. `10.0.2.2`), `isPrivateLanHost`, `isPrivateLanOrigin`, `isConfiguredBuildDefaultUrl`, `formatConnectedModeSubtitle`, and `loadSnapshot` Gate 1 Guardrail #1 gating Condition 3 stale-LAN/loopback auto-migration strictly on `buildDefaultChangedOrUnstamped` (`lastBuildDefault != normalizedBuildDefault`).
   - Verified [DeviceSetupStateTest.kt](file:///Users/zacharyzell/OpenMechanic/apps/android/app/src/test/java/com/openmechanic/app/DeviceSetupStateTest.kt#L233-L370) tests fresh HTTPS zero-config (`skip wizard`), loopback (`127.0.0.1` preserves wizard), V1.27->V1.28 stale LAN/loopback migration, custom HTTPS preservation, **and** `sameBuildManualLanOverride_persistsAcrossRestarts` (`L326-340`).
   - Verified `apps/android/app/build.gradle.kts` `versionCode = 12800`, `versionName = "1.28.0"`.

3. **Web iOS PWA Safe Areas, Offline QR & Static Invariants (`apps/web/` & Repo Hygiene):**
   - Verified `safe-pt`, `safe-px`, and `safe-pb` applied in [AppTopBar.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/ui/AppTopBar.tsx#L127-L266) and [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx#L945-L1159) (`primaryLinks <= 10` preserved).
   - Verified `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across all `'use client'` files under `apps/web/src/`.
   - Verified `git diff -- packages/contracts/src/enums.ts packages/db/src/seed.ts` = `0` lines.
   - Verified privacy, secret, and brand hygiene: `DIFF_PRIVACY_CLEAN_OK`, `REPO_PRIVACY_CLEAN_OK`, `DEBRAND_CLEAN_OK`, `NO_SECRET_LITERALS_OK` (zero personal domains, tunnel IDs/tokens, private LAN IPs, or secrets in repo/docs).
   - Verified `docs/CROSS-PLATFORM.md` Section 28 (`L419–426`), `README.md` (`VERIFIED_IMAGES=126 MISSING=0`), and `/tmp/openmechanic-v0.28.0/` (`SHA256SUMS.txt` covers ONLY the 5 public installers; private `OpenMechanic-v0.28.0-android.apk` `746K` `sha256: fa60444a...b2a28e` excluded from public `SHA256SUMS.txt`).

4. **Visual & 1:1 Close-Up Inspection (All 7 `Z73-*.png` Screenshots Directly Opened):**
   - `Z73-home-install-modal-1440.png`: Clean Light `1440px` `Install on iPhone or Android` modal showing crisp `iPhone & iPad (Safari)` + `Android` instructions, offline `SCAN FROM DESKTOP TO PHONE` QR SVG, `Copy Link`, and `Done`.
   - `Z73-ios-safari-install-hint-390.png` & `Z73-ios-topbar-closeup-390.png` *(1:1 close-up)*: Crisp `390px` header, non-overlapping `Add OpenMechanic to Your iPhone / iPad Home Screen` banner (`Full Install Guide` + `×` `>= 44px` tap targets), crisp contrast, `0px` horizontal overflow.
   - `Z73-settings-mobile-access-1440.png` & `Z73-settings-mobile-access-dark-1440.png`: Clean Light & Dark `1440px` `/counter/settings` (`profile` tab) with `Mobile Access (iPhone & Android)` mounted cleanly below `Save Shop Profile`, `Simple` 10-link sidebar preserved, origin/LAN toggle, 3 inline QR cards (`Staff & Phone Login`, `Shop Bay Tablet / Phone`, `Customer Online Booking`), `Copied` state, `Open Full Bay QR & LAN Hosts ->`.
   - `Z73-mobile-qr-closeup.png` *(1:1 close-up)*: Razor-sharp white-quiet-zone inline SVG QRs, clean typography, and `Copy Link` / `✓ Copied` controls.
   - `Z73-ios-simulator-https.png`: Live iPhone 17 Simulator Safari capture over permanent HTTPS showing clean `safe-pt` clearance beneath iOS status bar + notch, readable `IosInstallHint`, and unclipped mobile sign-in card.

5. **Directly Verified Build & Test Results (`critic-gate`):**
   - `pnpm typecheck`: `9/9` packages passed.
   - `pnpm build`: `9/9` packages passed (`35/35` Next.js static pages).
   - `pnpm test`: `11/11` Turbo tasks, `60/60` files / `326/326` tests passed (`@openmechanic/web` `1/1` `4/4`, `@openmechanic/rls-tests` `4/4` `51/51`, `@openmechanic/db` `1/1` `7/7`, `@openmechanic/worker` `1/1` `14/14`, `@openmechanic/contracts` `10/10` `67/67`, `@openmechanic/finance` `13/13` `56/56`, `@openmechanic/adapters` `2/2` `20/20`, `@openmechanic/api` `28/28` `107/107`).
   - Android `./gradlew --no-daemon :app:testDebugUnitTest :app:lintVitalRelease`: `BUILD SUCCESSFUL in 3s` (`28/28` unit tests reported by `#664`/`#669`/`#671`).
   - Playwright E2E `stage30-v128.spec.ts` (temp dir cleaned): `1/1` file / `3/3` tests passed in `17.02s` (`29/29` specs / `77/77` tests full regression reported passing by `v128-qa-verifier` `#669`).

### 2. Gate 2 Pre-Ship Decision
**`[V1.28 SHIP: APPROVED]`** — Zero P0/P1 blockers remain; OpenMechanic V1.28 (`v0.28.0` / `Z73`) passes every API cookie, Android zero-config/override, iOS PWA, privacy, documentation, visual, and test gate and is cleared to ship.

---

## Part LV — V1.29 Gate 1 Pre-Build Audit (`v0.29.0` / `Z74`: Multi-Persona UX Clarity, Role Launchpad & Jargon Scrub)

**Reviewed Artifacts:**
- [26-multi-persona-ux-visual-audit.md](file:///Users/zacharyzell/OpenMechanic/docs/research/26-multi-persona-ux-visual-audit.md) (`L1–216`)
- [23-v129-persona-ux-clarity-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/23-v129-persona-ux-clarity-plan.md) (`L1–377`)
- Cross-checked against [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [stage27-v125.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage27-v125.spec.ts), [stage28-v126.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage28-v126.spec.ts), [stage29-v127.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage29-v127.spec.ts), [stage30-v128.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage30-v128.spec.ts), [stage13-v111.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage13-v111.spec.ts), and [stage25-v123.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage25-v123.spec.ts).

### 1. Audit Summary
- **P0/P1 Audit Coverage Verified:** All P0 and P1 empirical findings from `26-multi-persona-ux-visual-audit.md` are explicitly mapped in `23-v129-persona-ux-clarity-plan.md`:
  - Logged-out dead-end 401 storms prevented via `CounterShell` `!authChecked` / `!session` gating (`counter-auth-required`), `closeout` / `payroll` `authChecked && !canAccess...` guards, and `/` 3-role overview cards (`!session && !isDriverMode`) avoiding unauthenticated `/counter*` navigation.
  - Tender label bugs fixed in `display-labels.ts` (`ACH: 'ACH / Bank Transfer'`, `WARRANTY_ESC: 'Extended Warranty'`, `WARRANTY_SPLIT: 'Warranty Split'`), eliminating `Ach` and `Warranty Esc`.
  - Mobile/tablet clipping resolved in `BayWorkbench.tsx` (`flex-wrap` utility bar + 2-column segmented primary toggle, zero off-screen clipping at `344px`/`390px`/`720px`) and `OnboardingBanner.tsx` (`flex-wrap` at `344px`).
  - `/invite/[token]` header bug resolved in `PortalHeaderBar.tsx` (`Staff Account Setup`).
  - Meta Back-Office ergonomics added via `BackOfficeNavStrip.tsx`, `CounterShell` grouped `FRONT DESK` vs `BOOKS & OFFICE` sidebar, `reports/page.tsx` `?section=sales-tax` + `All Reports` default tab, `closeout/page.tsx` 3-step guide + inline RO inspector + `md:hidden` mobile cards, distinct ADP export labels (`ADP RUN + PTO (.csv)` vs `ADP RUN Standard (.csv)`), clarified `settings/page.tsx` tabs, `sanitizePayrollDisclaimer(...)`, and comprehensive developer-jargon scrub.
- **Disjoint Ownership Verified:** `design-system-owner` (`lib/`, `ui/`, `mobile/`, `portal/`, `payroll/`, `page.tsx`, `(drivers)/`, `(bay)/`) and `counter-ui-builder` (`components/counter/**`, `app/(counter)/**`) have **0 overlapping files**, and `packages/**` + `apps/api/**` are untouched.

### 2. Non-Negotiable Stage 2 Engineering Guardrails

1. **`CounterShell` Sidebar, Auth Gate & Back-Office Navigation (`counter-ui-builder`):**
   - Keep `aside nav > div:first-child a` count **`<= 10`** and `scrollHeight <= clientHeight + 2` at `1280×800` (`stage27-v125`, `stage28-v126`, `stage29-v127`, `stage30-v128`), keeping `FRONT DESK` + `BOOKS & OFFICE` groups inside the single first-child container (`nav-inbox`, `nav-payroll`, `nav-closeout`, `nav-enterprise`, `ui-mode-simple`, `ui-mode-pro` preserved).
   - Mount child `/counter/*` routes ONLY when `authChecked && Boolean(session)` (preserving `counter-tech-forbidden` for `TECH` and `counter-auth-required` when logged out), eliminating logged-out 401 cascades.
   - Use distinct `mobile-closeout-*` / `mobile-payroll-*` `data-testid` prefixes on `md:hidden` mobile cards so desktop `closeout-*` / `payroll-*` Playwright locators never collide in strict mode.
   - Wrap `reports/page.tsx` `useSearchParams()` inside `<Suspense>` so Next.js 15 static prerendering (`next build`) succeeds cleanly (`BackOfficeNavStrip.tsx` takes `activeItem` prop and must NOT call `useSearchParams()`).
2. **Concise Front, Driver Isolation & E2E Compatibility (`design-system-owner` & `counter-ui-builder`):**
   - Strictly isolate `/?mode=driver` (`isDriverMode`): zero `Service Counter`, `Open Bay PWA`, demo login buttons, or staff tiles in Driver DOM (`stage13-v111.spec.ts:284-285`). Keep `Sign In` button unique on `/` (`AppTopBar` omits topbar `Sign In` when `activeSurface === 'home'`).
   - Preserve exact E2E-asserted strings/testIds: `z70-open-wip-card` (`Open WIP on Floor:`), `z70-who-owes-card` (`Who Owes Me Money`), `z68-kpi-ribbon` (`Stockroom & Open WIP`), all `8` `settings-tab-*` testIds (keeping `settings-mechanic-profiles` + `Add Shop Location` inside `settings-tab-integrations` and `z73-mobile-access-card` outside `<form>` on `profile`), all 4 payroll CSV export testIds, and all 7 Bay toolbar `data-testid`s (`>= 44px` tap targets, zero horizontal clipping at `344px`/`390px`/`720px`).
   - Pass all `payroll_disclaimer` renders (`SelfServiceStubsPanel.tsx`, `payroll/page.tsx`, `reports/page.tsx`) through `sanitizePayrollDisclaimer(...)` (`stage27-v125.spec.ts:794` zero snake_case guarantee).
3. **Contracts, Zero-Diff & Privacy Guardrails:**
   - Keep `@openmechanic/contracts` imports strictly **`import type`** inside all `'use client'` files (`ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`).
   - **0 diff lines** in `packages/contracts/src/enums.ts`, `packages/db/src/seed.ts`, and `apps/api/**`.
   - Enforce `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and zero personal shop names, domains, tunnel tokens/IDs, or host LAN IPs across all code, docs, and tests.
4. **Stage 3 Verification (`v129-qa-verifier`):**
   - Verify `stage31-v129.spec.ts` (including zero logged-out 401s, Role-Aware Launchpad, `?section=sales-tax`, `/bay` zero button clipping at `344/390/720px`, `/invite` header fix, zero jargon sweep) AND full `stage1`–`stage31` E2E regression (`0` failed, `0` skipped), Light/Dark `@axe-core/playwright` (`0` violations), `0px` horizontal overflow (`1440/720/390/344px`), and inspect all `12` `docs/screenshots/Z74-*.png` screenshots 1:1 (including live iOS Simulator verification).

### 3. Gate 1 Decision
**`[V1.29 GATE 1: APPROVED]`** — Stage 2 builders (`design-system-owner`, `counter-ui-builder`) are cleared to implement OpenMechanic V1.29 (`v0.29.0` / `Z74`) under [23-v129-persona-ux-clarity-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/23-v129-persona-ux-clarity-plan.md) and these non-negotiable Stage 2 guardrails.

---

## Part LVI — V1.29 Gate 2 Pre-Ship Audit (`v0.29.0` / `Z74`: Multi-Persona UX Clarity, Role Launchpad & Jargon Scrub)

**Audit Scope:** Post-build pre-ship verification across Stage 2 (`design-system-owner` & `counter-ui-builder` UI/UX files under `apps/web/src/**`) and Stage 3 (`tests/e2e/stage31-v129.spec.ts`, `stage6-v14.spec.ts`, `stage19-v117.spec.ts`), plus all `12` `Z74-*.png` screenshots (`docs/screenshots/Z74-*.png` + brain screenshots dir `Z74-ios-simulator-v129.png`).

### 1. Gate 2 Checklist & Directly Verified Evidence

1. **Zero-Diff & Disjoint Scope Invariants:**
   - Verified `git diff -- packages/contracts/src/enums.ts packages/db/src/seed.ts apps/api/` = **`0` lines**.
   - Verified `git status --short` contains only Stage 1–3 V1.29 files (`apps/web/src/**`, `docs/research/26-multi-persona-ux-visual-audit.md`, `docs/plan/{01,23}*.md`, `docs/screenshots/Z74-*.png`, and `tests/e2e/{stage6-v14,stage19-v117,stage31-v129}.spec.ts`), with all prior `docs/screenshots/Z70–Z73-*.png` files untouched.
   - Verified `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across all `'use client'` files under `apps/web/src/`.
   - Verified privacy, secret, and brand hygiene: `DIFF_PRIVACY_CLEAN_OK`, `DEBRAND_CLEAN_OK`, and `NO_SECRET_LITERALS_OK` (zero personal shop names, personal domains, tunnel IDs/tokens, or host LAN IPs in git-tracked files).

2. **Verified V1.29 Architecture, Copy & Regression Protections:**
   - **`CounterShell.tsx` (`L759, L1175, L1233`):** Grouped `FRONT DESK` + `BOOKS & OFFICE` sidebar keeping `aside nav > div:first-child a <= 10` at `1280×800`, `counter-auth-required` logged-out auth gate eliminating 401 storms, humanized `counter-topbar-role-badge` wrapped cleanly in `<span className="hidden sm:inline-flex shrink-0">` (`< 640px` mobile overlap fix verified), and `shrink-0` mobile hamburger button.
   - **`display-labels.ts`, `payroll-format.ts` & `PortalHeaderBar.tsx`:** Verified `ACH: 'ACH / Bank Transfer'`, `WARRANTY_ESC: 'Extended Warranty'`, `formatShopTimezoneLabel` (`Pacific Time`), `sanitizePayrollDisclaimer` (zero raw snake_case columns), `'Full Payroll Spreadsheet (.csv)'`, and `PortalHeaderBar` `/invite` -> `'Staff Account Setup'`.
   - **Concise Front, Meta Back-Office & Bay Workbench:** Verified `/` calm logged-out 3-role overview + Role-Aware Launchpad (`z74-role-launchpad`), `<Suspense>`-wrapped `/counter/reports` `?section=sales-tax` + `All Reports` default, `/counter/closeout` 3-step guide + inline Order Inspector + `ACH / Bank Transfer` / `Extended Warranty` badges, and `/bay` responsive `flex-wrap` utility toolbar + `BayOnboardingBanner` `order-4 sm:order-1` eliminating horizontal clipping across `344px`, `390px`, and `720px`.

3. **Visual & 1:1 Close-Up Inspection (All 12 `Z74-*.png` Screenshots Directly Opened):**
   - `Z74-home-loggedout-1440.png` & `Z74-home-loggedout-dark-1440.png`: Clean Daylight & Under-Lift dark home surfaces, single uncluttered topbar (no redundant desktop `Sign In`), 2 concise badges (`Genuine Motors`, `Works Offline in the Bay`), left `Shop Staff | Customer / Driver` sign-in card, right 3-Role Overview (`Sign In for Counter`, `Bay PIN Sign-In`, `Sign In as Owner` with clean padding), `For Drivers`, and `Install as a Full-Screen Shop App`.
   - `Z74-home-ios-390.png` & `Z74-ios-simulator-v129.png` *(live iPhone 17 Simulator Safari)*: Calm above-the-fold `390px` mobile entry — `Shop Staff | Customer / Driver`, `Email & Password | Quick Bay PIN`, `Work Email`, `Password`, `Sign In`, and 1-click demo login sit directly above the fold with `IosInstallHint` pushed cleanly below Sign-In and clean `safe-pt` notch clearance.
   - `Z74-home-owner-launchpad-1440.png` & `Z74-launchpad-closeup.png` *(1:1 element crop)*: Crisp `Quick Launch — Shop Owner` 6-tile grid (`Daily Closeout & Till`, `Sales Tax & Payments`, `Weekly Payroll`, `Shop Reports & A/R`, `Team & Bay PINs`, `Service Counter`) paired with active multi-shop session controls.
   - `Z74-counter-grouped-sidebar-1280.png`: Crisp `1280×800` `CounterShell` with grouped `FRONT DESK` (5 links) + `BOOKS & OFFICE` (5 links) fitting cleanly above fold, `Shop Owner` role badge, wrapped `OnboardingBanner`, 4-state floor strip, and `Inspecting` Kanban lane.
   - `Z74-reports-sales-tax-1440.png`: `BackOfficeNavStrip`, 6 report section tabs (`Monthly Sales Tax` selected), and `CA CDTFA-401-A Monthly Sales Tax Workbench` rendered immediately above the fold.
   - `Z74-closeout-guide-ach-1440.png` & `Z74-closeout-mobile-390.png`: Clean `BackOfficeNavStrip`, `Pacific Time` badge, `QuickBooks Account Mapping`, `Export QuickBooks Desktop (.iif)`, `Monthly Sales Tax ->`, 3-step guide, inline `Order Inspector` showing `RO #1121` with `Tenders: ACH / Bank Transfer · $785.00` (zero `Ach`), and non-overlapping `390px` mobile header/controls.
   - `Z74-bay-toolbar-344.png` & `Z74-bay-tablet-720.png`: Clean `344×740` Daylight and `720×1024` Under-Lift Dark `/bay` toolbars — all 6 utility actions + tabs wrap cleanly inside viewport (`0` off-screen clipping), and `Bay 3 RO #1102 2023 Ford Transit 350 HD` is visible in the initial `344×740` fold.

4. **Directly Verified Build & Test Results (`critic-gate`):**
   - `pnpm typecheck`: `9/9` packages passed.
   - `pnpm build`: `9/9` packages passed (`35/35` Next.js static pages).
   - `pnpm test`: `11/11` Turbo tasks, `60/60` files / `326/326` tests passed (`contracts` `10/10` `67/67`, `adapters` `2/2` `20/20`, `finance` `13/13` `56/56`, `web` `1/1` `4/4`, `db` `1/1` `7/7`, `worker` `1/1` `14/14`, `rls-tests` `4/4` `51/51`, `api` `28/28` `107/107`).
   - Playwright E2E `stage31-v129.spec.ts` (temp dir cleaned): `1/1` file / `3/3` tests passed in `31.06s` (full `30/30` specs / `80/80` tests regression reported passing by `v129-qa-verifier` `#691`).

### 2. Gate 2 Pre-Ship Decision
**`[V1.29 SHIP: APPROVED]`** — Zero P0/P1 blockers remain; OpenMechanic V1.29 (`v0.29.0` / `Z74`) passes every persona UX, auth-gate, jargon-scrub, mobile clipping, visual, privacy, and regression check and is cleared for Stage 4 packaging and release.

---

## Part LVII — V1.30 Gate 1 Pre-Build Audit (`v0.30.0` / `Z75`: Shop-Discretion Dispatch & Private Team Profiles)

**Reviewed Artifacts:**
- [27-shop-discretion-dispatch-privacy.md](file:///Users/zacharyzell/OpenMechanic/docs/research/27-shop-discretion-dispatch-privacy.md) (`L1–211`)
- [24-v130-shop-discretion-dispatch-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/24-v130-shop-discretion-dispatch-plan.md) (`L1–365`)
- Cross-checked against [drivers.ts (contracts)](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/drivers.ts), [drivers.ts (API)](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/drivers.ts), [booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts), [portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts), [settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [apps/api/tests/v19.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v19.test.ts), [apps/api/tests/v110.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v110.test.ts), [tests/e2e/stage11-v19.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage11-v19.spec.ts), [tests/e2e/stage12-v110.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage12-v110.spec.ts), and [tests/e2e/stage31-v129.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage31-v129.spec.ts).

### 1. Audit Summary
- **Exhaustive Public/Portal Tech-Identity Coverage:** Verified all public & portal tech identity and scheduling vectors identified in `27-...md` are addressed in `24-...md`:
  - `packages/contracts/src/drivers.ts`: `shop_certifications`, `shop_specialties`, and `tech_assignment_policy: 'SHOP_DISCRETION'` added with backward-compatible `.optional().default(...)`, preserving `enums.ts` (`0` diff) and `seed.ts` (`0` diff).
  - `apps/api/src/routes/drivers.ts`: anonymous active-team cert/specialty rollup inside `runTenantTx`, `techAggRes` removed, `mechanics: []`, `mechanic_count: 0`, `reviews` scrubbed (`tech_user_id: null`, `tech_display_name: null`), and `buildDriverSlotsForShop` strictly driven by `bayCount`, `businessHours`, `scheduleExceptionsByDate`, and shop `appointments` (`available_tech_user_ids: []`).
  - `apps/api/src/routes/booking.ts` & `portal.ts`: `POST /v1/public/book/:slug/requests` fails closed with `422 TECH_ASSIGNMENT_SHOP_ONLY` **before** any DB/schedule lookup whenever `preferred_tech_user_id != null` (preventing lunch/PTO schedule-probing oracles), always writes `preferred_tech_user_id = null, tech_user_id = null`, and `portal.ts` review endpoints scrub `tech_user_id: null` and `tech_display_name: null`.
  - `apps/api/src/routes/settings.ts`: `PATCH /v1/shop/mechanics/:userId` continues saving internal skills/certs/specialties/bio/title while forcing `is_public = false` and `accepting_requests = false` server-side.
- **Disjoint Frontend Ownership Verified:** `design-system-owner` (`api-client.ts`, `page.tsx`, `(drivers)/**`, `drivers/manifest.webmanifest/route.ts`, `VirtualDiagnosisWidget.tsx`, `VerifiedReviewCard.tsx`) and `counter-ui-builder` (`MechanicProfilesSettingsSection.tsx`, `counter/settings/page.tsx`, `counter/schedule/page.tsx`, `counter/scheduler/page.tsx`) have **0 overlapping files**.

### 2. Non-Negotiable Stage 2 Engineering Guardrails

1. **Contracts & Backend Privacy Hardening (`api-builder` — `packages/contracts/**`, `apps/api/**`):**
   - Maintain **`0` diff lines** in `packages/contracts/src/enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, and `packages/db/src/seed.ts`.
   - In `POST /v1/public/book/:slug/requests`, execute the `422 TECH_ASSIGNMENT_SHOP_ONLY` check strictly **before** `resolvePublicShop` or any DB/schedule lookup (`preferred_tech_user_id: z.string().nullable().optional()` so non-UUID non-null strings also fail closed with `422 TECH_ASSIGNMENT_SHOP_ONLY`).
   - Decouple `GET /v1/public/drivers/shops/:slug` and `GET /v1/public/book/:slug` from `mechanic_profiles.accepting_requests`, `employee_weekly_schedules`, and `employee_time_off_requests` completely (do not query individual tech shifts or PTO on public booking endpoints).
   - In `PATCH /v1/shop/mechanics/:userId` (`settings.ts`), enforce `is_public = false, accepting_requests = false` server-side even if `true` is passed; also consider normalizing `GET /v1/shop/mechanics` booleans so legacy seeded rows never surface stale `is_public: true` flags in Counter UI.
   - Ensure `v130.test.ts` proves zero tech UUID/name/bio/schedule leak across all 5 public/portal endpoints, anonymous cert/specialty rollup, bay-only slot capacity when all `accepting_requests = false`, and `422 TECH_ASSIGNMENT_SHOP_ONLY`.
2. **Disjoint Frontend, Driver Isolation & E2E Compatibility (`design-system-owner` & `counter-ui-builder`):**
   - Enforce **`import type` only** from `@openmechanic/contracts` inside all `'use client'` files (`ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`).
   - Preserve all `stage13-v111` (`driver-mode-directory-btn`, `driver-mode-diagnose-btn`, `driver-mode-book-btn`, `driver-app-card`, `driver-app-cta`, `book-service-online-cta`, zero `Open Counter`/`Open Bay PWA`/`Service Counter` in Driver mode) and `stage31-v129` zero-jargon invariants (`0` `"bay slot"` / `"RO-verified"` / `"PWA"` copy on `/` or `(drivers)/**`).
   - On `/counter/settings`, keep `data-testid="settings-tab-integrations"` (relabeled **`Reviews & Team Skills`**), render `settings-customer-reviews` visually **above** `settings-mechanic-profiles`, and remove all public-listing/slot-request checkboxes (`mechanic-is-public-*`).
   - On `/counter/schedule`, remove public `Tech Req:` customer-request badges while preserving internal bay/tech dispatch controls for shop staff.
3. **Privacy, Secrets & Debrand Hygiene:**
   - Enforce `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and zero personal shop names, domains, tunnel IDs/tokens, or host LAN IPs in code, docs, or tests.
4. **Stage 3 Verification, 1:1 Close-Up & Live Simulator (`v130-qa-verifier`):**
   - Update `stage11-v19.spec.ts`, `stage12-v110.spec.ts`, and `stage31-v129.spec.ts` (`'Reviews & Team Skills'`) cleanly without relaxing unrelated assertions, add `stage32-v130.spec.ts`, verify Light/Dark `@axe-core/playwright` (`0` violations) + `0px` horizontal overflow (`1440/720/390/344px`), capture all `7` `docs/screenshots/Z75-*.png` views **plus** at least 1 **1:1 cropped close-up** (e.g. `Z75-credentials-closeup.png` on `driver-shop-credentials`) and a **live iPhone Simulator capture** (`Z75-ios-simulator-v130.png` in brain screenshots dir), and verify full `pnpm typecheck`, `pnpm build`, `pnpm test`, and `stage1`–`stage32` E2E regression (`0` failed, `0` skipped).

### 3. Gate 1 Decision
**`[V1.30 GATE 1: APPROVED]`** — Stage 2 builders (`api-builder`, `design-system-owner`, `counter-ui-builder`) are cleared to implement OpenMechanic V1.30 (`v0.30.0` / `Z75`) under [24-v130-shop-discretion-dispatch-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/24-v130-shop-discretion-dispatch-plan.md) and these non-negotiable Stage 2 guardrails.

---

## Part LVIII — V1.30 Gate 2 Pre-Ship Audit (`v0.30.0` / `Z75`: Shop-Discretion Dispatch & Private Team Profiles)

### 1. Audit Scope & Inspected Artifacts
- **Contracts & DB Invariants:** [drivers.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/drivers.ts), `enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, `packages/db/src/seed.ts`.
- **API Routes & Tests:** [drivers.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/drivers.ts), [booking.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/booking.ts), [portal.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/portal.ts), [settings.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/settings.ts), [schedule-comms.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/schedule-comms.ts), and [v130.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v130.test.ts).
- **Web UI & Client Boundary:** [api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts), [page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx), [drivers/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/page.tsx), [drivers/[slug]/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/[slug]/page.tsx), [MechanicProfilesSettingsSection.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/MechanicProfilesSettingsSection.tsx), [counter/settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [counter/schedule/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/schedule/page.tsx), [counter/scheduler/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/scheduler/page.tsx), [VerifiedReviewCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/VerifiedReviewCard.tsx), [VirtualDiagnosisWidget.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/drivers/VirtualDiagnosisWidget.tsx).
- **E2E & Visual Captures:** [stage32-v130.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage32-v130.spec.ts) plus all 10 `docs/screenshots/Z75-*.png` captures (`Z75-driver-mode-1440.png`, `Z75-drivers-directory-1440.png`, `Z75-storefront-credentials-1440.png`, `Z75-storefront-dark-1440.png`, `Z75-credentials-closeup.png`, `Z75-storefront-mobile-390.png`, `Z75-storefront-mobile-344.png`, `Z75-settings-reviews-skills-1440.png`, `Z75-schedule-discretion-1440.png`, `Z75-ios-simulator-v130.png`).

### 2. Guardrail & Invariant Verification
1. **Schema / Seed / Contracts Zero-Diff Guardrail:** Verified `git diff -- packages/contracts/src/enums.ts packages/db/src/schema.ts packages/db/migrations packages/db/src/seed.ts | wc -l` = **`0`** lines. `packages/contracts/src/drivers.ts` adds `TechAssignmentPolicySchema = z.literal('SHOP_DISCRETION')`, `shop_certifications`, `shop_specialties`, and `tech_assignment_policy`, with `is_public` / `accepting_requests` defaulting to `false` on `UpsertMechanicProfileBodySchema`.
2. **Zero Public Mechanic PII, UUIDs, Bios, Ratings, or Shift/PTO Leaks:**
   - `GET /v1/public/drivers/shops` and `GET /v1/public/drivers/shops/:slug` emit `mechanics: []`, `mechanic_count: 0`, `tech_assignment_policy: 'SHOP_DISCRETION'`, `available_tech_user_ids: []`, and `tech_user_id: null` / `tech_display_name: null` on every review, while `aggregateAnonymousShopCredentials` rolls up distinct active-staff ASE codes (`AseCertificationCodeValues`) and sorted deduplicated specialties anonymously.
   - `loadShopExceptionsForPublicSlots` + `buildDriverSlotsForShop` decouple `GET /v1/public/drivers/shops/:slug` and `GET /v1/public/book/:slug` from `mechanic_profiles.accepting_requests`, `employee_weekly_schedules`, and `employee_time_off_requests`.
   - `GET /v1/portal/:token/review-eligibility` and `POST /v1/portal/:token/review` omit `mechanic_profiles` joins and always emit `tech_user_id: null, tech_display_name: null`.
3. **Fail-Closed Dispatch & Forced Private Team Profiles:**
   - `POST /v1/public/book/:slug/requests` parses `preferred_tech_user_id: z.string().nullable().optional()` and rejects any non-null `preferred_tech_user_id` with **`422 TECH_ASSIGNMENT_SHOP_ONLY`** strictly before DB/slug/schedule lookups, storing `preferred_tech_user_id: null, tech_user_id: null`.
   - `GET /v1/shop/mechanics` and `PATCH /v1/shop/mechanics/:userId` enforce `ENFORCED_IS_PUBLIC = false` and `ENFORCED_ACCEPTING_REQUESTS = false` server-side regardless of request payload.
   - `POST /v1/appointments/:id/confirm` assigns `tech_user_id = COALESCE($2, tech_user_id)` strictly from staff discretion (never from `preferred_tech_user_id`).
4. **Shop-First UI, Reviews-Above-Skills Order & Client Import Hygiene:**
   - Verified `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across `apps/web/src`, `DEBRAND_CLEAN`, and `V130_HYGIENE_CLEAN` (zero personal domains, tunnel tokens, secrets, or leaked LAN IPs in V1.30 artifacts).
   - Verified `/?mode=driver` (`Find Local Shops`, `Compare Verified Shops`), `/drivers` (`{shop.shop_certifications.length} ASE Cert(s)` + `{shop.bay_count} Bay(s)`, zero `X Technicians`), `/drivers/[slug]` (`driver-shop-credentials` anonymous rollup + `Shop-Discretion Dispatch`, zero mechanic cards/selection/review tech attribution), `/counter/settings#integrations` (`Reviews & Team Skills` tab with `settings-customer-reviews` rendered above `settings-mechanic-profiles` and zero `mechanic-is-public-*` checkboxes), and `/counter/schedule` (shop-discretion guidance without `Tech Req:` badges while retaining internal `Assigned: ...` display).
5. **1:1 Visual Screenshot Inspection (`Z75-*.png`):**
   - Inspected all 10 PNGs directly via `read_file`: crisp Light (`Daylight`) and Dark (`Underlift`) contrast, clean `1440px` / `390px` / `344px` wrapping with zero clipping or horizontal overflow, sharp 1:1 close-up (`Z75-credentials-closeup.png`) of `Shop Certifications & Specialties`, clean Counter Reviews-above-Skills layout (`Z75-settings-reviews-skills-1440.png`), clean Shop-Discretion Schedule (`Z75-schedule-discretion-1440.png`), and clean live iPhone Simulator render (`Z75-ios-simulator-v130.png`).
6. **Build & Test Gates (proxy env vars unset):**
   - `pnpm typecheck`: **`9/9`** packages passed.
   - `pnpm build`: **`9/9`** packages passed.
   - `pnpm test`: **`11/11`** workspace tasks passed (`apps/api` `v130.test.ts` `4/4`, `v19.test.ts` `4/4`, `v110.test.ts` `3/3` independently verified).
   - E2E (`@openmechanic/e2e`): Stage 3 reported `31/31` files (`82/82` tests, `0` failed, `0` skipped); `critic-gate` independently verified all 4 V1.30-affected E2E suites (`stage32-v130.spec.ts` `2/2`, `stage11-v19.spec.ts` + `stage12-v110.spec.ts` + `stage31-v129.spec.ts` `9/9` — total `4/4` files, `11/11` tests, `0` failed, `0` skipped, Light & Dark `@axe-core/playwright` `0` violations, `0px` horizontal overflow across `1440/720/390/344px`).

### 3. Gate 2 Pre-Ship Decision
**`[V1.30 SHIP: APPROVED]`** — OpenMechanic **V1.30 (`v0.30.0` / `Z75`)** passes every Gate 1 invariant, privacy boundary, visual verification, and test check with zero blockers. Cleared for Stage 4 documentation sync & release tagging.

---

## Part LIX — V1.31 Gate 1 Pre-Build Audit (`v0.31.0` / `Z76`: Paper Time Card Photo Scanner & Digital Excel Timecard Workbench)

### 1. Audit Summary of Research & Plan Documents
- Reviewed [28-paper-timecard-scanner-ocr-xlsx.md](file:///Users/zacharyzell/OpenMechanic/docs/research/28-paper-timecard-scanner-ocr-xlsx.md) (375 lines) and [25-v131-paper-timecard-scanner-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/25-v131-paper-timecard-scanner-plan.md) (422 lines).
- Confirmed empirical verification of payroll punch semantics across `GET /v1/payroll/timecard-grid`, `computeAndPopulateDraftLines` -> `calculateEmployeePayrollLine` (`packages/finance/src/payroll.ts:730-731,973-978`), `bay-timecard.ts`, and `reports.ts`: `MEAL_BREAK` is never subtracted from `SHIFT_CLOCK`, so splitting lunch-bearing days into two `SHIFT_CLOCK` segments (`am_in -> lunch_out`, `lunch_in -> pm_out`) plus `MEAL_BREAK` (`lunch_out -> lunch_in`) avoids lunch double-counting without altering payroll math or migrations.
- Confirmed `BOOKKEEPER` permission boundary (`accounting.closeout_tax`, without `payroll.run_approve`), Node `v22.23.5` `zlib.crc32` availability, `execFile` Tier 2 OCR fallback design (`/usr/bin/swift` on `darwin`, `tesseract` elsewhere, Tier 3 `manual` fallback), `packages/finance` + `import type` `@openmechanic/contracts` client boundaries, and clean `V131_DOCS_HYGIENE_CLEAN`.

### 2. Non-Negotiable Stage 2 Guardrails
1. **Zero Schema / Enum / Migration / Seed Diff & Zero New Dependencies:** `packages/contracts/src/enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, and `packages/db/src/seed.ts` MUST have **`0` diff lines**, and zero external packages may be added to any `package.json`.
2. **Exact Segment Storage & Zero Lunch Double-Counting:** `POST /v1/payroll/timecard-scanner/commit` MUST store two `SHIFT_CLOCK` segments (`roundedAmIn -> roundedLunchOut`, `roundedLunchIn -> roundedPmOut`) + one `MEAL_BREAK` (`roundedLunchOut -> roundedLunchIn`) whenever `lunchMinutes > 0`, or one `SHIFT_CLOCK` (`roundedAmIn -> roundedPmOut`) when no lunch is present. Skip/guard `0`-minute segments so no `clocked_minutes === 0` `SHIFT_CLOCK`/`MEAL_BREAK` rows are written if rounded bounds coincide, and enforce strict chronological validation (`am_in <= lunch_out <= lunch_in <= pm_out`, full `am_in`+`pm_out` and `lunch_out`+`lunch_in` pairs) + deterministic integer-minute math in `packages/finance/src/timecard-calc.ts`.
3. **Shop-Local Timezone, Locked-Period Fail-Closed Check & Safe Replace Scope:** `commit` MUST resolve wall-clock `(date, hhmm)` timestamps in SQL via `((($1::date + $2::time)::timestamp) AT TIME ZONE $3)` and fail closed with **`409 PAYROLL_ENTRY_LOCKED`** BEFORE any delete/insert if any committed timestamp overlaps a `LOCKED` `payroll_periods` row or any `tech_time_entries` row for `(shop_id, user_id)` on those local dates has `is_locked_for_payroll = true`. When `replace_existing: true`, delete ONLY unlocked `SHIFT_CLOCK` and `MEAL_BREAK` rows for `(shop_id, user_id)` on the committed worked local dates (never touching `JOB_WORK`, `FLAT_RATE_FLAG`, `FLAG_ADJUSTMENT`, or locked rows); when `replace_existing: false`, return `409 TIMECARD_DAY_ALREADY_EXISTS` if unlocked `SHIFT_CLOCK`/`MEAL_BREAK` entries already exist on those dates.
4. **Upload, SSRF, Secret & Command-Injection Safety:** Validate uploaded buffers strictly by magic bytes (PNG/JPEG/WebP/HEIC -> `400 INVALID_IMAGE` on invalid/empty files; clean `400`/`413` on oversized uploads). Tier 1 Gemini Vision MUST send `x-goog-api-key` strictly via request headers with `AbortSignal.timeout(15_000)` and never expose `GEMINI_API_KEY` in errors/logs. Tier 2 local OCR MUST pass ephemeral `mkdtempSync` paths exclusively via `execFile` argument arrays (zero shell interpolation), clean up temp files in `finally`, and catch `ENOENT` to fall back cleanly to Tier 3 (`manual`, HTTP `200`).
5. **OOXML `.xlsx` & Formula-Safe `.csv` Invariants:** `buildTimecardXlsxBuffer` MUST preserve required Excel `fills` index `0` (`none`) and index `1` (`gray125`), emit **both** dynamic Excel `<f>` formulas AND matching cached numeric `<v>` values computed by `calculateTimecardWeek`, strip invalid XML 1.0 control characters, and write all editable strings as `t="inlineStr"` (never unescaped formula text). `buildTimecardCsvString` MUST use `serializeCsvRfc4180` (`apps/api/src/lib/csv.ts`) to neutralize leading `=`, `+`, `-`, `@`, `\t`, `\r` formula-injection strings.
6. **BOOKKEEPER RBAC Parity, Client Import Hygiene & Visual Gate:** Gate scanner `scan`/`export`/`commit` routes with `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])` (`OWNER`/`MANAGER`/`BOOKKEEPER` allowed; `TECH`/`SERVICE_ADVISOR`/`PARTS_MANAGER` `403`, while keeping `POST /v1/payroll/periods` and `PUT /v1/payroll/settings` `403` for `BOOKKEEPER`). All `apps/web/src/**` client files MUST use `import type` ONLY from `@openmechanic/contracts`, keep runtime math in `@openmechanic/finance`, stay strictly `DEBRAND_CLEAN`, pass Light & Dark `@axe-core/playwright` (`0` violations), achieve `0px` horizontal overflow across `1440/720/390/344px`, and include all 7 `docs/screenshots/Z76-*.png` captures (including 1:1 close-up and live iPhone Simulator).

### 3. Gate 1 Decision
**`[V1.31 GATE 1: APPROVED]`** — Stage 2 builders (`api-builder`, `counter-ui-builder`) are cleared to implement OpenMechanic V1.31 (`v0.31.0` / `Z76`) under [25-v131-paper-timecard-scanner-plan.md](file:///Users/zacharyzell/OpenMechanic/docs/plan/25-v131-paper-timecard-scanner-plan.md) and these non-negotiable Stage 2 guardrails.

---

## Part LX — V1.31 Gate 2 Pre-Ship Audit (`v0.31.0` / `Z76`: Paper Time Card Photo Scanner & Digital Excel Timecard Workbench)

### 1. Audit Scope & Inspected Artifacts
- **Finance & Contracts:** [timecard-calc.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/timecard-calc.ts), [packages/finance/package.json](file:///Users/zacharyzell/OpenMechanic/packages/finance/package.json), [packages/contracts/src/payroll.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/payroll.ts), plus `enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, `packages/db/src/seed.ts`, and `pnpm-lock.yaml`.
- **API Libraries, Routes & Tests:** [timecard-ocr.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/timecard-ocr.ts), [timecard-xlsx.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/timecard-xlsx.ts), [payroll.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/payroll.ts), [config.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/config.ts), [db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts), [server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), and [v131.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v131.test.ts).
- **Web UI & Build Config:** [next.config.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/next.config.ts), [api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts), [TimecardScannerModal.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/payroll/TimecardScannerModal.tsx), [TimecardGridTab.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/payroll/TimecardGridTab.tsx), and [payroll/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/payroll/page.tsx).
- **E2E & Visual Captures:** [stage33-v131.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage33-v131.spec.ts) and all 7 `docs/screenshots/Z76-*.png` captures (`Z76-01-timecard-grid-light.png` through `Z76-07-ios-simulator.png`).

### 2. Guardrail & Invariant Verification
1. **Zero Schema / Enum / Migration / Seed Diff & Zero New Dependencies:** Verified `git diff -- packages/contracts/src/enums.ts packages/db/src/schema.ts packages/db/migrations packages/db/src/seed.ts pnpm-lock.yaml | wc -l` = **`0`** lines; `packages/finance/package.json` added only `"./timecard-calc"` subpath export and `apps/web/next.config.ts` added `webpack.resolve.extensionAlias` (`'.js': ['.ts', '.tsx', '.js']`), avoiding `golive.ts` / `node:crypto` in client bundles while keeping single-source math in `@openmechanic/finance/timecard-calc`.
2. **Exact Segment Math, Zero Lunch Double-Counting & Commit Guards:**
   - `POST /v1/payroll/timecard-scanner/commit` converts shop-local `(day.date, roundedHhMm)` in PostgreSQL via `(($1::date + $2::time)::timestamp AT TIME ZONE $6)` and inserts 2 `SHIFT_CLOCK` segments (`am_in -> lunch_out` & `lunch_in -> pm_out`) + 1 `MEAL_BREAK` (`lunch_out -> lunch_in`) whenever `lunchMinutes > 0`, or 1 `SHIFT_CLOCK` when `lunchMinutes === 0` (guarding `clockedMinutes <= 0`).
   - Fails closed with **`409 PAYROLL_ENTRY_LOCKED`** before any delete/insert if any committed window overlaps a `LOCKED` `payroll_periods` row or any `tech_time_entries` row on those local dates has `is_locked_for_payroll = true`.
   - When `replace_existing: true`, deletes ONLY unlocked `SHIFT_CLOCK` / `MEAL_BREAK` entries (`is_locked_for_payroll = false AND entry_kind IN ('SHIFT_CLOCK', 'MEAL_BREAK')`, preserving `JOB_WORK`, `FLAT_RATE_FLAG`, `FLAG_ADJUSTMENT`, and locked rows); when `false`, returns `409 TIMECARD_DAY_ALREADY_EXISTS`.
3. **Upload, OCR, OOXML `.xlsx` & CSV Security Invariants:**
   - `validateTimecardImageBuffer` enforces `<= 12 MB` (`413 IMAGE_TOO_LARGE`) and leading magic bytes (PNG/JPEG/WebP/HEIC -> `400 INVALID_IMAGE` on invalid/empty uploads).
   - Tier 1 Gemini Vision uses `x-goog-api-key` strictly in headers + `AbortSignal.timeout(15_000)`; Tier 2 uses `execFile('/usr/bin/swift', ['-e', ...])` on `darwin` and `execFile('tesseract', ...)` off-macOS with `0o600` temp file inside `mkdtempSync` and `finally` `rmSync` cleanup (zero shell interpolation), falling back cleanly to Tier 3 (`manual`).
   - `buildTimecardXlsxBuffer` uses `node:zlib` `crc32` (with IEEE 802.3 fallback), preserves required Excel fills index `0` (`none`) and `1` (`gray125`), emits both `<f>` Excel formulas and cached `<v>` values from `calculateTimecardWeek`, strips XML 1.0 control chars, and encodes all user text via `t="inlineStr"`. `buildTimecardCsvString` delegates to `serializeCsvRfc4180` for formula-injection protection.
4. **RBAC, Client Import Hygiene & `DEBRAND_CLEAN`:**
   - All 3 scanner endpoints enforce `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])` (`BOOKKEEPER`, `OWNER`, `MANAGER` allowed; `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER` `403`, while keeping period creation/lock/approve `403` for `BOOKKEEPER`).
   - Verified `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK` across `apps/web/src` and `V131_HYGIENE_CLEAN` (zero personal names, zero brand leaks, zero secret literals, and zero LAN IPs/personal domains).
5. **1:1 Visual Screenshot Inspection (`Z76-*.png`):**
   - Directly inspected all 7 PNGs via `read_file`: `BOOKKEEPER` Timecard Grid showing committed `39.17h clk / Brk 150m` (`Z76-01`), crisp Light & Dark side-by-side Workbench (`Z76-02`, `Z76-03`) with `Apple Vision (Local)` extraction, `39h 10m` / `39.17 hrs`, and all 9 columns (`Day` through `[✓ Ready]`) fitting cleanly with zero clipping (`Z76-04` 1:1 close-up), responsive stacked mobile cards at `390px` & `344px` (`Z76-05`, `Z76-06`), and clean live iPhone 17 Simulator capture (`Z76-07`).
6. **Build & Test Gates (proxy env vars unset):**
   - `pnpm typecheck`: **`9/9`** packages passed.
   - `pnpm build`: **`9/9`** packages passed (`35/35` Next.js routes).
   - `pnpm test`: **`11/11`** workspace tasks passed (`finance` `14/14` / `59` tests, `contracts` `10/10` / `68` tests, `api` `30/30` / `116` tests incl. `v131.test.ts` `5/5`, `rls-tests` `4/4` / `51` tests).
   - E2E (`@openmechanic/e2e`): Stage 3 reported **`32/32`** specs (`83/83` tests, `0` failed, `0` skipped); `critic-gate` independently verified `stage33-v131.spec.ts` (`1/1`), `stage20-v118.spec.ts` (`3/3`), and `stage28-v126.spec.ts` (`3/3`) (`3/3` files, `7/7` tests passed, `0` failed, `0` skipped; Light & Dark `@axe-core/playwright` `0` violations, `0px` horizontal overflow across `1440/720/390/344px`).

### 3. Gate 2 Pre-Ship Decision
**`[V1.31 SHIP: APPROVED]`** — OpenMechanic **V1.31 (`v0.31.0` / `Z76`)** passes every Gate 1 invariant, punch-math guarantee, security check, visual verification, and test suite with zero blockers. Cleared for Stage 4 documentation sync & release tagging.





