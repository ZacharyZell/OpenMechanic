# OpenMechanic

An all-in-one, self-hostable and cloud-ready open-source **Shop Management System (SMS)**, **Bay Digital Vehicle Inspection (DVI) PWA**, and **Parts Procurement & Core-Return Ledger** for independent automotive repair shops.

## Architecture & Key Decisions

- **Self-Hosted Docker Compose Day-1 Priority + Cloud Parity:** Single-command self-hosted stack (`PostgreSQL 17`, `Valkey 8`, `Garage S3`, `Caddy 2`) sharing the exact same `FORCE ROW LEVEL SECURITY` + transaction-scoped `withTenantTx` isolation used in cloud multi-tenant deployments.
- **Zero-Config Customer Approvals:** Customers review and sign estimates via cryptographically scoped magic links (`/approve/:token`) with **OS Share / copy-link** enabled by default and optional **BYO Twilio** SMS delivery.
- **Exact Integer-Cent Finance Engine:** All pricing, tiered/compound parts matrices, hierarchical labor rates, split state taxability, and BAR-compliant estimate revision locks execute in deterministic `bigint` cents inside `@openmechanic/finance`.
- **Clean Open Vehicle Data & Pluggable Adapters:** Built-in NHTSA vPIC / Recalls / ODI TSB integration and manual/CSV parts workflows, with an `Apache-2.0` contracts SDK (`packages/contracts`) for out-of-process partner adapters (`apps/adapters/*`).

## Monorepo Layout

```text
OpenMechanic/
├── apps/                 # Application services (api, worker, web, adapters)
├── packages/
│   ├── contracts/        # [Apache-2.0] Zod schemas, state enums, adapter interfaces
│   ├── finance/          # [AGPL-3.0-only] Exact bigint cent math, matrices, tax engine
│   └── db/               # [AGPL-3.0-only] PostgreSQL 17 migrations, RLS, Drizzle schema
├── tests/
│   └── rls/              # Cross-tenant RLS penetration & invariant tests
├── deploy/               # Self-hosted Docker Compose & Caddy configuration
└── docs/                 # Stage 1 research & Gate 1 architecture plan
```

## Getting Started

Prerequisites: **Node.js >= 22**, **pnpm >= 10** (tested on `v22.23.5` / `pnpm 12.23.0`), and **PostgreSQL 17** (or Docker Compose).

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## Licensing & Contributing

- **Core Platform** (`apps/*`, `packages/finance`, `packages/db`): [`AGPL-3.0-only`](./LICENSE)
- **Contracts & Adapter SDK** (`packages/contracts`): [`Apache-2.0`](./packages/contracts/LICENSE)
- **Contributions:** Governed by the Developer Certificate of Origin (`Signed-off-by`) and our strict anti-IP / anti-scraping policy in [CONTRIBUTING.md](./CONTRIBUTING.md).
