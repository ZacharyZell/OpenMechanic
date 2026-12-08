import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import {
  HhMmStringSchema,
  type OcrProvider,
  type ScannedTimecardDay,
  type TimecardOvertimeRule,
  type TimecardRoundingMode,
} from '@openmechanic/contracts';
import { deriveDayLabelFromYmd, formatMinutesToHhMm, parseHhMmToMinutes } from '@openmechanic/finance';
import { ApiError } from '../auth.js';
import type { ApiConfig } from '../config.js';

const execFileAsync = promisify(execFile);

export const MAX_TIMECARD_IMAGE_BYTES = 12 * 1024 * 1024;

export interface DetectedTimecardImage {
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/heic';
  ext: 'png' | 'jpg' | 'webp' | 'heic';
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'mif1']);

/**
 * Validates uploaded buffer size and leading magic bytes (never trusts MIME or file extension).
 */
export function validateTimecardImageBuffer(buf: Buffer): DetectedTimecardImage {
  if (buf.length > MAX_TIMECARD_IMAGE_BYTES) {
    throw new ApiError(
      413,
      'IMAGE_TOO_LARGE',
      'Timecard photo exceeds the 12 MB upload limit',
    );
  }
  if (buf.length === 0) {
    throw new ApiError(
      400,
      'INVALID_IMAGE',
      'Upload must be a valid PNG, JPEG, WebP, or HEIC timecard photo',
    );
  }

  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').toLowerCase();
    if (HEIC_BRANDS.has(brand)) {
      return { mime: 'image/heic', ext: 'heic' };
    }
  }

  throw new ApiError(
    400,
    'INVALID_IMAGE',
    'Upload must be a valid PNG, JPEG, WebP, or HEIC timecard photo',
  );
}

export function addUtcDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function buildBlankWeekDays(weekStartYmd: string): ScannedTimecardDay[] {
  return [0, 1, 2, 3, 4].map((offset) => {
    const date = addUtcDaysYmd(weekStartYmd, offset);
    return {
      date,
      day_label: deriveDayLabelFromYmd(date),
      am_in: null,
      lunch_out: null,
      lunch_in: null,
      pm_out: null,
      confidence: 'low',
      needs_review: true,
      review_reason: 'Enter timestamps manually or upload a clearer photo',
      notes: null,
    };
  });
}

function fixNumericOcrNoise(raw: string): { value: string; modified: boolean } {
  const mapped = raw
    .replace(/[OQ]/g, '0')
    .replace(/[lI|]/g, '1')
    .replace(/Z/g, '2')
    .replace(/S/g, '5')
    .replace(/B/g, '8');
  return { value: mapped, modified: mapped !== raw };
}

interface ExtractedStamp {
  hhmm: string;
  minutes: number;
  noisy: boolean;
}

function normalizeDotMatrixLineText(line: string): string {
  return line
    .replace(/\bN[0O]V\s*80\b/gi, 'NOV 30')
    .replace(/\bDEC\s*0[Il|]\b/gi, 'DEC 01')
    .replace(/\b(P[HVXRWN]|R[MN]|P\.?\s*M\.?)\b/gi, 'PM')
    .replace(/\b(A[HBWN]|A\.?\s*M\.?)\b/gi, 'AM');
}

