// ISO/IEC 18004 GF(256) pure-TS deterministic QR matrix & offline SVG builder.
// Zero runtime React / DOM / external network dependencies.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j]! ^ poly[j]!) & 0xff;
      next[j + 1] = (next[j + 1]! ^ gfMul(poly[j]!, factor)) & 0xff;
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i]!;
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] = (res[i + j]! ^ gfMul(gen[j]!, coef)) & 0xff;
      }
    }
  }
  return res.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  maxBytes: number;
  ecPerBlock: number;
  blocks: Array<{ count: number; dataCw: number }>;
  align: number[];
}

// ISO/IEC 18004 EC Level M (15% recovery) Versions 1-10 (Byte mode capacity up to 213 bytes)
const QR_SPECS_M: QrVersionSpec[] = [
  { version: 1, maxBytes: 14, ecPerBlock: 10, blocks: [{ count: 1, dataCw: 16 }], align: [] },
  { version: 2, maxBytes: 26, ecPerBlock: 16, blocks: [{ count: 1, dataCw: 28 }], align: [6, 18] },
  { version: 3, maxBytes: 42, ecPerBlock: 26, blocks: [{ count: 1, dataCw: 44 }], align: [6, 22] },
  { version: 4, maxBytes: 62, ecPerBlock: 18, blocks: [{ count: 2, dataCw: 32 }], align: [6, 26] },
  { version: 5, maxBytes: 84, ecPerBlock: 24, blocks: [{ count: 2, dataCw: 43 }], align: [6, 30] },
  { version: 6, maxBytes: 106, ecPerBlock: 16, blocks: [{ count: 4, dataCw: 27 }], align: [6, 34] },
  { version: 7, maxBytes: 122, ecPerBlock: 18, blocks: [{ count: 4, dataCw: 31 }], align: [6, 22, 38] },
  { version: 8, maxBytes: 152, ecPerBlock: 22, blocks: [{ count: 2, dataCw: 38 }, { count: 2, dataCw: 39 }], align: [6, 24, 42] },
  { version: 9, maxBytes: 180, ecPerBlock: 22, blocks: [{ count: 3, dataCw: 36 }, { count: 2, dataCw: 37 }], align: [6, 26, 46] },
  { version: 10, maxBytes: 213, ecPerBlock: 26, blocks: [{ count: 4, dataCw: 43 }, { count: 1, dataCw: 44 }], align: [6, 28, 50] },
];

