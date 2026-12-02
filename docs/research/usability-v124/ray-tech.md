# Live Usability Persona Audit: "Ray" (58yo Master Mechanic in the Bay)

- **Account Tested:** `tech@shopa.local` (signed-in header displays `Casey Chen · Genuine Motors`)
- **Viewports & Modes:** Narrow Phone (`344×740`) & Bay Tablet (`768×1024`), Daylight Light & Under-Lift Dark mode
- **Benchmark:** AutoVitals / Tekmetric bay tablets & ALLDATA / Mitchell 1 ProDemand
- **Method:** Blind Playwright Chromium walkthrough (`http://127.0.0.1:3100`), non-destructive/read-only, clicking only visible labels/buttons/icons (`0` `getByTestId` usage), plus full DOM bounding-box (`< 44×44px`), font-size (`< 12px`), and text-truncation audit across all bay screens.

---

## Executive Verdict

OpenMechanic's `/bay` workbench gets one big thing right: **the main bay queue cards, `PASS / MONITOR / URGENT` inspection buttons, and Under-Lift Dark mode are genuinely glove-friendly (`48–60px` tall) and readable under a lift.**

Everywhere else, Ray runs into serious shop-floor friction:
1. **No morning Shift Clock-In or Break/Lunch punch anywhere** (`Timecard & Flags` is read-only).
2. **Dangerous hardcoded generic torque specs** on `/counter/repair-info`: a `2023 Ford Transit 350 HD` and a `2022 Chevrolet Silverado 2500HD` both show generic passenger-car `100 ft-lb / 135 Nm` wheel lug specs—a wheel-off safety hazard if trusted over ALLDATA/ProDemand.
3. **Broken 344px phone layouts in high-use workflows:** `Next Unchecked (8)` in the sticky DVI footer clips **51px off the right edge** of a 344px screen (`right: 395`), and `Raw ELM327 Hex Import` spills outside its button borders in the OBD-II Scanner modal.
4. **DVI & Repair Info Engine fail the 44×44px touch-target bar:** **53 controls `< 44px`** on DVI (`344px` & `768px`) and **19–26 controls `< 44px`** on `/counter/repair-info` (`28–40px` tall).
5. **Dev jargon & broken RBAC boundaries:** Users see `(single-active-job mutex)`, `(Z57)`/`(Z58)`/`(Z59)`, `LIVE (428 BYO Gate)`, and snake_case SQL columns (`billed_hours`, `flagged_hours`, `rest_break_minutes`) on `My Pay Stubs`, while the navigation drawer hands a bay tech full access to `/counter`, `/counter/parts`, `/counter/customers`, `/counter/schedule`, `/counter/settings`, and `/counter/import`.

---

## Task-by-Task Findings

### 1. Sign-In, Clock-In & Finding Assigned Cars

| Step | Clicks | Observed Experience |
| :--- | :--- | :--- |
| Sign in (`tech@shopa.local`) | 2 (`Sign In` `278×48px`) | Lands cleanly on `/bay` (`1` tap from login). Also offers 1-click `Sign in as Demo Bay Tech` on `/`. |
| Find **Clock In** | Dead end | **No shift Clock-In, Clock-Out, Rest Break, or Meal punch exists anywhere on `/bay` or `Timecard & Flags`.** Ray only sees `Switch Timer Here` (`214×56px`) on individual RO job cards. |
| Find assigned car (`344×740`) | Scroll past 1 full screen | On `344×740` ([ray-bay-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-344.png)), **zero vehicles are visible above the fold.** The entire 740px screen is filled by the `Outbox` status bar, `Bay Setup: 2 of 5 steps ready (40%)` onboarding banner, `No Active Job Timer` card, and 6 wrapping pill buttons (`My Bay Queue (69)`, `Timecard & Flags`, `My Pay Stubs`, `Bay Guide`, `Scan VIN`, `Refresh`). |
| Find assigned car (`768×1024`) | Immediate | On bay tablet ([ray-bay-tablet-dark.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-tablet-dark.png)), the top card is `Unassigned Bay · RO #1104 · Vehicle` (missing Year/Make/Model and VIN), followed by `Bay 3 · RO #1102 · 2023 Ford Transit 350 HD`. Having **69 jobs** in one flat list with no bay filter or "In My Bay Now" pin slows Ray down. |

