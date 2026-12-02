# Usability Audit: Persona 3/5 — "Linda" (61yo Busy Front-Desk Service Advisor)

**Persona:** Linda, 61-year-old front-desk Service Advisor / Office Manager who uses **Shopmonkey, Tekmetric, and R.O. Writer** daily while juggling a counter customer, ringing phone, and parts runner.  
**Environment:** Live Playwright blind-UI walkthrough (`advisor@shopa.local`, `1280x800` & `1440x900`, zero `getByTestId` usage, zero source-code reads, read-only / non-destructive validation testing).  
**Screenshots Captured:**
- [linda-dispatch-1280.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-dispatch-1280.png) (`1280x800` Dispatch Board)
- [linda-intake-form.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-intake-form.png) (`1440x900` 30-Second Vehicle Intake)
- [linda-intake-newcust.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-intake-newcust.png) (`1280x800` Intake `+ New Customer` messy-input check)
- [linda-ro-editor.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-ro-editor.png) (`1440x900` RO `#1001` Service Order Builder)
- [linda-parts-orders.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-parts-orders.png) (`1280x800` Parts & Orders Hub)
- [linda-warranties-cores.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-warranties-cores.png) (`1280x800` Warranty, Cores & Sublets)
- [linda-loaners-kiosk.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-loaners-kiosk.png) (`1280x800` Kiosk, Loaners & Shuttle)
- [linda-sms-inbox.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-sms-inbox.png) (`1280x800` Two-Way Customer SMS Inbox)
- [linda-appointments.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/linda-appointments.png) (`1280x800` Bay Schedule & Advisor Comms Inbox)

---

## Executive Summary (Linda's Gut Reaction)

OpenMechanic has real shop DNA—plate-to-VIN, canned jobs (`/`), 27-point DVI-to-estimate buttons, BAR disclosures, and a split-screen RO builder with live parts lookup—that genuinely echoes **Tekmetric** and **Shopmonkey**. However, at the front counter with a customer waiting and the phone ringing, it currently feels like **an engineer's command center bolted onto a shop system**:

1. **Silent money-entry corruption (`$45.00` → `$0.45`):** In RO `Add Line`, `Cost $` is a `type="number"` input pre-filled with `0.00`. Typing `$45.00` drops `$` and appends digits after `0.00`, producing **`0.450000`** ($0.45 instead of $45.00).
2. **Walk-in customer trap:** `/counter/intake` pre-selects the first customer in the dropdown (`David Keller` / `Bob Miller`) instead of an empty `"-- Choose Customer --"` prompt, and `+ New Customer` accepts dashed phone `415-555-8899` without normalizing to `+14155558899` before sending `"phone_e164":"415-555-8899"` to the API.
3. **Broken `Simple` vs `Pro` promise:** `Simple` is active by default, yet Linda still sees all **24 sidebar links/buttons**, `Total GP 85.5%`, `CA_BAR`, `SSE Live`, `Nav Mode: ↑↓←→ move`, and `Optional RO ID (UUID)`.
4. **Too many disconnected hubs & duplicate SMS inboxes:** Linda has to mentally map **5 separate counter pages** (plus `Inventory & Tires`) for things Tekmetric/Shopmonkey keep within 1–2 views, including **two separate SMS inboxes** (`/counter/inbox` vs `/counter/schedule` → `Advisor Comms Inbox`) and **two contradictory Core tables** (`Parts -> Cores & Returns (0)` showing 0 records vs `Warranties -> Parts Cores & Aging (3)` showing `$202.00` unrecovered).
5. **Raw database enums on customer-facing printouts & approval bars:** Printed written estimates (`/print`) display **`Replaced Parts Return: NOT_REQUESTED`** and **`REPAIR_LABOR`**, while RO headers show `CA_BAR`, `IN_PERSON_SIGN`, and `CREDIT_PENDING`.

---

## 1. Walk-In Check-In & Messy Human Inputs (`/counter/intake`)

