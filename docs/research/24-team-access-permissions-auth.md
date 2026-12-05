# OpenMechanic V1.27 Research: Team, Employee Profiles, Staff Login & Granular Permissions

**Owner:** `v127-researcher`  
**Target Artifact:** `docs/research/24-team-access-permissions-auth.md`  
**Audience:** `@v127-architect`, `@coordinator`, and V1.27 Engineering Swarm  
**Scope:** Stage 1 codebase & security research covering (1) full API route permission audit and 16-capability plain-English permission catalog, (2) auth/session/RLS/test-suite compatibility audit for live session verification, (3) OWASP & NIST SP 800-63B security architecture (Bay PINs, hashed invites, temp passwords, audit hygiene, last-owner & anti-privilege-escalation), and (4) web UI touchpoints and strict seed/contracts/bundler invariants.

---

## Executive Summary

OpenMechanic already seeds 6 system roles (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `TECH`, `BOOKKEEPER`) in `roles` (`packages/db/migrations/0001_initial_schema.sql:91-127`), stores per-shop memberships in `user_shop_roles`, and includes an unused `users.pin_hash TEXT` column and `roles.permissions_jsonb JSONB` column. However, an audit of all **44 route modules** in `apps/api/src/routes/*.ts` and `apps/api/src/auth.ts` reveals five structural gaps that V1.27 must close:

1. **Inconsistent & Coarse Route Enforcement:** Out of ~230 authenticated endpoints, only ~85 currently call `requireRoles(...)` or check `session.roleCode`. High-risk financial/operational modules—notably `invoices-exports.ts` (finalize, payment, **void**, accounting/backup exports), `parts.ts` (inventory adjustments, PO submit/receive), `crm.ts` (batch payments), `stripe-terminal.ts`, `reports.ts` (`kpi`, `ar-aging`, `trends`, `advisor-performance`), and `repair-orders.ts` (line-item pricing/discounts/authorizations)—only call `requireAuth(...)`, allowing any logged-in `TECH` to invoke them.
2. **Stateless Session Tokens With Zero Live Revocation:** `apps/api/src/auth.ts:72-162` signs a 7-day (`604800`s) HMAC-SHA256 cookie/Bearer payload (`AuthSession`) and verifies it synchronously with no database check. Deactivating a user (`users.is_active = false`), resetting a password, or changing a role/permission override does **not** revoke active sessions until the 7-day `exp` expires.
3. **Zero Team Lifecycle Endpoints:** `settings.ts` only exposes read-only `GET /v1/team` and `PATCH /v1/shop/mechanics/:userId` (public directory profiles). There are no endpoints to invite staff, issue temporary passwords, force password rotation (`must_change_password`), set/clear Bay PINs, customize per-user permission overrides, or deactivate/reactivate employees.
4. **Cross-Shop `users` RLS Write Boundary:** In `packages/db/migrations/0002_rls_and_triggers.sql:96-118`, `users` allows `SELECT` for any member holding a `user_shop_roles` row in `app.current_shop_id`, **but `INSERT`/`UPDATE`/`DELETE` on `users` requires `users.shop_id = current_shop_id`**. Multi-shop staff whose home `users.shop_id` is Shop A cannot have `users` mutated directly under Shop B's `withTenantTx`.
5. **100% Real-PG17 Test Compatibility:** Auditing all **26** `apps/api/tests/*.test.ts` suites, **4** `tests/rls/*.test.ts` suites, and `packages/db/src/client.test.ts` confirms **zero** tests pass synthetic/non-DB `userId`s into `signSessionToken` or custom `AUTH` helpers—every API test boots PG17, runs `seedTwoShops()`, and logs in via `POST /v1/auth/login`.

---

## 1. Route Permission Audit & Granular Permission Catalog

### 1.1 Existing Route Role-Enforcement Audit (`apps/api/src/routes/*.ts`)

The table below documents every route module that currently calls `requireRoles(...)`, checks `session.roleCode`, or exposes sensitive operations with only `requireAuth(...)`:

