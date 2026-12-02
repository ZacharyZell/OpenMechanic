# Usability Review — Persona 1/5: "Frank" (63yo Independent Shop Owner)

- **Persona:** Frank, 63, owns a 2-shop independent repair business (18 years on **Mitchell 1 Manager SE** + **QuickBooks Desktop**). Pays payroll **weekly (Mon–Sun)**. Wears **bifocals** on `1280×800` and `1440×900` shop-office monitors. Allergic to Silicon Valley / programmer jargon.
- **Account Tested:** `owner@multishop.local` (signed-in header displays `Jordan Taylor`), read-only walkthrough against `http://127.0.0.1:3100`.
- **Evidence Screenshots:** Stored in `/Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/frank-*.png`.

---

## Frank's Raw First-Person Verdict

> *"Look, I've run bays and paid mechanics every Friday for eighteen years. I want to sit down with my coffee at 7:15 AM, see how many cars are on the property, how many dollars are sitting on my floor, who owes me money past 30 days, and run my weekly payroll without calling my nephew who works in IT.*
>
> *Right now, OpenMechanic looks like it was written by a software engineer showing off to other software engineers. Before I even sign in, it's bragging about `IndexedDB photo outbox`, `timer mutex`, `Idempotent PO submission`, and `Caddy 2 in deploy/compose.yaml`. Once I sign in, I've got **26 links** crammed down the left side in **12-pixel type**—even with your `Simple` button turned on! To check if my backups are safe, I found **three different Backup screens**, one saying `0 snapshots recorded` and another bragging about `AES-256-GCM`, `FORCE RLS`, and `0024_golive_backup_and_diagnostics.sql`. I don't know what a `SHA-256 digest` is—I just want to know if a fire hits my office computer tonight, do I have yesterday's invoices and customer list?*
>
> *The underlying shop math and multi-shop comparison are actually strong once you find them—I really like the `Weekly · Monday (Mon–Sun)` payroll focus and the Genuine Motors vs. Petaluma Branch matrix—but you're hiding my money under developer acronyms and microscopic 10–12px badges."*

---

## Task-by-Task Findings & Click Counts

### 1. Landing & Sign-In (`1280×800`)
- **Screenshot:** `frank-login-landing-1280.png`
- **Click Count to Sign In:** **3 interactions** (fill `Work Email`, fill `Password`, click `Sign In`). Choosing `Shop Staff` vs `Customer / Driver` is a clean segmented toggle and defaults to `Shop Staff`.
- **What Confused Frank Immediately:**
  1. **Unauthenticated top nav & 6 module cards:** Even before logging in, the header displays `Counter`, `Schedule`, `CRM`, `Parts`, `Reports`, `Bay`, `Import`, `Settings`, plus `Book Service Online ->`, plus 6 dense feature cards on the right. Frank wonders *"Am I already logged in, or why are all my shop screens sitting next to a login form?"*
  2. **Developer README copy on the login screen:** The 6 cards read like backend engineering notes (`offline IndexedDB DVI photo outbox`, `single-active-job timer mutex`, `Idempotent PO submission`, `decoupled vendor/customer core return tracking`, `48–60px touch targets`, `BAR revision locks`, `Caddy 2 in deploy/compose.yaml`).
  3. **Post-login identity mismatch:** Signing in as `owner@multishop.local` displays **`Jordan Taylor`** in the top-right header instead of the logged-in owner's name or `Owner`.

---

### 2. First Impression vs. Mitchell 1 Manager SE WIP Screen
- **Screenshots:** `frank-landing-1280.png`, `frank-landing-1440.png`, `frank-sidebar-clutter.png`, `frank-counter-table.png`
- **Sidebar Link Count:** **26 visible sidebar items** (`+ Check In Car`, 13 under `DAILY DESK`, 9 under `SHOP OFFICE`, 2 under `SWITCH TO`, plus `Genuine Motors` header link).
  - **Broken `Simple | Pro` Toggle:** Toggling between `Simple` and `Pro` in the top bar **keeps all 26 sidebar items visible**. `Simple` mode does not simplify the navigation at all.
  - **Cut-off at `1280×800`:** On a standard `1280×800` laptop screen, the sidebar cuts off right after `Specials & Campaigns`. Every owner-critical link (`Payroll`, `Money & Reports`, `Shop Settings`, `Import Old Data`, `Setup Wizard`, `+ Add Shop`, `Mechanic Bay Mode`, `Backups & Exports`) is **pushed below the fold** and requires scrolling the sidebar independently.
