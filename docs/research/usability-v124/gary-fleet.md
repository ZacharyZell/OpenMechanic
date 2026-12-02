# Usability Report — Persona 5/5: "Gary" (Commercial Plumbing Fleet Manager)

- **Persona:** Gary, 59-year-old local plumbing contractor running 12 service vans/trucks (*North Bay Fleet & Contracting*, account `NBF-001`), used to **Holman / ARI** fleet portals and simple Net-30 emailed dealer PDFs.
- **Test Environment:** Unauthenticated fresh Chromium context (`--no-proxy-server`) against `http://127.0.0.1:3100/fleet/yPYhC_SaTI3vgodumGiSKhhsgAmc86kMBlwoVMLO9RA`
- **Viewports Tested:** `1280×800` (laptop between jobs) & `390×844` (iPhone in the truck cab)
- **Console / Page / Network Errors:** `0` console errors, `0` uncaught page errors, `0` failed HTTP requests (`statement.csv` returned `200 text/csv; charset=utf-8`).

---

## Executive Verdict (Gary's Take)

> *"Right off the bat, it's cleaner than I expected — I can see my `$1,002.15` Net-30 balance and that a Transit van needs a `$1,183.56` brake job right at the top. Better than digging through email PDFs. **Then I tried typing our normal PO number `PO-901` on my phone.** Nothing happened on my screen. Turns out the error message popped up off the top of my phone screen, and when I scrolled up it barked `does not match required pattern ^NBF-PO-[0-9]{4}-[0-9]{2,}$` at me. I'm a plumber, not a computer programmer — don't show me regex gibberish! Also, why does my Silverado say `DOT Expiring` in yellow and `OK` in green inside the very same box? And if I click `Print Statement` for my bookkeeper, it prints the whole website including the brake quote and DOT stickers."*

| Criterion | Desktop (`1280×800`) | Phone (`390×844`) | Verdict |
| :--- | :--- | :--- | :--- |
| **< 5 sec: Net-30 balance** | Immediate (`$1,002.15` KPI + `6.7%` credit bar) | Immediate above fold | **PASS** |
| **< 5 sec: Overdue PM / oil** | Top KPI says `2 PM`, requires scrolling to roster to see Silverado is `PM: Overdue` | Requires scrolling past full RO #1102 card | **PARTIAL** |
| **< 5 sec: Expiring DOT** | Top KPI says `1 DOT`; roster shows `DOT Expiring` **contradicted by green `OK`** inside the card | Contradiction still present | **CONFUSING** |
| **< 5 sec: Which van is in the shop** | **Not shown on Fleet Roster** — must infer `2023 Ford Transit 350 HD` is in shop from pending RO #1102 | Must infer from RO #1102 | **GAP** |
| **PO # entry & validation** | Raw regex in placeholder (clipped) & error banner | Error banner renders **209px off-screen** (`y = -209`) | **FAIL** |
| **Estimate math & jargon** | `[PART]`, `[REPAIR_LABOR]`, `[SHOP_SUPPLY]`, `INITIAL_ESTIMATE`, `SINGLE`; sub-line misses `$50.00` shop supply | Bracket prefixes truncate line-item names | **NEEDS FIX** |
| **Statement / CSV / Print** | Clean CSV headers; no itemized invoice drill-down; both Print buttons call generic `window.print()` | **`Print Statement` & `Download CSV Statement` clip right edge (`right: 390px`)** | **FAIL (Mobile/Print)** |

---

## 1. Five-Second Glance Test (`1280×800` & `390×844`)

Screenshots:
- Desktop (`1280×800`): [gary-fleet-desktop.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-fleet-desktop.png)
- Phone (`390×844`): [gary-fleet-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-fleet-phone.png)

