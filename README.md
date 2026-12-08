# OpenMechanic

An all-in-one, self-hostable and cloud-ready open-source **Shop Management System (SMS)**, **Bay Digital Vehicle Inspection (DVI) PWA**, **Customer Approval & Payment Portal**, and **Parts Procurement & Core-Return Ledger** for independent automotive repair shops.

> **Release V1.31 (`v0.31.0`) — Paper Time Card Photo Scanner & Digital Excel Timecard Workbench (`Z76`)** — Turns a snapped photo of a paper dot-matrix punch card into a side-by-side digital timesheet, `.xlsx`/`.csv` spreadsheet, and committed `Mon–Fri Timecard Grid` entries with zero new npm dependencies ([Section 31](docs/CROSS-PLATFORM.md#31-paper-time-card-photo-scanner--digital-excel-timecard-v0310); `9/9` typecheck + build, `11/11` workspace test tasks incl. `30` API files / `116` tests & `4` RLS files / `51` tests, `32/32` Playwright E2E specs = `83/83` tests): pairs deterministic integer-minute math in `packages/finance/src/timecard-calc.ts` (rounding `none`/`5m`/`6m`/`15m`, `ca_daily_8h` + `>12h` double-time vs `standard_weekly_40h`, CA § 512 meal-break warnings) with a 3-tier hybrid OCR pipeline in `apps/api/src/lib/timecard-ocr.ts` (optional Gemini Vision `GEMINI_API_KEY` -> macOS Apple Vision `execFile('/usr/bin/swift', ...)` / Tesseract fallback -> graceful editable manual workbench), zero-dependency OOXML `.xlsx` (styled formulas + cached numeric values) & formula-safe `.csv` exports (`apps/api/src/lib/timecard-xlsx.ts`), `POST /v1/payroll/timecard-scanner/{scan,export,commit}` (2-`SHIFT_CLOCK` + `MEAL_BREAK` segment storage, `409 PAYROLL_ENTRY_LOCKED` guard, `BOOKKEEPER` parity + `TECH`/`SERVICE_ADVISOR` `403`), and `TimecardScannerModal` with photo zoom/rotate on `/counter/payroll` — building on V1.30 Shop-Discretion Dispatch, V1.29 Multi-Persona UX Overhaul, V1.28 Zero-Config Mobile & HTTPS, V1.27 Team & Bay PIN, and V1.26 Bookkeeper Closeout & CDTFA Tax.

---

## Clean First-Run Setup vs. Demo Seed

- **Production Clean Install (`/setup`):** Run `bash scripts/setup-mac.sh --clean` (macOS) or `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1 -CleanInstall` (Windows) — or boot an empty Docker database — to skip demo seeding and launch the **First-Run Shop Setup Wizard** (`/setup`), creating your organization, shop, rates/tax, bays, and Owner account in 60 seconds (`ENABLE_DEMO_LOGIN=false`).
- **Interactive Demo Mode (`Shop A` CA BAR Demo):** Running `pnpm setup:mac` or `scripts\install-windows-app.ps1` without the clean flag seeds a realistic multi-role CA BAR shop (`Shop A`, `ARD-00294812`) alongside an isolated second tenant (**Hudson Valley Motors**, `NY_82`) to verify `FORCE ROW LEVEL SECURITY` isolation:
  - **100+ Realistic Repair Orders & Color-Coded Dispatch** spanning `INTAKE` -> `CLOSED` lanes with Shop Floor Summary Strip, `PARTS LATE` SLA alerts, drag-and-drop Kanban, 4-step guided RO builder, Objective Vehicle Quick-Specs (`0W-20`, torque, PSI, coolant, BCI battery), and Job-Bidding Intelligence.
  - **Local Parts Marketplace & Supplier Accountability** with 4 North Bay supplier branches, OEM-to-aftermarket interchange cross-referencing, idempotent Marketplace PO ordering, hotshot ETA tracking, and PO-verified supplier reviews.
  - **27-Point Safety & Electrical DVI + OBD-II DTCs** with tire/brake/battery matrix, scan-report DTC parser (`P0420`, `P0171`), offline IndexedDB media outbox, and live technician timeclock.
  - **Multi-Shop Owner Rollup, Fleet AR Statements & Portal** (`/counter/reports` org rollup + tax CSV + advisor leaderboard, `/counter/customers/[id]/statement` Net-30 aging + FIFO batch payments, `/approve/:token` Customer Portal with RO-verified reviews, `/book/<shop-slug>` public booking, and `/drivers` Customer Companion App).

**Demo Credentials (when `ENABLE_DEMO_LOGIN=true`):**
- **Owner (Multi-Shop):** `owner@multishop.local` / `demo1234`
- **Service Advisor (Counter):** `advisor@shopa.local` / `demo1234`
- **Technician (Bay DVI PWA):** `tech@shopa.local` / `demo1234`

---

## Screenshots

### Unified All-in-One Entry (`Shop Staff` vs. `Customer / Driver`)

| Shop Staff Sign-In & Demo Entry (`/?mode=staff`) | Isolated Customer / Driver Entry (`/?mode=driver`) |
| --- | --- |
| ![Unified Entry Staff Mode](docs/screenshots/full-home-staff-daylight.png) | ![Unified Entry Driver Mode](docs/screenshots/full-home-driver-daylight.png) |

### First-Run Setup Wizard & Color-Coded Service Counter Dispatch

| 3-Step First-Run Setup Wizard (`/setup`) | Color-Coded Dispatch + Parts ETA |
| --- | --- |
| ![First-Run Setup Wizard](docs/screenshots/full-setup-daylight.png) | ![Service Counter Daylight](docs/screenshots/full-counter-daylight.png) |

| Service Counter Under-Lift Dark Theme | Guided RO Builder & Vehicle Quick-Specs |
| --- | --- |
| ![Service Counter Under-Lift](docs/screenshots/full-counter-underlift.png) | ![Guided RO & Quick-Specs](docs/screenshots/full-ro-daylight.png) |

### Bay DVI, Local Parts Marketplace & Supplier Scorecards

| Bay DVI Workbench & Queue | Local Parts Marketplace & Cross-Ref Tiers |
| --- | --- |
| ![Bay DVI Daylight](docs/screenshots/full-bay-daylight.png) | ![Local Parts Marketplace](docs/screenshots/full-parts-daylight.png) |

| Supplier Accountability Scorecards & PO Reviews | Interactive Bay 1–4 Schedule |
| --- | --- |
| ![Supplier Scorecards](docs/screenshots/full-scorecards-daylight.png) | ![Shop Schedule Daylight](docs/screenshots/full-schedule-daylight.png) |

### Multi-Shop Reports, Fleet AR Statement, Customer Portal & BAR Print

| Multi-Shop Rollup, Tax CSV & Advisor Leaderboard | Printable Fleet AR Statement & FIFO Batch Pay |
| --- | --- |
| ![Multi-Shop & Owner Reports](docs/screenshots/full-reports-daylight.png) | ![Fleet AR Statement](docs/screenshots/full-statement-daylight.png) |

| Customer Approval Portal (Car Silhouette) | Statutory CA BAR Print Estimate |
| --- | --- |
| ![Customer Portal Daylight](docs/screenshots/full-portal-daylight.png) | ![CA BAR Print Estimate](docs/screenshots/Z10-PRINT-BAR.png) |

### Customer Companion App (`/drivers` PWA, Virtual Estimator & Verified Reviews)

| Driver Shop Directory (`/drivers`) | Virtual Pre-Diagnosis & Good/Better/Best Tiers |
| --- | --- |
| ![Driver Shop Directory](docs/screenshots/full-drivers-daylight.png) | ![Virtual Pre-Diagnosis](docs/screenshots/full-diagnose-daylight.png) |

| Shop Storefront & ASE Mechanic Picker | RO-Verified Visit Review (`/approve/:token`) |
| --- | --- |
| ![Shop Storefront & Booking](docs/screenshots/full-shop-storefront-daylight.png) | ![RO-Verified Visit Review](docs/screenshots/Z46-PORTAL-REVIEW.png) |

### Business Scheduler, Lifecycle Campaigns, Storefront Specials & TCPA Unsubscribe

| Business Scheduler & 7-Day Capacity (`/counter/scheduler`) | Specials, Retention & Campaigns Hub (`/counter/campaigns`) |
| --- | --- |
| ![Business Scheduler](docs/screenshots/full-scheduler-daylight.png) | ![Campaigns & Retention Hub](docs/screenshots/full-campaigns-daylight.png) |

| Current Shop Specials (`/drivers/[slug]`) | Zero-PII TCPA Unsubscribe (`/unsubscribe/[token]`) |
| --- | --- |
| ![Driver Storefront Specials](docs/screenshots/Z49-DRIVER-SPECIALS.png) | ![Public TCPA Unsubscribe](docs/screenshots/Z50-PUBLIC-UNSUBSCRIBE.png) |

### Automotive Data Hub & Official Wholesaler Punchout

| Automotive Data Hub, NHTSA TSBs & Labor Guide (`/counter/data-hub`) | Official Wholesaler Punchout & Core Pass-Through (`/counter/parts`) |
| --- | --- |
| ![Automotive Data Hub](docs/screenshots/full-datahub-daylight.png) | ![Wholesaler Punchout](docs/screenshots/full-punchout-daylight.png) |

### Stockroom Inventory, QBO/Terminal, 2-Way SMS Inbox & Thermal POS Print

| Stockroom Inventory, Cycle Counts & Tires/DOT (`/counter/inventory`) | Two-Way Customer SMS Inbox (`/counter/inbox`) |
| --- | --- |
| ![Stockroom Inventory & Tires](docs/screenshots/full-inventory-daylight.png) | ![Two-Way SMS Inbox](docs/screenshots/full-inbox-daylight.png) |

| Stripe Terminal Tap-to-Pay Drawer (`Z55`) | `2" × 2"` Oil Sticker & `80mm` Thermal POS Receipt (`Z56`) |
| --- | --- |
| ![Stripe Terminal Tap-to-Pay](docs/screenshots/Z55-STRIPE-TERMINAL.png) | ![2x2 Oil Service Sticker](docs/screenshots/Z56-OIL-STICKER-2X2.png) ![80mm Thermal POS Receipt](docs/screenshots/Z56-THERMAL-RECEIPT-80MM.png) |

### ALLDATA-Grade Repair Info Engine (`/counter/repair-info`)

| Interactive Wiring & Pinout Viewer (`Z57`) | Step-by-Step SOPs & Torque Specs (`Z58`) |
| --- | --- |
| ![Interactive Wiring Viewer](docs/screenshots/full-repair-info-wiring-daylight.png) | ![Procedures and Torque](docs/screenshots/full-repair-info-procedures-daylight.png) |

| Pass/Fail DTC Trees, Confirmed Fixes & Adapter Hydration (`Z59`) |
| --- |
| ![DTC Trees and Confirmed Fixes](docs/screenshots/full-repair-info-fixes-daylight.png) |

### 1-Click QuickBooks Online OAuth 2.0, COA Auto-Mapper & Live Sync (`Z60`)

| 1-Click QBO OAuth & 8-Slot COA Auto-Mapper (`/counter/settings`) | Live QBO Two-Way Accounting Sync Panel (`/counter/reports`) |
| --- | --- |
| ![QBO Settings and COA Mapper](docs/screenshots/Z60-QBO-SETTINGS-CARD.png) | ![QBO Live Two-Way Sync Panel](docs/screenshots/Z60-QBO-SYNC-PANEL.png) |

### 7-Step Guided Shop Onboarding Wizard (`/counter/onboarding`, `Z61`)

| Counter Onboarding Progress Banner (`Z61`) | 1-Click Parts Matrix & Canned Jobs Starter Pack (`Z61`) |
| --- | --- |
| ![Counter Onboarding Banner](docs/screenshots/Z61-ONBOARDING-BANNER.png) | ![1-Click Parts Matrix and Canned Jobs Starter Pack](docs/screenshots/Z61-ONBOARDING-STARTER-PACK.png) |

| 7-Step Guided Setup Wizard (`Daylight 1440px`) | 7-Step Guided Setup Wizard (`Under-Lift Dark 1440px`) |
| --- | --- |
| ![Shop Onboarding Wizard Daylight](docs/screenshots/full-onboarding-daylight.png) | ![Shop Onboarding Wizard Underlift](docs/screenshots/full-onboarding-underlift.png) |

| Narrow Foldable Mobile Stepper (`344px`) | Counter Dispatch with Onboarding Progress Banner |
| --- | --- |
| ![Onboarding Mobile Stepper](docs/screenshots/Z61-ONBOARDING-MOBILE-STEPPER.png) | ![Counter Dispatch with Onboarding Banner](docs/screenshots/full-counter-banner-daylight.png) |

### Universal Role-Based & Device Onboarding System (`Z62`)

| Service Advisor 5-Step Wizard (`/counter/onboarding`) | Bookkeeper 5-Step Wizard (`/counter/onboarding`) |
| --- | --- |
| ![Service Advisor Role Wizard](docs/screenshots/Z62-ROLE-WIZARD-ADVISOR.png) | ![Bookkeeper Role Wizard](docs/screenshots/Z62-BOOKKEEPER-WIZARD.png) |

| Bay Technician Quick-Start (`/bay/onboarding`) | Public Driver Quick-Start (`/drivers/onboarding`) |
| --- | --- |
| ![Bay Tech Onboarding](docs/screenshots/Z62-BAY-TECH-ONBOARDING.png) | ![Driver Onboarding](docs/screenshots/Z62-DRIVER-ONBOARDING.png) |

| Mobile Role Stepper Drawer (`344px`) | Advisor Counter Onboarding Full View (`Daylight`) |
| --- | --- |
| ![Mobile Role Onboarding Stepper](docs/screenshots/Z62-MOBILE-ROLE-ONBOARDING.png) | ![Advisor Onboarding Daylight](docs/screenshots/full-advisor-onboarding-daylight.png) |

| Bay Technician Onboarding (`Daylight`) | Bay Technician Onboarding (`Under-Lift Dark`) |
| --- | --- |
| ![Bay Onboarding Daylight](docs/screenshots/full-bay-onboarding-daylight.png) | ![Bay Onboarding Underlift](docs/screenshots/full-bay-onboarding-underlift.png) |

| Public Driver Onboarding Full View (`Daylight`) |
| --- |
| ![Driver Onboarding Daylight](docs/screenshots/full-driver-onboarding-daylight.png) |

### Weekly-First Technician Payroll, Pay Plans & CA § 226.2 Engine (`Z63`)

| Counter Weekly Payroll & Commissions (`/counter/payroll`) | Weekly-First Quick-Run Header (`Mon–Sun + CA § 226.2`) |
| --- | --- |
| ![Counter Weekly Payroll](docs/screenshots/Z63-COUNTER-PAYROLL.png) | ![Weekly-First Quick-Run Bar](docs/screenshots/Z63-PAYROLL-WEEKLY-BAR.png) |

| Employee Pay Plans (`Flat + Guarantee`, `Salary + Comm`) | Printable CA § 226.2 Pay Stub Modal |
| --- | --- |
| ![Employee Pay Plans](docs/screenshots/Z63-PAYROLL-PAY-PLANS.png) | ![Printable Pay Stub](docs/screenshots/Z63-PAY-STUB-PRINT.png) |

| Bay Self-Service My Pay Stubs Modal (`/bay`) | Bay Workbench with My Pay Stubs (`Daylight`) |
| --- | --- |
| ![Bay My Pay Stubs](docs/screenshots/Z63-BAY-MY-STUBS.png) | ![Full Bay My Stubs](docs/screenshots/full-bay-stubs-daylight.png) |

| Counter Payroll Full View (`Daylight 1440px`) | Counter Payroll Full View (`Under-Lift Dark 1440px`) |
| --- | --- |
| ![Full Payroll Daylight](docs/screenshots/full-payroll-daylight.png) | ![Full Payroll Underlift](docs/screenshots/full-payroll-underlift.png) |

### Live OBD-II Bluetooth Scanner & Plate-to-VIN Auto-Intake (`Z64`)

| Plate-to-VIN Intake Bar (`/counter/intake`) | Live OBD-II Scanner (SAE J1979 Read-Only) |
| --- | --- |
| ![Plate-to-VIN Intake](docs/screenshots/Z64-PLATE-TO-VIN-INTAKE.png) | ![Live OBD-II Scanner](docs/screenshots/Z64-OBD-LIVE-SCANNER.png) |

| Mode `02` Freeze-Frame & SAE I/M Readiness | Mobile OBD-II Scanner (`344px` Cover Viewport) |
| --- | --- |
| ![OBD Freeze Frame and Readiness](docs/screenshots/Z64-OBD-READINESS-FREEZE.png) | ![OBD Mobile 344px](docs/screenshots/Z64-OBD-MOBILE-344.png) |

| Full `/counter/intake` Plate-to-VIN (`Daylight`) | Full `/bay/dvi` Live OBD-II Scanner (`Daylight`) |
| --- | --- |
| ![Full Intake Plate-to-VIN](docs/screenshots/full-intake-plate-daylight.png) | ![Full OBD Scanner Daylight](docs/screenshots/full-obd-scanner-daylight.png) |

| Full `/bay/dvi` Live OBD-II Scanner (`Under-Lift Dark`) |
| --- |
| ![Full OBD Scanner Underlift](docs/screenshots/full-obd-scanner-underlift.png) |

### Commercial Fleet Manager Portal, PM & DOT Schedules & Consolidated Billing (Z65)

| Staff Fleet Hub `/counter/fleet` (`Daylight Light`, 1440px) | Staff Fleet Hub `/counter/fleet` (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Fleet Hub Light 1440](docs/screenshots/Z65-fleet-hub-light-1440.png) | ![Fleet Hub Dark 1440](docs/screenshots/Z65-fleet-hub-dark-1440.png) |

| Fleet Manager Portal `/fleet/[token]` (`Daylight Light`, 1440px) | Fleet Manager Portal `/fleet/[token]` (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Fleet Portal Light 1440](docs/screenshots/Z65-fleet-portal-light-1440.png) | ![Fleet Portal Dark 1440](docs/screenshots/Z65-fleet-portal-dark-1440.png) |

| Fleet Portal Mobile (`344px` Foldable) | PO Approval & Regex Enforcement (`Under-Lift Dark`) | PM & DOT Compliance Badges (`Daylight Light`) |
| --- | --- | --- |
| ![Fleet Portal Mobile 344](docs/screenshots/Z65-fleet-portal-mobile-344.png) | ![Fleet PO Approval Dark](docs/screenshots/Z65-closeup-po-approval-dark.png) | ![Fleet PM Badges Light](docs/screenshots/Z65-closeup-pm-badges-light.png) |

### Extended Warranty Split Billing, Parts Core & RMA Returns & Sublets (Z66)

| Warranty Hub Cores & Aging (`/counter/warranties`, `Daylight Light`) | Warranty Split Billing (`/counter/warranties`, `Under-Lift Dark`) |
| --- | --- |
| ![Warranty Hub Cores Light 1440](docs/screenshots/Z66-warranty-hub-cores-light-1440.png) | ![Warranty Hub Splitpay Dark 1440](docs/screenshots/Z66-warranty-hub-splitpay-dark-1440.png) |

| RO Inline Warranty, Cores & Sublets (`/counter/ro/[id]`, `Daylight Light`) | Warranty Hub Mobile (`344px` Foldable) |
| --- | --- |
| ![Warranty RO Inline Light 1440](docs/screenshots/Z66-warranty-ro-inline-light-1440.png) | ![Warranty Hub Mobile 344](docs/screenshots/Z66-warranty-hub-mobile-344.png) |

| `WARRANTY_ESC` Split-Pay Math (`Under-Lift Dark`) | Core Aging Badges (`Daylight Light`) | Sublet GP Floor Warning (`Daylight Light`) |
| --- | --- | --- |
| ![Splitpay Math Dark](docs/screenshots/Z66-closeup-splitpay-math-dark.png) | ![Core Aging Light](docs/screenshots/Z66-closeup-core-aging-light.png) | ![Sublet GP Light](docs/screenshots/Z66-closeup-sublet-gp-light.png) |

### After-Hours Key-Drop Kiosk, Courtesy Loaner Agreements & Shuttle Dispatch (Z67)

| Public Key-Drop Kiosk `/kiosk/[slug]` (`Daylight Light`, 1440px) | Key-Tag Confirmation Receipt (`344px` Foldable) |
| --- | --- |
| ![Kiosk Public Light 1440](docs/screenshots/Z67-kiosk-public-light-1440.png) | ![Kiosk Receipt Mobile 344](docs/screenshots/Z67-kiosk-receipt-mobile-344.png) |

| Staff Kiosk Queue `/counter/loaners` (`Daylight Light`, 1440px) | Loaner Fleet & Agreements (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Loaners Kiosk Tab Light 1440](docs/screenshots/Z67-loaners-kiosk-tab-light-1440.png) | ![Loaners Fleet Dark 1440](docs/screenshots/Z67-loaners-fleet-dark-1440.png) |

| Courtesy Shuttle Dispatch (`Daylight Light`, 1440px) | `BigInt` Loaner Return Calculator (`Under-Lift Dark`) |
| --- | --- |
| ![Shuttle Dispatch Light 1440](docs/screenshots/Z67-shuttle-dispatch-light-1440.png) | ![Loaner Return Math Dark](docs/screenshots/Z67-closeup-loaner-return-math-dark.png) |

### Multi-Location Owner Rollup & Inter-Shop Parts Transfers (Z68)

| Multi-Location Rollup `/counter/enterprise` (`Daylight Light`, 1440px) | Multi-Location Rollup `/counter/enterprise` (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Enterprise Rollup Light 1440](docs/screenshots/Z68-enterprise-rollup-light-1440.png) | ![Enterprise Rollup Dark 1440](docs/screenshots/Z68-enterprise-rollup-dark-1440.png) |

| Inter-Shop Parts Transfers (`Daylight Light`, 1440px) | Multi-Location Mobile (`344px` Foldable) |
| --- | --- |
| ![Enterprise Transfers Light 1440](docs/screenshots/Z68-enterprise-transfers-light-1440.png) | ![Enterprise Mobile 344](docs/screenshots/Z68-enterprise-mobile-344.png) |

| Executive KPI & Branch Benchmark (`Under-Lift Dark`) | Atomic Transfer Flow (`Daylight Light`) |
| --- | --- |
| ![KPI Benchmark Dark](docs/screenshots/Z68-closeup-kpi-benchmark-dark.png) | ![Transfer Flow Light](docs/screenshots/Z68-closeup-transfer-flow-light.png) |

### Real-Shop Go-Live Hardening & Production Readiness Suite (Z69)

| Go-Live Scorecard `/counter/go-live` (`Daylight Light`, 1440px) | Go-Live Scorecard `/counter/go-live` (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Go-Live Scorecard Light 1440](docs/screenshots/Z69-golive-scorecard-light-1440.png) | ![Go-Live Scorecard Dark 1440](docs/screenshots/Z69-golive-scorecard-dark-1440.png) |

| AES-256-GCM Restore Drill & CSV Dry-Run (`Daylight Light`, 1440px) | Print Bench & Integrations Pre-Flight (`Under-Lift Dark`, 1440px) |
| --- | --- |
| ![Go-Live Backup CSV Light 1440](docs/screenshots/Z69-golive-backup-csv-light-1440.png) | ![Go-Live Print Integrations Dark 1440](docs/screenshots/Z69-golive-print-integrations-dark-1440.png) |

| Go-Live Hub Mobile (`344px` Foldable) | Hardware Print Calibration Sheet (`Daylight Light`) |
| --- | --- |
| ![Go-Live Mobile 344](docs/screenshots/Z69-golive-mobile-344.png) | ![Print Calibration Light](docs/screenshots/Z69-closeup-print-calibration-light.png) |

### Plain-English, Mainstream-Familiar & "Dad-Proof" UX Overhaul (Z70)

| `Simple` 9-Link Counter Sidebar (`1280px`) | Estimate Approval Preview & Currency Format |
| --- | --- |
| ![Simple Sidebar Dispatch 1280](docs/screenshots/Z70-simple-sidebar-dispatch-1280.png) | ![RO Currency Approval Preview](docs/screenshots/Z70-ro-currency-approval-preview.png) |

| Plain-English Money & A/R Reports (`/counter/reports`) | Repair Info HD Torque Safety Gate |
| --- | --- |
| ![Reports AR Multishop Honest](docs/screenshots/Z70-reports-ar-multishop-honest.png) | ![Repair Info HD Torque Gate](docs/screenshots/Z70-repair-info-hd-torque-gate.png) |

| Bay Shift Clock & Breaks (`344px` Foldable) | Live OBD-II Scanner Drawer (`344px` Foldable) |
| --- | --- |
| ![Bay Shift Clock 344](docs/screenshots/Z70-bay-shift-clock-344.png) | ![Bay DVI OBD 344](docs/screenshots/Z70-bay-dvi-obd-344.png) |

| Customer Approval Portal (`390px` Mobile) | Fleet PO Inline Validation (`390px` Mobile) |
| --- | --- |
| ![Customer Approve Kiosk 390](docs/screenshots/Z70-customer-approve-kiosk-390.png) | ![Fleet PO Inline 390](docs/screenshots/Z70-fleet-po-inline-390.png) |

### Bookkeeper Daily Closeout, CA CDTFA Sales Tax & Weekly Mon–Fri ADP/PTO Workbench (Z71)

| Daily Closeout & Bank Deposit Audit (`/counter/closeout`, `1440px`) | RO Audit Flags & `Make Deposits` Sheet (`1440px`) |
| --- | --- |
| ![Closeout Workbench 1440](docs/screenshots/Z71-closeout-workbench-1440.png) | ![Closeout Flag Print Sheet](docs/screenshots/Z71-closeout-flag-print-sheet.png) |

| CA CDTFA-401-A Monthly Sales Tax Workbench (`1440px`) | Mon–Fri Weekly Timecard Grid (`/counter/payroll`, `1440px`) |
| --- | --- |
| ![Reports CDTFA Sales Tax 1440](docs/screenshots/Z71-reports-cdtfa-sales-tax-1440.png) | ![Payroll Mon-Fri Timecard Grid](docs/screenshots/Z71-payroll-mon-fri-timecard-grid.png) |

| PTO Inbox & CA SB 616 / Vacation Milestones | QBD Payroll Journal & ADP RUN `SICK`/`VAC` Export |
| --- | --- |
| ![Payroll PTO Inbox Milestones](docs/screenshots/Z71-payroll-pto-inbox-milestones.png) | ![Payroll QBD Journal ADP](docs/screenshots/Z71-payroll-qbd-journal-adp.png) |

| Bay `Time Off` Request Modal (`390px` Mobile) | Daily Closeout Mobile (`390px` Mobile) |
| --- | --- |
| ![Bay Time Off Modal 390](docs/screenshots/Z71-bay-time-off-modal-390.png) | ![Closeout Mobile 390](docs/screenshots/Z71-closeout-mobile-390.png) |

### Team, Employee Profiles, Staff Login & Granular Permissions (Z72)

| Team & Access Roster (`/counter/settings`, `1440px`) | Add Employee & 72h One-Time Invite (`1440px`) |
| --- | --- |
| ![Team Roster 1440](docs/screenshots/Z72-team-roster-1440.png) | ![Add Employee Invite 1440](docs/screenshots/Z72-add-employee-invite-1440.png) |

| 16 Granular Capabilities Overrides | Login, Temp Password & Bay PIN Security (`1440px`) |
| --- | --- |
| ![Member Permissions Closeup](docs/screenshots/Z72-member-permissions-closeup.png) | ![Member PIN Security 1440](docs/screenshots/Z72-member-pin-security-1440.png) |

| One-Time Employee Invite Acceptance (`/invite/[token]`) | Staff Home Quick Bay PIN Pad (`1440px`) |
| --- | --- |
| ![Invite Accept 1440](docs/screenshots/Z72-invite-accept-1440.png) | ![Home Quick PIN 1440](docs/screenshots/Z72-home-quick-pin-1440.png) |

| Shop Bay Touch PIN Pad (`390px` Mobile) | Password & Bay PIN Self-Service (`390px` Mobile) |
| --- | --- |
| ![Bay PIN Pad 390](docs/screenshots/Z72-bay-pin-pad-390.png) | ![Bay Password PIN Closeup 390](docs/screenshots/Z72-bay-password-pin-closeup-390.png) |

### Zero-Config Mobile Access, Permanent HTTPS & iOS Standalone PWA (Z73)

| Install on iPhone / Android Modal (`1440px`) | iOS Safari Home-Screen Hint (`390px` iPhone) |
| --- | --- |
| ![Home Install Modal 1440](docs/screenshots/Z73-home-install-modal-1440.png) | ![iOS Safari Install Hint 390](docs/screenshots/Z73-ios-safari-install-hint-390.png) |

| Shop Settings Mobile Access QRs (`Daylight Light`, `1440px`) | Shop Settings Mobile Access QRs (`Under-Lift Dark`, `1440px`) |
| --- | --- |
| ![Settings Mobile Access 1440](docs/screenshots/Z73-settings-mobile-access-1440.png) | ![Settings Mobile Access Dark 1440](docs/screenshots/Z73-settings-mobile-access-dark-1440.png) |

| Offline QR Codes & Copy Controls Close-Up | iOS Safe-Area Top Bar & Hint Close-Up (`390px`) |
| --- | --- |
| ![Mobile QR Closeup](docs/screenshots/Z73-mobile-qr-closeup.png) | ![iOS Topbar Closeup 390](docs/screenshots/Z73-ios-topbar-closeup-390.png) |

### Multi-Persona UX Audit, Concise Front & Meta Back-Office (Z74)

| Logged-Out Zero-401 Home (`Daylight Light`, `1440px`) | Logged-Out Home (`Under-Lift Dark`, `1440px`) |
| --- | --- |
| ![Home Logged Out 1440](docs/screenshots/Z74-home-loggedout-1440.png) | ![Home Logged Out Dark 1440](docs/screenshots/Z74-home-loggedout-dark-1440.png) |

| Above-the-Fold iPhone Sign-In (`390px`) | Live iPhone 17 Simulator Safari (`Z74`) |
| --- | --- |
| ![Home iOS 390](docs/screenshots/Z74-home-ios-390.png) | ![iOS Simulator V1.29](docs/screenshots/Z74-ios-simulator-v129.png) |

| Signed-In Role-Aware Launchpad (`Owner`, `1440px`) | Quick Launch Tiles Close-Up |
| --- | --- |
| ![Home Owner Launchpad 1440](docs/screenshots/Z74-home-owner-launchpad-1440.png) | ![Launchpad Closeup](docs/screenshots/Z74-launchpad-closeup.png) |

| Grouped `FRONT DESK` / `BOOKS & OFFICE` Sidebar (`1280px`) | Back-Office `BackOfficeNavStrip` -> Monthly Sales Tax |
| --- | --- |
| ![Counter Grouped Sidebar 1280](docs/screenshots/Z74-counter-grouped-sidebar-1280.png) | ![Reports Sales Tax 1440](docs/screenshots/Z74-reports-sales-tax-1440.png) |

| Closeout 3-Step Guide & Inline RO Inspector (`1440px`) | Closeout Mobile Strip (`390px`) |
| --- | --- |
| ![Closeout Guide ACH 1440](docs/screenshots/Z74-closeout-guide-ach-1440.png) | ![Closeout Mobile 390](docs/screenshots/Z74-closeout-mobile-390.png) |

| Wrapped Bay Toolbar (`344px` Foldable) | Shop Bay Tablet View (`720px` Under-Lift Dark) |
| --- | --- |
| ![Bay Toolbar 344](docs/screenshots/Z74-bay-toolbar-344.png) | ![Bay Tablet 720](docs/screenshots/Z74-bay-tablet-720.png) |

### Shop-Discretion Dispatch & Private Team Profiles (Z75)

| Driver Mode Onboarding (`1440px`) | Public Shops Directory (Anonymous ASE Count) |
| --- | --- |
| ![Driver Mode 1440](docs/screenshots/Z75-driver-mode-1440.png) | ![Drivers Directory 1440](docs/screenshots/Z75-drivers-directory-1440.png) |

| Storefront Shop Credentials (`Daylight Light`, `1440px`) | Storefront Shop Credentials (`Under-Lift Dark`, `1440px`) |
| --- | --- |
| ![Storefront Credentials 1440](docs/screenshots/Z75-storefront-credentials-1440.png) | ![Storefront Dark 1440](docs/screenshots/Z75-storefront-dark-1440.png) |

| Anonymous Credentials & Specialties Close-Up | Storefront Mobile (`390px` Light) |
| --- | --- |
| ![Credentials Closeup](docs/screenshots/Z75-credentials-closeup.png) | ![Storefront Mobile 390](docs/screenshots/Z75-storefront-mobile-390.png) |

| Storefront Mobile (`344px` Dark) | Live iPhone 17 Simulator Safari (`Z75`) |
| --- | --- |
| ![Storefront Mobile 344](docs/screenshots/Z75-storefront-mobile-344.png) | ![iOS Simulator V1.30](docs/screenshots/Z75-ios-simulator-v130.png) |

| Settings `Reviews & Team Skills` Order (`1440px`) | Schedule Internal Shop-Discretion Dispatch (`1440px`) |
| --- | --- |
| ![Settings Reviews Skills 1440](docs/screenshots/Z75-settings-reviews-skills-1440.png) | ![Schedule Discretion 1440](docs/screenshots/Z75-schedule-discretion-1440.png) |

### Paper Time Card Photo Scanner & Digital Excel Timecard Workbench (Z76)

| Committed Mon–Fri Timecard Grid (`Daylight Light`, `1440px`) | Live iPhone 17 Simulator Payroll & Scanner (`Z76`) |
| --- | --- |
| ![Timecard Grid Light](docs/screenshots/Z76-01-timecard-grid-light.png) | ![iOS Simulator V1.31](docs/screenshots/Z76-07-ios-simulator.png) |

| Scanner Workbench (`Daylight Light`, `1440px`) | Scanner Workbench (`Under-Lift Dark`, `1440px`) |
| --- | --- |
| ![Scanner Workbench Light](docs/screenshots/Z76-02-scanner-workbench-light.png) | ![Scanner Workbench Dark](docs/screenshots/Z76-03-scanner-workbench-dark.png) |

| Photo Zoom/Rotate & 9-Column Sheet Close-Up | Mobile Stacked Cards (`390px` Light) | Mobile Stacked Cards (`344px` Light) |
| --- | --- | --- |
| ![Scanner Closeup](docs/screenshots/Z76-04-scanner-closeup.png) | ![Scanner Mobile 390](docs/screenshots/Z76-05-scanner-mobile-390.png) | ![Scanner Mobile 344](docs/screenshots/Z76-06-scanner-mobile-344.png) |

---

## Quick Start

Prerequisites for native builds: **Node.js >= 22**, **pnpm >= 10** (`pnpm@12.23.0`), and **PostgreSQL 17** (or Docker Compose).

| Platform | Install / Launch | Guide & Packaging |
| --- | --- | --- |
| **1-Click Release Downloads** | Download `OpenMechanic-macOS-installer.dmg`, `OpenMechanic-Windows-installer.zip`, or `OpenMechanic-android.apk` from [GitHub Releases](https://github.com/ZacharyZell/OpenMechanic/releases) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md) · [`release.yml`](.github/workflows/release.yml) |
| **Docker (Pre-Built GHCR)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.ghcr.yaml up -d` | [`deploy/compose.ghcr.yaml`](deploy/compose.ghcr.yaml) · [`deploy/.env.example`](deploy/.env.example) |
| **Docker (Build from Source)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.yaml up -d` | [`deploy/compose.yaml`](deploy/compose.yaml) · [`apps/api/Dockerfile`](apps/api/Dockerfile) |
| **Windows 10/11 (Local)** | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1` (add `-CleanInstall` to skip demo seed for `/setup`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#2-windows-1011-native-app--scheduled-task) · [`package-windows-bundle.sh`](scripts/package-windows-bundle.sh) · [`uninstall-windows-app.ps1`](scripts/uninstall-windows-app.ps1) |
| **macOS (Local)** | `pnpm install:mac-app` after `pnpm setup:mac` (or `bash scripts/setup-mac.sh --clean` for `/setup`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#3-macos-native-app--launchagent) · [`build-mac-dmg.sh`](scripts/build-mac-dmg.sh) · [`uninstall-mac-app.sh`](scripts/uninstall-mac-app.sh) |
| **iOS / Android + Mobile Bay QR** | Scan offline Bay / Booking QR in **Settings -> Mobile & Bay QR** over LAN Caddy HTTPS or `tailscale serve` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#4-ios-ipados-android-pwa-mobile-bay-qr-public-booking--tailscale-setup) |
| **Native Android APK (`API 35`)** | `bash scripts/build-android-apk.sh --server-url https://shop.example.com --out-dir /tmp/openmechanic-v0.28.0 --apk-name OpenMechanic-v0.28.0-android.apk` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#28-zero-config-mobile-access-permanent-https--ios-standalone-pwa-v0280) · [`build-android-apk.sh`](scripts/build-android-apk.sh) |
| **Warranty, Cores & Sublets (`v0.21.0`)** | Open `/counter/warranties` (`Daily Desk -> Warranty, Cores & Sublets`) or inline inside `/counter/ro/[id]` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#21-warranty-split-billing-core-rma-returns--sublets-v0210) |
| **Kiosk, Loaners & Shuttle (`v0.22.0`)** | Open `/kiosk/[slug]` for after-hours key drop or `/counter/loaners` for Loaner Fleet & Shuttle Dispatch | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#22-after-hours-key-drop-kiosk-loaner-agreements--shuttle-dispatch-v0220) |
| **Multi-Location Enterprise (`v0.23.0`)** | Open `/counter/enterprise` (`Shop Office -> Multi-Location`) for multi-shop KPIs & inter-shop parts transfers | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#23-multi-location-owner-rollup--inter-shop-parts-transfers-v0230) |
| **Go-Live Readiness (`v0.24.0`)** | Open `/counter/go-live` (`Shop Office -> Go-Live Readiness`) or cross-links on `/counter/settings` & `/counter/onboarding` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#24-real-shop-go-live-hardening--production-readiness-suite-v0240) |
| **Plain-English UX & Shift Clock (`v0.25.0`)** | `Simple` 9-link Counter navigation, `/bay` shift clock & breaks, HD torque gate & mobile portals (`Z70`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#25-plain-english-ux-hardening-tech-shift-clock--hd-safety-gates-v0250) |
| **Bookkeeper Closeout, CDTFA & PTO (`v0.26.0`)** | Open `/counter/closeout`, `/counter/reports` (CDTFA-401-A), `/counter/payroll` (Mon–Fri Grid & PTO) & `/bay` Time Off (`Z71`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#26-bookkeeper-daily-closeout-ca-cdtfa-sales-tax--weekly-mon-fri-adp--pto-workbench-v0260) |
| **Team, Permissions & Bay PIN (`v0.27.0`)** | Open **Shop Settings -> Team & Access**, `/invite/[token]`, or `Quick Bay PIN` on `/` & `/bay` (`Z72`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#27-team-employee-profiles-staff-login--granular-permissions-v0270) |
| **Zero-Config Mobile, HTTPS & iOS (`v0.28.0`)** | Open **Install on iPhone or Android** on `/`, **Shop Settings -> Mobile Access** offline QRs, or permanent `https://shop.example.com` (`Z73`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#28-zero-config-mobile-access-permanent-https--ios-standalone-pwa-v0280) |
| **Concise Front & Meta Back-Office (`v0.29.0`)** | Zero-401 role-aware `/` Launchpad, grouped `FRONT DESK` / `BOOKS & OFFICE` nav, `BackOfficeNavStrip` & plain-English audit (`Z74`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#29-multi-persona-ux-audit-concise-front--meta-back-office-v0290) |
| **Shop-Discretion Dispatch (`v0.30.0`)** | Anonymous `Shop Certifications & Specialties` on `/drivers*`, `422 TECH_ASSIGNMENT_SHOP_ONLY`, & private `Reviews & Team Skills` (`Z75`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#30-shop-discretion-dispatch--private-team-profiles-v0300) |
| **Paper Time Card Scanner (`v0.31.0`)** | Open `/counter/payroll` -> `Mon–Fri Timecard Grid` -> `Scan Time Card` for 3-tier OCR, `.xlsx`/`.csv`, & punch commit (`Z76`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#31-paper-time-card-photo-scanner--digital-excel-timecard-v0310) |

### Manual Local Development

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build

# Run API (:4100) and Web PWA (:3100)
pnpm dev:api
pnpm dev:web
```

---

## Architecture & Key Decisions

- **Self-Hosted Docker Compose Day-1 Priority + Cloud Parity:** Single-command self-hosted stack (`PostgreSQL 17`, `Valkey 8`, `Garage S3`, `Caddy 2`) sharing the exact same `FORCE ROW LEVEL SECURITY` + transaction-scoped `withTenantTx` isolation used in cloud multi-tenant deployments.
- **Zero-Config Customer Approvals:** Customers review and sign estimates via cryptographically scoped magic links (`/approve/:token`) with **OS Share / copy-link** enabled by default and optional **BYO Twilio** SMS delivery.
- **Exact Integer-Cent Finance Engine:** All pricing, tiered/compound parts matrices, hierarchical labor rates, split state taxability, and BAR-compliant estimate revision locks execute in deterministic `bigint` cents inside `@openmechanic/finance`.
- **Clean Open Vehicle Data & Pluggable Adapters:** Built-in NHTSA vPIC / Recalls / ODI TSB integration and manual/CSV parts workflows, with an `Apache-2.0` contracts SDK (`packages/contracts`) for out-of-process partner adapters (`apps/adapters/*`).

## Monorepo Layout

```text
OpenMechanic/
├── apps/
│   ├── api/              # [AGPL-3.0-only] Fastify 5 REST API (:4100) with RLS & AES-256-GCM secrets
│   ├── worker/           # [AGPL-3.0-only] NHTSA ODI TSB sync, FSM chunker, accounting batch jobs
│   ├── web/              # [AGPL-3.0-only] Next.js 15 App Router Counter, Bay DVI PWA & Portal (:3100)
│   ├── adapters/         # [Apache-2.0] Out-of-process partner adapter runtime
│   └── android/          # Native Kotlin/Gradle Android wrapper (outside pnpm workspace, API 26–35)
├── packages/
│   ├── contracts/        # [Apache-2.0] Zod schemas, state enums, adapter interfaces
│   ├── finance/          # [AGPL-3.0-only] Exact bigint cent math, matrices, tax engine
│   └── db/               # [AGPL-3.0-only] PostgreSQL 17 migrations, RLS, Drizzle schema, demo seed
├── scripts/              # Windows (.ps1) and macOS (.sh) installers, launchers, and uninstallers
├── tests/                # Cross-tenant RLS penetration & Playwright E2E visual/a11y suites
├── deploy/               # Self-hosted Docker Compose, Garage S3, Postgres init & Caddy TLS
└── docs/                 # Cross-platform setup, hardware guides, architecture & screenshots
```

---

## Licensing & Contributing

OpenMechanic uses a clean dual-boundary license model so the core shop platform stays open while partner adapters can integrate cleanly:

- **Core Platform (`apps/api`, `apps/worker`, `apps/web`, `packages/finance`, `packages/db`):** [`AGPL-3.0-only`](./LICENSE)
- **Contracts SDK & Partner Adapters (`packages/contracts`, `apps/adapters`):** [`Apache-2.0`](./packages/contracts/LICENSE)
- **Contributions:** Governed by the Developer Certificate of Origin (`Signed-off-by`) and our strict anti-IP / anti-scraping / PCI `SAQ A` policy in [CONTRIBUTING.md](./CONTRIBUTING.md).