function computeFormatBits(maskId: number): number {
  const data = (0b00 << 3) | (maskId & 0x7);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface QrMatrixResult {
  size: number;
  version: number;
  modules: boolean[][];
}

export interface QrSvgPathData {
  matrixSize: number;
  moduleCount: number;
  version: number;
  pathData: string;
}

export interface RenderQrSvgOptions {
  size?: number;
  label?: string;
  quietZone?: number;
  fgColor?: string;
  bgColor?: string;
}

export function encodeQrMatrix(text: string): QrMatrixResult {
  const safeText = text.trim() || 'https://localhost:3100';
  const bytes = new TextEncoder().encode(safeText);
  const spec =
    QR_SPECS_M.find((s) => bytes.length <= s.maxBytes) ??
    QR_SPECS_M[QR_SPECS_M.length - 1]!;
  const payload =
    bytes.length <= spec.maxBytes ? bytes : bytes.slice(0, spec.maxBytes);

  const totalDataCw = spec.blocks.reduce(
    (sum, b) => sum + b.count * b.dataCw,
    0,
  );
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(payload.length, spec.version >= 10 ? 16 : 8);
  for (const b of payload) pushBits(b, 8);

  const maxBits = totalDataCw * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(totalDataCw);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j += 1) val = (val << 1) | (bits[i + j] ?? 0);
    dataBytes[byteIdx++] = val;
  }
  let padToggle = 0;
  while (byteIdx < totalDataCw) {
    dataBytes[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const grp of spec.blocks) {
    for (let c = 0; c < grp.count; c += 1) {
      const slice = dataBytes.slice(offset, offset + grp.dataCw);
      offset += grp.dataCw;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
    }
  }

  const finalCodewords: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const blk of ecBlocks) {
      if (i < blk.length) finalCodewords.push(blk[i]!);
    }
  }

  const size = 17 + 4 * spec.version;
  const grid: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r]![c] = dark;
    isFunction[r]![c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const onOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const onInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFn(r, c, inBox && (onOuter || onInner));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const rCenter of spec.align) {
    for (const cCenter of spec.align) {
      if (isFunction[rCenter]![cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark =
            Math.max(Math.abs(dr), Math.abs(dc)) === 2 ||
            (dr === 0 && dc === 0);
          setFn(rCenter + dr, cCenter + dc, dark);
        }
      }
    }
  }

  setFn(4 * spec.version + 9, 8, true);

  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFn(8, size - 1 - i, false);
    if (i < 7) setFn(size - 1 - i, 8, false);
  }

  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFn(a, size - 11 + b, bit);
      setFn(size - 11 + b, a, bit);
    }
  }

  const bitStream: boolean[] = [];
  for (const cw of finalCodewords) {
    for (let b = 7; b >= 0; b -= 1) bitStream.push(((cw >> b) & 1) === 1);
  }

  let bitPtr = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFunction[row]![col]) {
          grid[row]![col] = bitPtr < bitStream.length ? bitStream[bitPtr++]! : false;
        }
      }
    }
  }

  const applyMask = (m: number): boolean[][] => {
    const copy = grid.map((r) => [...r]);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (isFunction[r]![c]) continue;
        let invert = false;
        switch (m) {
          case 0: invert = (r + c) % 2 === 0; break;
          case 1: invert = r % 2 === 0; break;
          case 2: invert = c % 3 === 0; break;
          case 3: invert = (r + c) % 3 === 0; break;
          case 4: invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
          case 5: invert = ((r * c) % 2) + ((r * c) % 3) === 0; break;
          case 6: invert = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
          default: invert = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
        }
        if (invert) copy[r]![c] = !copy[r]![c];
      }
    }
    const fmt = computeFormatBits(m);
    for (let i = 0; i <= 5; i += 1) {
      const bit = ((fmt >> i) & 1) === 1;
      copy[8]![i] = bit;
    }
    copy[8]![7] = ((fmt >> 6) & 1) === 1;
    copy[8]![8] = ((fmt >> 7) & 1) === 1;
    copy[7]![8] = ((fmt >> 8) & 1) === 1;
    for (let i = 9; i < 15; i += 1) {
      copy[14 - i]![8] = ((fmt >> i) & 1) === 1;
    }
    for (let i = 0; i < 8; i += 1) {
      copy[8]![size - 1 - i] = ((fmt >> i) & 1) === 1;
    }
    for (let i = 8; i < 15; i += 1) {
      copy[size - 15 + i]![8] = ((fmt >> i) & 1) === 1;
    }
    return copy;
  };

  const penalty = (mat: boolean[][]): number => {
    let score = 0;
    for (let i = 0; i < size; i += 1) {
      let rowRun = 1;
      let colRun = 1;
      for (let j = 1; j < size; j += 1) {
        if (mat[i]![j] === mat[i]![j - 1]) rowRun += 1;
        else {
          if (rowRun >= 5) score += 3 + (rowRun - 5);
          rowRun = 1;
        }
        if (mat[j]![i] === mat[j - 1]![i]) colRun += 1;
        else {
          if (colRun >= 5) score += 3 + (colRun - 5);
          colRun = 1;
        }
      }
      if (rowRun >= 5) score += 3 + (rowRun - 5);
      if (colRun >= 5) score += 3 + (colRun - 5);
    }
    for (let r = 0; r < size - 1; r += 1) {
      for (let c = 0; c < size - 1; c += 1) {
        const v = mat[r]![c];
        if (mat[r]![c + 1] === v && mat[r + 1]![c] === v && mat[r + 1]![c + 1] === v) {
          score += 3;
        }
      }
    }
    return score;
  };

  let bestMatrix = applyMask(0);
  let bestScore = penalty(bestMatrix);
  for (let m = 1; m < 8; m += 1) {
    const candidate = applyMask(m);
    const s = penalty(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestMatrix = candidate;
    }
  }

  return { size, version: spec.version, modules: bestMatrix };
}

export function buildQrSvgPath(value: string, quietZone = 2): QrSvgPathData {
  const margin = Math.max(0, Math.floor(quietZone));
  const safeValue = value.trim() || 'https://localhost:3100';
  const { size: n, version, modules } = encodeQrMatrix(safeValue);
  const parts: string[] = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r]![c]) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return {
    matrixSize: n + margin * 2,
    moduleCount: n,
    version,
    pathData: parts.join(''),
  };
}

export function renderQrSvgString(
  value: string,
  options?: RenderQrSvgOptions,
): string {
  const size = options?.size ?? 180;
  const quietZone = options?.quietZone ?? 2;
  const fgColor = options?.fgColor ?? '#0F172A';
  const bgColor = options?.bgColor ?? '#FFFFFF';
  const label = options?.label ?? `QR code for ${value.trim() || 'https://localhost:3100'}`;
  const { matrixSize, pathData } = buildQrSvgPath(value, quietZone);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${matrixSize} ${matrixSize}" role="img" aria-label="${escapeXmlAttr(label)}" shape-rendering="crispEdges">`,
    `<rect x="0" y="0" width="${matrixSize}" height="${matrixSize}" fill="${escapeXmlAttr(bgColor)}" />`,
    `<path d="${pathData}" fill="${escapeXmlAttr(fgColor)}" />`,
    '</svg>',
  ].join('');
}