1. **Net-30 Balance (`< 2s` — PASS):**
   - Header card immediately shows `North Bay Fleet & Contracting`, `NBF-001`, `Net 30 Terms`, `PO # Required`, `Auto-Approve Cap: $1,500.00`, and `Fleet Credit Utilization (6.7%) — $1,002.15 / $15,000.00`.
   - KPI tile clearly states `Net-30 Balance: $1,002.15`.
2. **Which truck/van is overdue for oil/PM (`~6–8s` — PARTIAL):**
   - The top KPI tile (`PM / DOT Attention: 2 PM · 1 DOT`) flags that 2 units need PM attention, but doesn't distinguish **Overdue** from **Due Soon** or name the truck.
   - Scrolling down to `Fleet Roster, PM Schedules & DOT Compliance (2)` shows `2022 Chevrolet Silverado 2500HD WT 4WD Crew Cab` (`CA 8NBF250`) with a red `PM: Overdue` pill (`PM-A · Oil & Fuel Filter Service`, `Next: 48,500 mi` vs `48,620 mi` current — 120 miles overdue).
   - Clicking the `PM Attention` filter button still displays both trucks (`2023 Ford Transit 350 HD` is `PM: Due Soon` at `62,480 mi` / `Next: 62,800 mi`), without sorting `Overdue` ahead of `Due Soon`.
3. **Which truck has an expiring DOT inspection (`CONTRADICTORY`):**
   - Clicking `DOT Alerts` cleanly filters to `2022 Chevrolet Silverado 2500HD` (`CA 8NBF250`), which has an amber `DOT Expiring` pill (`Due: 2026-12-19`, `Decal DOT-2025-441`).
   - **Critical UI contradiction:** Directly underneath `DOT Expiring` inside the same card, the schedule row `DOT Annual · FMCSA 49 CFR 396.17 Annual DOT Inspection` displays a **green `OK` badge** (`Due: 2026-12-19`). Gary can't tell whether the truck is legal to roll or due for inspection in 17 days.
4. **Which van is currently sitting in the shop (`NOT SHOWN EXPLICITLY`):**
   - Neither card in `Fleet Roster, PM Schedules & DOT Compliance` displays an active shop/RO status (e.g., `In Shop · RO #1102`). Gary has to deduce that the `2023 Ford Transit 350 HD` (`CA 9NBF350`) is in the shop because it appears under `Estimates Awaiting PO Approval (1)`. If an RO is already approved or waiting on parts, there is no "In Shop / Ready for Pickup" indicator on the fleet roster at all.

---

## 2. PO Approval Flow, Validation & Line-Item Clarity

Screenshots:
- Desktop PO validation error: [gary-po-validation.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-po-validation.png)
- Phone PO validation off-screen bug: [gary-po-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-po-phone.png)

### Findings on `RO #1102` (`2023 Ford Transit 350 HD`, `$1,183.56`)

1. **Raw Regex Exposed in Two Places (Blocker for Non-Technical Fleet Managers):**
   - **Input placeholder:** Literally displays `Matches ^NBF-PO-[0-9]{4}-[0-9]{2,}$`. Even worse, in the `224px`-wide desktop input box it clips to `Matches ^NBF-PO-[0-9]{4}` (and on `390px` phone it clips to `Matches ^NBF-PO-[0-9]{4}-[0-9]{2,}`).
   - **Validation error for `PO-901`:**
     > `PO number "PO-901" does not match required pattern ^NBF-PO-[0-9]{4}-[0-9]{2,}$`
   - **Validation error for blank input:**
     > `A valid Fleet PO # is required by this account policy.`
   - **What Gary needs instead:** Plain English + a concrete example, e.g. placeholder `e.g., NBF-PO-2026-01` and error `Please enter a PO # like NBF-PO-2026-01 (NBF-PO-YYYY-##).`

2. **Mobile Error Banner Renders Completely Off-Screen (`390×844`):**
   - When Gary scrolls down to the form fields on his phone, enters `PO-901`, and taps `Authorize with PO` (`btnRect.y = 682`), the red error banner renders above the `Estimates Awaiting PO Approval (1)` heading at **`errRect.y = -209`** (`errVisibleInViewport: false`).
   - From Gary's perspective on his phone, tapping `Authorize with PO` silently fails with zero visible feedback!