**vs. AutoVitals / Tekmetric:** AutoVitals opens directly to the tech's assigned bay cards with a clear shift clock-in / job-timer bar at top. OpenMechanic burns the first phone screen on setup banners and explains its job timer as `(single-active-job mutex)`—computer science jargon a 58-year-old mechanic shouldn't have to decode.

**Under-Lift Dark Mode:** Tested on `768×1024` ([ray-bay-tablet-dark.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-tablet-dark.png), [ray-dvi-tablet.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-tablet.png)). **Strong point:** high-contrast slate surfaces, crisp card outlines, and legible bright accents under dim lift lighting with zero small-font regressions on `/bay`.

---

### 2. DVI Inspection & Live OBD-II Scanner

**What works well for greasy thumbs:**
- On both `344px` ([ray-dvi-ratings-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-ratings-344.png)) and `768px` ([ray-dvi-tablet.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-tablet.png)), `PASS`, `MONITOR`, and `URGENT` are huge (`284×60px` stacked on phone, full 3-column row on tablet).
- Quick-tap measurements (`2mm`, `3mm`, `4mm`, `5/32"`, `8/32"`, `12.6V`, `Good / Clean`, `75–133×48px`), canned notes (`+ Metal-on-metal`, `+ Lip on rotor`, etc., `48px` tall), `Take & Annotate Photo` (`56px` tall), `Upload Photo / Video (≤60s)` (`56px` tall), and `Voice Note` (`48px` tall) are all solid bay-sized targets.

**Friction & layout bugs found:**
1. **Sticky DVI footer clips off-screen on 344px phone:** At `344×740` ([ray-dvi-ratings-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-ratings-344.png)), `Prev Item` (`left: 12, right: 158, 146×56px`) + `Next Unchecked (8)` (`left: 172, right: 395, 223×56px`) exceeds the `344px` viewport width—**clipping `Next Unchecked (8)` 51px past the right edge.**
2. **DVI header pushes rating buttons below the fold on 344px:** On [ray-dvi-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-344.png), the header card (`Back to Bay`, `Live OBD-II Scan`, `Submit DVI to Advisor`, and 5 wrapping category chips) fills the entire initial `740px` screen before `PASS / MONITOR / URGENT` even appear.
3. **53 small tap targets (`< 44px`) inside DVI:** All `32nds`, `PSI`, `DOT Code`, `FL/FR/RL/RR Pad (mm)`, `Measured CCA`, `Rated CCA`, `Resting Volts`, and `DTC` inputs are **`40px` tall** ([ray-dvi-measurements-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-measurements-344.png)). `Add Quick Specs` is **`32px` tall**, and the 3 BYO Repair Data links are **`28px` tall**.
4. **Generic quick-tap chips regardless of inspection item:** `Front Brake Pads & Rotors` shows tire (`5/32"`, `8/32"`) and battery (`12.6V`) chips alongside `2mm / 3mm / 4mm`. Tekmetric/AutoVitals filter quick-taps per inspection point.
5. **OBD-II Scanner modal overflow at 344px ([ray-obd-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-obd-344.png)):**
   - Under `2. SELECT OBD-II TRANSPORT`, the 4 buttons are locked into `136×48px` cells, causing **`Raw ELM327 Hex Import` to overflow outside both left and right edges of its button**, and `Android Bluetooth SPP` touches its borders.
   - The `Deterministic SAE J1979 Simulator Scenario` `<select>` clips (`Pre-Scan: Misfire & Catalyst (P0...`), and the primary `Run Simulator Scan & Save` CTA is partially obscured behind the sticky footer (`Read-Only SAE J1979 (Mode 04 Clear Blocked)` + `Close Scanner`).
   - Mode 04 clear is intentionally blocked (`Read-Only SAE J1979`), meaning Ray still needs his Autel/Snap-on tablet after a repair to clear DTCs and verify readiness monitors.