- **Can Frank Immediately See Cars in Shop & Dollars on the Floor?**
  - **Cars in Shop:** **Yes (partially)** — `79 ROs shown` and four count cards (`To Start: 33`, `Waiting on Parts: 13`, `In Progress: 22`, `Finished: 11`).
  - **Dollars on the Floor (Open WIP $):** **NO.** Neither the default `Kanban` board nor the `Table` view displays the total dollar value of open repair orders! In **Mitchell 1 Manager SE**, the Work-In-Progress (WIP) screen is a clean table with a live **Total WIP $** readout right on the main screen. In OpenMechanic, Frank has to click into `Money & Reports` (below the sidebar fold!) just to learn there is **`$16,622.00`** of Open WIP on the floor.
  - **Kanban Clipping & Duplicate Buttons:** At both `1280×800` and `1440×900`, only 4 of the 9 workflow lanes (`Intake`, `DVI Insp`, `Await Auth`, `Wait Parts`) fit horizontally; `In Bay`, `QC / Road`, and `Ready` are hidden off-screen. Meanwhile, the exact same check-in action appears **3 times** in 150px of vertical space (`+ Check In Car` in sidebar, `+ Check In a Car` blue button, and `New Intake (F9)` top right), alongside a `Shop Setup: 4 of 7 steps ready (57%)` banner and `Bay Tablet QR Code`.
  - **Table View (`frank-counter-table.png`):** Much closer to Mitchell 1 Manager SE and far calmer for a 63-year-old, but still wastes top vertical space on the setup banner + 4 action buttons + filter box before showing even 6 rows, and still lacks a `Total WIP $` sum.

---

### 3. Weekly Payroll (`Payroll`)
- **Screenshots:** `frank-payroll.png`, `frank-payroll-plans.png`
- **Click Count:** Scroll sidebar down -> `Payroll` (**1 click + scroll**) -> `/counter/payroll`.
- **What Works Well (vs. QuickBooks Desktop / Mitchell 1):**
  - The top pill `WEEKLY · Monday (Mon–Sun)` and 1-click `Run This Week` / `Run Last Week` buttons match how independent shops actually pay techs every week.
  - `Employee Pay Plans (5)` clearly lists `Alex Rivera`, `Casey Chen` (`Flat $48.00/hr · Hourly $28.00/hr`), `Marcus Reyes`, etc.
- **What Confuses or Annoys Frank:**
  1. **Raw DB field names in a yellow warning box:** The disclaimer prints snake_case column names directly to the owner: `billed_hours, flagged_hours, productive_minutes, non_productive_minutes, rest_break_minutes, and unpaid_meal_minutes`.
  2. **Statutory & export jargon:** `CA § 226.2 On`, `RFC-4180 Gusto/ADP/QBO exports`, `DST-safe payroll boundaries`, `Canonical OpenMechanic CSV`, `Min Realized GP% Gate (%)`, `Recoverable Period Draw ($)`. Frank knows California rest-break pay is required, but wants plain English (*"CA Piece-Rate Rest Break Pay: On"*), not `RFC-4180` or `Min Realized GP% Gate`.
  3. **Empty Day-1 state + bizarre efficiency number:** `Pay Periods & Review (0)` says `No Payroll Periods Generated Yet`. Worse, over in `Money & Reports` and `Multi-Location`, Casey Chen shows **`988.9% Eff.` (`85.70h` flagged vs `8.67h` clocked)**—which makes Frank think the timeclock math is completely broken.
  4. **Visual Overlay Bug (`frank-payroll-plans.png`):** When opening the `Weekly & Statutory Payroll Settings` modal, the dark modal backdrop stops halfway down the left sidebar, leaving `Payroll` through `Backups & Exports` bright white while the upper half of the sidebar is dimmed.

---

### 4. Who Owes Money (AR / Fleet Billing)
- **Screenshot:** `frank-reports-ar.png`
- **Click Count:**
  - From sidebar: Scroll sidebar -> `Money & Reports` (**1 click + scroll**) -> scroll ~60% down the page to **`Fleet Net-30 & Open A/R Aging`**.
  - **Zero dedicated "Receivables / Unpaid Invoices" nav item:** Neither `Cars in Shop` nor `Customers & Cars` nor a top-level `Invoices & A/R` link leads directly to "Who owes me money?". `Fleet Accounts` (`1 click`) -> `Consolidated Billing` (`2nd click`) only shows fleet accounts (`$1,002.15`), hiding retail A/R (`Elena Vance`, `$1,370.04`).
