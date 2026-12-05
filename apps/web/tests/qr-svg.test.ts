import { describe, expect, it } from 'vitest';
import { buildQrSvgPath, encodeQrMatrix, renderQrSvgString } from '../src/lib/qr-svg';

describe('qr-svg deterministic offline QR generator', () => {
  it('encodes short payloads into a valid Version 1 (21x21) matrix with finder, timing, and dark modules', () => {
    const res = encodeQrMatrix('https://om.io');
    expect(res.version).toBe(1);
    expect(res.size).toBe(21);
    expect(res.modules.length).toBe(21);

    // 3 corner 7x7 finder outer ring corners + center
    expect(res.modules[0]![0]).toBe(true);
    expect(res.modules[3]![3]).toBe(true);
    expect(res.modules[1]![1]).toBe(false);
    expect(res.modules[0]![res.size - 1]).toBe(true);
    expect(res.modules[res.size - 1]![0]).toBe(true);

    // Timing pattern row/col 6 alternates (8 -> dark)
    expect(res.modules[6]![8]).toBe(true);
    expect(res.modules[6]![9]).toBe(false);
    expect(res.modules[8]![6]).toBe(true);

    // Fixed dark module at (4 * version + 9, 8)
    expect(res.modules[4 * res.version + 9]![8]).toBe(true);
  });

  it('scales up versions automatically for longer booking URLs and produces distinct matrices', () => {
    const urlA = 'https://shop.example.com/book/novato-auto';
    const urlB = 'https://shop.example.com/bay';

    const matA = encodeQrMatrix(urlA);
    const matB = encodeQrMatrix(urlB);

    expect(matA.version).toBeGreaterThanOrEqual(3);
    expect(matA.size).toBe(17 + 4 * matA.version);
    expect(matA.modules[4 * matA.version + 9]![8]).toBe(true);

    const svgA1 = renderQrSvgString(urlA);
    const svgA2 = renderQrSvgString(urlA);
    const svgB = renderQrSvgString(urlB);

    expect(svgA1).toBe(svgA2);
    expect(svgA1).not.toBe(svgB);
  });

  it('escapes XML special characters in aria-label and contains zero external URLs', () => {
    const svg = renderQrSvgString('https://shop.example.com/?a=1&b=2', {
      size: 200,
      label: 'Scan <Shop> & "Bay"',
    });

    expect(svg).toContain('width="200" height="200"');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('aria-label="Scan &lt;Shop&gt; &amp; &quot;Bay&quot;"');
    expect(svg).not.toMatch(/qrserver|googleapis|quickchart|http:\/\/chart/i);
  });

  it('handles empty/whitespace payloads safely via localhost fallback without throwing', () => {
    const path = buildQrSvgPath('   ');
    expect(path.moduleCount).toBeGreaterThanOrEqual(21);
    expect(path.matrixSize).toBe(path.moduleCount + 4);
    expect(path.pathData.length).toBeGreaterThan(20);
  });
});
