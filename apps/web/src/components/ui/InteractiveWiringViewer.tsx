'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  WiringDiagramDto,
  WiringPinoutEntry,
  WiringWireLegendEntry,
} from '@openmechanic/contracts';
import {
  Maximize2,
  Moon,
  Printer,
  RotateCcw,
  Sun,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Badge } from './Badge';

export interface InteractiveWiringViewerProps {
  diagram?: Pick<
    WiringDiagramDto,
    'title' | 'system_category' | 'svg_content' | 'pinouts_jsonb' | 'wire_legend_jsonb'
  > | null;
  title?: string;
  systemCategory?: string;
  svgContent?: string | null;
  pinouts?: WiringPinoutEntry[];
  wireLegend?: WiringWireLegendEntry[];
  className?: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4.0;
const ZOOM_STEP = 0.25;
const MAX_WIRING_SVG_BYTES = 512 * 1024;

const ALLOWED_SVG_TAGS = new Set<string>([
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

const FORBIDDEN_SVG_TAGS = new Set<string>([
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

const ALLOWED_SVG_ATTRIBUTES = new Set<string>([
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

const NUMERIC_ENTITY_REGEX = /&#(?:x[0-9a-f]+|\d+);?/i;
const LOCAL_FRAGMENT_REGEX = /^#[A-Za-z_][A-Za-z0-9_:-]*$/;
const DANGEROUS_URI_REGEX =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|application\/)|https?:\/\/|ftp:\/\/|\/\//i;
const DANGEROUS_CSS_REGEX =
  /@import|expression\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|data\s*:\s*(?:text\/html|application\/)|https?:\/\/|ftp:\/\/|\/\//i;

function isSafeCssText(cssText: string): boolean {
  if (NUMERIC_ENTITY_REGEX.test(cssText) || cssText.includes('\\')) {
    return false;
  }
  const normalized = cssText.replace(/[\u0000-\u001F\u007F]+/g, ' ');
  if (DANGEROUS_CSS_REGEX.test(normalized)) {
    return false;
  }
  const lower = normalized.toLowerCase();
  let searchIdx = 0;
  while (searchIdx < lower.length) {
    const urlIdx = lower.indexOf('url(', searchIdx);
    if (urlIdx === -1) break;
    const closeIdx = normalized.indexOf(')', urlIdx + 4);
    if (closeIdx === -1) return false;
    const inner = normalized
      .slice(urlIdx + 4, closeIdx)
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    if (!LOCAL_FRAGMENT_REGEX.test(inner)) return false;
    searchIdx = closeIdx + 1;
  }
  return true;
}

/**
 * Browser-safe defense-in-depth XML/SVG parser & allowlist sanitizer.
 * Rejects DTDs, CDATA, numeric/hex entities, unsafe CSS, external URIs, and
 * non-allowlisted tags/attributes before importing into the live DOM.
 */
function buildCleanSvgElement(rawSvg: string): SVGSVGElement | null {
  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return null;
  }
  const trimmed = rawSvg.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;

  const byteLen =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(trimmed).byteLength
      : trimmed.length;
  if (byteLen > MAX_WIRING_SVG_BYTES) return null;

  const upper = trimmed.toUpperCase();
  if (
    upper.includes('<![CDATA[') ||
    upper.includes('<!DOCTYPE') ||
    upper.includes('<!ENTITY') ||
    upper.includes('<!ELEMENT') ||
    upper.includes('<!ATTLIST') ||
    NUMERIC_ENTITY_REGEX.test(trimmed)
  ) {
    return null;
  }

  const doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
  if (doc.querySelector('parsererror')) {
    return null;
  }
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') {
    return null;
  }

  const walkAndFilter = (el: Element): boolean => {
    const tagLower = el.tagName.toLowerCase();
    const localTag = tagLower.includes(':')
      ? (tagLower.split(':')[1] ?? tagLower)
      : tagLower;
    if (
      FORBIDDEN_SVG_TAGS.has(tagLower) ||
      FORBIDDEN_SVG_TAGS.has(localTag) ||
      !ALLOWED_SVG_TAGS.has(tagLower)
    ) {
      return false;
    }

    if (tagLower === 'style' && !isSafeCssText(el.textContent ?? '')) {
      return false;
    }

    for (const attr of Array.from(el.attributes)) {
      const nameLower = attr.name.toLowerCase();
      const val = attr.value;
      if (
        /^on[a-z0-9_-]+$/i.test(nameLower) ||
        nameLower === 'formaction' ||
        nameLower === 'srcdoc' ||
        nameLower === 'action' ||
        nameLower === 'src' ||
        !ALLOWED_SVG_ATTRIBUTES.has(nameLower) ||
        NUMERIC_ENTITY_REGEX.test(val)
      ) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (nameLower === 'xmlns' && val.trim() !== 'http://www.w3.org/2000/svg') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        nameLower === 'xmlns:xlink' &&
        val.trim() !== 'http://www.w3.org/1999/xlink'
      ) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (nameLower === 'style' && !isSafeCssText(val)) {
        el.removeAttribute(attr.name);
        continue;
      }
      const cleanedUri = val.replace(/[\u0000-\u0020\u007F]+/g, '').trim();
      if (
        DANGEROUS_URI_REGEX.test(cleanedUri) ||
        ((nameLower === 'href' || nameLower === 'xlink:href') &&
          !LOCAL_FRAGMENT_REGEX.test(cleanedUri)) ||
        (val.toLowerCase().includes('url(') && !isSafeCssText(val))
      ) {
        el.removeAttribute(attr.name);
      }
    }

    for (const child of Array.from(el.children)) {
      if (!walkAndFilter(child)) {
        child.remove();
      }
    }
    return true;
  };

  if (!walkAndFilter(root)) {
    return null;
  }

  const imported = document.importNode(root, true);
  if (!(imported instanceof SVGSVGElement)) {
    return null;
  }
  imported.style.width = '100%';
  imported.style.height = 'auto';
  imported.style.maxWidth = '100%';
  imported.style.display = 'block';
  return imported;
}

/**
 * V1.14 (`Z57`) Interactive Automotive Wiring Diagram & Pinout Viewer.
 * Enforces allowlist SVG sanitization, zoom/pan navigation, click-to-highlight
 * `[data-wire-id]` circuit tracing, pinout specs, and print-safe rendering.
 */
export function InteractiveWiringViewer({
  diagram,
  title,
  systemCategory,
  svgContent,
  pinouts,
  wireLegend,
  className = '',
}: InteractiveWiringViewerProps) {
  const resolvedTitle = title ?? diagram?.title ?? 'Wiring Schematic';
  const resolvedCategory = systemCategory ?? diagram?.system_category ?? 'GENERAL';
  const resolvedSvg = svgContent ?? diagram?.svg_content ?? '';
  const resolvedPinouts = useMemo(
    () => pinouts ?? diagram?.pinouts_jsonb ?? [],
    [pinouts, diagram?.pinouts_jsonb],
  );
  const resolvedLegend = useMemo(
    () => wireLegend ?? diagram?.wire_legend_jsonb ?? [],
    [wireLegend, diagram?.wire_legend_jsonb],
  );

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [paperMode, setPaperMode] = useState<'light' | 'dark'>('light');
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  const [pinoutsOpenMobile, setPinoutsOpenMobile] = useState(true);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSelectedWireId(null);
  }, [resolvedSvg, resolvedTitle]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.replaceChildren();

    if (!resolvedSvg.trim()) {
      return;
    }

    const svgEl = buildCleanSvgElement(resolvedSvg);
    if (!svgEl) {
      return;
    }

    const handleWireClick = (ev: Event) => {
      const target = ev.currentTarget as Element | null;
      const wireId = target?.getAttribute('data-wire-id');
      if (!wireId) return;
      ev.stopPropagation();
      setSelectedWireId((prev) => (prev === wireId ? null : wireId));
    };

    const wireNodes = Array.from(svgEl.querySelectorAll('[data-wire-id]'));
    for (const node of wireNodes) {
      const existingStrokeWidth = node.getAttribute('stroke-width') ?? '3';
      node.setAttribute('data-orig-sw', existingStrokeWidth);
      if (node instanceof SVGElement) {
        node.style.cursor = 'pointer';
        node.style.transition = 'opacity 150ms ease, stroke-width 150ms ease';
      }
      node.addEventListener('click', handleWireClick);
    }

    stage.appendChild(svgEl);

    return () => {
      for (const node of wireNodes) {
        node.removeEventListener('click', handleWireClick);
      }
    };
  }, [resolvedSvg]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const wireNodes = Array.from(stage.querySelectorAll('[data-wire-id]'));
    for (const node of wireNodes) {
      if (!(node instanceof SVGElement)) continue;
      const wireId = node.getAttribute('data-wire-id');
      const origWidth = Number.parseFloat(
        node.getAttribute('data-orig-sw') ?? '3',
      );
      if (!selectedWireId) {
        node.style.opacity = '1';
        node.setAttribute('stroke-width', String(origWidth));
        node.style.filter = 'none';
      } else if (wireId === selectedWireId) {
        node.style.opacity = '1';
        node.setAttribute(
          'stroke-width',
          String(Math.max(origWidth + 2.5, 6)),
        );
        node.style.filter = 'drop-shadow(0 0 5px rgba(37, 99, 235, 0.75))';
      } else {
        node.style.opacity = '0.25';
        node.setAttribute('stroke-width', String(origWidth));
        node.style.filter = 'none';
      }
    }
  }, [selectedWireId, resolvedSvg]);

  const activeLegend = useMemo(
    () => resolvedLegend.find((item) => item.wire_id === selectedWireId) ?? null,
    [resolvedLegend, selectedWireId],
  );
  const activePinouts = useMemo(
    () => resolvedPinouts.filter((pin) => pin.wire_id === selectedWireId),
    [resolvedPinouts, selectedWireId],
  );

  function handleZoomDelta(delta: number) {
    setZoom((prev) => {
      const next = Math.round((prev + delta) * 100) / 100;
      return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next));
    });
  }

  function handleFit() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function handleReset() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSelectedWireId(null);
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as Element | null;
    if (target?.closest('[data-wire-id]')) {
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      drag.moved = true;
    }
    setPan({ x: drag.originX + dx, y: drag.originY + dy });
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture already released
    }
  }

  const toolbarBtnClass =
    'inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-alt)] px-2.5 min-h-[44px] min-w-[44px] text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors';

  return (
    <section
      data-testid="z57-interactive-wiring-viewer"
      className={[
        'wiring-print-sheet flex flex-col gap-3 min-w-0 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 sm:p-4',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* Header & Controls */}
      <div className="wiring-no-print flex flex-col gap-3 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-bold text-[var(--text-primary)] truncate">
                {resolvedTitle}
              </h3>
              <Badge variant="accent" mono size="sm">
                {resolvedCategory}
              </Badge>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Drag to pan, zoom to inspect connectors, or tap any wire path,
              legend chip, or pinout row to trace continuity.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => handleZoomDelta(-ZOOM_STEP)}
            disabled={zoom <= MIN_ZOOM}
            aria-label="Zoom out schematic"
            data-testid="wiring-zoom-out-btn"
            className={`${toolbarBtnClass} disabled:opacity-45`}
          >
            <ZoomOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Out</span>
          </button>

          <span
            data-testid="wiring-zoom-level"
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-alt)] px-2.5 min-h-[44px] text-xs font-bold tabular-nums text-[var(--text-primary)] whitespace-nowrap"
          >
            {Math.round(zoom * 100)}%
          </span>

          <button
            type="button"
            onClick={() => handleZoomDelta(ZOOM_STEP)}
            disabled={zoom >= MAX_ZOOM}
            aria-label="Zoom in schematic"
            data-testid="wiring-zoom-in-btn"
            className={`${toolbarBtnClass} disabled:opacity-45`}
          >
            <ZoomIn className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">In</span>
          </button>

          <button
            type="button"
            onClick={handleFit}
            data-testid="wiring-zoom-fit-btn"
            className={toolbarBtnClass}
          >
            <Maximize2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Fit</span>
          </button>

          <button
            type="button"
            onClick={handleReset}
            data-testid="wiring-zoom-reset-btn"
            className={toolbarBtnClass}
          >
            <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setPaperMode((prev) => (prev === 'light' ? 'dark' : 'light'))
            }
            data-testid="wiring-paper-toggle-btn"
            className={toolbarBtnClass}
          >
            {paperMode === 'light' ? (
              <>
                <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Dark Canvas</span>
              </>
            ) : (
              <>
                <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Light Paper</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') window.print();
            }}
            data-testid="wiring-print-btn"
            className={toolbarBtnClass}
          >
            <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Print</span>
          </button>
        </div>
      </div>

      {/* Print-only Heading */}
      <div className="hidden print:flex items-center justify-between border-b border-black pb-2 mb-2">
        <div>
          <div className="text-base font-bold">{resolvedTitle}</div>
          <div className="text-xs font-mono">{resolvedCategory}</div>
        </div>
        <div className="text-xs font-mono">OpenMechanic Wiring Reference</div>
      </div>

      {/* Selected Wire / Circuit Trace Banner */}
      {selectedWireId && (
        <div
          data-testid="wiring-active-pin-banner"
          className="rounded-lg border-2 border-[var(--accent-primary)] bg-[var(--bg-surface-alt)] px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Zap
              className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
              aria-hidden="true"
            />
            {activeLegend && (
              <span
                className="h-3.5 w-3.5 rounded-full border border-[var(--border-strong)] shrink-0"
                style={{ backgroundColor: activeLegend.color_hex }}
                aria-hidden="true"
              />
            )}
            <span className="font-bold text-sm text-[var(--text-primary)]">
              {activeLegend?.circuit_label ??
                activePinouts[0]?.circuit_name ??
                selectedWireId}
            </span>
            <Badge variant="neutral" mono size="sm">
              {activeLegend?.color_code ??
                activePinouts[0]?.wire_color ??
                selectedWireId}
            </Badge>
            {activeLegend?.gauge_awg && (
              <Badge variant="outline" mono size="sm">
                {activeLegend.gauge_awg}
              </Badge>
            )}
            {activeLegend?.fuse_rating && (
              <Badge variant="monitor" mono size="sm">
                Fuse {activeLegend.fuse_rating}
              </Badge>
            )}
            {activePinouts[0]?.expected_voltage && (
              <Badge variant="pass" mono size="sm">
                {activePinouts[0].expected_voltage}
              </Badge>
            )}
            {activePinouts[0]?.expected_ohms && (
              <Badge variant="accent" mono size="sm">
                {activePinouts[0].expected_ohms}
              </Badge>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSelectedWireId(null)}
            className="wiring-no-print inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 min-h-[36px] text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] cursor-pointer shrink-0 self-start sm:self-center"
          >
            Clear Trace
          </button>
        </div>
      )}

      {/* Main Responsive Canvas + Pinout/Legend Drawer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
        {/* Schematic Canvas */}
        <div className="lg:col-span-8 min-w-0">
          <div
            data-testid="wiring-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{ touchAction: 'none' }}
            className={[
              'relative w-full min-h-[260px] sm:min-h-[380px] rounded-xl border-2 overflow-hidden flex items-center justify-center select-none cursor-grab active:cursor-grabbing p-2 sm:p-4',
              paperMode === 'light'
                ? 'bg-white text-slate-900 border-[var(--border-strong)]'
                : 'bg-[#0b1120] text-[#f8fafc] border-[var(--border-strong)]',
            ].join(' ')}
          >
            {resolvedSvg.trim() ? (
              <div
                ref={stageRef}
                data-testid="wiring-svg-stage"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transformOrigin: 'center center',
                }}
                className="w-full transition-transform duration-75"
              />
            ) : (
              <div className="text-sm font-medium text-center px-4 py-8 opacity-75">
                Reference PDF/manual diagram — open linked FSM page to inspect
                full print schematic.
              </div>
            )}
          </div>
        </div>

        {/* Wire Legend + Connector Pinouts Drawer */}
        <div className="lg:col-span-4 min-w-0 flex flex-col gap-3">
          {/* Wire Legend */}
          <div
            data-testid="wiring-wire-legend"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
          >
            <div className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
              Wire Legend ({resolvedLegend.length})
            </div>
            {resolvedLegend.length === 0 ? (
              <div className="text-xs text-[var(--text-muted)]">
                No wire legend entries defined for this diagram.
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {resolvedLegend.map((item) => {
                  const isActive = selectedWireId === item.wire_id;
                  return (
                    <button
                      key={item.wire_id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() =>
                        setSelectedWireId((prev) =>
                          prev === item.wire_id ? null : item.wire_id,
                        )
                      }
                      data-testid={`wiring-legend-pill-${item.wire_id}`}
                      className={[
                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 min-h-[44px] text-xs font-semibold text-left cursor-pointer transition-colors',
                        isActive
                          ? 'bg-[var(--accent-solid)] text-[var(--accent-solid-fg)] border-transparent'
                          : 'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-alt)]',
                      ].join(' ')}
                    >
                      <span
                        className="h-3 w-3 rounded-full border border-black/30 shrink-0"
                        style={{ backgroundColor: item.color_hex }}
                        aria-hidden="true"
                      />
                      <span className="mono-code font-bold">
                        {item.color_code}
                      </span>
                      <span className="truncate max-w-[150px]">
                        {item.circuit_label}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Connector Pinouts Drawer */}
          <div
            data-testid="wiring-pinout-drawer"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wide text-[var(--text-secondary)]">
                Connector Pinouts ({resolvedPinouts.length})
              </span>
              <button
                type="button"
                onClick={() => setPinoutsOpenMobile((prev) => !prev)}
                className="wiring-no-print lg:hidden rounded-md border border-[var(--border-subtle)] px-2 min-h-[36px] text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
              >
                {pinoutsOpenMobile ? 'Hide' : 'Show'}
              </button>
            </div>

            {pinoutsOpenMobile && (
              <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto pr-1 print:max-h-none print:overflow-visible print:pr-0">
                {resolvedPinouts.length === 0 ? (
                  <div className="text-xs text-[var(--text-muted)]">
                    No pinout table entries defined.
                  </div>
                ) : (
                  resolvedPinouts.map((pin) => {
                    const isActive = selectedWireId === pin.wire_id;
                    return (
                      <button
                        key={`${pin.connector_id}-${pin.pin_number}-${pin.wire_id}`}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() =>
                          setSelectedWireId((prev) =>
                            prev === pin.wire_id ? null : pin.wire_id,
                          )
                        }
                        data-testid={`wiring-pinout-row-${pin.pin_number}`}
                        className={[
                          'shrink-0 w-full text-left rounded-lg border p-2.5 min-h-[44px] flex flex-col gap-1 cursor-pointer transition-colors',
                          isActive
                            ? 'border-2 border-[var(--accent-primary)] bg-[var(--bg-surface-alt)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-alt)]',
                        ].join(' ')}
                      >
                        <div className="w-full flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[var(--text-primary)]">
                            Pin {pin.pin_number} · {pin.circuit_name}
                          </span>
                          <Badge variant="neutral" mono size="sm">
                            {pin.wire_color}
                          </Badge>
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          {pin.connector_name} · {pin.signal_type}
                        </div>
                        {(pin.expected_voltage || pin.expected_ohms) && (
                          <div className="text-[11px] mono-code font-semibold text-[var(--accent-primary)]">
                            {[pin.expected_voltage, pin.expected_ohms]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                        {pin.notes && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {pin.notes}
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