3. **Estimate Total vs. Breakdown Math Mismatch:**
   - The header states:
     - `ESTIMATE TOTAL` **`$1,183.56`**
     - `Parts $525.00 · Labor $560.00 · Tax $48.56`
   - `$525.00 + $560.00 + $48.56 = $1,133.56` — **$50.00 short of `$1,183.56`**. The `$50.00` `[SHOP_SUPPLY] Shop Supplies & Environmental Disposal` fee is included in the grand total but omitted from the Parts/Labor/Tax summary line directly underneath it. A fleet manager checking numbers in his head immediately thinks the shop added `$50` out of thin air.

4. **Internal Shop / Developer Jargon & Mobile Line-Item Truncation:**
   - `Rev v1 (INITIAL_ESTIMATE)` — raw internal enum (`INITIAL_ESTIMATE`) next to `Rev v1`.
   - `SINGLE` — unexplained package-type badge (`SINGLE` vs what?).
   - `[PART]`, `[REPAIR_LABOR]`, `[SHOP_SUPPLY]` — bracketed uppercase enum prefixes look like database dumps and eat horizontal space on a `390px` phone, forcing every line item to truncate (`[PART] Motorcraft Severe-Duty Rear Brak...`, `[REPAIR_LABOR] PM-B Commercial Van ...`, `[SHOP_SUPPLY] Shop Supplies & Environ...`).
   - `Old Parts Disposition` (`Shop Disposal (Standard)` / `Return Old Parts`) — BAR-style wording; "Return Old Parts?" (`Let shop dispose (standard)` / `Save old parts for pickup`) is clearer, especially when cores/warranty parts matter.
   - `Authorizer Name` (`Travis Holden`) / `Authorizer Contact` (`+14155550250`) are pre-filled with the account's primary contact, which is handy, though no hint clarifies that Gary (or a dispatcher) can overwrite it if someone else approves.

5. **Spending Cap Visibility (Good, Minor Gap):**
   - The green `Auto-Approve Cap: $1,500.00` header pill and `Within Auto-Approve Cap` badge on RO #1102 are very clear and reassuring. It does not state what happens above `$1,500.00` (e.g., whether owner/secondary approval is required).

---

## 3. Consolidated Net-30 Statement, CSV Export & Print Views

Screenshots:
- Desktop statement: [gary-statement.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-statement.png)
- Phone statement (button clipping): [gary-statement-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-statement-phone.png)
- Print media preview: [gary-print-preview.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-print-preview.png)

### CSV Statement (`fleet-statement.csv`)
Actual downloaded output (`200 OK`):
```csv
Invoice #,RO #,PO #,Vehicle,VIN,Plate,Finalized Date,Due Date,Days Past Due,Status,Invoice Total ($),Paid ($),Balance Due ($)
1001,1101,NBF-PO-2026-041,2022 Chevrolet Silverado 2500HD,1GC4YNEY9NF128490,8NBF250,2026-11-19,2026-12-19,0,OPEN,1002.15,0.00,1002.15
```
- **What Gary's bookkeeper (`Accounts Payable`) likes:** The CSV column headers are genuinely clear and well-structured (`Invoice #`, `RO #`, `PO #`, `Vehicle`, `VIN`, `Plate`, `Finalized Date`, `Due Date`, `Days Past Due`, `Status`, `Invoice Total ($)`, `Paid ($)`, `Balance Due ($)`). No cryptic codes.
- **What's missing vs. a Net-30 dealer statement / Holman export:**
  1. **No itemized invoice detail / PDF:** In the UI table, `#1001 (RO #1101)` is plain static text — not a link. Neither the portal nor the CSV lets Gary's bookkeeper pull up the itemized parts/labor/tax invoice behind `$1,002.15` to code expenses in QuickBooks.
  2. **No CSV summary/metadata row or aging breakdown:** A simple statement usually includes Account Name/ID (`NBF-001`), Statement Date, and Total Balance Due.

