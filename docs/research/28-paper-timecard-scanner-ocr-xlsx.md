# Research 28: Paper Time Card Photo Scanner & Digital Excel Timecard Workbench (OpenMechanic V1.31 / `v0.31.0` / `Z76`)

> **Status:** Empirical Codebase & Architecture Research Complete  
> **Scope:** Payroll punch storage semantics, `BOOKKEEPER` RBAC parity, multipart image upload & `AppConfig`, 3-tier hybrid OCR (Gemini Vision -> macOS Apple Vision / Tesseract -> manual fallback), zero-dependency OOXML `.xlsx` + RFC-4180 `.csv` export, and frontend `@openmechanic/finance` integration.  
> **Non-Goals:** No production code was edited during this research pass; all file paths, symbol names, and line numbers were verified directly in the repository and runtime environment.

---

## 1. Executive Summary & Critical Findings

1. **Unambiguous Payroll Punch Storage Rule (CRITICAL):**
   Across every single timekeeping consumer in the codebase (`GET /v1/payroll/timecard-grid`, `computeAndPopulateDraftLines` -> `calculateEmployeePayrollLine`, `GET /v1/tech/timecard`, `computeTechShiftState`, and `GET /v1/reports/tech-efficiency`), **`MEAL_BREAK` minutes are NEVER subtracted from `SHIFT_CLOCK` minutes.** Instead, `calculateEmployeePayrollLine` (`packages/finance/src/payroll.ts:730-731`) defines:
   ```ts
   const paidClockedMinutes =
     input.productiveMinutes + input.nonProductiveMinutes + input.restBreakMinutes;
   ```
   and `assertPayrollLineInvariants` (`packages/finance/src/payroll.ts:973-978`) enforces `paidClockedMinutes must exclude unpaidMealMinutes`.
   - Therefore, storing a full `AM In -> PM Out` span as `SHIFT_CLOCK` **plus** `Lunch Out -> Lunch In` as `MEAL_BREAK` would **overcount** worked/paid hours by the lunch duration everywhere.
   - **Required Storage Pattern:** When a day has a lunch break (`am_in`, `lunch_out`, `lunch_in`, `pm_out`), commit **two worked `SHIFT_CLOCK` segments** (`am_in -> lunch_out` and `lunch_in -> pm_out`) **plus** one informational `MEAL_BREAK` entry (`lunch_out -> lunch_in`). When a day has no lunch break, commit a single `SHIFT_CLOCK` segment (`am_in -> pm_out`).
2. **BOOKKEEPER RBAC Parity Confirmed:**
   `BOOKKEEPER` holds `accounting.closeout_tax` and `payroll.view_rates`, and lacks `payroll.run_approve` (`packages/contracts/src/v127.ts:80-86`). Gating the new scanner/export/commit endpoints with `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])` matches `POST /v1/payroll/time-entries` (`apps/api/src/routes/payroll.ts:2941`) and `PATCH /v1/payroll/time-entries/:entryId` (`#L2840`): `OWNER`, `MANAGER`, and `BOOKKEEPER` succeed, `TECH` / `SERVICE_ADVISOR` / `PARTS_MANAGER` receive `403`, and `BOOKKEEPER` continues to receive `403` on period creation/approval/lock/void (`payroll.run_approve`).
3. **Node 22 Native `zlib.crc32` Verified:**
   Empirical runtime check in workspace: `node -v` is **`v22.23.5`** and `typeof require('zlib').crc32` is **`'function'`**. Zero-dependency OOXML `.xlsx` generation can use `zlib.crc32` natively (with a small pure-TS CRC-32 fallback if needed) and Store (`method = 0`) ZIP framing.
4. **Local OCR Tooling Verified:**
   `sw_vers` -> macOS `27.2.1` (`arm64-apple-macosx27.2.0`), `/usr/bin/swift` is Apple Swift `6.4.2`, while `tesseract` is not installed locally. Tier 2 must try Apple Vision via `execFile('/usr/bin/swift', ['-e', ...])` on `darwin`, `execFile('tesseract', ...)` on non-macOS (catching `ENOENT`), and fall back gracefully to Tier 3 (`manual`) without throwing `500`.
5. **Frontend Shared Calculation Package Confirmed:**
   `apps/web/package.json:15-16` depends on both `@openmechanic/contracts` and `@openmechanic/finance`, and `apps/web/next.config.ts:4` configures `transpilePackages: ['@openmechanic/contracts', '@openmechanic/finance']`. UI components (`TimecardGridTab.tsx`, `TimecardScannerModal.tsx`) can import runtime helpers from `@openmechanic/finance` and `import type` from `@openmechanic/contracts`.

---

## 2. Payroll Punch & Calculation Semantics (Deep Verification)

### 2.1 How `tech_time_entries` Is Aggregated Across All Consumers