- **Critical UX Gaps vs. QuickBooks Desktop A/R Aging:**
  1. **Overdue balance isn't flagged in red:** Under `Fleet Net-30 & Open A/R Aging`, `Elena Vance` (`RETAIL`, `Due on Receipt`) has **`$1,370.04`** sitting in the **`1–30d`** bucket—meaning she is overdue on a `Due on Receipt` invoice—yet there is **no red `OVERDUE` badge**, no sorting by most-overdue, and no "Send Reminder" button.
  2. **Conflicting payment terms across screens:** On `Money & Reports`, Elena Vance says **`Due on Receipt`**. Clicking `Statement →` opens `/counter/customers/.../statement`, which says **`Terms: Net 30`** and `(1d past due)`.
  3. **Accounting jargon (`FIFO ORDER`):** The payment box says `Record Batch Payment (FIFO)` — *"Applies one check, ACH, or card batch payment across the oldest open invoices in strict FIFO order."* QuickBooks Desktop simply lets you check off invoices or click *"Auto-apply to oldest invoices"*; a shop owner shouldn't have to remember inventory accounting acronyms (`FIFO`) just to deposit a check.

---

### 5. "Are My Shop Backups Safe?" (Backups, Go-Live Readiness, Light vs. Dark Density)
- **Screenshots:** `frank-golive-jargon.png`, `frank-golive-dark.png`, `frank-backups.png`, `frank-settings-backups.png`
- **Click Count:**
  - Path A: Scroll sidebar -> `Backups & Exports` (**1 click + scroll**) -> pops open a tiny menu (`Accounting CSV`, `QuickBooks IIF`, `Full JSON Backup`).
  - Path B: Scroll sidebar -> `Shop Settings` -> `Backups (0)` tab (**2 clicks + scroll**).
  - Path C: Scroll sidebar -> `Go-Live Readiness` (**1 click + scroll**).
- **The Backup Identity Crisis:**
  - On `Shop Settings -> Backups (0)`, Frank reads: **`Snapshot History (0) — No backup snapshots recorded yet.`** That makes him panic that nothing is backed up!
  - On `Go-Live Readiness`, he reads: **`PASSED (Verified) AES-256-GCM Backup & Restore Drill`** with `14 ms` and a 64-character `SHA-256 Checksum`.
  - On the sidebar button `Backups & Exports`, it offers `Full JSON Backup` (`JSON`) and `QuickBooks IIF`. None of the three screens explain in plain English: *"Your shop data is automatically saved every night; click here to download a copy to a USB thumb drive."*

#### Font Sizes & Visual Density (Measured at `1280×800`)
- **Measured `body` computed font-size:** `16px` — **misleading**, because almost every label, table cell, sidebar link, and badge uses **`10px`, `11px`, or `12px`**:
  - **`Payroll` (`/counter/payroll`):** 57 elements at `12px`, 2 at `11px`, 3 at `10px`.
  - **`Money & Reports` (`/counter/reports`):** **173 elements at `12px`**, **68 at `11px`**, **6 at `10px`** (including `Avg Repair Order (ARO)`, `Total GP% & Revenue`, `Eff. Labor Rate & DVI Conv.` captions).
  - **`Go-Live Readiness` (`/counter/go-live`):** **137 elements at `12px`**, **41 at `11px`**, **23 at `10px`** (raw SQL table names `repair_orders`, `inventory_items`, `canned_jobs` in `10px` uppercase; 64-char SHA-256 digest in `11px`; thermal receipt preview field names `ro_number`, `subtotal_cents: 24500` in `10–11px`).
  - **`Multi-Location` (`/counter/enterprise`):** **169 elements at `12px`**, **11 at `11px`**, **3 at `10px`**.
- **Light (`Daylight`) vs. Dark (`Under-Lift`) (`frank-golive-dark.png`):**
  - `Under-Lift` dark mode has decent card-border contrast and avoids pure-black glare, **but keeps the exact same `10px`/`11px`/`12px` typography and dense pill clutter** (`Pass` + `DATABASE`, `Pass` + `SHOP_CONFIG`, `Pass` + `FINANCE_TAX`, `Head: 0024_golive_backup_and_diagnostics.sql`). For bifocals in a bright front office, `Daylight` is clearer, yet both themes force Frank to lean toward the monitor to read `10–11px` labels.

---

### 6. Multi-Location Comparison (`Genuine Motors` vs. `Petaluma Branch`)
- **Screenshot:** `frank-multilocation.png`
- **Click Count:** Scroll sidebar -> `Multi-Location` (**1 click + scroll**) -> `/counter/enterprise`.
- **What Works Well:**
  - The side-by-side shop cards (`Genuine Motors` vs. `Petaluma Branch`) and `Location Benchmark Matrix` table give Frank a true executive comparison in one view, plus `Inter-Shop Parts Transfers` (`TRF-2026-001`, 2 brake rotors, `$108.00`, `Approve` button) is genuinely useful for a 2-shop owner.
