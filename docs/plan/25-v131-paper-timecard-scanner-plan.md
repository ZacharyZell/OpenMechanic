# OpenMechanic V1.31 (`v0.31.0` / `Z76`) Architectural & Implementation Plan: Paper Time Card Photo Scanner & Digital Excel Timecard Workbench

> **Owner:** V1.31 Architect (`@v131-architect`)  
> **Target Release:** OpenMechanic V1.31 (`v0.31.0` — UI Milestone `Z76`)  
> **Primary Research Source:** [28-paper-timecard-scanner-ocr-xlsx.md](file:///Users/zacharyzell/OpenMechanic/docs/research/28-paper-timecard-scanner-ocr-xlsx.md)  
> **Core Baseline Files:**  
> - **Finance (`api-builder`):** [packages/finance/src/timecard-calc.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/timecard-calc.ts) (NEW), [packages/finance/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/src/index.ts), [packages/finance/tests/timecard-calc.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/finance/tests/timecard-calc.test.ts) (NEW)  
> - **Contracts (`api-builder`):** [packages/contracts/src/payroll.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/payroll.ts) (NEW), [packages/contracts/src/index.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/src/index.ts), [packages/contracts/tests/contracts.test.ts](file:///Users/zacharyzell/OpenMechanic/packages/contracts/tests/contracts.test.ts)  
> - **API (`api-builder`):** [apps/api/src/config.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/config.ts), [apps/api/src/db.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/db.ts), [apps/api/src/server.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/server.ts), [apps/api/src/lib/timecard-ocr.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/timecard-ocr.ts) (NEW), [apps/api/src/lib/timecard-xlsx.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/lib/timecard-xlsx.ts) (NEW), [apps/api/src/routes/payroll.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/src/routes/payroll.ts), [apps/api/tests/v131.test.ts](file:///Users/zacharyzell/OpenMechanic/apps/api/tests/v131.test.ts) (NEW)  
> - **Counter Web (`counter-ui-builder`):** [apps/web/src/lib/api-client.ts](file:///Users/zacharyzell/OpenMechanic/apps/web/src/lib/api-client.ts), [apps/web/src/components/counter/payroll/TimecardScannerModal.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/payroll/TimecardScannerModal.tsx) (NEW), [apps/web/src/components/counter/payroll/TimecardGridTab.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/components/counter/payroll/TimecardGridTab.tsx), [apps/web/src/app/(counter)/counter/payroll/page.tsx](file:///Users/zacharyzell/OpenMechanic/apps/web/src/app/(counter)/counter/payroll/page.tsx)  
> - **E2E & Visual QA:** [tests/e2e/stage33-v131.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage33-v131.spec.ts) (NEW), [tests/e2e/stage20-v118.spec.ts](file:///Users/zacharyzell/OpenMechanic/tests/e2e/stage20-v118.spec.ts) (must stay green), `docs/screenshots/Z76-*.png`

---

## 1. Executive Summary & Architectural Principles

OpenMechanic V1.31 (`v0.31.0` / `Z76`) adds a **Paper Time Card Photo Scanner & Digital Excel Timecard Workbench** directly into the Mon–Fri Weekly Timecard Grid (`/counter/payroll`), enabling bookkeepers, managers, and shop owners to photograph or upload a punched paper timecard, review and edit extracted timestamps side-by-side against the zoomed/rotated photo, toggle rounding and overtime rules live, export formatted `.xlsx` / `.csv` workbooks, and commit verified punches directly into `tech_time_entries`:

1. **Exact Punch Storage Semantics (Zero Lunch Double-Counting):**  
   Empirical audit ([28-paper-timecard-scanner-ocr-xlsx.md §2](file:///Users/zacharyzell/OpenMechanic/docs/research/28-paper-timecard-scanner-ocr-xlsx.md)) proved that `GET /v1/payroll/timecard-grid`, `computeAndPopulateDraftLines` -> `calculateEmployeePayrollLine`, `bay-timecard.ts`, and `reports.ts` **never subtract `MEAL_BREAK` from `SHIFT_CLOCK`**. Committing a day with lunch (`am_in`, `lunch_out`, `lunch_in`, `pm_out`) **must** insert:
   - `SHIFT_CLOCK` (`am_in -> lunch_out`)
   - `MEAL_BREAK` (`lunch_out -> lunch_in`)
   - `SHIFT_CLOCK` (`lunch_in -> pm_out`)
   And a day without lunch **must** insert a single `SHIFT_CLOCK` (`am_in -> pm_out`). Both `GET /v1/payroll/timecard-grid` and `POST /v1/payroll/periods` then compute identical worked and break minutes with zero changes to `packages/finance/src/payroll.ts` or `packages/db/`.
2. **Zero Schema, Enum, Migration, or Seed Churn:**  
   `packages/contracts/src/enums.ts`, `packages/db/src/schema.ts`, `packages/db/migrations/**`, and `packages/db/src/seed.ts` remain **0 diff**.
3. **3-Tier Hybrid OCR Pipeline (Zero Mandatory Cloud Key, Zero New Dependencies):**  
   - **Tier 1 (Cloud):** Gemini Vision (`gemini-2.5-flash` via native `fetch` + `x-goog-api-key` + `responseMimeType: "application/json"`) when `GEMINI_API_KEY` is configured.  
   - **Tier 2 (Local OS):** macOS Apple Vision (`VNRecognizeTextRequest` via `execFile('/usr/bin/swift', ['-e', ...])`) on `darwin`, or `execFile('tesseract', ...)` on non-macOS, feeding pure `parseDotMatrixOcrLines(lines, weekStartYmd)`.  
   - **Tier 3 (Graceful Fallback):** Editable 5-row Mon–Fri `manual` workbench template (`HTTP 200`, `ocr_provider: 'manual'`) when neither Tier 1 nor Tier 2 extracts timestamps.
4. **Zero-Dependency OOXML `.xlsx` + Safe `.csv` Export:**  
   Built with Node 22 built-in `zlib.crc32` + Store ZIP framing (`PK\x03\x04`), styled worksheet XML, dynamic Excel formulas **plus** cached numeric `<v>` values (for Microsoft Excel, Apple Numbers, and Google Sheets compatibility), and RFC-4180 formula-injection-neutralized `.csv` via `serializeCsvRfc4180`.
5. **Single Source of Truth Across API, Web & Exports:**  
   Deterministic integer-minute math in `packages/finance/src/timecard-calc.ts` drives live React totals in `TimecardScannerModal.tsx`, backend `.xlsx`/`.csv` cached values, and `commit` segment timestamps.
6. **BOOKKEEPER Parity & Strict RBAC:**  
   Gated with `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])` — allowing `OWNER`, `MANAGER`, and `BOOKKEEPER` while returning `403` for `TECH`, `SERVICE_ADVISOR`, and `PARTS_MANAGER`, and preserving `BOOKKEEPER` `403` restrictions on period creation/approval/lock/void (`stage20-v118.spec.ts`).
7. **Strict `DEBRAND_CLEAN`:**  
   Zero personal names, real shop names, domains, or tunnel credentials anywhere in code, tests, fixtures, or screenshots.

---

## 2. Stage 2A: Finance Math, Contracts & Backend (`api-builder`)

> **Guardrails:**  
> - `git diff -- packages/contracts/src/enums.ts` **MUST** be 0 lines.  
> - `git diff -- packages/db/src/schema.ts` **MUST** be 0 lines.  
> - `git diff -- packages/db/migrations/` **MUST** be 0 lines.  
> - `git diff -- packages/db/src/seed.ts` **MUST** be 0 lines.  
> - Zero new npm dependencies in any `package.json`.

### 2.1 `packages/finance/src/timecard-calc.ts`, `index.ts` & `tests/timecard-calc.test.ts`

1. **Exports & Types (`packages/finance/src/timecard-calc.ts`):**
   - `TimecardRoundingMode`: `'none' | '5m' | '6m' | '15m'`
   - `TimecardOvertimeRule`: `'ca_daily_8h' | 'standard_weekly_40h'`
   - Pure integer-minute helpers (no floating-point accumulation):
     - `parseHhMmToMinutes(hhmm: string | null | undefined): number | null` — strictly parses `HH:MM` (`00:00..23:59`) into `[0..1439]`; returns `null` for `null`/`undefined`/empty or invalid strings.
     - `formatMinutesToHhMm(minutes: number): string` — clamps `[0..1439]` and formats `HH:MM`.
     - `formatMinutesTo12Hour(hhmm: string | null | undefined): string` — formats e.g. `'08:02'` -> `'8:02 AM'`, `'13:30'` -> `'1:30 PM'`, `null` -> `'—'`.
     - `roundMinutesOfDay(minutes: number, mode: TimecardRoundingMode): number`:
       - `'none'`: unchanged
       - `'5m'`: `Math.round(minutes / 5) * 5`
       - `'6m'`: `Math.round(minutes / 6) * 6`
       - `'15m'`: `Math.round(minutes / 15) * 15`
       - Clamped to `Math.min(1439, Math.max(0, rounded))` so rounded punch timestamps remain valid same-day `HH:MM`.
     - `formatMinutesHm(totalMinutes: number): string` — formats non-negative integer minutes as `'39h 10m'` (minutes zero-padded to 2 digits, e.g. `0 -> '0h 00m'`, `510 -> '8h 30m'`, `2350 -> '39h 10m'`).
     - `formatMinutesDecimalHours(totalMinutes: number): string` — deterministic integer half-up rounding to hundredths of an hour using `mulDivHalfUp(BigInt(Math.max(0, Math.round(totalMinutes))), 100n, 60n)` from `./rounding.js`: e.g. `2350 -> 3917n -> '39.17'`, `510 -> 850n -> '8.50'`, `0 -> '0.00'`.
2. **Daily & Weekly Calculation Functions:**
   - `calculateTimecardDay(day: TimecardDayInput, roundingMode: TimecardRoundingMode, overtimeRule: TimecardOvertimeRule): TimecardDayCalculation`:
     - Parses `am_in`, `lunch_out`, `lunch_in`, `pm_out`.
     - Applies `roundMinutesOfDay` to each present timestamp so displayed timestamps, live math, `.xlsx` sheet cells, and committed DB segments match 100%.
     - Validates chronological ordering:
       - If both `am_in` and `pm_out` exist and `pmOut < amIn` -> `validationError = 'PM Out must be on or after AM In'`.
       - If partial lunch (`lunch_out` XOR `lunch_in`) -> `validationError = 'Both Lunch Out and Lunch In are required when a lunch break is entered'`.
       - If both lunch punches exist and (`lunchOut < amIn` or `lunchIn < lunchOut` or `pmOut < lunchIn`) -> `validationError = 'Punches must follow chronological order (AM In ≤ Lunch Out ≤ Lunch In ≤ PM Out)'`.
       - If one of `am_in` or `pm_out` is present without the other -> `validationError = 'Both AM In and PM Out are required for a worked shift'`.
     - When valid and both `am_in` and `pm_out` are present:
       - `grossSpanMinutes = pmOut - amIn`
       - `lunchMinutes = (lunchOut !== null && lunchIn !== null) ? (lunchIn - lunchOut) : 0`
       - `netWorkedMinutes = Math.max(0, grossSpanMinutes - lunchMinutes)`
     - **Meal Break Compliance Warning (>5h shift with <30m or no lunch):**
       - `mealBreakWarning = grossSpanMinutes > 300 && lunchMinutes < 30`
       - `mealBreakWarningMessage = mealBreakWarning ? (lunchMinutes === 0 ? 'Shift exceeds 5h without a meal break (CA § 512)' : 'Shift exceeds 5h with a meal break under 30m (CA § 512)') : null`
     - **Daily Overtime Split:**
       - For `'ca_daily_8h'`:
         - `regularMinutes = Math.min(480, netWorkedMinutes)`
         - `overtimeMinutes = Math.max(0, Math.min(240, netWorkedMinutes - 480))` (hours >8h up to 12h at 1.5x)
         - `doubleTimeMinutes = Math.max(0, netWorkedMinutes - 720)` (hours >12h at 2.0x)
       - For `'standard_weekly_40h'`:
         - Daily row sets `regularMinutes = netWorkedMinutes`, `overtimeMinutes = 0`, `doubleTimeMinutes = 0` (weekly threshold applied in `calculateTimecardWeek`).
   - `calculateTimecardWeek(days: readonly TimecardDayInput[], roundingMode: TimecardRoundingMode, overtimeRule: TimecardOvertimeRule): TimecardWeekCalculation`:
     - Maps each day via `calculateTimecardDay`.
     - Sums `totalNetMinutes`, `totalLunchMinutes`, `mealWarningCount`.
     - Computes weekly totals matching the exact `.xlsx` Totals-row formulas:
       - For `'standard_weekly_40h'`:
         - `totalRegularMinutes = Math.min(2400, totalNetMinutes)`
         - `totalOvertimeMinutes = Math.max(0, totalNetMinutes - 2400)`
         - `totalDoubleTimeMinutes = 0`
       - For `'ca_daily_8h'`:
         - Let `sumDailyReg = sum(d.regularMinutes)`, `sumDailyOt = sum(d.overtimeMinutes)`, `sumDailyDt = sum(d.doubleTimeMinutes)`.
         - Enforce 40h weekly regular cap cleanly (identical to Excel `MIN(40, SUM(I...))` and `SUM(J...)+MAX(0, SUM(I...)-40)`):
           - `totalRegularMinutes = Math.min(2400, sumDailyReg)`
           - `totalOvertimeMinutes = sumDailyOt + Math.max(0, sumDailyReg - 2400)`
           - `totalDoubleTimeMinutes = sumDailyDt`
     - Computes `formattedTotalHm = formatMinutesHm(totalNetMinutes)` and `formattedTotalDecimal = formatMinutesDecimalHours(totalNetMinutes)`.
3. **Export & Tests:**
   - Re-export `export * from './timecard-calc.js';` in `packages/finance/src/index.ts`.
   - Create `packages/finance/tests/timecard-calc.test.ts` testing:
     - Standard 5-day fixture (`2350m` -> `'39h 10m'` / `'39.17'` under `'none'`; `'39h 00m'` / `'39.00'` under `'15m'`; `'5m'` and `'6m'` rounding boundaries).
     - `'ca_daily_8h'` >8h 1.5x OT and >12h (e.g. 13.5h = 810m -> 480 reg, 240 OT, 90 DT) 2.0x double-time + 6-day 48h weekly 40h regular cap.
     - `'standard_weekly_40h'` 44h week -> 2400 reg, 240 OT, 0 DT.
     - Meal break warnings: `08:00–13:00` (300m, no warning), `08:00–13:01` (301m, warning), `08:00–13:30` w/ `12:00–12:29` (29m lunch, warning), `08:00–13:30` w/ `12:00–12:30` (30m lunch, no warning).
     - Chronological & partial-lunch validation errors.

---

### 2.2 `packages/contracts/src/payroll.ts` & `packages/contracts/src/index.ts`

1. Create **NEW** `packages/contracts/src/payroll.ts` and export `export * from './payroll.js';` from `packages/contracts/src/index.ts` (leaving `enums.ts`, `v118.ts`, `v126.ts` untouched).
2. Define strict Zod schemas:
   - `TimecardRoundingModeSchema = z.enum(['none', '5m', '6m', '15m'])`
   - `TimecardOvertimeRuleSchema = z.enum(['ca_daily_8h', 'standard_weekly_40h'])`
   - `HhMmStringSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM 24-hour time')`
   - `TimecardCalendarDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')` (plus UTC calendar validity refine matching `v118.ts`).
   - `ScannedTimecardDaySchema = z.object({ date: TimecardCalendarDateSchema, day_label: z.string().trim().min(1).max(32), am_in: HhMmStringSchema.nullable(), lunch_out: HhMmStringSchema.nullable(), lunch_in: HhMmStringSchema.nullable(), pm_out: HhMmStringSchema.nullable(), confidence: z.enum(['high', 'medium', 'low']), needs_review: z.boolean(), review_reason: z.string().trim().max(240).nullable().optional().default(null), notes: z.string().trim().max(240).nullable().optional().default(null) }).strict()`
   - `TimecardScanResponseSchema = z.object({ ocr_provider: z.enum(['gemini_vision', 'apple_vision', 'tesseract', 'manual']), ocr_warnings: z.array(z.string().max(300)), employee_name_detected: z.string().trim().max(160).nullable(), matched_user_id: UuidSchema.nullable(), week_start_date: TimecardCalendarDateSchema, rounding_mode: TimecardRoundingModeSchema, overtime_rule: TimecardOvertimeRuleSchema, days: z.array(ScannedTimecardDaySchema).min(1).max(7) }).strict()`
   - `CommitTimecardDayInputSchema = z.object({ date: TimecardCalendarDateSchema, am_in: HhMmStringSchema.nullable(), lunch_out: HhMmStringSchema.nullable(), lunch_in: HhMmStringSchema.nullable(), pm_out: HhMmStringSchema.nullable(), notes: z.string().trim().max(240).nullable().optional() }).strict()` (with `.superRefine` checking both `am_in` & `pm_out` present if either is set, both `lunch_out` & `lunch_in` present if either is set, and chronological order `am_in <= lunch_out <= lunch_in <= pm_out`).
   - `CommitTimecardScanBodySchema = z.object({ user_id: UuidSchema, week_start_date: TimecardCalendarDateSchema, rounding_mode: TimecardRoundingModeSchema.default('none'), overtime_rule: TimecardOvertimeRuleSchema.default('ca_daily_8h'), override_reason: z.string().trim().min(2).max(500).default('Paper time card scan entry'), replace_existing: z.boolean().default(false), days: z.array(CommitTimecardDayInputSchema).min(1).max(7) }).strict()`
   - `CommitTimecardScanResponseSchema = z.object({ user_id: UuidSchema, week_start_date: TimecardCalendarDateSchema, committed_days: z.number().int().nonnegative(), inserted_entries_count: z.number().int().nonnegative(), replaced_entries_count: z.number().int().nonnegative(), total_net_minutes: z.number().int().nonnegative(), total_lunch_minutes: z.number().int().nonnegative(), entry_ids: z.array(UuidSchema) }).strict()`
   - `ExportTimecardScanBodySchema = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx'), employee_name: z.string().trim().min(1).max(160).default('Employee'), week_start_date: TimecardCalendarDateSchema, rounding_mode: TimecardRoundingModeSchema.default('none'), overtime_rule: TimecardOvertimeRuleSchema.default('ca_daily_8h'), days: z.array(CommitTimecardDayInputSchema).min(1).max(7) }).strict()`
3. Add schema parse & validation tests in `packages/contracts/tests/contracts.test.ts`.

---

### 2.3 `apps/api/src/config.ts`, `db.ts` & `server.ts`

1. **`apps/api/src/config.ts`:**
   - Extend `ApiConfig` with:
     ```ts
     geminiApiKey: string | null;
     geminiVisionModel: string;
     ```
   - Populate in `loadConfig`:
     ```ts
     geminiApiKey: env['GEMINI_API_KEY']?.trim() || null,
     geminiVisionModel: env['GEMINI_VISION_MODEL']?.trim() || 'gemini-2.5-flash',
     ```
2. **`apps/api/src/db.ts` & `apps/api/src/server.ts`:**
   - Add optional `geminiFetchFn?: typeof fetch` to `AppContext` (`db.ts`) and `BuildAppOptions` (`server.ts`, defaulting to `options.geminiFetchFn ?? fetch`), mirroring `qboFetchFn` (`server.ts#L82,107`) so integration tests can mock Gemini Vision deterministically without external network calls.

---

### 2.4 `apps/api/src/lib/timecard-ocr.ts`

1. **Magic-Byte Image Validation (`validateTimecardImageBuffer(buf: Buffer)`):**
   - Enforce `buf.length > 0` and `buf.length <= 12 * 1024 * 1024` (12 MB).
   - Detect strictly via leading magic bytes (never trust `mimetype` or filename extension):
     - PNG: `89 50 4E 47 0D 0A 1A 0A` -> `{ mime: 'image/png', ext: 'png' }`
     - JPEG: `FF D8 FF` -> `{ mime: 'image/jpeg', ext: 'jpg' }`
     - WebP: `RIFF` (`0..4`) + `WEBP` (`8..12`) -> `{ mime: 'image/webp', ext: 'webp' }`
     - HEIC/HEIF: `ftyp` (`4..8`) + brand in `['heic', 'heix', 'hevc', 'mif1']` (`8..12`) -> `{ mime: 'image/heic', ext: 'heic' }`
   - Any non-matching bytes (empty, text, SVG, PDF, HTML, executables) throw `ApiError(400, 'INVALID_IMAGE', 'Upload must be a valid PNG, JPEG, WebP, or HEIC timecard photo')`.
2. **Pure Exported Dot-Matrix OCR Parser (`parseDotMatrixOcrLines(lines: readonly string[], weekStartYmd: string)`):**
   - Pure, synchronous, zero-I/O function tested directly in `apps/api/tests/v131.test.ts`:
     - **Employee / Header extraction:** detects `NAME[:\s]+...` or `EMPLOYEE[:\s]+...` (excluding header labels like `TIME CARD`), plus month/day typo normalization (`NOV 80` / `N0V 30` -> `NOV 30`, `DEC 0I` -> `DEC 01`).
     - **Dot-matrix noise normalization:**
       - Meridiem fixes: `\b(P[HVXRWN]|R[MN]|P\.?\s*M\.?)\b` -> `PM` (handles `PH`, `PV`, `Px`), `\b(A[HBWN]|A\.?\s*M\.?)\b` -> `AM` (handles `AH`, `AHB`).
       - Numeric character cleanup inside time tokens: `O/Q -> 0`, `l/I/| -> 1`, `Z -> 2`, `S -> 5`, `B -> 8`.
       - Missing colon recovery (e.g. `0802 AM` -> `08:02`, `455 PM` -> `04:55`).
     - **Row matching (`MON`, `TUE`/`TUES`, `WED`, `THU`/`THUR`, `FRI`):**
       - 4 stamps -> `[am_in, lunch_out, lunch_in, pm_out]` (`confidence: 'high'` if clean, `'medium'` if noise-corrected).
       - 2 stamps -> `[am_in, pm_out]` (`lunch_out: null, lunch_in: null`).
       - 1 or 3 stamps (e.g., faint Thursday ink missing one punch) -> assigns legible stamps, sets `needs_review: true`, `confidence: 'low'`, and populates `review_reason`.
       - Missing meridiem disambiguation by column index (col 0: `5..11` AM / `12` PM; col 1: `11` AM / `12,1..3` PM; col 2: `12,1..4` PM; col 3: `1..11` PM).
       - Out-of-order timestamps automatically set `needs_review: true`.
       - Builds full 5-day Mon–Fri array anchored at `weekStartYmd` (defaulting unextracted rows to `null` punches + `needs_review: true`).
3. **3-Tier Orchestration (`scanTimecardImage(...)`):**
   - **Tier 1 (`gemini_vision`):** When `config.geminiApiKey` is set, call `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiVisionModel)}:generateContent` with header `'x-goog-api-key': config.geminiApiKey`, `inline_data: { mime_type, data: base64 }`, `generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }`, and `AbortSignal.timeout(15_000)`. Validate response with Zod; on error or empty extraction, append non-sensitive warning and fall through to Tier 2.
   - **Tier 2 (`apple_vision` / `tesseract`):** Write image bytes into `mkdtempSync(join(tmpdir(), 'om-timecard-'))` (`0600`), clean up in `finally`.
     - On `process.platform === 'darwin'`: run `execFile('/usr/bin/swift', ['-e', APPLE_VISION_SWIFT_SCRIPT, tempImagePath], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })` (zero shell interpolation!). The Swift script uses `VNRecognizeTextRequest` with `.accurate`, `usesLanguageCorrection = false`, and sorts observations top-to-bottom (`midY` descending, grouping rows within `0.018` tolerance) then left-to-right (`minX` ascending) so 4-column time rows remain aligned.
     - On non-macOS (`!== 'darwin'`): run `execFile('tesseract', [tempImagePath, 'stdout', '--psm', '6'], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 })` (skipping cleanly if `heic`), catching `ENOENT` or errors.
     - Pass extracted lines to `parseDotMatrixOcrLines(lines, weekStartYmd)`. If >= 1 timestamp extracted, return `ocr_provider: 'apple_vision' | 'tesseract'`.
   - **Tier 3 (`manual`):** Return HTTP `200`-ready payload with `ocr_provider: 'manual'`, informative `ocr_warnings`, and 5 editable Mon–Fri rows (`needs_review: true`, `confidence: 'low'`).

---

### 2.5 `apps/api/src/lib/timecard-xlsx.ts`

1. **Zero-Dependency Store ZIP Builder:**
   - Uses `crc32` from `node:zlib` (verified `function` on Node `v22.23.5`), with a compact IEEE 802.3 table fallback if needed.
   - Writes UTF-8 flag `0x0800`, Store method `0`, Local File Headers (`0x04034b50`), Central Directory Headers (`0x02014b50`), and End of Central Directory (`0x06054b50`).
2. **OOXML Workbook Structure (`buildTimecardXlsxBuffer(input)`):**
   - Package parts: `[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml` (`<calcPr calcId="191029" fullCalcOnLoad="1"/>`), `xl/_rels/workbook.xml.rels`, `xl/styles.xml`, `xl/worksheets/sheet1.xml`.
   - `xl/styles.xml`:
     - Custom `numFmtId="164"` (`0.00` decimal hours), `numFmtId="165"` (`h:mm AM/PM` for Excel time fraction `(hh * 60 + mm) / 1440`).
     - Fills including required index `0` (`none`) and index `1` (`gray125`), plus header slate fill `#1E293B`, summary row tint `#F1F5F9`, and meal-warning tint `#FEF3C7`.
   - `xl/worksheets/sheet1.xml`:
     - Explicit `<cols>` widths (`10..28`) so timestamps and labels never truncate to `###`.
     - Header metadata rows (Shop/Workbook Title, Employee Name, Week Range, Rounding Mode, Overtime Rule).
     - Table header row (`Day | Date | AM In | Lunch Out | Lunch In | PM Out | Lunch (min) | Net Worked (hrs) | Regular (hrs) | OT 1.5x (hrs) | DT 2.0x (hrs) | Notes`).
     - Per-day rows using `calculateTimecardWeek(...)` so **every formula cell emits both `<f>...</f>` AND cached `<v>...</v>`** (exact Excel decimal hours / integer minutes):
       - `G{r}` (Lunch min): `IF(AND(ISNUMBER(D{r}),ISNUMBER(E{r})),ROUND((E{r}-D{r})*1440,0),0)`
       - `H{r}` (Net hrs): `IF(AND(ISNUMBER(C{r}),ISNUMBER(F{r})),MAX(0,ROUND((F{r}-C{r})*24,4)-G{r}/60),0)`
       - `I{r}`, `J{r}`, `K{r}`: for `ca_daily_8h`, `MIN(8,H{r})`, `MAX(0,MIN(4,H{r}-8))`, `MAX(0,H{r}-12)`; for `standard_weekly_40h`, `H{r}`, `0`, `0`.
     - Weekly Totals row (`T`):
       - `G{T}` = `SUM(G{first}:G{last})`
       - `H{T}` = `SUM(H{first}:H{last})`
       - For `ca_daily_8h`: `I{T}` = `MIN(40,SUM(I{first}:I{last}))`, `J{T}` = `SUM(J{first}:J{last})+MAX(0,SUM(I{first}:I{last})-40)`, `K{T}` = `SUM(K{first}:K{last})`.
       - For `standard_weekly_40h`: `I{T}` = `MIN(40,H{T})`, `J{T}` = `MAX(0,H{T}-40)`, `K{T}` = `0`.
     - All text cells (`employee_name`, `day_label`, `notes`) use `t="inlineStr"><is><t>{escapeXml(stripControlChars(str))}</t></is>` so strings can never execute as spreadsheet formulas or break XML parsing.
3. **Safe `.csv` Generator (`buildTimecardCsvString(input)`):**
   - Uses `calculateTimecardWeek(...)` and reuses `serializeCsvRfc4180` from `apps/api/src/lib/csv.ts` (RFC-4180 CRLF + OWASP formula-injection neutralization for leading `=`, `+`, `-`, `@`, `\t`, `\r`) with columns matching the `.xlsx` sheet plus a Weekly Totals summary row.

---

### 2.6 `apps/api/src/routes/payroll.ts`

Add three routes inside `registerPayrollRoutes(app, ctx)`:

1. **`POST /v1/payroll/timecard-scanner/scan`:**
   - Auth & RBAC: `requireAuth` + `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])` (`OWNER`, `MANAGER`, `BOOKKEEPER` allowed; `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER` `403`).
   - Input handling:
     - Supports `multipart/form-data` (`for await (const part of request.parts({ limits: { fileSize: 12 * 1024 * 1024 + 4096, files: 1 } }))`) reading `file` buffer + optional fields (`week_start_date`, `rounding_mode`, `overtime_rule`), catching `FST_REQ_FILE_TOO_LARGE` as `400 IMAGE_TOO_LARGE` / `413`.
     - Also supports JSON body `{ image_base64 / data_url, week_start_date, rounding_mode, overtime_rule }` for lightweight API/mobile callers.
   - Magic-byte check via `validateTimecardImageBuffer(buf)` -> `400 INVALID_IMAGE` on invalid/empty files.
   - Resolve `weekStartYmd` inside `runTenantTx` via `loadShopClock` + `computeMonFriWeekAndPayday(anchor, settings.payday_offset_days)` (if `week_start_date` was omitted, defaults to current Mon–Fri Monday), and load active shop employee names (`listActiveUsersWithPlans`) to match `employee_name_detected -> matched_user_id` (case-insensitive substring/exact match, never leaking coworker rates).
   - Call `scanTimecardImage(...)` with `ctx.config` + `ctx.geminiFetchFn`.
   - Validate and return `TimecardScanResponseSchema.parse(...)`.

2. **`POST /v1/payroll/timecard-scanner/export`:**
   - Auth & RBAC: `requireAuth` + `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`.
   - Validate body with `ExportTimecardScanBodySchema`.
   - Compute server-side via `calculateTimecardWeek(...)` (reject `400 INVALID_TIMECARD_ROW` if any day has a `validationError`).
   - If `format === 'csv'`: return `buildTimecardCsvString(...)` with `Content-Type: text/csv; charset=utf-8` and safe `Content-Disposition: attachment; filename="openmechanic-timecard-${safeDate}.csv"`.
   - If `format === 'xlsx'`: return `buildTimecardXlsxBuffer(...)` with `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` and safe `Content-Disposition: attachment; filename="openmechanic-timecard-${safeDate}.xlsx"`.

3. **`POST /v1/payroll/timecard-scanner/commit`:**
   - Auth & RBAC: `requireAuth` + `requireAnyPermission(session, ['payroll.run_approve', 'accounting.closeout_tax'])`.
   - Validate body with `CommitTimecardScanBodySchema`.
   - Pre-validate all days via `calculateTimecardWeek(body.days, body.rounding_mode, body.overtime_rule)` — if any row has `validationError`, throw `400 INVALID_TIMECARD_ROW`.
   - Inside `runTenantTx(ctx, session.shopId, session.userId, async (client) => { ... })`:
     1. Verify `body.user_id` is an active member of `session.shopId` (`user_shop_roles JOIN users WHERE u.is_active = true`); else `404 EMPLOYEE_NOT_FOUND`.
     2. Load `shop.timezone` via `loadShopClock(client, session.shopId)`.
     3. For every day with worked punches (`am_in` & `pm_out`), convert local wall-clock `(day.date, hhmm)` to UTC `timestamptz` in PostgreSQL via:
        ```sql
        SELECT ((($1::date + $2::time)::timestamp) AT TIME ZONE $3) AS ts
        ```
        (DST-safe shop wall-clock conversion, matching `payroll.ts:1801-1802,2650-2651`).
     4. **Locked-Period Guard (`409 PAYROLL_ENTRY_LOCKED`):**
        - Check `payroll_periods` for any `LOCKED` period overlapping any committed day's start/end timestamp (`period_start_at <= $ts::timestamptz AND period_end_at > $ts::timestamptz`).
        - Check `tech_time_entries` for any existing row belonging to `(session.shopId, body.user_id)` on the committed local dates (`to_char((started_at AT TIME ZONE $tz)::date, 'YYYY-MM-DD') = ANY($dates)`) where `is_locked_for_payroll = true`.
        - If either matches, throw `ApiError(409, 'PAYROLL_ENTRY_LOCKED', ...)` before any delete/insert.
     5. **Optional Replace Unlocked Day Punches (`replace_existing`):**
        - If `body.replace_existing === true`, delete only unlocked `SHIFT_CLOCK` and `MEAL_BREAK` entries for `(session.shopId, body.user_id)` on those specific local dates (`AND is_locked_for_payroll = false AND entry_kind IN ('SHIFT_CLOCK', 'MEAL_BREAK')`) — never deleting `JOB_WORK`, `FLAT_RATE_FLAG`, `FLAG_ADJUSTMENT`, or locked entries!
        - If `body.replace_existing === false`, check whether unlocked `SHIFT_CLOCK` / `MEAL_BREAK` entries already exist on any of the committed worked dates; if so, throw `409 TIMECARD_DAY_ALREADY_EXISTS` with helpful message to enable "Replace existing day punches" (keeps retries/double-clicks idempotent and safe).
     6. **Exact Segment Insertion (`tech_time_entries`):**
        - When day has `lunch_out` and `lunch_in` (and `lunchMinutes > 0`):
          - Insert `SHIFT_CLOCK`: `roundedAmIn -> roundedLunchOut` (`clocked_minutes = lunchOutMin - amInMin`)
          - Insert `MEAL_BREAK`: `roundedLunchOut -> roundedLunchIn` (`clocked_minutes = lunchInMin - lunchOutMin`)
          - Insert `SHIFT_CLOCK`: `roundedLunchIn -> roundedPmOut` (`clocked_minutes = pmOutMin - lunchInMin`)
        - When day has no lunch (`lunch_out === null && lunch_in === null`, or `lunchMinutes === 0`):
          - Insert `SHIFT_CLOCK`: `roundedAmIn -> roundedPmOut` (`clocked_minutes = pmOutMin - amInMin`)
        - Skip days where `am_in === null && pm_out === null` (e.g., sick/off day).
        - Every inserted row sets `flagged_hours = 0.00`, `override_reason = body.override_reason` (or day note appended), `adjusted_by_user_id = session.userId`.
     7. **Audit Log & SSE:**
        - Insert `appendAuditLog(client, { ..., entityType: 'tech_time_entry', entityId: body.user_id, action: 'TIME_CARD_SCAN_COMMITTED', after: { week_start_date, rounding_mode, overtime_rule, committed_days, inserted_entries_count, replaced_entries_count, total_net_minutes, total_lunch_minutes, entry_ids } })`.
        - After transaction commits, publish `ctx.events.publish(session.shopId, 'payroll.updated', { kind: 'timecard_scan_committed', userId: body.user_id, weekStartDate: body.week_start_date })`.
   - Return HTTP `201` with `CommitTimecardScanResponseSchema.parse(...)`.

---

### 2.7 `apps/api/tests/v131.test.ts`

Comprehensive Vitest API & unit suite using ephemeral PostgreSQL (`initdb` + `pg_ctl` + `runMigrations` + `seedTwoShops`), matching `v126.test.ts`:
1. **`parseDotMatrixOcrLines` unit tests:**
   - Parses noisy 5-day card (`PH`/`PV`/`Px` -> `PM`, `AH`/`AHB` -> `AM`, `NOV 80` -> `NOV 30`, missing colons, `O8:02`), flags faint/odd-punch Thursday row with `needs_review: true` + `confidence: 'low'`.
2. **`.xlsx` & `.csv` unit tests:**
   - `buildTimecardXlsxBuffer` produces valid ZIP starting with `PK\x03\x04` (`0x50 0x4b 0x03 0x04`), contains all 6 OOXML XML entries, embeds formulas (`=IF(...)`, `=SUM(...)`) + cached `<v>` values matching `calculateTimecardWeek`, and escapes XML / neutralizes formula-injection strings.
   - `buildTimecardCsvString` produces RFC-4180 CRLF output and neutralizes `=CMD|'...'` cells.
3. **Upload validation & OCR fallback integration tests:**
   - Rejects non-image payload (text/PDF/corrupt bytes) with `400 INVALID_IMAGE`.
   - Tier 1 Gemini Vision mocked via `buildApp({ geminiFetchFn })` parses JSON response (`ocr_provider: 'gemini_vision'`).
   - Tier 3 `manual` fallback returns `200` with 5 editable rows when `geminiApiKey` is unset and blank PNG has no OCR text.
4. **Export & Commit end-to-end DB + Payroll consistency:**
   - `POST /v1/payroll/timecard-scanner/export` returns `.xlsx` (`PK` bytes) and `.csv`.
   - `POST /v1/payroll/timecard-scanner/commit` with a 5-day `39h 10m` (`2350` min worked, `150` min lunch) card inserts 15 rows (`10 SHIFT_CLOCK` + `5 MEAL_BREAK`).
   - Verify `GET /v1/payroll/timecard-grid` returns `total_clocked_minutes === 2350` and `total_break_minutes === 150`.
   - Verify `POST /v1/payroll/periods` for that week computes `productive_minutes === 2350`, `unpaid_meal_minutes === 150`, and `total_clocked_minutes === 2350` (confirming **zero** lunch double-counting!).
5. **Locked Period `409 PAYROLL_ENTRY_LOCKED` & `replace_existing`:**
   - Approve & lock the payroll period -> subsequent commit on those dates returns `409 PAYROLL_ENTRY_LOCKED` and writes 0 rows; voiding unlocks and allows `replace_existing: true` re-commit.
6. **RBAC & Cross-Tenant Isolation:**
   - `OWNER`, `MANAGER`, `BOOKKEEPER` succeed (`200`/`201`) on `scan`, `export`, and `commit`.
   - `BOOKKEEPER` still gets `403` on `POST /v1/payroll/periods` and `PUT /v1/payroll/settings`.
   - `TECH`, `SERVICE_ADVISOR`, `PARTS_MANAGER` get `403` on `scan`, `export`, and `commit`.
   - Shop B `OWNER` cannot commit to Shop A's employee (`404 EMPLOYEE_NOT_FOUND`), and Shop A's grid is unaffected.

---

## 3. Stage 2B: Counter Web UI (`counter-ui-builder`)

> **Guardrails:**  
> - Use `import type { ... } from '@openmechanic/contracts'` only (never runtime `@openmechanic/contracts` imports in Next.js client components).  
> - Runtime math/formatting helpers come strictly from `@openmechanic/finance`.  
> - Semantic CSS design tokens only (`--bg-canvas`, `--bg-surface`, `--bg-surface-alt`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-strong`, `--border-subtle`, `--accent-primary`, `--accent-solid`, `--accent-solid-fg`, `--pass-*`, `--monitor-*`, `--urgent-*`) for Light (`daylight`) and Dark (`underlift`) parity.  
> - Zero horizontal overflow (`scrollWidth <= innerWidth`) across `1440px`, `720px`, `390px`, and `344px`, and `>= 44px` touch targets on mobile.

### 3.1 `apps/web/src/lib/api-client.ts`

1. Import types (`import type { ... } from '@openmechanic/contracts'`):
   `CommitTimecardScanBody`, `CommitTimecardScanResponse`, `ExportTimecardScanBody`, `ScannedTimecardDay`, `TimecardOvertimeRule`, `TimecardRoundingMode`, `TimecardScanResponse`, and re-export them alongside existing payroll types.
2. Add to `payrollApi`:
   - `scanTimecard: (formData: FormData) => apiFetch<TimecardScanResponse>('/v1/payroll/timecard-scanner/scan', { method: 'POST', body: formData })`
   - `exportScannedTimecard: async (body: ExportTimecardScanBody): Promise<{ blob: Blob; filename: string }>` using `buildApiUrl('/v1/payroll/timecard-scanner/export')` + `fetch(..., { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })` (throws `ApiError` on `!res.ok`).
   - `commitScannedTimecard: (body: CommitTimecardScanBody) => apiFetch<CommitTimecardScanResponse>('/v1/payroll/timecard-scanner/commit', { method: 'POST', body })`

### 3.2 `apps/web/src/components/counter/payroll/TimecardScannerModal.tsx` (NEW)

1. **Modal Shell (`ModalSheet`):**
   - `size="full"`, `testId="z76-timecard-scanner-modal"`, title `"Scan Paper Time Card & Digital Workbench"`.
   - Props:
     ```ts
     export interface TimecardScannerModalProps {
       open: boolean;
       onClose: () => void;
       employees: TimecardGridEmployeeRow[];
       defaultWeekStart: string;
       onCommitted: (result: CommitTimecardScanResponse, employeeName: string) => Promise<void> | void;
       onNotice: (msg: string | null) => void;
     }
     ```
2. **Step 1 / Top Strip — Photo Upload + Blank Sheet + OCR Status:**
   - Hidden or accessible file `<input type="file" accept="image/png,image/jpeg,image/webp,image/heic,.png,.jpg,.jpeg,.webp,.heic" capture="environment" data-testid="z76-timecard-file-input" />` paired with a clear upload dropzone button (`min-h-[44px]`, `data-testid="z76-upload-photo-btn"`) and a `"Start Blank Sheet"` button (`min-h-[44px]`, `data-testid="z76-start-blank-sheet-btn"`).
   - Displays OCR provider badge (`data-testid="z76-ocr-provider-badge"`: e.g. `Gemini Vision`, `Apple Vision (Local)`, `Tesseract (Local)`, or `Manual Entry`) and any `ocr_warnings` in a crisp `--monitor-*` callout.
3. **Configuration Controls & Live KPI Strip:**
   - **Employee Selector** (`data-testid="z76-employee-select"`, `min-h-[44px]`): lists active shop employees from `employees`.
   - **Week Start (Monday)** (`type="date"`, `data-testid="z76-week-start-input"`, `min-h-[44px]`): recomputes Mon–Fri `date` & `day_label` cells immediately when changed.
   - **Punch Rounding** (`data-testid="z76-rounding-select"`, `min-h-[44px]`): `Exact (None)` (`none`), `Nearest 5m` (`5m`), `Nearest 6m (0.1h)` (`6m`), `Nearest 15m` (`15m`).
   - **Overtime Rule** (`data-testid="z76-ot-rule-select"`, `min-h-[44px]`): `CA Daily 8h + >12h DT` (`ca_daily_8h`), `Weekly >40h` (`standard_weekly_40h`).
   - **Replace Existing Unlocked Punches** checkbox (`data-testid="z76-replace-existing-checkbox"`): checked or user-toggleable when re-scanning an employee's week.
   - **Live Summary KPIs** (computed on every keystroke/toggle via `calculateTimecardWeek`, `formatMinutesHm`, `formatMinutesDecimalHours` from `@openmechanic/finance`, `tabular-nums`):
     - Total Net Worked: `<span data-testid="z76-total-hm">{calc.formattedTotalHm}</span>` (`39h 10m`) + `<span data-testid="z76-total-decimal">{calc.formattedTotalDecimal}</span>` (`39.17`)
     - Regular / OT 1.5x / DT 2.0x / Meal Break totals
     - Meal Break Compliance Badge (`data-testid="z76-meal-warning-badge"`) when `calc.mealWarningCount > 0`.
4. **Side-by-Side Desktop Workbench (`lg:grid-cols-12`) & Stacked Mobile Cards:**
   - **Left Pane (`lg:col-span-5`):** Photo Previewer with `Zoom Out`, `Zoom In` (`0.75x..2.5x`), `Reset`, and `Rotate 90°` (`0/90/180/270`) buttons (`min-h-[44px]`), rendering the uploaded `URL.createObjectURL(file)` image cleanly inside an `overflow-auto` container (revoking object URLs on unmount/replace).
   - **Right Pane (`lg:col-span-7`):**
     - **Desktop (`hidden md:block`):** Spreadsheet-like editable table (`tabular-nums`) with columns `Day`, `AM In`, `Lunch Out`, `Lunch In`, `PM Out`, `Lunch`, `Net`, `Reg / OT / DT`, `Status / Warnings`. Rows with `needs_review` highlight subtly with `--monitor-*`; rows with `mealBreakWarning` or `validationError` show compact accessible badges.
     - **Mobile (`md:hidden`):** Stacked vertical day cards (`data-testid="z76-mobile-day-card-0"` .. `4`) with 2-column punch input grids (`min-h-[44px]` `<input type="time">` fields), Lunch/Net/OT readout, and `Needs Review` / `Meal Break` badges — zero horizontal overflow at `344px` and `390px`.
5. **Footer Action Bar (`flex-wrap`, `min-h-[44px]`):**
   - `Export Excel (.xlsx)` (`data-testid="z76-export-xlsx-btn"`) -> calls `payrollApi.exportScannedTimecard({ format: 'xlsx', ... })` and triggers browser download.
   - `Export CSV (.csv)` (`data-testid="z76-export-csv-btn"`) -> calls `payrollApi.exportScannedTimecard({ format: 'csv', ... })` and triggers browser download.
   - `Commit to Timecard Grid` (`data-testid="z76-commit-timecard-btn"`) -> disabled when no valid employee or any row has `validationError` or `totalNetMinutes === 0`; calls `payrollApi.commitScannedTimecard(...)`, closes modal, and triggers `onCommitted(...)`.

### 3.3 `TimecardGridTab.tsx` & `apps/web/src/app/(counter)/counter/payroll/page.tsx`

1. **`TimecardGridTab.tsx`:**
   - Add `"Scan Paper Time Card"` button (`data-testid="z76-open-timecard-scanner-btn"`, `variant="primary"`, `min-h-[44px]` on mobile / compact on desktop) in the week-controls toolbar (`#L222-L265`).
   - Support optional `autoOpenScanner?: boolean` / `onScannerAutoOpened?: () => void` props so `payroll/page.tsx` can also jump straight from the Weekly Header into the scanner modal if desired.
   - Render `<TimecardScannerModal ... />`; inside `onCommitted`, call `await loadGrid(result.week_start_date)` and `setSelectedWeek(result.week_start_date)` so the newly committed Mon–Fri cells (`total_clocked_minutes`, `total_break_minutes`) appear immediately!
2. **`apps/web/src/app/(counter)/counter/payroll/page.tsx`:**
   - Add an optional quick-jump `"Scan Time Card"` button (`data-testid="z76-header-scan-timecard-btn"`) in the header action bar (`canViewShopPayroll` — visible to `OWNER`, `MANAGER`, `BOOKKEEPER`) that switches `activeTab` to `'timecard-grid'` and opens the scanner modal.
   - Keep all existing `z63-*` / `z71-*` `data-testid`s and `BOOKKEEPER` read/export-only restrictions on `runs`/`settings` intact so `stage20-v118.spec.ts` and `stage28-v126.spec.ts` remain 100% green.

---

## 4. Stage 3: Playwright E2E (`tests/e2e/stage33-v131.spec.ts`) & Visual QA Matrix

### 4.1 `tests/e2e/stage33-v131.spec.ts`

Follows `e2e-server.ts` + `stage28-v126.spec.ts` / `stage32-v130.spec.ts` conventions (ephemeral Postgres + `runMigrations` + `seedTwoShops` + `seedGenuineMotorsDemoExtras` + seeded `BOOKKEEPER` user + Next.js standalone/prod server + proxy):

1. **Programmatic Punched Timecard PNG Generator:**
   - Inside the test, render a high-contrast synthetic paper dot-matrix timecard HTML template onto an offscreen Playwright page and capture an element PNG (`Buffer`) containing 5 Mon–Fri rows producing **`39h 10m` (`39.17`)** under `none` rounding (and **`39h 00m` (`39.00`)** under `15m` rounding):
     - Mon: `08:02 AM` | `12:01 PM` | `12:31 PM` | `05:00 PM` (`508m`, lunch `30m`)
     - Tue: `07:58 AM` | `12:00 PM` | `12:30 PM` | `04:30 PM` (`482m`, lunch `30m`)
     - Wed: `08:00 AM` | `12:05 PM` | `12:35 PM` | `05:05 PM` (`515m`, lunch `30m`)
     - Thu: `08:10 AM` | `12:00 PM` | `12:30 PM` | `04:15 PM` (`455m`, lunch `30m`)
     - Fri: `08:00 AM` | `12:00 PM` | `12:30 PM` | `03:00 PM` (`390m`, lunch `30m`)
   - Note: In CI/headless environments where Apple Vision / Gemini key may or may not extract all 20 cells, verify the upload produces `200`, inspect extracted rows, and fill/verify any `needs_review` cells via the workbench inputs so both OCR extraction and live editable cell behavior are deterministically verified!
2. **Workbench Live Math, Rounding & Overtime Toggles:**
   - Login as `BOOKKEEPER` (proving `BOOKKEEPER` scanner parity!), open `/counter/payroll` -> `Mon–Fri Timecard Grid` tab -> click `z76-open-timecard-scanner-btn`.
   - Upload the generated PNG via `z76-timecard-file-input`, verify photo preview renders, enter/confirm the 5 rows, and assert:
     - `z76-total-hm` === `'39h 10m'`
     - `z76-total-decimal` === `'39.17'`
   - Toggle `z76-rounding-select` to `'15m'` -> assert `z76-total-hm` updates live to `'39h 00m'` and `z76-total-decimal` to `'39.00'`; toggle back to `'none'` -> `'39h 10m'` / `'39.17'`.
   - Toggle `z76-ot-rule-select` between `'ca_daily_8h'` (shows daily OT on Mon/Tue/Wed) and `'standard_weekly_40h'` (`0h 00m` OT because `39.17h < 40h`).
   - Test meal break compliance badge (`z76-meal-warning-badge`) briefly by clearing Friday's lunch on a `>5h` shift and restoring it.
3. **Excel (`.xlsx`) & CSV (`.csv`) Downloads:**
   - Click `z76-export-xlsx-btn`, capture Playwright `download`, read bytes and assert ZIP magic bytes `PK\x03\x04` (`0x50 0x4b 0x03 0x04`) and non-zero size (`> 1500` bytes).
   - Click `z76-export-csv-btn`, capture Playwright `download`, read UTF-8 text and assert Mon–Fri rows + `39.17` total + RFC-4180 CRLF.
4. **Commit -> Mon–Fri Timecard Grid Persistence:**
   - Select the target employee in `z76-employee-select`, click `z76-commit-timecard-btn`, verify modal closes, notice banner renders, and the employee row in `z71-timecard-grid-table` shows `39.17h clk` and `Brk 150m`.
   - Reload page, re-open `Mon–Fri Timecard Grid`, confirm DB persistence (`39.17h clk` / `Brk 150m`).
5. **RBAC Isolation:**
   - Login as `TECH` -> verify `/v1/payroll/timecard-scanner/scan`, `/export`, and `/commit` return `403`, and `z76-open-timecard-scanner-btn` is not accessible.
   - Verify `BOOKKEEPER` still gets `403` on `POST /v1/payroll/periods`.
6. **Accessibility & Responsive Overflow Sweep:**
   - Full-ruleset `@axe-core/playwright` check (`0` violations) on `TimecardScannerModal` and `TimecardGridTab` in **both** `daylight` (Light) and `underlift` (Dark) themes.
   - Assert `0px` horizontal overflow (`documentElement.scrollWidth <= window.innerWidth`) at `1440x900`, `720x1024`, `390x844`, and `344x882` (both with the modal open and on the grid after commit).

### 4.2 Visual Screenshot Matrix (`docs/screenshots/Z76-*.png`)

| Screenshot Filename | Viewport / Theme | Target Surface |
| :--- | :--- | :--- |
| `Z76-01-timecard-grid-light.png` | `1440x900` Light | `Mon–Fri Timecard Grid` showing `Scan Paper Time Card` button & committed `39.17h clk` / `Brk 150m` row |
| `Z76-02-scanner-workbench-light.png` | `1440x900` Light | `TimecardScannerModal` side-by-side zoomed paper card photo + `39h 10m` / `39.17` digital Excel sheet |
| `Z76-03-scanner-workbench-dark.png` | `1440x900` Dark (`underlift`) | `TimecardScannerModal` in dark theme with CA daily OT & rounding controls |
| `Z76-04-scanner-closeup.png` | `1440x900` Light (1:1 clip) | 1:1 crop of live calculation table (`AM In`..`PM Out`, `39h 10m`, `39.17`, `.xlsx`/`.csv`/Commit footer) |
| `Z76-05-scanner-mobile-390.png` | `390x844` Light | `TimecardScannerModal` stacked mobile day cards (`0px` horizontal overflow, `>= 44px` touch targets) |
| `Z76-06-scanner-mobile-344.png` | `344x882` Light | `TimecardScannerModal` narrow mobile (`344px`, `0px` horizontal overflow) |
| `Z76-07-ios-simulator.png` | Live iPhone Simulator | Live iOS Simulator capture of `/counter/payroll` Timecard Scanner / Grid (captured during Stage 3 visual sign-off) |

---

## 5. Verification Gates Before Completion

1. `pnpm typecheck` (all workspace packages green)
2. `pnpm build` (all workspace packages + Next.js production build green)
3. `pnpm --filter @openmechanic/finance test` + `pnpm --filter @openmechanic/contracts test`
4. `pnpm --filter @openmechanic/api test` (including `tests/v131.test.ts` and `tests/v118.test.ts` / `tests/v126.test.ts`)
5. Playwright E2E `stage33-v131.spec.ts` + regression check on `stage20-v118.spec.ts` & `stage28-v126.spec.ts`
6. Zero personal names / shop names / tokens (`DEBRAND_CLEAN`), and `0 diff` on `enums.ts`, `schema.ts`, `migrations/**`, and `seed.ts`.