#### A. `GET /v1/payroll/timecard-grid` (`apps/api/src/routes/payroll.ts:2630-2836`)
- Converts anchor date via `computeMonFriWeekAndPayday(anchor, settings.payday_offset_days)` (`#L2643`) and queries UTC bounds in the shop's timezone:
  ```sql
  SELECT (($1::date::timestamp) AT TIME ZONE $3) AS start_at,
         (($2::date::timestamp) AT TIME ZONE $3) AS end_at
  ```
  (`#L2650-2651`), fetching rows with:
  ```sql
  SELECT id, tech_user_id, entry_kind, started_at, ended_at,
         to_char((started_at AT TIME ZONE $4)::date, 'YYYY-MM-DD') AS local_date,
         clocked_minutes, flagged_hours::text, override_reason, is_locked_for_payroll
  FROM tech_time_entries
  WHERE shop_id = $1
    AND started_at >= $2::timestamptz
    AND started_at < $3::timestamptz
  ORDER BY started_at ASC
  ```
  (`#L2671-2679`).
- Aggregates each day's punches in TypeScript (`#L2741-2754`):
  ```ts
  if (p.entry_kind === 'SHIFT_CLOCK' || p.entry_kind === 'JOB_WORK') {
    dayClocked += mins;
  } else if (
    p.entry_kind === 'REST_BREAK' ||
    p.entry_kind === 'MEAL_BREAK' ||
    p.entry_kind === 'NON_PRODUCTIVE_BREAK'
  ) {
    dayBreaks += mins;
  } else if (p.entry_kind === 'FLAT_RATE_FLAG' || p.entry_kind === 'FLAG_ADJUSTMENT') {
    dayFlaggedH += flagH;
  }
  ```
- Sums weekly totals (`#L2789-2790`):
  `totalClockedMinutes += dayClocked;`
  `totalBreakMinutes += dayBreaks;`
- **Observation:** `dayBreaks` (including `MEAL_BREAK`) is **never subtracted** from `dayClocked`. In `TimecardGridTab.tsx` (`#L332`, `#L343`, `#L367`, `#L370`), `cell.clocked_minutes` renders as `Xh` and `cell.break_minutes` renders as `Brk Ym`.

#### B. Payroll Period Generation (`computeAndPopulateDraftLines` + `calculateEmployeePayrollLine`)
- In `apps/api/src/routes/payroll.ts:929-938`:
  ```ts
  for (const e of userEntries) {
    if (e.entry_kind === 'JOB_WORK' || e.entry_kind === 'SHIFT_CLOCK') {
      productiveMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
    } else if (e.entry_kind === 'NON_PRODUCTIVE_BREAK') {
      nonProductiveMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
    } else if (e.entry_kind === 'REST_BREAK') {
      restBreakMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
    } else if (e.entry_kind === 'MEAL_BREAK') {
      unpaidMealMinutes += BigInt(Math.max(0, Number(e.clocked_minutes ?? 0)));
    }
  ```
- Passed into `computeLineFromSnapshot` (`#L1058-1072`) -> `calculateEmployeePayrollLine` (`#L673-700`).
- Inside `packages/finance/src/payroll.ts`:
  - `#L730-731`:
    ```ts
    const paidClockedMinutes =
      input.productiveMinutes + input.nonProductiveMinutes + input.restBreakMinutes;
    ```
  - `#L795-805` (`HOURLY`) and `#L807-825` (`HOURLY_PLUS_EFFICIENCY_BONUS`):
    ```ts
    regularMinutes = minBigInt(paidClockedMinutes, overtimeThresholdMinutes);
    overtimeMinutes = maxBigInt(0n, paidClockedMinutes - regularMinutes);
    hourlyEarningsCents = mulDivHalfUp(regularMinutes, hourlyRateCents, 60n);
    overtimeEarningsCents = mulDivHalfUp(
      overtimeMinutes * overtimeMultiplierBps,
      hourlyRateCents,
      60n * BPS_SCALE,
    );
    ```
  - `#L973-978` (`assertPayrollLineInvariants`):
    ```ts
    if (
      line.paidClockedMinutes !==
      line.productiveMinutes + line.nonProductiveMinutes + line.restBreakMinutes
    ) {
      throw new FinanceMathError('paidClockedMinutes must exclude unpaidMealMinutes');
    }
    ```
  - `#L1191` (`payroll.ts`): `totalClockedMinutes += computed.paidClockedMinutes;` stored on `payroll_periods.total_clocked_minutes`.

#### C. Bay Timecard & Efficiency Reports
- `computeTechShiftState` (`apps/api/src/routes/bay-timecard.ts:143-151`): `SHIFT_CLOCK` / `JOB_WORK` -> `weekClockedMinutes`; `MEAL_BREAK` -> `weekMealBreakMinutes`; `#L210-235` calls `calculateEmployeePayrollLine` with `productiveMinutes: BigInt(weekClockedMinutes)` and `unpaidMealMinutes: BigInt(weekMealBreakMinutes)`.
- `GET /v1/tech/timecard` (`apps/api/src/routes/bay-timecard.ts:880-887`): `JOB_WORK` / `SHIFT_CLOCK` -> `clockedMinutes`; `MEAL_BREAK` -> `unpaidMealMinutes`.
- `GET /v1/reports/tech-efficiency` (`apps/api/src/routes/reports.ts:317-325`): `JOB_WORK` / `SHIFT_CLOCK` -> `clockedMinutes`; `MEAL_BREAK` is not subtracted.

