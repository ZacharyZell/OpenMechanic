import { z } from 'zod';
import { IsoDateTimeSchema, NonNegativeCentsSchema, UuidSchema } from './entities.js';
import { CommercialLaborProviderSchema } from './enums.js';

// ============================================================================
// V1.14 Repair Info Enums & Schemas
// ============================================================================

export const WiringSystemCategoryValues = [
  'POWER_DISTRIBUTION',
  'CHARGING_STARTING',
  'NETWORK_CAN',
  'COOLING',
  'FUEL_SYSTEM',
  'OBD_DLC',
  'ENGINE_CONTROLS',
  'ABS_CHASSIS',
  'LIGHTING',
  'HVAC',
  'GENERAL',
] as const;
export const WiringSystemCategorySchema = z.enum(WiringSystemCategoryValues);
export type WiringSystemCategory = z.infer<typeof WiringSystemCategorySchema>;

export const ProcedureSystemCategoryValues = [
  'BRAKES',
  'ENGINE',
  'CHARGING_STARTING',
  'COOLING',
  'IGNITION',
  'DRIVETRAIN',
  'SUSPENSION_HUB',
  'EMISSIONS_EVAP',
  'DIAGNOSTICS',
  'MAINTENANCE',
  'FUEL_SYSTEM',
  'GENERAL',
] as const;
export const ProcedureSystemCategorySchema = z.enum(ProcedureSystemCategoryValues);
export type ProcedureSystemCategory = z.infer<typeof ProcedureSystemCategorySchema>;

export const RepairInfoSourceTypeValues = [
  'BUILT_IN',
  'SHOP_AUTHORED',
  'FSM_IMPORT',
  'PARTNER_API',
] as const;
export const RepairInfoSourceTypeSchema = z.enum(RepairInfoSourceTypeValues);
export type RepairInfoSourceType = z.infer<typeof RepairInfoSourceTypeSchema>;

export const TorqueUnitValues = ['FT_LB', 'NM', 'IN_LB'] as const;
export const TorqueUnitSchema = z.enum(TorqueUnitValues);
export type TorqueUnit = z.infer<typeof TorqueUnitSchema>;

export const DtcTestTypeValues = [
  'VISUAL',
  'MULTIMETER',
  'FUEL_TRIM',
  'PRESSURE_VACUUM',
  'SCAN_DATA',
  'SMOKE_TEST',
  'OSCILLOSCOPE',
] as const;
export const DtcTestTypeSchema = z.enum(DtcTestTypeValues);
export type DtcTestType = z.infer<typeof DtcTestTypeSchema>;

// ============================================================================
// Shared SVG XSS Firewall (`validateAndSanitizeWiringSvg` & `sanitizeWiringSvgForRender`)
// ============================================================================

export const MAX_WIRING_SVG_BYTES = 512 * 1024;

export const ALLOWED_SVG_TAGS = new Set<string>([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'marker',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
  'style',
]);

export const FORBIDDEN_SVG_TAGS = new Set<string>([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'base',
  'link',
  'html',
  'body',
  'audio',
  'video',
  'canvas',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
]);

export const ALLOWED_SVG_ATTRIBUTES = new Set<string>([
  'id',
  'class',
  'viewbox',
  'width',
  'height',
  'preserveaspectratio',
  'xmlns',
  'xmlns:xlink',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'dx',
  'dy',
  'text-anchor',
  'dominant-baseline',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'opacity',
  'stop-color',
  'stop-opacity',
  'offset',
  'gradientunits',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'font-family',
  'font-size',
  'font-weight',
  'letter-spacing',
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-path',
  'mask',
  'style',
  'href',
  'xlink:href',
  'tabindex',
  'role',
  'aria-label',
  'data-wire-id',
  'data-circuit',
  'data-pin-id',
  'data-connector-id',
  'data-color',
]);

export type SvgValidationResult =
  | { ok: true; sanitizedSvg: string }
  | { ok: false; code: 'UNSAFE_SVG_CONTENT'; reason: string };

const INERT_FALLBACK_SVG =
  '<svg viewBox="0 0 400 80" xmlns="http://www.w3.org/2000/svg"><text x="16" y="44" fill="currentColor" font-size="14">Blocked unsafe SVG content</text></svg>';

const NUMERIC_ENTITY_REGEX = /&#(?:x[0-9a-f]+|\d+);?/i;
const LOCAL_FRAGMENT_REGEX = /^#[A-Za-z_][A-Za-z0-9_:-]*$/;
const DANGEROUS_URI_REGEX =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|application\/)|https?:\/\/|ftp:\/\/|\/\//i;
const DANGEROUS_CSS_REGEX =
  /@import|expression\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|data\s*:\s*(?:text\/html|application\/)|https?:\/\/|ftp:\/\/|\/\//i;