| Test Scenario | Input Typed by Linda | Observed Behavior | Shopmonkey / Tekmetric Comparison | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Lowercase License Plate** | `7abc123` | Auto-uppercases cleanly to `7ABC123`. | Matches Shopmonkey/Tekmetric auto-uppercase. | **Pass** |
| **Plate Lookup (no BYO key)** | Click `Lookup Plate` | Shows: *"No live Plate-to-VIN provider connected yet (HTTP 428). Configure a BYO vendor key in Settings or preview with deterministic Sandbox data."* | Tekmetric/Shopmonkey either include Plate-to-VIN natively or say *"Plate lookup isn't set up yet—enter VIN or Year/Make/Model below."* No advisor knows `HTTP 428` or `BYO`. | **Jargon Fail** |
| **Bad Check-Digit VIN** | `1HGCV1F30JA000009` | Inline warning: *"Check digit mismatch — verify 9th character or continue with manual YMM"*. | Helpful, non-blocking, clearly tells her what to check. | **Pass** |
| **Phone with Dashes** | `415-555-8899` in `Mobile Phone (SMS)` (placeholder `+14155550199`) | No auto-formatting on blur; client validation passes and submits raw `"phone_e164":"415-555-8899"` to `POST /api/v1/customers`. | Tekmetric/Shopmonkey accept `(415) 555-8899` or `415-555-8899`, auto-format visually, and normalize to E.164 behind the scenes. | **Fix Needed** |
| **Mileage with Comma & Unit** | `45,200 mi` in `Odometer In (mi)` (`type="number"`) | Typing via keyboard silently drops `,`, spaces, and `mi` to leave `45200`; however, programmatic/paste input with commas fails on `type="number"`. | Better as a text/numeric-masked field that cleanly strips `,` and `mi` on paste/blur. | **Partial** |
| **Existing Customer Default** | Open `/counter/intake` | `Select Customer` pre-selects the first customer in the alphabet/list (`David Keller` / `Bob Miller`). | R.O. Writer / Tekmetric leave customer blank until searched/selected so a walk-in is never billed to the wrong customer. | **High-Risk Bug** |
| **Money Input with `$` (RO `Add Line`)** | `$45.00` in `Cost $` | Field starts with `0.00` inside `type="number"`. Typing `$45.00` strips `$` and appends digits after `0.00` → **`0.450000`** ($0.45!). | Shopmonkey/Tekmetric select-all on focus, strip `$`/commas, and store `$45.00`. | **Critical Bug** |

---

## 2. Single-RO Workflow (`#1001`, `#1102`, `#1103`) vs. Shopmonkey & Tekmetric

Opening RO `#1001` from the Dispatch Board takes **1 click**, and the 2-column **Service Order Builder** (Jobs on left, Parts Lookup / Repair Info / DVI on right) is structurally close to **Tekmetric's RO screen**. Where Linda stumbles:

1. **Duplicate & Hair-Trigger Approval Buttons:**
   - RO `#1001` displays **two stacked approval buttons** inches apart: `Send for Customer Approval` (blue CTA inside the `Next Step:` banner) and `Send Customer Approval` (blue CTA in the BAR bar right below it).
   - Clicking `Send Customer Approval` immediately fires `POST /api/v1/repair-orders/.../revisions` **with no preview modal or SMS/Email confirmation dialog**. Linda cannot inspect what Elena Vance will see before sending.
   - Once sent (`RO #1102`, `Sent v1 · Awaiting Customer`), there is **no "Copy Approval Link" or "Preview Customer Portal" button** on the RO—and the `Next Step:` banner still tells her *"Send this estimate to the customer..."* with an active `Send for Customer Approval` button!