### 2.2 Worked-Example Proof: Why Two `SHIFT_CLOCK` Segments + `MEAL_BREAK` Is Required

Consider a standard day: **8:00 AM (`08:00`) -> 12:00 PM (`12:00`) Lunch Out -> 12:30 PM (`12:30`) Lunch In -> 5:00 PM (`17:00`) PM Out** (net worked = **8h 30m = 510 min**; unpaid meal = **30 min**).

| Storage Model | Rows Inserted in `tech_time_entries` | `timecard-grid` Result | `payroll_periods` (`paidClockedMinutes`) | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Single `SHIFT_CLOCK` + `MEAL_BREAK`** | 1. `SHIFT_CLOCK` `08:00–17:00` (`540m`)<br>2. `MEAL_BREAK` `12:00–12:30` (`30m`) | `clocked_minutes = 540` (**9.00h**)<br>`break_minutes = 30` | `productiveMinutes = 540`<br>`unpaidMealMinutes = 30`<br>`paidClockedMinutes = 540` (**OVERCOUNTED +30m**) | **BROKEN — overpays by lunch duration** |
| **Two `SHIFT_CLOCK` segments + `MEAL_BREAK`** | 1. `SHIFT_CLOCK` `08:00–12:00` (`240m`)<br>2. `MEAL_BREAK` `12:00–12:30` (`30m`)<br>3. `SHIFT_CLOCK` `12:30–17:00` (`270m`) | `clocked_minutes = 510` (**8.50h**)<br>`break_minutes = 30` (`Brk 30m`) | `productiveMinutes = 510`<br>`unpaidMealMinutes = 30`<br>`paidClockedMinutes = 510` (**EXACT 8.50h**) | **EXACT everywhere, zero invariant changes** |

- **No Unique Index Conflict:** Partial unique indexes in `packages/db/migrations/0025_v125_ux_hardening.sql:48-54`:
  - `uq_tech_time_entries_single_active_shift`: `ON public.tech_time_entries (shop_id, tech_user_id) WHERE ended_at IS NULL AND entry_kind = 'SHIFT_CLOCK'`
  - `uq_tech_time_entries_single_active_break`: `ON public.tech_time_entries (shop_id, tech_user_id) WHERE ended_at IS NULL AND entry_kind IN ('NON_PRODUCTIVE_BREAK', 'REST_BREAK', 'MEAL_BREAK')`
  Because committed paper timecard punches always set `ended_at` (`NOT NULL`), multiple closed `SHIFT_CLOCK` and `MEAL_BREAK` rows per employee per day never collide with these indexes.
- **No Rounding Drift Between Preview & Stored Rows:** When rounding (`none`, `5m`, `6m`, `15m`) is selected in the workbench, apply the rounded wall-clock start/end (or round each segment cleanly so `ended_at - started_at === clocked_minutes * 60_000`) when computing timestamps to insert, so `GET /v1/payroll/timecard-grid`, `PATCH /v1/payroll/time-entries/:entryId` (`#L2880-2885`), and `payroll_periods` remain 100% consistent.
- **Edge Case — Unpaid Meal Deduction Without Explicit `lunch_out`/`lunch_in`:** If a paper card only has `am_in` + `pm_out` + an explicit manual meal deduction (`0` normally unless specified), either split around midpoint or store `pm_out` minus deduction as `SHIFT_CLOCK` + synthetic `MEAL_BREAK` at the end of the shift; if `lunch_out` and `lunch_in` are both present (the normal 4-punch dot-matrix card), always emit `am_in -> lunch_out` (`SHIFT_CLOCK`), `lunch_out -> lunch_in` (`MEAL_BREAK`), and `lunch_in -> pm_out` (`SHIFT_CLOCK`).

### 2.3 Single-Punch & Period-Lock Mechanics (`POST` / `PATCH /v1/payroll/time-entries`)
- `PATCH /v1/payroll/time-entries/:entryId` (`apps/api/src/routes/payroll.ts:2838-2937`):
  - Acquires `FOR UPDATE` lock (`#L2857`), rejects `existing.is_locked_for_payroll` with `409 PAYROLL_ENTRY_LOCKED` (`#L2864-2871`), validates `ended_at >= started_at` (`#L2876-2878`), updates `clocked_minutes`, `override_reason`, `adjusted_by_user_id`, writes `audit_logs` (`BOOKKEEPER_PATCH_TIME_ENTRY`), and emits `payroll.updated`.
