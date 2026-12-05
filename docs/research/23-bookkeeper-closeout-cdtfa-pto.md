# OpenMechanic V1.26 Research: Bookkeeper Daily Closeout, CA CDTFA-401-A Sales Tax, QuickBooks Desktop Deposits & Weekly Mon–Fri ADP/PTO Workbench

**Owner:** `v126-researcher`  
**Target Artifact:** `docs/research/23-bookkeeper-closeout-cdtfa-pto.md`  
**Audience:** `@v126-architect`, `@coordinator`, and V1.26 (`v0.26.0` / `Z71`) Engineering Swarm  
**Scope:** Authoritative regulatory, accounting, and payroll import standards for (1) California CDTFA-401-A & Publication 25 / 18 CCR 1546 Sales Tax reporting, (2) QuickBooks Desktop `Make Deposits` & `.iif` `DEPOSIT` batch exports, and (3) California SB 616 front-loaded Jan 1 sick leave, hire-date vacation milestone accrual, and Mon–Fri weekly ADP RUN / Workforce Now CSV imports.

---

## Executive Summary & Verified Codebase Baseline

Auditing the current repository reveals **three concrete gaps** between OpenMechanic's existing endpoints and what a California auto repair bookkeeper needs to close each day, file monthly CDTFA sales tax without 40-page multi-line invoice dumps, and run weekly Mon–Fri payroll with CA-compliant PTO:

| Domain | Verified Repo Baseline | V1.26 Gaps & Required Direction |
| :--- | :--- | :--- |
| **CA CDTFA Sales Tax (`/v1/reports/sales-tax`)** | `apps/api/src/routes/reports.ts:1040-1314` aggregates coarse `invoices` columns (`parts_subtotal_cents`, `labor_subtotal_cents`, `sublet_subtotal_cents`, `fees_subtotal_cents`, `cores_subtotal_cents`) and outputs `\n` CSV. | `fees_subtotal_cents` merges `SHOP_SUPPLY`, `HAZMAT_FEE`, and `TIRE_FEE` together; `sublet_subtotal_cents` hides line-level `is_taxable_override` splits (Reg. 1546 taxable parts vs. non-taxable sublet labor); `breakdown` does not map to **CDTFA-401-A** lines (`Line 1`, `Section A Lines 4, 6, 10, 11`, `Line 12`, `Lines 13–18`); CSV lacks explicit `Shop Supplies`, `Hazmat`, `Sublet Taxable/Non-Taxable`, and `Sales to Resellers` columns. |
| **QuickBooks Desktop Exports (`/v1/exports/accounting.iif`)** | `apps/api/src/routes/invoices-exports.ts:760-822` emits `TRNSTYPE=INVOICE` rows against `Accounts Receivable`, uses `Number(centsVal)` floating division, merges `fees_subtotal_cents` into `Shop Supplies & Fees`, and joins with `\n`. | No **Daily Closeout & Bank-Matched Deposit (`TRNSTYPE=DEPOSIT`)** batch export grouping Credit Card batch, Checks, and Cash separately from On-Account/Fleet A/R; no `Make Deposits` 1-page printable entry sheet (`Received From / RO #`, `From Account`, `Memo`, `Chk No. / Method`, `Amount`); no per-RO bookkeeper audit / `Flag for Owner` workflow. |
| **Payroll, ADP CSV & CA PTO (`/v1/payroll/...`)** | `apps/api/src/routes/payroll.ts:1164-1223` exports `adp` CSV with `Co Code`, `Batch ID`, `File #`, `Employee Name`, `Reg Hours`, `O/T Hours`, `Hours 3/4` (`NPROD`, `REST`), `Earnings 3/4` (`FLAT`/`COMM`, `BON`/`GUAR`). | Hardcodes `'0.00'` for `pto_hours` and `sick_hours` in Gusto and omits Sick/Vacation hours entirely in ADP CSV; no `hire_date` milestone vacation accrual, no Jan 1 `40h` CA SB 616 sick front-load (with zero rollover), no Mon–Fri workweek -> following Friday payday workflow, and no technician `Time Off` request workflow. |

---

## 1. California CDTFA-401-A & Publication 25 (Auto Repair Garages, 18 CCR 1546)

### 1.1 Exact CDTFA-401-A Return Line Structure

The California Department of Tax and Fee Administration (**CDTFA-401-A**, *State, Local, and District Sales and Use Tax Return*) computes net taxable sales by starting from gross receipts, adding untaxed purchases subject to use tax, subtracting itemized **Section A** deductions, and computing State, County, Local, and District taxes:

| CDTFA-401-A Line | Official Line Description | Auto Repair Shop Mapping & Formula |
| :--- | :--- | :--- |
| **Line 1** | **Total (Gross) Sales** | Total gross pre-tax sales billed on finalized non-voided invoices for the filing period (parts, labor, sublet, shop supplies, hazmat, reseller sales, net of discounts). *Keep sales tax excluded from Line 1 so Line 9 = `$0.00` (or if tax-included receipts are ever reported, back tax out on Line 9).* |
| **Line 2** | **Purchases Subject to Use Tax** | Out-of-state / untaxed vendor purchases consumed by the shop (tools, equipment, non-resold shop supplies bought ex-tax). Default `$0.00` unless manually entered by bookkeeper. |
| **Line 3** | **Total** | `Line 1 + Line 2` |
| **Section A, Line 4** | **Sales to Other Retailers for Purposes of Resale** | Total sales to customers/subcontractors/jobbers who provided a valid **Resale Certificate** (`CDTFA-230` or `CDTFA-230-A`), verified by `tax_exempt = true` and a non-empty `tax_exempt_cert_no`. |
| **Section A, Line 5** | **Nontaxable Sales of Food Products** | `$0.00` (not applicable to auto repair). |
| **Section A, Line 6** | **Nontaxable Labor (Repair and Installation)** | **Combined `REPAIR_LABOR` + `DIAGNOSTIC_LABOR`** (lumped into **1 single row/column** per bookkeeper requirement). Separately stated repair, installation, and troubleshooting/diagnostic labor on used vehicles is nontaxable under **18 CCR 1546**. |
| **Section A, Line 7** | **Sales to the United States Government** | `$0.00` (or direct U.S. Gov agency sales if flagged; not separated for standard retail/fleet). |
| **Section A, Line 8** | **Sales in Interstate or Foreign Commerce** | `$0.00` unless parts shipped out-of-state by common carrier. |
| **Section A, Line 9** | **Sales Tax Included on Line 1 (if any)** | `$0.00` when Line 1 reports pre-tax sales. |
| **Section A, Line 10** | **Other Deductions (Clearly Explain)** | Sum of **Non-Taxable Sublet Labor**, **Non-Taxable Hazmat / Environmental Fees** (tied to repair/disposal services), and **Non-Taxable Shop Supplies** (if configured non-taxable in the shop's tax profile). Must carry an itemized schedule explanation string on the summary sheet. |
| **Section A, Line 11** | **Total Section A Deductions** | `Line 4 + Line 5 + Line 6 + Line 7 + Line 8 + Line 9 + Line 10` |
| **Line 12** | **Transactions Subject to Tax (Net Taxable Sales)** | `Line 3 - Line 11`. Must reconcile to the shop's taxable base (`Parts Taxable + Sublet Taxable + Taxable Shop Supplies + Taxable Hazmat - Taxable-Allocated Discounts`). |
| **Line 13** | **State Tax (6.00%)** | `Line 12 × 0.0600` (`60_000 ppm`) |
| **Line 14** | **County Tax (0.25%)** | `Line 12 × 0.0025` (`2_500 ppm`) |
| **Line 15** | **Local Tax (1.00%)** | `Line 12 × 0.0100` (`10_000 ppm`) |
| **Line 16** | **District Tax (Schedule A2 / CDTFA-531-A2)** | `Line 12 × district_rate` (remaining `combined_rate_ppm - 72_500 ppm`, e.g., `1.00%`–`3.50%` depending on city/county district). |
| **Line 17** | **Total State, County, Local, and District Tax** | `Line 13 + Line 14 + Line 15 + Line 16` |
| **Line 18** | **Excess Tax Collected** | Positive variance if `Actual Tax Collected on Invoices - Calculated Line 17 > 0` (per-invoice half-up rounding or misconfigured tax-on-consumables). Display as an explicit audit check (`Collected Tax` vs. `Calculated Tax`). |
| **Line 19** | **Total Tax Amount** | `Line 17 + Line 18` (before prepayments/credits on Line 20). |

> **Architectural note on Component Tax Rates:** In `tax_jurisdiction_profiles`, California shops typically have `combined_rate_ppm` (e.g., `82_500` for `8.25%` or `97_500` for `9.75%`). Lines 13–15 are statutory statewide base rates (`6.00%` + `0.25%` + `1.00%` = `7.25%` = `72_500 ppm`), and Line 16 (`District Tax`) is `max(0, combined_rate_ppm - 72_500)`. Using `mulDivHalfUp` on `Line 12` guarantees exact-cent reconciliation against `tax_jurisdiction_profiles` components.

---

### 1.2 Auto Repair Classification Rules (Publication 25 & 18 CCR 1546)

Per **CDTFA Publication 25 (*Auto Repair Garages and Service Stations*)**, **18 CCR 1546 (*Installing, Repairing, Reconditioning in General*)**, and California **BAR** disclosure rules (**B&P Code § 9884.8**, **16 CCR 3357**), OpenMechanic MUST classify line items on finalized invoices using **line-level truth** (`line_items` + `statutorySnapshot` / `financial_summary`) rather than coarse `invoices.fees_subtotal_cents`:

| Bookkeeper / CDTFA Category | OpenMechanic Source Lines | Taxability Rule (CA Pub 25 & 18 CCR 1546) | Required Output Treatment |
| :--- | :--- | :--- | :--- |
| **Parts (Taxable)** | `PART` (non-reseller) | **Taxable.** Retail price + markup of parts transferred to the customer. *(Note: Under Reg. 1546's "10% rule", if unsegregated parts are ≤10% of total charge the shop is consumer; because BAR requires separate itemization, auto repair shops are retailers of parts.)* | **Separate column/row.** |
| **Combined Non-Taxable Labor** | `REPAIR_LABOR` + `DIAGNOSTIC_LABOR` | **Non-Taxable** (CDTFA-401-A Section A, Line 6) when separately stated on invoice. Standard diagnostic/troubleshooting on used vehicles is repair/service labor, not fabrication labor. | **Combined into 1 single column/row** (`Labor (Non-Taxable)`) — **do NOT split Repair vs. Diagnostic** on the tax report. |
| **Shop Supplies** | `SHOP_SUPPLY` | **Nuance under Reg. 1546 & Pub 25:** Shops are legally *consumers* of general consumables (rags, brake cleaner, tape) and pay tax on purchase. If billed to customers as a separate flat/percentage fee, CDTFA treats arbitrary supply charges as taxable gross receipts unless configured non-taxable; however, improperly labeling tax on consumed supplies can create Line 18 excess tax liability. | **Separate column/row** (`Shop Supplies`), tracking actual invoiced taxable vs. non-taxable split from `line_items.is_taxable_override` / shop profile. |
| **Hazmat / Environmental Fees** | `HAZMAT_FEE` | Under **16 CCR 3357** & **CDTFA Pub 25**, separately itemized hazardous waste/disposal fees tied directly to non-taxable repair/fluid services are **Non-Taxable** (Section A, Line 10); fees tied directly to a taxable retail part sale can be taxable. | **Separate column/row** (`Hazmat / Env Fees`), tracking actual taxable vs. non-taxable status. |
| **Sublet (Taxable vs. Non-Taxable)** | `SUBLET` | Under **Pub 25** & **Reg. 1546**, shops issue a resale certificate to sublet vendors and must break sublet charges into taxable **parts/materials** (including shop markup) vs. non-taxable **sublet labor** on the customer invoice. | **Two explicit sub-buckets** (`Sublet (Taxable)` and `Sublet (Non-Taxable)`), driven by line-level `is_taxable_override` (falling back to `profile.sublet_taxable` when null). |
| **Sales to Resellers** | All lines on invoices where `customers.tax_exempt = true` and `tax_exempt_cert_no` is present | **Non-Taxable Deduction** (CDTFA-401-A Section A, Line 4). Valid timely Resale Certificate (`CDTFA-230` / `CDTFA-230-A`) required for audit defense. | **Separate column/row** (`Sales to Resellers`) **plus** explicit `Resale Cert #` column on every row. |

#### Explicit Bookkeeper Exclusions (Do NOT Separate)
Per bookkeeper specification, the Sales Tax report and CSV export MUST **NOT** add separate columns or summary rows for:
- **Core Deposits** (`CORE_DEPOSIT` / `line.coreSubtotalCents`): Do not emit a standalone Core Deposits column/row. If a shop charges/refunds cores in `CORE_DEPOSIT`, fold non-taxable/taxable core net amounts cleanly into `Other / Non-Taxable Adjustments` (or exclude from Line 1 taxable base when non-taxable deposit) so `Gross = Taxable + Non-Taxable + Reseller` balances to the exact penny without polluting the flat export with a Core column.
- **Tire / Battery Fees** (`TIRE_FEE`): Do not emit a separate Tire/Battery fee column/row (CDTFA Tire Recycling Fees are filed on a separate CalRecycle/CDTFA Tire Fee return, not CDTFA-401-A; fold any `TIRE_FEE` line into `Hazmat / Env Fees` or `Other Non-Taxable` if present).
- **Fleet**: Do not create a separate Fleet column/row. Commercial fleet customers are taxed identically to retail unless they hold a valid Resale Certificate (`Sales to Resellers` with `Resale Cert #`).

---

### 1.3 Flat 1-Row-per-RO CSV & 1-Page Printable Monthly Return Summary

Bookkeepers reject multi-line invoice exports (which turn 200 monthly ROs into 1,500+ rows / 40 printed pages). The V1.26 Sales Tax workbench must deliver two paired artifacts:

1. **Flat 1-Row-per-RO CSV Export** (`RFC-4180` `\r\n`, formula-injection neutralized via `escapeCsvCellRfc4180`):
   - **Exact 1 row per finalized non-voided invoice/RO** (sorted chronologically by `finalized_at`, `invoice_number`):
     ```text
     Period,RO #,Invoice #,Finalized Date,Customer Name,Resale Cert #,Parts (Taxable),Labor (Repair+Diag Non-Taxable),Shop Supplies,Hazmat / Env Fees,Sublet (Taxable),Sublet (Non-Taxable),Sales to Resellers,Discounts,Net Taxable Sales,Tax Collected,Invoice Gross Total
     ```
   - All dollar columns formatted cleanly (`0.00`) from `BigInt` integer cents (`mulDivHalfUp` for any pro-rata discount allocation matching `packages/finance/src/tax.ts`).
   - Note: `Credit Memos` finalized in the same filing period should either appear as negative adjustment rows or be explicitly summarized in a Period Credit Memos line so the CDTFA return matches net sales.

2. **1-Page Printable Monthly Return Summary (`@media print` clean layout):**
   - Header: Shop Name, CA Seller's Permit # (if configured), Tax Jurisdiction & Rate (`8.25%` = `6.00% State + 0.25% County + 1.00% Local + 1.00% District`), Filing Period (`YYYY-MM-01` – `YYYY-MM-DD`).
   - Left block: **Category Breakdown Table** (Parts Taxable, Combined Labor Non-Taxable, Shop Supplies, Hazmat/Env, Sublet Taxable, Sublet Non-Taxable, Sales to Resellers, Discounts).
   - Right block: **CDTFA-401-A Box-by-Box Worksheet** (`Line 1` -> `Section A Lines 4, 6, 10, 11` -> `Line 12` -> `Lines 13–19`), plus a **Reseller Certificate Audit List** (Customer Name, Resale Cert #, Invoice Count, Exempt Total) fitting on **1 page**.

---

## 2. QuickBooks Desktop Bank-Matched Daily Batch Deposit (`Make Deposits` & `.iif`)

### 2.1 QuickBooks Desktop `.iif` `DEPOSIT` Format Specification

QuickBooks Desktop `.iif` (*Intuit Interchange Format*) uses **tab-delimited (`\t`)** blocks delimited by `!TRNS`, `!SPL`, `!ENDTRNS` header declarations and `TRNS` / `SPL` / `ENDTRNS` transaction rows (with CRLF `\r\n` line endings).

#### Critical Accounting & Balancing Rules for `TRNSTYPE=DEPOSIT`
1. **Double-Entry Zero-Sum Invariant (`TRNS + sum(SPL) === 0.00`):**
   - QuickBooks Desktop validates every `.iif` transaction block as a balanced journal entry.
   - Because a deposit **increases** the target Bank/Checking account (or `Undeposited Funds`), the `TRNS` `AMOUNT` is **Positive (`+`)** (e.g., `2847.50`).
   - Offsetting `SPL` revenue and liability lines (`Parts Sales`, `Labor Income`, `Sublet Labor Income`, `Shop Supplies`, `Hazmat Fees`, `Sales Tax Payable`) are **Negative (`-`)** credits.
   - Contra-revenue / expense lines included inside the deposit (`Discounts Given`, `Merchant Processing Fees`) are **Positive (`+`)** debits so that `TRNS (+) + sum(SPL -) + sum(SPL +) === 0.00` to the exact cent.
2. **How to Handle COGS Without Breaking Bank Deposit Balance:**
   - **Never** add a standalone positive `Parts COGS` line to a `DEPOSIT` block without an offsetting negative `Inventory Asset` line—doing so reduces the `TRNS` deposit amount and breaks bank reconciliation!
   - Instead, put per-RO `Parts COGS` in the `SPL` `MEMO` (e.g., `RO #1104 Parts (COGS: $210.00)`) **or** emit an optional zero-net balanced pair (`+Parts COGS` / `-Inventory Asset`) only if the bookkeeper enables "Include COGS Journal Pair in IIF"; otherwise keep `DEPOSIT` purely cash-matched to the bank statement and surface `Parts COGS` in the summary memo/CSV.
3. **1 Lump-Sum Credit Card Batch vs. Checks / Cash / On-Account Fleet:**
   - Banks settle all Credit Card swipes/taps for the day as **one lump-sum batch deposit** on the bank statement (e.g., `+2,847.50` Credit Card Batch), while physical **Checks** and **Cash** are deposited separately (or grouped per deposit slip), and **On-Account / Fleet Net-30** invoices do **not** enter the cash bank deposit at all (they belong to A/R, excluded from the bank `DEPOSIT` batch and listed in a separate A/R section on the Closeout sheet!).
   - Therefore, a daily closeout `.iif` emits **one `TRNS DEPOSIT` block per bank deposit batch** (e.g., 1 lump-sum `Credit Card Batch` `TRNS` split across each paid RO's GL accounts, plus 1 `Checks` `TRNS` if checks were collected, plus 1 `Cash` `TRNS` if cash was collected).
4. **Exact Field Mapping & QBD Gotchas:**
   - **`DATE`:** `MM/DD/YYYY` in **`shops.timezone`** (NEVER `getUTCDate()`, because an invoice/payment at `17:00 PST` becomes the next calendar day in UTC!).
   - **`ACCNT`:** Must match the shop's QuickBooks Desktop Chart of Accounts **character-for-character** (configurable via shop closeout GL settings).
   - **`NAME` (`Received From`):** Must match an existing QBD Customer/Vendor/Other Name (`"Customer Name"` or standardized `"Daily Batch - <Customer>"`), otherwise QBD silently auto-creates duplicate names on import.
   - **`DOCNUM` / `PAYMETH`:** Include `DOCNUM` (e.g., `CC-20261205` or Check `#`) and `PAYMETH` (`Credit Card`, `Check`, `Cash`) so QBD `Make Deposits` registers match bank statements 1:1.
   - **QBD 2019+ Import Warning:** QuickBooks Desktop 2019+ introduced an enhanced IIF validator (`File > Utilities > Import > IIF Files`); tabs must be strict `\t`, no trailing empty columns, no unescaped tabs/newlines inside `MEMO` or `NAME`, and `TRNS + sum(SPL)` must equal `0.00` strictly in `BigInt` cents.

#### Canonical `.iif` `DEPOSIT` Example (1 Lump-Sum Credit Card Batch Split Across 2 ROs)

```text
!TRNS	TRNSID	TRNSTYPE	DATE	ACCNT	NAME	AMOUNT	DOCNUM	MEMO	CLEAR
!SPL	SPLID	TRNSTYPE	DATE	ACCNT	NAME	AMOUNT	DOCNUM	MEMO	PAYMETH
!ENDTRNS
TRNS		DEPOSIT	12/05/2026	Checking	Merchant Card Batch	1425.00	CC-20261205	Daily CC Batch (2 ROs)	N
SPL		DEPOSIT	12/05/2026	Parts Sales	Elena Vance	-500.00	RO-1101	RO #1101 Parts (COGS: $275.00)	Credit Card
SPL		DEPOSIT	12/05/2026	Labor Income	Elena Vance	-480.00	RO-1101	RO #1101 Labor	Credit Card
SPL		DEPOSIT	12/05/2026	Shop Supplies	Elena Vance	-25.00	RO-1101	RO #1101 Shop Supplies	Credit Card
SPL		DEPOSIT	12/05/2026	Sales Tax Payable	Elena Vance	-43.31	RO-1101	RO #1101 CA Sales Tax	Credit Card
SPL		DEPOSIT	12/05/2026	Parts Sales	Marcus Reed	-220.00	RO-1104	RO #1104 Parts (COGS: $115.00)	Credit Card
SPL		DEPOSIT	12/05/2026	Sublet Labor Income	Marcus Reed	-140.00	RO-1104	RO #1104 Sublet	Credit Card
SPL		DEPOSIT	12/05/2026	Hazmat Fees	Marcus Reed	-15.00	RO-1104	RO #1104 Hazmat Disposal	Credit Card
SPL		DEPOSIT	12/05/2026	Sales Tax Payable	Marcus Reed	-18.15	RO-1104	RO #1104 CA Sales Tax	Credit Card
SPL		DEPOSIT	12/05/2026	Discounts Given	Marcus Reed	16.46	RO-1104	RO #1104 Senior Discount	Credit Card
ENDTRNS
```
*Balance Verification (`BigInt` cents):* `+142500 - 50000 - 48000 - 2500 - 4331 - 22000 - 14000 - 1500 - 1815 + 1646 = 0`. *(Note: When an RO has partial payments or split tenders, e.g., $200 cash + $848.31 card, pro-rate or separate deposit allocations explicitly and flag out-of-balance ROs before closeout!)*

---

### 2.2 1-Page Printable QuickBooks Desktop `Make Deposits` Entry Sheet

When a bookkeeper enters the daily deposit manually into QuickBooks Desktop (**Banking > Make Deposits**), the printed 1-page worksheet must mirror QBD's exact on-screen grid columns so she can key rows top-to-bottom without mental translation:

| QBD `Make Deposits` Column | Printed Sheet Content | Source Data |
| :--- | :--- | :--- |
| **Header: `Deposit To` & `Date`** | Target Bank Account (e.g., `Checking`), Local Closeout Date, Batch Status (`OPEN` / `AUDITED` / `CLOSED`) | `shop_closeout_settings.bank_account_name`, `daily_closeout_batches.batch_date` |
| **1. `Received From / RO #`** | Customer Name + `RO #1101` | `customers` + `repair_orders.ro_number` |
| **2. `From Account`** | Exact QBD GL Account (`Parts Sales`, `Labor Income`, `Sublet Labor Income`, `Shop Supplies`, `Hazmat Fees`, `Sales Tax Payable`, `Discounts Given`) | `shop_closeout_settings` GL mapper |
| **3. `Memo`** | RO # / Item Summary + optional `COGS: $XX.XX` reference | `line_items` / `invoices` |
| **4. `Chk No. / Method`** | `Credit Card` (last 4 / auth), `Chk #4412`, or `Cash` | `payments.tender_type`, `payments.auth_code`, `payments.card_last4` |
| **5. `Amount`** | Positive dollar amount per split line (`-$XX.XX` for discounts) | `BigInt` cent split |

**Layout Grouping on the 1-Page Printout:**
1. **Deposit Group 1 — Credit Card Batch (Lump Sum):** Sub-rows per RO GL split -> **Credit Card Deposit Total: `$X,XXX.XX`**.
2. **Deposit Group 2 — Checks & Cash:** Sub-rows with Check # / Cash -> **Cash & Checks Deposit Total: `$XXX.XX`**.
3. **Non-Deposit Reconciliation Footer — On Account / Fleet A/R & COGS Summary:** Lists Net-30 Fleet invoices billed today (excluded from Bank Deposit) + Total Daily Parts COGS (`$XXX.XX`) + Out-of-Balance / Owner Flag alerts.

---

## 3. CA Sick Leave (SB 616 Front-Load), Hire-Date Vacation Milestones & Mon–Fri ADP/PTO Workbench

### 3.1 CA Paid Sick Leave (SB 616 — 40 Hours / 5 Days Jan 1 Front-Load, Zero Rollover)

Under California's **Healthy Workplaces, Healthy Families Act** (amended by **SB 616**, effective January 1, 2024, **Labor Code § 246** and **DIR/DLSE FAQs**):

1. **Up-Front (Front-Load) Allotment:**
   - Employers using the up-front method must grant the **full 40 hours or 5 days** (whichever is greater based on the employee's regular workday; for standard 8-hour shop shifts = **40.00 hours = `2,400` minutes**; for 10-hour shifts, 5 days = 50 hours) in a single lump sum at the start of each 12-month period.
   - OpenMechanic default: **Calendar Year Reset on January 1** (`sick_reset_month = 1`, `sick_reset_day = 1`, `sick_frontload_minutes = 2400`).
2. **Zero Year-End Carryover / Rollover (`sick_allow_rollover = false`):**
   - Per explicit **DIR/DLSE guidance**, when an employer provides the full 40 hours / 5 days upfront at the beginning of each 12-month cycle (Jan 1), **unused sick leave is NOT required to carry over** into the next year.
   - On January 1, any remaining prior-year balance expires (`reset_expired_minutes` logged to `pto_ledger_entries`) and a fresh **40.00 hours (`2,400` minutes)** is granted. *(Contrast: only accrual-method plans of 1 hr per 30 hrs worked require carryover and an 80-hour / 10-day accrual cap.)*
3. **90-Day Waiting Period & Separation Rules:**
   - **Usage waiting period:** Employers may require new hires to complete **90 days of employment** from `hire_date` before *using* front-loaded sick leave (the balance is granted, while `use` is blocked or warned prior to `hire_date + 90 days`).
   - **No payout on termination:** Paid sick leave is statutory leave, **not** vested wages; unused sick leave is not paid out on separation.
   - **Paystub / Notice Visibility (Labor Code § 246(i)):** Available sick leave balance must be visible to the employee on every itemized wage statement or written notice (satisfied by showing live Sick & Vacation balances on `/bay` `Time Off` + payroll stub summaries).

---

### 3.2 Hire-Date Anniversary-Milestone Vacation Accrual (CA DLSE Compliant)

Under **CA Labor Code § 227.3** and ***Suastez v. Plastic Dress-Up Co.***, California treats earned vacation as **vested wages**:

| Rule | CA DLSE Legal Mandate | OpenMechanic V1.26 Design Rule |
| :--- | :--- | :--- |
| **"Use It or Lose It"** | **Strictly Illegal.** Earned vacation can NEVER expire or be wiped out at year-end. | `vacation_balance_minutes` **always carries over** across Jan 1 (`sick_allow_rollover = false` applies ONLY to front-loaded Sick Leave, NEVER Vacation). |
| **Reasonable Accrual Cap** | **Legal ("No-Further-Accrual Ceiling").** Accrual pauses once balance hits a reasonable cap (commonly `1.5×` or `2.0×` annual entitlement) and resumes once used below cap. | Support optional `vacation_cap_multiplier_bps` (e.g., `15000` = `1.5×` or `20000` = `2.0×`, or `null` = uncapped) checked cleanly in `BigInt`. |
| **Termination Payout** | **Mandatory.** All vested unused vacation must be paid out on final paycheck. | Keep an immutable append-only `pto_ledger_entries` audit trail so vested balance is always provable. |

#### Auditable `hire_date` Anniversary-Milestone Model
Compute completed years of service as of each pay period end date (`completedYears = fullYearsBetween(hire_date, period_end_date)` in shop local calendar dates, handling Feb 29 leap-day hires cleanly as Mar 1 or Feb 28):

| Tenure Tier (`min_years`) | Example Annual Vacation Entitlement | Weekly Accrual (`52` Mon–Fri weeks/yr) | Notes |
| :--- | :--- | :--- | :--- |
| **`0` to `< 1` year** (`min_years: 0`) | **`0` hours/yr** (`0` min) | `0` min/week | Probationary first year (shop-configurable). |
| **`1` to `< 3` years** (`min_years: 1`) | **`40` hours/yr** (`2,400` min / 1 wk) | `mulDivHalfUp(2400n, 1n, 52n) = 46` min/wk *(or exact annual-cap reconcile on week 52)* | Starts on 1st anniversary of `hire_date`. |
| **`3` to `< 5` years** (`min_years: 3`) | **`80` hours/yr** (`4,800` min / 2 wks) | `mulDivHalfUp(4800n, 1n, 52n) = 92` min/wk | Automatically steps up on 3rd anniversary. |
| **`5+` years** (`min_years: 5`) | **`120` hours/yr** (`7,200` min / 3 wks) | `mulDivHalfUp(7200n, 1n, 52n) = 138` min/wk | Automatically steps up on 5th anniversary. |

*Precision Tip for `@v126-architect` (Preventing 52-Week Rounding Drift):* `46 × 52 = 2,392` min (`39.87h`, 8 minutes short of `40.00h`). Instead of drifting by 8 minutes/year, compute cumulative target accrued through week `k` of the anniversary year via `mulDivHalfUp(annualMinutes, BigInt(weeksCompletedInYear), 52n) - alreadyAccruedThisYear` (or grant integer-minute increments that land on **exact `2400` / `4800` / `7200` minutes** at week 52!). And stamp `last_accrued_through` + `pto_ledger_entries` (`period_id` idempotency key) so running accrual twice never double-credits.

---

### 3.3 Mon–Fri Weekly Pay Period -> Following Friday Payday Workflow

- **Shop Workweek:** Default **Monday through Friday** (`workweek_days_jsonb = [1,2,3,4,5]` / `period_start` = Monday, `period_end` = Friday — or Mon–Sun calendar capture with Mon–Fri grid focus and optional Sat/Sun OT column if any weekend punches exist), with **Payday = Following Friday** (`payday_date = period_start + 11 days` if `period_end` is Friday `+7` days, i.e., `Friday of week N+1`).
- **Inline Bookkeeper Timecard Grid:** Bookkeepers audit Mon–Fri shift punches (missed clock-outs, forgotten meal breaks) in a single week grid before payroll export, editing or adding punches directly (`PATCH /v1/payroll/time-entries/:id`) while locked runs remain immutable.
- **PTO Request -> Approval -> Payroll Integration:**
  1. Technician submits a digital `Time Off` request (`SICK` or `VACATION`, date, decimal hours) from `/bay`.
  2. Bookkeeper/Owner approves or denies in the Payroll PTO Inbox; approval validates available balance (respecting 90-day sick waiting rule if configured) and deducts from `employee_pto_profiles` via an atomic `pto_ledger_entries` debit.
  3. Approved `SICK` / `VACATION` hours within `[period_start, period_end]` automatically flow into that employee's weekly payroll row and export to **ADP RUN / Workforce Now CSV** (and Gusto/QBD) — preventing double-deduction by marking `applied_payroll_period_id` on lock.

---

### 3.4 ADP RUN / Workforce Now Weekly CSV Import Layout

Per ADP RUN & ADP Workforce Now **Time Sheet Import** specifications:

1. **Strict CSV Rules:**
   - **Row 1 MUST be the exact header row** (never prepend `#` comment banners).
   - **Line endings:** RFC-4180 CRLF (`\r\n`).
   - **Decimal hours only:** Format minutes as decimal hours (`4.50`, NOT `4:30`).
   - **Formula-injection neutralization:** Use `escapeCsvCellRfc4180`.
   - **Exact Code & `File #` Matching:** `File #` must match ADP's employee File Number (including leading zeros if string-stored in `payroll_external_id`). Earnings/Hours codes (`REG`, `OVT`, `SIC`/`SICK`, `VAC`, `FLAT`, `COMM`, `NPROD`, `REST`, `BON`) **must match the shop's active Company Earnings & Deductions setup in ADP character-for-character** — therefore expose configurable `adp_sick_code` (default `SICK`), `adp_vacation_code` (default `VAC`), `adp_flat_code` (default `FLAT`), etc. on `shop_payroll_settings`!

2. **Verified Column Layout (Extending `apps/api/src/routes/payroll.ts:1165-1222`):**

| Column | Header | Format / Rule | Source |
| :---: | :--- | :--- | :--- |
| 1 | `Co Code` | 1–5+ char ADP Company Code | `shop_payroll_settings.adp_company_code` |
| 2 | `Batch ID` | Period identifier (e.g., `20261204` or `MM/DD/YY`) | `shop_payroll_settings.adp_batch_id` or `period_end` |
| 3 | `File #` | Exact ADP Employee File # | `staff_pay_plans.payroll_external_id` |
| 4 | `Employee Name` | Visual reference (`Last, First` or full name) | `users.full_name` |
| 5 | `Reg Hours` | Decimal hours (`0.00`) | Regular worked hours (hourly plans) |
| 6 | `O/T Hours` | Decimal hours (`0.00`) | Overtime hours (daily >8h / weekly >40h per CA rules) |
| 7 | `Hours 3 Code` | Default `SICK` (configurable, e.g., `SIC` / `PSL`) | CA SB 616 Sick Leave hours code |
| 8 | `Hours 3 Amount` | Decimal sick hours taken this period (`0.00`) | Approved `pto_requests` (`SICK`) in period |
| 9 | `Hours 4 Code` | Default `VAC` (configurable, e.g., `PTO`) | Vacation hours code |
| 10 | `Hours 4 Amount` | Decimal vacation hours taken this period (`0.00`) | Approved `pto_requests` (`VACATION`) in period |
| 11 | `Hours 5 Code` | `NPROD` | Non-productive wait/shop hours |
| 12 | `Hours 5 Amount` | Decimal hours (`0.00`) | `non_productive_minutes` |
| 13 | `Hours 6 Code` | `REST` | CA § 226.2 paid rest break hours |
| 14 | `Hours 6 Amount` | Decimal hours (`0.00`) | `rest_break_minutes` |
| 15 | `Earnings 3 Code` | `FLAT` or `COMM` | Flat-rate piece earnings or advisor commission |
| 16 | `Earnings 3 Amount` | Dollar amount (`0.00`) | `piece_earnings_cents` or `commission_cents + draw_topup_cents` |
| 17 | `Earnings 4 Code` | `BON` or `GUAR` | Efficiency bonus / guarantee / § 226.2 pay |
| 18 | `Earnings 4 Amount` | Dollar amount (`0.00`) | `bonusCents` |

*(Note: Verify with the shop's ADP representative that Time Sheet Import is enabled and confirm whether their ADP RUN template caps at `Hours 3`/`Hours 4` or supports `Hours 5`/`Hours 6`; if a shop's ADP setup only accepts 2 supplemental `Hours` slots, omitting `0.00` NPROD/REST rows or prioritizing `SICK`/`VAC` in `Hours 3`/`Hours 4` when `> 0` avoids ADP error `34636`.)*

---

## 4. Key Takeaways & Invariants for `@v126-architect`

1. **Line-Level Tax Truth (`packages/finance`):** Drive the CDTFA-401-A sales tax report from `line_items` (joined to finalized non-voided `invoices`) using `BigInt` integer cents and `mulDivHalfUp` pro-rata discount allocation, separating `SHOP_SUPPLY`, `HAZMAT_FEE`, `SUBLET` (taxable vs. non-taxable), and `Sales to Resellers` (with `Resale Cert #`), combining `REPAIR_LABOR + DIAGNOSTIC_LABOR` into 1 column, and omitting standalone Core/Tire/Fleet columns.
2. **Balanced `.iif` `DEPOSIT` (`TRNS + sum(SPL) === 0`):** Enforce exact-cent `BigInt` balance on every `TRNSTYPE=DEPOSIT` block, format `DATE` in `shops.timezone`, keep `COGS` out of the cash balance (memo or zero-net pair), and exclude `On Account / Fleet` A/R invoices from cash bank deposits.
3. **CA PTO Separation (`Sick` ≠ `Vacation`):** Never carry over front-loaded Jan 1 `40h` Sick Leave (`sick_allow_rollover = false`) and never forfeit earned Vacation (`always carryover`, optional `no-further-accrual` cap, `hire_date` anniversary tiers with week-52 exact-minute reconciliation).
4. **Timezone & CSV Discipline:** All daily closeout dates, CDTFA filing month bounds, and Mon–Fri payroll intervals must evaluate in `shops.timezone` (`AT TIME ZONE`), and all CSV/IIF exports must use RFC-4180 `\r\n` with `escapeCsvCellRfc4180` and zero row-1 comment headers.

---

## 5. Primary Sources

- **CDTFA-401-A Form & Instructions** (*State, Local, and District Sales and Use Tax Return* — Page 1 Lines 1–3, 12–20; Section A Lines 4–11) — California Department of Tax and Fee Administration (`cdtfa.ca.gov`).
- **CDTFA Publication 25** (*Auto Repair Garages and Service Stations*) & **18 CCR § 1546** (*Installing, Repairing, Reconditioning in General*) — California Code of Regulations Title 18 / CDTFA.
- **CA BAR B&P Code § 9884.8 & 16 CCR § 3357** — Separate parts/labor itemization and hazardous waste/environmental disposal fee disclosure rules.
- **QuickBooks Desktop `.iif` Import Kit & `Make Deposits` Documentation** — Intuit QuickBooks Desktop Help (`!TRNS`, `!SPL`, `!ENDTRNS`, `TRNSTYPE=DEPOSIT`, `Received From`, `From Account`, `Chk No.`, `Pmt Meth`).
- **CA DIR / DLSE Paid Sick Leave & SB 616 Guidance** (**CA Labor Code § 246**) — 40 hours / 5 days Jan 1 upfront front-load method, zero carryover requirement, 90-day usage waiting period, paystub notice.
- **CA DIR / DLSE Vacation Guidance** (**CA Labor Code § 227.3**, *Suastez v. Plastic Dress-Up Co.*) — Prohibition on "use it or lose it" vacation policies, vested wage payout on separation, reasonable accrual caps.
- **ADP RUN / Workforce Now Time Sheet Import Specification** — `Co Code`, `Batch ID`, `File #`, `Reg Hours`, `O/T Hours`, `Hours X Code/Amount`, `Earnings X Code/Amount` CSV format rules.