function unsafeSvg(reason: string): SvgValidationResult {
  return { ok: false, code: 'UNSAFE_SVG_CONTENT', reason };
}

function validateCssBlock(cssText: string, contextLabel: string): string | null {
  if (NUMERIC_ENTITY_REGEX.test(cssText)) {
    return `Obfuscated numeric/hex XML entities are forbidden in ${contextLabel}`;
  }
  if (cssText.includes('\\')) {
    return `CSS backslash escape sequences are forbidden in ${contextLabel}`;
  }
  const normalized = cssText.replace(/[\u0000-\u001F\u007F]+/g, ' ');
  if (DANGEROUS_CSS_REGEX.test(normalized)) {
    return `Unsafe CSS directive or URI scheme detected in ${contextLabel}`;
  }

  let searchIdx = 0;
  const lower = normalized.toLowerCase();
  while (searchIdx < lower.length) {
    const urlIdx = lower.indexOf('url(', searchIdx);
    if (urlIdx === -1) break;
    const closeIdx = normalized.indexOf(')', urlIdx + 4);
    if (closeIdx === -1) {
      return `Unclosed url(...) expression in ${contextLabel}`;
    }
    const inner = normalized
      .slice(urlIdx + 4, closeIdx)
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    if (!LOCAL_FRAGMENT_REGEX.test(inner)) {
      return `External or non-fragment url(${inner}) is forbidden in ${contextLabel}`;
    }
    searchIdx = closeIdx + 1;
  }
  return null;
}

function validateUriValue(rawValue: string, tagName: string, attrName: string): string | null {
  if (NUMERIC_ENTITY_REGEX.test(rawValue)) {
    return `Obfuscated numeric/hex XML entities are forbidden in ${attrName}`;
  }
  if (rawValue.includes('\\')) {
    return `Backslash escape sequences are forbidden in ${attrName}`;
  }
  const cleaned = rawValue.replace(/[\u0000-\u0020\u007F]+/g, '').trim();
  if (DANGEROUS_URI_REGEX.test(cleaned)) {
    return `Unsafe URI scheme or external URL forbidden in ${attrName}`;
  }
  if (tagName === 'use' || attrName === 'href' || attrName === 'xlink:href') {
    if (!LOCAL_FRAGMENT_REGEX.test(cleaned)) {
      return `${attrName} on <${tagName}> must reference a local #id fragment`;
    }
  }
  return null;
}

