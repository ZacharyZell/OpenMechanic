# Usability Report — Persona 4/5: "Bob" (67yo Everyday Customer on His Phone)

**Role / Perspective:** 67-year-old everyday car owner checking his vehicle on a smartphone (`390x844` iPhone-size and `344x740` narrow foldable), squinting at small print, disliking long web forms, and expecting the simplicity of a standard **dealer / Firestone / Tekmetric** estimate text.  
**Context:** Unauthenticated fresh mobile browser contexts (`playwright-core` / Chrome, `--no-proxy-server`). Never clicked Final Approve on the shared `/approve` token so it remains pending.

---

## Executive Verdict

| Flow | Mobile Layout (`390x844` / `344x740`) | Plain-English Clarity | Key Verdict |
| :--- | :--- | :--- | :--- |
| **`/approve/...`** | No page-level horizontal overflow; sticky bottom bar works well | **Weak** — contradictory brake measurements, 0 photos, 5 identical `$1,555` jobs pre-selected, raw OBD-II & `16 CCR 3356` jargon | Looks clean on the surface, but would confuse and alarm an everyday customer before he ever hits Authorize. |
| **`/book/genuine-motors`** | No overflow, **but 14px inputs trigger iOS auto-zoom** | **Fair** — accepts `415-555-2211` dashes, but exposes `3 bays` / `4 bays` jargon & raw `+14153820368` | Fast single-page request, though 12 fields + small inputs + generic header feel clunky. |
| **`/kiosk/genuine-motors`** | **Critical CTA button text clips at both 390px and 344px** | **Poor** — asks for `https://... or /api/...` photo URLs in a dark parking lot, truncates hours (`mon`–`thu` 24h), 17 inputs + `16x16` checkbox | Receipt (`KD-D5D15`) is super clear, but getting there with cold hands at 6:30 PM is frustrating. |

---

## 1. Estimate Approval Portal (`/approve/shopA_valid_portal_token_256bit_entropy_seed_value`)

Screenshots:
- [bob-approve-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-approve-phone.png)
- [bob-approve-dtc.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-approve-dtc.png)
- [bob-approve-inspection.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-approve-inspection.png)
- [bob-approve-sign.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-approve-sign.png)
- [bob-approve-narrow.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-approve-narrow.png)

### What Works Well
- **Zero horizontal overflow** at `390x844` and `344x740`.
- **Easy shop contact:** `Call Shop` (`tel:+14153820368`) and `Text Advisor` (`sms:+14153820368?body=Hi%20Genuine%20Motors%2C%20regarding%20RO%20%231001...`) are immediately visible at the top.
- **Urgent vs. Optional visual badges:** `URGENT` (red) vs. `MONITOR` (amber) cards and the green collapsible `2 items inspected & passed` accordion make triage visually obvious.
- **Responsive approve/decline buttons & live total:** `Approved` / `Decline` buttons are 48px tall; declining Job 1 immediately updates the sticky footer from `5 selected · $7,775.00` to `4 selected · $6,220.00` and `Review & Authorize (4)`.
- **Readable "Old Parts Return" & clean of internal fee codes:** None of `CORE`, `SHOP_SUPPLY`, `HAZMAT`, or `SUBLET` appeared on screen, and the checkbox in the modal clearly explains: *"Request return of replaced parts (excludes warranty or core exchange parts required by manufacturer/vendor)."*
- **Responsive signature pad:** At `354x144` (`390px` viewport) and `308x144` (`344px` viewport), drawing works smoothly, displays `"Signature captured."`, and activates `Clear`.

### Issues Found (Bob's Perspective)
1. **[HIGH] Contradictory brake measurements & zero DVI photos:**
   - The `Tire, Brake & 12V Battery Health` grid shows **Front Left (FL)** and **Front Right (FR)** brake pads as **`Good` (`8 mm`)** and **Rear Left/Right** as **`Needs Attention` (`3 mm`)**.
   - Directly below, `Inspection Report` shows **`URGENT`: `2mm LF / 2mm RF` — Front Brake Pads & Coated Rotors**. Bob gets two conflicting stories about his front brakes (`8 mm` vs `2 mm`) and **zero inspection photos** (`0` `<img>` tags on the page) to verify what's actually worn.