| Route File | Current Enforcement Observed | Gaps / Notes for V1.27 |
| :--- | :--- | :--- |
| `auth.ts` | `POST /v1/auth/login` (public), `POST /v1/auth/logout` (clears cookie), `GET /v1/auth/me` (`requireAuth`), `POST /v1/auth/switch-shop` (`requireAuth`). | Add `POST /v1/auth/pin-login`, `POST /v1/auth/change-password`, `GET /v1/auth/invites/:token` (or `/v1/public/staff-invites/:token`), `POST /v1/auth/accept-invite`. Return `must_change_password` + `effective_permissions` from `/login` and `/me`. |
| `setup.ts` | `GET /v1/public/bootstrap-status`, `POST /v1/public/bootstrap` (public); `POST /v1/shops` (`requireRoles(['OWNER'])` + DB check `r.code = 'OWNER'`). | `POST /v1/shops` MUST remain hard-gated `OWNER`-only (non-delegable). |
| `settings.ts` | `POST/DELETE /v1/shop/logo`, `PATCH /v1/shop/mechanics/:userId`, `PATCH /v1/shop/reviews/:id` (`['OWNER', 'MANAGER']`); `PATCH /v1/shop/settings` (`session.roleCode === 'TECH'` -> 403); `GET /v1/team` (masks rates unless `OWNER \| MANAGER \| BOOKKEEPER`); `GET /v1/shop/settings`, `GET /v1/shop/network-info`, `GET /v1/shop/mechanics`, `GET /v1/shop/reviews`, `POST/PATCH/DELETE /v1/canned-jobs` (`requireAuth` only). | `POST/PATCH/DELETE /v1/canned-jobs` should require `shop.settings_edit` (or `ro.estimate_write`); `PATCH /v1/shop/settings` should migrate from `roleCode !== 'TECH'` to `shop.settings_edit` (protecting `BOOKKEEPER`/`PARTS_MANAGER` from unintended shop tax/matrix edits unless granted). Keep `GET /v1/team` readable for roster display while masking pay rates behind `payroll.view_rates`. |
| `team.ts` *(new)* | To be created in V1.27 (`registerTeamRoutes`). | Gate all team write/invite/PIN/temp-password/role-override/deactivate endpoints behind `team.manage`, plus strict anti-privilege-escalation and last-owner guards. |
| `payroll.ts` | Read endpoints (`GET /settings`, `GET /pay-plans`, `GET /periods`, `GET /periods/:id`, `GET /periods/:id/export`, `GET /timecard-grid`, `GET /pto/profiles`, `GET /pto/requests`, `GET /periods/:id/adp.csv`, `GET /periods/:id/qbd-journal`): `['OWNER', 'MANAGER', 'BOOKKEEPER']`. Write settings/plans/periods (`PUT /settings`, `PUT /pay-plans`, `POST /periods`, `PATCH /lines/:lineId`, `POST /approve`, `POST /lock`, `POST /void`): `['OWNER', 'MANAGER']`. Timecard/PTO write (`PATCH/POST /time-entries`, `PUT /pto/profiles`, `POST /pto/run-jan1-sick-reset`, `POST /pto/accrue-vacation`, `POST /pto/requests/:id/decision`): `['OWNER', 'MANAGER', 'BOOKKEEPER']`. Self-service (`GET /v1/payroll/my-stubs*`): `requireAuth`. | Split cleanly into `payroll.view_rates` (reads/exports), `payroll.run_approve` (settings, pay plans, periods, timecard/PTO admin), and self-service (`my-stubs` remains open to all active authenticated staff for own rows only). |
| `closeout.ts` | All 7 routes (`GET/PUT /v1/closeout/settings`, `GET /v1/closeout`, `POST /v1/closeout/ro/:roId/audit`, `POST /v1/closeout/:date/close`, `GET /v1/closeout/:date/deposit.iif`, `GET /v1/closeout/:date/deposit.csv`): `['OWNER', 'MANAGER', 'BOOKKEEPER']`; `resolve_flag = true` on `POST /ro/:roId/audit` additionally calls `requireRoles(['OWNER', 'MANAGER'])`. | Map all 7 routes to `accounting.closeout_tax`, and keep `resolve_flag = true` restricted to `OWNER`/`MANAGER` (or `closeout.flag_resolve` / `payroll.run_approve` — recommend explicit check so `BOOKKEEPER` cannot resolve their own owner-flagged RO). |
| `reports.ts` | `GET /payroll` & `GET /payroll.csv`: `['OWNER', 'MANAGER', 'BOOKKEEPER', 'SERVICE_ADVISOR']` (rate fields masked unless `OWNER \| MANAGER \| BOOKKEEPER`); `GET /sales-tax`: `['OWNER', 'MANAGER', 'BOOKKEEPER', 'SERVICE_ADVISOR']`; `GET /org-rollup`: `['OWNER']`; `GET /tech-efficiency`: `requireAuth` (scopes `TECH` to self); `GET /kpi`, `GET /ar-aging`, `GET /trends`, `GET /advisor-performance`: `requireAuth` only. | Gate `kpi`, `ar-aging`, `trends`, `advisor-performance` with `reports.financial_view`; gate `sales-tax` with `accounting.closeout_tax` (or `reports.financial_view` + `SERVICE_ADVISOR` compatibility); gate `payroll`/`payroll.csv` with `reports.financial_view` + rate masking via `payroll.view_rates`; keep `org-rollup` on `OWNER` / `enterprise.rollup_transfers`. |
| `backups.ts` | All 6 routes (`GET /`, `POST /`, `GET /:id/download`, `POST /:id/verify`, `POST /restore-preview`, `POST /restore`): `['OWNER', 'MANAGER']`. | Map to `shop.backups_import`. (Consider keeping destructive `POST /restore` `OWNER \| MANAGER` or `shop.backups_import`). |
| `golive.ts` | `GET /readiness`, `POST /import-dry-run`, `GET /print-calibration/:format`: `GOLIVE_READ_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR, PARTS_MANAGER, BOOKKEEPER`); `POST /backup-drill`: `BACKUP_DRILL_ROLES` (`OWNER, MANAGER`). | `backup-drill` -> `shop.backups_import`; readiness/calibration -> `shop.settings_edit` or `GOLIVE_READ_ROLES` (`TECH` still 403 per `golive.test.ts` & `v125.test.ts`). |
| `repair-orders.ts` | Only `POST /v1/repair-orders/:id/apply-promo` calls `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`. All other 15 routes (`GET /dispatch`, `GET /repair-orders/:id`, `PATCH /repair-orders/:id`, `POST/PATCH /jobs`, `POST/PATCH/DELETE /line-items`, `POST /apply-canned-job`, `POST /revisions`, `GET /approval-preview`, `POST /reissue-approval-link`, `POST /authorizations`) only call `requireAuth`. | `GET /dispatch`, `GET /repair-orders/:id`, `GET /safety-alerts`, `GET /canned-jobs` stay open to all active staff (Bay techs read ROs). Write routes (`PATCH /repair-orders/:id`, `jobs`, `line-items`, `apply-canned-job`, `revisions`, `reissue-approval-link`, `authorizations`) -> `ro.estimate_write`; `apply-promo` and discount lines (`line_type === 'DISCOUNT'` or `discount_cents > 0`) -> `ro.discounts_apply`. |
| `invoices-exports.ts` | **All 9 routes only call `requireAuth` (or proxy `app.inject`):** `GET /v1/invoices/:id`, `POST /v1/repair-orders/:id/finalize-invoice`, `POST /v1/invoices/:id/payments`, `POST /v1/invoices/:id/void`, `GET /v1/exports/accounting.csv`, `GET /v1/exports/accounting.iif`, `GET /v1/exports/shop-backup.json`, `GET /v1/exports/accounting`, `GET /v1/exports/backup`. | **Critical gap:** `GET /invoices/:id` -> `reports.financial_view`; `finalize-invoice` & `payments` -> `billing.invoice_collect`; `void` -> `billing.void_refund`; `accounting.csv`/`.iif`/`/accounting` -> `accounting.closeout_tax`; `shop-backup.json`/`/backup` -> `shop.backups_import`. |
| `intake.ts` | All 5 routes (`POST /vin-decode`, `POST /customers`, `GET /vehicles`, `POST /vehicles`, `POST /repair-orders`) only call `requireAuth`. | `POST /vin-decode` & `GET /vehicles` stay open to all active staff (`BayWorkbench.tsx` calls `intakeApi.decodeVin` for safety alerts & VIN barcode scan!). `POST /customers`, `POST /vehicles`, `POST /repair-orders` -> `ro.estimate_write`. |
| `crm.ts` | All 7 routes (`GET /customers`, `GET /customers/:id/timeline`, `GET /vehicles/:id/history`, `PATCH /vehicles/:id`, `POST /repair-orders/:id/requote-declined`, `GET /customers/:id/statement`, `POST /customers/:id/batch-payment`) only call `requireAuth`. | `PATCH /vehicles/:id` & `POST /requote-declined` -> `ro.estimate_write`; `GET /statement` -> `reports.financial_view`; `POST /batch-payment` -> `billing.invoice_collect`. |
| `stripe-terminal.ts` | All 3 routes (`connection-token`, `payment-intent`, `collect`) only call `requireAuth`. | Gate behind `billing.invoice_collect`. |
| `parts.ts` | All 14 routes (`GET/POST /inventory`, `GET /vendors`, `POST /inventory/:id/adjust`, `POST /cycle-counts`, `GET /movements`, `GET/POST /purchase-orders`, `POST /:id/submit`, `POST /:id/receive`, `GET/PATCH /core-returns`, `GET/PATCH /delivery`) only call `requireAuth`. | Reads (`GET /inventory`, `GET /vendors`, `GET /purchase-orders`, `GET /core-returns`, `GET /delivery`) stay open for counter/bay visibility; `POST /inventory`, `adjust`, `cycle-counts` -> `parts.inventory_manage`; `POST /purchase-orders`, `submit`, `receive`, `PATCH /delivery` -> `parts.po_order_receive`; `PATCH /core-returns/:id` -> `parts.cores_rma_sublets`. |
| `tires.ts` | `GET /v1/tires/dot-registrations` (`requireAuth`), `POST` & `PATCH` (`requireAuth` only). | Write routes (`POST`, `PATCH`) -> `parts.inventory_manage` (or `ro.estimate_write`). |
| `catalog.ts`, `marketplace.ts`, `wholesaler-punchout.ts` | `marketplace.ts` (`POST /branches`, `POST /interchange`) & `wholesaler-punchout.ts` (`POST /sessions`, `POST /sessions/:id/import`) call `requireRoles(['OWNER', 'MANAGER', 'PARTS_MANAGER', 'SERVICE_ADVISOR'])`. `POST /marketplace/orders` & `catalog.ts` (`POST /catalog/import`) only call `requireAuth`. | `catalog/import`, `branches`, `interchange` -> `parts.inventory_manage`; `marketplace/orders`, `punchout/sessions`, `punchout/import` -> `parts.po_order_receive`. |
| `warranty-cores-sublets.ts` | `CORE_RMA_SUBLET_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR, PARTS_MANAGER, BOOKKEEPER`); `WARRANTY_CLAIM_WRITE_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR, BOOKKEEPER`); `GET` routes `requireAuth`. | Map writes to `parts.cores_rma_sublets` (note `split-pay` also touches billing/accounting—can require `parts.cores_rma_sublets`). |
| `accounting-sync.ts` | `POST /qbo/oauth/start`, `GET /callback`, `POST /disconnect`, `GET /accounts`, `PUT /settings`, `POST /sync`, `POST /pull` call `requireRoles(['OWNER', 'MANAGER', 'SERVICE_ADVISOR'])`. `GET /config`, `/settings`, `/status` are `requireAuth`. | `oauth/start`, `callback`, `disconnect`, `PUT /settings` -> `shop.integrations_manage`; `GET /accounts`, `POST /sync`, `POST /pull` -> `accounting.closeout_tax`. *(Keep `SERVICE_ADVISOR` compatibility in default role matrix or check existing `v115.test.ts`!).* |
| `integrations.ts` | `PUT/DELETE /v1/shop/integrations/:provider` (`['OWNER', 'MANAGER', 'SERVICE_ADVISOR']`); `GET` (`requireAuth`). | `PUT/DELETE` -> `shop.integrations_manage`. |
| `import.ts` | `GET /presets`, `POST /dry-run`, `POST /commit` (`['OWNER', 'MANAGER', 'SERVICE_ADVISOR', 'PARTS_MANAGER', 'BOOKKEEPER']`); `GET /legacy-archive` (`requireAuth`). | `dry-run` & `commit` -> `shop.backups_import` (keep `v125.test.ts` `TECH` 403!). |
| `enterprise.ts` | `ROLLUP_ALLOWED_ROLES` (`OWNER, MANAGER, BOOKKEEPER, PARTS_MANAGER`), `TRANSFER_READ_ROLES` (+ `SERVICE_ADVISOR`), `TRANSFER_CREATE_ROLES` (`OWNER, MANAGER, PARTS_MANAGER, SERVICE_ADVISOR`), `TRANSFER_ACTION_ROLES` (`OWNER, MANAGER, PARTS_MANAGER`), plus `assertNotTechnician`. | Map to `enterprise.rollup_transfers` (preserving per-shop role resolution across origin/destination shops in `get_user_org_authorized_shops`). |
| `fleet-portal.ts` | `STAFF_FLEET_MANAGER_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR`), `STAFF_BILLING_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR, BOOKKEEPER`); `GET /accounts/:customerId` gates billing summary via `STAFF_BILLING_ROLES`. | Fleet enable/PM rules -> `ro.estimate_write`; fleet billing policy & portal tokens -> `billing.invoice_collect`; billing summary visibility -> `reports.financial_view`. |
| `kiosk-loaners-shuttle.ts` | `KIOSK_STAFF_WRITE_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR`), `LOANER_ADMIN_WRITE_ROLES` (`OWNER, MANAGER, SERVICE_ADVISOR, BOOKKEEPER`), `PATCH /shuttle/requests/:id/status` (`requireAuth`, allows `TECH` driver). | Kiosk/loaner writes -> `ro.estimate_write` / `billing.invoice_collect`; keep `PATCH /shuttle/requests/:id/status` open to all active staff. |
| `campaigns.ts`, `retention.ts`, `schedule-comms.ts` | `campaigns.ts` writes (`OWNER, MANAGER, SERVICE_ADVISOR`); `retention.ts` & `schedule-comms.ts` (`requireAuth`). | Map campaign/retention/comms writes to `ro.estimate_write` (or allow `SERVICE_ADVISOR`+); reads remain open to counter staff. |
| `scheduler.ts` | `PUT /business-hours`, `POST/DELETE /exceptions`, `PUT /employees/:userId/weekly-schedule`, `PATCH /time-off/:id/review` (`['OWNER', 'MANAGER']`); `POST /time-off` allows self for anyone, other `user_id` only for `OWNER \| MANAGER`. | Map shop schedule/time-off review writes to `shop.settings_edit` (or `team.manage` for employee schedules/time-off approvals); keep `POST /time-off` self-service for all staff. |
| `onboarding.ts` | `GET /state` (`OWNER, MANAGER, SERVICE_ADVISOR`); `PATCH /state`, `POST /starter-packs`, `POST /complete`, `POST /reset` (`OWNER, MANAGER`). | Write endpoints -> `shop.settings_edit`. |
| `data-hub.ts` | `POST /nhtsa/sync` (`OWNER, MANAGER, SERVICE_ADVISOR, PARTS_MANAGER`); `GET/PUT /nhtsa/schedule` (`PUT` is `OWNER, MANAGER, SERVICE_ADVISOR`). | `nhtsa/sync` & `PUT /nhtsa/schedule` -> `shop.settings_edit` (read endpoints stay open to all staff). |
| `bay-timecard.ts`, `dvi-media.ts`, `obd-scans.ts`, `repair-info.ts`, `manuals.ts`, `job-intel.ts`, `vehicle-specs.ts`, `print.ts`, `role-onboarding.ts` | `requireAuth` (except `PATCH /v1/tech/time-entries/:entryId` which checks `OWNER \| MANAGER` when editing another tech's entry). | **Base staff / Bay floor capabilities:** keep open to all active staff (except editing *another* tech's time entry requires `payroll.run_approve`). |
| `booking.ts`, `drivers.ts`, `portal.ts`, `webhooks.ts` | Public / token-authenticated / HMAC-webhook routes (`auth=False`). | Unchanged—bypass staff session enforcement. |