function validateAttributeValue(
  tagName: string,
  attrName: string,
  rawValue: string,
): string | null {
  if (NUMERIC_ENTITY_REGEX.test(rawValue)) {
    return `Obfuscated numeric/hex XML entities are forbidden in attribute "${attrName}"`;
  }
  if (attrName === 'xmlns') {
    return rawValue.trim() === 'http://www.w3.org/2000/svg'
      ? null
      : 'xmlns must strictly equal http://www.w3.org/2000/svg';
  }
  if (attrName === 'xmlns:xlink') {
    return rawValue.trim() === 'http://www.w3.org/1999/xlink'
      ? null
      : 'xmlns:xlink must strictly equal http://www.w3.org/1999/xlink';
  }
  if (attrName === 'href' || attrName === 'xlink:href') {
    return validateUriValue(rawValue, tagName, attrName);
  }
  if (attrName === 'style') {
    return validateCssBlock(rawValue, 'style attribute');
  }
  if (DANGEROUS_URI_REGEX.test(rawValue.replace(/[\u0000-\u0020\u007F]+/g, ''))) {
    return `Unsafe URI detected inside attribute "${attrName}"`;
  }
  if (rawValue.toLowerCase().includes('url(')) {
    return validateCssBlock(rawValue, `attribute "${attrName}"`);
  }
  return null;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(value: string): string {
  return value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseAttributes(
  rawAttrSlice: string,
  tagName: string,
): { ok: true; attrs: Array<{ name: string; value: string }> } | { ok: false; reason: string } {
  const attrs: Array<{ name: string; value: string }> = [];
  let i = 0;
  const len = rawAttrSlice.length;

  while (i < len) {
    while (i < len && /\s/.test(rawAttrSlice[i]!)) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && /[A-Za-z0-9_.:-]/.test(rawAttrSlice[i]!)) i += 1;
    const rawName = rawAttrSlice.slice(nameStart, i);
    if (!rawName || !/^[A-Za-z_:][A-Za-z0-9_.:-]*$/.test(rawName)) {
      return { ok: false, reason: `Malformed attribute token near "${rawAttrSlice.slice(i, i + 20)}"` };
    }

    const lowerName = rawName.toLowerCase();
    if (/^on[a-z0-9_-]+$/i.test(lowerName)) {
      return { ok: false, reason: `Event-handler attribute "${rawName}" is forbidden` };
    }
    if (lowerName === 'formaction' || lowerName === 'srcdoc' || lowerName === 'action' || lowerName === 'src') {
      return { ok: false, reason: `Dangerous attribute "${rawName}" is forbidden` };
    }
    if (!ALLOWED_SVG_ATTRIBUTES.has(lowerName)) {
      return { ok: false, reason: `Attribute "${rawName}" on <${tagName}> is not on the SVG allowlist` };
    }

    while (i < len && /\s/.test(rawAttrSlice[i]!)) i += 1;
    let value = '';
    if (i < len && rawAttrSlice[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(rawAttrSlice[i]!)) i += 1;
      if (i >= len) {
        return { ok: false, reason: `Attribute "${rawName}" is missing a value` };
      }
      const quote = rawAttrSlice[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const valStart = i;
        while (i < len && rawAttrSlice[i] !== quote) {
          i += 1;
        }
        if (i >= len) {
          return { ok: false, reason: `Unterminated quote for attribute "${rawName}"` };
        }
        value = rawAttrSlice.slice(valStart, i);
        i += 1;
      } else {
        const valStart = i;
        while (i < len && !/\s/.test(rawAttrSlice[i]!)) {
          i += 1;
        }
        value = rawAttrSlice.slice(valStart, i);
      }
    }

    const valError = validateAttributeValue(tagName, lowerName, value);
    if (valError) {
      return { ok: false, reason: valError };
    }
    attrs.push({ name: rawName, value });
  }

  return { ok: true, attrs };
}

function findTagEndOutsideQuotes(input: string, startAfterLt: number): number {
  let i = startAfterLt;
  let quote: '"' | "'" | null = null;
  while (i < input.length) {
    const ch = input[i]!;
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    } else if (ch === '<') {
      return -1;
    }
    i += 1;
  }
  return -1;
}

/**
 * Deterministic tag/attribute tokenizer allowlist validator for V1.14 wiring diagrams.
 * Rejects malicious payloads with `422 UNSAFE_SVG_CONTENT` (never silently strips).
 */
