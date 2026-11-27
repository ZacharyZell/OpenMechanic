# Contributing to OpenMechanic

Thank you for contributing to OpenMechanic! Because OpenMechanic serves real independent automotive repair shops with strict statutory, financial, and licensing requirements, all contributions must follow the policies below.

## 1. Licensing & Developer Certificate of Origin (DCO)

- **Core Platform** (`apps/*`, `packages/db`, `packages/finance`) is licensed under **`AGPL-3.0-only`** (see [LICENSE](./LICENSE)).
- **Contracts & Adapter SDK** (`packages/contracts`) is licensed under **`Apache-2.0`** (see [packages/contracts/LICENSE](./packages/contracts/LICENSE)).
- **No CLA — DCO Only:** We use the [Developer Certificate of Origin (DCO) v1.1](https://developercertificate.org/). Every commit **must** include a `Signed-off-by` trailer (`git commit -s`):

```text
Signed-off-by: Your Name <your.email@example.com>
```

By adding `Signed-off-by`, you certify that:

1. The contribution was created in whole or in part by you and you have the right to submit it under the open-source license indicated in the file/package (`AGPL-3.0-only` for core packages, `Apache-2.0` for `packages/contracts`); **or**
2. The contribution is based upon previous work covered under an appropriate open-source license and you have the right to submit that work with modifications; **or**
3. The contribution was provided directly to you by some other person who certified (1), (2), or (3) and you have not modified it; **and**
4. You understand and agree that this project and the contribution are public and permanently recorded.

## 2. Strict Anti-IP, Copyright & Anti-Scraping Attestation (Guardrail #5)

To keep OpenMechanic and every shop running it 100% legally clean, **all contributors explicitly attest** that their pull requests and commits contain **NONE** of the following:

1. **No Copyrighted OEM Repair Manuals or Labor Data:** Never commit, bundle, mirror, or redistribute repair procedures, wiring diagrams, torque specs, or proprietary labor-time tables from **ALLDATA**, **Mitchell 1 ProDemand**, **Identifix**, **MOTOR**, **Operation CHARM (`charm.li`)**, or any OEM factory service manual publisher.
2. **No Auto Care Association Proprietary Databases:** Never commit or ship **ACES / PIES** databases (`VCdb`, `PCdb`, `PAdb`, `Qdb`) or derived lookup tables. Only shop/vendor-supplied licensed feeds or certified partner APIs are permitted.
3. **No Supplier Portal Scraping or Browser Automation:** Never commit Playwright/Puppeteer/Selenium/DOM-scraping bots or credential-stuffing tools targeting **RockAuto**, **AutoZone**, **O'Reilly (`First Call Online`)**, **NAPA**, **Worldpac**, **PartsTech**, or **Nexpart**. Integrations must use official partner APIs (`PartsTech External API`, `WHI NEXLINK/ORDERLINK`, `Worldpac speedDIAL 2.0`) or `LocalAndManualPartsProvider` (manual PO / CSV / paste-cart).
4. **No Incompatible / Non-OSI Code Copying:** Never copy code from non-OSI source-available repositories (such as **Elastic License 2.0 / ELv2**, **SSPL**, or **BSL**) or proprietary systems. All contributions must be clean-room implementations or verified license-compatible dependencies (`MIT`, `BSD`, `Apache-2.0`, `AGPL-3.0-only`).
5. **Clean Vehicle Data Sources Only:** Built-in vehicle intelligence uses exclusively public-domain US Government sources (**NHTSA vPIC**, **NHTSA Recalls**, **NHTSA Complaints**, **NHTSA ODI TSB flat files**), cleanly licensed community DTC packs (without claiming SAE J2012-DA endorsement), shop-owned uploaded local FSMs isolated by tenant RLS, and BYO-credential deep-links.
6. **PCI-DSS `SAQ A` Boundary:** Never introduce code that stores, logs, or accepts raw card PANs, CVVs, or magnetic-stripe track data.

## 3. Development Workflow

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

- All monetary calculations in `packages/finance` must use `bigint` minor-unit cents and deterministic half-away-from-zero rounding (`mulDivHalfUp`), never IEEE-754 floating-point math.
- All database access in `apps/*` must execute inside `withTenantTx` using the non-privileged `om_app` role (`NOBYPASSRLS`).