function resolveStampMinutes(
  hourRaw: number,
  minuteRaw: number,
  meridiem: 'AM' | 'PM' | null,
  colIndex: number,
): number | null {
  if (minuteRaw < 0 || minuteRaw > 59 || hourRaw < 0 || hourRaw > 23) {
    return null;
  }
  if (hourRaw >= 13 && hourRaw <= 23 && meridiem === null) {
    return hourRaw * 60 + minuteRaw;
  }
  if (hourRaw > 12 && meridiem !== null) {
    return hourRaw <= 23 ? hourRaw * 60 + minuteRaw : null;
  }
  if (meridiem === 'AM') {
    const h = hourRaw === 12 ? 0 : hourRaw;
    return h * 60 + minuteRaw;
  }
  if (meridiem === 'PM') {
    const h = hourRaw === 12 ? 12 : hourRaw + 12;
    return h * 60 + minuteRaw;
  }

  // Contextual column inference when meridiem ribbon mark was missing/illegible
  if (colIndex === 0) {
    // AM In
    if (hourRaw >= 5 && hourRaw <= 12) return hourRaw * 60 + minuteRaw;
    if (hourRaw >= 1 && hourRaw <= 4) return (hourRaw + 12) * 60 + minuteRaw;
    return hourRaw * 60 + minuteRaw;
  }
  if (colIndex === 1) {
    // Lunch Out
    if (hourRaw === 11 || hourRaw === 12) return hourRaw * 60 + minuteRaw;
    if (hourRaw >= 1 && hourRaw <= 4) return (hourRaw + 12) * 60 + minuteRaw;
    return hourRaw * 60 + minuteRaw;
  }
  if (colIndex === 2) {
    // Lunch In
    if (hourRaw === 12) return 12 * 60 + minuteRaw;
    if (hourRaw >= 1 && hourRaw <= 4) return (hourRaw + 12) * 60 + minuteRaw;
    return hourRaw * 60 + minuteRaw;
  }
  // Col 3+: PM Out
  if (hourRaw >= 1 && hourRaw <= 11) return (hourRaw + 12) * 60 + minuteRaw;
  return hourRaw * 60 + minuteRaw;
}

function extractTimeStampsFromSegment(segment: string): ExtractedStamp[] {
  const normalized = normalizeDotMatrixLineText(segment);
  const tokenRegex =
    /(?:^|[\s|;,])([0-9OQIl|ZSB]{1,2}\s*[:.]\s*[0-9OQIl|ZSB]{2}|[0-9OQIl|ZSB]{3,4})(?:\s*(AM|PM))?(?=$|[\s|;,])/gi;

  const stamps: ExtractedStamp[] = [];
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(normalized)) !== null) {
    const rawTimeToken = (match[1] ?? '').replace(/\s+/g, '');
    const merRaw = match[2]?.toUpperCase();
    const meridiem: 'AM' | 'PM' | null = merRaw === 'AM' || merRaw === 'PM' ? merRaw : null;

    const fixed = fixNumericOcrNoise(rawTimeToken);
    let hour = -1;
    let minute = -1;

    if (fixed.value.includes(':') || fixed.value.includes('.')) {
      const [hStr, mStr] = fixed.value.split(/[:.]/);
      if (!hStr || !mStr || !/^\d{1,2}$/.test(hStr) || !/^\d{2}$/.test(mStr)) continue;
      hour = Number(hStr);
      minute = Number(mStr);
    } else if (/^\d{3,4}$/.test(fixed.value)) {
      if (fixed.value.length === 3) {
        hour = Number(fixed.value.slice(0, 1));
        minute = Number(fixed.value.slice(1, 3));
      } else {
        hour = Number(fixed.value.slice(0, 2));
        minute = Number(fixed.value.slice(2, 4));
      }
      if (!meridiem && hour > 23) continue;
    } else {
      continue;
    }

    const colIdx = stamps.length;
    const mins = resolveStampMinutes(hour, minute, meridiem, colIdx);
    if (mins === null) continue;
    stamps.push({
      hhmm: formatMinutesToHhMm(mins),
      minutes: mins,
      noisy: fixed.modified || !rawTimeToken.includes(':'),
    });
  }
  return stamps;
}

function matchWeekdayIndex(line: string): { dayIdx: number; remainder: string } | null {
  const trimmed = line.trim();
  const patterns: Array<{ idx: number; re: RegExp }> = [
    { idx: 0, re: /^\s*(?:MON(?:DAY)?)\b[\s:.\-|]*(.*)$/i },
    { idx: 1, re: /^\s*(?:TUE(?:S|SDAY)?)\b[\s:.\-|]*(.*)$/i },
    { idx: 2, re: /^\s*(?:WED(?:NESDAY)?)\b[\s:.\-|]*(.*)$/i },
    { idx: 3, re: /^\s*(?:THU(?:R|RS|RSDAY)?)\b[\s:.\-|]*(.*)$/i },
    { idx: 4, re: /^\s*(?:FRI(?:DAY)?)\b[\s:.\-|]*(.*)$/i },
  ];
  for (const p of patterns) {
    const m = p.re.exec(trimmed);
    if (m) {
      return { dayIdx: p.idx, remainder: m[1] ?? '' };
    }
  }
  return null;
}