---

### 1.2 Plain-English Granular Permission Catalog (16 Capabilities)

All shop actions map cleanly into **16 plain-English capabilities** grouped across four operational domains. Notice that **base Bay/Self-Service actions** (view assigned ROs/bay queue, clock in/out & breaks, submit DVIs/media/OBD scans, read repair info/specs, view own pay stubs & PTO balances, submit own time-off/PTO requests) are inherent to every active authenticated staff account and do not require an elevated toggle.

#### Group 1: Counter & Pricing
| Key | Plain-English Label | Description & Covered Routes |
| :--- | :--- | :--- |
| `ro.estimate_write` | **Write Estimates & Manage ROs** | Create customers/vehicles/ROs, add/edit jobs & non-discount line items, build/send estimate revisions, record customer authorizations, manage appointments/SMS/kiosk/loaners/campaigns/fleet PM rules (`intake.ts`, `repair-orders.ts`, `crm.ts`, `schedule-comms.ts`, `kiosk-loaners-shuttle.ts`, `fleet-portal.ts`, `campaigns.ts`, `retention.ts`). |
| `ro.discounts_apply` | **Apply Discounts & Promo Coupons** | Apply promo codes (`POST /v1/repair-orders/:id/apply-promo`) and add/edit `DISCOUNT` line items or positive `discount_cents` on RO lines (`repair-orders.ts`). |
| `billing.invoice_collect` | **Finalize Invoices & Take Payments** | Finalize BAR invoices, record RO/batch payments, run Stripe Terminal intents/collections, and manage fleet billing policies/portal tokens (`invoices-exports.ts`, `crm.ts`, `stripe-terminal.ts`, `fleet-portal.ts`). |
| `billing.void_refund` | **Void Invoices & Issue Credits** | Void finalized invoices (`POST /v1/invoices/:id/void`) and execute high-risk billing reversals. |

