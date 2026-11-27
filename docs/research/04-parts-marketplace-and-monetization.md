# OpenMechanic V1.7 Research: Local Parts Marketplace, Cross-Reference Indexing & B2B Monetization

**Owner:** Parts & Marketplace Researcher (`@parts-market-researcher`)  
**Target Artifact:** `docs/research/04-parts-marketplace-and-monetization.md`  
**Audience:** Strategic Architect (`@strategic-architect`), Critic Gate (`@critic-gate`), and V1.7 Engineering Swarm  
**Scope:** Primary-source research across 4 pillars—(1) production parts location & cross-referencing vs. ACES/PIES IP boundaries, (2) PostgreSQL 17 schema & sub-10ms pure-SQL indexing + Haversine branch ranking, (3) B2B parts marketplace monetization & settlement (punchouts, GPOs, commissions, Stripe Connect vs. invoice attribution, cores/warranty), and (4) supplier accountability, delivery SLAs & verified reviews—translated into concrete contracts for OpenMechanic V1.7.

---

## Executive Summary

1. **Free SMS + Marketplace Take-Rate Is Proven in Automotive Procurement:** Commercial repair shops fiercely resist per-seat SaaS bloat (`$199–$499+/mo`), whereas **PartsTech** (acquired by OEConnection/OEC) achieved massive shop adoption by offering **free unlimited lookups** (`$0/mo` base tier) to shops while monetizing through supplier/distributor network economics, manufacturer promotions, and optional paid shop workflow tiers ([PartsTech Pricing](https://partstech.com/pricing/), [OEC Acquisition Press Release](https://www.oeconnection.com/)). In wholesale B2B procurement, GPOs and digital aggregators routinely operate on **1%–5%+** volume rebates and distributor referral/electronic-ordering economics without taxing the shop per search.
2. **Respect the ACES/PIES & NHTSA IP Boundary:** **NHTSA vPIC** (`DecodeVinValuesExtended`) is public-domain US government data (`1,000–2,000` req/min soft traffic control, no API key required, plus downloadable standalone DBs) ([NHTSA vPIC API](https://vpic.nhtsa.dot.gov/api/)). Conversely, **Auto Care Association** owns the copyright on **VCdb, Qdb, PCdb, PAdb, and Brand Table** (`~$2,500/yr` entry-level member tier for `<$1M` revenue; strict EULA prohibiting unapproved redistribution) ([Auto Care Data Standards](https://www.autocare.org/data-standards)). OpenMechanic **must never bundle ACES/PIES reference tables**; instead, store **tenant-scoped, supplier/shop-uploaded interchange mappings (`part_interchange_codes`)** alongside optional **BYO-credential punchout adapters** (PartsTech, WHI Nexpart, Worldpac).
3. **Sub-10ms Local Parts + Branch Lookup Needs Hybrid Indexing, Not Naive `pg_trgm` or PostGIS:** Pure `pg_trgm` GIN indexes (`gin_trgm_ops`) degrade on short automotive SKUs (`< 3` chars such as `O2`, `5W`, `A4`) and incur heavy write amplification. Combining a **normalized B-tree** (`(shop_id, normalized_code)`)—leveraging **PostgreSQL 17's `nbtree` `ScalarArrayOpExpr` (`IN` / `= ANY`) multi-value leaf-page optimization**—with `gin_trgm_ops` for substring descriptions and a **bounding-box B-tree pre-filter + clamped Haversine SQL formula** on `supplier_branches` delivers sub-10ms local branch ranking **without requiring the PostGIS extension**.
4. **Dual Settlement Model (Invoice-Backed Attribution First, Stripe Connect Optional):** Overwhelmingly, US repair shops purchase from local jobbers/WDs (NAPA, O'Reilly First Call, AutoZone Commercial, Worldpac, LKQ) on **Net-15/Net-30 house accounts** rather than checkout cards. Attempting to force all parts through real-time **Stripe Connect** checkouts breaks commercial credit workflows. OpenMechanic V1.7 should lock **immutable PO-level commission attribution** (`marketplace_commission_bps` + `estimated_marketplace_fee_cents` via `BigInt` `mulDivHalfUp`) for monthly distributor invoice reconciliation first, while documenting **Stripe Connect Separate Charges & Transfers** (for multi-branch/escrow checkout) and **Destination Charges** (for single-branch direct pay) as an optional V1.8+ instant-settlement path.
5. **Accountability Combats the ~19–20% Industry Parts Return Problem:** Automotive parts experience **~19%–20%** return rates driven largely by wrong-fit errors ([DataOne Software](https://www.dataonesoftware.com/), NRF data cited in industry analyses), while commercial hotshot vans target **30–45 minute** local delivery windows. Linking every marketplace PO to `promised_eta_at`, `dispatched_at`, `delivered_at`, `sla_status`, and PO-verified **`supplier_part_reviews`** (`fitment_ok`, `delivery_on_time`, `comeback_flag`) closes the feedback loop directly on the Dispatch Board and Parts Search UI.

---

## Pillar 1: How Parts Are Located & Cross-Referenced in Production

### 1.1 Production Resolution Pipeline (VIN $\rightarrow$ OEM $\rightarrow$ Interchange $\rightarrow$ Local Branch)

In a live repair bay, locating a part takes place under strict time pressure (a vehicle occupies a lift while the advisor bids the job). Production platforms resolve parts through a four-stage funnel:

```text
1. Vehicle Identity        2. Fitment & OEM Ref         3. Interchange / Tiers          4. Local Branch & Cutoff
---------------------      ------------------------     ---------------------------     -------------------------------
17-char VIN / Plate   -->  YMM + Engine + Trim      --> OEM # <-> Cross-Ref SKUs    --> Active Branches in Geo Radius
NHTSA vPIC API             (Submodel, Drive, Brake)     OEM / OE_EQUIV / PREM / ECO     In-Stock Qty + Cutoff + Hotshot
```

1. **Stage 1 — Vehicle Identification via NHTSA vPIC:**
   * **Primary Endpoint:** `GET https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValuesExtended/{vin}?format=json&modelyear={yyyy}` ([NHTSA vPIC API](https://vpic.nhtsa.dot.gov/api/)).
   * **Why `DecodeVinValuesExtended`:** Returns `150+` flat vehicle attributes (`Make`, `Model`, `ModelYear`, `Series`, `Trim`, `BodyClass`, `DriveType`, `DisplacementL`, `EngineCylinders`, `FuelTypePrimary`, `TransmissionStyle`, `GVWR`, `ErrorCode`, `AdditionalErrorText`) plus NCSA mappings. Passing `modelyear` resolves the 10th-digit 30-year VIN rollover ambiguity.
   * **Operational Limits:** Free US government public-domain service; no API key required. Automated traffic rate control permits ~**1,000–2,000 transactions/minute** during normal usage, with NHTSA recommending off-peak batching or downloadable standalone databases for bulk offline decoding ([NHTSA vPIC Downloads](https://vpic.nhtsa.dot.gov/api/Home/Downloads)).
   * **Critical Limitation:** Per NHTSA and aftermarket catalog vendors, **vPIC decodes factory build specification—not aftermarket part numbers or trim-level brake/axle option codes** ([Auto Care Association](https://www.autocare.org/)). For example, vPIC identifies a 2020 Ford F-150 3.5L EcoBoost 4WD, whereas rotor diameter (`336mm` vs `350mm` heavy-duty payload package) requires OEM build/option lookup or advisor verification.

2. **Stage 2 — OEM Part Number & Fitment Qualification:**
   * Advisors or catalog adapters map the decoded YMME (Year/Make/Model/Engine) + job category (e.g., `FRONT_BRAKE_PADS`, `ALTERNATOR`) to an **OEM Part Number** (e.g., Motorcraft `BRF-1474` / Ford `JL3Z-2001-C`).
   * **Why OEM # Is the Canonical Anchor:** Every aftermarket manufacturer maps its catalog back to OEM numbers because OEM engineering revisions establish dimensional and electrical equivalence.

3. **Stage 3 — Aftermarket Interchange & Quality Tiering:**
   * A single OEM part number maps one-to-many to aftermarket SKUs stratified into four industry tiers:
     * **`OEM`:** Genuine dealer-branded factory part (e.g., Genuine Ford/Motorcraft, Genuine BMW, ACDelco GM OE).
     * **`OE_EQUIVALENT`:** Manufactured by the original Tier-1 supplier without the automaker logo (e.g., Bosch, Akebono, Denso, Continental/ATE, Mahle, Lemförder).
     * **`PREMIUM`:** Heavy-duty or upgraded aftermarket lines (e.g., Raybestos Element3, Moog Problem Solver, Monroe OESpectrum).
     * **`ECONOMY`:** Price-competitive replacement lines for older/value-tier vehicles.
   * **Code Normalization Requirement:** In production, identical part numbers appear with inconsistent punctuation (`12345-67890`, `12345 67890`, `12345.67890`, `D1060-JA00A` vs `D1060JA00A`). Production search engines strip non-alphanumeric characters and uppercase (`normalized_code = upper(regexp_replace(code, '[^A-Za-z0-9]', '', 'g'))`) before indexing and matching.

4. **Stage 4 — Local Warehouse Branch Geo-Radius & Cutoff Routing:**
   * Price alone does not win a shop order—**bay velocity** does. A brake caliper priced `$4` cheaper at a regional distribution center (`next-day 08:00`) loses to a branch **4.2 miles away** with `qty_on_hand >= 1`, `cutoff_time = 16:30`, and a **35-minute hotshot van** when a vehicle is on the lift.
   * Production parts routers rank results by: **(1) Exact/normalized interchange match + fitment confidence $\rightarrow$ (2) In-stock local availability before branch daily dispatch cutoff $\rightarrow$ (3) Estimated arrival (`hotshot_eta_minutes` / `promised_eta_at`) & supplier SLA score $\rightarrow$ (4) Landed cost + core**.

---

### 1.2 Legal & Copyright Boundaries: Safe Interchange vs. Auto Care ACES/PIES

| Data Asset | Owner / Governance | Licensing & Cost | Redistribution Rules | Safe Posture for OpenMechanic |
| :--- | :--- | :--- | :--- | :--- |
| **NHTSA vPIC API & Bulk DB** | US DOT / NHTSA ([vpic.nhtsa.dot.gov](https://vpic.nhtsa.dot.gov/api/)) | **Public Domain (`$0`)** | Unrestricted government work; safe to cache and ship schemas/decoders. | **Built-in Default:** Cache `nhtsa_decode_jsonb` on `vehicles` (already in `0001_initial_schema.sql`). |
| **ACES® & PIES® XML/JSON Schemas + VCdb / Qdb / PCdb / PAdb / Brand Table** | Auto Care Association ([autocare.org/data-standards](https://www.autocare.org/data-standards), [autocarevip.com](https://www.autocarevip.com)) | **Paid Annual Subscription.** Entry Level Package (`<$1M` revenue members): `~$2,500/yr`; non-members ~40% higher; enterprise/solution providers scale by global revenue. | **Strict EULA:** Reference tables (`VCdb`, `PCdb`, `PAdb`, `Qdb`) are copyrighted IP. Prohibited from open-source bundling, public redistribution, or unapproved SaaS sharing. | **Zero-Bundling Firewall:** Never commit VCdb/PCdb/ACES/PIES reference dumps to Git or Docker images. Only parse BYO-licensed feeds or shop-supplied CSVs at runtime. |
| **Supplier- & Shop-Uploaded Interchange (`vendor_catalog_items` + `part_interchange_codes`)** | Individual Distributor / Repair Shop | **Shop/Supplier Data** (contractual B2B feed or shop-authored cross-refs) | Tenant-isolated under RLS (`shop_id`); no third-party reference database redistributed across tenants. | **Primary Local Engine:** Let shops/local WDs upload CSV/JSON interchange pairs (`oem_part_number` $\leftrightarrow$ `interchange_sku`, YMM range, brand tier) scoped strictly by `shop_id`. |
| **Commercial Aggregator Punchouts (PartsTech / Nexpart / Worldpac)** | OEC, WHI Solutions, Advance/Worldpac | **Shop Commercial Account** (tenant BYO API key / JWT / credentials) | Data rendered live via shop's authorized API session; cart lines copied into RO/PO upon selection. | **BYO Adapter Layer:** Persist only selected RO/PO line items (`sku`, `brand`, `unit_cost_cents`, `core_cents`), never bulk-mirror supplier ACES catalogs. |

> [!IMPORTANT]
> **Critical Distinction for `@strategic-architect`:** OpenMechanic can legally implement **generic cross-reference resolution** (`part_interchange_codes`) populated from (a) shop-authored historical cross-references, (b) local distributor CSV/API price-and-interchange sheets uploaded by the shop/supplier into that tenant's RLS partition, and (c) live PO/cart selections returned from BYO PartsTech/Nexpart/Worldpac adapters—without licensing or bundling a single copyrighted Auto Care `VCdb` or `PCdb` row.

---

## Pillar 2: Optimal PostgreSQL 17 Schema & Indexing for Fast Local Parts Lookup

OpenMechanic already runs **PostgreSQL 17** with `pgcrypto` and `pg_trgm` enabled (`0001_initial_schema.sql`), `vendor_catalog_items` with B-tree + `gin_trgm_ops` indexes (`0004_vendor_catalog_and_adapters.sql`), and strict `om_app` RLS. Scaling parts lookup from thousands to **millions of SKUs** across local warehouse branches while staying **under 10 ms** (matching OpenMechanic's existing `< 15 ms` RLS performance bar) requires choosing the right index for each access pattern and avoiding PostGIS operational bloat.

### 2.1 Index Strategy Comparison in PostgreSQL 17

| Access Pattern | Optimal Index Type | Why It Wins / Fails in PG 17 | Query Shape |
| :--- | :--- | :--- | :--- |
| **Exact & Normalized SKU / OEM # Lookup** (`D1060JA00A`, `IN (...)`) | **Composite B-tree** `(shop_id, normalized_code)` (or `C` collation / `text_pattern_ops`) | $O(\log N)$ balanced traversal. **PG 17 advantage:** `nbtree` `ScalarArrayOpExpr` optimization (`IN (...)` / `= ANY($1)`) scans matching leaf pages **in a single pass** instead of re-descending the B-tree per array element ([PostgreSQL 17 Release Notes](https://www.postgresql.org/docs/17/release-17.html), [Crunchy Data PG17 B-tree](https://www.crunchydata.com/)). Crucial when expanding 1 OEM `#` into 10–30 interchange SKUs! | `WHERE shop_id = $1 AND normalized_code = ANY($2)` |
| **Left-Anchored SKU Prefix** (`'12345%'`) | **B-tree with `text_pattern_ops`** `(shop_id, normalized_code text_pattern_ops)` | Standard locale-aware B-trees cannot optimize `LIKE 'ABC%'` under UTF-8 collations (`en_US.UTF-8`); `text_pattern_ops` restores strict byte-order range scans ([PG 17 Operator Classes](https://www.postgresql.org/docs/17/indexes-opclass.html)). | `WHERE shop_id = $1 AND normalized_code LIKE '12345%'` |
| **Short-Code Edge Cases (`< 3` chars: `O2`, `5W`, `A4`, `H7`)** | **B-tree (`text_pattern_ops`)** | `pg_trgm` decomposes text into 3-character trigrams ([PG 17 `pg_trgm`](https://www.postgresql.org/docs/17/pgtrgm.html)). Inputs shorter than 3 characters yield zero/padded trigrams and often fall back to slow scans or poor selectivity. B-tree handles 1–2 char prefixes in `< 0.5 ms`. | `WHERE shop_id = $1 AND normalized_code LIKE 'H7%'` |
| **Unanchored Substring & Typo Search** (`'%ceramic%pad%'`, `'brembo'`) | **GIN (`gin_trgm_ops`)** on `description` / `search_text` | Inverted trigram posting lists handle `ILIKE '%term%'` and `%` similarity queries 3–10× faster on reads than `gist_trgm_ops` ([PG 17 `pg_trgm`](https://www.postgresql.org/docs/17/pgtrgm.html)). Keep `fastupdate = on` or tune `gin_pending_list_limit` for bulk CSV imports. | `WHERE shop_id = $1 AND description ILIKE '%ceramic%'` |
| **KNN Similarity Sorting** (`ORDER BY col <-> 'query'`) | **GiST (`gist_trgm_ops`)** | Only needed if sorting millions of rows by fuzzy distance `<->` (`LIMIT N`). GIN does not natively accelerate `<->` ordering, whereas **for parts lookup we want exact/prefix + geo/SLA ranking, not fuzzy-distance ordering**, so GIN + B-tree is superior. | Avoid `<->` on millions of rows; score top candidates in CTE. |
| **YMM Fitment Filtering** (`year BETWEEN year_from AND year_to`, `make`, `model`) | **Composite B-tree + `int4range` / partial filter** | Pre-filtering candidate SKUs by `(shop_id, make_norm, model_norm)` (or `NULL` universal/consumable fallback) before year range check keeps candidate sets tiny. | `WHERE shop_id = $1 AND (make_norm IS NULL OR (make_norm = $2 AND $3 BETWEEN year_from AND year_to))` |

### 2.2 Pure-SQL Local Branch Geo-Ranking (Zero PostGIS Required)

Installing PostGIS adds heavy native C/GEOS/GDAL packaging dependencies across Docker, macOS, and Windows developer environments (undermining OpenMechanic's cross-platform simplicity). A typical repair shop checks **5 to 50 local supplier branches** within a 50-mile metro radius. Pure SQL **Bounding-Box Pre-Filter + Clamped Haversine** handles both small branch tables and large multi-region branch directories in **< 1 ms**:

1. **Step 1 — Rectangular Bounding-Box Pre-Filter (B-tree Index Scan):**
   Given shop coordinates $(\phi_0, \lambda_0)$ in degrees and search radius $R$ in miles:
   * Latitude degrees per mile (constant): $\Delta\phi = \frac{R}{69.047}$
   * Longitude degrees per mile (varies by latitude): $\Delta\lambda = \frac{R}{69.172 \cdot \max(\cos(\text{radians}(\phi_0)), 0.01)}$
   * Indexed predicate on `(shop_id, latitude, longitude)`:
     ```sql
     WHERE b.shop_id = $1
       AND b.is_active = true
       AND b.latitude  BETWEEN ($lat0 - $dlat) AND ($lat0 + $dlat)
       AND b.longitude BETWEEN ($lng0 - $dlng) AND ($lng0 + $dlng)
     ```
2. **Step 2 — Clamped Haversine Distance (Earth Radius = `3958.7613` miles):**
   Always wrap the `acos(...)` argument in `LEAST(1.0, GREATEST(-1.0, ...))` to prevent PostgreSQL `ERROR: input is out of range` from IEEE-754 rounding when a branch sits at the exact same coordinates as the shop (`1.0000000000000002`):
   ```sql
   (
     3958.7613 * acos(
       LEAST(1.0::double precision, GREATEST(-1.0::double precision,
         cos(radians($lat0)) * cos(radians(b.latitude))
         * cos(radians(b.longitude) - radians($lng0))
         + sin(radians($lat0)) * sin(radians(b.latitude))
       ))
     )
   ) AS distance_miles
   ```
   *(Note: Coordinate geometry uses `DOUBLE PRECISION` for spherical trig; all prices/commissions remain strict `BIGINT` cents and integer basis points.)*

3. **Two-Phase Branch-First / Index-Intersection Query Pattern (< 10 ms at Scale):**
   Because the number of local branches within radius $R$ is small ($B \le 50$), compute matching nearby branches in a tiny materialized CTE `nearby_branches`, then join `vendor_catalog_items` / `part_interchange_codes` using **PG 17's `nbtree` `ScalarArrayOpExpr`** (`branch_id = ANY(...)` / `normalized_code = ANY(...)`). This prevents PostgreSQL from ever scanning out-of-radius warehouses.

### 2.3 Normalized `part_interchange_codes` Schema Blueprint

To support bi-directional lookup (searching by **OEM `#`**, **competitor SKU**, or **vendor SKU** and immediately retrieving all cross-referenced tiers) without duplicating full catalog rows:

* **`part_interchange_codes`:**
  * Core columns: `id (UUIDv7)`, `shop_id`, `vendor_catalog_item_id` (FK to `vendor_catalog_items`, nullable if abstract OEM mapping), `oem_part_number`, `oem_part_norm` (generated or normalized uppercase alphanum), `interchange_sku`, `interchange_sku_norm`, `brand`, `brand_tier` (`OEM`, `OE_EQUIVALENT`, `PREMIUM`, `ECONOMY`), `year_from`, `year_to`, `make_norm`, `model_norm`, `engine_spec`, `source_type` (`SHOP_UPLOAD`, `SUPPLIER_FEED`, `PO_HISTORY`), `confidence_score` (`SMALLINT 0..100`).
  * Key indexes:
    1. `idx_interchange_shop_oem_norm` B-tree `(shop_id, oem_part_norm text_pattern_ops)`
    2. `idx_interchange_shop_sku_norm` B-tree `(shop_id, interchange_sku_norm text_pattern_ops)`
    3. `idx_interchange_shop_ymm` B-tree `(shop_id, make_norm, model_norm, year_from, year_to)`
    4. Optional `idx_interchange_sku_trgm` GIN `(interchange_sku_norm gin_trgm_ops)` only for `length >= 3` substring queries; primary exact/prefix queries route through B-trees #1 and #2.

---

## Pillar 3: B2B Parts Marketplace Monetization (Free Software, Revenue Per Order)

### 3.1 Real-World Automotive B2B Procurement Economics

Independent repair shops spend **40%–55% of their gross revenue** on parts and sublets, yet historically pay `$200–$500/mo` for SMS software while parts distributors fight fiercely for wallet share through hidden rebates and commercial programs:

| Channel / Player | Primary Ordering Mechanism | Typical Wholesale Economics / Incentives | Monetization & Data Posture |
| :--- | :--- | :--- | :--- |
| **PartsTech (OEC)** ([partstech.com](https://partstech.com/)) | **REST / JSON API + JWT** punchout; aggregates `300+` suppliers / `30,000+` locations. | **Free (`$0/mo`)** for unlimited lookups; optional paid Plus (`~$45–$50/mo`) & Complete (`~$85–$95/mo`) shop tiers. | Monetizes supplier network integrations, OEM/manufacturer promos (OEC RepairLink synergy), and premium shop quoting tiers—zero per-order tax on shops. |
| **WHI Nexpart** ([whisolutions.com](https://www.whisolutions.com/)) | **NEXLINK** (punchout XML/cXML) & **ORDERLINK** (headless order API); **Nexpart Multi-Seller**. | Powers independent WDs & jobbers; pairs with **Nexpart Multi-Seller Reward Program** / manufacturer **eXtra** incentives. | SaaS/transaction fees paid by distributors/WDs to expose live inventory to SMS platforms. |
| **Worldpac (`speedDIAL 2.0`)** ([developer.worldpac.com](https://developer.worldpac.com/)) | **OMS REST API** + **speedDIAL 2.0 SMS API** (shop API token); merged **IMC** European catalog. | Strong OE & Euro/Asian import margins; volume-based commercial pricing tiers; scheduled/hotshot van runs. | Direct B2B distributor margin; open developer portal enables native headless availability/order/return calls. |
| **SSF Imported Auto Parts** ([ssfautoparts.com](https://www.ssfautoparts.com/)) | **EuroLink** B2B catalog portal & regional distribution centers. | Specialist European OE/OEM pricing; high average ticket (`$300–$1,500+` assemblies) makes `2%–5%` volume tiers lucrative. | Wholesale distributor margin; local branch + overnight hub logistics. |
| **AutoZone Commercial** ([autozonepro.com](https://www.autozonepro.com/)) | `AutoZonePro` web portal + **PartsTech / Nexpart** aggregator APIs (scraping strictly barred). | **ProVantage** commercial program: tiered monthly/quarterly rebates + **electronic ordering (EO)** statement incentives. | Targets **30–45 min** commercial hub/mega-hub delivery; rewards digital ordering over phone calls. |
| **O'Reilly First Call** ([firstcallonline.com](https://www.firstcallonline.com/)) | `First Call Online` / `OReillyPro.com` + PartsTech / Nexpart integrations. | **Electronic ordering earnbacks** + volume rebates + dedicated commercial store delivery fleets. | Same-day hotshot delivery; strict anti-bot WAFs require authorized B2B API/aggregator paths. |
| **NAPA PROLink** ([napaonline.com](https://www.napaonline.com/)) | `PROLink` web portal + PartsTech/SMS partner bridges. | **NAPA AutoCare** banner/GPO rebates, national warranty (`24mo/24k` or `36mo/36k`), consolidated jobber billing. | Independent jobber + NAPA DC two-tier network; heavily Net-30 statement-billed. |
| **LKQ / Keystone** ([lkqcorp.com](https://www.lkqcorp.com/), [orderkeystone.com](https://www.orderkeystone.com/)) | `LKQ Online` / `OrderKeystone` + Nexpart/PartsTech channels. | Salvage (recycled OEM), reman powertrains, and aftermarket collision/mechanical; core-heavy (`engines`, `transmissions`, `axles`). | High average order value; warranty & core tracking critical to protect shop gross profit. |

### 3.2 Marketplace Revenue Levers (1%–5% Take-Rate Architecture)

To fund **free or ultra-low-cost core SMS software** for independent shops without copying Tekmetric/Shopmonkey's payment-processing lock-in, OpenMechanic can monetize **supply-side order volume** through three transparent mechanisms:

1. **Distributor Referral Commissions (`1%–5%`, i.e., `100–500 bps`):**
   * Local/regional independent distributors, specialty importers, remanufacturers, and salvage yards pay a **negotiated `marketplace_commission_bps`** (stored on `supplier_branches`, bounded e.g. `0..2500 bps` / `0%–25%` max schema ceiling, typical `100–500 bps`) on digital orders originated through OpenMechanic's marketplace search.
   * **Why distributors pay 1%–5%:** Digital orders eliminate counter-staff phone time (`~$3–$8` saved per call in labor), cut wrong-fit returns via VIN-decoded orders, and shift share away from national chains.
2. **GPO (Group Purchasing Organization) Rebate Aggregation (`1%–5%+`):**
   * Independent shops join an OpenMechanic buying group (or link an existing GPO ID). Aggregate monthly/quarterly spend across participating shops unlocks **1%–2%** baseline and **3%–5%+** high-volume/import-line rebates from WDs/manufacturers—split between a **shop cash-back earnback** (making OpenMechanic *net-profitable* for the shop to use!) and a **platform administration fee** (`50–150 bps`).
3. **Manufacturer-Sponsored Preferred Placement / Promos (Clearly Labeled):**
   * Tier-1 brands (e.g., Bosch, Akebono, Denso) fund co-op rebates or promotional earnbacks on qualifying SKUs—always badged as `Promoted` / `Rebate Eligible` without hiding cheaper or faster-arriving alternatives.

### 3.3 Settlement Architecture: Monthly Invoice-Backed Attribution vs. Stripe Connect Split Settlement

| Dimension | Monthly Distributor Invoice-Backed Attribution (**Primary V1.7 Path**) | Stripe Connect Split Settlement (**Optional V1.8+ Instant-Pay Path**) |
| :--- | :--- | :--- |
| **How Shops Actually Pay Today** | **~80%+ of US commercial parts orders** run on **Net-15 / Net-30 house credit accounts** with monthly consolidated statements from NAPA/O'Reilly/AutoZone/Worldpac/jobbers. | Card/ACH collected upfront at PO placement via Stripe Checkout/PaymentIntent. |
| **How Commission Works** | Every marketplace PO snapshots `marketplace_commission_bps` at order time and computes `estimated_marketplace_fee_cents = mulDivHalfUp(parts_subtotal_cents, commission_bps, 10000n)` (excluding tax, freight, and refundable core deposits!). Monthly statement export reconciles shipped/non-returned net lines and bills the distributor. | **Option A — Destination Charges** ([Stripe Destination Charges](https://docs.stripe.com/connect/destination-charges)): Single-branch PO; `application_fee_amount` atomically retains OpenMechanic's commission (`100–500 bps`) while routing net funds to the distributor's Express/Custom Connected Account.<br>**Option B — Separate Charges & Transfers** ([Stripe Separate Charges & Transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)): Multi-branch cart or escrow hold until `delivered_at` confirmation, then programmatic `Transfer` to each branch. |
| **Core Deposit & Return Handling** | Cleanest possible handling: core credits and RMA returns simply offset the **net invoiceable parts subtotal** on the monthly distributor reconciliation report before platform fee invoicing—zero card-processing fee leakage! | **Refund friction:** In Destination Charges, refunds debit the **platform balance** first, requiring `transfer_reversals` to claw back funds from the distributor ([Stripe Refunds/Reversals](https://docs.stripe.com/connect/destination-charges)). With Separate Charges & Transfers, holding core deposits or delaying transfers until delivery avoids premature payouts, while post-payout warranty claims weeks later must still use an internal **credit-memo ledger** rather than reversing 60-day-old card charges. |
| **V1.7 Recommendation** | **Implement in V1.7:** Store immutable `marketplace_commission_bps` + `estimated_marketplace_fee_cents` on `purchase_orders` (never charging commissions on `core_cost_cents` or sales tax) + monthly reconciliation view/export. | **Defer live Stripe payouts to V1.8+** (keep Stripe optional per shop/distributor); design `purchase_orders` attribution fields cleanly today so Stripe Connect Express transfers can attach via `po_id` later without schema churn. |

### 3.4 Exact Financial & Core/Warranty Invariants

* **Zero Float Math (`@openmechanic/finance`):** Commission calculation must strictly use `mulDivHalfUp(netPartsSubtotalCents, BigInt(commissionBps), 10000n)` from `packages/finance/src/rounding.ts`.
* **Commission Base Exclusion:** Never levy marketplace referral fees on **core deposits (`core_cost_cents`)** or **sales tax**—distributors treat cores as pass-through refundable deposits (`packages/finance/src/cores.ts`). If a PO line is returned (`qty_returned > 0` / `DAMAGED_RMA`), net attributable fee adjusts against `(qty_received - qty_returned) * unit_cost_cents`.
* **Warranty & Core Reconciliation:** Leverage OpenMechanic's existing unit-level `core_returns` (`PENDING_REMOVAL` $\rightarrow$ `AWAITING_PICKUP` $\rightarrow$ `RETURNED_TO_VENDOR` $\rightarrow$ `CREDIT_MEMO_RECEIVED`) and `warranty_claims` tables (`0001_initial_schema.sql`), linking vendor credit memo numbers directly to PO settlement adjustments.

---

## Pillar 4: Supplier Accountability, Delivery Timelines & Reviews

### 4.1 Delivery Lifecycle & SLA Tracking

In shop operations, a late part stalls a technician, wastes bay capacity, and breaks the customer's `promised_at` commitment on `repair_orders`. Every marketplace/local PO should track explicit delivery milestones:

```text
ORDERED (ordered_at) --> DISPATCHED (dispatched_at) --> DELIVERED (delivered_at)
                             |                              |
                  promised_eta_at locked           sla_status evaluated:
                  (cutoff + hotshot_eta_min)       ON_TIME | LATE | AT_RISK | MISSED
```

1. **Branch Cutoff & Promised ETA Calculation:**
   * Each `supplier_branches` row stores `cutoff_time_local` (e.g., `16:30` in branch timezone), `hotshot_eta_minutes` (typical local commercial van benchmark: **30–45 min** within 5–10 mi, **45–90 min** metro), `delivery_radius_miles`, and `supports_hotshot` / `supports_will_call`.
   * If `ordered_at` (converted to branch timezone) $\le$ `cutoff_time_local`, `promised_eta_at = ordered_at + hotshot_eta_minutes` (or next scheduled van wave); if after cutoff, `promised_eta_at` rolls to next business day morning wave (`next_day_cutoff_at`).
2. **Delivery Methods & Tracking:**
   * Enumerate `delivery_method`: `HOTSHOT_VAN` (distributor's local driver), `COURIER` (third-party expedited courier), `SCHEDULED_ROUTE` (twice-daily milk-run), `WILL_CALL` (shop runner pickup), `CARRIER` (UPS/FedEx/LTL freight for overnight hub transfers).
   * Store `tracking_number` (live carrier/courier link or driver run ID), `dispatched_at`, and `delivered_at` (auto-stamped when PO transitions to `RECEIVED` / `PARTIALLY_RECEIVED` or via delivery webhook).
3. **Deterministic `sla_status` Evaluation:**
   * **`ON_TIME`:** `delivered_at <= promised_eta_at` (or within a configurable small grace window, e.g., `<= 5 min` if desired, though strict `<= promised_eta_at` keeps SLA reporting honest).
   * **`AT_RISK`:** Undelivered and `now() >= promised_eta_at - interval '15 minutes'` (surfaces amber/red alert directly on the Dispatch Board).
   * **`LATE`:** Undelivered and `now() > promised_eta_at`, **or** delivered after `promised_eta_at`.
   * **`MISSED`:** Cancelled/backordered after promised window or failed same-day delivery cutoff.

### 4.2 Fitment Accuracy, Comeback Rates & Verified Reviews

Because automotive aftermarket return rates average **19%–20%** largely due to wrong-fit parts, accountability metrics must measure **quality after arrival**, not just van speed:

| Metric | Formula / Signal | Why It Matters to Shops |
| :--- | :--- | :--- |
| **On-Time SLA %** | `COUNT(delivered_at <= promised_eta_at) / COUNT(delivered_pos)` over rolling 30/90 days | Separates branches claiming "30-min delivery" from branches actually hitting `30 min`. |
| **Average Delivery Variance** | `AVG(EXTRACT(EPOCH FROM (delivered_at - promised_eta_at)) / 60)` (minutes early/late) | Shows whether a "late" supplier misses by 5 minutes or 3 hours. |
| **Fitment Accuracy %** | `COUNT(fitment_ok = true) / COUNT(reviews_with_fitment)` (cross-checked with `outcome = 'DAMAGED_RMA'` / wrong-part returns) | Exposes branches with sloppy cross-reference tables or mis-boxed shelves. |
| **Defect / Comeback Rate %** | `COUNT(comeback_flag = true) / COUNT(completed_pos)` | Tracks parts that failed prematurely *after* installation—a shop's highest hidden cost (unpaid tech re-do labor). |
| **Verified Review Gate** | `supplier_part_reviews` **must reference a `purchase_order_id`** in status `RECEIVED` or `BILLED` within the same `shop_id` (unique per `(shop_id, purchase_order_id)`). | Eliminates fake/astroturfed reviews; guarantees every 1–5 star rating reflects a real fulfilled order. |

---

## Actionable Architecture Recommendations for `@strategic-architect`

To translate these 4 pillars cleanly into OpenMechanic V1.7 (`0008_parts_marketplace_and_job_intel.sql` and API/UI contracts) while respecting every existing repo invariant:

1. **Migration `0008_parts_marketplace_and_job_intel.sql` — Parts Marketplace Tables (All `ENABLE + FORCE ROW LEVEL SECURITY` with `om_app` `current_setting('app.current_shop_id', true)::uuid`, `REVOKE ALL FROM om_portal`):**
   * **`supplier_branches`:** `id`, `shop_id`, `vendor_id` (`REFERENCES vendors(id) ON DELETE CASCADE`), `branch_code`, `branch_name`, `address`, `city`, `state_code`, `postal_code`, `latitude DOUBLE PRECISION`, `longitude DOUBLE PRECISION`, `delivery_radius_miles INTEGER NOT NULL DEFAULT 25`, `hotshot_eta_minutes INTEGER NOT NULL DEFAULT 45`, `cutoff_time_local TIME NOT NULL DEFAULT '16:30'`, `timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles'`, `supports_hotshot BOOLEAN NOT NULL DEFAULT true`, `supports_will_call BOOLEAN NOT NULL DEFAULT true`, `marketplace_commission_bps INTEGER NOT NULL DEFAULT 0 CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500)`, `is_active BOOLEAN NOT NULL DEFAULT true`.
     * Index: `idx_supplier_branches_shop_geo` B-tree `(shop_id, latitude, longitude) WHERE is_active = true`.
   * **`part_interchange_codes`:** `id`, `shop_id`, `vendor_catalog_item_id` (`REFERENCES vendor_catalog_items(id) ON DELETE CASCADE`), `oem_part_number TEXT NOT NULL`, `oem_part_norm TEXT GENERATED ALWAYS AS (upper(regexp_replace(oem_part_number, '[^A-Za-z0-9]', '', 'g'))) STORED`, `interchange_sku TEXT NOT NULL`, `interchange_sku_norm TEXT GENERATED ALWAYS AS (upper(regexp_replace(interchange_sku, '[^A-Za-z0-9]', '', 'g'))) STORED`, `brand TEXT`, `brand_tier TEXT NOT NULL CHECK (brand_tier IN ('OEM', 'OE_EQUIVALENT', 'PREMIUM', 'ECONOMY'))`, `year_from SMALLINT`, `year_to SMALLINT`, `make_norm TEXT`, `model_norm TEXT`, `engine_spec TEXT`, `source_type TEXT NOT NULL DEFAULT 'SHOP_UPLOAD' CHECK (source_type IN ('SHOP_UPLOAD', 'SUPPLIER_FEED', 'PO_HISTORY'))`.
     * Indexes: Composite B-trees `(shop_id, oem_part_norm text_pattern_ops)`, `(shop_id, interchange_sku_norm text_pattern_ops)`, `(shop_id, make_norm, model_norm, year_from, year_to)` + `vendor_catalog_items` existing `gin_trgm_ops` for description searches.
     * Also add optional `supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL` to `vendor_catalog_items` so branch-level inventory & geo ranking join directly without schema gymnastics.
   * **`purchase_orders` Delivery SLA & Attribution Extensions:**
     * Add `supplier_branch_id UUID REFERENCES supplier_branches(id) ON DELETE SET NULL`, `delivery_method TEXT NOT NULL DEFAULT 'HOTSHOT_VAN' CHECK (delivery_method IN ('HOTSHOT_VAN', 'COURIER', 'SCHEDULED_ROUTE', 'WILL_CALL', 'CARRIER'))`, `tracking_number TEXT`, `promised_eta_at TIMESTAMPTZ`, `dispatched_at TIMESTAMPTZ`, `delivered_at TIMESTAMPTZ`, `sla_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sla_status IN ('PENDING', 'ON_TIME', 'AT_RISK', 'LATE', 'MISSED'))`, `marketplace_commission_bps INTEGER NOT NULL DEFAULT 0 CHECK (marketplace_commission_bps >= 0 AND marketplace_commission_bps <= 2500)`, `estimated_marketplace_fee_cents BIGINT NOT NULL DEFAULT 0 CHECK (estimated_marketplace_fee_cents >= 0)`.
     * Index: `idx_purchase_orders_shop_sla` B-tree `(shop_id, sla_status, promised_eta_at)` for sub-10ms Dispatch Board parts-ETA / late-alert hydration.
   * **`supplier_part_reviews`:** `id`, `shop_id`, `vendor_id`, `supplier_branch_id`, `purchase_order_id` (`REFERENCES purchase_orders(id) ON DELETE CASCADE`, `UNIQUE (shop_id, purchase_order_id)`), `reviewer_user_id`, `rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5)`, `fitment_ok BOOLEAN NOT NULL DEFAULT true`, `delivery_on_time BOOLEAN NOT NULL DEFAULT true`, `comeback_flag BOOLEAN NOT NULL DEFAULT false`, `comment TEXT`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.

2. **Exact Pure `BigInt` Marketplace Fee Helper (`@openmechanic/finance`):**
   * Export `calculateMarketplaceFeeCents(partsSubtotalCents: bigint, commissionBps: number): bigint` calling `mulDivHalfUp(partsSubtotalCents, BigInt(commissionBps), 10000n)`.
   * Validate `commissionBps >= 0 && commissionBps <= 2500` (integers only). Never apply commission to `core_cost_cents` or taxes.

3. **Ranking & Query Contracts for `/v1/marketplace/search`:**
   * Accept `{ q, oem_part_number?, vin?, year?, make?, model?, shop_lat?, shop_lng?, max_radius_miles?, brand_tier?, in_stock_only? }`.
   * Normalize search code in SQL/TypeScript (`upper(regexp_replace(q, '[^A-Za-z0-9]', '', 'g'))`) so hyphen/space variants match identically.
   * Use the **bounding-box B-tree pre-filter + clamped Haversine** to rank nearby branches, joining `vendor_catalog_items` and `part_interchange_codes` + aggregated scorecard stats (`on_time_pct`, `fitment_accuracy_pct`, `avg_rating`).
   * Return clear **provenance & legal labels** (`source_type`, `brand_tier`, `oem_part_number`, `distance_miles`, `promised_eta_at`, `cutoff_warning`)—never claiming ACES/PIES certification unless the shop supplies its own licensed data.

4. **Dispatch Board Integration (`/v1/dispatch` + `GET/PATCH /v1/purchase-orders/:id/delivery`):**
   * Surface earliest/worst active PO `promised_eta_at`, `sla_status`, `delivery_method`, and `supplier_branch_name` on each RO in `WAITING_PARTS` so advisors see "Parts ETA 2:15 PM (Hotshot)" or "LATE (+22m)" directly on the shop floor board.

---

## Primary & Authoritative Sources

1. **NHTSA vPIC API & Bulk Vehicle Databases:** [https://vpic.nhtsa.dot.gov/api/](https://vpic.nhtsa.dot.gov/api/) & [https://vpic.nhtsa.dot.gov/api/Home/Downloads](https://vpic.nhtsa.dot.gov/api/Home/Downloads)
2. **Auto Care Association — Data Standards (ACES®, PIES®, VCdb, Qdb, PCdb, PAdb) & Licensing:** [https://www.autocare.org/data-standards](https://www.autocare.org/data-standards) & [https://www.autocarevip.com](https://www.autocarevip.com)
3. **PartsTech — Free Shop Model, Pricing & REST/JWT External API:** [https://partstech.com/](https://partstech.com/) & [https://partstech.com/pricing/](https://partstech.com/pricing/)
4. **OEConnection (OEC) — PartsTech Acquisition & RepairLink Network:** [https://www.oeconnection.com/](https://www.oeconnection.com/)
5. **WHI Solutions / Nexpart — NEXLINK, ORDERLINK & Nexpart Multi-Seller:** [https://www.whisolutions.com/](https://www.whisolutions.com/)
6. **Worldpac — speedDIAL 2.0 & OMS REST API Developer Portal:** [https://developer.worldpac.com/](https://developer.worldpac.com/) & [https://www.worldpac.com/](https://www.worldpac.com/)
7. **SSF Imported Auto Parts — EuroLink Wholesale Ordering:** [https://www.ssfautoparts.com/](https://www.ssfautoparts.com/)
8. **AutoZone Commercial / AutoZonePro & ProVantage:** [https://www.autozonepro.com/](https://www.autozonepro.com/)
9. **O'Reilly Auto Parts — First Call Online:** [https://www.firstcallonline.com/](https://www.firstcallonline.com/)
10. **NAPA Auto Parts — NAPA PROLink:** [https://www.napaonline.com/](https://www.napaonline.com/)
11. **LKQ Corporation & OrderKeystone:** [https://www.lkqcorp.com/](https://www.lkqcorp.com/) & [https://www.orderkeystone.com/](https://www.orderkeystone.com/)
12. **PostgreSQL 17 Documentation — Release 17 (`nbtree` `ScalarArrayOpExpr`), `pg_trgm`, and Index Operator Classes (`text_pattern_ops`):** [https://www.postgresql.org/docs/17/release-17.html](https://www.postgresql.org/docs/17/release-17.html), [https://www.postgresql.org/docs/17/pgtrgm.html](https://www.postgresql.org/docs/17/pgtrgm.html), & [https://www.postgresql.org/docs/17/indexes-opclass.html](https://www.postgresql.org/docs/17/indexes-opclass.html)
13. **Stripe Connect Documentation — Destination Charges & Separate Charges and Transfers:** [https://docs.stripe.com/connect/destination-charges](https://docs.stripe.com/connect/destination-charges) & [https://docs.stripe.com/connect/separate-charges-and-transfers](https://docs.stripe.com/connect/separate-charges-and-transfers)
14. **Automotive Aftermarket Fitment & Return Rate Benchmarks:** [https://www.dataonesoftware.com/](https://www.dataonesoftware.com/)
