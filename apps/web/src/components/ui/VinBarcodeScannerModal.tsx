'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Check, Keyboard, ScanBarcode } from 'lucide-react';
import { Button } from './Button';
import { Input } from './Input';
import { ModalSheet } from './ModalSheet';

export interface VinBarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onVinDetected: (vin: string) => void;
  initialVin?: string;
}

interface BarcodeDetectionResult {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<BarcodeDetectionResult[]>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

/**
 * Normalizes raw barcode / keyboard-wedge scans into a clean uppercase VIN.
 * Strips whitespace, hyphens, and leading Code39 "I" prefix on 18-char scans.
 */
export function normalizeScannedVin(raw: string): string {
  let cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length === 18 && cleaned.startsWith('I')) {
    cleaned = cleaned.slice(1);
  }
  return cleaned.slice(0, 17);
}

export function isValidVin17(vin: string): boolean {
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);
}

/**
 * Cross-platform VIN Barcode Scanner Modal:
 * - Live camera BarcodeDetector (Chrome/Edge/Android) with clean error/permission fallback
 * - USB HID keyboard-wedge auto-focused input (macOS/Windows shop counters)
 * - Manual 17-char VIN entry / paste (iOS Safari & fallback)
 */
export function VinBarcodeScannerModal({
  open,
  onClose,
  onVinDetected,
  initialVin = '',
}: VinBarcodeScannerModalProps) {
  const [vinValue, setVinValue] = useState(() => normalizeScannedVin(initialVin));
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraSupported, setCameraSupported] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const wedgeInputRef = useRef<HTMLInputElement | null>(null);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    if (!open) {
      stopCamera();
      return;
    }
    setVinValue(normalizeScannedVin(initialVin));
    setCameraError(null);
    setValidationError(null);

    const hasDetector =
      typeof window !== 'undefined' &&
      'BarcodeDetector' in window &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia);
    setCameraSupported(hasDetector);

    const timer = setTimeout(() => {
      wedgeInputRef.current?.focus();
    }, 50);

    return () => {
      clearTimeout(timer);
      stopCamera();
    };
  }, [open, initialVin, stopCamera]);

  const commitVin = useCallback(
    (raw: string) => {
      const cleaned = normalizeScannedVin(raw);
      if (!isValidVin17(cleaned)) {
        setValidationError(
          'VIN must be 17 valid characters (letters I, O, Q excluded).',
        );
        return;
      }
      stopCamera();
      onVinDetected(cleaned);
      onClose();
    },
    [onClose, onVinDetected, stopCamera],
  );

  const startCameraScan = useCallback(async () => {
    setCameraError(null);
    const DetectorCtor = (
      window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }
    ).BarcodeDetector;

    if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Live camera BarcodeDetector is unavailable in this browser (common on iOS Safari / Firefox). Use a USB scanner or enter/paste the VIN below.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }

      const detector = new DetectorCtor({
        formats: ['code_39', 'code_128', 'data_matrix', 'qr_code', 'pdf417'],
      });

      let lastScanAt = 0;
      const tick = (now: number) => {
        if (!streamRef.current || !videoRef.current) return;
        if (now - lastScanAt >= 200 && videoRef.current.readyState >= 2) {
          lastScanAt = now;
          detector
            .detect(videoRef.current)
            .then((codes) => {
              for (const code of codes) {
                if (!code.rawValue) continue;
                const cleaned = normalizeScannedVin(code.rawValue);
                if (isValidVin17(cleaned)) {
                  setVinValue(cleaned);
                  commitVin(cleaned);
                  return;
                }
              }
            })
            .catch(() => undefined);
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      stopCamera();
      const message =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera permission denied. Allow camera access or use a USB scanner / manual VIN entry below.'
          : 'Unable to start camera scanner. Use a USB scanner or manual VIN entry below.';
      setCameraError(message);
    }
  }, [commitVin, stopCamera]);

  return (
    <ModalSheet
      open={open}
      onClose={() => {
        stopCamera();
        onClose();
      }}
      title="Scan VIN Barcode"
      description="Point rear camera at door-jamb / windshield barcode, zap with a USB HID scanner, or paste a 17-character VIN."
      size="md"
      testId="vin-barcode-scanner-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="secondary"
            size="touch"
            onClick={() => {
              stopCamera();
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="touch"
            disabled={vinValue.length !== 17}
            leftIcon={<Check className="h-4 w-4" aria-hidden="true" />}
            onClick={() => commitVin(vinValue)}
            data-testid="vin-scanner-apply-btn"
          >
            Use VIN ({vinValue.length}/17)
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Camera Scanner Section */}
        <div className="rounded-xl border-2 border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Camera className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
              <span>Live Camera Barcode Scan</span>
            </div>
            {cameraActive ? (
              <Button
                variant="secondary"
                size="compact"
                leftIcon={<CameraOff className="h-3.5 w-3.5" aria-hidden="true" />}
                onClick={stopCamera}
              >
                Stop Camera
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="touch"
                leftIcon={<ScanBarcode className="h-4 w-4" aria-hidden="true" />}
                onClick={() => void startCameraScan()}
                data-testid="vin-scanner-start-camera"
              >
                Start Camera Scan
              </Button>
            )}
          </div>

          {cameraActive && (
            <div className="relative overflow-hidden rounded-lg border-2 border-[var(--accent-primary)] bg-black aspect-video">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-6 top-1/2 -translate-y-1/2 h-14 border-2 border-dashed border-[var(--accent-primary)] rounded-md"
              />
            </div>
          )}

          {cameraError ? (
            <p
              role="status"
              className="text-xs sm:text-sm rounded-lg border border-[var(--monitor-solid)] bg-[var(--monitor-bg)] text-[var(--monitor-fg)] px-3 py-2"
            >
              {cameraError}
            </p>
          ) : (
            !cameraActive && (
              <p className="text-xs text-[var(--text-muted)]">
                {cameraSupported
                  ? 'Supports Code 39, Code 128, DataMatrix, QR, and PDF417 barcodes.'
                  : 'Camera BarcodeDetector is not exposed in this browser; USB HID scanner & manual entry below remain instant.'}
              </p>
            )
          )}
        </div>

        {/* USB Keyboard-Wedge & Manual Fallback */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitVin(vinValue);
          }}
          className="flex flex-col gap-2"
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
            <span>USB Barcode Wedge / Manual VIN</span>
          </div>
          <Input
            ref={wedgeInputRef}
            label="17-Character VIN"
            mono
            touchSize
            maxLength={18}
            placeholder="Scan or type VIN (e.g. 1HGCM82633A004352)"
            value={vinValue}
            error={validationError ?? undefined}
            hint="USB scanners auto-submit on Enter. Leading Code 39 'I' prefix is stripped automatically."
            onChange={(e) => {
              setValidationError(null);
              setVinValue(normalizeScannedVin(e.target.value));
            }}
            data-testid="vin-scanner-wedge-input"
          />
        </form>
      </div>
    </ModalSheet>
  );
}