- `POST /v1/payroll/time-entries` (`apps/api/src/routes/payroll.ts:2939-3026`):
  - Validates active employee in `user_shop_roles` (`#L2945-2955`).
  - Checks locked `payroll_periods`:
    ```sql
    SELECT id
    FROM payroll_periods
    WHERE shop_id = $1
      AND status = 'LOCKED'
      AND period_start_at <= $2::timestamptz
      AND period_end_at > $2::timestamptz
    LIMIT 1
    ```
    (`#L2957-2966`) -> throws `409 PAYROLL_ENTRY_LOCKED` (`#L2967-2974`).
  - Inserts into `tech_time_entries` (`#L2981-2998`), writes `audit_logs` (`BOOKKEEPER_CREATE_TIME_ENTRY`), emits `payroll.updated`.
- **Batch Commit Requirements (`POST /v1/payroll/timecard-scanner/commit`):**
  1. Resolve `shop.timezone` via `loadShopClock(client, session.shopId)` (`#L217-237`).
  2. Convert each day's local `YYYY-MM-DD` + `HH:MM` wall-clock time to `timestamptz` in SQL via `((($1::date + $2::time)::timestamp) AT TIME ZONE $3)` (matching `payroll.ts:1801-1802` and `#L2650-2651`), avoiding DST/client-timezone drift.
  3. Check **every** converted segment timestamp against `payroll_periods WHERE shop_id = $1 AND status = 'LOCKED' AND period_start_at <= $2::timestamptz AND period_end_at > $2::timestamptz` AND check whether any existing `tech_time_entries` for that `(shop_id, tech_user_id)` in that local-date range have `is_locked_for_payroll = true`. If any date is locked, abort the entire transaction with `409 PAYROLL_ENTRY_LOCKED` before inserting any row.
  4. Optional `replace_existing_day_punches` (or duplicate-day guard): When committing a scanned week for an employee, clearly guard against accidental double-commit (e.g., either require explicit `replace_existing: boolean` to delete unlocked `SHIFT_CLOCK`/`MEAL_BREAK` rows on those exact local dates, or reject `409` if unlocked punches already exist unless `replace_existing` is set; never touch `JOB_WORK`, `FLAT_RATE_FLAG`, `FLAG_ADJUSTMENT`, or locked entries!). Also respect DB trigger `trg_tech_time_entries_payroll_lock` (`packages/db/migrations/0018_payroll_engine.sql:247-299`).

### 2.4 `BOOKKEEPER` RBAC Verification
Verified in `packages/contracts/src/v127.ts:61-88`, `apps/api/src/lib/permissions.ts:47-66`, `apps/api/tests/v118.test.ts:219-265`, and `apps/api/tests/v126.test.ts:233-277`:
- `BOOKKEEPER` default permissions: `billing.invoice_collect`, `parts.cores_rma_sublets`, `reports.financial_view`, `accounting.closeout_tax`, `payroll.view_rates`.
- `BOOKKEEPER` does **not** hold `payroll.run_approve`.
- Therefore:
  - `POST /v1/payroll/timecard-scanner/scan`: `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`
  - `POST /v1/payroll/timecard-scanner/export`: `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`
  - `POST /v1/payroll/timecard-scanner/commit`: `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`
  - `OWNER`, `MANAGER`, `BOOKKEEPER` -> **allowed** (`200`/`201`).
  - `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER` -> **`403 MISSING_PERMISSION`**.
  - `BOOKKEEPER` on `POST /v1/payroll/periods`, `POST /v1/payroll/periods/:id/approve`, `POST /v1/payroll/periods/:id/lock`, `PUT /v1/payroll/settings` -> **remains `403`**.

---

## 3. File Upload, Multipart Parsing & `ApiConfig`

### 3.1 Fastify Multipart & Body Limits (`apps/api/src/server.ts`)
- `apps/api/src/server.ts:110-141`:
  - `Fastify({ bodyLimit: 55 * 1024 * 1024 })` (`#L113`)
  - `await app.register(fastifyMultipart, { limits: { fileSize: 55 * 1024 * 1024 } })` (`#L137-141`)
- Existing upload patterns:
  - `apps/api/src/routes/settings.ts:338-380`: Uses `request.isMultipart()` with `request.file({ limits: { fileSize: ... } })` + JSON base64 fallback + magic-byte validation (`detectRasterLogoFormat` at `#L52-81`).
  - `apps/api/src/routes/manuals.ts:101-127`: Uses `for await (const part of request.parts())` to safely read both `part.type === 'file'` and `part.fieldname` metadata fields regardless of multipart part order.
  - `apps/api/src/routes/kiosk-loaners-shuttle.ts:1877-1904`: Magic-byte check (`detectImageMimeByMagicBytes`) for PNG (`89 50 4E 47 0D 0A 1A 0A`), JPEG (`FF D8 FF`), WebP (`RIFF....WEBP`).