#### Group 2: Parts & Inventory
| Key | Plain-English Label | Description & Covered Routes |
| :--- | :--- | :--- |
| `parts.inventory_manage` | **Manage Stock & Pricing Catalogs** | Create/adjust inventory SKUs, run cycle counts, log DOT tires, import vendor CSV catalogs, manage supplier branches & interchange (`parts.ts`, `tires.ts`, `catalog.ts`, `marketplace.ts`). |
| `parts.po_order_receive` | **Order & Receive Parts (POs)** | Create, submit, receive, and track purchase orders, marketplace orders, and wholesaler punchout sessions/imports (`parts.ts`, `marketplace.ts`, `wholesaler-punchout.ts`). |
| `parts.cores_rma_sublets` | **Handle Cores, RMAs, Warranties & Sublets** | Manage customer/vendor core returns, defective RMAs, warranty claims/split-pay, and sublet work orders (`parts.ts`, `warranty-cores-sublets.ts`). |

#### Group 3: Accounting & Payroll
| Key | Plain-English Label | Description & Covered Routes |
| :--- | :--- | :--- |
| `reports.financial_view` | **View Sales, A/R & Shop Reports** | View invoices, customer statements, KPI/AR aging/trends/advisor reports, and non-rate payroll summary metrics (`invoices-exports.ts`, `crm.ts`, `reports.ts`, `fleet-portal.ts`). |
| `accounting.closeout_tax` | **Daily Closeout, Sales Tax & Accounting Sync** | Run daily closeout, audit ROs, close batches, export deposit/accounting CSV/IIF, view CDTFA sales tax reports, and run QuickBooks Online sync/pull (`closeout.ts`, `reports.ts`, `invoices-exports.ts`, `accounting-sync.ts`). *(Resolving owner-flagged ROs additionally remains `OWNER \| MANAGER`.)* |
| `payroll.view_rates` | **View Staff Pay Rates & Payroll Exports** | See employee hourly/flat rates on `GET /v1/team` and `/v1/reports/payroll`, view pay plans, payroll periods, timecard grid, PTO balances, and export ADP/QBD payroll files (`settings.ts`, `reports.ts`, `payroll.ts`). |
| `payroll.run_approve` | **Edit Timecards, PTO & Approve Payroll** | Configure payroll settings/pay plans, create/adjust/approve/lock/void payroll periods, edit any tech's time entries, and approve/reset/accrue PTO (`payroll.ts`, `bay-timecard.ts`). |
| `enterprise.rollup_transfers` | **Multi-Location Rollups & Stock Transfers** | View cross-shop executive rollups (`GET /v1/enterprise/rollup`) and create/approve/ship/receive/cancel inter-shop stock transfers (`enterprise.ts`). *(Note: `GET /v1/reports/org-rollup` remains `OWNER`-only unless explicitly broadened.)* |

#### Group 4: Shop Admin
| Key | Plain-English Label | Description & Covered Routes |
| :--- | :--- | :--- |
| `shop.settings_edit` | **Edit Shop Settings, Matrices & Hours** | Update shop profile, BAR disclosures, logo, tax/labor/parts matrices, canned jobs, mechanic directory profiles, review replies, business hours/schedules/time-off approvals, onboarding wizard, and NHTSA sync schedules (`settings.ts`, `scheduler.ts`, `onboarding.ts`, `data-hub.ts`, `golive.ts`). |
| `shop.integrations_manage` | **Manage API Keys & Integrations** | Connect/disconnect encrypted BYO credentials for Twilio, Stripe, PartsTech, Worldpac, Nexpart, and QuickBooks OAuth (`integrations.ts`, `accounting-sync.ts`). |
| `shop.backups_import` | **Backups, Restores & Bulk Data Import** | Create, download, verify, preview, and restore shop backups, run backup drills, export full JSON backup, and dry-run/commit CSV imports (`backups.ts`, `golive.ts`, `invoices-exports.ts`, `import.ts`). |
| `team.manage` | **Manage Team, Roles, Logins & PINs** | Invite new staff, assign/edit roles and per-user permission overrides, issue temporary passwords, set/clear Bay PINs, and deactivate/reactivate staff (`routes/team.ts`). *(Cannot touch `OWNER` accounts or grant `OWNER` role unless caller is `OWNER`.)* |

### 1.3 Default Role Permission Matrix

This default matrix preserves **100% backward compatibility** with every existing `requireRoles(...)` check and every existing API/E2E test assertion:

| Capability | `OWNER` | `MANAGER` | `SERVICE_ADVISOR` | `PARTS_MANAGER` | `BOOKKEEPER` | `TECH` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `ro.estimate_write` | ✓ | ✓ | ✓ | — | — | — |
| `ro.discounts_apply` | ✓ | ✓ | ✓ | — | — | — |
| `billing.invoice_collect` | ✓ | ✓ | ✓ | — | ✓ | — |
| `billing.void_refund` | ✓ | ✓ | — | — | — | — |
| `parts.inventory_manage` | ✓ | ✓ | ✓ | ✓ | — | — |
| `parts.po_order_receive` | ✓ | ✓ | ✓ | ✓ | — | — |
| `parts.cores_rma_sublets` | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `reports.financial_view` | ✓ | ✓ | ✓ | — | ✓ | — |
| `accounting.closeout_tax` | ✓ | ✓ | ✓* | — | ✓ | — |
| `payroll.view_rates` | ✓ | ✓ | — | — | ✓ | — |
| `payroll.run_approve` | ✓ | ✓ | — | — | ✓** | — |
| `enterprise.rollup_transfers` | ✓ | ✓ | ✓*** | ✓ | ✓*** | — |
| `shop.settings_edit` | ✓ | ✓ | ✓* | — | — | — |
| `shop.integrations_manage` | ✓ | ✓ | ✓* | — | — | — |
| `shop.backups_import` | ✓ | ✓ | — | — | — | — |
| `team.manage` | ✓ | ✓ | — | — | — | — |

> **Compatibility notes on `*` / `**` / `***`:**
> - `*`: Existing `accounting-sync.ts`, `integrations.ts`, `reports.ts` (`/sales-tax`), and `settings.ts` (`PATCH /shop/settings`) currently allow `SERVICE_ADVISOR` (tested in `v115.test.ts` and `stage3.test.ts`). Keeping `SERVICE_ADVISOR` allowed by default for `accounting.closeout_tax` (or keeping `GET /reports/sales-tax` & QBO sync compatible while `closeout.ts` checks `OWNER/MANAGER/BOOKKEEPER`) prevents breaking existing advisor integration tests.
> - `**`: In `payroll.ts`, `BOOKKEEPER` can currently edit timecards & manage PTO (`timecard-grid`, `time-entries`, `pto/*`) while `OWNER \| MANAGER` are required for `PUT /settings`, `PUT /pay-plans`, `POST /periods`, `approve`, `lock`, `void`. Keep that distinction cleanly (either a `payroll.periods_lock` split or a role check on period finalization) so `v118.test.ts` (`403` for `BOOKKEEPER` on `approve/lock/void`) continues to pass!
> - `***`: In `enterprise.ts`, `SERVICE_ADVISOR` can read/create transfers (not `rollup` or `approve/ship/receive`), and `BOOKKEEPER` can read `rollup`/`transfers` (not create/ship). Keep those sub-checks or preserve them alongside `enterprise.rollup_transfers`.
> - **Hard `OWNER`-Only Non-Delegable Actions:** `POST /v1/shops` (`setup.ts:204`), `GET /v1/reports/org-rollup` (`reports.ts:861`), creating/modifying/deactivating an `OWNER`, and resetting an `OWNER`'s password/PIN can **never** be delegated via `permission_overrides`.

---

## 2. Auth, Session, RLS & Synthetic Test Compatibility Audit

### 2.1 Current Auth & RLS Mechanics

1. **Stateless Token Signing (`apps/api/src/auth.ts:10-162`):**
   - `AuthSession` fields: `{ userId, organizationId, shopId, roleCode, email, fullName, exp }` (`SESSION_TTL_SEC = 604800`).
   - Signed with HMAC-SHA256 using `config.sessionSecret`, read from `om_session` HttpOnly cookie (`sameSite: 'lax'`) or `Authorization: Bearer <token>`.
   - `requireAuth(request, config)` is **synchronous** and is called directly inside ~230 route handlers.
2. **Pre-Tenant `SECURITY DEFINER` Helpers (`packages/db/migrations/0002_rls_and_triggers.sql:178-252`):**
   - `public.authenticate_user_lookup(p_email text)` returns `{ user_id, organization_id, default_shop_id, email, password_hash, full_name, is_active, shop_memberships }`.
   - `public.list_user_shops(p_user_id uuid)` returns `{ shop_id, organization_id, shop_name, role_code }` filtered by `u.is_active = true`.
   - Both pin `SET search_path = pg_catalog, public`, `REVOKE ALL ... FROM PUBLIC`, and `GRANT EXECUTE ... TO om_app` (never `om_portal`).
   - **Important Test Guard:** `tests/rls/security-definer-crypto.test.ts:27-58` queries `pg_proc` for the exact 7 existing `SECURITY DEFINER` functions by name (`proname IN (...)` -> `expect(fnRes.rows).toHaveLength(7)`). Adding new `SECURITY DEFINER` functions does **not** break this assertion as long as they also pin `search_path = pg_catalog, public`, revoke `PUBLIC`, and deny `om_portal`.
3. **RLS on `users`, `roles`, `user_shop_roles` (`0002_rls_and_triggers.sql:79-172`):**
   - Outside `withTenantTx` (`app.current_shop_id` unset), `SELECT` on `users`, `roles`, `user_shop_roles` returns **0 rows** under `om_app` (asserted in `tests/rls/rls-penetration.test.ts:235-250`).
   - `users` `UPDATE`/`DELETE` policy is `USING (shop_id = current_shop_id) WITH CHECK (shop_id = current_shop_id)`. A Shop B manager **cannot** directly `UPDATE users` for a multi-shop user whose home `users.shop_id` is Shop A (`0 rows` updated).
   - `user_shop_roles` `FOR ALL` policy is `shop_id = current_shop_id`—so per-shop `role_id`, `permission_overrides_jsonb`, and shop-level active/access state on `user_shop_roles` are cleanly writable inside `withTenantTx(ctx, session.shopId, ...)` even for multi-shop users!

### 2.2 Synthetic Test Compatibility Verification

Audited **every** test file across the repository:
- **`apps/api/tests/*.test.ts` (all 26 files):** `api.test.ts`, `enterprise.test.ts`, `fleet-portal.test.ts`, `golive.test.ts`, `kiosk-loaners-shuttle.test.ts`, `stage3.test.ts`, `v12.test.ts`–`v110.test.ts`, `v112.test.ts`–`v119.test.ts`, `v125.test.ts`, `v126.test.ts`, `warranty-cores-sublets.test.ts`.
  - **Finding:** **0 of 26** files call `signSessionToken(...)` or pass synthetic/non-DB `userId`s. **All 26** spin up an ephemeral PostgreSQL 17 cluster (`initdb` + `pg_ctl`), run `runMigrations(adminPool)` and `seedTwoShops(adminPool)`, and obtain real `om_session` cookies by calling `POST /v1/auth/login`.
- **`tests/rls/*.test.ts` (4 files):** Call `withTenantTx` directly against PG17 using real seeded UUIDs (`pg.seed.advisorAId`, etc.); they do not invoke Fastify routes.
- **`packages/db/src/client.test.ts`:** Uses a mock `Pool` to test `withTenantTx` GUC setup/rollback; does not import `apps/api`.
- **`apps/api/tests/api.test.ts:1147-1189` (`prodBuilt`):** Instantiates a second Fastify app with `NODE_ENV: 'production'` using `appPool` and only hits `/api/v1/health` (unauthenticated).