export function validateAndSanitizeWiringSvg(rawSvg: string): SvgValidationResult {
  if (typeof rawSvg !== 'string') {
    return unsafeSvg('SVG content must be a non-empty string');
  }

  const trimmed = rawSvg.replace(/^\uFEFF/, '').trim();
  if (trimmed.length === 0) {
    return unsafeSvg('SVG content must not be empty');
  }
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_WIRING_SVG_BYTES) {
    return unsafeSvg(`SVG exceeds maximum allowed size of ${MAX_WIRING_SVG_BYTES} bytes`);
  }

  const upperHead = trimmed.toUpperCase();
  if (upperHead.includes('<![CDATA[')) {
    return unsafeSvg('CDATA sections are forbidden in wiring SVGs');
  }
  if (
    upperHead.includes('<!DOCTYPE') ||
    upperHead.includes('<!ENTITY') ||
    upperHead.includes('<!ELEMENT') ||
    upperHead.includes('<!ATTLIST')
  ) {
    return unsafeSvg('XML DTD/entity declarations are forbidden in wiring SVGs');
  }

  let cursor = 0;
  // Allow an optional XML declaration at the top only
  if (trimmed.startsWith('<?xml')) {
    const piEnd = trimmed.indexOf('?>', 5);
    if (piEnd === -1) {
      return unsafeSvg('Unclosed XML processing instruction');
    }
    cursor = piEnd + 2;
  }

  const tagStack: string[] = [];
  const out: string[] = [];
  let sawRootSvg = false;
  let rootClosed = false;

  while (cursor < trimmed.length) {
    const ltIdx = trimmed.indexOf('<', cursor);
    if (ltIdx === -1) {
      const trailing = trimmed.slice(cursor);
      if (trailing.trim().length > 0) {
        if (!sawRootSvg || rootClosed) {
          return unsafeSvg('Unexpected trailing text outside <svg> root element');
        }
        out.push(escapeXmlText(trailing));
      }
      break;
    }

    if (ltIdx > cursor) {
      const textChunk = trimmed.slice(cursor, ltIdx);
      const currentTag = tagStack[tagStack.length - 1];
      if (!sawRootSvg || rootClosed) {
        if (textChunk.trim().length > 0) {
          return unsafeSvg('Unexpected text content outside <svg> root element');
        }
      } else if (currentTag === 'style') {
        const cssErr = validateCssBlock(textChunk, '<style> block');
        if (cssErr) return unsafeSvg(cssErr);
        out.push(textChunk);
      } else {
        out.push(escapeXmlText(textChunk));
      }
    }

    // Comments
    if (trimmed.startsWith('<!--', ltIdx)) {
      const endComment = trimmed.indexOf('-->', ltIdx + 4);
      if (endComment === -1) {
        return unsafeSvg('Unclosed XML comment');
      }
      cursor = endComment + 3;
      continue;
    }

    // Any remaining <! or <? is forbidden
    if (trimmed.startsWith('<!', ltIdx) || trimmed.startsWith('<?', ltIdx)) {
      return unsafeSvg('Processing instructions and XML declarations are forbidden inside SVG');
    }

    const gtIdx = findTagEndOutsideQuotes(trimmed, ltIdx + 1);
    if (gtIdx === -1) {
      return unsafeSvg('Malformed or unclosed XML/SVG tag');
    }

    const rawTagBody = trimmed.slice(ltIdx + 1, gtIdx).trim();
    cursor = gtIdx + 1;

    if (!rawTagBody) {
      return unsafeSvg('Empty XML tag "<>" is invalid');
    }

    // Closing tag
    if (rawTagBody.startsWith('/')) {
      const closeNameRaw = rawTagBody.slice(1).trim();
      if (!/^[A-Za-z][A-Za-z0-9:_-]*$/.test(closeNameRaw)) {
        return unsafeSvg(`Malformed closing tag "</${closeNameRaw}>"`);
      }
      const closeLower = closeNameRaw.toLowerCase();
      const closeLocal = closeLower.includes(':') ? closeLower.split(':')[1]! : closeLower;
      if (FORBIDDEN_SVG_TAGS.has(closeLower) || FORBIDDEN_SVG_TAGS.has(closeLocal)) {
        return unsafeSvg(`Forbidden element "<${closeNameRaw}>" is not allowed`);
      }
      if (!ALLOWED_SVG_TAGS.has(closeLower)) {
        return unsafeSvg(`Element "</${closeNameRaw}>" is not on the SVG allowlist`);
      }
      const expected = tagStack.pop();
      if (expected !== closeLower) {
        return unsafeSvg(`Mismatched closing tag "</${closeNameRaw}>"`);
      }
      if (tagStack.length === 0 && closeLower === 'svg') {
        rootClosed = true;
      }
      out.push(`</${closeLower}>`);
      continue;
    }

    if (rootClosed) {
      return unsafeSvg('Multiple root elements or content after </svg> are forbidden');
    }

    let isSelfClosing = false;
    let bodyWithoutSlash = rawTagBody;
    if (bodyWithoutSlash.endsWith('/')) {
      isSelfClosing = true;
      bodyWithoutSlash = bodyWithoutSlash.slice(0, -1).trimEnd();
    }

    const matchTag = /^([A-Za-z][A-Za-z0-9:_-]*)(?:\s+([\s\S]*))?$/.exec(bodyWithoutSlash);
    if (!matchTag) {
      return unsafeSvg(`Malformed opening SVG tag "<${rawTagBody}>"`);
    }

    const rawTagName = matchTag[1]!;
    const rawAttrSlice = matchTag[2] ?? '';
    const lowerTag = rawTagName.toLowerCase();
    const localTag = lowerTag.includes(':') ? lowerTag.split(':')[1]! : lowerTag;

    if (FORBIDDEN_SVG_TAGS.has(lowerTag) || FORBIDDEN_SVG_TAGS.has(localTag)) {
      return unsafeSvg(`Forbidden element "<${rawTagName}>" is not allowed in wiring SVGs`);
    }
    if (!ALLOWED_SVG_TAGS.has(lowerTag)) {
      return unsafeSvg(`Element "<${rawTagName}>" is not on the SVG allowlist`);
    }

    if (!sawRootSvg) {
      if (lowerTag !== 'svg') {
        return unsafeSvg('Root element of a wiring diagram must be <svg>');
      }
      sawRootSvg = true;
    }

    const parsedAttrs = parseAttributes(rawAttrSlice, lowerTag);
    if (!parsedAttrs.ok) {
      return unsafeSvg(parsedAttrs.reason);
    }

    // Preserve canonical SVG attribute case (e.g. viewBox, gradientUnits) for strict XML DOMParser
    const attrStr = parsedAttrs.attrs
      .map((a) => `${a.name}="${escapeXmlAttr(a.value)}"`)
      .join(' ');
    const normalizedTagName =
      lowerTag === 'lineargradient'
        ? 'linearGradient'
        : lowerTag === 'radialgradient'
          ? 'radialGradient'
          : lowerTag === 'clippath'
            ? 'clipPath'
            : lowerTag;

    if (isSelfClosing) {
      if (tagStack.length === 0 && lowerTag === 'svg') {
        rootClosed = true;
      }
      out.push(attrStr ? `<${normalizedTagName} ${attrStr}/>` : `<${normalizedTagName}/>`);
    } else {
      tagStack.push(lowerTag);
      out.push(attrStr ? `<${normalizedTagName} ${attrStr}>` : `<${normalizedTagName}>`);
    }
  }

  if (!sawRootSvg || !rootClosed || tagStack.length > 0) {
    return unsafeSvg('Wiring diagram must contain a single well-formed balanced <svg>...</svg> root');
  }

  return { ok: true, sanitizedSvg: out.join('') };
}