### 3.2 Recommended Upload Validation for Timecard Photos
- Use `for await (const part of request.parts({ limits: { fileSize: MAX_TIMECARD_IMAGE_BYTES + 1024, files: 1 } }))` with `MAX_TIMECARD_IMAGE_BYTES = 12 * 1024 * 1024` (12 MB) — plus JSON `data_url` / `base64` fallback if needed for lightweight API tests, or standard multipart `FormData` upload.
- Enforce magic-byte validation on the uploaded `Buffer` (do **not** trust `part.mimetype` or file extension):
  - **PNG:** `89 50 4E 47 0D 0A 1A 0A` -> `image/png`
  - **JPEG:** `FF D8 FF` -> `image/jpeg`
  - **WebP:** `RIFF` at `0..4` + `WEBP` at `8..12` -> `image/webp`
  - **HEIC / HEIF (optional iOS support):** bytes `4..8 === 'ftyp'` and bytes `8..12` in `['heic', 'heix', 'hevc', 'mif1']` -> `image/heic` (supported by both Gemini Vision `inlineData` and macOS `CGImageSource`/Apple Vision; reject for `tesseract` with a clean warning if non-macOS).
  - Anything else (empty buffer, text/HTML/SVG/PDF/corrupt bytes) -> `400 INVALID_IMAGE` (`ApiError(400, 'INVALID_IMAGE', ...)`).
- Catch `@fastify/multipart` file-size error (`FST_REQ_FILE_TOO_LARGE`) and map cleanly to `413` or `400 IMAGE_TOO_LARGE`.

### 3.3 `ApiConfig` Pattern (`apps/api/src/config.ts`)
- Follow the exact pattern used for `qboClientId` / `qboClientSecret` (`apps/api/src/config.ts:29-32,121-125`):
  ```ts
  geminiApiKey: string | null;
  geminiVisionModel: string;
  ```
  populated in `loadConfig`:
  ```ts
  geminiApiKey: env['GEMINI_API_KEY']?.trim() || null,
  geminiVisionModel: env['GEMINI_VISION_MODEL']?.trim() || 'gemini-2.5-flash',
  ```
- Follow `BuildAppOptions` (`apps/api/src/server.ts:72-86`) by optionally accepting an injected `geminiFetchFn?: typeof fetch` on `AppContext` (just like `qboFetchFn` at `#L82,107`) so integration tests can mock Tier 1 Gemini Vision responses cleanly without network calls.

---

## 4. 3-Tier Hybrid OCR Strategy (`apps/api/src/lib/timecard-ocr.ts`)

