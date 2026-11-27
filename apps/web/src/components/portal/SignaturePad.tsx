'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser } from 'lucide-react';
import { Button } from '@/components/ui';

interface SigPoint {
  x: number;
  y: number;
}

export interface SignaturePadProps {
  onChange: (svg: string | null) => void;
  disabled?: boolean;
}

const CANVAS_W = 560;
const CANVAS_H = 180;

function strokesToSvg(strokes: SigPoint[][]): string | null {
  if (strokes.length === 0) return null;
  const paths = strokes
    .filter((pts) => pts.length > 0)
    .map((pts) => {
      if (pts.length === 1) {
        const p = pts[0]!;
        return `<path d="M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.5).toFixed(1)} ${(p.y + 0.5).toFixed(1)}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />`;
      }
      const d = pts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');
      return `<path d="${d}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />`;
    });
  if (paths.length === 0) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">${paths.join('')}</svg>`;
}

/**
 * Thumb-friendly signature canvas with touch-action: none so iOS/Android signing
 * never scrolls the background page.
 */
export function SignaturePad({ onChange, disabled = false }: SignaturePadProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [strokes, setStrokes] = useState<SigPoint[][]>([]);
  const [activeStroke, setActiveStroke] = useState<SigPoint[] | null>(null);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Baseline signature guide
    ctx.save();
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(20, CANVAS_H - 34);
    ctx.lineTo(CANVAS_W - 20, CANVAS_H - 34);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = '#0F172A';
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const all = activeStroke ? [...strokes, activeStroke] : strokes;
    for (const pts of all) {
      if (pts.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      if (pts.length === 1) {
        ctx.lineTo(pts[0]!.x + 0.5, pts[0]!.y + 0.5);
      } else {
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(pts[i]!.x, pts[i]!.y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }, [strokes, activeStroke]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  function toCanvasPoint(e: React.PointerEvent<HTMLCanvasElement>): SigPoint {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * CANVAS_W;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * CANVAS_H;
    return {
      x: Math.max(0, Math.min(CANVAS_W, x)),
      y: Math.max(0, Math.min(CANVAS_H, y)),
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setActiveStroke([toCanvasPoint(e)]);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!activeStroke || disabled) return;
    e.preventDefault();
    const pt = toCanvasPoint(e);
    setActiveStroke((prev) => (prev ? [...prev, pt] : null));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!activeStroke || disabled) return;
    e.preventDefault();
    const pt = toCanvasPoint(e);
    const finished = [...activeStroke, pt];
    const nextStrokes = [...strokes, finished];
    setStrokes(nextStrokes);
    setActiveStroke(null);
    onChange(strokesToSvg(nextStrokes));
  }

  function handleClear() {
    setStrokes([]);
    setActiveStroke(null);
    onChange(null);
  }

  return (
    <div className="flex flex-col gap-2 w-full">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-[var(--text-primary)]">
          Sign with Finger or Mouse
        </span>
        <Button
          variant="secondary"
          size="touch"
          disabled={disabled || strokes.length === 0}
          onClick={handleClear}
          leftIcon={<Eraser className="h-4 w-4" aria-hidden="true" />}
        >
          Clear
        </Button>
      </div>

      <div className="w-full rounded-xl border-2 border-[var(--border-strong)] bg-white overflow-hidden">
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          data-testid="portal-signature-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{ touchAction: 'none' }}
          className="w-full h-36 sm:h-44 block cursor-crosshair select-none"
        />
      </div>
      <p className="text-xs text-[var(--text-muted)]">
        {strokes.length === 0
          ? 'Draw your signature inside the box above.'
          : 'Signature captured.'}
      </p>
    </div>
  );
}