/**
 * Defense-in-depth sanitizer used on API reads and inside InteractiveWiringViewer.
 * Returns an inert placeholder SVG if stored content fails strict validation.
 */
export function sanitizeWiringSvgForRender(rawSvg: string): string {
  const res = validateAndSanitizeWiringSvg(rawSvg);
  return res.ok ? res.sanitizedSvg : INERT_FALLBACK_SVG;
}

// ============================================================================
// Z57 Wiring Diagram Schemas
// ============================================================================

export const WiringPinoutEntrySchema = z.object({
  connector_id: z.string().trim().min(1).max(60),
  connector_name: z.string().trim().min(1).max(120),
  pin_number: z.string().trim().min(1).max(20),
  wire_id: z.string().trim().min(1).max(60),
  wire_color: z.string().trim().min(1).max(40),
  circuit_name: z.string().trim().min(1).max(160),
  signal_type: z.string().trim().min(1).max(80),
  expected_voltage: z.string().trim().max(80).nullable().optional(),
  expected_ohms: z.string().trim().max(80).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});
export type WiringPinoutEntry = z.infer<typeof WiringPinoutEntrySchema>;

export const WiringWireLegendEntrySchema = z.object({
  wire_id: z.string().trim().min(1).max(60),
  color_code: z.string().trim().min(1).max(40),
  color_hex: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/),
  gauge_awg: z.string().trim().max(20).nullable().optional(),
  circuit_label: z.string().trim().min(1).max(160),
  fuse_rating: z.string().trim().max(40).nullable().optional(),
});
export type WiringWireLegendEntry = z.infer<typeof WiringWireLegendEntrySchema>;

export const CreateWiringDiagramBodySchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    system_category: WiringSystemCategorySchema.default('GENERAL'),
    make: z.string().trim().max(80).nullable().optional(),
    model: z.string().trim().max(80).nullable().optional(),
    year_from: z.number().int().min(1900).max(2100).nullable().optional(),
    year_to: z.number().int().min(1900).max(2100).nullable().optional(),
    engine: z.string().trim().max(120).nullable().optional(),
    diagram_format: z.enum(['SVG', 'PDF_REF']).default('SVG'),
    svg_content: z.string().nullable().optional(),
    fsm_document_id: UuidSchema.nullable().optional(),
    fsm_page_number: z.number().int().positive().nullable().optional(),
    pinouts_jsonb: z.array(WiringPinoutEntrySchema).default([]),
    wire_legend_jsonb: z.array(WiringWireLegendEntrySchema).default([]),
    source_type: RepairInfoSourceTypeSchema.optional().default('SHOP_AUTHORED'),
  })
  .strict();
export type CreateWiringDiagramBody = z.infer<typeof CreateWiringDiagramBodySchema>;

export const WiringDiagramDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  title: z.string(),
  system_category: WiringSystemCategorySchema,
  make: z.string().nullable(),
  model: z.string().nullable(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  engine: z.string().nullable(),
  diagram_format: z.enum(['SVG', 'PDF_REF']),
  svg_content: z.string().nullable(),
  fsm_document_id: UuidSchema.nullable(),
  fsm_page_number: z.number().int().nullable(),
  pinouts_jsonb: z.array(WiringPinoutEntrySchema),
  wire_legend_jsonb: z.array(WiringWireLegendEntrySchema),
  source_type: RepairInfoSourceTypeSchema,
  is_active: z.boolean(),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
});
export type WiringDiagramDto = z.infer<typeof WiringDiagramDtoSchema>;