### 4.1 Tier 1: Gemini Vision (`gemini-2.5-flash`)
- Triggered only if `config.geminiApiKey` is present.
- Native `fetch` (zero npm dependencies) to:
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiVisionModel)}:generateContent`
- Headers:
  - `'Content-Type': 'application/json'`
  - `'x-goog-api-key': config.geminiApiKey` (never pass key in query params)
- Body:
  - `contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: detected.mime, data: imageBuf.toString('base64') } }] }]`
  - `generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }`
- Timeout: `AbortSignal.timeout(15_000)`.
- Parse & validate returned JSON with a permissive Zod schema; normalize `HH:MM` 24-hour times; if Tier 1 fails (network/429/timeout/invalid JSON), record warning and fall back to Tier 2.

### 4.2 Tier 2: Local Zero-Cost OS OCR (macOS Apple Vision -> Linux/Windows Tesseract)
- **Safety Invariant:** Write validated image bytes to `mkdtempSync(join(tmpdir(), 'om-timecard-'))` (`0600`), pass the temp file path as a separate `execFile` argv element (zero shell interpolation!), and remove the temp directory in `finally`.
- **macOS (`process.platform === 'darwin'`):**
  - Execute `execFile('/usr/bin/swift', ['-e', APPLE_VISION_SWIFT_SCRIPT, tempImagePath], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })`.
  - Key `VNRecognizeTextRequest` configuration inside the Swift snippet:
    1. Load via `CGImageSourceCreateWithURL` -> `CGImageSourceCreateImageAtIndex` (headless, no AppKit window needed).
    2. Set `request.recognitionLevel = .accurate`.
    3. Set `request.usesLanguageCorrection = false` (prevents Vision from rewriting dot-matrix codes like `PH`/`AH`/`11-30` into dictionary words).
    4. Extract `(text, minY, midY, minX)` from each `VNRecognizedTextObservation.topCandidates(1)` (`boundingBox` in Vision has origin at **bottom-left**, so sort descending by `midY` for top-to-bottom, group observations whose `abs(midY - rowMidY) < 0.018` into the same horizontal row, then sort within the row ascending by `minX`). Joining columns on the same row preserves `[Day/Date] [AM In] [Lunch Out] [Lunch In] [PM Out]` alignment!
- **Linux / Windows (`process.platform !== 'darwin'`):**
  - Execute `execFile('tesseract', [tempImagePath, 'stdout', '--psm', '6'], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })`.
  - Catch `ENOENT` or non-zero exit cleanly and fall back to Tier 3 (`manual`).

### 4.3 Dot-Matrix Timecard Stamp Parser (`parseDotMatrixOcrLines(lines, weekStartYmd)`)
Designing this as a pure, exported function in `apps/api/src/lib/timecard-ocr.ts` makes it fast and deterministic to unit-test against real noisy dot-matrix OCR strings:
1. **Header & Employee/Date Extraction:**
   - Normalize month/day typos: `NOV 80` / `N0V 30` -> `NOV 30`, `DEC 0I` -> `DEC 01`.
   - Detect week anchor / card dates (`MM/DD`, `MM-DD`, `MONTH DD`) if present; default to requested `weekStartYmd` (Mon–Fri of current/selected week).
   - Extract employee name if a line matches `NAME[:\s]+...` or sits above the header row (fuzzy-match against active shop employees on backend if desired, returning `matched_user_id: string | null`).
2. **Noise Normalization for Dot-Matrix Ribbon Stamps:**
   - Meridiem OCR confusions:
     - `\b(P[HVXRWN]|R[MN]|P\.?\s*M\.?)\b` (case-insensitive) -> `PM` (covers `PH`, `PV`, `Px`)
     - `\b(A[HBWN]|A\.?\s*M\.?)\b` -> `AM` (covers `AH`, `AHB`)
   - Digit OCR confusions inside time/date tokens (only within numeric time candidates like `O8:05` or `1Z:3O`): `O/Q -> 0`, `l/I/| -> 1`, `Z -> 2`, `S -> 5`, `B -> 8`.
   - Handle missing colon in 4-digit dot-matrix stamps when followed by AM/PM or in time columns (e.g. `0802 AM` -> `08:02`, `455 PM` -> `04:55`).
3. **Row Matching & Column Assignment:**
   - Match day tokens (`MON`, `TUE`/`TUES`, `WED`, `THU`/`THUR`, `FRI`, plus optional `SAT`/`SUN` or date labels).
   - Parse extracted timestamps in left-to-right order per day row:
     - **4 stamps:** `[am_in, lunch_out, lunch_in, pm_out]`
     - **2 stamps:** `[am_in, pm_out]` (`lunch_out: null, lunch_in: null`)
     - **1 or 3 stamps (or faint/garbled row like faint Thursday):** assign what is legible (`am_in` or inferred slots), set `needs_review: true`, `confidence: 'low'`, and include a clear `review_reason` (e.g. `'Odd number of punches (3) or faint ink on row — verify lunch/PM stamp'`).
   - Contextual AM/PM disambiguation when meridiem is missing/unreadable:
     - Column 0 (`am_in`): hours `5..11` -> `AM`, `12` -> `PM` (or noon start).
     - Column 1 (`lunch_out`): hours `11` -> `AM`, `12` or `1..3` -> `PM` (`13:00..15:00`).
     - Column 2 (`lunch_in`): hours `12` or `1..4` -> `PM` (`12:00..16:00`).
     - Column 3 (`pm_out`): hours `1..11` -> `PM` (`13:00..23:00`).
   - Flag any row where `am_in > lunch_out`, `lunch_out > lunch_in`, `lunch_in > pm_out`, or `am_in > pm_out` with `needs_review: true`.

### 4.4 Tier 3: Graceful `manual` Editable Fallback
- If neither Tier 1 nor Tier 2 extracts at least 1 timestamp (or if Gemini key is absent and local OCR binary is unavailable/fails), return HTTP `200` with:
  - `ocr_provider: 'manual'`
  - `ocr_warnings: [...]` explaining why automatic extraction was skipped/inconclusive
  - `days`: 5-row Mon–Fri template (`am_in: null, lunch_out: null, lunch_in: null, pm_out: null, needs_review: true, confidence: 'low'`) ready for immediate manual typing in the side-by-side workbench.

---

## 5. Zero-Dependency OOXML `.xlsx` + Safe `.csv` Export (`apps/api/src/lib/timecard-xlsx.ts`)

### 5.1 Verified Runtime Support (`zlib.crc32`)
- Verified in this environment:
  - `node -v`: **`v22.23.5`**
  - `node -e "console.log(typeof require('zlib').crc32)"`: **`function`**
- Using `crc32(buf)` from `node:zlib` (with a compact IEEE 802.3 lookup-table fallback only if `typeof crc32 !== 'function'`) allows building a compliant `.xlsx` ZIP buffer with **zero new npm dependencies**.

### 5.2 Minimal Valid ZIP Builder Spec (Store Method `0`, UTF-8 Flag `0x0800`)
For each entry `{ name: string; data: Buffer }`:
1. **Local File Header (30 bytes + `nameBytes.length`):**
   - `0x04034b50` (uint32 LE: `PK\x03\x04`)
   - version needed: `20` (uint16 LE)
   - general purpose bit flag: `0x0800` (uint16 LE — UTF-8 filename)
   - compression method: `0` (Store, uint16 LE)
   - DOS mod time / date (uint16 LE each)
   - CRC-32 (`crc32(data) >>> 0`, uint32 LE)
   - compressed size (`data.length`, uint32 LE)
   - uncompressed size (`data.length`, uint32 LE)
   - filename length (`nameBytes.length`, uint16 LE)
   - extra field length: `0` (uint16 LE)
   - `nameBytes` + `data`
2. **Central Directory File Header (46 bytes + `nameBytes.length`):**
   - `0x02014b50` (uint32 LE: `PK\x01\x02`)
   - version made by: `20`, version needed: `20`
   - flags: `0x0800`, method: `0`
   - DOS time / date, CRC-32, compressed size, uncompressed size
   - filename length, extra length `0`, comment length `0`, disk number `0`, internal attrs `0`, external attrs `0`
   - relative offset of local header (uint32 LE)
   - `nameBytes`
3. **End of Central Directory Record (22 bytes):**
   - `0x06054b50` (uint32 LE: `PK\x05\x06`)
   - disk `0`, CD start disk `0`, entries on disk, total entries, CD byte size, CD start offset, comment length `0`.

### 5.3 Required OOXML Files & Compatibility With Excel, Apple Numbers & Google Sheets
To open cleanly without "repair file" dialogs in Microsoft Excel, Apple Numbers, and Google Sheets:
1. `[Content_Types].xml`:
   - `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
   - `<Default Extension="xml" ContentType="application/xml"/>`
   - `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
   - `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
   - `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
2. `_rels/.rels`:
   - Target `xl/workbook.xml` (`Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument"`).
