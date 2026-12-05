'use client';

import React, { useMemo } from 'react';
import { buildQrSvgPath } from '@/lib/qr-svg';

export interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
  className?: string;
  testId?: string;
}

/**
 * Pure offline ISO/IEC 18004 QR code renderer (SVG).
 * Performs zero external network calls and supports arbitrary shop HTTPS/LAN URLs.
 */
export function QrCodeSvg({
  value,
  size = 180,
  label,
  className = '',
  testId,
}: QrCodeSvgProps) {
  const { matrixSize, pathData } = useMemo(() => buildQrSvgPath(value, 2), [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${matrixSize} ${matrixSize}`}
      role="img"
      aria-label={label ?? `QR code for ${value}`}
      data-testid={testId}
      shapeRendering="crispEdges"
      className={`rounded-lg border-2 border-[var(--border-strong)] bg-white ${className}`.trim()}
    >
      <rect x={0} y={0} width={matrixSize} height={matrixSize} fill="#FFFFFF" />
      <path d={pathData} fill="#0F172A" />
    </svg>
  );
}
