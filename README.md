# OpenMechanic

An all-in-one, self-hostable and cloud-ready open-source **Shop Management System (SMS)**, **Bay Digital Vehicle Inspection (DVI) PWA**, **Customer Approval & Payment Portal**, and **Parts Procurement & Core-Return Ledger** for independent automotive repair shops.

> **Release V1.7 (`v0.7.0`) — Local Parts Marketplace, Job-Bidding Intelligence & Color-Coded Dispatch** — Adds **Zero-Markup Local Parts Marketplace & Interchange Cross-Reference Search** (Haversine geo-radius, `OEM` / `OE_EQUIVALENT` / `PREMIUM` / `ECONOMY` tiers, hotshot van ETA, Parts Matrix pricing, and `BigInt` attribution fee ledger on `/counter/parts`), **Supplier Accountability Scorecards & PO-Verified Reviews** (90-day on-time SLA %, fitment rate, comeback tracking), **Job-Bidding Intelligence & Pre-Bid Gotchas** (shop historical labor median/IQR, NHTSA/CC-BY-SA playbooks, SAE J2012 DTC classification, and `[+ Save Tech Tip]`), and **Color-Coded Shop Dispatch** (`To Start`, `Waiting on Parts` + `PARTS LATE` alerts, `In Progress`, `Finished` across `/counter`, `/counter/schedule`, and `/bay`) — building on V1.6 Boomer-Proof UX, V1.5 installers/QR/DTCs, V1.4 retention/booking/backups, and V1.3 integrations.

---

## Live Demo: Genuine Motors (Novato, CA)

Running any local or Docker setup initializes a realistic, multi-role demo environment for **Genuine Motors** (`68 Hamilton Dr, Suite H, Novato, CA 94949` · California BAR `ARD-00294812` / EPA `CAL000492811` · public booking link `/book/genuine-motors`) alongside an isolated second tenant (**Hudson Valley Motors**, `NY_82`) to verify `FORCE ROW LEVEL SECURITY` isolation:

- **100+ Realistic Repair Orders & Color-Coded Dispatch** spanning `INTAKE`, `INSPECTION`, `AWAITING_AUTH`, `WAITING_PARTS`, `IN_BAY`, `QC_ROAD_TEST`, `READY_PICKUP`, `INVOICED`, and `CLOSED` workflow lanes with a 4-pill Shop Floor Summary Strip, `PARTS LATE` SLA alerts, drag-and-drop Kanban, 4-step guided RO builder, and Job-Bidding Intelligence (`Honda Accord`, `GMC Yukon`, `Toyota 4Runner`, `P0420`, `P0171` playbooks).
- **Local Parts Marketplace & Supplier Accountability** with 4 Novato / North Bay supplier branches (`ACDelco Bay Area`, `NAPA Novato`, `Worldpac San Rafael`, `O'Reilly Petaluma`), OEM-to-aftermarket interchange cross-referencing, idempotent Marketplace PO ordering, hotshot ETA tracking, and PO-verified supplier reviews.
- **27-Point Safety & Electrical DVI + OBD-II DTCs** with tire tread/PSI/DOT, brake pad mm, and battery CCA health matrix, scan-report DTC parser (`P0420`, `P0171` -> 1-click diagnostic labor job & Pre-Bid Gotchas), bay tablet offline-first IndexedDB media outbox, and live technician timeclock.
- **Zero-Config Customer Magic-Link Portal & Public Booking** (`/approve/:token` with Top-Down Car Silhouette health card + line-item approve/decline & digital signature; `/book/genuine-motors` for 7-day slot requests synced to the `/counter/schedule` Bay 1–4 hourly timeline).
- **Competitor CSV Migration, Retention Follow-Ups, Reports & Custom Branding** (`/counter/import` auto-detecting Mitchell 1 / Tekmetric / Shop-Ware / AutoLeap / Shopmonkey / RO Writer, `/counter/followups`, `/counter/reports` revenue trend & mix charts in `bigint` cents, and `/counter/settings` for Shop Logo upload, Mobile Bay QR connect & SHA-256 backups).

**Demo Credentials (`ENABLE_DEMO_LOGIN=true`):**
- **Service Advisor (Counter):** `advisor@shopa.local` / `demo1234`
- **Technician (Bay DVI PWA):** `tech@shopa.local` / `demo1234`

---

## Screenshots

### Color-Coded Service Counter Dispatch & Job-Bidding Intelligence

| Daylight Light Theme (Dispatch + Parts ETA) | Under-Lift Dark Theme |
| --- | --- |
| ![Service Counter Daylight](docs/screenshots/full-counter-daylight.png) | ![Service Counter Under-Lift](docs/screenshots/full-counter-underlift.png) |

| Guided RO Builder & Job Intel Playbooks | Bay DVI Workbench & Queue |
| --- | --- |
| ![Guided Repair Order Builder](docs/screenshots/full-ro-daylight.png) | ![Bay DVI Daylight](docs/screenshots/full-bay-daylight.png) |

### Local Parts Marketplace & Supplier Accountability Scorecards

| Local Parts Marketplace & Cross-Ref Tiers | Supplier Accountability Scorecards & PO Reviews |
| --- | --- |
| ![Local Parts Marketplace](docs/screenshots/full-parts-daylight.png) | ![Supplier Scorecards](docs/screenshots/full-scorecards-daylight.png) |

### Customer Portal (Car Silhouette Health Card), Hourly Bay Timeline & Owner Charts

| Customer Approval Portal | Interactive Bay 1–4 Schedule |
| --- | --- |
| ![Customer Portal Daylight](docs/screenshots/full-portal-daylight.png) | ![Shop Schedule Daylight](docs/screenshots/full-schedule-daylight.png) |

| Owner Sales Over Time & Mix Charts | Statutory CA BAR Print Estimate |
| --- | --- |
| ![Financial Reports Daylight](docs/screenshots/full-reports-daylight.png) | ![CA BAR Print Estimate](docs/screenshots/Z10-PRINT-BAR.png) |

---

## Quick Start

Prerequisites for native builds: **Node.js >= 22**, **pnpm >= 10** (`pnpm@12.23.0`), and **PostgreSQL 17** (or Docker Compose).

| Platform | Install / Launch | Guide & Packaging |
| --- | --- | --- |
| **1-Click Release Downloads** | Download `OpenMechanic-macOS-installer.dmg` or `OpenMechanic-Windows-installer.zip` from [GitHub Releases](https://github.com/ZacharyZell/OpenMechanic/releases) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md) · [`release.yml`](.github/workflows/release.yml) |
| **Docker (Pre-Built GHCR)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.ghcr.yaml up -d` | [`deploy/compose.ghcr.yaml`](deploy/compose.ghcr.yaml) · [`deploy/.env.example`](deploy/.env.example) |
| **Docker (Build from Source)** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.yaml up -d` | [`deploy/compose.yaml`](deploy/compose.yaml) · [`apps/api/Dockerfile`](apps/api/Dockerfile) |
| **Windows 10/11 (Local)** | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1` (or `Install-OpenMechanic.cmd` from ZIP) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#2-windows-1011-native-app--scheduled-task) · [`package-windows-bundle.sh`](scripts/package-windows-bundle.sh) · [`uninstall-windows-app.ps1`](scripts/uninstall-windows-app.ps1) |
| **macOS (Local)** | `pnpm install:mac-app` (or `Install OpenMechanic.command` from `.dmg`) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#3-macos-native-app--launchagent) · [`build-mac-dmg.sh`](scripts/build-mac-dmg.sh) · [`uninstall-mac-app.sh`](scripts/uninstall-mac-app.sh) |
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
