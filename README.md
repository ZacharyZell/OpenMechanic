# OpenMechanic

An all-in-one, self-hostable and cloud-ready open-source **Shop Management System (SMS)**, **Bay Digital Vehicle Inspection (DVI) PWA**, **Customer Approval & Payment Portal**, and **Parts Procurement & Core-Return Ledger** for independent automotive repair shops.

> **Release V1.4 (`v0.4.0`) — Revenue, Retention & Shop-Floor Ops** — Builds on V1.3 (`v0.3.0`) Windows 10/11 & macOS desktop installers, Genuine Motors demo, BYO encrypted integrations, vendor catalog CSV import, VIN barcode scanning, and 2" × 1" thermal stickers with **Service Retention & Declined-Work Follow-Ups** (`/counter/followups`), **Public Online Service Booking** (`/book/:slug` + `/counter/schedule` request queue), **Live Bay Timeclock & Tech Efficiency** (`/counter/reports` + Bay DVI live timer), and **SHA-256 Verified Shop Backups & Dry-Run Restore** (`/counter/settings` Backups tab).

---

## Live Demo: Genuine Motors (Novato, CA)

Running any local or Docker setup initializes a realistic, multi-role demo environment for **Genuine Motors** (`68 Hamilton Dr, Suite H, Novato, CA 94949` · California BAR `ARD-00294812` / EPA `CAL000492811` · public booking link `/book/genuine-motors`) alongside an isolated second tenant (**Hudson Valley Motors**, `NY_82`) to verify `FORCE ROW LEVEL SECURITY` isolation:

- **100+ Realistic Repair Orders** spanning `INTAKE`, `INSPECTION`, `AWAITING_AUTH`, `WAITING_PARTS`, `IN_BAY`, `QC_ROAD_TEST`, `READY_PICKUP`, `INVOICED`, and `CLOSED` workflow lanes (including a 50-line-item stress-tested RO).
- **27-Point Safety & Electrical DVI** with bay tablet offline-first IndexedDB media outbox, live technician timeclock & flagged-vs-clocked efficiency pill, and voice-friendly checklist controls.
- **Zero-Config Customer Magic-Link Portal & Public Booking** (`/approve/:token` for line-item approve/decline & digital signature; `/book/genuine-motors` for 7-day slot requests synced to `/counter/schedule`).
- **Retention Follow-Ups, Financial Reports & Verified Backups** (`/counter/followups` declined-job & due-service pipeline with `sms:` / Twilio outreach, `/counter/reports` live tech efficiency & GP% analytics in `bigint` cents, and `/counter/settings` SHA-256 backup snapshots & dry-run restore).

**Demo Credentials (`ENABLE_DEMO_LOGIN=true`):**
- **Service Advisor (Counter):** `advisor@shopa.local` / `demo1234`
- **Technician (Bay DVI PWA):** `tech@shopa.local` / `demo1234`

---

## Screenshots

### Service Counter Dispatch & Repair Orders (Daylight & Under-Lift Themes)

| Daylight Light Theme | Under-Lift Dark Theme |
| --- | --- |
| ![Service Counter Daylight](docs/screenshots/full-counter-daylight.png) | ![Service Counter Under-Lift](docs/screenshots/full-counter-underlift.png) |

### Bay DVI Tablet, Customer Portal, Schedule & Reports

| Bay Digital Vehicle Inspection | Customer Approval Portal |
| --- | --- |
| ![Bay DVI Daylight](docs/screenshots/full-bay-daylight.png) | ![Customer Portal Daylight](docs/screenshots/full-portal-daylight.png) |

| Shop Schedule & Comms | Financial & GP% Reports |
| --- | --- |
| ![Shop Schedule Daylight](docs/screenshots/full-schedule-daylight.png) | ![Financial Reports Daylight](docs/screenshots/full-reports-daylight.png) |

### Statutory CA BAR Print Estimate / Invoice (Zero Cost/GP% Leakage)

![CA BAR Print Estimate](docs/screenshots/Z10-PRINT-BAR.png)

---

## Quick Start

Prerequisites for native builds: **Node.js >= 22**, **pnpm >= 10** (`pnpm@12.23.0`), and **PostgreSQL 17** (or Docker Compose).

| Platform | Install / Launch | Guide & Uninstall |
| --- | --- | --- |
| **Windows 10/11** | `powershell -ExecutionPolicy Bypass -File scripts\install-windows-app.ps1` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#2-windows-1011-native-app--scheduled-task) · [`uninstall-windows-app.ps1`](scripts/uninstall-windows-app.ps1) |
| **macOS** | `pnpm install:mac-app` (creates `/Applications/OpenMechanic.app` + LaunchAgent) | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#3-macos-native-app--launchagent) · [`uninstall-mac-app.sh`](scripts/uninstall-mac-app.sh) |
| **iOS / Android + Tailscale** | Install PWA over LAN Caddy HTTPS or `tailscale serve` | [Cross-Platform Guide](docs/CROSS-PLATFORM.md#4-ios-ipados-android-pwa-public-booking--tailscale-setup) |
| **Docker Compose** | `cp deploy/.env.example deploy/.env && docker compose -f deploy/compose.yaml up -d` | [`deploy/compose.yaml`](deploy/compose.yaml) · [`deploy/.env.example`](deploy/.env.example) |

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