2. **[HIGH] All 5 jobs default to `Approved` (`$7,775.00`) with identical vague line items & `$0.00` tax:**
   - Jobs 1 through 5 are all named `Brake & Suspension Overhaul` (`$1,555.00` each) containing 10 identical generic lines (`OEM Replacement Part #1` `$89.00`, `Labor operation #2` `$222.00`, etc.) and **all 5 are pre-selected `Approved`** by default. A 67yo customer scrolling 5,546 px sees a `$7,775.00` sticker shock pre-authorized before he's even read why.
   - Both the sticky footer (`Est. tax $0.00`) and the modal (`Estimated Tax $0.00` on `$2,225.00` parts) display `$0.00` tax in California, so Bob cannot trust that `$7,775.00` is the real out-the-door price.
3. **[MEDIUM] Mechanic OBD-II jargon & raw regulatory code:**
   - `Diagnostic Trouble Codes (2)` shows `P0420: Catalyst System Efficiency Below Threshold (Bank 1) — ECT 194°F · RPM 2,150 · Bank 1 Sensor 2 voltage oscillating with Sensor 1` and `P0171: System Too Lean (Bank 1) — LTFT B1 +18.7% · STFT B1 +9.4% at idle; inspect intake boot and MAF sensor.` There is no plain-English translation ("Emissions / catalytic converter warning — safe to drive short-term, may fail smog").
   - The authorization modal cites `"Itemized shop consumables only per 16 CCR 3356."` without explaining in plain words what that means for the bill.
4. **[LOW] Small print (`8px`–`12px`) for aging eyes:**
   - Measured **105–112 text elements at `<= 12px`**, including `BAR ARD #`, `EPA #`, `VIN`, `DOT: 3823`, `Tread / PSI`, `FRONT`/`FL`/`FR`/`RL`/`RR` (`8px`–`9px`), and `"Signature captured."` (`12px`).
   - Modal checkboxes (`Request return of replaced parts` and `I authorize...`) are `20x20` px boxes.

---

## 2. Online Service Booking (`/book/genuine-motors`)

Screenshots:
- [bob-book-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-book-phone.png)
- [bob-book-result.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-book-result.png)

### What Works Well
- **Clean single-page flow** (3 numbered cards: Window, Vehicle/Service, Contact) with zero horizontal overflow at `390x844` and `344x740`.
- **`"No Login Required"` badge** and 24-month/24,000-mile warranty reassurance right at the top.
- **Accepts dashed phone input:** Entering `415-555-2211` worked on the first try and produced a clean confirmation (`Appointment Request Received`, Reference Code `WEB-6850C9`, `Requested window: Thu, Dec 3 · 8:30 AM`).

### Issues Found (Bob's Perspective)
1. **[HIGH] 14px input font size triggers iOS Safari auto-zoom:**
   - Every text/number/tel/email input on `/book/genuine-motors` computes to `fontSize: 14px` (unlike `/kiosk`, which uses `16px`). On an iPhone, tapping any field zooms the viewport in.
2. **[MEDIUM] Wrong page header & raw E.164 phone formatting:**
   - The sticky header reads **`Digital Estimate & Inspection`** instead of *Book Service Online*.
   - The shop phone is displayed as **`+14153820368`** (and the Mobile Phone placeholder is `+15552345678`), which is hard for older eyes to parse compared to `(415) 382-0368` and makes customers think they must type `+1`.
3. **[MEDIUM] Internal shop jargon (`3 bays`, `4 bays`) & no quick-pick service chips:**
   - Every time slot shows `3 bays` / `4 bays` and `23 slots open`, which is shop scheduling jargon rather than `"Available"`.
   - Bob has to type `"Oil change and brake inspection"` freehand instead of tapping common service buttons (`Oil Change`, `Brake Inspection`, `Check Engine Light`).
4. **[LOW] Small `16x16` lobby-wait checkbox & native-only empty validation:**
   - Tapping `Request Appointment` with empty required fields triggers native browser tooltips rather than a clear summary banner, and the `I plan to wait in the lobby during service` checkbox is `16x16` px.

---

## 3. After-Hours Night-Drop Kiosk (`/kiosk/genuine-motors`)

Screenshots:
- [bob-kiosk-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-kiosk-phone.png)
- [bob-kiosk-walkaround.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-kiosk-walkaround.png)
- [bob-kiosk-receipt.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-kiosk-receipt.png)