### Print Flows (`Print Statement` & `Print DOT / PM Compliance Sheet`)
- **Both print buttons invoke the exact same generic `window.print()`** on the whole portal page (with interactive buttons hidden via print styles, as seen in [gary-print-preview.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/gary-print-preview.png)).
- Clicking **`Print Statement`** for AP prints the pending brake estimate and the DOT/PM fleet roster alongside the invoices.
- Clicking **`Print DOT / PM Compliance Sheet`** for a truck cab binder or DOT audit prints confidential Net-30 credit limits (`$15,000.00`), open invoices (`$1,002.15`), and repair pricing.

### Mobile Layout & Touch Ergonomics (`390×844`)
- **Horizontal button overflow/clipping:** In the `Consolidated Net-30 Statement` card header, `Download CSV Statement` (`w: 137, h: 42, right: 390`) and `Print Statement` (`w: 137, h: 32, right: 390`) overflow past the card's right padding right to the viewport edge (`390px`) because the header row does not wrap below the title on mobile.
- **Tap target heights:** All 14 interactive controls on `390×844` measured under `44px` height (`32px` for `Refresh`, `Decline`, `Authorize with PO`, `All Units`, `PM Attention`, `DOT Alerts`, `Print DOT / PM Compliance Sheet`, `Print Statement`; `36px` for theme toggle; `40px` for inputs/select; `42px` for CSV link).
- **Smallest text:** `11px` labels (`Tracked Units`, etc.) — readable on desktop, borderline tight for a 59-year-old checking a phone in bright sunlight.

---

## Prioritized Fixes Gary Demands

1. **Replace regex with plain-English PO format help + inline error next to the input:**
   - Change placeholder from `Matches ^NBF-PO-[0-9]{4}-[0-9]{2,}$` to `e.g., NBF-PO-2026-01`.
   - Change validation error to plain text with an example (e.g., `PO # must look like NBF-PO-2026-01 (NBF-PO-YYYY-##)`), and render/scroll the error **directly under the `Fleet PO #` field** so mobile users see it immediately.
2. **Fix the `DOT Expiring` vs. `OK` contradiction on unit cards:**
   - When a unit is within the DOT expiring window (`DOT Expiring`), show `Expiring Soon` (amber) on the `DOT Annual` schedule row too—never green `OK`.
3. **Add an explicit "In Shop" status badge to Fleet Roster cards:**
   - Show `In Shop · RO #1102` (or `Awaiting PO Approval`, `In Progress`, `Ready for Pickup`) directly on the vehicle card in the roster so Gary knows at a glance which van is off the road.
4. **Fix the `$50.00` Shop Supplies omission in the estimate summary & strip internal enums:**
   - Show `Parts $525.00 · Labor $560.00 · Shop Supplies $50.00 · Tax $48.56` so the numbers actually add up to `$1,183.56`.
   - Replace `Rev v1 (INITIAL_ESTIMATE)`, `SINGLE`, `[PART]`, `[REPAIR_LABOR]`, `[SHOP_SUPPLY]` with clean labels (`Initial Estimate`, `Parts`, `Labor`, `Shop Supplies`).
5. **Fix mobile `Consolidated Net-30 Statement` button wrapping & separate the two Print views:**
   - Stack/wrap `Download CSV Statement` and `Print Statement` cleanly below the heading on `< 640px` screens, and bump button heights to `>= 44px` on mobile.
   - Make `Print Statement` print only the Net-30 account summary + invoice table, and `Print DOT / PM Compliance Sheet` print only the Fleet Roster / PM / DOT compliance table (plus add a clickable itemized invoice view/PDF for `#1001`).