**Conclusion:** Adding live DB session verification on authenticated routes will **NOT** break any existing synthetic/mock test because none exist!

### 2.3 Recommended Live Verification Architecture (Zero-Friction & Regression-Safe)

To verify `token_version`, `is_active`, `must_change_password`, live `role_code`, and `permission_overrides` on every authenticated request without rewriting ~230 synchronous `requireAuth(request, ctx.config)` call sites:

1. **Extend `AuthSession` (`apps/api/src/auth.ts`):**
   - Add `tokenVersion: number` (`tv`) to `AuthSession` when signing tokens in `login`, `pin-login`, `accept-invite`, `switch-shop`, `bootstrap`, and `change-password`.
   - Attach resolved live state (`effectivePermissions: ReadonlySet<PermissionKey>`, `mustChangePassword: boolean`, `roleCode: RoleCode`) onto a `WeakMap<FastifyRequest, ResolvedAuthContext>` (or Fastify `decorateRequest`) so `requireAuth` stays synchronous and returns the **live-refreshed** `AuthSession` (reflecting any role change immediately without waiting for re-login!).
2. **Add a Dedicated `SECURITY DEFINER` Lookup Helper:**
   - `public.get_session_auth_state(p_user_id uuid, p_shop_id uuid)` (`STABLE`, `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_app`).
   - Joins `users u`, `user_shop_roles usr`, and `roles r` where `u.id = p_user_id AND usr.shop_id = p_shop_id`. Returns `u.is_active`, `u.token_version`, `u.must_change_password`, `u.full_name`, `u.email`, `r.code AS role_code`, `usr.is_active AS membership_active`, `usr.permission_overrides_jsonb`.
   - Using a single `SECURITY DEFINER` `STABLE` lookup works uniformly for routes that open `runTenantTx` AND routes that don't (`GET /v1/auth/me`, `GET /v1/events/stream`, `GET /v1/enterprise/rollup`, `POST /v1/shops`).
3. **Wire Fastify `preHandler` Hook in `apps/api/src/server.ts`:**
   - **Skip DB lookup when unauthenticated:** If `extractSession(request, ctx.config)` is `null`, do nothing (`requireAuth` will throw `401` if the route requires auth, and public routes pass straight through).
   - **Exempt public & lifecycle routes from failing on stale/temp-password sessions:**
     - If route URL (after `rewriteUrl` strips `/api`) starts with `/v1/public/`, `/v1/portal/`, `/v1/webhooks/`, or equals `/v1/health`, `/v1/auth/login`, `/v1/auth/pin-login`, `/v1/auth/accept-invite`, or `/v1/auth/logout`: **do not block** on stale cookies or `must_change_password`.
   - **Live checks for all other requests bearing a valid HMAC token:**
     - Call `get_session_auth_state(session.userId, session.shopId)`.
     - If no row, `!u.is_active`, `!membership_active`, or `(session.tokenVersion ?? 1) !== u.token_version`: throw `401 UNAUTHORIZED` (`SESSION_REVOKED`) and clear `om_session` cookie.
     - If `u.must_change_password === true` and route is NOT `GET /v1/auth/me`, `POST /v1/auth/logout`, or `POST /v1/auth/change-password`: throw `403 PASSWORD_CHANGE_REQUIRED`.
     - Compute `effectivePermissions = resolveEffectivePermissions(liveRoleCode, overridesJsonb)` and store in the request context so `requirePermission(request, '...')` (or `requirePermission(session, '...')`) is synchronous and authoritative.
4. **Preserve Internal `app.inject` Wrappers (`invoices-exports.ts:877-910`):**
   - `GET /v1/exports/accounting` and `GET /v1/exports/backup` forward `cookie`/`authorization` via `app.inject`; because the `preHandler` runs on `app`, both external and internal calls stay consistent.

---

## 3. Security Best Practices (OWASP ASVS / NIST SP 800-63B)

### 3.1 Shop-Floor 4–6 Digit Bay PIN Login