### What Works Well
- **Accepts messy phone input:** Typing `(415) 555-2211` succeeded cleanly without validation errors.
- **16px input text & 48px-tall fields** prevent iOS zoom on all primary inputs.
- **Clear pre-authorization toggles:** `$0 (Inspect & Call First)`, `$185 Standard Diag`, `$250 Electrical / Check Engine`, and `Custom Limit` dynamically update the legal checkbox text (`up to $0.00` vs `up to $185.00`), and `Custom Limit` reveals a dollar input.
- **Crystal-clear key-tag receipt:** After submitting, `ASSIGNED KEY-TAG CODE: KD-D5D15` is large, bold, and instructs Bob to write it on his key envelope before dropping it in the night box.

### Issues Found (Bob's Perspective at 6:30 PM in a Dark Parking Lot)
1. **[CRITICAL] Primary submit button text clips off both sides on mobile:**
   - `"Complete After-Hours Drop-Off & Get Key-Tag Code"` has `white-space: nowrap` and overflows its container (`scrollWidth: 363px` inside `clientWidth: 330px` at `390px` viewport; `340px` inside `284px` at `344px` viewport). On screen ([bob-kiosk-phone.png](file:///Users/zacharyzell/.gemini/antigravity/brain/b11d0854-bc49-4d99-be52-08dfe7db7d4c/screenshots/usability-v124/bob-kiosk-phone.png)), the start and end of the label are visibly cut off (`"mplete After-Hours Drop-Off & Get Key-Tag Co"`).
2. **[HIGH] `Walkaround Photo Links (0/6)` asks for raw URLs instead of camera upload:**
   - Standing next to his car at 6:30 PM, Bob sees a placeholder asking for **`https://... or /api/...`** to attach walkaround photos. There is no `<input type="file" accept="image/*" capture="environment">` / `"Take Photo"` button — completely unusable for a customer on a phone.
3. **[HIGH] 17 form inputs + `16x16` authorization checkbox for cold hands:**
   - Requiring Bob to scroll past 2,921 px and navigate 8 separate vehicle inputs (`Year`, `Make *`, `Model *`, `Color`, `License Plate`, `Plate State`, `VIN`, `Current Odometer`), 2 textareas, 2 URL inputs, `Key Drop Locker / Slot`, a **16x16 px** authorization checkbox, and a signature canvas is exhausting outside at night compared to a 5-field quick drop-off.
4. **[MEDIUM] Wrong header, truncated 24-hour shop hours, and raw phone number:**
   - Header still says **`Digital Estimate & Inspection`**.
   - Shop hours render as `mon: 08:00-17:00 • tue: 08:00-17:00 • wed: 08:00-17:00 • thu: 08:00-17:00` — lowercase, military time, and **Friday/Saturday/Sunday hours are missing**, right when someone dropping off at 6:30 PM needs to know tomorrow's opening time.
   - Shop phone renders as `+14153820368` on both the kiosk form and the final receipt.
   - `NIGHT-DROP QUEUE: 2 Waiting` is confusing at night (Bob may think 2 customers are physically waiting in line) and `Pre-Authorized Diag Limit` uses `"Diag"` shorthand; receipt also omits the entered locker/slot and lacks a `"Text/Email me a copy"` button.

---

## Top 5 Prioritized Fixes for Bob

1. **Fix `/kiosk` submit button text wrapping** (`whitespace-normal` / shorter copy like `"Complete Drop-Off & Get Key Code"`) so it never clips on `390px` or `344px` phones.
2. **Replace `Walkaround Photo Links` URL inputs on `/kiosk`** with native mobile camera/photo upload (`<input type="file" accept="image/*" capture="environment">`), and collapse optional vehicle fields (`VIN`, `Color`, `Plate State`, `Odometer`) behind an optional toggle for cold-weather speed.
3. **Resolve `/approve` DVI contradictions & add plain-English translations + real photos:** Ensure tire/brake diagram numbers match Inspection Report numbers, include actual technician photos, translate `P0420`/`P0171` and `16 CCR 3356` into plain language, and don't pre-select `$7,775` of identical generic jobs with `$0.00` tax.
4. **Bump `/book` `<input>` font sizes from `14px` to `16px`** (plus increase `16x16` checkboxes on `/book` and `/kiosk` to at least `22x22` inside full-row tap targets) to prevent iOS auto-zoom and cold-finger mis-taps.
5. **Fix shared header branding, phone formatting, and shop hours:** Show context-appropriate headers (`Book Service Online` / `After-Hours Key Drop`), format phone numbers as `(415) 382-0368`, and display full Mon–Sun 12-hour shop hours (`8:00 AM – 5:00 PM`).