3. `xl/workbook.xml`:
   - `<sheet name="Timecard" sheetId="1" r:id="rId1"/>`
   - `<calcPr calcId="191029" fullCalcOnLoad="1"/>`
4. `xl/_rels/workbook.xml.rels`:
   - `rId1` -> `worksheets/sheet1.xml` (`.../worksheet`)
   - `rId2` -> `styles.xml` (`.../styles`)
5. `xl/styles.xml`:
   - Custom `numFmts`:
     - `numFmtId="164"`: `0.00` (decimal hours)
     - `numFmtId="165"`: `h:mm AM/PM` (Excel time serial `0.0 <= t < 1.0`, computed as `(hh * 60 + mm) / 1440`)
   - Fonts (`0`: regular 11pt Calibri, `1`: bold 11pt, `2`: bold 13pt title, `3`: bold white 11pt header)
   - Fills (`0`: none, `1`: gray125 — required by Excel spec as fill index 1!, `2`: slate header fill `#1E293B`, `3`: subtle summary/total tint `#F1F5F9`, `4`: review warning tint `#FEF3C7`)
   - Borders (`0`: none, `1`: thin `#CBD5E1` grid border)
   - `cellXfs` mapping clean style indices for title, metadata, table header, date, time (`h:mm AM/PM`), integer minutes (`0`), decimal hours (`0.00`), status text, and bold totals row.
6. `xl/worksheets/sheet1.xml`:
   - Include `<cols>` with explicit widths so timestamps/headers never show `###`.
   - **Formulas + Cached Numeric `<v>` Values (CRITICAL for Apple Numbers & non-recalculating viewers):**
     Every formula cell MUST include both `<f>...</f>` AND `<v>...</v>` with the exact precomputed numeric result! Example per day row `r` (columns `A=Day, B=Date, C=AM In, D=Lunch Out, E=Lunch In, F=PM Out, G=Lunch (min), H=Net Worked (hrs), I=Regular (hrs), J=OT (hrs), K=DT (hrs), L=Notes`):
     - `G{r}` (Lunch min): `<f>IF(AND(ISNUMBER(D{r}),ISNUMBER(E{r})),ROUND((E{r}-D{r})*1440,0),0)</f><v>{lunchMinutes}</v>`
     - `H{r}` (Net Worked hrs): `<f>IF(AND(ISNUMBER(C{r}),ISNUMBER(F{r})),MAX(0,ROUND((F{r}-C{r})*24,4)-G{r}/60),0)</f><v>{netHoursDecimal}</v>`
     - For `ca_daily_8h`:
       - `I{r}` (Regular): `<f>MIN(8,H{r})</f><v>{regHours}</v>`
       - `J{r}` (OT 1.5x): `<f>MAX(0,MIN(4,H{r}-8))</f><v>{otHours}</v>`
       - `K{r}` (DT 2.0x): `<f>MAX(0,H{r}-12)</f><v>{dtHours}</v>`
     - For `standard_weekly_40h`:
       - `I{r}`: `<f>H{r}</f><v>{netHoursDecimal}</v>`, `J{r}`: `<f>0</f><v>0</v>`, `K{r}`: `<f>0</f><v>0</v>`, and in the **Weekly Totals** row (`T`):
         - `H{T}`: `<f>SUM(H{first}:H{last})</f><v>{totalNetHours}</v>`
         - `I{T}`: `<f>MIN(40,H{T})</f><v>{totalRegHours}</v>`
         - `J{T}`: `<f>MAX(0,H{T}-40)</f><v>{totalOtHours}</v>`
         - `K{T}`: `<f>0</f><v>0</v>`
       - (And for `ca_daily_8h`, Totals row uses `SUM(I{first}:I{last})`, `SUM(J{first}:J{last})`, `SUM(K{first}:K{last})` — or weekly 40h cap on regular hours if needed; keep Totals row formula and `packages/finance` calculation identical!)
   - **String Safety:** All user-editable strings (`employee_name`, `notes`) use `t="inlineStr"><is><t>{escapeXml(str)}</t></is>`, stripping invalid XML 1.0 control characters (`[\x00-\x08\x0B\x0C\x0E-\x1F]`) so they can never break XML parsing or execute as Excel formulas.
   - **Response Headers:**
     - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
     - `Content-Disposition: attachment; filename="openmechanic-timecard-YYYY-MM-DD.xlsx"` (sanitize filename to `[a-zA-Z0-9._-]`).