| Control | Standard / Requirement | Concrete Implementation in OpenMechanic |
| :--- | :--- | :--- |
| **Format & Storage** | NIST SP 800-63B §5.1.1 / OWASP ASVS V2.4 | Enforce `^\d{4,6}$` (`4`–`6` numeric digits). Hash with per-user 16-byte random salt via `scryptSync(pin, salt, 64)` (`$scrypt$<salt>$<hex>`, reusing `hashPasswordScrypt`/`verifyPassword` with `timingSafeEqual`). Reject `pin_hash` from all public/team DTOs (`FORBIDDEN_PUBLIC_KEYS` in `packages/contracts/src/virtual-triage.ts:700` already forbids `pin_hash`). |
| **Pre-Auth Zero-PII & Shop Scoping** | OWASP A01 / Zero PII Enumeration | **Never** expose an unauthenticated `GET /v1/public/shops/:slug/staff` endpoint listing employee names, emails, or roles. Require either: **(a)** an active shop-scoped session / paired Bay device context (`shop_id` + `user_id` or `email` + `pin`), **or (b)** on an unauthenticated `/bay` screen, require **Shop Slug/Code + Staff Email (or Employee #) + 4–6 digit PIN**. Never allow PIN-only brute force across all shops or all users without a target identifier. |
| **Rate Limiting & Lockout** | NIST SP 800-63B §5.2.2 (Low-Entropy Secret Throttling) | Persist `pin_failed_attempts INTEGER NOT NULL DEFAULT 0` and `pin_locked_until TIMESTAMPTZ` on `users`. After **5 consecutive failed PIN attempts**, lock PIN login for **15 minutes** (`now() + interval '15 minutes'`) returning `429 PIN_LOCKED` (with `retry_after_seconds`), and reset `pin_failed_attempts = 0, pin_locked_until = NULL` on success. Additionally enforce an in-memory/Valkey per-IP+shop sliding window (e.g. max 15 attempts / 5 min) to stop credential stuffing across users. |
| **Privilege Boundary on PIN Session** | Least Privilege | Tag `AuthSession` with `authMethod: 'PASSWORD' | 'PIN' | 'INVITE'`. Disallow `POST /v1/auth/change-password` from a `'PIN'` session unless `current_password` (the user's real password) is supplied—preventing a stolen 4-digit shop-floor PIN from taking over an email/password account. |

### 3.2 One-Time Hashed Invite Tokens & Temporary Passwords

1. **One-Time Hashed Invite Tokens (`staff_invites` table):**
   - Generate `rawToken = randomBytes(32).toString('base64url')` (256-bit entropy).
   - Store **only** `token_hash = createHash('sha256').update(rawToken).digest()` in `BYTEA NOT NULL UNIQUE` (exact pattern used in `approval_tokens` and `fleet_portal_tokens`).
   - **72-hour expiry** (`expires_at = now() + interval '72 hours'`).
   - **Single-use atomic redemption:** Inside `accept-invite`, execute:
     ```sql
     UPDATE staff_invites
     SET accepted_at = now()
     WHERE token_hash = $1 AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > now()
     RETURNING *
     ```
     so concurrent submissions cannot double-redeem.
   - **Automatic revocation:** Re-issuing an invite for the same `(shop_id, user_id)` or deactivating the user sets `revoked_at = now()` on all prior pending rows (`WHERE accepted_at IS NULL AND revoked_at IS NULL`).
   - **RLS & Helper:** `ENABLE + FORCE ROW LEVEL SECURITY` on `staff_invites` (`om_app` only, zero `om_portal` access), plus `SECURITY DEFINER` `public.resolve_staff_invite_token(p_token_hash bytea)` returning only `{ invite_id, shop_id, shop_name, user_id, email, full_name, role_code, expires_at }` for valid unexpired unrevoked unused tokens.

2. **Temporary Passwords & Forced `must_change_password` Gate:**
   - Enforce NIST SP 800-63B password rules: minimum **8 characters**, maximum **128 characters** (no arbitrary symbol-composition rules that hurt usability; allow spaces/passphrases; reject password equal to email).
   - When an admin creates/resets a temporary password:
     - Hash with `hashPasswordScrypt(tempPassword)` (`$scrypt$...`).
     - Set `must_change_password = true` and increment `token_version = token_version + 1` (immediately invalidating all active sessions for that user).
     - Return the one-time temporary password in the admin response **once** (never persisted in plaintext, never retrievable later).
   - When `must_change_password = true`:
     - Server `preHandler` blocks every authenticated endpoint except `GET /v1/auth/me`, `POST /v1/auth/logout`, and `POST /v1/auth/change-password` with `403 PASSWORD_CHANGE_REQUIRED`.
     - `POST /v1/auth/change-password` verifies `current_password`, validates the new password is `>= 8` chars and differs from `current_password`, stores new `$scrypt$` hash, sets `must_change_password = false`, increments `token_version`, and issues a fresh `om_session` cookie.

### 3.3 `audit_logs` Hygiene

- `audit_logs` is strictly append-only (`REVOKE UPDATE, DELETE ON public.audit_logs FROM om_app` in `0002_rls_and_triggers.sql:34-48`).
- **Hard Secret Redaction Rule:** Never log `password`, `temp_password`, `current_password`, `new_password`, `pin`, `raw_token`, `password_hash`, `pin_hash`, or `token_hash` in `audit_logs.before_jsonb` / `after_jsonb`, Fastify logs, or error details.
- Record only non-secret audit events: `INVITE_STAFF`, `REVOKE_STAFF_INVITE`, `ACCEPT_STAFF_INVITE`, `SET_TEMP_PASSWORD`, `CHANGE_PASSWORD`, `SET_BAY_PIN`, `CLEAR_BAY_PIN`, `UPDATE_STAFF_ROLE_PERMS`, `DEACTIVATE_STAFF`, `REACTIVATE_STAFF`, and `PIN_LOGIN_LOCKED`.

### 3.4 Last-Owner Protection & Anti-Privilege-Escalation

1. **Last-Owner Protection:**
   - Before demoting an `OWNER` (`role_code !== 'OWNER'`), deactivating an `OWNER` (`is_active = false`), or removing an `OWNER` membership from a shop:
     - Lock active `OWNER` memberships for the shop (`SELECT usr.user_id FROM user_shop_roles usr JOIN roles r ON r.id = usr.role_id JOIN users u ON u.id = usr.user_id WHERE usr.shop_id = $1 AND r.code = 'OWNER' AND u.is_active = true FOR UPDATE OF usr`).
     - If the target user is currently an active `OWNER` and the remaining active `OWNER` count after the change would be `0`, throw `409 LAST_OWNER_PROTECTED`.
   - Also block self-deactivation (`targetUserId === session.userId` -> `409 CANNOT_DEACTIVATE_SELF`).
2. **Anti-Privilege-Escalation (`MANAGER` vs `OWNER`):**
   - A `MANAGER` (or any non-`OWNER` granted `team.manage`) MUST get `403 FORBIDDEN` if they attempt to:
     - Invite/create a user with `role_code === 'OWNER'`.
     - Promote any user to `OWNER` or modify/demote an existing `OWNER`.
     - Deactivate/reactivate an `OWNER`, reset an `OWNER`'s temp password, or set/clear an `OWNER`'s Bay PIN.
     - Grant any capability in `permission_overrides` that the caller does not personally hold in their own `effective_permissions`.
   - **Multi-Shop Home-Shop Guard:** If a user's `users.shop_id !== session.shopId` (multi-shop user invited into Shop B), Shop B admins can modify Shop B's `user_shop_roles` (`role_id`, `permission_overrides_jsonb`, shop-level `is_active`), while org-wide `users` credential/profile fields (`password_hash`, `pin_hash`, global `is_active`) can only be mutated by an `OWNER` (via a narrow `SECURITY DEFINER` or home-shop `withTenantTx` check) or when `users.shop_id === session.shopId`.

---

## 4. UI Touchpoints & Seed / Bundler Invariants

### 4.1 Verified Web UI Touchpoints

1. **`apps/web/src/components/counter/CounterShell.tsx` (Simple Mode Sidebar Limit):**
   - `primaryLinks` (`lines 462-546`) currently renders **10** top-level links for `OWNER` / `MANAGER` / `BOOKKEEPER` / `PARTS_MANAGER` (`/counter`, `/counter/schedule`, `/counter/customers`, `/counter/parts`, `/counter/inbox`, `/counter/payroll`, `/counter/closeout`, `/counter/reports`, `/counter/enterprise`, `/counter/settings`).
   - **Hard E2E Invariant (`tests/e2e/stage27-v125.spec.ts:519-520`):**
     ```ts
     expect(sidebarDims.topLinkCount).toBeLessThanOrEqual(10);
     expect(sidebarDims.scrollHeight).toBeLessThanOrEqual(sidebarDims.clientHeight + 2);
     ```
     Adding even 1 link to `primaryLinks` breaks `stage27-v125.spec.ts`!
   - **Direction:** Keep `primaryLinks` at `<= 10`. Place Team, Roles, Invites & Permissions inside `/counter/settings` (upgrading the `Team & Adapters` tab at `settings/page.tsx:1141, 1823-1904` or adding a `Team & Access` sub-tab/panel in Settings) and optionally add a link in `secondaryToolsLinks` ("More Shop Tools") if a standalone route is desired. Also wire permission-aware nav visibility and the `must_change_password` modal/redirect in `CounterShell.tsx`.

2. **`apps/web/src/app/(counter)/counter/settings/page.tsx`:**
   - Currently has 7 tabs (`profile`, `tax_matrices`, `canned_jobs`, `integrations` ["Team & Adapters"], `byo_integrations`, `backups`, `bay_qr`).
   - Lines `1826-1875` render `Shop Team & Zero-Seat-Tax Roster` (read-only list of `team` from `GET /v1/team` + `Add Shop Location` button) alongside `MechanicProfilesSettingsSection` (line `1902`).
   - Upgrade this section (or add a dedicated `Team & Access` tab in Settings' horizontal tab bar) with: Invite Staff modal (copyable 72h link + optional one-time temp password), Edit Role & 16-capability plain-English Permission Override checkboxes, Set/Clear Bay PIN modal, Issue Temp Password modal, and Deactivate/Reactivate toggle (hidden/disabled for non-permitted callers and `OWNER` targets when caller is `MANAGER`).

3. **`apps/web/src/app/page.tsx` (Home / Staff Login):**
   - Currently supports Work Email + Password login (`lines 557-602`), 1-click Demo Quick Sign-In (`lines 620-677`), and Driver Mode toggle (`lines 343-463`).
   - Add: **(a)** forced password-change gate if `/v1/auth/login` or `/v1/auth/me` returns `must_change_password: true`, **(b)** optional "Bay PIN Login" tab/link pointing to `/bay` (or inline Shop Slug + Email + PIN), and **(c)** `/invite/[token]` route under `apps/web/src/app/(portal)/invite/[token]/page.tsx` for one-time invite acceptance.

4. **`apps/web/src/app/(bay)/bay/page.tsx`, `apps/web/src/app/(bay)/layout.tsx`, `apps/web/src/components/bay/BayWorkbench.tsx`:**
   - `BayLayoutShell` (`(bay)/layout.tsx:70-90`) currently shows a generic `"Sign in to access Shop Bay -> Go to Sign In (/)"` card when `!session`.
   - Replace/augment this unauthenticated state with a touch-friendly (`>= 48px` buttons) **Bay PIN Keypad** (Shop Slug/Code if not cached + Staff Email/ID + 4–6 digit numeric PIN pad) plus a quick "Switch Tech (PIN)" button in the Bay header so shared shop-floor tablets can swap technicians cleanly without opening `/`. Enforce `must_change_password` before unlocking the bay queue.

### 4.2 Seed, Contracts & Bundler Invariants

| Artifact | Strict Invariant | Verification Evidence |
| :--- | :--- | :--- |
| `packages/db/src/seed.ts` | **`0` diff lines inside `seedTwoShops()` (lines 56–672).** | Dozens of API, RLS, and Playwright specs assert exact `seedTwoShops()` counts (`100` Shop A ROs, `210` line items, `3` Shop A users `advisor@shopa.local`, `tech@shopa.local`, `owner@multishop.local`, `2` Shop B users). New schema columns MUST use backward-compatible defaults (`token_version INTEGER NOT NULL DEFAULT 1`, `must_change_password BOOLEAN NOT NULL DEFAULT false`, `permission_overrides_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`), and any V1.27 demo data must go into a separate additive helper (`seedV127TeamDemo()`). |
| `packages/contracts/src/enums.ts` | **`0` diff lines in `enums.ts`.** | `RoleCodeValues` (`OWNER`, `MANAGER`, `SERVICE_ADVISOR`, `PARTS_MANAGER`, `TECH`, `BOOKKEEPER`) matches the PostgreSQL `CHECK` constraint (`0001_initial_schema.sql:94`) and contract/role-onboarding tests (`v117.test.ts`). Place all new V1.27 schemas, permission keys, and DTOs in a new `packages/contracts/src/v127.ts` re-exported from `packages/contracts/src/index.ts`. |
| `apps/web/src/**` Client Bundler Rule | **Zero runtime imports from `@openmechanic/contracts`.** | `packages/contracts/src/index.ts:2` exports `./crypto.js`, which imports `node:crypto` (`packages/contracts/src/crypto.ts:1`). Every Next.js client component in `apps/web/src/` MUST use `import type { ... } from '@openmechanic/contracts'` only (see `apps/web/src/lib/display-labels.ts:3` and `apps/web/src/components/counter/ro-types.ts:381`). Any client-needed permission catalog labels or default role-permission maps MUST live in a client-safe module under `apps/web/src/lib/` (e.g., `apps/web/src/lib/permissions.ts`). |

---

## 5. Summary Checklist for `@v127-architect`

- **Migration (`0027_team_permissions_and_auth.sql`):**
  - Extend `users`: `token_version INTEGER NOT NULL DEFAULT 1`, `must_change_password BOOLEAN NOT NULL DEFAULT false`, `pin_failed_attempts INTEGER NOT NULL DEFAULT 0`, `pin_locked_until TIMESTAMPTZ`, `phone_e164 TEXT`, `title TEXT`, `hire_date DATE`, `deactivated_at TIMESTAMPTZ`.
  - Extend `user_shop_roles`: `permission_overrides_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb`, `is_active BOOLEAN NOT NULL DEFAULT true`.
  - Create `staff_invites` (`ENABLE + FORCE ROW LEVEL SECURITY`, `om_app` only, `token_hash BYTEA NOT NULL UNIQUE`, 72h expiry, `accepted_at`, `revoked_at`).
  - Add `SECURITY DEFINER` helpers (`SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO om_app`): `get_session_auth_state(p_user_id uuid, p_shop_id uuid)`, `authenticate_bay_pin_lookup(p_shop_slug text, p_email text)`, `resolve_staff_invite_token(p_token_hash bytea)`.
- **Contracts (`packages/contracts/src/v127.ts`) & Finance/Auth:**
  - Define the 16 `PermissionKey` values, `DEFAULT_ROLE_PERMISSIONS`, `PermissionOverridesSchema` (`grant?: PermissionKey[]`, `revoke?: PermissionKey[]` or `Record<PermissionKey, boolean>`), and `resolveEffectivePermissions(roleCode, overrides)` in `@openmechanic/contracts` (and mirror client-safe constants in `apps/web/src/lib/permissions.ts`).
- **API (`apps/api/src/`):**
  - `server.ts` + `auth.ts`: `preHandler` live session verification (`token_version`, `is_active`, `must_change_password`, live `role_code` + `effectivePermissions`) + `requirePermission(...)`.
  - `routes/auth.ts`: `POST /v1/auth/pin-login`, `POST /v1/auth/change-password`, `GET /v1/auth/invites/:token`, `POST /v1/auth/accept-invite`.
  - `routes/team.ts`: Full team CRUD, invite/re-issue/revoke, temp password reset, Bay PIN set/clear, role & permission-override editing, deactivate/reactivate with last-owner & `MANAGER`-vs-`OWNER` escalation guards.
  - Wire `requirePermission(...)` across `invoices-exports.ts`, `parts.ts`, `repair-orders.ts`, `reports.ts`, `closeout.ts`, `payroll.ts`, `backups.ts`, `settings.ts`, `crm.ts`, `stripe-terminal.ts`, etc.