/**
 * Pure dot-matrix OCR line parser extracting employee name + Mon–Fri punch rows with review flags.
 */
export function parseDotMatrixOcrLines(
  lines: readonly string[],
  weekStartYmd: string,
): {
  employee_name_detected: string | null;
  days: ScannedTimecardDay[];
  extractedStampCount: number;
  warnings: string[];
} {
  let employeeNameDetected: string | null = null;
  const warnings: string[] = [];
  const rowStamps = new Map<number, ExtractedStamp[]>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!employeeNameDetected) {
      const empMatch = /^(?:NAME|EMPLOYEE(?:\s+NAME)?|TECH(?:NICIAN)?)\s*[:\-]\s*(.+)$/i.exec(
        line,
      );
      if (empMatch && empMatch[1]) {
        const candidate = empMatch[1]
          .replace(/\b(WEEK\s+ENDING|TIME\s*CARD|CARD\s*NO).*$/i, '')
          .trim();
        if (candidate.length >= 2 && candidate.length <= 80 && !/^\d+$/.test(candidate)) {
          employeeNameDetected = candidate;
        }
      }
    }

    const wdMatch = matchWeekdayIndex(line);
    if (!wdMatch) continue;
    const cleanedDatePrefix = normalizeDotMatrixLineText(wdMatch.remainder).replace(
      /^\s*(?:(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)\s+\d{1,2}|\d{1,2}\/\d{1,2})\b[\s:.\-|]*/i,
      '',
    );
    const stamps = extractTimeStampsFromSegment(cleanedDatePrefix);
    if (stamps.length > 0 || !rowStamps.has(wdMatch.dayIdx)) {
      rowStamps.set(wdMatch.dayIdx, stamps);
    }
  }

  let extractedStampCount = 0;
  const days: ScannedTimecardDay[] = [0, 1, 2, 3, 4].map((idx) => {
    const date = addUtcDaysYmd(weekStartYmd, idx);
    const dayLabel = deriveDayLabelFromYmd(date);
    const stamps = rowStamps.get(idx) ?? [];
    extractedStampCount += stamps.length;

    let amIn: string | null = null;
    let lunchOut: string | null = null;
    let lunchIn: string | null = null;
    let pmOut: string | null = null;
    let confidence: 'high' | 'medium' | 'low' = 'low';
    let needsReview = true;
    let reviewReason: string | null = null;

    const anyNoisy = stamps.some((s) => s.noisy);

    if (stamps.length >= 4) {
      amIn = stamps[0]!.hhmm;
      lunchOut = stamps[1]!.hhmm;
      lunchIn = stamps[2]!.hhmm;
      pmOut = stamps[3]!.hhmm;
      if (stamps.length > 4) {
        confidence = 'medium';
        needsReview = true;
        reviewReason = `Detected ${stamps.length} stamps; verify extra mark`;
      } else {
        confidence = anyNoisy ? 'medium' : 'high';
        needsReview = false;
        reviewReason = null;
      }
    } else if (stamps.length === 2) {
      amIn = stamps[0]!.hhmm;
      pmOut = stamps[1]!.hhmm;
      confidence = anyNoisy ? 'medium' : 'high';
      needsReview = false;
      reviewReason = null;
    } else if (stamps.length === 3) {
      amIn = stamps[0]!.hhmm;
      lunchOut = stamps[1]!.hhmm;
      pmOut = stamps[2]!.hhmm;
      confidence = 'low';
      needsReview = true;
      reviewReason = 'Odd number of punches (3) — verify missing lunch or PM stamp';
    } else if (stamps.length === 1) {
      amIn = stamps[0]!.hhmm;
      confidence = 'low';
      needsReview = true;
      reviewReason = 'Only 1 stamp legible — verify missing punches';
    } else {
      confidence = 'low';
      needsReview = true;
      reviewReason = 'No legible stamps detected for this day';
    }

    const minsList = [amIn, lunchOut, lunchIn, pmOut]
      .filter((v): v is string => Boolean(v))
      .map((v) => parseHhMmToMinutes(v)!);
    for (let i = 1; i < minsList.length; i += 1) {
      if (minsList[i]! < minsList[i - 1]!) {
        confidence = 'low';
        needsReview = true;
        reviewReason = 'Extracted punches are out of chronological order — verify timestamps';
        break;
      }
    }

    return {
      date,
      day_label: dayLabel,
      am_in: amIn,
      lunch_out: lunchOut,
      lunch_in: lunchIn,
      pm_out: pmOut,
      confidence,
      needs_review: needsReview,
      review_reason: reviewReason,
      notes: null,
    };
  });

  if (extractedStampCount > 0 && days.some((d) => d.needs_review)) {
    warnings.push('One or more days have missing or faint stamps flagged for review.');
  }

  return {
    employee_name_detected: employeeNameDetected,
    days,
    extractedStampCount,
    warnings,
  };
}

