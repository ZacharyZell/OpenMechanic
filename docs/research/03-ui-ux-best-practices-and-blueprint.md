# OpenMechanic UI/UX Best Practices & Design System Blueprint

**Owner:** UI/UX Planner (`ui-ux-planner`)  
**Scope:** Implementation-ready UX architecture, dual-environment ergonomics, screen inventory & state machines, design system tokens, accessibility specification, and Gate 2 Visual QA verification contract for **OpenMechanic**.  
**Status:** Gate 1 Research & Blueprint Deliverable

---

## Executive Summary

Automotive repair software fails most often at the **handoff seams between three incompatible physical environments**:
1. **The Service Counter (Desktop, 1440px+):** High-velocity, keyboard-driven estimating, parts lookup, margin monitoring, and customer communication under ringing phones and walk-in pressure.
2. **The Shop Bay (Tablet 720–1024px & Phone 320–430px):** Greasy/gloved hands, direct outdoor sunlight glare at bay doors, dim under-lift shadows, noisy air tools, and spotty shop Wi-Fi behind cinderblock walls.
3. **The Customer's Smartphone (Mobile Web, 320–430px):** Distracted car owners at work or home who refuse to download an app or remember a password, yet must inspect evidence, compare repair options, and sign legally binding repair authorizations in under 30 seconds.