- **Safe `.csv` Export:**
  - Reuse `serializeCsvRfc4180` from `apps/api/src/lib/csv.ts:23-32` (`escapeCsvCellRfc4180` at `#L6-18` already neutralizes leading `=`, `+`, `-`, `@`, `\t`, `\r`, even after leading whitespace/NBSP, and formats with CRLF `\r\n`).

---

## 6. Frontend Integration & Package Boundaries

- Verified `packages/finance/package.json:1-30`: Pure TypeScript ESM (`"type": "module"`, `"main": "./src/index.ts"`, `"types": "./src/index.ts"`), only dependency `@openmechanic/contracts`.
- Verified `apps/web/package.json:15-16` & `apps/web/next.config.ts:4`: Both `@openmechanic/contracts` and `@openmechanic/finance` are workspace dependencies and in `transpilePackages`.
- **Import Rules Confirmed:**
  - Pure calculation & formatting module `packages/finance/src/timecard-calc.ts` (exported via `packages/finance/src/index.ts`) can be imported directly at runtime by BOTH `apps/api` and `apps/web` (`TimecardScannerModal.tsx` / `TimecardGridTab.tsx`) so client-side live recalculation (on every cell edit, rounding toggle, or overtime rule toggle) is 100% identical to backend calculations and `.xlsx`/`.csv` exports.
  - `apps/web` components must use `import type { ... } from '@openmechanic/contracts'` (never runtime Zod schema imports from `@openmechanic/contracts` in client bundles unless already standard, matching the 40+ files across `apps/web/src/`).
- **Multipart Upload in `apps/web/src/lib/api-client.ts`:**
  - `apiFetch` (`#L900-937`) detects `body instanceof FormData` via `isBinaryOrFormBody` and leaves `Content-Type` unset so the browser automatically generates `multipart/form-data; boundary=...`.
  - For `.xlsx` / `.csv` binary downloads, add a small helper using `buildApiUrl('/v1/payroll/timecard-scanner/export')` + `fetch(..., { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })` -> `res.blob()`.
- **UI Placement (`TimecardGridTab.tsx` & `payroll/page.tsx`):**
  - `apps/web/src/app/(counter)/counter/payroll/page.tsx:165-166,1291-1292` renders `<TimecardGridTab>` whenever `canViewShopPayroll` (`OWNER`, `MANAGER`, `BOOKKEEPER`).
  - Adding the `"Scan Paper Time Card"` button (`z76-open-timecard-scanner-btn`) in the `TimecardGridTab` header bar (and optionally as a quick action on the Payroll page header) makes the scanner immediately discoverable from the Mon–Fri Timecard Grid for `OWNER`, `MANAGER`, and `BOOKKEEPER`, and calling `loadGrid(...)` after `commit` refreshes the Mon–Fri cells immediately.

---

## 7. Architectural Risks & Edge Cases to Guard in Stage 1 Plan

1. **Contract File Location:** Note that existing payroll contracts live in `packages/contracts/src/v118.ts` and `packages/contracts/src/v126.ts` (not `packages/contracts/src/payroll.ts` yet), re-exported from `packages/contracts/src/index.ts`. Either create `packages/contracts/src/payroll.ts` and export it in `packages/contracts/src/index.ts` (if planned) or place alongside `v126.ts` — keep `enums.ts`, `schema.ts`, `migrations/**`, and `seed.ts` **0 diff**.
2. **CA Daily Overtime + Weekly 40h Cap:** Verify whether `ca_daily_8h` in `timecard-calc.ts` should compute daily regular (`min(8h, net)`), daily OT 1.5x (`min(4h, max(0, net - 8h))`), and daily DT 2.0x (`max(0, net - 12h)`), and ensure `.xlsx` formulas match the exact same formulas as `calculateTimecardDay`/`calculateTimecardWeek` so cached `<v>` and recalculated values never diverge.
3. **Meal Break Warning (>5h shift with <30m or 0m lunch):** Compute in `packages/finance/src/timecard-calc.ts` (`netWorkedMinutes > 300 && lunchMinutes < 30`, or gross span > 300 min with `< 30` min meal) so both UI badges and `.xlsx` notes column highlight CA meal-period compliance flags consistently.
4. **Timezone & Midnight-Crossing Edge Case:** Reject or flag `pm_out < am_in` unless explicitly marked overnight (standard auto-shop daytime shifts are `am_in <= lunch_out <= lunch_in <= pm_out` within the same calendar date, enforced clearly in Zod / `timecard-calc.ts` validation before commit).