const GeminiTimecardDaySchema = z.object({
  day_index: z.number().int().min(0).max(6).optional(),
  date: z.string().optional(),
  am_in: z.string().nullable().optional(),
  lunch_out: z.string().nullable().optional(),
  lunch_in: z.string().nullable().optional(),
  pm_out: z.string().nullable().optional(),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
  needs_review: z.boolean().optional(),
  review_reason: z.string().nullable().optional(),
});

const GeminiTimecardPayloadSchema = z.object({
  employee_name: z.string().nullable().optional(),
  days: z.array(GeminiTimecardDaySchema).min(1).max(7),
});

function sanitizeOptionalHhMm(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (HhMmStringSchema.safeParse(trimmed).success) return trimmed;
  const parsed = extractTimeStampsFromSegment(trimmed);
  return parsed[0]?.hhmm ?? null;
}

async function runGeminiVisionOcr(input: {
  imageBuf: Buffer;
  mime: DetectedTimecardImage['mime'];
  weekStartYmd: string;
  config: ApiConfig;
  fetchFn: typeof fetch;
}): Promise<{ employeeName: string | null; days: ScannedTimecardDay[]; stampCount: number }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    input.config.geminiVisionModel,
  )}:generateContent`;

  const prompt = [
    'Extract Mon-Fri employee time card clock punches from this photo.',
    `Use week_start_date = ${input.weekStartYmd} (Monday index 0 .. Friday index 4).`,
    'Return ONLY JSON matching:',
    '{"employee_name": string|null, "days": [{"day_index": 0..4, "am_in": "HH:MM"|null, "lunch_out": "HH:MM"|null, "lunch_in": "HH:MM"|null, "pm_out": "HH:MM"|null, "confidence": "high"|"medium"|"low", "needs_review": boolean, "review_reason": string|null}]}',
    'Convert AM/PM times to 24-hour HH:MM. Never invent missing punches.',
  ].join(' ');

  const res = await input.fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': input.config.geminiApiKey!,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: input.mime,
                data: input.imageBuf.toString('base64'),
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.1,
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    throw new Error(`Gemini Vision HTTP ${res.status}`);
  }

  const rawJson = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = rawJson.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  const cleaned = rawText.replace(/^```json\s*|\s*```$/g, '').trim();
  const parsed = GeminiTimecardPayloadSchema.parse(JSON.parse(cleaned));

  const template = buildBlankWeekDays(input.weekStartYmd);
  let stampCount = 0;

  for (let i = 0; i < parsed.days.length && i < 5; i += 1) {
    const src = parsed.days[i]!;
    const idx =
      src.day_index !== undefined && src.day_index >= 0 && src.day_index <= 4 ? src.day_index : i;
    const amIn = sanitizeOptionalHhMm(src.am_in);
    const lunchOut = sanitizeOptionalHhMm(src.lunch_out);
    const lunchIn = sanitizeOptionalHhMm(src.lunch_in);
    const pmOut = sanitizeOptionalHhMm(src.pm_out);
    const rowStamps = [amIn, lunchOut, lunchIn, pmOut].filter(Boolean).length;
    stampCount += rowStamps;

    template[idx] = {
      ...template[idx]!,
      am_in: amIn,
      lunch_out: lunchOut,
      lunch_in: lunchIn,
      pm_out: pmOut,
      confidence: src.confidence ?? (rowStamps >= 2 ? 'high' : 'low'),
      needs_review: src.needs_review ?? (rowStamps === 1 || rowStamps === 3),
      review_reason: src.review_reason ?? null,
    };
  }

  return {
    employeeName: parsed.employee_name?.trim() || null,
    days: template,
    stampCount,
  };
}

const APPLE_VISION_SWIFT_SCRIPT = `
import Foundation
import Vision
import ImageIO