// ============================================================================
// Z58 Repair Procedures & RO Torque Progress Schemas
// ============================================================================

export const ProcedureTorqueSpecSchema = z.object({
  fastener: z.string().trim().min(1).max(160),
  spec_ft_lb: z.number().nonnegative().nullable().optional(),
  spec_nm: z.number().nonnegative().nullable().optional(),
  spec_in_lb: z.number().nonnegative().nullable().optional(),
  sequence_note: z.string().trim().max(240).nullable().optional(),
  step_number: z.number().int().positive().nullable().optional(),
});
export type ProcedureTorqueSpec = z.infer<typeof ProcedureTorqueSpecSchema>;

export const ProcedureCautionSchema = z.object({
  severity: z.enum(['WARNING', 'CAUTION', 'NOTE']),
  text: z.string().trim().min(1).max(500),
});
export type ProcedureCaution = z.infer<typeof ProcedureCautionSchema>;

export const ProcedureStepSchema = z.object({
  step_number: z.number().int().positive(),
  title: z.string().trim().min(1).max(160),
  instruction: z.string().trim().min(1).max(2000),
  torque_key: z.string().trim().max(160).nullable().optional(),
  tool_hint: z.string().trim().max(160).nullable().optional(),
  verification_note: z.string().trim().max(300).nullable().optional(),
});
export type ProcedureStep = z.infer<typeof ProcedureStepSchema>;

export const CreateRepairProcedureBodySchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    system_category: ProcedureSystemCategorySchema.default('GENERAL'),
    make: z.string().trim().max(80).nullable().optional(),
    model: z.string().trim().max(80).nullable().optional(),
    year_from: z.number().int().min(1900).max(2100).nullable().optional(),
    year_to: z.number().int().min(1900).max(2100).nullable().optional(),
    engine: z.string().trim().max(120).nullable().optional(),
    estimated_hours: z.number().nonnegative().max(100).default(1),
    special_tools_jsonb: z.array(z.string().trim().min(1).max(160)).default([]),
    torque_specs_jsonb: z.array(ProcedureTorqueSpecSchema).default([]),
    cautions_jsonb: z.array(ProcedureCautionSchema).default([]),
    steps_jsonb: z.array(ProcedureStepSchema).min(1),
  })
  .strict();
export type CreateRepairProcedureBody = z.infer<typeof CreateRepairProcedureBodySchema>;

export const ImportFsmProcedureBodySchema = z
  .object({
    fsm_document_id: UuidSchema,
    title: z.string().trim().min(2).max(180).optional(),
    system_category: ProcedureSystemCategorySchema.optional().default('GENERAL'),
    estimated_hours: z.number().nonnegative().max(100).optional().default(1),
    page_from: z.number().int().positive().optional(),
    page_to: z.number().int().positive().optional(),
  })
  .strict();
export type ImportFsmProcedureBody = z.infer<typeof ImportFsmProcedureBodySchema>;

export const RepairProcedureDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  title: z.string(),
  system_category: ProcedureSystemCategorySchema,
  make: z.string().nullable(),
  model: z.string().nullable(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  engine: z.string().nullable(),
  estimated_hours: z.number(),
  special_tools_jsonb: z.array(z.string()),
  torque_specs_jsonb: z.array(ProcedureTorqueSpecSchema),
  cautions_jsonb: z.array(ProcedureCautionSchema),
  steps_jsonb: z.array(ProcedureStepSchema),
  source_type: RepairInfoSourceTypeSchema,
  source_fsm_document_id: UuidSchema.nullable(),
  is_active: z.boolean(),
  is_generic_sop: z.boolean().optional(),
  torque_verified_for_vehicle: z.boolean().optional(),
  torque_safety_warning: z.string().nullable().optional(),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
});
export type RepairProcedureDto = z.infer<typeof RepairProcedureDtoSchema>;

export const RoCompletedStepSchema = z.object({
  step_number: z.number().int().positive(),
  completed_at: IsoDateTimeSchema,
  completed_by_user_id: UuidSchema.nullable().optional(),
});
export type RoCompletedStep = z.infer<typeof RoCompletedStepSchema>;

