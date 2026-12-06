# OpenMechanic V1.29 (`v0.29.0` / `Z74`) Architectural & UX Plan: Multi-Persona Clarity, Concise Front & Meta Back-Office

> **Owner:** V1.29 Architect (`@v129-architect`)  
> **Target Release:** OpenMechanic V1.29 (`v0.29.0` — UI Milestone `Z74`)  
> **Primary Research Source:** [26-multi-persona-ux-visual-audit.md](file:///Users/zacharyzell/OpenMechanic/docs/research/26-multi-persona-ux-visual-audit.md)  
> **Key Baseline References:**
> - **Concise Front, Portal, Bay & Labels:** [page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/page.tsx), [AppTopBar.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/ui/AppTopBar.tsx), [IosInstallHint.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/mobile/IosInstallHint.tsx), [PortalHeaderBar.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/portal/PortalHeaderBar.tsx), [CustomerPortalClient.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/portal/CustomerPortalClient.tsx), [drivers/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/page.tsx), [diagnose/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/diagnose/page.tsx), [drivers/onboarding/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(drivers)/drivers/onboarding/page.tsx), [bay/layout.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/layout.tsx), [BayWorkbench.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/BayWorkbench.tsx), [DviBuilder.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/bay/DviBuilder.tsx), [bay/onboarding/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(bay)/bay/onboarding/page.tsx), [display-labels.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/display-labels.ts), [payroll-format.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/payroll-format.ts)
> - **Meta Back-Office & Counter:** [CounterShell.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/CounterShell.tsx), [closeout/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/closeout/page.tsx), [reports/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/reports/page.tsx), [CdtfaSalesTaxCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/reports/CdtfaSalesTaxCard.tsx), [payroll/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/payroll/page.tsx), [TimecardGridTab.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/payroll/TimecardGridTab.tsx), [settings/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/settings/page.tsx), [counter/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/page.tsx), [OnboardingBanner.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/OnboardingBanner.tsx), [TeamAccessSection.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/team/TeamAccessSection.tsx), [QboSyncPanel.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/QboSyncPanel.tsx), [QboSettingsCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/QboSettingsCard.tsx), [MobileAccessSettingsCard.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/MobileAccessSettingsCard.tsx), [GoLiveHubClient.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/golive/GoLiveHubClient.tsx)
> - **Existing E2E Suites Preserved:** `tests/e2e/stage6-v14.spec.ts`, `stage7-v15.spec.ts`, `stage8-v16.spec.ts`, `stage11-v19.spec.ts`, `stage13-v111.spec.ts`, `stage14-v112.spec.ts`, `stage15-v113.spec.ts`, `stage20-v118.spec.ts`, `stage25-v123.spec.ts`, `stage27-v125.spec.ts`, `stage28-v126.spec.ts`, `stage29-v127.spec.ts`, `stage30-v128.spec.ts`

---

## 1. Executive Summary & Architectural Goals

OpenMechanic V1.29 (`v0.29.0` / `Z74`) transforms the entire web experience across all 4 shop personas—**Boomer Shop Owner**, **Service Advisors & Bay Techs**, **Customer / Driver**, and **Meta Back-Office Owner / Bookkeeper**—without altering database schemas, contract enums, or existing E2E invariants:

1. **Concise Front (`/`, `AppTopBar`, `/?mode=driver`, `/drivers`, `/bay`):**
   - Calm above-the-fold framing on mobile (`344px`, `390px`) and desktop (`1440px`), moving iOS install guidance below the primary Sign-In card on `/` so Sign-In is immediately reachable without scrolling.
   - Zero redundant `Sign In` button in `AppTopBar` on `/` when logged out.
   - Zero dead-end HTTP 401 cards when logged out: replace active staff `/counter/*` route links on `/` with a calm **3-Role Shop Overview + Customer Quick Access + Install Guide**, and gate `CounterShell` cleanly when `!session` so navigating to any `/counter/*` URL while signed out never fires unauthenticated API storms.
   - **Role-Aware Launchpad** when signed in on `/`: `OWNER` / `MANAGER` / `BOOKKEEPER` see 1-click tiles straight to `Daily Closeout`, `Monthly Sales Tax`, `Weekly Payroll`, `Money & Profit`, `Team & Permissions`, and `Cars in Shop`; `SERVICE_ADVISOR` / `PARTS_MANAGER` see front-desk tiles; `TECH` sees Bay + Pay + Repair Info tiles.
   - Crystal-clear Driver Mode (`/?mode=driver`, `/drivers`, `/approve/[token]`, `/invite/[token]`) with fixed `PortalHeaderBar` title on `/invite/[token]` (`Staff Account Setup`) and zero shop/DB jargon.
   - Fix P0 horizontal clipping on `/bay` (`BayWorkbench.tsx`) at `344px`, `390px`, and `720px`, and compress stacked bars on `344px` so the first RO card stays visible.
2. **Meta Back-Office (`CounterShell`, `BackOfficeNavStrip`, `closeout`, `reports`, `payroll`, `settings`):**
   - Grouped sidebar (`FRONT DESK` vs `BOOKS & OFFICE`) inside `CounterShell` strictly preserving `primaryLinks.length <= 10` and `scrollHeight <= clientHeight + 2` at `1280×800`.
   - Clearer `Simple | Pro` mode messaging + signed-in human role label (`Shop Owner`, `Bookkeeper`, `Service Advisor`, etc.) in `CounterShell`.
   - New shared `BackOfficeNavStrip.tsx` across `closeout`, `reports`, `payroll`, and `settings` linking the 5 core back-office workflows (`Daily Closeout`, `Monthly Sales Tax`, `Weekly Payroll`, `Money & Profit`, `Team & Permissions`).
   - `reports/page.tsx` section filter tabs (`All Reports` default so existing E2E specs see every section immediately, plus `Monthly Sales Tax`, `Sales & Profit`, `Unpaid Invoices`, `Team Hours & Pay`, `QuickBooks Sync`) and `?section=sales-tax` deep-link support straight to `CdtfaSalesTaxCard` above the fold.
   - `closeout/page.tsx` plain-English 3-step guide + inline clickable RO inspection drawer/panel + responsive mobile audit cards + `ACH` / `Extended Warranty` tender label fixes (`TENDER_TYPE_LABELS`).
   - Complete plain-English developer-jargon scrub across Counter, Bay, Drivers, and Customer Portal pages (zero `BigInt`, `Idempotent`, `SSRF`, `mutex`, `428-gated`, `UNSAFE_SVG_CONTENT`, `Canonical OpenMechanic CSV`, `Ach`, `Warranty Esc`, or snake_case disclaimer leaks).

---

## 2. File-by-File UI/UX Architecture Across All 4 Personas

### 2.1 Concise Front & Customer / Bay Surfaces (`design-system-owner`)

#### A. `apps/web/src/components/ui/AppTopBar.tsx`
- **Omit redundant Sign-In button on `/`:** On lines `223–238`, only render the desktop `<Link href="/">Sign In</Link>` button when `!user && activeSurface !== 'home'`. On `/`, `/` already is the Sign-In surface, leaving the topbar uncluttered with brand + `ThemeToggle` (+ `rightSlot` if provided).
- **Preserve:** `hideModuleNavWhenLoggedOut = true`, `safe-pt`, `safe-px`, `safe-pb`, `bg-white` backing on shop logos (`#L145`), and `NAV_ITEMS` when `user` is signed in.

#### B. `apps/web/src/components/mobile/IosInstallHint.tsx`
- Add an optional `compact?: boolean` prop (or tighter `p-3` layout on mobile) and ensure copy uses plain English (`"Open as a full-screen shop app on your iPhone or iPad"` without developer acronyms). Preserve `data-testid="ios-install-hint"`, `ios-install-hint-guide-btn`, and `ios-install-hint-dismiss`.

#### C. `apps/web/src/app/page.tsx`
1. **Calm Above-the-Fold Hero (`L367–428`):**
   - Trim hero badges from 3 to 1–2 concise badges: `{displayShopName ?? 'OpenMechanic'}` + `{isDriverMode ? 'No Account Needed' : 'Works Offline in the Bay'}`. Remove `Offline-Ready PWA` (`#L381`).
   - Simplify hero subtitle (`#L393–397`):
     - Staff mode: `"Estimates, digital inspections, parts ordering, fleet billing, and text-message customer approvals—all in one place."`
     - Driver mode: `"Find trusted local mechanics, run a free symptom & price check, book online, or approve an estimate sent by your shop."`
   - Keep `data-testid="book-service-online-cta"` and `data-testid="setup-shop-cta"` intact.
   - **Move `<IosInstallHint />` (`#L368`) below the primary Entry Card / Grid** (or at the top of the right column on desktop / below the Sign-In card on mobile using flex `order-2 lg:order-1`) so at `390×844` on iOS Safari the `Shop Staff | Customer / Driver` switch and `Sign In` card render immediately above the fold (`< 240px` from top).
2. **No Dead-End 401 Cards When Logged Out (`!session && !isDriverMode`, `#L1085–1326`):**
   - Replace the 8 active `<Link href="/counter...">` / `<Link href="/bay">` cards when `!session` with:
     - **3-Role Shop Overview** (informational cards, zero links to protected `/counter*` endpoints that trigger 401s):
       1. `Service Counter & Advisors` — `"Fast VIN check-in, clear Good / Better / Best estimates, parts ordering, and text-message approvals."`
       2. `Bay Technicians & Inspections` — `"Glove-ready tablet checklists, inspection photos, and 1-tap job timers that save even offline."`
       3. `Owner & Bookkeeper Office` — `"Daily credit card & cash closeout, monthly sales tax, weekly payroll, and QuickBooks exports."`
       - Each card includes a subtle cue `"Sign in on the left to open"` (clicking can smoothly focus `#staff-email-input` or `login-method-email` instead of navigating to a 401 route!).
     - **Customer Quick Access Card (`data-testid="driver-app-card"`):** Preserve `data-testid="driver-app-cta"` (`Explore Shops & Book`) and `/drivers/diagnose` (`Virtual Pre-Diagnosis`), with plain-English copy (`Customer Website & Online Booking`, `No Account Needed`).
     - **Install Guide Card (`data-testid="open-install-guide-btn"`):** Preserve `Install on iPhone or Android` modal trigger (`stage30-v128.spec.ts`) and clean `"Install as Shop App"` copy (removing `PWA`).
   - Also clean `#L956`: `"First Time? Set Up Your Shop"` (remove `(/setup)` raw path).
3. **Role-Aware Launchpad When Signed In (`session && !isDriverMode`):**
   - Left session card (`#L681–750`): display `session.activeShop.shop_name`, `{session.user.full_name} · ${formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, session.activeShop.role_code)}`, location switcher (if `shops.length > 1`), primary CTA `"Open Counter"` (or `"Open Bay Workbench"` for `TECH`), `"Open Shop Bay"` (`/bay`), and `"Sign Out"`.
   - Right column becomes `data-testid="z74-role-launchpad"`, rendering role-tailored 1-click tiles:
     - **`OWNER` / `MANAGER` / `BOOKKEEPER` (6 primary back-office + floor tiles):**
       1. `Daily Closeout` -> `/counter/closeout` (`data-testid="launchpad-tile-closeout"`) — `"Match card, check & cash totals and export QuickBooks deposits."`
       2. `Monthly Sales Tax` -> `/counter/reports?section=sales-tax` (`data-testid="launchpad-tile-sales-tax"`) — `"CA CDTFA-401-A taxable parts, labor & reseller summary."`
       3. `Weekly Payroll` -> `/counter/payroll` (`data-testid="launchpad-tile-payroll"`) — `"Mon–Fri timecards, PTO milestones, pay stubs & ADP export."`
       4. `Money & Profit` -> `/counter/reports` (`data-testid="launchpad-tile-reports"`) — `"Invoiced revenue, unpaid invoices (A/R), and team efficiency."`
       5. `Team & Permissions` -> `/counter/settings?tab=team` (`data-testid="launchpad-tile-team"`) — `"Staff logins, Bay PINs, invites & 16 role permissions."`
       6. `Cars in Shop` -> `/counter` (`data-testid="launchpad-tile-counter"`) — `"Live repair board, check-in, and customer estimates."`
     - **`SERVICE_ADVISOR` / `PARTS_MANAGER` (6 front-desk tiles):**
       1. `Cars in Shop` -> `/counter`
       2. `New Vehicle Check-In` -> `/counter/intake`
       3. `Appointments` -> `/counter/schedule`
       4. `Parts & Cores` -> `/counter/parts`
       5. `SMS Inbox` -> `/counter/inbox`
       6. `Customers & Fleet` -> `/counter/customers`
     - **`TECH` (3 bay tiles):**
       1. `Bay Workbench` -> `/bay`
       2. `My Pay & Stubs` -> `/counter/payroll`
       3. `Repair Info` -> `/counter/repair-info`
4. **Crystal-Clear Driver Mode (`isDriverMode`, `#L496–588` & `#L1027–1083`):**
   - Preserve `driver-mode-directory-btn`, `driver-mode-diagnose-btn`, `driver-mode-book-btn`, `driver-mode-token-input`, `driver-mode-token-submit`, and strict isolation (`demo-*-login`, `setup-wizard-banner`, `driver-app-card`, `Open Counter`, `Open Bay PWA`, `Service Counter` remain absent in DOM for `stage13-v111`).
   - Update approval-code label (`#L558`) to `"Have an Estimate Link or Code from Your Shop?"` and placeholder (`#L560`) to `"Paste the link or code your shop texted you"` (removing `/approve/...` raw path).

#### D. `apps/web/src/components/portal/PortalHeaderBar.tsx` & `CustomerPortalClient.tsx`
- **`PortalHeaderBar.tsx` (`#L7–12`):**
  ```ts
  export function getPortalHeaderTitle(pathname: string | null): string {
    if (!pathname) return 'Digital Estimate & Inspection';
    if (pathname.startsWith('/invite')) return 'Staff Account Setup';
    if (pathname.startsWith('/setup')) return 'Shop Setup';
    if (pathname.startsWith('/unsubscribe')) return 'Notification Preferences';
    if (pathname.startsWith('/book')) return 'Book Service Online';
    if (pathname.startsWith('/kiosk')) return 'After-Hours Key Drop';
    return 'Digital Estimate & Inspection';
  }
  ```
- **`CustomerPortalClient.tsx`:**
  - Add compact 1-line orientation strip below vehicle card: `"Step 1: Review inspection -> Step 2: Approve or decline each repair -> Step 3: Sign below"`.
  - Scrub `#L842` (`Freeze-frame telemetry` -> `"Engine readings when the code occurred"`), `#L1185` (`Refundable Core` -> add `"Refunded when your old part is returned"`), and `#L1412` (replace B2B pitch `"zero-lock-in shop payment links (Stripe, Square, Helcim, or counter terminal upon pickup)"` with `"Pay online when your shop texts you a payment link, or pay at the counter when you pick up your vehicle."`).

#### E. `apps/web/src/app/(drivers)/drivers/{page,diagnose/page,onboarding/page}.tsx`
- Scrub internal shop/pricing jargon:
  - `RO-verified ratings` -> `"Verified customer ratings"`
  - `booking a bay slot` -> `"booking an appointment"`
  - `Virtual Pre-Diagnosis & Ballpark` -> `"Free Symptom & Price Check"` (keep `data-testid="directory-diagnose-cta"` intact)
  - `built directly from shop pricing matrices and state tax rules — never wholesale cost leaks or automated hype` -> `"built directly from local shop labor and parts rates plus state tax rules."`
  - `Decode your 17-character VIN` / `NHTSA recalls` -> `"Enter your VIN or vehicle info"` / `"Check safety recalls"`.

#### F. `/bay` (`layout.tsx`, `BayWorkbench.tsx`, `DviBuilder.tsx`, `bay/onboarding/page.tsx`)
- **`BayWorkbench.tsx` (`#L470–862`, P0 Mobile/Tablet Clipping Fix):**
  - Replace the single un-wrapped `overflow-x-auto` action row (`#L740–836`) with a **2-tier responsive layout**:
    1. **Full-width primary segmented pair** (`grid grid-cols-2 sm:inline-flex gap-2`): `My Bay Queue ({queue.length})` and `Timecard & Flags` (`>= 44px` tall).
    2. **Responsive wrapped utility strip** (`flex flex-wrap gap-2`): `Scan VIN` (`bay-scan-vin-btn`), `Switch Tech (PIN)` (`bay-switch-tech-btn`), `My Pay Stubs` (`bay-my-stubs-btn`), `Time Off` (`bay-time-off-btn`), `Password & PIN` (`bay-password-pin-btn`), `Bay Guide` (`bay-onboarding-launcher`), and `Refresh` — using `flex-wrap` (and compact horizontal padding `px-3 text-xs sm:text-sm min-h-[44px]`) so **zero buttons clip off-screen at `344px`, `390px`, or `720px`** while keeping all 7 existing `data-testid`s immediately visible and clickable!
  - **Compress `344px` stacked header height (`#L470–587`):** Place `Bay Workbench` title + `{queue.length} Assigned ROs` inline with a compact `BayOnboardingBanner` toggle (auto-collapsed to 1 slim bar when queue has items) and tighten padding (`py-1.5 gap-2`) so the first vehicle card sits visibly higher in `344×740`.
- **`DviBuilder.tsx` (`#L1066`):** `"Inspection Photos & Video (Offline-Ready Outbox)"` -> `"Inspection Photos & Video (Saves Automatically Offline)"`.
- **`bay/layout.tsx` (`#L86`):** `"Loading Shop Bay PWA..."` -> `"Loading Shop Bay..."`.
- **`bay/onboarding/page.tsx` (`#L462–490`):** Remove `Job Timer Mutex`, `mutex-enforced`, and stale `Switch Timer Here`; use `"One Active Job at a Time"` and `"Tap Start Job or Switch Job in your Bay Queue—the previous job timer pauses automatically."`

#### G. `apps/web/src/lib/display-labels.ts` & `payroll-format.ts`
- **`display-labels.ts` (`TENDER_TYPE_LABELS`, `#L133–139`):**
  ```ts
  export const TENDER_TYPE_LABELS = {
    CARD: 'Credit Card',
    CHECK: 'Check',
    CASH: 'Cash',
    ACH: 'ACH / Bank Transfer',
    FLEET_ON_ACCOUNT: 'On Account / Fleet',
    EXTERNAL_TERMINAL: 'Credit Card (Terminal)',
    WARRANTY_ESC: 'Extended Warranty',
    WARRANTY_SPLIT: 'Warranty Split',
  } as const satisfies Readonly<Record<string, string>>;
  ```
  - Fixes **`Ach`** -> **`ACH / Bank Transfer`** and **`Warranty Esc`** -> **`Extended Warranty`** in `closeout/page.tsx` and `MakeDepositsPrintSheet.tsx`!
  - Add pure helper `formatShopTimezoneLabel(tz: string | null | undefined): string` converting `America/Los_Angeles` -> `Pacific Time`, `America/Denver` -> `Mountain Time`, `America/Chicago` -> `Central Time`, `America/New_York` -> `Eastern Time` (falling back to `Intl.DateTimeFormat` short/long name).
- **`payroll-format.ts`:**
  - Rename `OPENMECHANIC` option label (`#L128`) from `'Canonical OpenMechanic CSV'` to `'Full Payroll Spreadsheet (.csv)'`, and refine `'ADP RUN CSV'` (`#L126`) to `'ADP RUN Standard (.csv)'` so it is clearly distinct from `'ADP RUN + PTO (.csv)'`.
  - Add pure client helper `sanitizePayrollDisclaimer(raw: string | null | undefined): string` that replaces legacy API snake_case terms (`flagged_hours`, `clocked_minutes`, `non_productive_minutes`, `billed_hours`, `productive_minutes`, `rest_break_minutes`, `unpaid_meal_minutes`) with plain English or falls back to `PAYROLL_STATUTORY_DISCLAIMER_TEXT`.
- **`SelfServiceStubsPanel.tsx`:** Pass `res.payroll_disclaimer` through `sanitizePayrollDisclaimer(...)`.

---

### 2.2 Meta Back-Office & Counter Surfaces (`counter-ui-builder`)

#### A. `apps/web/src/components/counter/CounterShell.tsx`
1. **Logged-Out Auth Gate (Eliminates 401 Storms, `#L1122–1156`):**
   - When `!authChecked`: render a clean centered loading card (`Checking shop session...`) instead of mounting child pages prematurely and firing unauthenticated requests.
   - When `authChecked && !session`: render a clean centered **Sign In Required** gate (`data-testid="counter-auth-required"`, matching `bay/layout.tsx`) with a 1-click primary `"Sign In to Shop"` button linking to `/?mode=staff` and secondary `"Customer / Driver Portal"` link (`/?mode=driver`). Child `/counter/*` pages are **not** mounted while `!session`, eliminating all 11× 401s on `/counter/reports` and 5× 401s on `/counter/settings`.
2. **Grouped Sidebar (`FRONT DESK` vs `BOOKS & OFFICE`) Preserving `primaryLinks.length <= 10` (`#L476–560`, `#L738–786`):**
   - Keep `primaryLinks` strictly `<= 10` items total for every role (and keep all existing `data-testid`s: `nav-inbox`, `nav-payroll`, `nav-closeout`, `nav-enterprise`):
     - **Group 1 — `FRONT DESK` (5 items):**
       1. `Cars in Shop` (`/counter`)
       2. `Appointments` (`/counter/schedule`)
       3. `Customers & Fleet` (`/counter/customers`)
       4. `Parts & Cores` (`/counter/parts`)
       5. `SMS Inbox` (`/counter/inbox`, `data-testid="nav-inbox"`)
     - **Group 2 — `BOOKS & OFFICE` (up to 5 items for `OWNER`):**
       6. `Daily Closeout` (`/counter/closeout`, `data-testid="nav-closeout"`, shown when `canSeeCloseoutNav`)
       7. `Weekly Payroll` (`/counter/payroll`, `data-testid="nav-payroll"`)
       8. `Money & Sales Tax` (`/counter/reports`, active on `/counter/reports`)
       9. `Multi-Location` (`/counter/enterprise`, `data-testid="nav-enterprise"`, shown when `canSeeEnterpriseNav`)
       10. `Shop Settings` (`/counter/settings`)
   - **Critical E2E DOM Structure Rule:** Render both `FRONT DESK` and `BOOKS & OFFICE` sections inside the single `aside nav > div:first-child` wrapper (`<div className="flex flex-col gap-1.5">`) with compact section headers (`FRONT DESK` / `BOOKS & OFFICE`, `text-[10px] font-bold uppercase tracking-wider px-2.5 pt-1 text-[var(--text-muted)]`, hidden when `isCollapsed`). Compact item height `min-h-[32px]` ensures:
     - `document.querySelectorAll('aside nav > div:first-child a').length <= 10` (`10` max for Owner)
     - `nav.scrollHeight <= nav.clientHeight + 2` at `1280×800`!
   - Also place a `"Monthly Sales Tax"` item inside `More Shop Tools` (`/counter/reports?section=sales-tax`, `data-testid="nav-sales-tax"`) so Pro mode and expanded tools expose an additional direct jump, while `BackOfficeNavStrip` and the `/` Launchpad make it 1-click from every back-office view.
3. **Clearer `Simple | Pro` Mode Messaging + Signed-In Human Role Label (`#L1022–1109`, `#L1159–1198`):**
   - Next to `session.user.full_name` in `counter-topbar` (`#L1085`), display a compact role badge:
     `{formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, session.activeShop.role_code)}` (`data-testid="counter-topbar-role-badge"`).
   - Add clear `title` and `aria-label` descriptions on `ui-mode-simple` (`"Simple Mode: Plain-English everyday view"`) and `ui-mode-pro` (`"Pro Mode: Shows keyboard shortcuts, all shop tools & profit details"`).
   - Update footer (`#L1190–1192`) to `"Simple Mode · Everyday plain-English view (switch to Pro for keyboard shortcuts & extra tools)"`.

#### B. `apps/web/src/components/counter/BackOfficeNavStrip.tsx` (NEW)
- Reusable client component rendered at the top of:
  - `/counter/closeout`
  - `/counter/reports`
  - `/counter/payroll`
  - `/counter/settings`
- Displays 5 clean, `>= 36px` touch-friendly pills (`flex-wrap`, `no-print`, `data-testid="z74-back-office-nav"`):
  1. `Daily Closeout` -> `/counter/closeout` (`data-testid="bo-nav-closeout"`, hidden if user lacks closeout role)
  2. `Monthly Sales Tax` -> `/counter/reports?section=sales-tax` (`data-testid="bo-nav-sales-tax"`)
  3. `Weekly Payroll` -> `/counter/payroll` (`data-testid="bo-nav-payroll"`)
  4. `Money & Profit` -> `/counter/reports` (`data-testid="bo-nav-reports"`)
  5. `Team & Settings` -> `/counter/settings?tab=team` (`data-testid="bo-nav-settings"`)
- Active pill detection accepts `activeItem: 'closeout' | 'sales-tax' | 'payroll' | 'reports' | 'settings'`.

#### C. `apps/web/src/app/(counter)/counter/reports/page.tsx` & `CdtfaSalesTaxCard.tsx`
1. **Wrap inner content in `<Suspense>`** to read `useSearchParams().get('section')` safely without Next.js static-prerender bailout errors.
2. **Section Filter Tabs (`data-testid="z74-reports-section-tabs"`):**
   - Tabs:
     - `all`: `All Reports` *(DEFAULT when `?section` is absent — guarantees 100% backward compatibility with `stage27-v125` and `stage28-v126`!)*
     - `sales-tax`: `Monthly Sales Tax` (`data-testid="reports-tab-sales-tax"`)
     - `financials`: `Sales & Profit` (`data-testid="reports-tab-financials"`)
     - `ar`: `Unpaid Invoices` (`data-testid="reports-tab-ar"`)
     - `team`: `Team Hours & Pay` (`data-testid="reports-tab-team"`)
     - `quickbooks`: `QuickBooks Sync` (`data-testid="reports-tab-quickbooks"`)
   - Selecting `?section=sales-tax` (on load or via tab click) sets `activeSection = 'sales-tax'` and renders `CdtfaSalesTaxCard` **at the very top** right below `<BackOfficeNavStrip />` and header—zero scrolling required!
   - Preserve `id="sales-tax"` on `CdtfaSalesTaxCard` wrapper.
3. **Plain-English Scrub & `stage27` Compatibility:**
   - Keep `Who Owes Me Money` heading on `z70-who-owes-card` (`stage27-v125.spec.ts:554`).
   - Change `Open Estimates / WIP on Floor` (`#L466`) -> `Open Estimates / Work on Floor`; `ARO` (`#L972`) -> `Avg Ticket`; `ELR` (`#L1066`) -> `Eff. Rate ($/hr)`; update closeout header link (`#L376`) to `Daily Closeout & Deposits →`.
   - Pass `payrollDisclaimer` through `sanitizePayrollDisclaimer(...)`.

#### D. `apps/web/src/app/(counter)/counter/closeout/page.tsx`
1. **Fix Logged-Out RBAC Guard (`#L220`):**
   ```ts
   if (authChecked && !canAccessCloseout) { ... }
   ```
   (Plus `CounterShell` already blocks `!session`, ensuring no 401s or empty header leak.)
2. **Mount `<BackOfficeNavStrip activeItem="closeout" />`** at the top (`no-print`).
3. **Plain-English 3-Step Daily Closeout Guide (`data-testid="z74-closeout-guide"`):**
   - Clean, dismissible/collapsible 3-step strip:
     - **Step 1 — Match Totals:** Compare Credit Card Batch, Checks, and Cash cards against your card terminal and cash drawer.
     - **Step 2 — Check Today's ROs:** Click any **RO #** or **Inspect** to verify charges, then click **Verify OK** or **Flag for Owner**.
     - **Step 3 — Export & Close Day:** Print the **1-Page Deposit Sheet**, download **QuickBooks Desktop (.iif)**, and click **Close Day**.
4. **Inline Clickable RO Inspection (`data-testid="z74-closeout-ro-inspector"`):**
   - Clicking an RO row's `"Inspect"` button (or expandable toggle) opens a clean inline detail panel / `ModalSheet` displaying Customer, Invoice #, Payment Tenders (using `TENDER_TYPE_LABELS` so `ACH` renders **`ACH / Bank Transfer`** and `WARRANTY_ESC` renders **`Extended Warranty`**), Parts, Parts Cost, Labor, Sublet, Shop Supplies, Hazmat, Sales Tax, Discounts, Audit Notes, and a direct `"Open Full Repair Order →"` link (`/counter/ro/${ro.ro_id}`).
5. **Responsive Mobile Audit Cards (`md:hidden`, `#L586–791`):**
   - Desktop table remains `hidden md:block` with existing `closeout-ro-row-*`, `closeout-verify-ro-*`, `closeout-flag-ro-*`, `closeout-resolve-ro-*` testIds.
   - Mobile (`< 768px`) renders stacked cards (`md:hidden`) using distinct `data-testid="mobile-closeout-ro-card-..."` / `mobile-closeout-verify-ro-...` so buttons never clip off-screen at `344px`/`390px` AND Playwright strict mode never sees duplicate `data-testid`s!
6. **Jargon Scrub:**
   - Replace `data.timezone` badge (`America/Los_Angeles`) with `formatShopTimezoneLabel(data.timezone)` (`Pacific Time`).
   - Header subtitle: `"Match daily settled Credit Card batches, Checks, and Cash against finalized invoices, review income categories, flag issues for the owner, and export QuickBooks Desktop deposits."` (`GL splits` removed).
   - `QBD GL Accounts` -> `QuickBooks Account Mapping` (`closeout-settings-btn` preserved).
   - `Download QBD Deposit (.iif)` -> `Export QuickBooks Desktop (.iif)` (`closeout-download-iif-btn` preserved).
   - Link at `#L375–378`: `href="/counter/reports?section=sales-tax"` labeled `Monthly Sales Tax →`.

#### E. `apps/web/src/app/(counter)/counter/payroll/page.tsx` & `TimecardGridTab.tsx`
1. **Fix Logged-Out RBAC Guard (`#L494`):** `if (authChecked && !canViewShopPayroll)` (matching `closeout/page.tsx`).
2. **Mount `<BackOfficeNavStrip activeItem="payroll" />`** at top.
3. **Resolve Duplicate ADP Button Confusion (`#L979–1003`):**
   - Primary button (`data-testid="payroll-export-adp-v126-btn"`): **`ADP RUN + PTO (.csv)`**
   - Provider options (`PAYROLL_EXPORT_PROVIDER_OPTIONS`): `Gusto (.csv)` (`payroll-export-gusto-btn`), `ADP RUN Standard (.csv)` (`payroll-export-adp-btn`), `QuickBooks Payroll (.csv)` (`payroll-export-qbo-btn`), `Full Payroll Spreadsheet (.csv)` (`payroll-export-openmechanic-btn`). Both `stage20-v118` and `stage28-v126` click paths remain visible and green without confusing identical labels!
4. **Humanize Enums & Abbreviations:**
   - Use `formatEnumDisplayLabel(ROLE_DISPLAY_LABELS, line.role_code)` in `payroll/page.tsx` (`#L1074`, `#L1248`) and `TimecardGridTab.tsx` (`#L306`).
   - Replace `NP {formatMinutesAsHoursBigInt(...)}` (`#L1107`) with `Shop Time {formatMinutesAsHoursBigInt(...)}`.
   - Format `Status: {activePeriod.status} ({activePeriod.cadence})` (`#L880`) cleanly (`Status: Locked · Weekly`).
   - Pass `disclaimer` through `sanitizePayrollDisclaimer(...)`.
5. **Responsive Mobile Payroll Line Cards (`md:hidden`):** Distinct `mobile-payroll-line-card-${line.user_id}` cards so `Adjust` / `Print Stub` are accessible without horizontal table scroll at `344px`/`390px` (zero duplicate testIds!).

#### F. `apps/web/src/app/(counter)/counter/settings/page.tsx`
1. **Mount `<BackOfficeNavStrip activeItem="settings" />`** at top.
2. **Clarify Tab Labels While Preserving ALL `settings-tab-*` TestIds (`#L1137–1162`):**
   - `settings-tab-profile`: `Shop Profile & Hours`
   - `settings-tab-tax_matrices`: `Tax & Pricing`
   - `settings-tab-canned_jobs`: `Standard Jobs (${cannedJobs.length})`
   - `settings-tab-team`: `Team & Permissions`
   - `settings-tab-integrations`: `Team Bios & Status` *(resolves `Team & Access` vs `Team & Adapters` collision while preserving `settings-tab-integrations` for `stage11`/`stage14`/`stage29`/`stage30`!)*
   - `settings-tab-byo_integrations`: `Connected Apps`
   - `settings-tab-backups`: `Backups (${backupSnapshots.length})`
   - `settings-tab-bay_qr`: `Mobile & Bay QR`
3. **Jargon Scrub Across Settings & Sub-Cards:**
   - Settings subtitle (`#L1061`): `"Set your shop info, state disclosures, tax rates, labor & parts pricing, standard jobs, team permissions, and backups."`
   - Provider specs (`#L110–292`): `From Phone (E.164)` -> `Shop SMS Phone (+1...)`, `SSRF-hardened custom HTTPS` -> `Verified Secure Web Address (HTTPS)`, `428-gated; zero cached redistribution` -> `Requires your own account`, `OAuth 2.0` / `BYO` -> `Your Own Account`.
   - Integrations tab (`#L1924–1928`): `BYO Env Key` -> `Server Key Needed`.
   - Backups tab (`#L2147, #L2285–2404`): fix `"restore encrypted-free shop backup bundles"` -> `"Shop Owner or Manager access is required to create, check, or test backup files."`; `"Zero database rows are mutated during Dry-Run Restore Check"` -> `"Test a backup file before importing. Nothing in your live shop data will be changed."`; collapse JSON paste textarea behind a `<details>` (`"Advanced: Paste Backup File Text"`).
   - `MobileAccessSettingsCard.tsx`: `"Local HTTP Mode"` -> `"Shop Wi-Fi Mode (Local)"`, `"Permanent HTTPS Active"` -> `"Secure Web Link Active"`, `"LAN Fallback"` -> `"Same-Wi-Fi Backup Link"`, `"Tip: Permanent HTTPS enables camera VIN/DVI capture..."` -> `"Tip: Your secure web link lets phones use the camera for VIN/inspection photos and stay signed in."`
   - `QboSyncPanel.tsx` & `QboSettingsCard.tsx`: replace `DISCONNECTED`/`HEALTHY`/`RECONNECT_REQUIRED` with `"Not Connected"`/`"Connected"`/`"Needs Reconnect"`; `COA` -> `"Account Mapping"`; remove `"HTTP 428 guard in LIVE mode"` and `"BYO keys"`; tuck `"Self-Hosted App Credentials"` into a clean `<details>` / toggle.
   - `TeamAccessSection.tsx`: format phone numbers with `formatUsPhoneDisplay(m.phone)` (`#L348`), change `capabilities` -> `permissions` (`#L364`).

#### G. Remaining Counter Pages Jargon Scrub (`counter-ui-builder`)
- `OnboardingBanner.tsx`: wrap action buttons (`w-full sm:w-auto flex-wrap`) so `Dismiss` never clips at `344px`; drop redundant `{ownerState.progress_pct}% READY` badge.
- `ro-types.ts`: lane labels `Inspecting`, `Waiting Approval`, `Waiting Parts`, `In Bay`.
- `counter/page.tsx`: keep `Open WIP on Floor:` text inside `z70-open-wip-card` for `stage27-v125.spec.ts:522` compatibility, adding `title="Open estimates and active repairs not yet invoiced"`.
- `intake/page.tsx`: `"VIN verification, instant vehicle lookup & safety recall check, and customer old-parts preference."`, `"Vehicle Details (Auto-Filled or Manual)"` (remove `ISO 3779`, `vPIC`).
- `ro/[id]/page.tsx`: `"This order was just updated on another screen—we loaded the latest version."` (remove `Optimistic lock conflict (409)`), `"Applies a shop special discount and tracks promotion results."` (remove `BigInt tax-scoped`).
- `CommandPalette.tsx`: `"Create a customer approval link and text message"` (remove `/approve/:token magic link`).
- `parts/page.tsx`: `"Create purchase orders, check in part deliveries (complete, partial, backordered, or damaged), and track core deposits & returns."`, `"PO #... created and sent (duplicate orders prevented)."` (remove `Idempotent`, `idempotently`, `decoupled per-unit`).
- `inbox/page.tsx`: `"Customer text messages with automatic STOP opt-out protection and quick phone texting fallback."` (remove `TCPA`, `SANDBOX`).
- `data-hub/page.tsx`: replace `17 U.S.C. § 102(b)` / `SSRF allowlisted` / `vin_specific_recall_verified: false` / `P50/P75` / `DUE_NOW` with `"Official NHTSA recall & bulletin feed"`, `"Model-year recalls only (verify exact VIN on NHTSA.gov before quoting)"`, `"Typical shop actuals"`, `"Due Now"`.
- `repair-info/page.tsx`: `"Upload a clean wiring diagram image (.svg); unsafe scripts or external links are automatically blocked."` (remove `422 UNSAFE_SVG_CONTENT blocks script, foreignObject, on*`).
- `GoLiveHubClient.tsx`: `"Launch Checklist & System Health"`, `"Backup Security Test"`, `"Test Import File (No Changes Saved)"`, `"Standard 17-Character VIN Check"`, `"Shop Records"`.
- `LoanersHubModals.tsx`: `"Live Return Charge Breakdown"` (remove `(BigInt)`).
- `EnterpriseHubClient.tsx`: keep `Stockroom & Open WIP` label for `stage25-v123.spec.ts:319` compatibility, and replace `ARO, GP%... atomic inter-shop stock transfers` (`#L255`) with `"Revenue, average ticket, gross profit, and instant inter-shop parts transfers."`

---

## 3. Backward-Compatibility Matrix for E2E & Contracts

### 3.1 Existing Selectors, Text Matchers & Behavioral Invariants

| Selector / Invariant | Origin Spec(s) | V1.29 Handling & Guarantee |
| :--- | :--- | :--- |
| `login-mode-toggle`, `login-mode-staff`, `login-mode-driver` | `stage13-v111` | **Unchanged** on `apps/web/src/app/page.tsx` (`/?mode=staff` default, `/?mode=driver` strict isolation: zero demo buttons, zero `Open Counter` / `Open Bay PWA` / `Service Counter` in driver DOM). |
| `driver-app-cta`, `driver-app-card`, `book-service-online-cta` | `stage6-v14`, `stage11-v19`, `stage13-v111` | **Preserved** on `/` (in Staff mode even when logged out) so all booking & Driver directory flows stay 1-click and green. |
| `open-install-guide-btn`, `mobile-install-guide-modal`, `ios-install-hint*` | `stage30-v128` | **Preserved** on `/` (and `IosInstallHint` remains visible when iOS non-standalone, simply positioned cleanly below the Sign-In card on mobile so Sign-In stays above fold). |
| `demo-advisor-login`, `demo-tech-login`, `demo-owner-login`, `Sign In` button (`exact: true`) | `stage13-v111`, `stage27-v125`–`stage30-v128` | **Preserved** on `/` when `demoEnabled` / logged out. `AppTopBar` omits duplicate topbar `Sign In` only on `/` (`activeSurface === 'home'`), leaving the card's primary `Sign In` button unique! |
| `ui-mode-toggle`, `ui-mode-simple`, `ui-mode-pro` | `stage8-v16`, `stage27-v125` | **Preserved** in `CounterShell` header with added descriptive titles and clearer footer explanation. |
| `settings-tab-profile`, `tax_matrices`, `canned_jobs`, `team`, `integrations`, `byo_integrations`, `backups`, `bay_qr` | `stage5`, `stage6`, `stage7`, `stage11`, `stage14`, `stage15`, `stage29`, `stage30` | **All 8 `data-testid="settings-tab-*"` tabs preserved** in `/counter/settings`; only visible tab labels are clarified (`Team & Permissions`, `Team Bios & Status`, `Connected Apps`). `z73-mobile-access-card` stays outside `<form>` on `profile` tab. |
| `primaryLinks.length <= 10` & `scrollHeight <= clientHeight + 2` at `1280×800` | `stage27-v125`, `stage28-v126`, `stage29-v127`, `stage30-v128` | **Strictly enforced:** `CounterShell` keeps `primaryLinks.length <= 10` inside `aside nav > div:first-child`, grouped under `FRONT DESK` (5) and `BOOKS & OFFICE` (5), with `min-h-[32px]` so `scrollHeight <= clientHeight + 2`. `nav-inbox`, `nav-payroll`, `nav-closeout`, `nav-enterprise` remain directly visible in Simple mode. |
| `BOOKKEEPER` 403 / read-only parity | `stage20-v118`, `stage28-v126` | **Preserved:** `BOOKKEEPER` retains full `/counter/closeout`, `/counter/reports`, and `/counter/payroll` read/export access while write/approve/lock/void/settings remain 403/disabled; null `roleCode` when logged out is cleanly gated. |
| `TECH` guard (`counter-tech-forbidden`, hidden `nav-enterprise` / `nav-golive` / `nav-closeout`) | `stage25-v123`, `stage26-v124`, `stage28-v126` | **Preserved** in `CounterShell.tsx` + `TECH` launchpad on `/`. |
| `z70-open-wip-card` (`/Open WIP on Floor:\s*\$[0-9,.]+/`), `z70-who-owes-card` (`/Who Owes Me Money/i`), `z68-kpi-ribbon` (`/Stockroom & Open WIP/i`) | `stage25-v123`, `stage27-v125` | **Exact matched phrases preserved** in those 3 widgets while surrounding/tooltip copy is clarified. |
| `payroll-export-adp-btn`, `payroll-export-adp-v126-btn`, `payroll-export-gusto-btn`, `payroll-export-qbo-btn` | `stage20-v118`, `stage28-v126` | **All 4 buttons remain mounted and clickable** with clearer distinct labels (`ADP RUN + PTO (.csv)` vs `ADP RUN Standard (.csv)`). |
| `bay-my-stubs-btn`, `bay-time-off-btn`, `bay-password-pin-btn`, `bay-switch-tech-btn`, `bay-onboarding-launcher`, `bay-scan-vin-btn` | `stage15`, `stage19`, `stage20`, `stage27`, `stage28`, `stage29` | **All remain directly visible and clickable** via responsive `flex-wrap` layout (no hidden dropdowns, zero horizontal clipping at `344px`/`390px`/`720px`). |
| `closeout-ro-row-*`, `closeout-verify-ro-*`, `closeout-flag-ro-*`, `closeout-resolve-ro-*` | `stage28-v126` | Desktop table retains exact `data-testid`s (`hidden md:block`); mobile `md:hidden` cards use `mobile-closeout-*` prefix so Playwright strict mode never sees duplicates. |

### 3.2 Contracts, Database & Privacy Guardrails

1. **`'use client'` Contracts Rule (`ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`):** Any import from `@openmechanic/contracts` inside `'use client'` files MUST use **`import type`** only (zero runtime value imports from `@openmechanic/contracts`).
2. **Zero Database or Enum Diff (`0` diff lines):**
   - `packages/contracts/src/enums.ts` MUST remain at **0 diff lines**.
   - `packages/db/src/seed.ts` (`seedTwoShops()`) MUST remain at **0 diff lines**.
   - Zero SQL migrations (`packages/db/**` untouched) and zero API edits (`apps/api/**` untouched).
3. **`DEBRAND_CLEAN` & Privacy Rules:**
   - Zero prohibited legacy brand names, personal/real shop names, personal domains, Cloudflare Tunnel IDs/tokens, or real host LAN IPs anywhere in source, tests, or docs. Use generic names (`OpenMechanic`, `Shop A`, `https://shop.example.com`).

---

## 4. Disjoint Stage 2 File Ownership Split

Every modified/created file belongs to **one and only one** Stage 2 builder. **Zero overlap permitted.**

| Agent | Exclusive File Ownership | Forbidden Paths |
| :--- | :--- | :--- |
| **`design-system-owner`** | • `apps/web/src/lib/display-labels.ts`<br>• `apps/web/src/lib/payroll-format.ts`<br>• `apps/web/src/components/ui/AppTopBar.tsx`<br>• `apps/web/src/components/mobile/IosInstallHint.tsx`<br>• `apps/web/src/app/page.tsx`<br>• `apps/web/src/components/portal/PortalHeaderBar.tsx`<br>• `apps/web/src/components/portal/CustomerPortalClient.tsx`<br>• `apps/web/src/components/payroll/SelfServiceStubsPanel.tsx`<br>• `apps/web/src/app/(drivers)/drivers/page.tsx`<br>• `apps/web/src/app/(drivers)/drivers/diagnose/page.tsx`<br>• `apps/web/src/app/(drivers)/drivers/onboarding/page.tsx`<br>• `apps/web/src/app/(bay)/layout.tsx`<br>• `apps/web/src/components/bay/BayWorkbench.tsx`<br>• `apps/web/src/components/bay/DviBuilder.tsx`<br>• `apps/web/src/app/(bay)/bay/onboarding/page.tsx` | `apps/web/src/components/counter/**`, `apps/web/src/app/(counter)/**`, `apps/api/**`, `packages/**`, `tests/e2e/**` |
| **`counter-ui-builder`** | • `apps/web/src/components/counter/BackOfficeNavStrip.tsx` *(new)*<br>• `apps/web/src/components/counter/CounterShell.tsx`<br>• `apps/web/src/components/counter/OnboardingBanner.tsx`<br>• `apps/web/src/components/counter/ro-types.ts`<br>• `apps/web/src/components/counter/CommandPalette.tsx`<br>• `apps/web/src/components/counter/QboSyncPanel.tsx`<br>• `apps/web/src/components/counter/QboSettingsCard.tsx`<br>• `apps/web/src/components/counter/MobileAccessSettingsCard.tsx`<br>• `apps/web/src/components/counter/team/TeamAccessSection.tsx`<br>• `apps/web/src/components/counter/golive/GoLiveHubClient.tsx`<br>• `apps/web/src/components/counter/loaners/LoanersHubModals.tsx`<br>• `apps/web/src/components/counter/enterprise/EnterpriseHubClient.tsx`<br>• `apps/web/src/components/counter/payroll/TimecardGridTab.tsx`<br>• `apps/web/src/app/(counter)/counter/page.tsx`<br>• `apps/web/src/app/(counter)/counter/closeout/page.tsx`<br>• `apps/web/src/app/(counter)/counter/reports/page.tsx`<br>• `apps/web/src/app/(counter)/counter/payroll/page.tsx`<br>• `apps/web/src/app/(counter)/counter/settings/page.tsx`<br>• `apps/web/src/app/(counter)/counter/intake/page.tsx`<br>• `apps/web/src/app/(counter)/counter/ro/[id]/page.tsx`<br>• `apps/web/src/app/(counter)/counter/parts/page.tsx`<br>• `apps/web/src/app/(counter)/counter/inbox/page.tsx`<br>• `apps/web/src/app/(counter)/counter/data-hub/page.tsx`<br>• `apps/web/src/app/(counter)/counter/repair-info/page.tsx` | `apps/web/src/app/page.tsx`, `apps/web/src/components/ui/**`, `apps/web/src/components/mobile/**`, `apps/web/src/components/portal/**`, `apps/web/src/components/bay/**`, `apps/web/src/components/payroll/**`, `apps/web/src/app/(drivers)/**`, `apps/web/src/app/(bay)/**`, `apps/web/src/lib/**`, `apps/api/**`, `packages/**`, `tests/e2e/**` |

---

## 5. Stage 3 QA & Visual Verification Plan

### 5.1 Dedicated Playwright Suite: `tests/e2e/stage31-v129.spec.ts`

Create `tests/e2e/stage31-v129.spec.ts` (bootstrapping isolated PG17 + API + Web via `e2e-server.ts`) asserting:

1. **Logged-Out Concise Front & Zero-401 Guard:**
   - Attach response listener checking `res.status() === 401` across `/`, `/counter`, `/counter/closeout`, `/counter/reports`, `/counter/payroll`, `/counter/settings`: assert **0 HTTP 401 responses** on every route (`counter-auth-required` renders cleanly on `/counter*`; `/` shows 3-Role Overview + `driver-app-card` + `open-install-guide-btn` without dead-end `/counter*` links).
   - Verify `AppTopBar` on `/` omits redundant `Sign In` button (`header a[href="/"]` count `<= 1` brand link).
   - At `390×844` (emulated iOS Safari UA), verify `login-mode-toggle` sits above the fold (`boundingBox.y < 320`) and `IosInstallHint` renders cleanly below Sign-In.
2. **Signed-In Role-Aware Launchpad (`/`):**
   - `OWNER` & `BOOKKEEPER`: verify `z74-role-launchpad` renders all 6 tiles (`Daily Closeout`, `Monthly Sales Tax`, `Weekly Payroll`, `Money & Profit`, `Team & Permissions`, `Cars in Shop`); click `launchpad-tile-sales-tax` -> lands on `/counter/reports?section=sales-tax` with `z71-cdtfa-sales-tax` visible at top (`y < 360`).
   - `SERVICE_ADVISOR`: verify front-desk tiles (`Cars in Shop`, `Check In Car`, `Appointments`, `Parts & Cores`, `SMS Inbox`, `Customers & Fleet`).
   - `TECH`: verify Bay + Pay + Repair Info tiles.
3. **Driver Mode & Invite Header Fix:**
   - On `/?mode=driver` and `/drivers`, assert zero shop/DB jargon (`RO-verified`, `bay slot`, `pricing matrices`, `wholesale cost leaks`, `PWA`).
   - On `/invite/[token]` (from seeded/API staff invite), assert `portal-layout-title` reads **`Staff Account Setup`** (not `Digital Estimate & Inspection`).
4. **Meta Back-Office (`CounterShell`, `BackOfficeNavStrip`, `closeout`, `reports`, `payroll`, `settings`):**
   - `CounterShell` at `1280×800`: verify `FRONT DESK` and `BOOKS & OFFICE` group headings, `topLinkCount <= 10`, `scrollHeight <= clientHeight + 2`, `counter-topbar-role-badge` (`Shop Owner`), and `Simple | Pro` mode footer copy.
   - `BackOfficeNavStrip` (`z74-back-office-nav`): visible on `closeout`, `reports`, `payroll`, `settings`; test 1-click transitions across all 5 links.
   - `/counter/reports`: default `All Reports` tab shows all sections (`z70-closed-invoiced-revenue`, `z70-who-owes-card`, `z71-cdtfa-sales-tax`); clicking `reports-tab-sales-tax` isolates `z71-cdtfa-sales-tax`.
   - `/counter/closeout`: verify `z74-closeout-guide` 3-step guide, click RO inspector (`z74-closeout-ro-inspector`), verify `ACH / Bank Transfer` (`Ach` absent) and `Extended Warranty` (`Warranty Esc` absent), verify `BOOKKEEPER` parity and `TECH` `counter-tech-forbidden` guard.
   - `/counter/payroll`: verify `payroll-export-adp-v126-btn` (`ADP RUN + PTO (.csv)`), `Full Payroll Spreadsheet (.csv)`, humanized role badges (`Service Advisor`), `Shop Time`, and clean `payroll-226-disclaimer` (zero `flagged_hours` / `clocked_minutes`).
   - `/counter/settings`: verify clarified tab labels (`Team & Permissions`, `Team Bios & Status`, `Connected Apps`) with all 8 `settings-tab-*` testIds intact and formatted `(415) ...` phone numbers in `z72-team-roster-table`.
5. **Bay Clipping Fix, Jargon Scrub, Axe & Responsive Sweeps:**
   - On `/bay` at `344×740`, `390×844`, and `720×1024`: assert all Bay action buttons (`bay-my-stubs-btn`, `bay-time-off-btn`, `bay-password-pin-btn`, `bay-switch-tech-btn`, `bay-onboarding-launcher`, `bay-scan-vin-btn`) have `boundingBox.x >= 0`, `boundingBox.x + boundingBox.width <= viewportWidth`, and `height >= 44`.
   - Assert **zero developer jargon** (`BigInt`, `Idempotent`, `SSRF`, `mutex`, `428-gated`, `UNSAFE_SVG_CONTENT`, `Canonical OpenMechanic`, `GL splits`) across rendered `main` text on `/`, `/?mode=driver`, `/counter`, `/counter/closeout`, `/counter/reports`, `/counter/payroll`, `/counter/settings`, `/counter/parts`, `/counter/intake`, `/bay`.
   - Run full Axe (`daylight` + `underlift`), `0px` horizontal overflow across `1440 / 720 / 390 / 344`, and `>= 44px` mobile/touch target checks.

### 5.2 Mandatory Visual & 1:1 Close-Up Screenshots (`docs/screenshots/Z74-*.png`)

Stage 3 MUST capture and directly inspect (`read_file`) every screenshot below (and also run live iPhone Simulator verification over the permanent HTTPS origin or local test origin):

| # | Filename | Viewport & Theme | What It Verifies |
| :-: | :--- | :--- | :--- |
| 1 | `Z74-home-loggedout-1440.png` | `1440×900` Light | Concise Front hero, single topbar (no duplicate Sign-In), Sign-In card + 3-Role Shop Overview (zero 401 dead-ends) + Customer Quick Access + Install Guide |
| 2 | `Z74-home-loggedout-dark-1440.png` | `1440×900` Dark (`underlift`) | High-contrast Under-Lift parity on logged-out Concise Front |
| 3 | `Z74-home-ios-390.png` | `390×844` Light (iOS UA) | Calm above-the-fold framing: Sign-In card & mode switch immediately visible above fold, `IosInstallHint` cleanly below |
| 4 | `Z74-home-owner-launchpad-1440.png` | `1440×900` Light | Signed-in Owner/Bookkeeper 6-tile Role-Aware Launchpad (`Daily Closeout`, `Monthly Sales Tax`, `Weekly Payroll`, `Money & Profit`, `Team & Permissions`, `Cars in Shop`) |
| 5 | `Z74-launchpad-closeup.png` | 1:1 Element Crop | Crisp 1:1 close-up of `z74-role-launchpad` tiles, icons, typography & alignment |
| 6 | `Z74-counter-grouped-sidebar-1280.png` | `1280×800` Light | Grouped `FRONT DESK` vs `BOOKS & OFFICE` sidebar (`<= 10` links, zero scroll), role badge, `Simple | Pro` toggle & `OnboardingBanner` |
| 7 | `Z74-reports-sales-tax-1440.png` | `1440×900` Light | `/counter/reports?section=sales-tax`: `BackOfficeNavStrip` + section tabs + `CdtfaSalesTaxCard` surfaced immediately at top |
| 8 | `Z74-closeout-guide-ach-1440.png` | `1440×900` Light | `/counter/closeout`: `BackOfficeNavStrip`, 3-step plain-English guide, inline RO inspector, `ACH / Bank Transfer` (no `Ach`) & `Extended Warranty` (no `Warranty Esc`) |
| 9 | `Z74-closeout-mobile-390.png` | `390×844` Light | Mobile closeout card layout (`Verify OK` / `Flag for Owner` / `Inspect` visible with `0px` horizontal overflow) |
| 10 | `Z74-bay-toolbar-344.png` | `344×740` Light | `/bay` narrow mobile: wrapped Bay toolbar buttons (`0` off-screen clipping) + vehicle queue card visible |
| 11 | `Z74-bay-tablet-720.png` | `720×1024` Dark (`underlift`) | `/bay` tablet Under-Lift: wrapped action bar + shift/timer controls with `0` clipping |
| 12 | `Z74-ios-simulator-v129.png` | Live iPhone Simulator (`xcrun simctl`) | Live Safari / standalone capture verifying V1.29 Concise Front & Launchpad on real iOS Simulator viewport |

### 5.3 Full Stage 3 Regression Gate
- `pnpm typecheck` (`9/9`)
- `pnpm build` (`9/9`)
- `pnpm test` (`vitest`)
- `stage1`–`stage31` Playwright E2E suite (specifically verifying zero regressions in `stage13`, `stage20`, `stage25`, `stage27`, `stage28`, `stage29`, `stage30`, and `stage31-v129`)
- Static guardrails: `ALL_CLIENT_CONTRACTS_IMPORT_TYPE_ONLY_OK`, `enums.ts` 0 diff, `seed.ts` 0 diff, `DEBRAND_CLEAN`, `NO_SECRET_LITERALS`, and zero personal domains/tunnel tokens/LAN IPs.