guard CommandLine.arguments.count > 1 else { exit(1) }
let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
  exit(2)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
try handler.perform([request])

struct Obs {
  let text: String
  let midY: CGFloat
  let minX: CGFloat
}

var items: [Obs] = []
for obs in (request.results ?? []) {
  guard let top = obs.topCandidates(1).first else { continue }
  let box = obs.boundingBox
  items.append(Obs(text: top.string, midY: box.midY, minX: box.minX))
}

items.sort { $0.midY > $1.midY }
var rows: [[Obs]] = []
for item in items {
  if let lastIdx = rows.indices.last,
     let anchorY = rows[lastIdx].first?.midY,
     abs(anchorY - item.midY) < 0.018 {
    rows[lastIdx].append(item)
  } else {
    rows.append([item])
  }
}

for row in rows {
  let sorted = row.sorted { $0.minX < $1.minX }
  print(sorted.map { $0.text }.joined(separator: " "))
}
`;

async function runLocalOsOcr(
  imageBuf: Buffer,
  detected: DetectedTimecardImage,
): Promise<{ provider: 'apple_vision' | 'tesseract'; lines: string[] }> {
  const tempDir = mkdtempSync(join(tmpdir(), 'om-timecard-'));
  const tempPath = join(tempDir, `card.${detected.ext}`);
  try {
    writeFileSync(tempPath, imageBuf, { mode: 0o600 });
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync(
        '/usr/bin/swift',
        ['-e', APPLE_VISION_SWIFT_SCRIPT, tempPath],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 },
      );
      return {
        provider: 'apple_vision',
        lines: stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
      };
    }

    if (detected.mime === 'image/heic') {
      throw new Error('Tesseract requires PNG, JPEG, or WebP');
    }
    const { stdout } = await execFileAsync('tesseract', [tempPath, 'stdout', '--psm', '6'], {
      timeout: 15_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return {
      provider: 'tesseract',
      lines: stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * 3-tier hybrid OCR pipeline: Gemini Vision -> local OS Vision/Tesseract -> manual editable sheet.
 */
export async function scanTimecardImage(input: {
  imageBuf: Buffer;
  detected: DetectedTimecardImage;
  weekStartYmd: string;
  roundingMode: TimecardRoundingMode;
  overtimeRule: TimecardOvertimeRule;
  config: ApiConfig;
  geminiFetchFn: typeof fetch;
}): Promise<{
  ocr_provider: OcrProvider;
  ocr_warnings: string[];
  employee_name_detected: string | null;
  days: ScannedTimecardDay[];
}> {
  const warnings: string[] = [];

  if (input.config.geminiApiKey) {
    try {
      const gem = await runGeminiVisionOcr({
        imageBuf: input.imageBuf,
        mime: input.detected.mime,
        weekStartYmd: input.weekStartYmd,
        config: input.config,
        fetchFn: input.geminiFetchFn,
      });
      if (gem.stampCount > 0) {
        return {
          ocr_provider: 'gemini_vision',
          ocr_warnings: warnings,
          employee_name_detected: gem.employeeName,
          days: gem.days,
        };
      }
      warnings.push('Cloud vision could not detect time stamps; falling back to local OCR.');
    } catch {
      warnings.push('Cloud vision unavailable; falling back to local OCR.');
    }
  }

  try {
    const local = await runLocalOsOcr(input.imageBuf, input.detected);
    if (local.lines.length > 0) {
      const parsed = parseDotMatrixOcrLines(local.lines, input.weekStartYmd);
      if (parsed.extractedStampCount > 0) {
        return {
          ocr_provider: local.provider,
          ocr_warnings: [...warnings, ...parsed.warnings],
          employee_name_detected: parsed.employee_name_detected,
          days: parsed.days,
        };
      }
    }
    warnings.push('No legible punch stamps extracted from image; verify timestamps manually.');
  } catch {
    warnings.push('Local OCR unavailable in this runtime; switched to editable manual sheet.');
  }

  return {
    ocr_provider: 'manual',
    ocr_warnings: warnings,
    employee_name_detected: null,
    days: buildBlankWeekDays(input.weekStartYmd),
  };
}