---

### 3. Torque Specs, Wiring Diagrams & DTC Fixes (vs. ALLDATA / ProDemand)

Clicking `Repair Info` on a job card opens a modal ([ray-repair-info-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-info-344.png)) with NHTSA recalls (working for `2023 Ford Transit 350 HD` on RO #1102; empty on RO #1104 due to no 17-char VIN), 3 `"BYO Commercial Repair Manual Deep-Links (Zero Scraping)"` (ALLDATA / Mitchell 1 / Identifix), and **`Open Repair Info Engine`**.

Clicking `Open Repair Info Engine` routes Ray out of `/bay` into `/counter/repair-info` ([ray-repair-engine.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-engine.png)), exposing serious accuracy, usability, and RBAC problems:

1. **CRITICAL SAFETY BUG — Hardcoded generic torque specs masquerading as vehicle FSM data:**
   - Opening `Disc Brake Pad & Rotor Replacement (Front/Rear)` for **`2023 Ford Transit 350 HD`** displays `Caliper Anchor Bracket Bolts: 85 ft-lb / 115 Nm`, `Caliper Slide Pin Bolts: 26 ft-lb / 35 Nm`, `Wheel Lug Nuts: 100 ft-lb / 135 Nm`.
   - Testing **`2022 Chevrolet Silverado 2500HD`** returns the **exact same `85 / 26 / 100 ft-lb` table**. Heavy-duty 8-lug trucks/vans require far higher lug torque (~140–200+ ft-lb depending on wheel spec)—labeling generic boilerplate as `"ALLDATA-Grade Repair Info Engine"` / `"FSM & SOP torque verification (Z58)"` creates a wheel-off liability.
2. **Generic wiring diagrams, not vehicle schematics ([ray-repair-wiring-768.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-wiring-768.png)):**
   - `Wiring Diagrams (5)` only contains 5 `BUILT_IN` generic reference diagrams (`CAN-Bus High/Low`, `Dual Cooling Fan`, `Fuel Pump Relay`, `Generic 12V Starter & Alternator`, `OBD-II J1962 DLC`)—zero Transit/Accord connector views, OEM wire colors, or fuse/relay box layouts.
3. **DTC lookup dead-ends on active vehicle:**
   - With `2023 Ford Transit 350 HD` + `P0420`, the tab reads **`DTC Trees & Confirmed Fixes (0)`**. Only after clearing Year/Make/Model does it reveal 12 generic diagnostic trees (`C0035`, `P0171`, `P0420`, etc.) and 3 unrelated `Shop Confirmed Fixes` (2017 Honda CR-V, 2018 Toyota Camry, 2019 GMC Yukon Denali).
4. **Dev jargon & 19–26 small touch targets on `/counter/repair-info`:**
   - Subtitle exposes `(Z57)`, `(Z58)`, `(Z59)`; bottom panel exposes `MOTOR DaaS / Autodata / HaynesPro`, `LIVE (428 BYO Gate)`, and `Hydrate Repair Data`.
   - Almost every button on `/counter/repair-info` is **`28–36px` tall** (`Simple` `28px`, `Pro` `28px`, `Wiring Diagrams (5)` `32px`, `Repair Procedures & Torque (12)` `32px`, `DTC Trees` `32px`, `Reset Tree` `32px`, `Test Passed` `32px`, `Test Failed` `32px`, `Add to RO Estimate` `32px`, `Hydrate Repair Data` `32px`).
5. **RBAC inconsistencies:**
   - The navigation drawer shows Ray all 8 Counter links (`Counter`, `Schedule`, `CRM`, `Parts`, `Reports`, `Bay`, `Import`, `Settings`).
   - `/counter/reports` shows `"Role TECH is not permitted for this action"` (partial block), **yet `tech@shopa.local` can freely open `/counter` (full Dispatch Board), `/counter/parts`, `/counter/customers`, `/counter/schedule`, `/counter/settings`, and `/counter/import`.**

---

### 4. Weekly Pay Stub (`My Pay Stubs`)

- **Navigation:** `1` tap from `/bay` (`My Pay Stubs`, `163×48px`).
- **Usability ([ray-paystub.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-paystub.png)):** Shows an empty state (`"No Approved or Locked pay periods are available for your account yet. Draft or Voided periods remain private until approved by management."`), leaving Ray with no preview of his current week's hours or estimated flat-rate pay.
- **Jargon wall:** The amber disclaimer prints raw database column names (`billed_hours`, `flagged_hours`, `productive_minutes`, `non_productive_minutes`, `rest_break_minutes`, `unpaid_meal_minutes`) and `FLSA / California Labor Code § 226.2` citations instead of plain English ("Hours Clocked", "Flat-Rate Hours Flagged", "Estimated Gross").

---

## Measured Tap Targets (`< 44×44px`), Small Text (`< 12px`) & Truncation Audit

| Screen & Viewport | Tap Targets `< 44×44px` | Text `< 12px` | Truncated / Overflowing UI |
| :--- | :--- | :--- | :--- |
| **`/bay` Queue (`344×740`)** | **1** (`Genuine Motors` brand link: `88.7×40px`) | **0** | Header brand `"Genu..."` truncated (`clientW: 53`, `scrollW: 109`). |
| **`/bay` Timecard & Flags (`344×740`)** | **1** (`Genuine Motors`: `88.7×40px`) | **1** (`"Rest 0m · Meal 0m"`: **`11px`**) | Header brand `"Genu..."` truncated; no Clock In / Break buttons. |
| **`/bay` My Pay Stubs (`344×740`)** | **1** (`Genuine Motors`: `88.7×40px`; modal `Close` is `44×44px` & `79×48px`) | **1** (`11px` background text) | Empty stub state; raw SQL column names in notice. |
| **`/bay/dvi/[id]` (`344×740`)** | **53** (`Add Quick Specs` **`144×32px`**; 3 BYO Repair links **`28px` tall**; 19 measurement/DTC `<input>`s **`40px` tall**; `<label>`s `16–20px` tall) | **1** (`"Repair Data:"`: **`11px`**) | **`Next Unchecked (8)` sticky button overflows right edge (`left: 172, right: 395` on `344px` viewport)**; `"Quick Servi..."` (`104` vs `155px`); all 8 checklist item labels (`149` vs `171–246px`). |
| **Live OBD-II Scanner (`344×740`)** | **54** (53 DVI + `Deterministic SAE J1979...` label; scanner buttons themselves are `44–48px` tall) | **1** (`11px`) | **`Raw ELM327 Hex Import` text overflows outside `136×48px` button**; `Android Bluetooth SPP` touches border; scenario `<select>` clipped; primary CTA half-covered by sticky footer. |
| **`/bay` Queue (`768×1024`, Daylight & Dark)** | **1** (`Genuine Motors`: `158.6×40px`) | **0** | None (`horizontalOverflow: false`). |
| **`/bay/dvi/[id]` (`768×1024`, Dark)** | **53** (`Add Quick Specs` `144×32px`; 3 BYO links `28px` tall; 19 measurement/DTC `<input>`s `40px` tall) | **1** (`"Repair Data:"`: **`11px`**) | `"Quick Servi..."` truncated in narrow card header. |
| **`/counter/repair-info` (`344×740`)** | **19** (`Simple` `57×28px`, `Pro` `37×28px`, `Refresh Workspace` `158×32px`, `Wiring Diagrams (5)` `161×32px`, `Repair Procedures & Torque (12)` `236×32px`, `DTC Trees` `237×32px`, `Upload Custom SVG` `161×32px`, `Hide` `45×36px`, header icons `32–40×34–36px`, all inputs/selects `40px` tall) | **12** (**`11px`** SVG wiring labels & pinout diagnostic notes) | Header brand `"Re..."` truncated; schematic titles truncated. |
| **`/counter/repair-info` (`768×1024`)** | **26** (same `28–36px` buttons + `Reset Tree` `85×32px`, `Test Passed` `179×32px`, `Test Failed` `168×32px`, `Add to RO Estimate` `156×32px`, `Hydrate Repair Data` `161×32px`, `40px` inputs/selects) | **12** (**`11px`** SVG wiring labels & pinout notes) | Wiring diagram card titles truncated (`CAN-Bus High/Low 60-Ohm Dual-Termination Net...`, `Dual Cooling Fan 3-Relay Series/Parallel Control Cir...`). |

---

## Prioritized Fixes

### P0 — Safety, Broken Mobile Layouts & Missing Core Tech Actions
1. **Fix or remove misleading hardcoded torque specs on `/counter/repair-info`:** Never show generic `100 ft-lb` lug nut or `85 ft-lb` caliper bracket specs when `2023 Ford Transit 350 HD` or `2022 Chevrolet Silverado 2500HD` is selected. Clearly label generic SOPs as *"SOP Template — Verify Vehicle-Specific Torque in OEM/ALLDATA"* and require/link real vehicle specs before displaying numbers.
2. **Fix sticky DVI footer clipping at `344px`:** Change `Prev Item` / `Next Unchecked (8)` to equal `flex-1` (`min-w-0`) buttons or compact text (`Next (8)`) so `Next Unchecked (8)` never overflows past `344px` (`right: 395`).
3. **Fix OBD-II Transport grid overflow at `344px`:** Switch `2. SELECT OBD-II TRANSPORT` from 2 columns (`136px` wide) to 1 column on `< 400px` screens (or allow wrapping) so `Raw ELM327 Hex Import` and `Android Bluetooth SPP` stay inside their button borders, and add bottom padding above the sticky footer so `Run Simulator Scan & Save` isn't covered.
4. **Add Shift Clock-In / Break / Lunch punches to `/bay` & `Timecard & Flags`:** Give Ray a prominent `Clock In for Shift` / `Rest Break` / `Meal Break` bar on `/bay` instead of burying pay summaries in a read-only tab.

### P1 — Bay-Tablet Ergonomics & Plain-English Copy
5. **Enforce `>= 44px` (ideally `48px`) height on all DVI inputs and `/counter/repair-info` controls:** Bump all DVI measurement/DTC `<input>`s (`40px` → `48px`), `Add Quick Specs` (`32px` → `48px`), BYO Repair links (`28px` → `44–48px`), and all `/counter/repair-info` tabs/buttons (`28–36px` → `48px`) for greasy fingers.
6. **Put assigned vehicles above the fold on `/bay` and ratings above the fold on DVI (`344px`):** Make `Bay Setup` dismissible by default (or a single compact chip), collapse secondary tabs on small phones, and collapse the DVI category pills into a compact header so `RO #1102` and `PASS / MONITOR / URGENT` are visible immediately without scrolling.
7. **Eliminate dev & legal jargon across `/bay`:**
   - Replace `(single-active-job mutex)` with *"Tap Start Job on one car at a time."*
   - Remove `(Z57)`, `(Z58)`, `(Z59)`, `LIVE (428 BYO Gate)`, and `Hydrate Repair Data` from `/counter/repair-info`.
   - Replace raw SQL column names (`billed_hours`, `flagged_hours`, `rest_break_minutes`) in `My Pay Stubs` and `Timecard & Flags` with plain English and show current-week pending hours alongside approved stubs.
8. **Bump `11px` text to `>= 12px` (ideally `14px` for reading glasses):** Fix `"Rest 0m · Meal 0m"`, `"Repair Data:"`, and the 12 SVG/pinout notes on `/counter/repair-info`.

### P2 — RBAC Hygiene & Workflow Polish
9. **Scope Tech navigation & routes:** Hide Counter-only nav items (`CRM`, `Reports`, `Settings`, `Import`, and financial POs) from `TECH` role users, and keep `Repair Info` inside the `/bay` shell (or with a 1-tap `Back to Bay` bar) rather than dumping Ray into `/counter/repair-info`.
10. **Context-aware DVI quick-taps & queue filtering:** Show only brake pad presets on brake items, tire presets on tire items, and add a `My Active Bay` filter/sort at the top of the 69-car bay queue.

---

## Screenshot Index

- [ray-bay-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-344.png) — `/bay` on `344×740` phone: entire first screen consumed by Outbox, Bay Setup, Timer card (`mutex` jargon), and nav pills; 0 cars above the fold; `"Genu..."` truncated.
- [ray-bay-card-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-card-344.png) — `/bay` job card on `344×740`: large `Open DVI` / `OBD Scan` / `Repair Info` / `Switch Timer Here` buttons (`56px` tall).
- [ray-bay-tablet-dark.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-bay-tablet-dark.png) — `/bay` on `768×1024` bay tablet in Under-Lift Dark mode: crisp contrast, `48–56px` buttons, top card `RO #1104` missing vehicle YMM.
- [ray-timecard-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-timecard-344.png) — `Timecard & Flags` on `344×740`: read-only summary, `11px` `"Rest 0m · Meal 0m"`, no Clock In button.
- [ray-paystub.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-paystub.png) — `My Pay Stubs` modal on `344×740`: empty approved state + raw SQL column names (`billed_hours`, `flagged_hours`, `rest_break_minutes`).
- [ray-dvi-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-344.png) — DVI initial viewport on `344×740`: header and category pills push rating buttons off-screen.
- [ray-dvi-ratings-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-ratings-344.png) — DVI rating buttons on `344×740`: `PASS`/`MONITOR`/`URGENT` (`60px` tall) are great, but sticky `Next Unchecked (8)` clips 51px past right edge.
- [ray-dvi-measurements-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-measurements-344.png) — DVI Quick Service Specs & Tire/Brake inputs on `344×740`: `"Quick Servi..."` truncated, `Add Quick Specs` `32px` tall, BYO links `28px` tall, `40px` inputs.
- [ray-dvi-tablet.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-dvi-tablet.png) — DVI on `768×1024` bay tablet in Under-Lift Dark mode: clean 3-column `PASS / MONITOR / URGENT` and quick-tap chips.
- [ray-obd-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-obd-344.png) — Live OBD-II Scanner modal on `344×740`: `Raw ELM327 Hex Import` spills outside button borders, scenario select clipped, primary CTA half-covered by footer.
- [ray-repair-info-344.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-info-344.png) — `Repair Info` modal on `344×740`: BYO external links + `Open Repair Info Engine`.
- [ray-repair-engine.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-engine.png) — `/counter/repair-info` on `344×740`: truncated `"Re..."` header, `(Z57)`/`(Z58)`/`(Z59)` dev jargon, leaves `/bay`.
- [ray-repair-wiring-768.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-wiring-768.png) — `/counter/repair-info` Wiring Diagrams on `768×1024`: 5 generic `BUILT_IN` circuits (no Transit-specific pinouts), truncated diagram card titles, `28–36px` buttons.
- [ray-repair-torque-768.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/ray-repair-torque-768.png) — `/counter/repair-info` Repair Procedures & Torque on `768×1024`: generic SOP list serving hardcoded `100 ft-lb` lug torque for `2023 Ford Transit 350 HD`.
