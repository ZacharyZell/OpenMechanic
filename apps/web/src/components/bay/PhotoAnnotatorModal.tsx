'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Circle,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui';
import { compressImageFile } from '@/lib/offline/outbox';

export type AnnotationTool = 'circle' | 'arrow';

interface Point {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface AnnotationStroke {
  id: string;
  tool: AnnotationTool;
  color: string;
  start: Point;
  end: Point;
}

export interface PhotoAnnotatorModalProps {
  open: boolean;
  file: Blob | null;
  itemLabel: string;
  onCancel: () => void;
  onSave: (result: {
    blob: Blob;
    annotationJson: { strokes: AnnotationStroke[]; width: number; height: number };
  }) => void | Promise<void>;
}

const TOOL_COLORS: Record<AnnotationTool, string> = {
  circle: '#DC2626',
  arrow: '#FBBF24',
};

function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: AnnotationStroke,
  w: number,
  h: number,
  lineScale = 1,
) {
  const x1 = stroke.start.x * w;
  const y1 = stroke.start.y * h;
  const x2 = stroke.end.x * w;
  const y2 = stroke.end.y * h;

  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = Math.max(4, Math.round(Math.min(w, h) * 0.012 * lineScale));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.tool === 'circle') {
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(12, Math.abs(x2 - x1) / 2);
    const ry = Math.max(12, Math.abs(y2 - y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const angle = Math.atan2(dy, dx);
    const headLen = Math.max(16, ctx.lineWidth * 3.2);

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Full-screen glove-friendly Photo Annotation Overlay (Circle, Arrow, Undo, Save).
 * Uses touch-action: none so finger/stylus markup on iOS & Android never scrolls the page.
 */
export function PhotoAnnotatorModal({
  open,
  file,
  itemLabel,
  onCancel,
  onSave,
}: PhotoAnnotatorModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<AnnotationTool>('circle');
  const [strokes, setStrokes] = useState<AnnotationStroke[]>([]);
  const [draftStroke, setDraftStroke] = useState<AnnotationStroke | null>(null);
  const [saving, setSaving] = useState(false);
  const [dims, setDims] = useState({ width: 800, height: 600 });

  useEffect(() => {
    if (!open || !file) return;
    setStrokes([]);
    setDraftStroke(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      imageRef.current = img;
      setDims({
        width: img.naturalWidth || 800,
        height: img.naturalHeight || 600,
      });
    };
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
      imageRef.current = null;
    };
  }, [open, file]);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    for (const s of strokes) {
      drawStroke(ctx, s, canvas.width, canvas.height);
    }
    if (draftStroke) {
      drawStroke(ctx, draftStroke, canvas.width, canvas.height);
    }
  }, [strokes, draftStroke]);

  useEffect(() => {
    if (open) redraw();
  }, [open, dims, redraw]);

  if (!open || !file) return null;

  function toNormalizedPoint(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toNormalizedPoint(e);
    setDraftStroke({
      id: `s-${Date.now()}`,
      tool,
      color: TOOL_COLORS[tool],
      start: pt,
      end: pt,
    });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!draftStroke) return;
    e.preventDefault();
    const pt = toNormalizedPoint(e);
    setDraftStroke((prev) => (prev ? { ...prev, end: pt } : null));
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!draftStroke) return;
    e.preventDefault();
    const pt = toNormalizedPoint(e);
    const finished: AnnotationStroke = { ...draftStroke, end: pt };
    setStrokes((prev) => [...prev, finished]);
    setDraftStroke(null);
  }

  async function handleSave() {
    if (!file) return;
    setSaving(true);
    try {
      const compressed = await compressImageFile(file);
      let finalBlob = compressed.blob;

      if (strokes.length > 0) {
        const offscreen = document.createElement('canvas');
        offscreen.width = compressed.width;
        offscreen.height = compressed.height;
        const ctx = offscreen.getContext('2d');
        if (ctx) {
          const url = URL.createObjectURL(compressed.blob);
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const i = new Image();
              i.onload = () => resolve(i);
              i.onerror = reject;
              i.src = url;
            });
            ctx.drawImage(img, 0, 0, compressed.width, compressed.height);
            for (const s of strokes) {
              drawStroke(ctx, s, compressed.width, compressed.height);
            }
            finalBlob = await new Promise<Blob>((resolve, reject) => {
              offscreen.toBlob(
                (b) => (b ? resolve(b) : reject(new Error('Failed to save annotated photo'))),
                'image/jpeg',
                0.85,
              );
            });
          } finally {
            URL.revokeObjectURL(url);
          }
        }
      }

      await onSave({
        blob: finalBlob,
        annotationJson: {
          strokes,
          width: compressed.width,
          height: compressed.height,
        },
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[#090D12] text-[#F8FAFC] flex flex-col safe-pt sticky-safe-bottom"
      role="dialog"
      aria-modal="true"
      aria-label={`Annotate photo for ${itemLabel}`}
      data-testid="photo-annotator-overlay"
    >
      {/* Top Bar */}
      <div className="px-3 sm:px-5 py-3 border-b-2 border-[#94A3B8] bg-[#111827] flex items-center justify-between gap-[14px]">
        <div className="min-w-0">
          <div className="text-base font-bold truncate">{itemLabel}</div>
          <div className="text-xs text-[#CBD5E1]">
            Draw with finger or stylus · Compressed ≤1920px JPEG
          </div>
        </div>
        <Button
          variant="secondary"
          size="touch-lg"
          onClick={onCancel}
          disabled={saving}
          leftIcon={<X className="h-5 w-5" aria-hidden="true" />}
        >
          Cancel
        </Button>
      </div>

      {/* Canvas Area */}
      <div className="flex-1 flex items-center justify-center p-3 overflow-hidden">
        <canvas
          ref={canvasRef}
          width={Math.min(1280, dims.width)}
          height={Math.min(960, dims.height)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{ touchAction: 'none' }}
          className="max-w-full max-h-full rounded-xl border-2 border-[#94A3B8] bg-black cursor-crosshair select-none"
        />
      </div>

      {/* Bottom Glove-Friendly Toolbar (>=56px buttons, 14px gutters) */}
      <div className="px-3 sm:px-5 py-3 border-t-2 border-[#94A3B8] bg-[#111827] flex flex-wrap items-center justify-between gap-[14px]">
        <div className="flex flex-wrap items-center gap-[14px]">
          <Button
            variant={tool === 'circle' ? 'urgent' : 'secondary'}
            size="touch-lg"
            onClick={() => setTool('circle')}
            aria-pressed={tool === 'circle'}
            leftIcon={<Circle className="h-5 w-5" aria-hidden="true" />}
          >
            Circle
          </Button>
          <Button
            variant={tool === 'arrow' ? 'monitor' : 'secondary'}
            size="touch-lg"
            onClick={() => setTool('arrow')}
            aria-pressed={tool === 'arrow'}
            leftIcon={<ArrowUpRight className="h-5 w-5" aria-hidden="true" />}
          >
            Arrow
          </Button>
          <Button
            variant="secondary"
            size="touch-lg"
            disabled={strokes.length === 0}
            onClick={() => setStrokes((prev) => prev.slice(0, -1))}
            leftIcon={<RotateCcw className="h-5 w-5" aria-hidden="true" />}
          >
            Undo
          </Button>
          <Button
            variant="secondary"
            size="touch-lg"
            disabled={strokes.length === 0}
            onClick={() => setStrokes([])}
            leftIcon={<Trash2 className="h-5 w-5" aria-hidden="true" />}
          >
            Clear
          </Button>
        </div>

        <Button
          variant="pass"
          size="touch-lg"
          loading={saving}
          onClick={() => void handleSave()}
          data-testid="annotator-save-btn"
          leftIcon={<Check className="h-5 w-5" aria-hidden="true" />}
        >
          Save Photo
        </Button>
      </div>
    </div>
  );
}