2. **Header Button & Data Overload (even in `Simple` mode):**
   - The RO toolbar packs **10 buttons/controls** across 2 wrapped rows (`Intake / Drop-Off`, `Sync`, `Hide Tools`, `Print / PDF`, `Oil Sticker`, `2x2 Sticker`, `80mm Receipt`, `Repair Info`, `Apply Promo`, `Finalize Invoice`).
   - `Total GP 85.5%`, `PARTS RETAIL / GP $2,225.00 · 49.4%`, and `EFF. LABOR RATE $185.00/hr · 30.00h` sit prominently at the top even in `Simple` mode (Shopmonkey/Tekmetric tuck internal GP% into a toggleable Profit/Margins drawer so customers standing near the counter screen don't see shop cost/markup!).
3. **Adding a Job / Part:**
   - `[/] Insert Canned Job` and `+ Add Blank Job` work quickly (1–2 clicks), and `DVI (4)` has a great `+ Add Estimate Job` button per finding.
   - However, `Add Line` exposes raw code enums in the `Type` dropdown: `PART`, `REPAIR_LABOR`, `DIAG_LABOR`, `SUBLET`, `SHOP_SUPPLY`, `HAZMAT_FEE`, `CORE_DEPOSIT`.
   - `Parts Lookup` works fast, but shows `Cutoff 17:00:00` (military time with seconds) and `Attr. fee: $3.95 (2.5%)` (marketplace attribution fee) right below `Sell $288.20`.
4. **Warranty / Sublet / Core Visibility & Printing:**
   - On RO `#1001` (50 lines across 5 jobs), `Warranty Split, Sublets, Cores & RMAs (0)` is buried at the very bottom below all line items. On RO `#1103`, it renders `Status CREDIT_PENDING` and `By Elena Vance (IN_PERSON_SIGN)`, and `Quick Service Specs` renders `3.7 qt qt` (duplicated unit).
   - `Print / PDF` navigates in-page to `/counter/ro/.../print` and prints raw enums **`Replaced Parts Return: NOT_REQUESTED`** and **`REPAIR_LABOR`** onto the customer's legal written estimate.

---

## 3. Multi-Page Mental Mapping vs. Tekmetric's Shop Board & Job Board

In **Tekmetric**, Linda lives on **Shop Board** (RO status) and **Job Board** (tech/bay assignments + parts status) and handles SMS, appointments, parts ordering, and approvals inside the RO or a slim side drawer. In OpenMechanic, Linda has to bounce across **6+ distinct top-level pages**:

| Page / Feature | Tabs / Sub-views | Mental-Mapping Friction vs. Tekmetric / Shopmonkey |
| :--- | :--- | :--- |
| **Cars in Shop** (`/counter`) | `Kanban` / `Table` + 4 summary KPIs + lane/tech filters | **3 separate Check-In buttons** on screen (`+ Check In Car`, `+ + Check In a Car` with double `+`, `+ New Intake (F9)`). `Service Advisor Checklist (80% READY)` banner steals top fold space. At `1280x800`, Kanban shows only 4 of 9 lanes (`Intake`, `DVI Insp`, `Await Auth`, `Wait Parts`), hiding `In Bay`, `QC / Road`, `Ready`, `Invoiced`, `Closed` off-screen horizontally. |
| **Parts & Orders** (`/counter/parts`) | **9 tabs:** `To Order`, `Open POs (4)`, `Receiving`, `Cores & Returns (0)`, `Catalogs`, `Marketplace`, `Supplier Scorecards (5)`, `Wholesaler Punchout`, `Commission Ledger` | **Tab overload.** Staged PO asks for **`Optional RO ID (UUID)`** (no RO `#1001` picker!). **`Cores & Returns (0)`** claims *"No core return records match this filter"* while linking out to `/counter/warranties` which has **3 open cores (`$202.00`)**—contradictory counts! Receiving uses raw enums `EXACT`, `SHORT_SHIP`, `BACKORDER`, `DAMAGED_RMA`. |
| **Warranty, Cores & Sublets** (`/counter/warranties`) | **4 tabs:** `Parts Cores & Aging (3)`, `Defective RMAs & Labor (1)`, `Extended Warranty & Split (1)`, `Sublet Work Orders (1)` | Strong business tracking, but **separated from Parts Receiving and ROs**, and literally prints backticked code ``(`WARRANTY_ESC`)`` in the page subtitle and `1 awaiting WARRANTY_ESC split` in the KPI card. |
| **Kiosk, Loaners & Shuttle** (`/counter/loaners`) | **3 tabs:** `After-Hours Kiosk (3)`, `Loaner Fleet & Agreements (2)`, `Shuttle Dispatch (2)` | Bundles 3 unrelated counter workflows under one sidebar link; night-drop customers waiting to be checked in (`Bob Miller KD-D5D15`, `Jordan Morales KD-101`) do **not** surface as a reminder on `Cars in Shop` (`Dispatch`). |
| **SMS Inbox** (`/counter/inbox`) **vs.** **Appointments** (`/counter/schedule`) | `SMS Inbox` (full page) **vs.** `Bay Timeline` / `List` + `Online Booking Requests` + `Advisor Comms Inbox` | **Duplicate SMS inbox:** `/counter/schedule` embeds a second `Advisor Comms Inbox` right beside Appointments, while `/counter/inbox` is a separate page. Sidebar badge showed `2` unread across pages while `/counter/inbox` header read `1 unread` (until `/counter/inbox` was opened, after which the sidebar badge updated to `1`). |

---

## 4. Sidebar, Tab Overload, Jargon & Click-Count Audit

### Sidebar & Navigation Counts
- **Total Sidebar Controls:** **24** (`1` brand link + `1` primary CTA `+ Check In Car` + `13` under `DAILY DESK` + `7` under `SHOP OFFICE` + `2` under `SWITCH TO`, including `Backups & Exports` button).
- **Fold Overflow at `1280x800`:** Sidebar total height is `1648px` (more than **2×** viewport height), pushing `SHOP OFFICE` (`Payroll`, `Money & Reports`, `Shop Settings`, `Import Old Data`, `Setup Wizard`) and `SWITCH TO` completely below the fold.
- **`Simple` vs `Pro` Mode Audit:** Switching between `Simple` and `Pro` keeps all **24 sidebar items** identical; `Pro` only adds `F9`/`F10` badges, `Actions ⌘K`, and a footer shortcut bar.

### Jargon Audit (Observed UI Strings Confusing to a 61yo Advisor)
- **Raw Enums & Code Tokens:** `WARRANTY_ESC` (with backticks in subtitle), `CA_BAR`, `NOT_REQUESTED`, `REPAIR_LABOR`, `DIAG_LABOR`, `SHOP_SUPPLY`, `HAZMAT_FEE`, `CORE_DEPOSIT`, `IN_PERSON_SIGN`, `CREDIT_PENDING`, `HOTSHOT_VAN`, `SLA: ON_TIME` / `SLA: LATE`, `EXACT` / `SHORT_SHIP` / `BACKORDER` / `DAMAGED_RMA`, `IN CORE BIN` / `AWAITING PICKUP` / `SHIPPED TO VENDOR`.
- **Developer / Compliance Acronym Soup:** `SSE Live`, `HTTP 428`, `BYO` ("BYO vendor key", "BYO Subscription"), `Optional RO ID (UUID)`, `17-char ISO 3779 check-digit`, `NHTSA vPIC`, `ODI TSB`, `MIL on`, `16 CCR § 3353`, `16 CCR § 3356`, `BAR ARD #`, `TCPA STOP`, `Attr. fee`, `Zero Seat Taxes` (footer), `3.7 qt qt` (typo). *(Note: `Bps` and `FIFO` did not appear on the counter/settings/inventory screens inspected in this pass.)*

### Click-Count Audit (Everyday Counter Tasks)
| Counter Task | Current Clicks | Friction Points |
| :--- | :--- | :--- |
| **Check in walk-in (new customer)** | **14+ clicks/fields** (Sidebar `+ Check In Car` → `+ New Customer` → Type/First/Last/Phone → Year/Make/Model/Odo/Key Tag → Concern → `Create RO`) | Customer defaults to an existing customer; phone doesn't normalize `415-555-8899`; plate lookup hits raw `HTTP 428` if unconfigured. |
| **Open RO & add canned job** | **4 clicks** (RO card → `[/] Insert Canned Job` → search/select job → confirm) | Very fast once inside RO; keyboard `/` works well. |
| **Add custom part line (`$45.00`)** | **6+ clicks/fields** (`Add Line` → Type → Description → Qty → `Cost $` → `Add`) | Typing `$45.00` into `Cost $` silently turns into `$0.45` (`0.450000`). |
| **Preview & send approval link** | **Not possible to preview before send** (`1` click immediately creates/sends revision; `0` preview/copy-link buttons on `Await Auth` ROs) | Two duplicate `Send Customer Approval` buttons; no "Preview as Customer" or "Copy Approval URL" on `#1102`. |
| **Receive PO & link to RO** | **4–5 clicks** (`Parts & Orders` → `Receiving` → select PO → pick `EXACT` enum → `Confirm PO Check-In`) | Staging a manual PO asks for `Optional RO ID (UUID)`; cores split between 2 pages (`0` vs `3`). |

---

## Top 7 Highest-Impact Fixes for Linda

1. **Fix Money & Phone Inputs Immediately (P0):**
   - Replace `type="number"` + pre-filled `0.00` on `Cost $` / `Price $` / `Core $` with smart currency inputs that select-all on focus and strip `$`/commas cleanly (preventing `$45.00` → `0.450000`).
   - Auto-format `(415) 555-8899` / `415-555-8899` and normalize to `+14155558899` on blur/submit before API calls.
2. **Fix Intake Default Customer & Error Copy (P0):**
   - Default `Select Customer` to an empty `"-- Choose or Create Customer --"` state—never pre-select a random customer.
   - Replace `HTTP 428` / `BYO vendor key` / `deterministic Sandbox data` with plain shop language.
3. **Humanize All Raw Enums Across UI & Customer Printouts (P0):**
   - Never render `NOT_REQUESTED`, `REPAIR_LABOR`, `CA_BAR`, `WARRANTY_ESC`, `IN_PERSON_SIGN`, `CREDIT_PENDING`, `SHORT_SHIP`, or `DAMAGED_RMA` in the UI or `/print` PDFs. Map every enum to plain English (e.g., `"Shop Disposal"`, `"Labor"`, `"California BAR"`, `"Extended Warranty"`).
4. **Add an Approval Preview & Copy-Link Flow on ROs (P1):**
   - Collapse the duplicate `Send for Customer Approval` / `Send Customer Approval` buttons into one clear **Review & Send Approval** modal showing the customer link, SMS/email preview, and a persistent **Copy Approval Link / Preview Portal** action on `Awaiting Auth` ROs.
5. **Make `Simple` Mode Truly Simple (P1):**
   - In `Simple` mode, hide `SHOP OFFICE` items (`Go-Live Readiness`, `Data Hub`, `Import Old Data`, `Setup Wizard`) under a single `Office & Admin` drawer (cutting visible sidebar items from 24 to ~10), hide `Total GP%` / `Attr. fee` behind a privacy toggle, and remove `Nav Mode` / `SSE Live` / `Zero Seat Taxes`.
6. **Unify Duplicate SMS Inboxes & Contradictory Core Views (P1):**
   - Remove the duplicate `Advisor Comms Inbox` panel from `Appointments` (or route both to one slide-over drawer) and fix the sidebar unread badge sync (`2` vs `1`).
   - Remove or unify `Parts -> Cores & Returns (0)` so it never contradicts `Warranty, Cores & Sublets (3)`. Replace `Optional RO ID (UUID)` with an RO `#` / customer search dropdown.
7. **De-clutter Dispatch & RO Toolbars (P2):**
   - Keep **one** `+ Check In Car` CTA on Dispatch (remove `+ + Check In a Car` double-plus and `New Intake (F9)` redundancy), move `Service Advisor Checklist` into `Setup Wizard`, and surface **Night-Drop Waiting Keys (`2`)** right on the Dispatch top bar so morning check-ins aren't missed.