export const RoRecordedTorqueSchema = z.object({
  fastener: z.string().trim().min(1).max(160),
  target_spec: z.string().trim().min(1).max(80),
  actual_value: z.number().nonnegative(),
  unit: TorqueUnitSchema,
  in_spec: z.boolean(),
  recorded_at: IsoDateTimeSchema,
  recorded_by_user_id: UuidSchema.nullable().optional(),
});
export type RoRecordedTorque = z.infer<typeof RoRecordedTorqueSchema>;

export const UpsertRoProcedureProgressBodySchema = z
  .object({
    job_id: UuidSchema.nullable().optional(),
    completed_steps_jsonb: z.array(RoCompletedStepSchema).default([]),
    recorded_torques_jsonb: z.array(RoRecordedTorqueSchema).default([]),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export type UpsertRoProcedureProgressBody = z.infer<typeof UpsertRoProcedureProgressBodySchema>;

export const RoProcedureProgressDtoSchema = z.object({
  id: UuidSchema.nullable(),
  shop_id: UuidSchema,
  ro_id: UuidSchema,
  procedure_id: UuidSchema,
  job_id: UuidSchema.nullable(),
  completed_steps_jsonb: z.array(RoCompletedStepSchema),
  recorded_torques_jsonb: z.array(RoRecordedTorqueSchema),
  notes: z.string().nullable(),
  updated_by_user_id: UuidSchema.nullable(),
  updated_at: IsoDateTimeSchema.nullable(),
});
export type RoProcedureProgressDto = z.infer<typeof RoProcedureProgressDtoSchema>;

// ============================================================================
// Z59 DTC Diagnostic Trees & Confirmed Fixes Schemas
// ============================================================================

export const VerifiedFixPartSchema = z
  .object({
    sku: z.string().trim().max(80).nullable().optional(),
    brand: z.string().trim().max(80).nullable().optional(),
    description: z.string().trim().min(1).max(200),
    qty: z.number().positive().max(100),
    unit_price_cents: NonNegativeCentsSchema.nullable().optional(),
  })
  .strict();
export type VerifiedFixPart = z.infer<typeof VerifiedFixPartSchema>;

export const DtcBranchNodeSchema = z.object({
  node_id: z.string().trim().min(1).max(60),
  step_order: z.number().int().positive(),
  test_type: DtcTestTypeSchema,
  instruction: z.string().trim().min(1).max(1000),
  expected_spec: z.string().trim().min(1).max(300),
  pass_next_node_id: z.string().trim().max(60).nullable().optional(),
  pass_conclusion: z.string().trim().max(400).nullable().optional(),
  fail_next_node_id: z.string().trim().max(60).nullable().optional(),
  fail_conclusion: z.string().trim().max(400).nullable().optional(),
  recommended_fix_title: z.string().trim().max(180).nullable().optional(),
  recommended_parts_jsonb: z.array(VerifiedFixPartSchema).optional().default([]),
  typical_hours: z.number().nonnegative().max(100).nullable().optional(),
});
export type DtcBranchNode = z.infer<typeof DtcBranchNodeSchema>;

export const DtcDiagnosticTreeDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema.nullable(),
  dtc_code: z.string().regex(/^[PBCU][0-9A-FX]{4}$/),
  make: z.string().nullable(),
  model: z.string().nullable(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  title: z.string(),
  system_category: z.string(),
  summary: z.string(),
  symptoms_jsonb: z.array(z.string()),
  branches_jsonb: z.array(DtcBranchNodeSchema),
  source_type: RepairInfoSourceTypeSchema,
  is_active: z.boolean(),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
});
export type DtcDiagnosticTreeDto = z.infer<typeof DtcDiagnosticTreeDtoSchema>;

export const CreateConfirmedFixBodySchema = z
  .object({
    dtc_code: z
      .string()
      .trim()
      .transform((s) => s.toUpperCase())
      .refine((s) => /^[PBCU][0-9A-FX]{4}$/.test(s), {
        message: 'Invalid SAE J2012 DTC code format',
      }),
    make: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(80),
    year_from: z.number().int().min(1900).max(2100).nullable().optional(),
    year_to: z.number().int().min(1900).max(2100).nullable().optional(),
    engine: z.string().trim().max(120).nullable().optional(),
    symptom: z.string().trim().min(2).max(500),
    fix_title: z.string().trim().min(2).max(200),
    verified_parts_jsonb: z.array(VerifiedFixPartSchema).default([]),
    median_labor_hours: z.number().nonnegative().max(100).default(1),
    success_count: z.number().int().positive().optional().default(1),
  })
  .strict();
export type CreateConfirmedFixBody = z.infer<typeof CreateConfirmedFixBodySchema>;

export const AddConfirmedFixToRoBodySchema = z
  .object({
    ro_id: UuidSchema,
    expected_version: z.number().int().positive().optional(),
    job_title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type AddConfirmedFixToRoBody = z.infer<typeof AddConfirmedFixToRoBodySchema>;

export const ConfirmedFixDtoSchema = z.object({
  id: UuidSchema,
  shop_id: UuidSchema,
  dtc_code: z.string(),
  make: z.string(),
  model: z.string(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  engine: z.string().nullable(),
  symptom: z.string(),
  fix_title: z.string(),
  verified_parts_jsonb: z.array(VerifiedFixPartSchema),
  median_labor_hours: z.number(),
  success_count: z.number().int().positive(),
  source_ro_id: UuidSchema.nullable(),
  is_auto_harvested: z.boolean(),
  last_confirmed_at: IsoDateTimeSchema,
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
});
export type ConfirmedFixDto = z.infer<typeof ConfirmedFixDtoSchema>;

// ============================================================================
// Commercial Repair Data Hydration Schemas
// ============================================================================

export const CommercialHydrateModeValues = ['LIVE', 'SANDBOX'] as const;
export const CommercialHydrateModeSchema = z.enum(CommercialHydrateModeValues);
export type CommercialHydrateMode = z.infer<typeof CommercialHydrateModeSchema>;

export const CommercialHydrateKindValues = ['all', 'procedure', 'wiring', 'locations'] as const;
export const CommercialHydrateKindSchema = z.enum(CommercialHydrateKindValues);
export type CommercialHydrateKind = z.infer<typeof CommercialHydrateKindSchema>;

export const CommercialHydrateBodySchema = z
  .object({
    provider: CommercialLaborProviderSchema,
    mode: CommercialHydrateModeSchema.optional().default('LIVE'),
    kind: CommercialHydrateKindSchema.optional().default('all'),
    year: z.number().int().min(1900).max(2100),
    make: z.string().trim().min(1).max(80),
    model: z.string().trim().min(1).max(80),
    engine: z.string().trim().max(120).optional(),
    vin: z.string().trim().max(17).optional(),
    keyword: z.string().trim().max(120).optional().default('service'),
    system: z.string().trim().max(80).optional(),
  })
  .strict();
export type CommercialHydrateBody = z.infer<typeof CommercialHydrateBodySchema>;

export const CommercialProcedureEntrySchema = z.object({
  source: z.string(),
  title: z.string(),
  system_category: ProcedureSystemCategorySchema,
  estimated_hours: z.number().nonnegative(),
  cautions: z.array(ProcedureCautionSchema),
  special_tools: z.array(z.string()),
  torque_specs: z.array(ProcedureTorqueSpecSchema),
  steps: z.array(ProcedureStepSchema),
  is_sandbox: z.boolean(),
  sandbox_warning: z.string().nullable(),
});
export type CommercialProcedureEntry = z.infer<typeof CommercialProcedureEntrySchema>;

export const CommercialWiringDiagramEntrySchema = z.object({
  source: z.string(),
  title: z.string(),
  system_category: WiringSystemCategorySchema,
  svg_content: z.string(),
  pinouts: z.array(WiringPinoutEntrySchema),
  wire_legend: z.array(WiringWireLegendEntrySchema),
  is_sandbox: z.boolean(),
  sandbox_warning: z.string().nullable(),
});
export type CommercialWiringDiagramEntry = z.infer<typeof CommercialWiringDiagramEntrySchema>;

export const CommercialComponentLocationEntrySchema = z.object({
  source: z.string(),
  component_name: z.string(),
  connector_id: z.string().nullable(),
  bay_zone: z.string(),
  access_notes: z.string(),
  harness_route: z.string().nullable(),
  is_sandbox: z.boolean(),
  sandbox_warning: z.string().nullable(),
});
export type CommercialComponentLocationEntry = z.infer<
  typeof CommercialComponentLocationEntrySchema
>;

export const CommercialHydrateResponseSchema = z.object({
  provider: CommercialLaborProviderSchema,
  mode: CommercialHydrateModeSchema,
  is_sandbox: z.boolean(),
  sandbox_warning: z.string().nullable(),
  procedures: z.array(CommercialProcedureEntrySchema),
  wiring_diagrams: z.array(CommercialWiringDiagramEntrySchema),
  component_locations: z.array(CommercialComponentLocationEntrySchema),
});
export type CommercialHydrateResponse = z.infer<typeof CommercialHydrateResponseSchema>;
