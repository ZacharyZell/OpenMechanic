# OpenMechanic

An all-in-one, self-hostable and cloud-ready open-source **Shop Management System (SMS)**, **Bay Digital Vehicle Inspection (DVI) PWA**, **Customer Approval & Payment Portal**, and **Parts Procurement & Core-Return Ledger** for independent automotive repair shops.

> **Release V1.9 (`v0.9.0`) — Customer Companion App (`/drivers`)** — Adds a dedicated consumer-facing PWA (`/drivers`, `/drivers/manifest.webmanifest`) featuring **Independent Shop Discovery** (geolocation radius, amenities, ASE mechanic profiles, RO-verified 4-category ratings), **Virtual Symptom Pre-Diagnosis & Good/Better/Best Estimator** (`/drivers/diagnose` with 15 plain-English symptom triggers, NHTSA VIN/recall `ParkIt` escalation, `DO_NOT_DRIVE` safety triage, `BigInt` Economy / OE-Equivalent / OEM retail ranges with zero wholesale cost exposure, and CA BAR `16 CCR § 3353` / `B&P § 9884.9` non-binding disclaimer), **Per-Mechanic Bay Slot Booking** (`/drivers/[slug]`), and **RO-Verified Anti-Sybil Customer Reviews** on `/approve/:token` — building on V1.8 `/setup` wizard & Fleet AR, V1.7 Local Parts Marketplace, V1.6 Boomer-Proof UX, V1.5 installers/QR/DTCs, V1.4 retention/booking/backups, and V1.3 integrations.

---

## Clean First-Run Setup vs. Demo Seed

- **Production Clean Install (`/setup`):** Run `bash scripts/setup-mac.sh --clean` (macOS) or `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1 -CleanInstall` (Windows) — or boot an empty Docker database — to skip demo seeding and launch the **First-Run Shop Setup Wizard** (`/setup`), creating your organization, shop, rates/tax, bays, and Owner account in 60 seconds (`ENABLE_DEMO_LOGIN=false`).
- **Interactive Demo Mode (`Genuine Motors`, Novato, CA):** Running `pnpm setup:mac` or `scripts\install-windows-app.ps1` without the clean flag seeds a realistic multi-role shop (**Genuine Motors**, `68 Hamilton Dr, Suite H, Novato, CA 94949` · CA BAR `ARD-00294812`) alongside an isolated second tenant (**Hudson Valley Motors**, `NY_82`) to verify `FORCE ROW LEVEL SECURITY` isolation:
  - **100+ Realistic Repair Orders & Color-Coded Dispatch** spanning `INTAKE` -> `CLOSED` lanes with Shop Floor Summary Strip, `PARTS LATE` SLA alerts, drag-and-drop Kanban, 4-step guided RO builder, Objective Vehicle Quick-Specs (`0W-20`, torque, PSI, coolant, BCI battery), and Job-Bidding Intelligence.
  - **Local Parts Marketplace & Supplier Accountability** with 4 Novato / North Bay supplier branches, OEM-to-aftermarket interchange cross-referencing, idempotent Marketplace PO ordering, hotshot ETA tracking, and PO-verified supplier reviews.
  - **27-Point Safety & Electrical DVI + OBD-II DTCs** with tire/brake/battery matrix, scan-report DTC parser (`P0420`, `P0171`), offline IndexedDB media outbox, and live technician timeclock.
  - **Multi-Shop Owner Rollup, Fleet AR Statements & Portal** (`/counter/reports` org rollup + tax CSV + advisor leaderboard, `/counter/customers/[id]/statement` Net-30 aging + FIFO batch payments, `/approve/:token` Customer Portal with RO-verified reviews, `/book/genuine-motors` public booking, and `/drivers` Customer Companion App).

**Demo Credentials (when `ENABLE_DEMO_LOGIN=true`):**
- **Owner (Multi-Shop):** `owner@multishop.local` / `demo1234`
- **Service Advisor (Counter):** `advisor@shopa.local` / `demo1234`
- **Technician (Bay DVI PWA):** `tech@shopa.local` / `demo1234`

---

## Screenshots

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

---

## Quick Start

Prerequisites for native builds: **Node.js >= 22**, **pnpm >= 10** (`pnpm@12.23.0`), and **PostgreSQL 17** (or Docker Compose).

| Platform | Install / Launch | Guide & Packaging |
| --- | --- | --- |
| **1-Click Release Downloads** | Download `OpenMechanic-macOS-installer.dmg` or `OpenMechanic-Windows-installer.zip` from [GitHub Releases](https://github.com/ZacharyZell/OpenMechanic/releases) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md) · [`release.yml`](.github/workflows/release.yml) |
| **Docker (Pre-Built GHCR)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.ghcr.yaml up -d` | [`deploy/compose.ghcr.yaml`](deploy/compose.ghcr.yaml) · [`deploy/.env.example`](deploy/.env.example) |
| **Docker (Build from Source)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.yaml up -d` | [`deploy/compose.yaml`](deploy/compose.yaml) · [`apps/api/Dockerfile`](apps/api/Dockerfile) |
| **Windows 10/11 (Local)** | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1` (add `-CleanInstall` to skip demo seed for `/setup`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#2-windows-1011-native-app--scheduled-task) · [`package-windows-bundle.sh`](scripts/package-windows-bundle.sh) · [`uninstall-windows-app.ps1`](scripts/uninstall-windows-app.ps1) |
| **macOS (Local)** | `pnpm install:mac-app` after `pnpm setup:mac` (or `bash scripts/setup-mac.sh --clean` for `/setup`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#3-macos-native-app--launchagent) · [`build-mac-dmg.sh`](scripts/build-mac-dmg.sh) · [`uninstall-mac-app.sh`](scripts/uninstall-mac-app.sh) |
| **iOS / Android + Mobile Bay QR** | Scan offline Bay / Booking QR in **Settings -> Mobile & Bay QR** over LAN Caddy HTTPS or `tailscale serve` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#4-ios-ipados-android-pwa-mobile-bay-qr-public-booking--tailscale-setup) |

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
│   └── adapters/         # [Apache-2.0] Out-of-process partner adapter runtime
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