Leading commercial platforms excel in isolated slices—**Tekmetric** for data-dense "Smart Job" RO speed and inspection-first workflows ([Tekmetric DVI](https://www.tekmetric.com/feature/digital-vehicle-inspection)), **Shop-Ware** for glanceable workflow capacity and transparent customer portals ([Shop-Ware](https://shop-ware.com/)), **Shopmonkey** for low-friction tablet media markup ([Shopmonkey DVI](https://www.shopmonkey.io/product/digital-vehicle-inspection)), and **PartsTech** for single-screen multi-vendor parts lookup ([PartsTech](https://partstech.com/))—while modern developer SaaS tools like **Linear** ([Linear](https://linear.app/)) and **Raycast** ([Raycast](https://www.raycast.com/)) set the bar for zero-mouse keyboard command palettes and inline grid editing.

**OpenMechanic unifies these strengths into one cohesive design system** parameterized by **Surface Mode** (`counter`, `bay`, `portal`), **Density Mode** (`compact`, `touch`, `portal`), and **Contrast Theme** (`daylight-light`, `underlift-dark`), while enforcing strict **BAR-compliant estimate revision locking** ([CA BAR Write It Right](https://www.bar.ca.gov/wir)) and **WCAG 2.2 Level AA/AAA accessibility** ([W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/)).

---

## 1. Dual-Environment Ergonomics & Surface Architecture

OpenMechanic shares one underlying component vocabulary and domain model across three distinct surfaces. Components adapt via explicit layout, density, and input-modality contracts rather than crude responsive shrinking.

### Surface Comparison Matrix

| Dimension | Surface A: Service Counter | Surface B: Shop Bay | Surface C: Customer Portal |
| :--- | :--- | :--- | :--- |
| **Primary Hardware** | Desktop / Dual-Monitor (`1440px+`) | Rugged Tablet (`720–1024px`) & Bay Phone (`320–430px`) | Consumer Smartphone (`320–430px`) |
| **Environment** | Indoor counter, bright overhead lighting, mouse + physical keyboard | Outdoor glare at bay doors, dim under-lift pits, greasy/nitrile-gloved hands, noisy bays | Home/office/commute, one-handed thumb scrolling, zero patience for logins |
| **Primary Input** | Keyboard-first (`Cmd/Ctrl+K`, `Tab`, `Enter`, `Esc`, shortcuts) + mouse | Coarse touch (`>=48px` min, `56–64px` primary), camera shutter, voice-to-text, stylus markup | Single-thumb vertical scroll, tap-to-toggle cards, finger signature pad |
| **Theme Default** | Light (`daylight`) default; user-selectable Dark (`underlift`) | **One-tap persistent toggle** in top bay header (`Daylight` vs. `Under-Lift Dark`) | Light (`daylight`) default, honors `prefers-color-scheme` |
| **Network Posture** | Wired / stable Wi-Fi; optimistic UI with instant undo toasts | **Offline-tolerant PWA**: IndexedDB binary blob queue + background sync outbox | Stateless mobile web (`<2s` first load), zero-login magic token URL |
| **Density Token** | `density-compact` (`36px` table rows, multi-pane split view) | `density-touch` (`>=48px` targets, `12–16px` gutters, `2px` flat structural borders) | `density-portal` (`16px` card padding, plain-language triage, sticky CTA footer) |

---

### 1.1 Surface A: Service Counter (Desktop 1440px+)

Borrowing directly from **Linear** and **Raycast** interaction models ([Linear](https://linear.app/); [Raycast](https://www.raycast.com/)), the Service Counter eliminates modal hops and mouse travel:

1. **Global & Scoped Command Palette (`Cmd/Ctrl + K`):**
   - **Global context:** Jump to RO by number/plate/VIN/customer (`#1042`, `7ABC123`), create new intake (`N`), open Parts Hub (`P`), jump to Dispatch (`D`).
   - **Scoped RO context:** When invoked inside an active RO or with table rows selected, scopes immediately to actions on that RO/selection: *Insert Canned Job*, *Launch Parts Lookup*, *Send Approval Link*, *Create Revision Estimate*, *Print BAR Work Order*.
   - **Dynamic Shortcut Footer:** A persistent 28px bottom hint strip displays context-aware keybindings (`[Enter] Edit Cell` · `[Tab] Next Field` · `[/] Insert Canned Job` · `[Cmd+K] Actions` · `[Cmd+Z] Undo`).
2. **Nav Mode vs. Action/Edit Mode in Estimate Grids:**
   - **Navigation Mode:** Arrow keys (`↑ ↓ ← →`) move a high-contrast 2px focus ring across line-item cells without stealing keyboard shortcuts.
   - **Edit Mode:** Pressing `Enter` or typing a printable character enters inline edit mode. Structured fields (Part Source, Tax Category, Tech Assignment, Line Type) open an **inline combobox** inside cell bounds with instant fuzzy filtering—never a clunky browser `<select>` or blocking modal.
   - **Spreadsheet Traversal:** `Tab` advances horizontally across `Description -> Qty -> Cost -> Matrix/Price -> Hours -> Tax` and wraps to the first editable cell of the next row; `Enter` commits and moves vertically down one row in the same column; `Esc` cancels and restores Navigation Mode.
3. **Instant Canned-Job Insertion (`/` Trigger & Smart Jobs):**
   - Typing `/` in any empty job header or pressing `J` opens an inline Smart Canned Job picker supporting vehicle-aware substitution (e.g., oil viscosity/capacity and filter SKU placeholders flagged until parts are matched, inspired by Tekmetric's Smart Jobs; [Tekmetric](https://www.tekmetric.com/feature/digital-vehicle-inspection)).
4. **Sticky Live Financial & Margin Strip:**
   - Pinned at the top (or bottom) of the RO Builder regardless of scroll depth, rendered in `font-variant-numeric: tabular-nums` ([MDN `font-variant-numeric`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-variant-numeric)):
     - **Gross Profit %** (color + threshold badge against shop target, e.g. `54.2% GP`)
     - **Parts Margin %** · **Labor Margin %** · **Effective Labor Rate ($/hr)**
     - **Parts Subtotal** · **Labor Subtotal** · **Fees/Supplies** · **Cores** · **Tax** · **Grand Total**
   - Updates live on every keystroke with zero horizontal jitter thanks to `tabular-nums`.
5. **Split-Pane Workspace (RO + Parts / Repair Info):**
   - At `>=1440px`, the right `38%–42%` pane docks **Parts Lookup (PartsTech/Nexpart/Local Adapters)**, **Repair Info (NHTSA Recalls/TSBs, DTCs, Shop History)**, or **DVI Photos/Advisor Notes** directly beside the active RO—eliminating tab-switching and transcription errors ([PartsTech](https://partstech.com/)).
6. **Optimistic Updates & Undo Toasts:**
   - All inline line-item edits commit optimistically with a transient bottom-left toast (`Removed "Cabin Air Filter" · [Cmd+Z Undo]`), avoiding blocking confirmation modals on routine edits.

---

### 1.2 Surface B: Shop Bay (Tablet 720–1024px & Phone 320–430px)

Industrial field-service research establishes that standard consumer touch sizes (`44×44pt` Apple HIG, `48×48dp` Material Design) are the *floor*, and gloved operation requires enlarged hit areas plus deliberate inter-target gutters ([Apple HIG Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility); [Material Design Touch Targets](https://m2.material.io/develop/web/supporting/touch-target); [W3C WCAG 2.2 SC 2.5.5](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)):

1. **Gloved & Greasy-Hand Touch Geometry:**
   - **Minimum interactive target:** `48 × 48 px` strict floor across every tap control (exceeding WCAG 2.2 SC 2.5.8's `24 × 24 px` AA floor and SC 2.5.5's `44 × 44 px` AAA target; [WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)).
   - **Primary bay controls:** `56–64 px` height (`Pass / Monitor / Urgent` inspection toggles, Camera shutter, `Clock In / Pause / Flag Complete`).
   - **Dead-Zone Gutters:** Minimum `12–16 px` spacing between adjacent status buttons and destructive actions to prevent nitrile/leather glove mis-taps.
   - **Immediate Feedback:** Instant active-state inversion (`100ms` scale/background snap + optional Web Vibration API pulse where supported) so techs confirm taps without tactile screen feel.
2. **Sunlight Glare & Under-Lift Contrast Engineering:**
   - **Zero hairline borders or soft shadows:** Drop shadows and `1px` light-grey dividers wash out in direct bay-door sunlight. Use flat high-contrast surface fills and **`2px` structural borders**.
   - **AAA Contrast Core:** Target **WCAG AAA (`>=7:1`)** for body text, measurements, and critical status labels, with **WCAG AA (`>=4.5:1`)** strict minimum everywhere ([WCAG 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html); [WCAG 1.4.6](https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html)).
   - **Persistent 1-Tap Theme Toggle in Bay Header:** Technicians walk from sunlit lots into dim under-lift pits constantly; OS-level auto-dark is unreliable inside shop lighting. Place a `48 × 48 px` **Sun / Pit Mode** toggle directly in the top bar.
3. **Rapid Voice-to-Text + Quick-Chip Notes:**
   - Every DVI item and Technician Story card places a `48 × 48 px` microphone button beside the text field (Web Speech API where available, graceful audio-note fallback or device keyboard dictation) plus one-tap **Diagnostic Quick-Chips** (`3mm pad`, `Fluid dark/burnt`, `Seeping`, `Cracked`, `Play in joint`) so techs rarely type full sentences with greasy fingers.
4. **Camera-First Annotated DVI + Offline-Tolerant Queue:**
   - Tapping the camera button launches native capture (`<input accept="image/*,video/*" capture="environment">` or MediaDevices stream), followed immediately by a full-screen **Finger-Friendly Markup Canvas** (3 high-contrast tools only: Red Circle, Yellow Arrow, Short Text Label + Undo).
   - **Client-Side Compression & Binary Blob Storage:** Images are resized on-canvas (`max 1920px` longest edge, JPEG `0.85` quality) and stored as raw `Blob` records in **IndexedDB**—never base64 strings in `localStorage`—to protect browser memory ([MDN IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)).
   - **Fire-and-Forget Outbox:** Techs never wait on a spinner between wheels. Captures write locally in `<150ms`, increment a persistent **Outbox Sync Pill** in the bay header (`3 queued · Syncing...`), and flush via `online`, `visibilitychange`, exponential-backoff retries, and Service Worker **Background Sync** where supported ([MDN Background Sync API](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API)).
5. **One-Tap Job Clock-In & Flag-Hours Separation:**
   - A sticky bottom/top **Active Timer Bar** shows the currently clocked job, live elapsed timer (`tabular-nums`), and flat-rate allotted hours (`Clocked 0:42 · Flagged 1.5h`). Tapping `Start` on another job automatically pauses the prior job (preventing accidental overlapping timecards).

---

### 1.3 Surface C: Customer Approval Portal (Mobile Web 320–430px, Zero Login)

Industry conversion benchmarks show that forcing app installs, passwords, or multi-page PDFs stalls customer approvals, whereas mobile-first visual storytelling with line-item autonomy accelerates approval velocity and Average Repair Order (ARO) ([Tekmetric DVI](https://www.tekmetric.com/feature/digital-vehicle-inspection); [Shop-Ware](https://shop-ware.com/)).

1. **Zero-Login Instant Access (`<2s` Load):**
   - Delivered via SMS/email with a scoped, unguessable magic token URL (`/approve/:token`). No password, no app store redirect, no account creation.
   - Displays **Shop Name, Phone (tap-to-call), SMS Reply link, Vehicle Year/Make/Model/Plate/Mileage**, and **Service Advisor Name** immediately above the fold.
2. **Severity-Triaged Visual Story ("Story of the Car"):**
   - **Technician Intro Card (Optional 15–30s Video or Summary Note)** at the top builds personal trust.
   - **Triage Buckets (Urgent First):**
     1. **Immediate Attention (`Urgent` — Red Octagon + Label):** Expanded by default. Shows side-by-side customer annotated photo/video, plain-language explanation (no raw mechanic acronyms without explanation), and objective measurement (e.g., *"Front brake pads at 2 mm — metal-on-metal risk"*).
     2. **Monitor Soon (`Monitor` — Amber Triangle + Label):** Expanded or concisely summarized with *"Recommended before next service"*.
     3. **Checked & Good (`Pass` — Green Check + Label):** Collapsed into a single reassuring summary pill (`21 items inspected & passed · Tap to view`) so the customer is never drowned in 50 green rows.
3. **Good / Better / Best Option Comparison Cards:**
   - When an advisor offers tiered options on a job (e.g., *Economy Pads Only* vs. *OEM Pads + Rotors* vs. *Ceramic Lifetime Kit*), render horizontally swipeable or stacked **2–3 Option Cards** inside that single job with clear warranty badges, exact delta pricing, and radio-style single selection—preventing "all-or-nothing" sticker shock.
4. **Independent Per-Job Approve / Decline + Live Subtotal Footer:**
   - Each job card has explicit **Approve** / **Decline** (or **Ask Advisor**) toggle buttons (`>=48px` tall).
   - Declined items show a gentle non-guilt note: *"Saved to your vehicle history so we can keep an eye on it next visit."*
   - A sticky bottom bar displays **Selected Jobs Count**, **Estimated Total (incl. tax/supplies)** in `tabular-nums`, and a high-contrast **`Review & Authorize`** button.
5. **Sub-30-Second BAR-Compliant Authorization Sheet:**
   - Tapping `Review & Authorize` opens a clean confirmation sheet showing:
     - Itemized breakdown of approved jobs (Parts, Labor, Sublets, Fees, Cores, Tax, Grand Total).
     - **Replaced Parts Return Checkbox:** *"Request return of replaced parts (excludes warranty/core parts)"* — required disclosure in BAR jurisdictions ([CA BAR Write It Right](https://www.bar.ca.gov/wir)).
     - **Finger/Stylus Signature Pad** + typed full name + consent checkbox (*"I authorize the repairs selected above up to $X,XXX.XX"*).
     - Automatic audit capture: timestamp, IP/user-agent, token ID, immutable estimate version hash.
   - Instant post-sign screen shows **Confirmed Status**, **Promised Ready Time**, optional **Pay Now (Apple Pay / Google Pay / Card)** button (if shop enables prepay/final pay), and **Download PDF Estimate** link.

---

## 2. Screen Inventory & Core End-to-End Flows

Each core screen below specifies its **Spatial Layout**, **Component Anatomy**, **State Transitions**, and **Edge Cases**.

---

### (a) 30-Second Vehicle Intake

**Goal:** Go from customer arrival or phone call to an initialized RO/Estimate with verified VIN, NHTSA decode, recall alerts, and initial diagnostic/teardown authorization in `<= 30 seconds`.

#### Spatial Layout (Counter Desktop `1440px` / Bay Tablet `768px`)

```text
+------------------------------------------------------------------------------+
| INTAKE BAR: [ Scan VIN / Barcode ]  [ 17-Char VIN Input ]  [ Plate + State ] |
+---------------------------------------+--------------------------------------+
| LEFT PANE (55%): VEHICLE & CUSTOMER   | RIGHT PANE (45%): ALERTS & AUTH      |
| 1. Decoded Vehicle Card               | 1. NHTSA Open Recalls & ODI TSBs     |
|    2019 Honda CR-V EX-L · 1.5L Turbo  |    [!] 2 Safety Recalls (NHTSA)      |
|    AWD · CVT · Plant: Greensburg, IN  |    [i] 4 Technical Service Bulletins |
| 2. Odometer (In) + Key Tag # + Waiter | 2. Prior Shop History & Declined Work|
| 3. Customer Quick-Match / Create      |    "Front pads 4mm (6 mos ago)"      |
|    Name · Mobile (SMS) · Email        | 3. Initial Concern Chips + Voice     |
|    [ ] Prefers Text Updates           | 4. Initial Auth Mode:                |
|                                       |    (•) Standard Diag  ( ) Teardown   |
|                                       |    [ Capture Signature / Send SMS ]  |
+---------------------------------------+--------------------------------------+
| FOOTER: [ Save Draft ]                              [ Create RO & Dispatch ] |
+------------------------------------------------------------------------------+
```

#### State Machine & Data Flow

```text
[Empty]
  ├──(VIN 17 chars / Barcode / OCR)──> [Validating Check-Digit]
  │      ├──(Online)──> GET vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/{vin}?format=json
  │      │              + GET api.nhtsa.gov/recalls/recallsByVehicle?make=...&model=...&modelYear=...
  │      │              ──> [Vehicle Decoded + Alerts Loaded]
  │      └──(Offline / Timeout >2.5s)──> Check IndexedDB VIN Cache
  │              ├──(Hit)──> [Vehicle Decoded (Cached)]
  │              └──(Miss)──> [Manual YMM Fallback] (queues vPIC retry on reconnect)
  └──(Plate + State)──> Plate-to-VIN Adapter (if configured) ──> [Validating Check-Digit]

[Vehicle Decoded] + [Customer Linked] + [Concern + Odometer Entered]
  └──(Authorize Diagnostic / Teardown OR Save Estimate Draft)
         ──> [RO Created (#RO-XXXX) -> Dispatched to Board]
```

#### Critical UX & Edge-Case Rules
- **NHTSA vPIC & Recalls API Integration:** Uses the public NHTSA vPIC `DecodeVinValues` JSON endpoint (no API key required; [NHTSA vPIC API](https://vpic.nhtsa.dot.gov/api/)) paired with NHTSA `recallsByVehicle` ([NHTSA Recalls](https://www.nhtsa.gov/recalls)) and cached locally in IndexedDB. **Note on VIN-specific open recalls:** Remind advisors via subtle microcopy (`"Model-year recalls shown — verify open status by VIN at nhtsa.gov/recalls"`), since `recallsByVehicle` returns general YMM recalls.
- **Invalid VIN Check-Digit:** Never hard-block intake on gray-market, pre-1981 vehicles, or misread stickers; show a non-blocking warning (`"Check digit mismatch — verify 9th character or continue with manual YMM"`).
- **BAR Teardown Option at Intake:** If the concern requires disassembly (e.g., transmission pan drop, internal engine inspection), selecting `Teardown` immediately unlocks the mandatory BAR teardown fields (teardown cost, reassembly cost, destroyed parts cost, max reassembly time, non-restorable notice; [CA BAR Teardown Guidance](https://www.bar.ca.gov/arsc/newsletters/newsletter/fall-2022/documenting-collision-teardown-estimates)).

---

### (b) Dispatch / Shop Bay Kanban & Calendar Board

**Goal:** Real-time "mission control" replacing whiteboards and spreadsheets with glanceable workflow status, bay capacity, and waiter SLA tracking (combining Tekmetric's structured Job Board clarity with Shop-Ware's capacity visibility; [Tekmetric](https://www.tekmetric.com/feature/digital-vehicle-inspection); [Shop-Ware](https://shop-ware.com/)).

#### Spatial Layout

```text
+------------------------------------------------------------------------------+
| HEADER: [View: (Kanban) | Calendar/Bays | Table]  Filter: [All Techs v]      |
|         [Waiters Only] [Parts Hold] [Needs Auth]        [ + New Intake (N) ] |
+------------------------------------------------------------------------------+
| DROP-OFF (3) | DVI INSP (2) | AWAIT AUTH (4) | WAIT PARTS (2) | IN BAY (5)   |
| +----------+ | +----------+ | +------------+ | +------------+ | +----------+ |
| | #1048    | | | #1045    | | | #1041 [!]  | | | #1039      | | | #1036    | |
| | 18 F-150 | | | 21 RAV4  | | | 16 Civic   | | | 14 Accord  | | | 20 Camry | |
| | WAITER   | | | Tech: MJ | | | Sent 18m   | | | ETA 2:15p  | | | Bay 3·AL | |
| | Tag #14  | | | DVI 65%  | | | $1,240.00  | | | PO #412    | | | 1.4/2.0h | |
| +----------+ | +----------+ | +------------+ | +------------+ | +----------+ |
|                                                | READY (2)    | CLOSED       |
+------------------------------------------------------------------------------+
```

#### Canonical RO Lifecycle Lanes & Transitions
1. `Intake / Drop-Off` -> `Inspection (DVI)` (when tech assigned & vehicle pulled into bay)
2. `Inspection (DVI)` -> `Estimate / Awaiting Auth` (when DVI submitted or advisor sends estimate)
3. `Estimate / Awaiting Auth` -> `Approved / Ready for Tech` OR `Approved / Waiting Parts` (automated transition upon customer portal signature + parts stock check!)
4. `Approved / Waiting Parts` -> `In Bay (WIP)` (auto-notifies tech when PO receiving marks all job parts `Received`)
5. `In Bay (WIP)` -> `QC & Road Test` -> `Ready for Pickup` (triggers SMS pickup link) -> `Invoiced / Paid`

#### Card Information Budget (Max 5 Data Points per Card)
To prevent unreadable card soup:
1. **RO # + Key Tag # + Waiter/Drop-off SLA Badge**
2. **Vehicle YMM + Plate/Last-6 VIN**
3. **Assigned Tech Avatar/Initials + Bay #**
4. **Blocker / Readiness Pill** (`DVI 8/12`, `Auth Sent 22m`, `Parts ETA 2:15p`, `Parts Ready ✓`)
5. **Time/Progress Bar** (`Clocked vs. Flagged` or `Promised Time Countdown`)

#### Calendar / Bay Capacity View
- Horizontal timeline (`7:00 AM – 6:00 PM`) with **Bay/Lift rows** (`Lift 1 - Heavy`, `Lift 2`, `Alignment Rack`, `Quick Service`, `Diagnostic`) and a **Shop Capacity Utilization Meter** (`31.5 / 40.0 Flagged Hours Booked — 79%`).
- Keyboard & Drag-and-Drop: Dragging an RO card between lanes or bay slots updates assignment immediately with optimistic toast + undo; `J`/`K` navigates cards, `M` opens quick "Move Lane" palette.

---

### (c) Smart Estimate / RO Builder

**Goal:** The flagship Service Counter workbench—sub-second keyboard line-item entry, automated parts markup matrices, live profit visibility, split-pane parts/repair context, and tamper-evident BAR revision locking.

#### Spatial Layout (Desktop `1440px+`)

```text
+------------------------------------------------------------------------------+
| RO #1042 · 2019 Honda CR-V EX-L · Jane Doe · Tag #09 · [AUTH v1 LOCKED]       |
| STICKY GP STRIP: GP 54.8% | Parts 48.1% | Labor 64.0% | Eff $148/hr | $1,482 |
+------------------------------------------+-----------------------------------+
| LEFT/CENTER: RO JOBS & LINE ITEMS (60%)  | RIGHT SPLIT PANE (40%)            |
| +--------------------------------------+ | Tabs: [Parts] [DVI] [Repair Info] |
| | JOB 1: Front Brake Pads & Rotors     | |                                   |
| | [Authorized v1] Tech: AL · 1.8h Flag | | PartsTech / Adapter Search:       |
| | Type | Desc         |Qty| Cost |Price| | [ Search: front brake rotor     ] |
| | LAB  | R&R Frt Pads |1.8| $38  | $270| | - Worldpac · Bosch QuietCast    |
| | PART | Bosch Pad Kit| 1 | $42  | $105| |   Stock: 4 local · Cost: $42.00   |
| | CORE | Caliper Core | 1 | $35  |  $35| |   Matrix Price: $105.00 (60% GP)  |
| | FEE  | Brake Clean  | 1 |  $4  |  $12| |   [ + Add to Job 1 ]              |
| +--------------------------------------+ |                                   |
| | JOB 2: Cabin Air Filter [Pending v2] | | DVI Evidence Linked:              |
| | [/] Add Canned Job  [+] Add Line     | | [Photo: 2mm pad measurement]      |
| +--------------------------------------+ +-----------------------------------+
| FOOTER HINTS: [Enter] Edit [Tab] Next [/] Canned Job [Cmd+K] Actions [Send]  |
+------------------------------------------------------------------------------+
```

#### Financial & Regulatory Mechanics in the UI
1. **Parts Markup Matrix Indicator:** Every part cell shows a subtle tier indicator (`M3 · 60% GP`). Manually overriding a retail price below the shop's minimum GP floor triggers an inline amber/red margin warning chip (never a silent margin leak).
2. **Core Charge & Taxability Separation:** Core charges appear as linked child lines (`CORE` badge, refundable flag) clearly separated from hard part revenue so GP% calculations are never distorted by pass-through core deposits, and state-specific taxability (`Parts`, `Labor`, `Fees`, `Cores`) is explicitly visible per line via a single-letter column badge (`T` / `-`).
3. **Shop Supplies & Hazmat Cap Logic:** Displayed in a dedicated summary drawer showing rule calculation (e.g., `6% of labor, capped at $45.00`) with advisor override audit logging.
4. **BAR Estimate-Revision Lock State Machine:**
   - **Rule:** Under California BAR rules, there is **no automatic 10% overrun buffer**—any increase above the authorized written estimate requires a fresh customer authorization before work proceeds ([CA BAR Repair Authorization Study](https://www.bar.ca.gov/arsc/newsletters/newsletter/spring-2022/the-importance-of-documentation-a-repair-authorization-case-study)).
   - **UI State Flow:**
     - `Draft (Editable)` -> Customer approves -> **`Authorized Lock (v1)`**.
     - Attempting to add a job, increase hours, or raise a part price on a `Locked` RO prompts cleanly: ***"RO #1042 is authorized at $1,240.00 (v1). Create Revision v2 (+$242.00)?"***
     - Creating Revision `v2` pins a high-visibility amber **Pending Re-Authorization Delta Banner** at the top of the RO (`Authorized v1: $1,240.00 · Pending v2 Delta: +$242.00 · New Total: $1,482.00`) with two actions: **`Send SMS Re-Auth`** or **`Log Phone/In-Person Auth`** (capturing required BAR fields: authorizing person's name, phone/channel, date/time, and advisor signature/note).
     - **Teardown Mode:** Dedicated Job Type `Teardown` enforces BAR's 5 required fields before the `Send for Auth` button enables.

---

### (d) Mobile DVI Inspection Builder

**Goal:** Enable a gloved technician under a lift—even offline—to inspect 25–50 points with photos, annotated callouts, measurements, and voice notes in under 5 minutes.

#### Spatial Layout (Tablet `768px` / Bay Phone `375px`)

```text
+------------------------------------------------------------------------------+
| HEADER: #1042 2019 CR-V · 27-Pt Inspection  [Outbox: 2 queued] [Sun/Dark ◐]  |
| PROGRESS: [=====>------] 14/27  Filter: [All] [Tires/Brakes] [Underhood]     |
+------------------------------------------------------------------------------+
| ITEM: Front Brake Pads & Rotors                                              |
|                                                                              |
|  [ ✓ PASS ]       [ ! MONITOR ]       [ ✕ URGENT ]   <-- 60px tall, 14px gap |
|                                                                              |
| MEASUREMENTS:  Left: [ 2mm ]  Right: [ 3mm ]   (Quick-tap mm stepper/chips)  |
| MEDIA (3):     [ + Photo / Video ]   [Thumb 1 ✎]  [Thumb 2 ✎]  [Video 0:18]  |
| TECH NOTE:     [ 🎤 Voice Note ]  Chips: [Metal-on-metal] [Lip on rotor]     |
|                "2mm inner pad LF, heavy rotor lip, recommend pads & rotors"  |
| ADVISOR LINK:  [✓] Suggest Canned Job: "Front Brake Service"                 |
+------------------------------------------------------------------------------+
| STICKY FOOTER: [ < Prev Item ]                       [ Next Unchecked (13) >]|
+------------------------------------------------------------------------------+
```

#### Offline-First Media & State Flow
1. **Capture -> Markup -> Compress -> IndexedDB:**
   - Photo capture opens an immediate full-screen **Glove-Friendly Annotation Overlay** (`Circle`, `Arrow`, `Text`, `Undo`, `Save` — all `>=56px` buttons).
   - Saving downscales to `<=1920px` JPEG (`0.85`), stores the `Blob` in IndexedDB `media_outbox`, and displays the thumbnail instantly from `URL.createObjectURL(blob)`—zero network block.
2. **Outbox Drawer (Tap `[Outbox: 2 queued]`):**
   - Lists every pending/uploading/failed media item with status badges:
     - `🟢 Synced` (auto-purged from IndexedDB after server confirmation)
     - `🟡 Queued Offline` (*"Waiting for shop Wi-Fi · Tap to retry"*)
     - `🔵 Uploading 64%` (determinate progress bar)
     - `🔴 Failed (4xx)` (*"Action needed — tap to inspect"*)
3. **Completion Handoff:**
   - Tapping `Submit DVI to Advisor` runs a pre-flight check: flags uninspected items (`"3 items skipped — mark N/A or inspect?"`), preserves queued offline photos (advisor is notified when media finishes syncing), and transitions RO lane to `Estimate / Awaiting Auth`.

---

### (e) Parts Procurement & PO/Receiving/Returns Hub

**Goal:** Eliminate the "blind hand-off" between parts ordering and shop accounting, and stop shops from losing hundreds of dollars in untracked core deposits and vendor credits.

#### Spatial Layout (Desktop `1440px` / Counter Tablet `1024px`)

```text
+------------------------------------------------------------------------------+
| PARTS HUB: Tabs [ To Order (4) ] [ Open POs (6) ] [ Receiving ] [ Cores/RMA ]|
+------------------------------------------------------------------------------+
| TAB 1 (TO ORDER / SPLIT PROCUREMENT):                                        |
| RO #1042 · 2019 Honda CR-V · VIN 2HKRW2H...                                  |
| [ Launch PartsTech ] [ Launch Nexpart ] [ Add Local / Stock Part ]           |
| Staged Cart Lines (auto-mapped through Markup Matrix):                       |
|  Vendor   | Part #   | Desc        | Qty| Cost  | Core  | Matrix | Status    |
|  Worldpac | BP1942   | Bosch Pads  |  1 | $42.00| $0.00 | $105.00| [SubmitPO]|
|  NAPA     | CAL-881  | Reman Calip |  1 | $68.00| $35.00| $149.60| [SubmitPO]|
+------------------------------------------------------------------------------+
| TAB 4 (CORES & RETURNS LEDGER - DEDICATED QUEUE):                            |
| Filter: [Needs Removal] [In Core Bin] [Driver Picked Up] [Credit Pending]    |
| RO #1031 | Alternator Core | NAPA PO#389 | $45.00 | [In Core Bin -> PickedUp]|
| RO #1029 | Wrong Rotor RMA | AutoZone    | $62.00 | RMA #9921 -> [ApplyCM]   |
+------------------------------------------------------------------------------+
```

#### End-to-End Parts, Receiving & Core State Machine
- **Order Placement:** `Needed on RO` -> `Cart Staged (Idempotency Key generated)` -> `PO Ordered (Vendor PO# recorded)` (prevents duplicate ordering on flaky clicks).
- **Receiving Check-in Mode:** Matching physical packing slip against PO lines supports 4 real-world outcomes:
  1. **Exact Match:** `Received` -> updates inventory + notifies assigned Bay Tech (`Parts at Counter`).
  2. **Short-Ship / Backorder:** Splits remaining quantity onto a child `Backordered` line without blocking received items.
  3. **Brand Substitution / Cost Variance:** Prompts to update RO cost & optionally recalculate retail price (respecting BAR lock if RO is already authorized!).
  4. **Damaged / Wrong Part:** Transitions directly into `Return / RMA Requested`.
- **Core Charge Lifecycle (Decoupled from Closed ROs):**
  `Core Charged on PO` -> `Old Core Removed (Tech Tap)` -> `In Shop Core Bin` -> `Picked Up by Vendor Driver (Photo/Slip Optional)` -> `Credit Memo Matched & Closed`. Keeping cores in a dedicated top-level ledger ensures closed ROs never bury uncollected vendor refunds.

---

### (f) Technician Bay Workbench & Flat-Rate Timecard

**Goal:** Give technicians one uncluttered screen for their active bays, clear separation between clocked actual time and flat-rate flagged hours, and instant access to parts status and repair info.

#### Spatial Layout (Tablet `768px–1024px` / Phone `375px`)

```text
+------------------------------------------------------------------------------+
| TECH WORKBENCH: Alex Lopez · [Sun/Dark ◐] · Today: Clocked 5.4h | Flagged 7.2|
+------------------------------------------------------------------------------+
| STICKY ACTIVE JOB BAR:                                                       |
| [▶ WORKING] #1042 · Job 1: Frt Brakes · Elapsed 00:42:18 | Flag: 1.8h        |
|                              [ ⏸ Pause Job ]     [ ✓ Flag Complete ]        |
+------------------------------------------------------------------------------+
| MY ASSIGNED QUEUE:                                                           |
| 1. [Bay 3] #1042 · 2019 Honda CR-V · Tag #09 · WAITER                        |
|    Concern: "Grinding noise braking at low speed"                            |
|    Parts: [✓ Pads Ready] [⏳ Caliper ETA 2:15p]                              |
|    Actions (56px buttons): [ Open DVI ] [ Repair Info ] [ Switch Timer Here ]|
|                                                                              |
| 2. [Bay 1] #1039 · 2014 Honda Accord · Tag #04                               |
|    Parts: [✓ All Parts At Counter]                                           |
+------------------------------------------------------------------------------+
| TIMECARD TAB: Pay Period Oct 1–15 · Efficiency: 133% (Clocked 38.5h/Flag 51.2|
+------------------------------------------------------------------------------+
```

#### Key Behavioral Rules
- **Single-Active-Job Mutex:** Starting a job timer automatically pauses any currently active job timer for that technician and logs an immutable `time_entry` transition, eliminating double-clocking payroll errors.
- **Actual Clocked vs. Flat-Rate Flagged Clarity:** Both numbers are always labeled explicitly (`Clocked` = payroll/efficiency denominator; `Flagged` = billed flat-rate hours earned upon `Flag Complete`), with advisor-adjusted flag overrides visually tagged (`Adjusted by S.Advisor +0.3h`) in the pay-period timecard log.
- **Read-Only Parts Readiness:** Techs see real-time PO/counter status (`At Counter`, `Ordered ETA 2:15p`, `Backordered`) so they stop walking to the service counter to ask *"Are my parts here yet?"*

---

### (g) Customer Approval & Payment Portal

**Goal:** Deliver a zero-login, trust-building, sub-30-second mobile authorization flow from SMS link to signed approval.

#### Spatial Layout (Mobile Web `320px–430px`)

```text
+--------------------------------------+
| [Shop Logo] Apex Auto · (555) 234-5678|
| [ 📞 Call Advisor ]  [ 💬 Text Shop ] |
+--------------------------------------+
| 2019 Honda CR-V EX-L · 68,420 mi     |
| Estimate #1042-v1 · Advisor: Sarah K.|
+--------------------------------------+
| [ ▶ 0:22 Tech Walkaround Video ]     |
| "Hi Jane, here's a quick look at     |
|  your front brakes and cabin filter."|
+--------------------------------------+
| [✕ URGENT - 1 Item]                  |
| +----------------------------------+ |
| | Front Brake Pads & Rotors        | |
| | [Annotated Photo: 2mm inner pad] | |
| | "Pads worn to 2mm (min safe 3mm)."|
| | Choose Option:                   | |
| | ( ) Good: Standard Pads  $340.00 | |
| | (•) Better: OEM + Rotors $485.00 | |
| | ( ) Best: Ceramic + Life $560.00 | |
| | [ ✓ APPROVED ]   [ ✕ Decline ]   | |
| +----------------------------------+ |
| [! MONITOR - 1 Item]                 |
| | Cabin Air Filter · $68.00        | |
| | [Photo: Debris in pleats]        | |
| | [ Approve ]      [ ✕ Decline ]   | |
| +----------------------------------+ |
| [ ✓ 21 Items Passed Inspection (v) ] |
+--------------------------------------+
| STICKY FOOTER:                       |
| Selected: $485.00 + $48.50 est. tax  |
| [      Review & Authorize (1)     ]  |
+--------------------------------------+
```

#### Authorization Sheet & Post-Sign State Machine
```text
[Portal Opened via Token]
  ├──(Token Expired / Revoked)──> [Friendly Contact Shop Screen + 1-Tap Call]
  └──(Valid Token)──> [Reviewing Findings & Selecting Jobs/Options]
         └──(Tap "Review & Authorize")──> [BAR Confirmation Modal/Sheet]
                ├── Itemized Jobs + Parts/Labor/Tax/Supplies/Core Summary
                ├── [ ] Request return of replaced parts (BAR disclosure)
                ├── Signature Canvas + Typed Full Name
                └──(Tap "Authorize Repairs")──> [POST /approve/:token (Idempotent)]
                       ──> [Authorized Confirmation + Promised Time + Optional Pay Now]
                       ──> Auto-moves Counter Board RO to Approved / Ready or Waiting Parts
```

---

## 3. Design System & Accessibility Specification

### 3.1 Typography Scale & `tabular-nums` Rule

- **UI Sans:** `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`
- **Technical Monospace:** `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace` — strictly for **17-char VINs, DTC trouble codes (`P0420`), Part SKUs, Key Tag #, and PO #s** (distinguishing `0`/`O` and `1`/`I`/`l`).
- **Mandatory `tabular-nums` Utility:** Apply `font-variant-numeric: tabular-nums;` ([MDN `font-variant-numeric`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-variant-numeric)) to **every currency figure, GP percentage, flat-rate hour, live elapsed timer, odometer reading, tread/pad measurement, and table numeric column** so values align vertically and never jitter horizontally during live updates.

| Token | Desktop (`counter`) | Bay / Portal (`touch`/`portal`) | Weight | Line Height | Usage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--text-xs` | `12px` (`0.75rem`) | `13px` (`0.8125rem`) | `500` | `1.35` | Shortcut hints, table sub-labels, badge captions |
| `--text-sm` | `13px` (`0.8125rem`) | `15px` (`0.9375rem`) | `400/500` | `1.4` | Dense estimate grid cells, secondary metadata |
| `--text-base` | `14px` (`0.875rem`) | `16px` (`1rem`) | `400/500` | `1.5` | Body copy, DVI notes, portal descriptions |
| `--text-lg` | `16px` (`1rem`) | `18px` (`1.125rem`) | `600` | `1.35` | Job card titles, section headers, GP strip figures |
| `--text-xl` | `20px` (`1.25rem`) | `22px` (`1.375rem`) | `700` | `1.25` | RO header title, vehicle YMM, customer portal totals |
| `--text-2xl` | `24px` (`1.5rem`) | `26px` (`1.625rem`) | `700` | `1.2` | Grand total callouts, active bay job timer |

> **Accessibility Rule:** Never drop body or interactive control labels below `12px` on desktop or `14px` in bay/portal views, and ensure layouts support `200%` text scaling without horizontal clipping ([W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/)).

---

### 3.2 Semantic Token Palette (Light "Daylight" & Dark "Under-Lift")

Every token pair below was mathematically verified against **WCAG 2.1/2.2 SC 1.4.3 (AA `>=4.5:1`)** and **SC 1.4.6 (AAA `>=7.0:1`)** relative luminance formulas ([WCAG Contrast Minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html); [WCAG Contrast Enhanced](https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html)).

#### Core Surface & Text Tokens

| Semantic Token | Light Mode (`daylight`) | Dark Mode (`underlift`) | Verified Contrast (Text on Surface) |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FFFFFF` | `#090D12` | Base canvas |
| `--bg-surface` | `#F8FAFC` | `#111827` | Elevated cards, sticky strips |
| `--bg-surface-alt` | `#F1F5F9` | `#1E293B` | Zebra rows, grouped containers |
| `--border-subtle` | `#CBD5E1` | `#334155` | Desktop table hairlines (`1px`) |
| `--border-strong` | `#64748B` | `#94A3B8` | **Bay structural borders (`2px` glare-safe)** |
| `--text-primary` | `#0F172A` | `#F8FAFC` | **Light `17.85:1` (AAA) · Dark `18.62:1` (AAA)** on canvas |
| `--text-secondary` | `#334155` | `#CBD5E1` | **Light `9.90:1` (AAA) · Dark `11.95:1` (AAA)** on surface |
| `--text-muted` | `#475569` | `#94A3B8` | **Light `7.58:1` (AAA) · Dark `6.92:1` (AA+)** |
| `--accent-primary` | `#1D4ED8` (text `#FFF`) | `#60A5FA` (text `#090D12`) | **Light `6.70:1` (AA) · Dark `7.66:1` (AAA)** |
| `--accent-solid` | `#1D4ED8` (text `#FFF`) | `#2563EB` (text `#FFF`) | **Light `6.70:1` (AA) · Dark `5.17:1` (AA)** |
| `--focus-ring` | `#1D4ED8` (`2px` + `2px` offset) | `#93C5FD` (`2px` + `2px` offset) | High-visibility keyboard & nav-mode outline |

#### Traffic-Light Inspection Tokens (Colorblind-Safe per WCAG 1.4.1)

Under **WCAG SC 1.4.1 (Use of Color)**, color must **never** be the sole indicator of state—affecting ~8% of male technicians and customers ([WCAG Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)). Every traffic-light token binds **Hue + Distinct Shape/Icon + Explicit Text Label**:

| Semantic State | Mandatory Icon + Label | Light Mode (`bg` / `fg` / `solid`) | Dark Mode (`bg` / `fg` / `solid`) | Verified Contrast |
| :--- | :--- | :--- | :--- | :--- |
| **Pass / Good** | `CheckCircle2` + `PASS` | `#F0FDF4` / `#166534` · Solid `#15803D` (`#FFF`) | `#052E16` / `#BBF7D0` · Solid `#22C55E` (`#090D12`) | Light `6.81:1` / `5.02:1` (AA) · Dark `12.30:1` / `8.55:1` (AAA) |
| **Monitor / Caution** | `AlertTriangle` + `MONITOR` | `#FFFBEB` / `#92400E` · Solid `#F59E0B` (`#0F172A`) | `#3B2305` / `#FDE68A` · Solid `#FBBF24` (`#090D12`) | Light `6.84:1` (AA) / `8.31:1` (AAA) · Dark `11.80:1` / `11.67:1` (AAA) |
| **Urgent / Fail** | `OctagonAlert` + `URGENT` | `#FEF2F2` / `#991B1B` · Solid `#B91C1C` (`#FFF`) | `#3B0D12` / `#FECACA` · Solid `#DC2626` (`#FFF`) | Light `7.60:1` (AAA) / `6.47:1` (AA) · Dark `11.59:1` (AAA) / `4.83:1` (AA) |

> **Glare-Safe Rule:** In `density-touch` (Shop Bay), active selected inspection states invert to their **Solid** fill with bold `2px` border and high-contrast icon/label so selection state is unmistakable at arm's length under bright bay sunlight.

---

### 3.3 Spacing & Density Mode CSS Contract

| Parameter | `density-compact` (Counter) | `density-touch` (Shop Bay) | `density-portal` (Customer) |
| :--- | :--- | :--- | :--- |
| **Min Hit Target** | `32px` (mouse/kbd), `44px` modals | **`48px` strict min** (`56–64px` primary) | **`48px` strict min** |
| **Target Gutter** | `4–8px` | **`12–16px` dead-zone gutter** | `12px` |
| **Table Row Height** | `36px` | Converted to stacked cards (`min-height: 72px`) | Stacked cards (`16px` padding) |
| **Border Weight** | `1px` (`--border-subtle`) | **`2px` (`--border-strong`)** | `1px`–`2px` clean card outline |
| **Shadow Policy** | Minimal (`1px` crisp popover shadow) | **Flat (`box-shadow: none`)** to resist glare | Soft crisp border + subtle elevation |

---

### 3.4 Empty, Loading, Error & Offline Banner Patterns

1. **Empty States (Actionable, Never Blank):**
   - **First-Run Empty:** Explains purpose in 1 sentence + provides single primary CTA (e.g., *"No vehicles in Bay 3 yet · [View Dispatch Queue]"* or *"No canned jobs yet · [Import Template Pack / Create First Job]"*).
   - **Filtered Zero-Result:** Shows active filter summary + 1-click `[Clear All Filters]` button so advisors never think data vanished.
2. **Loading States (Zero Layout Shift):**
   - Skeleton placeholders matching exact final row/card height (`36px` rows in Counter, `72px` cards in Bay).
   - **Never** block navigation or media capture with full-screen modal spinners.
   - Network operations exceeding `500ms` show deterministic progress bars (media uploads) or subtle inline status chips (`Saving...`).
3. **Error States (Contextual Recovery):**
   - **Inline Field Errors:** Border switches to `--urgent-solid` (`2px`), icon + specific fix message directly beneath field (`"VIN must be 17 characters (I, O, Q excluded)"`).
   - **API / Save Failure:** Non-blocking toast or top-of-card banner retaining user input with `[Retry]` and `[Copy Diagnostics]`. Never wipe an unsaved RO or DVI note on network timeout.
   - **BAR Compliance Guardrail Block:** Persistent amber/red banner explaining exact legal block (`"Cannot mark work in progress: Revision v2 (+$242.00) awaits customer authorization"`).
4. **Offline & Flaky Wi-Fi Banner System (Bay PWA):**
   A persistent, compact `36px` status strip sits cleanly below the Bay Header (never obscuring touch controls):
   - **`Online & Synced`** (hidden or subtle green dot in header)
   - **`Offline Mode — Changes Saved Locally (N queued)`** (Amber banner, `AlertTriangle` + `WifiOff` icon, reassuring copy: *"Keep inspecting — photos & notes auto-upload when Wi-Fi returns"*)
   - **`Reconnecting — Syncing 2 of 5 media items (48%)`** (Blue info banner with live progress)
   - **`Sync Conflict / Needs Review`** (Red banner if e.g. advisor closed/locked an RO while tech was offline; opens side-by-side resolution sheet without discarding tech's photos or notes).

---

## 4. Visual QA & Verification Contract for Future Build Stages (Gate 2)

Before any frontend feature passes **Gate 2 (Build Verification)**, automated Playwright/axe-core checks and human/vision review of **1:1 screenshots** must pass every matrix cell and close-up inspection zone below.

### 4.1 Responsive Viewport Matrix

| Viewport ID | Dimensions (CSS px) | Target Surface | Mandatory Pass Criteria |
| :--- | :--- | :--- | :--- |
| **`VP-NARROW`** | `320 × 568` and `344 × 882` | Bay Phone & Customer Portal (cover screens / SE) | **Zero horizontal scroll** (`scrollWidth <= innerWidth`), zero clipped text, sticky footer CTA does not overlap card controls, `>=48px` tap targets preserved |
| **`VP-MOBILE`** | `390 × 844` and `430 × 932` | Customer Portal & Bay Phone | All DVI triage cards, Good/Better/Best options, signature pad, and Bay timer bar usable single-handed; `tabular-nums` totals wrap cleanly |
| **`VP-TABLET`** | `720 × 1024` (unfolded) & `1024 × 768` (landscape) | Shop Bay Tablet & Counter Companion | Touch target `>=48px` (`>=56px` primary) with `>=12px` gutters; zero 1px hairline reliance; Sun/Pit mode toggle reachable without scrolling |
| **`VP-DESKTOP`** | `1440 × 900` and `1920 × 1080` | Service Counter | Split-pane RO + Parts/Repair Info renders side-by-side without horizontal scroll; sticky GP% strip stays pinned; `Cmd+K` palette centered and keyboard-navigable |

---

### 4.2 Automated & Visual Light / Dark Contrast Checks

1. **Dual-Theme Sweep:** Every route in the matrix above must be rendered and tested in **both** `daylight` (Light Mode) and `underlift` (Dark Mode).
2. **Automated `axe-core` Gate:** Zero `color-contrast` violations (`>=4.5:1` AA floor across all UI, `>=7.0:1` AAA verified for primary/secondary body text and bay status labels).
3. **Colorblind Simulation Pass:** Automated or visual check under **Deuteranopia** and **Protanopia** filters confirming every `Pass` / `Monitor` / `Urgent` and `Authorized` / `Pending` / `Locked` state remains 100% distinguishable via **icon + text label alone** (WCAG SC 1.4.1).
4. **Glare & Dim-Bay Sanity Check:** Verify Bay screens contain zero faint low-contrast grey borders (`<3:1` against background) and zero illegible translucent overlays on top of photo thumbnails.

---

### 4.3 Mandatory 1:1 Cropped Close-Up Inspection Zones (Gate 2)

At Gate 2, builders/verifiers must capture **1:1 pixel-accurate cropped screenshots** (not scaled-down full-page thumbnails) of these 8 high-risk zones and sign off each:

| Zone ID | UI Region | What Inspectors Must Verify at 1:1 Scale |
| :--- | :--- | :--- |
| **`Z1-GP-STRIP`** | Counter RO Sticky GP% & Totals Strip (`1440px`) | `tabular-nums` digit alignment, zero jitter/truncation at `$99,999.99`, crisp GP% warning badges, zero overlap with scrollable line items beneath |
| **`Z2-RO-GRID`** | Counter RO Line-Item Grid & Inline Combobox (`1440px`) | 2px `--focus-ring` clarity in Nav Mode, inline combobox alignment inside cell bounds, `CORE`/`FEE`/`T` badges, shortcut footer legibility |
| **`Z3-BAR-LOCK`** | BAR Estimate Revision Lock & Delta Banner (`1440px` & `390px`) | `v1` locked state vs. `v2` pending delta clearly legible, teardown disclosure fields present, zero ambiguous total figures |
| **`Z4-DVI-TOUCH`** | Shop Bay DVI 3-State Inspection Cluster (`720px` & `344px`) | Measured `>=48px` height (`56–64px` target), verified `>=12px` gutter between `Pass`/`Monitor`/`Urgent`, distinct icons + text labels, Light & Dark contrast |
| **`Z5-OFFLINE-OUTBOX`** | Bay Header + Offline Banner + Media Outbox Drawer (`720px` & `390px`) | Sun/Pit toggle reachability, clear `Synced` / `Queued` / `Uploading %` / `Failed` badges, zero overlapping thumbnails or clipped progress bars |
| **`Z6-TIMECARD`** | Bay Sticky Active Timer Bar & Timecard Summary (`720px` & `390px`) | Unambiguous separation of `Clocked` vs. `Flagged` hours (`tabular-nums`), single-tap Pause/Flag controls, advisor override audit tag clarity |
| **`Z7-PORTAL-CARDS`** | Customer Portal Triage + Good/Better/Best Card (`344px` & `390px`) | Zero horizontal overflow at `344px`, annotated photo/video aspect ratio preserved, plain-language labels, unmistakable Approve vs. Decline selection state |
| **`Z8-PORTAL-SIGN`** | Customer Portal Sticky Footer + BAR Signature Sheet (`344px` & `390px`) | Signature canvas usable with thumb without scrolling background page, old-parts return checkbox legible, itemized tax/core/total readable before signing |

---

## 5. Sources & References

1. **W3C — Web Content Accessibility Guidelines (WCAG) 2.2:** [https://www.w3.org/TR/WCAG22/](https://www.w3.org/TR/WCAG22/)
2. **W3C — Understanding SC 2.5.8 Target Size (Minimum, AA 24×24px):** [https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)
3. **W3C — Understanding SC 2.5.5 Target Size (Enhanced, AAA 44×44px):** [https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)
4. **W3C — Understanding SC 1.4.3 Contrast (Minimum, AA 4.5:1):** [https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
5. **W3C — Understanding SC 1.4.6 Contrast (Enhanced, AAA 7:1):** [https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html](https://www.w3.org/WAI/WCAG22/Understanding/contrast-enhanced.html)
6. **W3C — Understanding SC 1.4.1 Use of Color:** [https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
7. **Apple Human Interface Guidelines — Accessibility (44×44pt targets):** [https://developer.apple.com/design/human-interface-guidelines/accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)
8. **Material Design — Touch Targets (48×48dp targets & 8dp spacing):** [https://m2.material.io/develop/web/supporting/touch-target](https://m2.material.io/develop/web/supporting/touch-target)
9. **MDN Web Docs — `font-variant-numeric` (`tabular-nums`):** [https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-variant-numeric](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-variant-numeric)
10. **MDN Web Docs — IndexedDB API (Offline Blob Storage):** [https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
11. **MDN Web Docs — Background Synchronization API:** [https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API)
12. **NHTSA vPIC VIN Decoding API:** [https://vpic.nhtsa.dot.gov/api/](https://vpic.nhtsa.dot.gov/api/)
13. **NHTSA Safety Recalls Portal & API Reference:** [https://www.nhtsa.gov/recalls](https://www.nhtsa.gov/recalls)
14. **California Bureau of Automotive Repair (BAR) — Write It Right Guide:** [https://www.bar.ca.gov/wir](https://www.bar.ca.gov/wir)
15. **California BAR — Repair Authorization Documentation Case Study (Electronic/Oral Auth & No 10% Buffer):** [https://www.bar.ca.gov/arsc/newsletters/newsletter/spring-2022/the-importance-of-documentation-a-repair-authorization-case-study](https://www.bar.ca.gov/arsc/newsletters/newsletter/spring-2022/the-importance-of-documentation-a-repair-authorization-case-study)
16. **California BAR — Documenting Teardown Estimates (CCR § 3353):** [https://www.bar.ca.gov/arsc/newsletters/newsletter/fall-2022/documenting-collision-teardown-estimates](https://www.bar.ca.gov/arsc/newsletters/newsletter/fall-2022/documenting-collision-teardown-estimates)
17. **Tekmetric — Digital Vehicle Inspections & Smart Jobs:** [https://www.tekmetric.com/feature/digital-vehicle-inspection](https://www.tekmetric.com/feature/digital-vehicle-inspection)
18. **Shop-Ware — Shop Management & Customer Experience:** [https://shop-ware.com/](https://shop-ware.com/)
19. **Shopmonkey — Digital Vehicle Inspection:** [https://www.shopmonkey.io/product/digital-vehicle-inspection](https://www.shopmonkey.io/product/digital-vehicle-inspection)
20. **PartsTech — Multi-Vendor Parts Procurement:** [https://partstech.com/](https://partstech.com/)
21. **Linear — Keyboard-First Workspace Design:** [https://linear.app/](https://linear.app/)
22. **Raycast — Command Palette UX Patterns:** [https://www.raycast.com/](https://www.raycast.com/)