- **What Confuses Frank:**
  1. **Acronym soup in column headers:** `ARO`, `Parts GP%`, `Total GP%`, `ELR`, `Tech Eff%`, `Open WIP`, `Stock Value` (compared to Mitchell 1's *Avg Ticket*, *Parts Margin %*, *Labor Rate/Hr*).
  2. **Absurd `1029.2%` / `988.9%` Tech Efficiency:** Both the top KPI card (`TECH EFFICIENCY % 1029.2%`) and `Genuine Motors` (`988.9%`) show ~1,000% efficiency, while `Petaluma Branch` shows `0.0%`. No real shop runs at 1,029% efficiency—if seeded flagged hours are out of sync with clocked punches, it destroys Frank's trust in all the numbers on the page.
  3. **Unflagged 9.8% Parts Margin at Petaluma:** `Petaluma Branch` has a **`9.8%` Parts GP%** (vs `52.9%` at `Genuine Motors`—losing money on parts!), yet there is zero amber/red warning indicator calling Frank's attention to it.
  4. **Inconsistent numbers between pages:** `Money & Reports` shows `Total GP% & Revenue: Rev $21,937.00` (includes open ROs in the chart/breakdown) alongside `Org Revenue: $3,286.69` (`4 closed invoice(s)`), while `Multi-Location` shows `Consolidated Revenue: $3,286.69` and `WIP: $16,890.50 (80)`. Calling open estimates "Revenue $21,937.00" on one card and "$2,797.19" on the next card guarantees a 20-minute argument with his bookkeeper.

---

## Cryptic & Developer Jargon Catalog (Observed Live)

| Observed Term / Acronym | Where Frank Saw It | What Frank Thinks / Asks | Plain-English Shop Replacement |
|---|---|---|---|
| `0024_golive_backup_and_diagnostics.sql` | Go-Live Readiness scorecard | *"Is my software broken? Why am I looking at `.sql` filenames?"* | `System Database: Up to date` (hide behind Advanced/Support) |
| `FORCE RLS (6 tables)` / `FORCE ROW LEVEL SECURITY Isolation` | Go-Live Readiness | *"Force what? Is that a security warning?"* | `Shop Data Privacy Lock: Active` |
| `AES-256-GCM` / `SHA-256 Checksum: 5f83783...` / `Simulate Tamper Check` | Go-Live Readiness, Settings -> Backups | *"Looks like hacker gibberish. Is my data backed up or not?"* | `Encrypted Backup Verified (Dec 1)` + `Download Copy` |
| `PostgreSQL 17 & Schema Migration Head` | Go-Live Readiness | *"What is a migration head?"* | Move out of Shop Owner UI into Tech Support Diagnostics |
| `SSE Live` | Dispatch & Bay Board (`Cars in Shop`) | *"SSE? Is that a smog check thing?"* | `Auto-Updating` (or a simple green `Live` dot) |
| `IndexedDB DVI photo outbox` / `timer mutex` / `Idempotent PO submission` / `Caddy 2 in deploy/compose.yaml` | Pre-login landing page | *"This reads like a programmer's resume, not Mitchell 1."* | *"Works even if shop Wi-Fi drops"* / *"1-tap tech timers"* / *"Prevents double-ordered parts"* |
| `RFC-4180 Gusto/ADP/QBO exports` / `Canonical OpenMechanic CSV` | Weekly Payroll | *"What's an RFC-4180? I just need Gusto or QuickBooks."* | `Gusto / ADP / QuickBooks Payroll Export` |
| `billed_hours`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, `unpaid_meal_minutes` | Weekly Payroll warning banner | *"Why are there underscores in my payroll warning?"* | *"Billed hours, flat-rate flagged hours, clocked time, and breaks"* |
| `CA § 226.2` / `Min Realized GP% Gate (%)` / `Recoverable Period Draw` | Weekly Payroll & Settings | *"Spell out the rule once; don't make me read legal section numbers on every badge."* | `CA Piece-Rate Break Pay: On` / `Minimum Profit % for Bonus` |
| `Strict FIFO order` | Customer Statement (`Record Batch Payment`) | *"FIFO is how I stock oil filters, not how I deposit a check."* | `Apply to oldest open invoices first` |
| `HTTP 428 guard in LIVE mode` / `BYO Integrations` / `BYO QBO` / `COA 8-Slot Mapper` | Money & Reports, Settings, Go-Live | *"What is HTTP 428? And what's BYO—Bring Your Own Beer?"* | `QuickBooks Not Connected` / `Connected Apps` / `QuickBooks Account Mapping` |
| `Deterministic BigInt integer-cent reporting` | Money & Reports subtitle | *"I don't care what BigInt is. Just don't drop my pennies."* | `Exact-cent financial reporting` |
| `subtotal_cents: 24500` / `CARD_TERMINAL` / `ro_number` | Go-Live Print Calibration receipt preview | *"Why does my sample receipt print `24500` instead of `$245.00`?"* | Show formatted receipt labels (`Subtotal: $245.00`, `RO #1099`) |
| `ELR` / `ARO` / `GP%` / `DVI Conv.` | Money & Reports, Multi-Location | *"I know ARO and GP, sort of, but ELR? Spell it out on the tile."* | `Effective Labor Rate ($/hr)`, `Avg Ticket`, `Gross Profit %` |
| `JSON` / `IIF` / `ISO 3779 VIN check-digits` | Backups & Exports, Go-Live CSV Validator | *"Which button do I click for QuickBooks Desktop vs. saving a backup?"* | `QuickBooks Desktop (.iif)` / `Portable Shop Backup File` |
| `FMCSA 49 CFR 396.17` | Fleet Accounts | Legal code instead of plain label | `Annual DOT Inspection (FMCSA)` |
| *(Note on `bps`)* | Checked Payroll, Tax & Matrices, Go-Live | *Did NOT appear as `bps` on the owner screens visited (`GP%`, `%`, and `$/hr` were used instead).* | Keep using `%` rather than basis points (`bps`) |

---

## Top 7 Fixes Frank Demands

1. **Cut the Sidebar from 26 Links to ~8 Plain-English Groups (and Make `Simple` Mode Actually Simple):**
   - Put `Cars in Shop`, `Appointments`, `Customers & Fleet`, `Parts`, `Payroll`, `Money & A/R`, `Multi-Shop`, and `Settings` above the fold at `1280×800`. Move `Go-Live Readiness`, `Import Old Data`, `Setup Wizard`, `Data Hub`, and `+ Add Shop` under `Settings` or `Setup`.
2. **Put "Total Dollars on the Floor (Open WIP $)" + Default Table View Option Front & Center:**
   - Like Mitchell 1 Manager SE's WIP screen, show `Cars in Shop: 79` **next to** `Open WIP on Floor: $16,622.00` right at the top of `/counter`, remove duplicate `+ Check In Car` buttons, and remember Frank's `Table` view preference.
3. **Bump UI Font Floor from `10–12px` to `13–14px` Minimum for Bifocals:**
   - Sidebar links (`12px`), section headers (`10px`), KPI subtitles (`11px`), and table cells (`12px`) should be at least `13px–14px` (`11–12px` max for non-critical metadata), and fix the `Payroll Settings` modal backdrop so it covers the entire sidebar.
4. **Create One Plain-English "Who Owes Me Money (A/R)" View & Fix Contradictory Terms:**
   - Add a direct `Unpaid Invoices / A/R` entry or prominent card, flag `1–30d` / past-due `Due on Receipt` invoices in **red `OVERDUE`**, reconcile `Due on Receipt` vs `Net 30` on `Elena Vance`, and replace `strict FIFO order` with *"Apply to oldest invoices first"*.
5. **Unify the 3 Backup Screens & Strip Developer Diagnostics Out of Owner Screens:**
   - Merge `Backups & Exports`, `Shop Settings -> Backups (0)`, and `Go-Live Readiness` backups into **one** calm backup page: *"Last Automatic Backup: Dec 1 · Download Copy to Computer."* Hide `0024_...sql`, `FORCE RLS`, `AES-256-GCM`, `SHA-256`, `PostgreSQL 17`, `HTTP 428`, `IndexedDB`, and `mutex` behind an `Advanced / Support Info` drawer—and strip all backend jargon off the login page!
6. **Fix the `988.9%` / `1,029.2%` Tech Efficiency & Revenue vs. Open-RO Mismatch:**
   - Do not divide 85.70 seeded flagged hours by 8.67 clocked hours and print `1029.2%` on an owner dashboard; cap/flag missing clock data cleanly (`Clocked hrs incomplete`) and never label open WIP estimates as `Rev $21,937.00` when closed invoiced revenue is `$2,797.19`.
7. **Flag Anomalies in Multi-Location Comparison:**
   - Keep the great `Genuine Motors` vs `Petaluma Branch` matrix, but spell out `Avg Ticket` / `Effective Labor Rate` / `Gross Profit %` and highlight `Petaluma Branch`'s **`9.8%` Parts Margin** in amber/red so an owner spots the leak in 2 seconds.
