/**
 * THE WORLD IN ONE DAY — Thursday, 26 November 2026 (v4.1 Broadsheet Renderer)
 * Standalone Node 22+ TypeScript renderer (stdlib only: node:fs, node:path, node:zlib).
 * Deterministically renders a 1024x1024 RGB8 PNG summarizing 36 verified world news stories.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

// ============================================================================
// SECTION 1: Color Types & Deterministic RGB8 PNG Encoder
// ============================================================================

type RGB = readonly [number, number, number];
type Point = readonly [number, number];

interface ClipRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function hex(code: string): RGB {
  const s = code.startsWith('#') ? code.slice(1) : code;
  const n = parseInt(s, 16);
  return [(n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function mixColor(a: RGB, b: RGB, t: number): RGB {
  const u = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
  ];
}

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array, start = 0, end = buf.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function makePngChunk(tag: string, payload: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + payload.length);
  writeU32BE(chunk, 0, payload.length);
  chunk[4] = tag.charCodeAt(0);
  chunk[5] = tag.charCodeAt(1);
  chunk[6] = tag.charCodeAt(2);
  chunk[7] = tag.charCodeAt(3);
  chunk.set(payload, 8);
  const checksum = crc32(chunk, 4, 8 + payload.length);
  writeU32BE(chunk, 8 + payload.length, checksum);
  return chunk;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodePngRGB8(width: number, height: number, pixels: Uint8Array): Uint8Array {
  const bpp = 3;
  const stride = width * bpp;
  const filtered = new Uint8Array(height * (stride + 1));
  const candidates = [
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
    new Uint8Array(stride),
  ];

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    let bestFilter = 0;
    let bestScore = Number.MAX_SAFE_INTEGER;

    for (let f = 0; f < 5; f++) {
      const dst = candidates[f];
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const cur = pixels[rowOff + i];
        const a = i >= bpp ? pixels[rowOff + i - bpp] : 0;
        const b = y > 0 ? pixels[prevOff + i] : 0;
        const c = y > 0 && i >= bpp ? pixels[prevOff + i - bpp] : 0;

        let diff = cur;
        if (f === 1) diff = (cur - a) & 0xff;
        else if (f === 2) diff = (cur - b) & 0xff;
        else if (f === 3) diff = (cur - ((a + b) >>> 1)) & 0xff;
        else if (f === 4) diff = (cur - paethPredictor(a, b, c)) & 0xff;

        dst[i] = diff;
        score += diff < 128 ? diff : 256 - diff;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
      }
    }

    const outOff = y * (stride + 1);
    filtered[outOff] = bestFilter;
    filtered.set(candidates[bestFilter], outOff + 1);
  }

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // non-interlaced

  const idatPayload = zlib.deflateSync(filtered, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', idatPayload);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(
    sig.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let pos = 0;
  out.set(sig, pos);
  pos += sig.length;
  out.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  out.set(idatChunk, pos);
  pos += idatChunk.length;
  out.set(iendChunk, pos);
  return out;
}

// ============================================================================
// SECTION 2: Anti-Aliased 2D Vector Canvas
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function pointToSegDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) {
    return wx * wx + wy * wy;
  }
  const t = clamp((wx * vx + wy * vy) / lenSq, 0, 1);
  const dx = wx - t * vx;
  const dy = wy - t * vy;
  return dx * dx + dy * dy;
}

function sampleArc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  degStart: number,
  degEnd: number,
  steps = 16,
): Point[] {
  const pts: Point[] = [];
  const a0 = (degStart * Math.PI) / 180;
  const a1 = (degEnd * Math.PI) / 180;
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

function sampleCubic(
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  steps = 12,
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x =
      u * u * u * p0[0] +
      3 * u * u * t * p1[0] +
      3 * u * t * t * p2[0] +
      t * t * t * p3[0];
    const y =
      u * u * u * p0[1] +
      3 * u * u * t * p1[1] +
      3 * u * t * t * p2[1] +
      t * t * t * p3[1];
    pts.push([x, y]);
  }
  return pts;
}

function sampleQuadratic(p0: Point, p1: Point, p2: Point, steps = 10): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
}

function joinSegments(...parts: Point[][]): Point[] {
  const out: Point[] = [];
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      const p = part[i];
      if (out.length > 0) {
        const prev = out[out.length - 1];
        if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-4) continue;
      }
      out.push(p);
    }
  }
  return out;
}

class Canvas {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  private clip: ClipRect;

  constructor(width: number, height: number, bg: RGB) {
    this.width = width;
    this.height = height;
    this.data = new Uint8Array(width * height * 3);
    this.clip = { x0: 0, y0: 0, x1: width, y1: height };
    this.clear(bg);
  }

  clear(color: RGB): void {
    const [r, g, b] = color;
    const d = this.data;
    for (let i = 0; i < d.length; i += 3) {
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
    }
  }

  withClip(x: number, y: number, w: number, h: number, fn: () => void): void {
    const prev = this.clip;
    const nx0 = Math.max(prev.x0, Math.floor(x));
    const ny0 = Math.max(prev.y0, Math.floor(y));
    const nx1 = Math.min(prev.x1, Math.ceil(x + w));
    const ny1 = Math.min(prev.y1, Math.ceil(y + h));
    this.clip = { x0: nx0, y0: ny0, x1: nx1, y1: ny1 };
    try {
      if (nx1 > nx0 && ny1 > ny0) fn();
    } finally {
      this.clip = prev;
    }
  }

  blendPixel(x: number, y: number, color: RGB, alpha: number): void {
    if (alpha <= 0) return;
    const c = this.clip;
    if (x < c.x0 || x >= c.x1 || y < c.y0 || y >= c.y1) return;
    const idx = (y * this.width + x) * 3;
    const d = this.data;
    if (alpha >= 0.999) {
      d[idx] = color[0];
      d[idx + 1] = color[1];
      d[idx + 2] = color[2];
      return;
    }
    const inv = 1 - alpha;
    d[idx] = Math.round(d[idx] * inv + color[0] * alpha);
    d[idx + 1] = Math.round(d[idx + 1] * inv + color[1] * alpha);
    d[idx + 2] = Math.round(d[idx + 2] * inv + color[2] * alpha);
  }

  fillRect(
    x: number,
    y: number,
    w: number,
    h: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (w <= 0 || h <= 0 || alpha <= 0) return;
    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(x));
    const xEnd = Math.min(c.x1, Math.ceil(x + w));
    const yStart = Math.max(c.y0, Math.floor(y));
    const yEnd = Math.min(c.y1, Math.ceil(y + h));
    const x1 = x + w;
    const y1 = y + h;

    for (let py = yStart; py < yEnd; py++) {
      const covY = Math.min(py + 1, y1) - Math.max(py, y);
      if (covY <= 0) continue;
      for (let px = xStart; px < xEnd; px++) {
        const covX = Math.min(px + 1, x1) - Math.max(px, x);
        if (covX <= 0) continue;
        this.blendPixel(px, py, color, alpha * covX * covY);
      }
    }
  }

  strokeRect(
    x: number,
    y: number,
    w: number,
    h: number,
    thickness: number,
    color: RGB,
    alpha = 1,
  ): void {
    const t = Math.max(0.5, thickness);
    this.fillRect(x, y, w, t, color, alpha);
    this.fillRect(x, y + h - t, w, t, color, alpha);
    this.fillRect(x, y + t, t, Math.max(0, h - 2 * t), color, alpha);
    this.fillRect(x + w - t, y + t, t, Math.max(0, h - 2 * t), color, alpha);
  }

  fillLinearGradientV(
    x: number,
    y: number,
    w: number,
    h: number,
    topColor: RGB,
    bottomColor: RGB,
    alpha = 1,
  ): void {
    if (w <= 0 || h <= 0 || alpha <= 0) return;
    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(x));
    const xEnd = Math.min(c.x1, Math.ceil(x + w));
    const yStart = Math.max(c.y0, Math.floor(y));
    const yEnd = Math.min(c.y1, Math.ceil(y + h));
    const x1 = x + w;
    const y1 = y + h;

    for (let py = yStart; py < yEnd; py++) {
      const covY = Math.min(py + 1, y1) - Math.max(py, y);
      if (covY <= 0) continue;
      const t = clamp((py + 0.5 - y) / h, 0, 1);
      const rowColor = mixColor(topColor, bottomColor, t);
      for (let px = xStart; px < xEnd; px++) {
        const covX = Math.min(px + 1, x1) - Math.max(px, x);
        if (covX <= 0) continue;
        this.blendPixel(px, py, rowColor, alpha * covX * covY);
      }
    }
  }

  fillRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (w <= 0 || h <= 0 || alpha <= 0) return;
    const r = clamp(radius, 0, Math.min(w, h) * 0.5);
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    const bx = w * 0.5 - r;
    const by = h * 0.5 - r;

    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(x - 1));
    const xEnd = Math.min(c.x1, Math.ceil(x + w + 1));
    const yStart = Math.max(c.y0, Math.floor(y - 1));
    const yEnd = Math.min(c.y1, Math.ceil(y + h + 1));

    for (let py = yStart; py < yEnd; py++) {
      const dy = Math.abs(py + 0.5 - cy) - by;
      const qy = Math.max(dy, 0);
      for (let px = xStart; px < xEnd; px++) {
        const dx = Math.abs(px + 0.5 - cx) - bx;
        const qx = Math.max(dx, 0);
        const dist = Math.hypot(qx, qy) + Math.min(Math.max(dx, dy), 0) - r;
        const cov = clamp(0.5 - dist, 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }

  strokeRoundedRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    thickness: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (w <= 0 || h <= 0 || thickness <= 0 || alpha <= 0) return;
    const r = clamp(radius, 0, Math.min(w, h) * 0.5);
    const cx = x + w * 0.5;
    const cy = y + h * 0.5;
    const bx = w * 0.5 - r;
    const by = h * 0.5 - r;
    const halfT = thickness * 0.5;

    const c = this.clip;
    const pad = Math.ceil(halfT) + 2;
    const xStart = Math.max(c.x0, Math.floor(x - pad));
    const xEnd = Math.min(c.x1, Math.ceil(x + w + pad));
    const yStart = Math.max(c.y0, Math.floor(y - pad));
    const yEnd = Math.min(c.y1, Math.ceil(y + h + pad));

    for (let py = yStart; py < yEnd; py++) {
      const dy = Math.abs(py + 0.5 - cy) - by;
      const qy = Math.max(dy, 0);
      for (let px = xStart; px < xEnd; px++) {
        const dx = Math.abs(px + 0.5 - cx) - bx;
        const qx = Math.max(dx, 0);
        const sd = Math.hypot(qx, qy) + Math.min(Math.max(dx, dy), 0) - r;
        const cov = clamp(0.5 + (halfT - Math.abs(sd)), 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }

  fillCircle(
    cx: number,
    cy: number,
    r: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (r <= 0 || alpha <= 0) return;
    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(cx - r - 1));
    const xEnd = Math.min(c.x1, Math.ceil(cx + r + 1));
    const yStart = Math.max(c.y0, Math.floor(cy - r - 1));
    const yEnd = Math.min(c.y1, Math.ceil(cy + r + 1));

    for (let py = yStart; py < yEnd; py++) {
      const dy = py + 0.5 - cy;
      for (let px = xStart; px < xEnd; px++) {
        const dx = px + 0.5 - cx;
        const dist = Math.hypot(dx, dy) - r;
        const cov = clamp(0.5 - dist, 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }

  strokeCircle(
    cx: number,
    cy: number,
    r: number,
    thickness: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (r <= 0 || thickness <= 0 || alpha <= 0) return;
    const halfT = thickness * 0.5;
    const c = this.clip;
    const outer = r + halfT + 1.5;
    const xStart = Math.max(c.x0, Math.floor(cx - outer));
    const xEnd = Math.min(c.x1, Math.ceil(cx + outer));
    const yStart = Math.max(c.y0, Math.floor(cy - outer));
    const yEnd = Math.min(c.y1, Math.ceil(cy + outer));

    for (let py = yStart; py < yEnd; py++) {
      const dy = py + 0.5 - cy;
      for (let px = xStart; px < xEnd; px++) {
        const dx = px + 0.5 - cx;
        const d = Math.abs(Math.hypot(dx, dy) - r);
        const cov = clamp(0.5 + (halfT - d), 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }

  fillEllipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (rx <= 0 || ry <= 0 || alpha <= 0) return;
    const pts = sampleArc(cx, cy, rx, ry, 0, 360, 36);
    this.fillPolygon(pts, color, alpha);
  }

  fillPolygon(points: readonly Point[], color: RGB, alpha = 1): void {
    const n = points.length;
    if (n < 3 || alpha <= 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const [px, py] = points[i];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }

    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(minX));
    const xEnd = Math.min(c.x1, Math.ceil(maxX));
    const yStart = Math.max(c.y0, Math.floor(minY));
    const yEnd = Math.min(c.y1, Math.ceil(maxY));
    if (xEnd <= xStart || yEnd <= yStart) return;

    const ss = 4; // 4x4 supersampling
    const invSS = 1 / ss;
    const halfStep = 0.5 * invSS;
    const rowWidth = xEnd - xStart;
    const counts = new Uint8Array(rowWidth);
    const xs: number[] = [];

    for (let py = yStart; py < yEnd; py++) {
      counts.fill(0);
      for (let sy = 0; sy < ss; sy++) {
        const sampleY = py + halfStep + sy * invSS;
        xs.length = 0;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const yi = points[i][1];
          const yj = points[j][1];
          if ((yi > sampleY) !== (yj > sampleY)) {
            const xi = points[i][0];
            const xj = points[j][0];
            xs.push(xi + ((sampleY - yi) * (xj - xi)) / (yj - yi));
          }
        }
        if (xs.length < 2) continue;
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const sx0 = xs[k];
          const sx1 = xs[k + 1];
          const pxLo = Math.max(xStart, Math.floor(sx0));
          const pxHi = Math.min(xEnd - 1, Math.floor(sx1));
          for (let px = pxLo; px <= pxHi; px++) {
            for (let sx = 0; sx < ss; sx++) {
              const sampleX = px + halfStep + sx * invSS;
              if (sampleX >= sx0 && sampleX < sx1) {
                counts[px - xStart]++;
              }
            }
          }
        }
      }
      for (let i = 0; i < rowWidth; i++) {
        const cnt = counts[i];
        if (cnt > 0) {
          this.blendPixel(xStart + i, py, color, alpha * (cnt / (ss * ss)));
        }
      }
    }
  }

  drawSegment(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    width: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (width <= 0 || alpha <= 0) return;
    const halfW = width * 0.5;
    const pad = halfW + 1.2;
    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(Math.min(x0, x1) - pad));
    const xEnd = Math.min(c.x1, Math.ceil(Math.max(x0, x1) + pad));
    const yStart = Math.max(c.y0, Math.floor(Math.min(y0, y1) - pad));
    const yEnd = Math.min(c.y1, Math.ceil(Math.max(y0, y1) + pad));
    const outerSq = (halfW + 0.6) * (halfW + 0.6);

    for (let py = yStart; py < yEnd; py++) {
      const cy = py + 0.5;
      for (let px = xStart; px < xEnd; px++) {
        const dSq = pointToSegDistSq(px + 0.5, cy, x0, y0, x1, y1);
        if (dSq >= outerSq) continue;
        const cov = clamp(0.5 + (halfW - Math.sqrt(dSq)), 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }

  strokePolyline(
    points: readonly Point[],
    width: number,
    color: RGB,
    alpha = 1,
    closed = false,
  ): void {
    if (points.length === 0 || width <= 0 || alpha <= 0) return;
    if (points.length === 1) {
      this.fillCircle(points[0][0], points[0][1], width * 0.5, color, alpha);
      return;
    }
    const segs: [number, number, number, number][] = [];
    for (let i = 0; i < points.length - 1; i++) {
      segs.push([points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]]);
    }
    if (closed && points.length > 2) {
      const last = points[points.length - 1];
      segs.push([last[0], last[1], points[0][0], points[0][1]]);
    }
    this.strokeSegmentsSinglePass(segs, width, color, alpha);
  }

  strokePaths(
    paths: readonly (readonly Point[])[],
    width: number,
    color: RGB,
    alpha = 1,
  ): void {
    if (paths.length === 0 || width <= 0 || alpha <= 0) return;
    const segs: [number, number, number, number][] = [];
    for (const poly of paths) {
      if (poly.length === 1) {
        segs.push([poly[0][0], poly[0][1], poly[0][0], poly[0][1]]);
      } else {
        for (let i = 0; i < poly.length - 1; i++) {
          segs.push([poly[i][0], poly[i][1], poly[i + 1][0], poly[i + 1][1]]);
        }
      }
    }
    this.strokeSegmentsSinglePass(segs, width, color, alpha);
  }

  private strokeSegmentsSinglePass(
    segs: readonly [number, number, number, number][],
    width: number,
    color: RGB,
    alpha: number,
  ): void {
    if (segs.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < segs.length; i++) {
      const [ax, ay, bx, by] = segs[i];
      if (ax < minX) minX = ax;
      if (bx < minX) minX = bx;
      if (ax > maxX) maxX = ax;
      if (bx > maxX) maxX = bx;
      if (ay < minY) minY = ay;
      if (by < minY) minY = by;
      if (ay > maxY) maxY = ay;
      if (by > maxY) maxY = by;
    }

    const halfW = width * 0.5;
    const pad = halfW + 1.2;
    const c = this.clip;
    const xStart = Math.max(c.x0, Math.floor(minX - pad));
    const xEnd = Math.min(c.x1, Math.ceil(maxX + pad));
    const yStart = Math.max(c.y0, Math.floor(minY - pad));
    const yEnd = Math.min(c.y1, Math.ceil(maxY + pad));
    const outerSq = (halfW + 0.65) * (halfW + 0.65);

    for (let py = yStart; py < yEnd; py++) {
      const cy = py + 0.5;
      for (let px = xStart; px < xEnd; px++) {
        const cx = px + 0.5;
        let bestSq = outerSq;
        for (let i = 0; i < segs.length; i++) {
          const [ax, ay, bx, by] = segs[i];
          const dSq = pointToSegDistSq(cx, cy, ax, ay, bx, by);
          if (dSq < bestSq) bestSq = dSq;
        }
        if (bestSq >= outerSq) continue;
        const cov = clamp(0.5 + (halfW - Math.sqrt(bestSq)), 0, 1);
        if (cov > 0) this.blendPixel(px, py, color, alpha * cov);
      }
    }
  }
}

// ============================================================================
// SECTION 3: Proportional Anti-Aliased Vector Typography & Balanced Wrapping
// Coordinates: cap top = 0.0, x-height = 0.34, baseline = 1.0, descender = 1.25
// ============================================================================

interface GlyphDef {
  readonly advance: number;
  readonly strokes: readonly (readonly Point[])[];
  readonly serifs?: readonly (readonly Point[])[];
}

interface TextOptions {
  readonly size: number;
  readonly color?: RGB;
  readonly align?: 'left' | 'center' | 'right';
  readonly weight?: number; // 1.0 = regular, 1.35 = semibold, 1.65 = bold
  readonly tracking?: number; // extra em spacing between characters
  readonly serif?: boolean;
  readonly scaleX?: number; // subtle horizontal scale (default 1.0)
  readonly alpha?: number;
}

function buildSPath(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): Point[] {
  const w = x1 - x0;
  const h = y1 - y0;
  const p = (nx: number, ny: number): Point => [x0 + nx * w, y0 + ny * h];
  return joinSegments(
    sampleCubic(p(0.95, 0.16), p(0.88, 0.04), p(0.71, 0.0), p(0.50, 0.0), 8),
    sampleCubic(p(0.50, 0.0), p(0.20, 0.0), p(0.05, 0.09), p(0.05, 0.23), 8),
    sampleCubic(p(0.05, 0.23), p(0.05, 0.38), p(0.24, 0.44), p(0.50, 0.49), 8),
    sampleCubic(p(0.50, 0.49), p(0.78, 0.54), p(0.98, 0.61), p(0.98, 0.76), 8),
    sampleCubic(p(0.98, 0.76), p(0.98, 0.91), p(0.80, 1.0), p(0.50, 1.0), 8),
    sampleCubic(p(0.50, 1.0), p(0.24, 1.0), p(0.08, 0.94), p(0.02, 0.84), 8),
  );
}

function buildGlyphTable(): Record<string, GlyphDef> {
  const g: Record<string, GlyphDef> = {};

  // ---- UPPERCASE A-Z ----
  g['A'] = {
    advance: 0.72,
    strokes: [
      [[0.07, 1.0], [0.36, 0.0], [0.65, 1.0]],
      [[0.16, 0.69], [0.56, 0.69]],
    ],
    serifs: [
      [[0.01, 1.0], [0.16, 1.0]],
      [[0.56, 1.0], [0.71, 1.0]],
    ],
  };

  g['B'] = {
    advance: 0.68,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      joinSegments(
        [[0.10, 0.0], [0.35, 0.0]],
        sampleArc(0.35, 0.24, 0.22, 0.24, -90, 90, 14),
        [[0.35, 0.48], [0.10, 0.48]],
      ),
      joinSegments(
        [[0.10, 0.48], [0.37, 0.48]],
        sampleArc(0.37, 0.74, 0.24, 0.26, -90, 90, 14),
        [[0.37, 1.0], [0.10, 1.0]],
      ),
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.16, 1.0]],
    ],
  };

  g['C'] = {
    advance: 0.70,
    strokes: [sampleArc(0.39, 0.50, 0.30, 0.50, -35, -325, 20)],
    serifs: [[[0.635, 0.14], [0.635, 0.27]]],
  };

  g['D'] = {
    advance: 0.72,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      joinSegments(
        [[0.10, 0.0], [0.32, 0.0]],
        sampleArc(0.32, 0.50, 0.31, 0.50, -90, 90, 18),
        [[0.32, 1.0], [0.10, 1.0]],
      ),
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.16, 1.0]],
    ],
  };

  g['E'] = {
    advance: 0.62,
    strokes: [
      [[0.54, 0.0], [0.10, 0.0], [0.10, 1.0], [0.55, 1.0]],
      [[0.10, 0.48], [0.48, 0.48]],
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.16, 1.0]],
      [[0.54, 0.0], [0.54, 0.11]],
      [[0.55, 0.89], [0.55, 1.0]],
      [[0.48, 0.42], [0.48, 0.54]],
    ],
  };

  g['F'] = {
    advance: 0.58,
    strokes: [
      [[0.52, 0.0], [0.10, 0.0], [0.10, 1.0]],
      [[0.10, 0.49], [0.46, 0.49]],
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.18, 1.0]],
      [[0.52, 0.0], [0.52, 0.11]],
      [[0.46, 0.43], [0.46, 0.55]],
    ],
  };

  g['G'] = {
    advance: 0.76,
    strokes: [
      joinSegments(
        sampleArc(0.39, 0.50, 0.30, 0.50, -36, -356, 22),
        [[0.69, 0.53], [0.42, 0.53]],
      ),
    ],
    serifs: [
      [[0.635, 0.14], [0.635, 0.27]],
      [[0.64, 0.53], [0.74, 0.53]],
    ],
  };

  g['H'] = {
    advance: 0.72,
    strokes: [
      [[0.11, 0.0], [0.11, 1.0]],
      [[0.61, 0.0], [0.61, 1.0]],
      [[0.11, 0.48], [0.61, 0.48]],
    ],
    serifs: [
      [[0.04, 0.0], [0.18, 0.0]],
      [[0.04, 1.0], [0.18, 1.0]],
      [[0.54, 0.0], [0.68, 0.0]],
      [[0.54, 1.0], [0.68, 1.0]],
    ],
  };

  g['I'] = {
    advance: 0.30,
    strokes: [[[0.15, 0.0], [0.15, 1.0]]],
    serifs: [
      [[0.05, 0.0], [0.25, 0.0]],
      [[0.05, 1.0], [0.25, 1.0]],
    ],
  };

  g['J'] = {
    advance: 0.54,
    strokes: [
      joinSegments(
        [[0.43, 0.0], [0.43, 0.73]],
        sampleArc(0.25, 0.73, 0.18, 0.27, 0, 165, 14),
      ),
    ],
    serifs: [[[0.35, 0.0], [0.51, 0.0]]],
  };

  g['K'] = {
    advance: 0.68,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      [[0.60, 0.0], [0.10, 0.56]],
      [[0.26, 0.38], [0.62, 1.0]],
    ],
    serifs: [
      [[0.03, 0.0], [0.17, 0.0]],
      [[0.03, 1.0], [0.17, 1.0]],
      [[0.53, 0.0], [0.66, 0.0]],
      [[0.55, 1.0], [0.67, 1.0]],
    ],
  };

  g['L'] = {
    advance: 0.56,
    strokes: [[[0.10, 0.0], [0.10, 1.0], [0.52, 1.0]]],
    serifs: [
      [[0.03, 0.0], [0.17, 0.0]],
      [[0.03, 1.0], [0.17, 1.0]],
      [[0.52, 0.89], [0.52, 1.0]],
    ],
  };

  g['M'] = {
    advance: 0.86,
    strokes: [[[0.10, 1.0], [0.10, 0.0], [0.43, 0.72], [0.76, 0.0], [0.76, 1.0]]],
    serifs: [
      [[0.03, 0.0], [0.14, 0.0]],
      [[0.03, 1.0], [0.17, 1.0]],
      [[0.72, 0.0], [0.83, 0.0]],
      [[0.69, 1.0], [0.83, 1.0]],
    ],
  };

  g['N'] = {
    advance: 0.74,
    strokes: [[[0.11, 1.0], [0.11, 0.0], [0.63, 1.0], [0.63, 0.0]]],
    serifs: [
      [[0.04, 0.0], [0.15, 0.0]],
      [[0.04, 1.0], [0.18, 1.0]],
      [[0.56, 0.0], [0.70, 0.0]],
    ],
  };

  g['O'] = {
    advance: 0.76,
    strokes: [sampleArc(0.38, 0.50, 0.29, 0.50, 0, 360, 24)],
  };

  g['P'] = {
    advance: 0.64,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      joinSegments(
        [[0.10, 0.0], [0.35, 0.0]],
        sampleArc(0.35, 0.27, 0.22, 0.27, -90, 90, 14),
        [[0.35, 0.54], [0.10, 0.54]],
      ),
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.18, 1.0]],
    ],
  };

  g['Q'] = {
    advance: 0.76,
    strokes: [
      sampleArc(0.38, 0.50, 0.29, 0.50, 0, 360, 24),
      [[0.44, 0.76], [0.68, 1.05]],
    ],
  };

  g['R'] = {
    advance: 0.68,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      joinSegments(
        [[0.10, 0.0], [0.35, 0.0]],
        sampleArc(0.35, 0.26, 0.22, 0.26, -90, 90, 14),
        [[0.35, 0.52], [0.10, 0.52]],
      ),
      [[0.36, 0.52], [0.60, 1.0]],
    ],
    serifs: [
      [[0.03, 0.0], [0.16, 0.0]],
      [[0.03, 1.0], [0.18, 1.0]],
      [[0.55, 1.0], [0.66, 1.0]],
    ],
  };

  g['S'] = {
    advance: 0.64,
    strokes: [buildSPath(0.06, 0.58, 0.0, 1.0)],
    serifs: [
      [[0.56, 0.04], [0.56, 0.17]],
      [[0.08, 0.83], [0.08, 0.96]],
    ],
  };

  g['T'] = {
    advance: 0.62,
    strokes: [
      [[0.05, 0.0], [0.57, 0.0]],
      [[0.31, 0.0], [0.31, 1.0]],
    ],
    serifs: [
      [[0.05, 0.0], [0.05, 0.12]],
      [[0.57, 0.0], [0.57, 0.12]],
      [[0.22, 1.0], [0.40, 1.0]],
    ],
  };

  g['U'] = {
    advance: 0.72,
    strokes: [
      joinSegments(
        [[0.11, 0.0], [0.11, 0.69]],
        sampleArc(0.36, 0.69, 0.25, 0.31, 180, 0, 16),
        [[0.61, 0.69], [0.61, 0.0]],
      ),
    ],
    serifs: [
      [[0.04, 0.0], [0.18, 0.0]],
      [[0.54, 0.0], [0.68, 0.0]],
    ],
  };

  g['V'] = {
    advance: 0.68,
    strokes: [[[0.06, 0.0], [0.34, 1.0], [0.62, 0.0]]],
    serifs: [
      [[0.01, 0.0], [0.14, 0.0]],
      [[0.54, 0.0], [0.67, 0.0]],
    ],
  };

  g['W'] = {
    advance: 0.92,
    strokes: [[[0.05, 0.0], [0.24, 1.0], [0.46, 0.26], [0.68, 1.0], [0.87, 0.0]]],
    serifs: [
      [[0.01, 0.0], [0.13, 0.0]],
      [[0.79, 0.0], [0.91, 0.0]],
    ],
  };

  g['X'] = {
    advance: 0.66,
    strokes: [
      [[0.07, 0.0], [0.59, 1.0]],
      [[0.59, 0.0], [0.07, 1.0]],
    ],
    serifs: [
      [[0.02, 0.0], [0.15, 0.0]],
      [[0.51, 0.0], [0.64, 0.0]],
      [[0.02, 1.0], [0.15, 1.0]],
      [[0.51, 1.0], [0.64, 1.0]],
    ],
  };

  g['Y'] = {
    advance: 0.64,
    strokes: [
      [[0.06, 0.0], [0.32, 0.50], [0.58, 0.0]],
      [[0.32, 0.50], [0.32, 1.0]],
    ],
    serifs: [
      [[0.01, 0.0], [0.14, 0.0]],
      [[0.50, 0.0], [0.63, 0.0]],
      [[0.23, 1.0], [0.41, 1.0]],
    ],
  };

  g['Z'] = {
    advance: 0.64,
    strokes: [[[0.08, 0.0], [0.56, 0.0], [0.08, 1.0], [0.56, 1.0]]],
    serifs: [
      [[0.08, 0.0], [0.08, 0.12]],
      [[0.56, 0.88], [0.56, 1.0]],
    ],
  };

  // ---- LOWERCASE a-z ----
  g['a'] = {
    advance: 0.58,
    strokes: [
      joinSegments(
        sampleCubic([0.11, 0.45], [0.14, 0.36], [0.22, 0.34], [0.31, 0.34], 8),
        sampleCubic([0.31, 0.34], [0.45, 0.34], [0.50, 0.42], [0.50, 0.55], 8),
        [[0.50, 0.55], [0.50, 1.0]],
      ),
      joinSegments(
        sampleCubic([0.50, 0.64], [0.22, 0.62], [0.08, 0.69], [0.08, 0.82], 8),
        sampleCubic([0.08, 0.82], [0.08, 0.96], [0.18, 1.0], [0.30, 1.0], 8),
        sampleCubic([0.30, 1.0], [0.41, 1.0], [0.48, 0.93], [0.50, 0.84], 6),
      ),
    ],
  };

  g['b'] = {
    advance: 0.60,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      sampleArc(0.31, 0.67, 0.21, 0.33, -162, 162, 18),
    ],
  };

  g['c'] = {
    advance: 0.54,
    strokes: [sampleArc(0.31, 0.67, 0.23, 0.33, -38, -322, 16)],
  };

  g['d'] = {
    advance: 0.60,
    strokes: [
      [[0.50, 0.0], [0.50, 1.0]],
      sampleArc(0.29, 0.67, 0.21, 0.33, -18, -342, 18),
    ],
  };

  g['e'] = {
    advance: 0.58,
    strokes: [
      [[0.08, 0.65], [0.51, 0.65]],
      sampleArc(0.295, 0.67, 0.215, 0.33, -3.5, -325, 18),
    ],
  };

  g['f'] = {
    advance: 0.38,
    strokes: [
      joinSegments(
        sampleArc(0.32, 0.16, 0.13, 0.16, -70, -180, 10),
        [[0.19, 0.16], [0.19, 1.0]],
      ),
      [[0.05, 0.36], [0.35, 0.36]],
    ],
  };

  g['g'] = {
    advance: 0.60,
    strokes: [
      sampleArc(0.29, 0.67, 0.21, 0.33, 0, 360, 20),
      joinSegments(
        [[0.50, 0.34], [0.50, 0.99]],
        sampleCubic([0.50, 0.99], [0.50, 1.18], [0.40, 1.25], [0.27, 1.25], 10),
        sampleCubic([0.27, 1.25], [0.16, 1.25], [0.10, 1.20], [0.08, 1.14], 6),
      ),
    ],
  };

  g['h'] = {
    advance: 0.58,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      joinSegments(
        sampleCubic([0.10, 0.56], [0.13, 0.39], [0.23, 0.34], [0.33, 0.34], 8),
        sampleCubic([0.33, 0.34], [0.44, 0.34], [0.49, 0.43], [0.49, 0.57], 8),
        [[0.49, 0.57], [0.49, 1.0]],
      ),
    ],
  };

  g['i'] = {
    advance: 0.26,
    strokes: [
      [[0.13, 0.34], [0.13, 1.0]],
      [[0.13, 0.11], [0.13, 0.12]],
    ],
  };

  g['j'] = {
    advance: 0.30,
    strokes: [
      joinSegments(
        [[0.19, 0.34], [0.19, 1.03]],
        sampleArc(0.06, 1.03, 0.13, 0.22, 0, 125, 10),
      ),
      [[0.19, 0.11], [0.19, 0.12]],
    ],
  };

  g['k'] = {
    advance: 0.54,
    strokes: [
      [[0.10, 0.0], [0.10, 1.0]],
      [[0.48, 0.34], [0.10, 0.72]],
      [[0.23, 0.59], [0.49, 1.0]],
    ],
  };

  g['l'] = {
    advance: 0.26,
    strokes: [[[0.13, 0.0], [0.13, 1.0]]],
  };

  g['m'] = {
    advance: 0.86,
    strokes: [
      [[0.09, 0.34], [0.09, 1.0]],
      joinSegments(
        sampleCubic([0.09, 0.55], [0.12, 0.39], [0.20, 0.34], [0.28, 0.34], 7),
        sampleCubic([0.28, 0.34], [0.38, 0.34], [0.43, 0.42], [0.43, 0.56], 7),
        [[0.43, 0.56], [0.43, 1.0]],
      ),
      joinSegments(
        sampleCubic([0.43, 0.55], [0.46, 0.39], [0.54, 0.34], [0.62, 0.34], 7),
        sampleCubic([0.62, 0.34], [0.72, 0.34], [0.77, 0.42], [0.77, 0.56], 7),
        [[0.77, 0.56], [0.77, 1.0]],
      ),
    ],
  };

  g['n'] = {
    advance: 0.58,
    strokes: [
      [[0.10, 0.34], [0.10, 1.0]],
      joinSegments(
        sampleCubic([0.10, 0.56], [0.13, 0.39], [0.23, 0.34], [0.33, 0.34], 8),
        sampleCubic([0.33, 0.34], [0.44, 0.34], [0.49, 0.43], [0.49, 0.57], 8),
        [[0.49, 0.57], [0.49, 1.0]],
      ),
    ],
  };

  g['o'] = {
    advance: 0.60,
    strokes: [sampleArc(0.30, 0.67, 0.22, 0.33, 0, 360, 20)],
  };

  g['p'] = {
    advance: 0.60,
    strokes: [
      [[0.10, 0.34], [0.10, 1.25]],
      sampleArc(0.31, 0.67, 0.21, 0.33, -162, 162, 18),
    ],
  };

  g['q'] = {
    advance: 0.60,
    strokes: [
      [[0.50, 0.34], [0.50, 1.25]],
      sampleArc(0.29, 0.67, 0.21, 0.33, -18, -342, 18),
    ],
  };

  g['r'] = {
    advance: 0.38,
    strokes: [
      [[0.10, 0.34], [0.10, 1.0]],
      sampleCubic([0.10, 0.56], [0.14, 0.39], [0.23, 0.34], [0.35, 0.35], 10),
    ],
  };

  g['s'] = {
    advance: 0.52,
    strokes: [buildSPath(0.06, 0.46, 0.34, 1.0)],
  };

  g['t'] = {
    advance: 0.38,
    strokes: [
      joinSegments(
        [[0.18, 0.11], [0.18, 0.86]],
        sampleArc(0.28, 0.86, 0.10, 0.14, 180, 75, 8),
      ),
      [[0.05, 0.35], [0.34, 0.35]],
    ],
  };

  g['u'] = {
    advance: 0.58,
    strokes: [
      joinSegments(
        [[0.10, 0.34], [0.10, 0.77]],
        sampleCubic([0.10, 0.77], [0.10, 0.93], [0.17, 1.0], [0.28, 1.0], 8),
        sampleCubic([0.28, 1.0], [0.39, 1.0], [0.46, 0.92], [0.49, 0.78], 8),
      ),
      [[0.49, 0.34], [0.49, 1.0]],
    ],
  };

  g['v'] = {
    advance: 0.54,
    strokes: [[[0.06, 0.34], [0.27, 1.0], [0.48, 0.34]]],
  };

  g['w'] = {
    advance: 0.76,
    strokes: [[[0.05, 0.34], [0.20, 1.0], [0.38, 0.48], [0.56, 1.0], [0.71, 0.34]]],
  };

  g['x'] = {
    advance: 0.52,
    strokes: [
      [[0.07, 0.34], [0.45, 1.0]],
      [[0.45, 0.34], [0.07, 1.0]],
    ],
  };

  g['y'] = {
    advance: 0.54,
    strokes: [
      [[0.06, 0.34], [0.27, 0.98]],
      [[0.48, 0.34], [0.19, 1.25]],
    ],
  };

  g['z'] = {
    advance: 0.52,
    strokes: [[[0.07, 0.34], [0.45, 0.34], [0.07, 1.0], [0.45, 1.0]]],
  };

  // ---- DIGITS 0-9 ----
  g['0'] = {
    advance: 0.62,
    strokes: [sampleArc(0.31, 0.50, 0.23, 0.50, 0, 360, 22)],
  };

  g['1'] = {
    advance: 0.48,
    strokes: [
      [[0.12, 0.20], [0.29, 0.0], [0.29, 1.0]],
      [[0.12, 1.0], [0.44, 1.0]],
    ],
  };

  g['2'] = {
    advance: 0.62,
    strokes: [
      joinSegments(
        sampleCubic([0.09, 0.26], [0.11, 0.07], [0.20, 0.0], [0.32, 0.0], 8),
        sampleCubic([0.32, 0.0], [0.46, 0.0], [0.54, 0.09], [0.54, 0.24], 8),
        sampleCubic([0.54, 0.24], [0.54, 0.41], [0.39, 0.56], [0.08, 1.0], 10),
        [[0.08, 1.0], [0.56, 1.0]],
      ),
    ],
  };

  g['3'] = {
    advance: 0.62,
    strokes: [
      joinSegments(
        sampleCubic([0.10, 0.18], [0.14, 0.05], [0.22, 0.0], [0.32, 0.0], 8),
        sampleCubic([0.32, 0.0], [0.46, 0.0], [0.53, 0.09], [0.53, 0.23], 8),
        sampleCubic([0.53, 0.23], [0.53, 0.38], [0.44, 0.46], [0.27, 0.47], 8),
      ),
      joinSegments(
        sampleCubic([0.27, 0.47], [0.46, 0.48], [0.55, 0.57], [0.55, 0.73], 8),
        sampleCubic([0.55, 0.73], [0.55, 0.90], [0.45, 1.0], [0.31, 1.0], 8),
        sampleCubic([0.31, 1.0], [0.18, 1.0], [0.11, 0.94], [0.08, 0.83], 6),
      ),
    ],
  };

  g['4'] = {
    advance: 0.62,
    strokes: [
      [[0.44, 1.0], [0.44, 0.0], [0.07, 0.69], [0.56, 0.69]],
    ],
  };

  g['5'] = {
    advance: 0.62,
    strokes: [
      joinSegments(
        [[0.52, 0.0], [0.14, 0.0], [0.11, 0.45]],
        sampleCubic([0.11, 0.45], [0.18, 0.37], [0.25, 0.35], [0.34, 0.35], 7),
        sampleCubic([0.34, 0.35], [0.47, 0.35], [0.55, 0.47], [0.55, 0.67], 8),
        sampleCubic([0.55, 0.67], [0.55, 0.88], [0.45, 1.0], [0.31, 1.0], 8),
        sampleCubic([0.31, 1.0], [0.19, 1.0], [0.11, 0.94], [0.08, 0.84], 6),
      ),
    ],
  };

  g['6'] = {
    advance: 0.62,
    strokes: [
      joinSegments(
        sampleCubic([0.51, 0.14], [0.46, 0.03], [0.39, 0.0], [0.32, 0.0], 7),
        sampleCubic([0.32, 0.0], [0.15, 0.0], [0.08, 0.25], [0.08, 0.67], 10),
      ),
      sampleArc(0.32, 0.69, 0.24, 0.31, 0, 360, 20),
    ],
  };

  g['7'] = {
    advance: 0.58,
    strokes: [[[0.07, 0.0], [0.53, 0.0], [0.20, 1.0]]],
  };

  g['8'] = {
    advance: 0.62,
    strokes: [
      sampleArc(0.31, 0.235, 0.20, 0.235, 0, 360, 18),
      sampleArc(0.31, 0.735, 0.23, 0.265, 0, 360, 20),
    ],
  };

  g['9'] = {
    advance: 0.62,
    strokes: [
      sampleArc(0.30, 0.31, 0.23, 0.31, 0, 360, 20),
      joinSegments(
        sampleCubic([0.53, 0.34], [0.53, 0.76], [0.45, 1.0], [0.29, 1.0], 10),
        sampleCubic([0.29, 1.0], [0.21, 1.0], [0.14, 0.96], [0.10, 0.86], 6),
      ),
    ],
  };

  // ---- PUNCTUATION & SYMBOLS ----
  g[' '] = { advance: 0.30, strokes: [] };

  g['.'] = {
    advance: 0.26,
    strokes: [[[0.13, 0.94], [0.13, 0.96]]],
  };

  g[','] = {
    advance: 0.26,
    strokes: [sampleQuadratic([0.14, 0.93], [0.14, 1.07], [0.07, 1.15], 6)],
  };

  g[':'] = {
    advance: 0.28,
    strokes: [
      [[0.14, 0.42], [0.14, 0.44]],
      [[0.14, 0.93], [0.14, 0.95]],
    ],
  };

  g[';'] = {
    advance: 0.28,
    strokes: [
      [[0.14, 0.42], [0.14, 0.44]],
      sampleQuadratic([0.14, 0.93], [0.14, 1.07], [0.07, 1.15], 6),
    ],
  };

  g["'"] = {
    advance: 0.22,
    strokes: [[[0.11, 0.02], [0.10, 0.24]]],
  };

  g['\u2019'] = g["'"]; // curly right single quote
  g['\u2018'] = g["'"]; // curly left single quote

  g['"'] = {
    advance: 0.38,
    strokes: [
      [[0.12, 0.02], [0.11, 0.24]],
      [[0.27, 0.02], [0.26, 0.24]],
    ],
  };

  g['-'] = {
    advance: 0.38,
    strokes: [[[0.07, 0.58], [0.31, 0.58]]],
  };

  g['\u2013'] = {
    // en-dash
    advance: 0.54,
    strokes: [[[0.06, 0.56], [0.48, 0.56]]],
  };

  g['\u2014'] = {
    // em-dash
    advance: 0.84,
    strokes: [[[0.05, 0.55], [0.79, 0.55]]],
  };

  g['\u2022'] = {
    // bullet •
    advance: 0.38,
    strokes: [sampleArc(0.19, 0.54, 0.08, 0.08, 0, 360, 12), [[0.19, 0.54], [0.19, 0.54]]],
  };

  g['/'] = {
    advance: 0.42,
    strokes: [[[0.35, 0.0], [0.07, 1.05]]],
  };

  g['&'] = {
    advance: 0.72,
    strokes: [
      joinSegments(
        [[0.61, 1.0], [0.16, 0.41]],
        sampleCubic([0.16, 0.41], [0.10, 0.30], [0.11, 0.14], [0.20, 0.06], 8),
        sampleCubic([0.20, 0.06], [0.29, -0.02], [0.43, 0.04], [0.44, 0.18], 8),
        sampleCubic([0.44, 0.18], [0.45, 0.32], [0.26, 0.42], [0.14, 0.56], 8),
        sampleCubic([0.14, 0.56], [0.05, 0.67], [0.06, 0.87], [0.18, 0.96], 8),
        sampleCubic([0.18, 0.96], [0.33, 1.06], [0.51, 0.93], [0.62, 0.54], 10),
      ),
    ],
  };

  g['\u20AC'] = {
    // € Euro
    advance: 0.72,
    strokes: [
      sampleArc(0.44, 0.50, 0.27, 0.49, -40, -320, 20),
      [[0.05, 0.38], [0.52, 0.38]],
      [[0.05, 0.62], [0.52, 0.62]],
    ],
  };

  g['%'] = {
    advance: 0.86,
    strokes: [
      [[0.68, 0.02], [0.18, 0.98]],
      sampleArc(0.22, 0.22, 0.145, 0.19, 0, 360, 14),
      sampleArc(0.64, 0.78, 0.145, 0.19, 0, 360, 14),
    ],
  };

  g['$'] = {
    advance: 0.64,
    strokes: [
      buildSPath(0.07, 0.57, 0.09, 0.91),
      [[0.32, -0.04], [0.32, 1.06]],
    ],
  };

  g['\u00A5'] = {
    // ¥ Yen
    advance: 0.66,
    strokes: [
      [[0.08, 0.0], [0.33, 0.48], [0.58, 0.0]],
      [[0.33, 0.48], [0.33, 1.0]],
      [[0.12, 0.58], [0.54, 0.58]],
      [[0.12, 0.76], [0.54, 0.76]],
    ],
  };

  g['!'] = {
    advance: 0.30,
    strokes: [
      [[0.15, 0.0], [0.15, 0.71]],
      [[0.15, 0.93], [0.15, 0.95]],
    ],
  };

  g['?'] = {
    advance: 0.56,
    strokes: [
      joinSegments(
        sampleCubic([0.10, 0.22], [0.12, 0.06], [0.20, 0.0], [0.30, 0.0], 8),
        sampleCubic([0.30, 0.0], [0.43, 0.0], [0.50, 0.09], [0.50, 0.22], 8),
        sampleCubic([0.50, 0.22], [0.50, 0.38], [0.28, 0.46], [0.28, 0.66], 8),
        [[0.28, 0.66], [0.28, 0.73]],
      ),
      [[0.28, 0.93], [0.28, 0.95]],
    ],
  };

  g['('] = {
    advance: 0.34,
    strokes: [sampleCubic([0.27, -0.04], [0.09, 0.22], [0.09, 0.82], [0.27, 1.08], 14)],
  };

  g[')'] = {
    advance: 0.34,
    strokes: [sampleCubic([0.07, -0.04], [0.25, 0.22], [0.25, 0.82], [0.07, 1.08], 14)],
  };

  g['*'] = {
    advance: 0.44,
    strokes: [
      [[0.22, 0.04], [0.22, 0.42]],
      [[0.06, 0.14], [0.38, 0.32]],
      [[0.38, 0.14], [0.06, 0.32]],
    ],
  };

  g['+'] = {
    advance: 0.56,
    strokes: [
      [[0.28, 0.24], [0.28, 0.78]],
      [[0.06, 0.51], [0.50, 0.51]],
    ],
  };

  return g;
}

const GLYPHS: Record<string, GlyphDef> = buildGlyphTable();

const KERNING: Record<string, number> = {
  AV: -0.07, VA: -0.07, AW: -0.06, WA: -0.06, AT: -0.06, TA: -0.06,
  AY: -0.07, YA: -0.07, FA: -0.06, LT: -0.06, LV: -0.06, LW: -0.05,
  LY: -0.07, PA: -0.06, KY: -0.05, TY: -0.05, RY: -0.04, RT: -0.03,
  To: -0.06, Tr: -0.04, Tu: -0.05, Ty: -0.05, Ta: -0.06, Te: -0.05,
  We: -0.04, Wo: -0.04, Wa: -0.05, Yo: -0.06, Ya: -0.06, Ye: -0.05,
  Va: -0.06, Ve: -0.05, Vo: -0.05, '11': -0.05,
  'F.': -0.07, 'P.': -0.07, 'T.': -0.06, 'V.': -0.07, 'W.': -0.06, 'Y.': -0.07,
  'r.': -0.05, 'r,': -0.05, 'v.': -0.05, 'w.': -0.05, 'y.': -0.05,
  'L\'': -0.05, 'Y\'': -0.05,
};

function getGlyph(ch: string): GlyphDef {
  return GLYPHS[ch] ?? GLYPHS['?'];
}

function measureText(text: string, opts: TextOptions): number {
  const size = opts.size;
  const tracking = opts.tracking ?? 0.03;
  const scaleX = opts.scaleX ?? 1.0;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const glyph = getGlyph(ch);
    width += glyph.advance;
    if (i + 1 < text.length) {
      const pair = ch + text[i + 1];
      width += tracking + (KERNING[pair] ?? 0);
    }
  }
  return width * size * scaleX;
}

function drawText(
  canvas: Canvas,
  text: string,
  x: number,
  y: number,
  opts: TextOptions,
): number {
  const size = opts.size;
  const color = opts.color ?? hex('#13191F');
  const align = opts.align ?? 'left';
  const weight = opts.weight ?? 1.0;
  const tracking = opts.tracking ?? 0.03;
  const serif = opts.serif ?? false;
  const scaleX = opts.scaleX ?? 1.0;
  const alpha = opts.alpha ?? 1.0;

  const totalWidth = measureText(text, opts);
  let cursorX = x;
  if (align === 'center') cursorX = x - totalWidth * 0.5;
  else if (align === 'right') cursorX = x - totalWidth;

  const baseStroke = Math.max(0.82, size * 0.088 * weight);
  const serifStroke = Math.max(0.75, baseStroke * 0.72);
  const sx = size * scaleX;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const glyph = getGlyph(ch);

    if (glyph.strokes.length > 0) {
      const scaledPaths: Point[][] = [];
      for (const stroke of glyph.strokes) {
        const pts: Point[] = [];
        for (let k = 0; k < stroke.length; k++) {
          pts.push([cursorX + stroke[k][0] * sx, y + stroke[k][1] * size]);
        }
        scaledPaths.push(pts);
      }
      canvas.strokePaths(scaledPaths, baseStroke, color, alpha);

      if (serif && glyph.serifs && glyph.serifs.length > 0) {
        const serifPaths: Point[][] = [];
        for (const s of glyph.serifs) {
          const pts: Point[] = [];
          for (let k = 0; k < s.length; k++) {
            pts.push([cursorX + s[k][0] * sx, y + s[k][1] * size]);
          }
          serifPaths.push(pts);
        }
        canvas.strokePaths(serifPaths, serifStroke, color, alpha);
      }
    }

    cursorX += glyph.advance * sx;
    if (i + 1 < text.length) {
      const pair = ch + text[i + 1];
      cursorX += (tracking + (KERNING[pair] ?? 0)) * sx;
    }
  }

  return totalWidth;
}

function wrapTextBalanced(
  text: string,
  maxWidth: number,
  opts: TextOptions,
  maxLines?: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const n = words.length;
  if (n === 0) return [];
  if (n === 1) return [words[0]];

  // If entire string already fits on 1 line, return it directly
  const fullLine = words.join(' ');
  if (measureText(fullLine, opts) <= maxWidth) {
    return [fullLine];
  }

  // Precompute exact line width for words[i..j]
  const lineWidth = (i: number, j: number): number =>
    measureText(words.slice(i, j + 1).join(' '), opts);

  // DP: dp[i] = min cost to wrap words[i..n-1]
  // When maxLines is set, track [lineCount][startIndex]
  const limit = maxLines ?? n;
  const INF = 1e18;
  const dp: number[][] = Array.from({ length: limit + 1 }, () =>
    new Array<number>(n + 1).fill(INF),
  );
  const nextIdx: number[][] = Array.from({ length: limit + 1 }, () =>
    new Array<number>(n + 1).fill(n),
  );

  for (let l = 0; l <= limit; l++) dp[l][n] = 0;

  for (let l = 1; l <= limit; l++) {
    for (let i = n - 1; i >= 0; i--) {
      for (let j = i; j < n; j++) {
        const w = lineWidth(i, j);
        const isLastLine = j === n - 1;
        // If single word exceeds maxWidth, still allow it so DP always finds a solution
        if (w > maxWidth && j > i) break;

        const slack = Math.max(0, maxWidth - w);
        const overflow = Math.max(0, w - maxWidth);
        let cost = slack * slack + overflow * overflow * 400;

        // Avoid single-word orphan on final line when we have 3+ words total and multiple lines
        if (isLastLine && i === j && i > 0 && n >= 3) {
          cost += 1e7;
        }
        // Slight preference for fewer lines if slack is comparable, while keeping balance strong
        const subCost = dp[l - 1][j + 1];
        if (subCost >= INF * 0.5) continue;
        const total = cost + subCost;
        if (total < dp[l][i]) {
          dp[l][i] = total;
          nextIdx[l][i] = j + 1;
        }
      }
    }
  }

  // Pick best line count <= limit that fits without overflow (smallest line count with finite cost, preferring balanced)
  let bestLines = 1;
  let bestScore = INF;
  for (let l = 1; l <= limit; l++) {
    if (dp[l][0] < bestScore) {
      bestScore = dp[l][0];
      bestLines = l;
    }
  }

  // Fallback greedy wrap if DP couldn't fit within maxLines
  if (bestScore >= INF * 0.5) {
    const out: string[] = [];
    let cur = words[0];
    for (let i = 1; i < n; i++) {
      const cand = cur + ' ' + words[i];
      if (measureText(cand, opts) <= maxWidth) {
        cur = cand;
      } else {
        out.push(cur);
        cur = words[i];
      }
    }
    out.push(cur);
    return out;
  }

  const lines: string[] = [];
  let idx = 0;
  let rem = bestLines;
  while (idx < n && rem > 0) {
    const nxt = nextIdx[rem][idx];
    lines.push(words.slice(idx, nxt).join(' '));
    idx = nxt;
    rem--;
  }
  return lines;
}

// ============================================================================
// SECTION 4: Palette, Simplified Equirectangular World Map & 13 Drawn Scenes
// ============================================================================

const PAL = {
  paper: hex('#F7F4EC'),
  paperAlt: hex('#EFEBE0'),
  white: hex('#FFFFFF'),
  ink: hex('#13191F'),
  inkMuted: hex('#3F4A54'),
  inkLight: hex('#616D78'),
  teal: hex('#0C4A60'),
  tealMid: hex('#1D6B85'),
  tealSoft: hex('#DCEAF0'),
  tealTint: hex('#EEF5F8'),
  rule: hex('#D4CEC0'),
  ruleDark: hex('#A9A192'),
  crimson: hex('#B83227'),
  crimsonBright: hex('#D9483B'),
  amber: hex('#E2872C'),
  gold: hex('#F2C249'),
  green: hex('#1D6E42'),
  greenBright: hex('#2C945B'),
  navy: hex('#0D2234'),
  navyLight: hex('#1C3C56'),
  steel: hex('#6C7B87'),
  silver: hex('#C9D2D9'),
  euBlue: hex('#0B3D91'),
  euGold: hex('#F5C831'),
};

function starPolygon(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points = 5,
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

// ---- Simplified Equirectangular World Map (9 numbered regions) ----

interface RegionMarker {
  readonly num: number;
  readonly label: string;
  readonly lon: number;
  readonly lat: number;
}

const REGION_MARKERS: readonly RegionMarker[] = [
  { num: 1, label: 'N. AMERICA', lon: -98, lat: 41 },
  { num: 2, label: 'LATIN AMERICA', lon: -61, lat: -15 },
  { num: 3, label: 'EUROPE', lon: 14, lat: 52 },
  { num: 4, label: 'MIDDLE EAST', lon: 46, lat: 27 },
  { num: 5, label: 'AFRICA', lon: 20, lat: 0 },
  { num: 6, label: 'SOUTH ASIA', lon: 78, lat: 21 },
  { num: 7, label: 'EAST ASIA', lon: 122, lat: 37 },
  { num: 8, label: 'S.E. ASIA', lon: 110, lat: 3 },
  { num: 9, label: 'GLOBAL', lon: -34, lat: 15 },
];

const WORLD_CONTINENTS: readonly (readonly Point[])[] = [
  // North America
  [
    [-165, 65], [-145, 70], [-120, 70], [-95, 68], [-80, 62], [-64, 52],
    [-55, 48], [-68, 44], [-75, 36], [-81, 25], [-88, 30], [-97, 26],
    [-97, 19], [-88, 15], [-82, 9], [-85, 11], [-94, 16], [-105, 20],
    [-112, 29], [-118, 33], [-124, 42], [-125, 50], [-136, 58], [-152, 60],
  ],
  // Greenland
  [[-52, 60], [-42, 60], [-22, 70], [-25, 74], [-46, 74], [-58, 68]],
  // South America
  [
    [-80, 9], [-72, 12], [-60, 8], [-50, 1], [-35, -6], [-39, -15],
    [-42, -23], [-54, -34], [-65, -42], [-68, -54], [-74, -50], [-72, -32],
    [-71, -18], [-81, -5],
  ],
  // Europe (western/central/nordic)
  [
    [-9, 37], [-9, 43], [-1, 44], [-4, 48], [4, 52], [9, 55], [6, 60],
    [16, 69], [30, 70], [42, 66], [42, 46], [30, 46], [26, 40], [20, 39],
    [15, 42], [10, 44], [3, 42], [-5, 36],
  ],
  // UK & Ireland
  [[-6, 50], [1, 51], [-1, 58], [-6, 57]],
  // Africa
  [
    [-17, 15], [-12, 28], [-5, 35], [10, 37], [25, 32], [33, 31],
    [43, 12], [51, 11], [41, -3], [40, -15], [33, -26], [20, -35],
    [14, -22], [11, -6], [8, 4], [-5, 5], [-15, 10],
  ],
  // Madagascar
  [[44, -25], [47, -25], [50, -13], [46, -15]],
  // Eurasia / Asia main landmass
  [
    [27, 40], [42, 46], [42, 66], [70, 72], [110, 73], [150, 70],
    [172, 65], [160, 56], [142, 54], [135, 44], [128, 35], [122, 31],
    [118, 24], [108, 20], [109, 12], [103, 2], [99, 8], [96, 16],
    [89, 22], [80, 10], [77, 8], [72, 20], [66, 25], [58, 25],
    [55, 22], [44, 13], [35, 28], [35, 36],
  ],
  // Japan
  [[130, 31], [136, 34], [141, 38], [144, 44], [140, 43], [136, 37], [131, 34]],
  // Sumatra & Java / Borneo / Philippines (simplified SE Asia islands)
  [[96, 5], [105, -6], [114, -8], [106, -4], [99, 2]],
  [[109, 1], [118, 5], [117, -3], [110, -3]],
  [[120, 18], [126, 8], [123, 7], [120, 14]],
  // Australia
  [
    [114, -22], [128, -14], [142, -11], [153, -26], [148, -38],
    [136, -35], [122, -34], [115, -34],
  ],
  // New Zealand
  [[167, -46], [174, -41], [177, -36], [173, -38], [169, -44]],
];

function drawMapPanel(canvas: Canvas, x: number, y: number, w: number, h: number): void {
  canvas.fillRect(x, y, w, h, PAL.white);
  canvas.strokeRect(x, y, w, h, 1, PAL.rule);
  canvas.fillRect(x, y, 3, h, PAL.teal);

  // Left info column inside panel
  const infoX = x + 10;
  drawText(canvas, 'GLOBAL COVERAGE', infoX, y + 8, {
    size: 8.5,
    weight: 1.55,
    color: PAL.teal,
  });
  drawText(canvas, '9 REGIONS  \u2022  36 STORIES', infoX, y + 20, {
    size: 7.8,
    weight: 1.2,
    color: PAL.ink,
  });
  // Mini legend inside left column
  canvas.fillCircle(infoX + 4, y + 36, 3.6, PAL.teal);
  drawText(canvas, 'Regional cluster (1\u20138)', infoX + 11, y + 32.5, {
    size: 7.4,
    color: PAL.inkMuted,
  });
  canvas.fillCircle(infoX + 4, y + 48, 3.6, PAL.crimson);
  drawText(canvas, 'Global event (9)', infoX + 11, y + 44.5, {
    size: 7.4,
    color: PAL.inkMuted,
  });

  // Equirectangular map viewport
  const mapX = x + 144;
  const mapY = y + 5;
  const mapW = 282;
  const mapH = 60;
  const lonMin = -168;
  const lonMax = 178;
  const latMin = -55;
  const latMax = 75;

  const proj = (lon: number, lat: number): Point => [
    mapX + ((lon - lonMin) / (lonMax - lonMin)) * mapW,
    mapY + ((latMax - lat) / (latMax - latMin)) * mapH,
  ];

  canvas.withClip(mapX, mapY, mapW, mapH, () => {
    canvas.fillRect(mapX, mapY, mapW, mapH, PAL.tealSoft);
    // Faint equirectangular graticule
    const eqY = proj(0, 0)[1];
    canvas.drawSegment(mapX, eqY, mapX + mapW, eqY, 0.7, hex('#B9D2DC'), 0.8);
    for (const lat of [-30, 30, 60]) {
      const gy = proj(0, lat)[1];
      canvas.drawSegment(mapX, gy, mapX + mapW, gy, 0.5, hex('#C8DCE4'), 0.65);
    }
    for (const lon of [-120, -60, 0, 60, 120]) {
      const gx = proj(lon, 0)[0];
      canvas.drawSegment(gx, mapY, gx, mapY + mapH, 0.5, hex('#C8DCE4'), 0.65);
    }

    // Continents
    const landFill = hex('#95AEA6');
    for (const poly of WORLD_CONTINENTS) {
      const pts = poly.map(([lon, lat]) => proj(lon, lat));
      canvas.fillPolygon(pts, landFill);
    }

    // 9 numbered markers
    for (const m of REGION_MARKERS) {
      const [mx, my] = proj(m.lon, m.lat);
      const badgeColor = m.num === 9 ? PAL.crimson : PAL.teal;
      canvas.fillCircle(mx, my, 5.6, PAL.white, 0.95);
      canvas.fillCircle(mx, my, 4.7, badgeColor);
      drawText(canvas, String(m.num), mx, my - 3.3, {
        size: 6.8,
        weight: 1.55,
        color: PAL.white,
        align: 'center',
      });
    }
  });
  canvas.strokeRect(mapX, mapY, mapW, mapH, 0.9, hex('#AEC5CE'));

  // Right story-count summary inside panel
  const statX = x + 436;
  drawText(canvas, 'STORIES BY REGION', statX, y + 8, {
    size: 8.2,
    weight: 1.55,
    color: PAL.teal,
  });
  const col1 = [
    'N. America: 8',
    'Europe / Ukr.: 6',
    'Mid. East / Gulf: 6',
    'Africa: 4',
  ];
  const col2 = [
    'East Asia: 4',
    'S.E. Asia: 3',
    'Latin America: 3',
    'S. Asia: 1  Global: 1',
  ];
  for (let i = 0; i < 4; i++) {
    const ry = y + 20 + i * 11;
    drawText(canvas, col1[i], statX, ry, { size: 7.6, color: PAL.inkMuted });
    drawText(canvas, col2[i], statX + 86, ry, { size: 7.6, color: PAL.inkMuted });
  }

  // Bottom full-width numbered region key below the map (single clean row, zero collisions)
  const keyY = y + 70;
  canvas.drawSegment(x + 8, y + 67.5, x + w - 8, y + 67.5, 0.7, PAL.rule);
  const labelOpts: TextOptions = { size: 7.4, weight: 1.35, color: PAL.ink, tracking: 0.015 };
  const itemWidths = REGION_MARKERS.map((m) => 11.5 + measureText(m.label, labelOpts));
  const sumW = itemWidths.reduce((a, b) => a + b, 0);
  const availW = w - 20;
  const gap = Math.max(4, (availW - sumW) / (REGION_MARKERS.length - 1));
  let curX = x + 10;
  for (let i = 0; i < REGION_MARKERS.length; i++) {
    const m = REGION_MARKERS[i];
    const badgeColor = m.num === 9 ? PAL.crimson : PAL.teal;
    canvas.fillCircle(curX + 4.2, keyY + 3.8, 4.2, badgeColor);
    drawText(canvas, String(m.num), curX + 4.2, keyY + 0.9, {
      size: 6.0,
      weight: 1.5,
      color: PAL.white,
      align: 'center',
    });
    drawText(canvas, m.label, curX + 10.5, keyY + 0.4, labelOpts);
    curX += itemWidths[i] + gap;
  }
}

// ---- 1. Lead Scene (250x136): Stormy NYC Macy's 100th Thanksgiving Parade ----

function drawLeadScene(canvas: Canvas, x: number, y: number, w: number, h: number): void {
  canvas.withClip(x, y, w, h, () => {
    const horizonY = y + 86;

    // 1. Daytime stormy nor'easter NYC sky
    canvas.fillLinearGradientV(x, y, w, horizonY - y + 4, hex('#37546D'), hex('#92AEBF'));

    // Billowing overcast storm cloud banks across upper sky
    const darkCloud = hex('#2C4357');
    const midCloud = hex('#4B687F');
    const lightCloud = hex('#B2C8D6');
    canvas.fillEllipse(x + 36, y + 12, 42, 14, darkCloud, 0.62);
    canvas.fillEllipse(x + 92, y + 8, 48, 15, darkCloud, 0.56);
    canvas.fillEllipse(x + 158, y + 11, 52, 16, darkCloud, 0.58);
    canvas.fillEllipse(x + 220, y + 9, 44, 15, darkCloud, 0.62);
    canvas.fillEllipse(x + 66, y + 20, 44, 11, midCloud, 0.52);
    canvas.fillEllipse(x + 132, y + 22, 50, 12, midCloud, 0.45);
    canvas.fillEllipse(x + 194, y + 19, 42, 11, midCloud, 0.5);
    canvas.fillEllipse(x + 124, y + 32, 66, 10, lightCloud, 0.36);

    // 2. Distant Midtown Manhattan skyline (atmospheric slate silhouette + Empire State spire)
    const farBld = hex('#556F83');
    const farBldDark = hex('#465E72');
    canvas.fillRect(x + 56, y + 44, 14, 44, farBld);
    canvas.fillRect(x + 72, y + 52, 16, 36, farBldDark);
    canvas.fillRect(x + 90, y + 48, 15, 40, farBld);
    canvas.fillRect(x + 107, y + 56, 14, 32, farBldDark);
    canvas.fillRect(x + 123, y + 51, 14, 37, farBld);
    // Empire State Building positioned in the open sky gap between balloons
    canvas.fillRect(x + 139, y + 54, 16, 34, farBldDark);
    canvas.fillRect(x + 142, y + 43, 10, 13, farBldDark);
    canvas.fillRect(x + 144.5, y + 36, 5, 8, farBldDark);
    canvas.drawSegment(x + 147, y + 25, x + 147, y + 37, 1.4, farBldDark);
    // Right distant towers
    canvas.fillRect(x + 157, y + 49, 14, 39, farBld);
    canvas.fillRect(x + 173, y + 45, 16, 43, farBldDark);

    // 3. Foreground & midground NYC avenue skyscraper canyon (left & right walls)
    const bldFront = hex('#253645');
    const bldMid = hex('#374B5C');
    const bldBack = hex('#465C6E');
    const winWarm = hex('#F6DE92');
    const winCool = hex('#88A8BC');

    // Left skyscrapers
    canvas.fillRect(x, y, 25, 104, bldFront);
    canvas.fillRect(x + 25, y + 14, 21, 82, bldMid);
    canvas.fillRect(x + 46, y + 32, 15, 58, bldBack);
    // Cornice lines on left buildings
    canvas.fillRect(x, y + 24, 25, 2, hex('#3F5466'));
    canvas.fillRect(x + 25, y + 14, 21, 2.5, hex('#587084'));
    canvas.fillRect(x + 25, y + 46, 21, 1.5, hex('#4D6376'));
    // Left building window columns
    for (let wy = 28; wy <= 78; wy += 9) {
      canvas.fillRect(x + 4, y + wy, 4, 5, (wy % 18 === 10) ? winWarm : winCool, 0.85);
      canvas.fillRect(x + 11, y + wy, 4, 5, (wy % 18 === 1) ? winWarm : winCool, 0.85);
      canvas.fillRect(x + 18, y + wy, 4, 5, (wy % 27 === 10) ? winWarm : winCool, 0.85);
    }
    for (let wy = 22; wy <= 70; wy += 9) {
      canvas.fillRect(x + 29, y + wy, 3.6, 4.8, (wy % 18 === 4) ? winWarm : winCool, 0.82);
      canvas.fillRect(x + 35.5, y + wy, 3.6, 4.8, (wy % 18 === 13) ? winWarm : winCool, 0.82);
      canvas.fillRect(x + 41.5, y + wy, 3.0, 4.8, winCool, 0.7);
    }
    // Red Macy's-style awning on left storefront
    canvas.fillPolygon(
      [[x + 24, y + 78], [x + 47, y + 78], [x + 51, y + 84], [x + 24, y + 85]],
      PAL.crimson,
    );
    canvas.drawSegment(x + 24, y + 84.5, x + 51, y + 84, 1.2, PAL.gold);

    // Right skyscrapers
    canvas.fillRect(x + 225, y, 25, 104, bldFront);
    canvas.fillRect(x + 204, y + 16, 21, 80, bldMid);
    canvas.fillRect(x + 189, y + 34, 15, 56, bldBack);
    // Cornices on right buildings
    canvas.fillRect(x + 225, y + 26, 25, 2, hex('#3F5466'));
    canvas.fillRect(x + 204, y + 16, 21, 2.5, hex('#587084'));
    canvas.fillRect(x + 204, y + 48, 21, 1.5, hex('#4D6376'));
    // Right building window columns
    for (let wy = 30; wy <= 80; wy += 9) {
      canvas.fillRect(x + 228, y + wy, 4, 5, (wy % 18 === 12) ? winWarm : winCool, 0.85);
      canvas.fillRect(x + 235, y + wy, 4, 5, (wy % 18 === 3) ? winWarm : winCool, 0.85);
      canvas.fillRect(x + 242, y + wy, 4, 5, (wy % 27 === 12) ? winWarm : winCool, 0.85);
    }
    for (let wy = 24; wy <= 72; wy += 9) {
      canvas.fillRect(x + 207, y + wy, 3.4, 4.8, (wy % 18 === 6) ? winWarm : winCool, 0.82);
      canvas.fillRect(x + 213, y + wy, 3.6, 4.8, (wy % 18 === 15) ? winWarm : winCool, 0.82);
      canvas.fillRect(x + 219, y + wy, 3.0, 4.8, winCool, 0.72);
    }
    // Right storefront awning
    canvas.fillPolygon(
      [[x + 203, y + 78], [x + 226, y + 78], [x + 226, y + 85], [x + 199, y + 84]],
      PAL.teal,
    );
    canvas.drawSegment(x + 199, y + 84, x + 226, y + 84.5, 1.2, PAL.gold);

    // Avenue lamp / banner posts
    canvas.drawSegment(x + 45, y + 18, x + 45, y + 92, 1.8, hex('#1C2833'));
    canvas.drawSegment(x + 205, y + 18, x + 205, y + 92, 1.8, hex('#1C2833'));
    canvas.fillCircle(x + 45, y + 22, 2.5, hex('#FFF2B2'));
    canvas.fillCircle(x + 205, y + 22, 2.5, hex('#FFF2B2'));

    // 4. Wide perspective NYC parade avenue, sidewalks & barricades
    // Wet asphalt roadway
    const roadPoly: Point[] = [
      [x + 68, horizonY],
      [x + 182, horizonY],
      [x + 226, y + h],
      [x + 24, y + h],
    ];
    canvas.fillPolygon(roadPoly, hex('#323D48'));
    // Slightly darker foreground wet asphalt band
    const roadFore: Point[] = [
      [x + 44, y + 112],
      [x + 206, y + 112],
      [x + 226, y + h],
      [x + 24, y + h],
    ];
    canvas.fillPolygon(roadFore, hex('#28323C'), 0.65);
    // Faint storm-wet sheen streaks on avenue
    canvas.drawSegment(x + 62, y + 106, x + 112, y + 106, 1.0, hex('#6B869B'), 0.28);
    canvas.drawSegment(x + 132, y + 118, x + 194, y + 118, 1.1, hex('#6B869B'), 0.25);
    // Perspective yellow street dashes
    canvas.drawSegment(x + 125, y + 88, x + 125, y + 93, 1.3, PAL.gold, 0.72);
    canvas.drawSegment(x + 125, y + 98, x + 125, y + 105, 1.6, PAL.gold, 0.72);
    canvas.drawSegment(x + 125, y + 112, x + 125, y + 122, 1.9, PAL.gold, 0.65);

    // Sidewalks left & right
    canvas.fillPolygon(
      [[x, horizonY], [x + 68, horizonY], [x + 24, y + h], [x, y + h]],
      hex('#9EAAB3'),
    );
    canvas.fillPolygon(
      [[x + 182, horizonY], [x + w, horizonY], [x + w, y + h], [x + 226, y + h]],
      hex('#9EAAB3'),
    );
    // Bright curb lines
    canvas.drawSegment(x + 68, horizonY, x + 24, y + h, 1.5, hex('#DDE5EB'));
    canvas.drawSegment(x + 182, horizonY, x + 226, y + h, 1.5, hex('#DDE5EB'));

    // Parade barricades along curbs
    canvas.drawSegment(x + 65, y + 89, x + 27, y + 132, 1.8, PAL.tealMid);
    canvas.drawSegment(x + 185, y + 89, x + 223, y + 132, 1.8, PAL.tealMid);

    // 5. Overhead "100TH" Centennial Parade Banner strung across the NYC avenue
    canvas.drawSegment(x + 45, y + 20, x + 80, y + 18, 1.1, hex('#1B2631'));
    canvas.drawSegment(x + 45, y + 27, x + 80, y + 30, 0.9, hex('#1B2631'));
    canvas.drawSegment(x + 205, y + 20, x + 170, y + 18, 1.1, hex('#1B2631'));
    canvas.drawSegment(x + 205, y + 27, x + 170, y + 30, 0.9, hex('#1B2631'));
    // Banner shadow + crimson body + gold trim + flanking stars
    canvas.fillRoundedRect(x + 77, y + 15, 96, 19, 2.5, hex('#6B1712'), 0.6);
    canvas.fillRoundedRect(x + 76, y + 14, 96, 18.5, 2.5, PAL.crimson);
    canvas.strokeRoundedRect(x + 76, y + 14, 96, 18.5, 2.5, 1.4, PAL.gold);
    canvas.fillPolygon(starPolygon(x + 88, y + 23.2, 4.8, 2.1, 5), PAL.gold);
    canvas.fillPolygon(starPolygon(x + 160, y + 23.2, 4.8, 2.1, 5), PAL.gold);
    drawText(canvas, '100TH', x + 124, y + 17.8, {
      size: 11.4,
      weight: 1.75,
      color: PAL.white,
      align: 'center',
      tracking: 0.04,
    });

    // 6. Crowds lining both sidewalks (coats, hats & storm umbrellas)
    const coatColors: readonly RGB[] = [
      PAL.crimson, PAL.teal, PAL.gold, hex('#2B4B75'), hex('#C9652B'), hex('#4C7A52'), hex('#3A4550'),
    ];
    // Left crowd
    const leftCrowd: readonly [number, number, number, number][] = [
      [57, 89, 2.0, 0], [50, 92, 2.2, 1], [42, 96, 2.4, 2], [35, 100, 2.6, 3],
      [27, 105, 2.9, 4], [20, 111, 3.1, 0], [12, 118, 3.4, 5], [5, 125, 3.6, 1],
      [44, 90, 2.0, 6], [30, 96, 2.3, 1], [17, 103, 2.7, 2], [8, 110, 3.0, 3],
    ];
    for (const [cx, cy, r, ci] of leftCrowd) {
      canvas.fillRoundedRect(x + cx - r * 1.1, y + cy + r * 0.6, r * 2.2, r * 3.2, 1.5, coatColors[ci]);
      canvas.fillCircle(x + cx, y + cy, r, hex('#F1D2B6'));
      canvas.fillPolygon(sampleArc(x + cx, y + cy - r * 0.1, r * 1.05, r * 0.9, 180, 360, 10), coatColors[(ci + 2) % coatColors.length]);
    }
    // Right crowd
    const rightCrowd: readonly [number, number, number, number][] = [
      [193, 89, 2.0, 2], [200, 92, 2.2, 0], [208, 96, 2.4, 1], [215, 100, 2.6, 5],
      [223, 105, 2.9, 3], [230, 111, 3.1, 4], [238, 118, 3.4, 0], [244, 125, 3.6, 2],
      [206, 90, 2.0, 3], [220, 96, 2.3, 6], [233, 103, 2.7, 1], [242, 110, 3.0, 0],
    ];
    for (const [cx, cy, r, ci] of rightCrowd) {
      canvas.fillRoundedRect(x + cx - r * 1.1, y + cy + r * 0.6, r * 2.2, r * 3.2, 1.5, coatColors[ci]);
      canvas.fillCircle(x + cx, y + cy, r, hex('#E8C3A4'));
      canvas.fillPolygon(sampleArc(x + cx, y + cy - r * 0.1, r * 1.05, r * 0.9, 180, 360, 10), coatColors[(ci + 3) % coatColors.length]);
    }
    // Storm umbrellas in crowd (tilted slightly into the wind)
    const drawUmbrella = (ux: number, uy: number, r: number, col: RGB) => {
      canvas.drawSegment(ux, uy, ux - 1.5, uy + r * 1.4, 1.0, hex('#1B242C'));
      const dome = sampleArc(ux, uy + 1, r, r * 0.62, 185, 355, 14);
      canvas.fillPolygon(dome, col);
      canvas.strokePolyline(dome, 0.8, hex('#19222B'), 0.7, true);
    };
    drawUmbrella(x + 16, y + 104, 8.5, PAL.crimson);
    drawUmbrella(x + 36, y + 93, 6.5, PAL.gold);
    drawUmbrella(x + 234, y + 106, 8.5, PAL.teal);
    drawUmbrella(x + 214, y + 94, 6.5, PAL.crimsonBright);

    // 7. Secondary Giant Character Balloon (Mid-Right, Golden-Yellow Mascot w/ Blue Cape blowing right in wind)
    // Tether ropes leaning consistently up-and-right as handlers pull against left-to-right gusts
    const b2Ropes: readonly [number, number, number, number][] = [
      [152, 91, 163, 66],
      [165, 92, 175, 70],
      [178, 92, 187, 70],
      [190, 91, 198, 66],
    ];
    for (const [x0, y0, x1, y1] of b2Ropes) {
      canvas.drawSegment(x + x0, y + y0, x + x1, y + y1, 0.95, hex('#EBF3F8'), 0.9);
    }
    // Handlers for secondary balloon
    for (const [hx, hy] of [[152, 90], [165, 91], [178, 91], [190, 90]]) {
      canvas.fillRoundedRect(x + hx - 2.2, y + hy, 4.4, 6.5, 1.2, PAL.teal);
      canvas.fillCircle(x + hx, y + hy - 1.8, 1.9, hex('#F2D2B4'));
    }
    // Royal-blue cape streaming rightward in the wind behind yellow mascot
    const cape: Point[] = [
      [x + 180, y + 52], [x + 206, y + 49], [x + 209, y + 60], [x + 185, y + 63],
    ];
    canvas.fillPolygon(cape, hex('#1D6FA5'));
    canvas.strokePolyline(cape, 0.9, hex('#133E5E'), 0.85, true);
    // Secondary yellow character balloon body, limbs & cheerful head (facing left-front as cape streams right)
    const b2Yellow = hex('#F4C438');
    const b2Shade = hex('#CE921C');
    const b2Outline = hex('#593D0B');
    // Limbs
    canvas.fillEllipse(x + 193, y + 68, 6.5, 4.2, b2Shade);
    canvas.fillEllipse(x + 170, y + 69, 6.5, 4.0, b2Yellow);
    // Plump torso
    canvas.fillEllipse(x + 182, y + 62, 16.5, 11.2, b2Yellow);
    canvas.fillEllipse(x + 183, y + 67, 13.5, 5.2, b2Shade, 0.55);
    canvas.fillEllipse(x + 184, y + 56, 7.5, 3.2, hex('#FFF2B8'), 0.78);
    // Head + ears + face (facing left-front toward center)
    canvas.fillCircle(x + 166, y + 56, 9.2, b2Yellow);
    canvas.fillPolygon([[x + 167, y + 47], [x + 171, y + 39], [x + 174, y + 48]], b2Yellow);
    canvas.fillPolygon([[x + 159, y + 49], [x + 161, y + 40], [x + 166, y + 47]], b2Yellow);
    canvas.fillCircle(x + 168, y + 52, 3.5, hex('#FFF2B8'), 0.65);
    canvas.fillCircle(x + 163, y + 55, 1.6, PAL.ink);
    canvas.fillCircle(x + 160, y + 58.5, 1.8, PAL.crimsonBright);
    canvas.strokeCircle(x + 166, y + 56, 9.2, 0.9, b2Outline, 0.65);

    // 8. HERO GIANT CHARACTER BALLOON (Center-Left, HUGE Crimson-Red & Gold Cartoon Bear/Dog Balloon, Grounded Low in Wind!)
    // All tether ropes slant up-and-right consistently as wind pushes the balloon right and handlers dig in to the left
    const heroRopes: readonly [number, number, number, number][] = [
      [48, 97, 63, 74],
      [62, 99, 77, 78],
      [78, 100, 92, 81],
      [94, 99, 107, 78],
      [110, 97, 121, 74],
      [124, 95, 133, 67],
    ];
    for (const [x0, y0, x1, y1] of heroRopes) {
      canvas.drawSegment(x + x0, y + y0, x + x1, y + y1, 1.1, hex('#F2F7FA'), 0.92);
    }
    // Balloon handlers in yellow & teal storm ponchos leaning back-left against the wind
    const handlers: readonly [number, number, RGB][] = [
      [48, 96, PAL.gold], [62, 98, PAL.gold], [78, 99, PAL.gold],
      [94, 98, PAL.tealMid], [110, 96, PAL.gold], [124, 94, PAL.gold],
    ];
    for (const [hx, hy, col] of handlers) {
      // Leaning legs
      canvas.drawSegment(x + hx - 1.2, y + hy + 6, x + hx - 3.2, y + hy + 11, 1.4, PAL.ink);
      canvas.drawSegment(x + hx + 1.2, y + hy + 6, x + hx + 1.2, y + hy + 11, 1.4, PAL.ink);
      // Rain poncho body
      canvas.fillPolygon(
        [[x + hx - 3.5, y + hy + 6.5], [x + hx + 3.5, y + hy + 6.5], [x + hx + 2.0, y + hy], [x + hx - 2.8, y + hy]],
        col,
      );
      canvas.fillCircle(x + hx - 0.8, y + hy - 2.2, 2.2, hex('#F2D0B2'));
      canvas.fillCircle(x + hx - 0.8, y + hy - 3.2, 2.1, col);
    }

    const b1Red = hex('#DF3A2C');
    const b1Dark = hex('#A01F16');
    const b1Light = hex('#FFABA0');
    const b1Outline = hex('#52110C');

    // Back limbs & cute tail puff
    canvas.fillCircle(x + 58, y + 63, 6.2, b1Dark);
    canvas.fillEllipse(x + 67, y + 79, 8.8, 5.5, b1Dark);
    canvas.fillEllipse(x + 123, y + 73, 9.2, 5.2, b1Dark);

    // Giant plump inflatable torso (tilted low in wind)
    canvas.fillEllipse(x + 89, y + 66, 28.5, 17.5, b1Red);
    // Lower shadow curve for rich 3D inflatable volume
    canvas.fillEllipse(x + 88, y + 75, 23.5, 7.5, b1Dark, 0.58);
    // Glossy specular balloon highlights on upper curve
    canvas.fillEllipse(x + 83, y + 55, 13.5, 4.2, b1Light, 0.72);
    canvas.fillEllipse(x + 71, y + 58, 5.0, 2.2, hex('#FFD9D3'), 0.75);

    // Front dangling inflatable limbs
    canvas.fillEllipse(x + 79, y + 81, 8.5, 5.4, b1Red);
    canvas.fillEllipse(x + 77, y + 79, 4.0, 2.0, b1Light, 0.55);
    canvas.fillEllipse(x + 111, y + 76, 9.5, 5.5, b1Red);
    canvas.fillEllipse(x + 110, y + 74, 4.2, 2.0, b1Light, 0.55);

    // Iconic Gold 5-Pointed Star Emblem on balloon flank
    canvas.fillPolygon(starPolygon(x + 89, y + 66.5, 10.5, 4.6, 5), PAL.gold);
    canvas.strokePolyline(starPolygon(x + 89, y + 66.5, 10.5, 4.6, 5), 0.85, hex('#9E670E'), 0.8, true);

    // Festive teal/gold collar around balloon neck
    canvas.drawSegment(x + 109, y + 54, x + 114, y + 71, 4.2, PAL.teal);
    canvas.drawSegment(x + 109, y + 54, x + 114, y + 71, 1.4, PAL.gold);

    // Big joyful character head (forward-right, tilted slightly downward into wind)
    // Back ear
    canvas.fillCircle(x + 126, y + 44, 5.5, b1Dark);
    // Main round head
    canvas.fillCircle(x + 122, y + 57, 14.2, b1Red);
    // Front rounded ear + warm cream inner ear
    canvas.fillCircle(x + 113, y + 45, 5.8, b1Red);
    canvas.fillCircle(x + 113, y + 45.5, 3.0, hex('#F9D6C4'));
    // Glossy forehead highlight
    canvas.fillEllipse(x + 119, y + 49, 6.2, 3.0, b1Light, 0.72);
    // Friendly cream snout/muzzle + dark button nose + cheerful eye & smile
    canvas.fillEllipse(x + 131, y + 60, 8.0, 6.2, hex('#FFF1DF'));
    canvas.fillCircle(x + 136.5, y + 58, 2.7, PAL.ink);
    canvas.fillCircle(x + 135.8, y + 57.2, 0.9, PAL.white);
    canvas.fillCircle(x + 125.5, y + 53.5, 2.4, PAL.ink);
    canvas.fillCircle(x + 124.9, y + 52.7, 0.85, PAL.white);
    canvas.strokePolyline(
      sampleArc(x + 131.5, y + 60.5, 4.5, 3.2, 25, 145, 10),
      1.2,
      PAL.ink,
    );
    // Crisp subtle contour on head & body for thumbnail pop
    canvas.strokeCircle(x + 122, y + 57, 14.2, 1.0, b1Outline, 0.55);

    // 9. Marching Band with Brass Instruments & Bass Drum (Lower-Center/Right Avenue)
    const drawBandMarcher = (
      mx: number,
      my: number,
      sc: number,
      instrument: 'drumMajor' | 'bassDrum' | 'sousaphone' | 'trumpet',
    ) => {
      // Marching trousers (crisp white with dark stripe)
      canvas.drawSegment(mx - 2.2 * sc, my + 7 * sc, mx - 3.6 * sc, my + 16 * sc, 2.4 * sc, hex('#EDF2F6'));
      canvas.drawSegment(mx + 2.2 * sc, my + 7 * sc, mx + 3.8 * sc, my + 15.5 * sc, 2.4 * sc, hex('#DCE4EA'));
      // Boots
      canvas.fillCircle(mx - 3.8 * sc, my + 16.2 * sc, 1.5 * sc, PAL.ink);
      canvas.fillCircle(mx + 4.0 * sc, my + 15.8 * sc, 1.5 * sc, PAL.ink);
      // Uniform jacket (deep Prussian teal with crimson trim & white X-sash)
      canvas.fillRoundedRect(mx - 4.5 * sc, my - 2 * sc, 9 * sc, 10 * sc, 2 * sc, PAL.teal);
      canvas.drawSegment(mx - 3.8 * sc, my - 1.5 * sc, mx + 3.8 * sc, my + 7.2 * sc, 1.3 * sc, PAL.white);
      canvas.drawSegment(mx + 3.8 * sc, my - 1.5 * sc, mx - 3.8 * sc, my + 7.2 * sc, 1.3 * sc, PAL.white);
      canvas.drawSegment(mx - 4.5 * sc, my - 1.8 * sc, mx + 4.5 * sc, my - 1.8 * sc, 1.5 * sc, PAL.gold);
      // Head
      canvas.fillCircle(mx, my - 4.8 * sc, 3.0 * sc, hex('#F1CEB0'));
      // Tall marching shako hat + gold band + crimson plume
      canvas.fillRect(mx - 3.2 * sc, my - 11.2 * sc, 6.4 * sc, 5.2 * sc, hex('#132535'));
      canvas.fillRect(mx - 3.6 * sc, my - 6.8 * sc, 7.2 * sc, 1.4 * sc, PAL.gold);
      canvas.fillEllipse(mx, my - 12.8 * sc, 2.2 * sc, 2.6 * sc, PAL.crimsonBright);

      if (instrument === 'sousaphone') {
        // Gleaming giant golden sousaphone coil + huge circular brass bell!
        canvas.strokeCircle(mx + 0.5 * sc, my + 2.5 * sc, 5.2 * sc, 2.1 * sc, PAL.gold);
        canvas.fillCircle(mx - 4.5 * sc, my - 4.2 * sc, 5.8 * sc, PAL.gold);
        canvas.strokeCircle(mx - 4.5 * sc, my - 4.2 * sc, 5.8 * sc, 1.0 * sc, hex('#8E5D10'));
        canvas.fillCircle(mx - 5.2 * sc, my - 4.2 * sc, 3.2 * sc, hex('#A87216'));
        canvas.fillCircle(mx - 2.6 * sc, my - 6.6 * sc, 1.5 * sc, hex('#FFF5C2'), 0.85);
      } else if (instrument === 'bassDrum') {
        // Big white & gold parade bass drum strapped in front
        canvas.fillCircle(mx - 1.5 * sc, my + 3.2 * sc, 6.8 * sc, PAL.crimson);
        canvas.fillCircle(mx - 1.5 * sc, my + 3.2 * sc, 5.7 * sc, PAL.white);
        canvas.strokeCircle(mx - 1.5 * sc, my + 3.2 * sc, 5.8 * sc, 1.1 * sc, PAL.gold);
        canvas.fillPolygon(starPolygon(mx - 1.5 * sc, my + 3.2 * sc, 3.0 * sc, 1.3 * sc, 5), PAL.crimson);
        // Drum mallet arm
        canvas.drawSegment(mx + 4.5 * sc, my + 1 * sc, mx + 1.2 * sc, my + 3.0 * sc, 1.1 * sc, hex('#1D262E'));
        canvas.fillCircle(mx + 0.8 * sc, my + 3.0 * sc, 1.4 * sc, PAL.gold);
      } else if (instrument === 'trumpet') {
        // Raised gleaming gold trumpet angled forward-left
        canvas.drawSegment(mx - 2.2 * sc, my - 4.0 * sc, mx - 11.5 * sc, my - 5.8 * sc, 1.5 * sc, PAL.gold);
        canvas.fillPolygon(
          [
            [mx - 10.5 * sc, my - 5.8 * sc],
            [mx - 14.5 * sc, my - 8.4 * sc],
            [mx - 13.8 * sc, my - 3.2 * sc],
          ],
          PAL.gold,
        );
      } else {
        // Drum major raising tall gleaming baton
        canvas.drawSegment(mx + 3.5 * sc, my - 0.5 * sc, mx + 7.5 * sc, my - 7.5 * sc, 1.8 * sc, PAL.teal);
        canvas.drawSegment(mx + 1.5 * sc, my - 2.0 * sc, mx + 12.5 * sc, my - 15.5 * sc, 1.4 * sc, hex('#EDF4F8'));
        canvas.fillCircle(mx + 12.8 * sc, my - 15.8 * sc, 2.2 * sc, PAL.gold);
      }
    };

    // Back row of marching band (brass + sousaphone)
    drawBandMarcher(x + 150, y + 105, 0.76, 'trumpet');
    drawBandMarcher(x + 170, y + 105, 0.76, 'sousaphone');
    drawBandMarcher(x + 190, y + 106, 0.76, 'trumpet');
    // Middle row (sousaphones + trumpet, staggered cleanly)
    drawBandMarcher(x + 126, y + 111, 0.86, 'sousaphone');
    drawBandMarcher(x + 155, y + 112, 0.86, 'trumpet');
    drawBandMarcher(x + 183, y + 112, 0.86, 'sousaphone');
    // Front row (Drum Major + Big Bass Drum + Front Brass + Sousaphone — full boots clear of bottom edge)
    drawBandMarcher(x + 76, y + 115, 0.96, 'drumMajor');
    drawBandMarcher(x + 106, y + 116, 0.98, 'bassDrum');
    drawBandMarcher(x + 140, y + 116, 0.95, 'trumpet');
    drawBandMarcher(x + 169, y + 117, 0.95, 'sousaphone');

    // 10. Sweeping nor'easter wind gusts, slanted rain streaks & blowing confetti
    const wind1 = sampleQuadratic([x + 10, y + 38], [x + 56, y + 32], [x + 108, y + 40], 14);
    const wind2 = sampleQuadratic([x + 136, y + 42], [x + 182, y + 35], [x + 236, y + 41], 14);
    const wind3 = sampleQuadratic([x + 24, y + 84], [x + 76, y + 79], [x + 142, y + 86], 14);
    canvas.strokePolyline(wind1, 1.3, hex('#E8F3FA'), 0.45);
    canvas.strokePolyline(wind2, 1.3, hex('#E8F3FA'), 0.42);
    canvas.strokePolyline(wind3, 1.1, hex('#E8F3FA'), 0.35);

    // Slanted nor'easter rain streaks in upper sky
    const rain: readonly [number, number][] = [
      [18, 22], [36, 30], [58, 18], [72, 34], [148, 36], [176, 22], [198, 30],
      [216, 24], [234, 38], [46, 52], [144, 54], [212, 50],
    ];
    for (const [rx, ry] of rain) {
      canvas.drawSegment(x + rx, y + ry, x + rx + 6.5, y + ry + 8.5, 0.9, hex('#D9ECF7'), 0.42);
    }

    // Festive confetti flecks streaming in the wind
    const confetti: readonly [number, number, RGB][] = [
      [54, 42, PAL.gold], [68, 39, PAL.crimsonBright], [96, 40, PAL.white], [140, 38, PAL.gold],
      [158, 43, hex('#5BD1F0')], [180, 38, PAL.crimsonBright], [198, 44, PAL.gold],
      [52, 74, PAL.white], [144, 72, PAL.gold], [156, 82, PAL.crimsonBright],
      [200, 74, hex('#5BD1F0')], [98, 92, PAL.gold], [124, 91, PAL.crimsonBright],
      [168, 94, PAL.white], [66, 112, PAL.gold], [198, 104, PAL.gold],
    ];
    for (const [fx, fy, col] of confetti) {
      canvas.drawSegment(x + fx, y + fy, x + fx + 3.2, y + fy + 1.4, 1.6, col, 0.92);
    }

    // 11. Caption tags inside Lead scene ('NEW YORK' & '100TH')
    canvas.fillRoundedRect(x + 6, y + 5, 58, 13, 2, hex('#08131C'), 0.84);
    drawText(canvas, 'NEW YORK', x + 35, y + 8, {
      size: 7.4,
      weight: 1.45,
      color: PAL.gold,
      align: 'center',
    });
    canvas.fillRoundedRect(x + 198, y + 5, 46, 13, 2, hex('#08131C'), 0.86);
    drawText(canvas, '100TH', x + 221, y + 8, {
      size: 7.4,
      weight: 1.45,
      color: hex('#BCEEFF'),
      align: 'center',
    });
  });
  canvas.strokeRect(x, y, w, h, 1, PAL.teal);
}

// ---- 2..13. Twelve 44x44 Grid Scene Pictograms ----

type SceneId =
  | 'kuwait'
  | 'saudi'
  | 'cairo'
  | 'ebola'
  | 'eu'
  | 'indonesia'
  | 'japan'
  | 'kyiv'
  | 'bills'
  | 'spacex'
  | 'chess'
  | 'brazil';

function drawGridScene(
  canvas: Canvas,
  scene: SceneId,
  x: number,
  y: number,
  size = 44,
): void {
  canvas.withClip(x, y, size, size, () => {
    if (scene === 'kuwait') {
      canvas.fillLinearGradientV(x, y, size, size, hex('#0E2334'), hex('#1F4660'));
      canvas.fillRect(x, y + 37, size, 7, hex('#1B2A36'));
      // Main Kuwait Tower
      canvas.drawSegment(x + 13, y + 37, x + 13, y + 6, 2.2, hex('#CFD8DF'));
      canvas.fillCircle(x + 13, y + 25, 5.5, PAL.tealMid);
      canvas.fillCircle(x + 11.5, y + 23.5, 2.0, hex('#84C6DC'), 0.7);
      canvas.fillCircle(x + 13, y + 14, 3.0, PAL.tealMid);
      // Second tower
      canvas.drawSegment(x + 22, y + 37, x + 22, y + 15, 1.6, hex('#B3C0CA'));
      canvas.fillCircle(x + 22, y + 26, 3.6, PAL.teal);
      // Impact flash near air-defence sky
      canvas.fillCircle(x + 27, y + 18, 6.5, PAL.crimsonBright, 0.75);
      canvas.fillCircle(x + 27, y + 18, 3.5, PAL.gold);
      // Delta-wing drone banking in from upper right
      const drone: Point[] = [
        [x + 27, y + 15],
        [x + 41, y + 8],
        [x + 38, y + 14],
        [x + 41, y + 20],
      ];
      canvas.fillPolygon(drone, hex('#0B131A'));
      canvas.drawSegment(x + 39, y + 14, x + 43, y + 12, 1.6, PAL.amber);
    } else if (scene === 'saudi') {
      canvas.fillLinearGradientV(x, y, size, size, hex('#F0DFC6'), hex('#D4AE84'));
      canvas.fillRect(x, y + 35, size, 9, hex('#5A4A3C'));
      // Smoke plume drifting up-right
      canvas.fillCircle(x + 28, y + 16, 6.5, hex('#2E343B'), 0.8);
      canvas.fillCircle(x + 35, y + 10, 7.5, hex('#3E464E'), 0.72);
      canvas.fillCircle(x + 41, y + 5, 7, hex('#555E66'), 0.58);
      // Two domed storage tanks
      canvas.fillRect(x + 4, y + 24, 11, 11, hex('#F2F4F6'));
      canvas.fillEllipse(x + 9.5, y + 24, 5.5, 3.0, hex('#D9E0E5'));
      canvas.strokeRect(x + 4, y + 24, 11, 11, 0.8, PAL.steel);
      canvas.fillRect(x + 17, y + 26, 10, 9, hex('#F2F4F6'));
      canvas.fillEllipse(x + 22, y + 26, 5.0, 2.6, hex('#D9E0E5'));
      canvas.strokeRect(x + 17, y + 26, 10, 9, 0.8, PAL.steel);
      // Distillation tower + rings
      canvas.fillRect(x + 30, y + 14, 5.5, 21, hex('#374754'));
      canvas.drawSegment(x + 28.5, y + 19, x + 37, y + 19, 1.3, PAL.ink);
      canvas.drawSegment(x + 28.5, y + 25, x + 37, y + 25, 1.3, PAL.ink);
      // Flare stack & flame
      canvas.drawSegment(x + 26, y + 35, x + 26, y + 19, 1.5, PAL.ink);
      canvas.fillCircle(x + 26, y + 17, 4.2, PAL.crimsonBright);
      canvas.fillCircle(x + 26, y + 17.5, 2.3, PAL.gold);
    } else if (scene === 'cairo') {
      canvas.fillLinearGradientV(x, y, size, size, hex('#2B1D20'), hex('#583029'));
      // Ring road asphalt
      canvas.fillRect(x, y + 34, size, 10, hex('#252B31'));
      canvas.drawSegment(x + 4, y + 39, x + 13, y + 39, 1.2, PAL.gold);
      canvas.drawSegment(x + 20, y + 39, x + 29, y + 39, 1.2, PAL.gold);
      canvas.drawSegment(x + 35, y + 39, x + 42, y + 39, 1.2, PAL.gold);
      // Dark smoke cloud
      canvas.fillCircle(x + 16, y + 10, 7, hex('#1F2328'), 0.78);
      canvas.fillCircle(x + 26, y + 8, 8.5, hex('#2A2F36'), 0.74);
      canvas.fillCircle(x + 34, y + 12, 6.5, hex('#343A42'), 0.65);
      // Huge flame burst
      const outerFlame: Point[] = [
        [x + 11, y + 30], [x + 10, y + 19], [x + 17, y + 22], [x + 21, y + 9],
        [x + 26, y + 19], [x + 32, y + 14], [x + 34, y + 29],
      ];
      canvas.fillPolygon(outerFlame, PAL.crimsonBright);
      const midFlame: Point[] = [
        [x + 15, y + 30], [x + 16, y + 21], [x + 21, y + 14], [x + 26, y + 21],
        [x + 30, y + 19], [x + 30, y + 30],
      ];
      canvas.fillPolygon(midFlame, PAL.amber);
      canvas.fillCircle(x + 22, y + 26, 4.2, hex('#FFF0A6'));
      // Fuel tanker body + cab
      canvas.fillRoundedRect(x + 6, y + 26, 22, 8, 3.5, hex('#CFD6DC'));
      canvas.fillRect(x + 29, y + 27, 9, 7, PAL.crimson);
      canvas.fillRect(x + 33, y + 28.5, 4, 3, hex('#F8E1A6'));
      canvas.fillCircle(x + 11, y + 35, 2.8, PAL.ink);
      canvas.fillCircle(x + 24, y + 35, 2.8, PAL.ink);
      canvas.fillCircle(x + 34, y + 35, 2.8, PAL.ink);
    } else if (scene === 'ebola') {
      canvas.fillRect(x, y, size, size, hex('#F8F2F0'));
      // Faint clinical chart grid
      for (let k = 11; k < size; k += 11) {
        canvas.drawSegment(x, y + k, x + size, y + k, 0.6, hex('#E5D8D5'));
        canvas.drawSegment(x + k, y, x + k, y + size, 0.6, hex('#E5D8D5'));
      }
      // Bold crimson medical cross (upper-left)
      canvas.fillRect(x + 11, y + 6, 5, 15, PAL.crimson);
      canvas.fillRect(x + 6, y + 11, 15, 5, PAL.crimson);
      // Steep rising outbreak curve + arrow
      const curve: Point[] = [
        [x + 6, y + 38],
        [x + 16, y + 35],
        [x + 23, y + 29],
        [x + 30, y + 21],
        [x + 37, y + 9],
      ];
      canvas.strokePolyline(curve, 2.8, PAL.teal);
      canvas.fillPolygon(
        [[x + 39, y + 6], [x + 31, y + 10], [x + 38, y + 14]],
        PAL.crimson,
      );
      canvas.fillCircle(x + 23, y + 29, 2.2, PAL.crimson);
      canvas.fillCircle(x + 30, y + 21, 2.2, PAL.crimson);
    } else if (scene === 'eu') {
      canvas.fillRect(x, y, size, size, PAL.euBlue);
      const cx = x + size * 0.5;
      const cy = y + size * 0.5;
      const ringR = 15.2;
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI * 2) / 12 - Math.PI / 2;
        const sx = cx + ringR * Math.cos(a);
        const sy = cy + ringR * Math.sin(a);
        canvas.fillPolygon(starPolygon(sx, sy, 2.8, 1.25, 5), PAL.euGold);
      }
      drawText(canvas, '\u20AC', cx, cy - 6.8, {
        size: 13.5,
        weight: 1.55,
        color: PAL.white,
        align: 'center',
      });
    } else if (scene === 'indonesia') {
      canvas.fillLinearGradientV(x, y, size, size, hex('#1B262F'), hex('#293845'));
      // Flood water filling lower third
      canvas.fillRect(x, y + 31, size, 13, hex('#1A637B'));
      const wave: Point[] = [
        [x, y + 31], [x + 8, y + 28.5], [x + 16, y + 31.5],
        [x + 26, y + 28.5], [x + 35, y + 31.5], [x + 44, y + 29],
      ];
      canvas.strokePolyline(wave, 1.8, hex('#A8DCEB'));
      // Bright yellow miner's helmet
      const dome = sampleArc(x + 22, y + 24, 13, 12.5, 180, 360, 18);
      canvas.fillPolygon(dome, PAL.gold);
      // Top helmet ridge
      canvas.fillRoundedRect(x + 19.5, y + 10.5, 5, 12, 2, hex('#D99B26'));
      // Helmet brim
      canvas.fillRoundedRect(x + 6.5, y + 23, 31, 4, 2, hex('#E8AD2E'));
      // Headlamp & glow cone
      canvas.fillPolygon(
        [[x + 22, y + 19], [x + 36, y + 11], [x + 38, y + 24]],
        hex('#FFF3B0'),
        0.24,
      );
      canvas.fillCircle(x + 22, y + 19, 3.2, PAL.ink);
      canvas.fillCircle(x + 22, y + 19, 2.1, hex('#FFF8CC'));
    } else if (scene === 'japan') {
      canvas.fillRect(x, y, size, size, hex('#EDF5F8'));
      // Subtle Rising Sun disc accent (upper-right)
      canvas.fillCircle(x + 33, y + 11, 6.5, PAL.crimsonBright);
      // Teal globe on left-center
      const gx = x + 17;
      const gy = y + 24;
      const gr = 12.5;
      canvas.fillCircle(gx, gy, gr, PAL.tealSoft);
      canvas.strokeCircle(gx, gy, gr, 1.7, PAL.teal);
      canvas.drawSegment(gx - gr, gy, gx + gr, gy, 1.1, PAL.teal);
      canvas.drawSegment(gx, gy - gr, gx, gy + gr, 1.1, PAL.teal);
      canvas.strokePolyline(sampleArc(gx, gy, gr * 0.54, gr, -90, 90, 14), 1.0, PAL.teal);
      canvas.strokePolyline(sampleArc(gx, gy, gr * 0.54, gr, 90, 270, 14), 1.0, PAL.teal);
      // Bold ¥/$ badge bottom-right
      canvas.fillRoundedRect(x + 21, y + 23, 21, 17, 3, PAL.teal);
      drawText(canvas, '\u00A5/$', x + 31.5, y + 26.8, {
        size: 9.2,
        weight: 1.5,
        color: PAL.white,
        align: 'center',
        tracking: -0.02,
      });
    } else if (scene === 'kyiv') {
      // Night Kyiv sky + golden dome + incoming ballistic missile streaks
      canvas.fillLinearGradientV(x, y, size, 37, hex('#081622'), hex('#1B3C55'));
      canvas.fillRect(x, y + 37, size, 7, hex('#0D2B3E'));
      canvas.drawSegment(x + 5, y + 40.5, x + 20, y + 40.5, 0.9, hex('#467F9B'), 0.55);
      canvas.drawSegment(x + 25, y + 41.5, x + 39, y + 41.5, 0.9, hex('#467F9B'), 0.45);
      // Faint stars + warm horizon glow
      for (const [sx, sy] of [[6, 6], [14, 9], [22, 5]]) {
        canvas.fillCircle(x + sx, y + sy, 0.85, hex('#D9E7EE'), 0.72);
      }
      canvas.fillEllipse(x + 21, y + 36, 17, 6, PAL.amber, 0.24);
      // Kyiv skyline blocks
      const kBld = hex('#0B1620');
      const kMid = hex('#132433');
      canvas.fillRect(x + 2, y + 23, 9, 15, kMid);
      canvas.fillRect(x + 29, y + 21, 12, 17, kBld);
      // Warm apartment windows
      for (const [wx, wy] of [[4, 26], [7, 26], [4, 31], [32, 25], [36, 25], [32, 31]]) {
        canvas.fillRect(x + wx, y + wy, 2.0, 2.4, PAL.gold, 0.8);
      }
      // Iconic Kyiv cathedral with golden dome + cross
      canvas.fillRect(x + 12, y + 26, 16, 12, kBld);
      canvas.fillRect(x + 16.5, y + 21, 7, 6, kBld);
      canvas.fillEllipse(x + 20, y + 20, 4.3, 4.7, PAL.gold);
      canvas.drawSegment(x + 20, y + 11.5, x + 20, y + 16, 1.1, PAL.gold);
      canvas.drawSegment(x + 18, y + 13.5, x + 22, y + 13.5, 1.0, PAL.gold);
      canvas.fillEllipse(x + 14.5, y + 24.5, 2.3, 2.7, PAL.gold);
      canvas.fillEllipse(x + 25.5, y + 24.5, 2.3, 2.7, PAL.gold);
      // Impact flash + smoke plume on right block
      canvas.fillCircle(x + 36, y + 16, 4.2, hex('#33404C'), 0.65);
      canvas.fillCircle(x + 33, y + 22, 5.2, PAL.crimsonBright, 0.8);
      canvas.fillCircle(x + 33, y + 22, 2.9, PAL.amber);
      canvas.fillCircle(x + 33, y + 22, 1.4, hex('#FFF2B2'));
      // Two incoming glowing ballistic missile streaks
      const drawMiniMissile = (fx: number, fy: number, tx: number, ty: number) => {
        canvas.drawSegment(fx, fy, tx, ty, 3.2, PAL.crimsonBright, 0.42);
        canvas.drawSegment(fx, fy, tx, ty, 1.7, PAL.amber, 0.88);
        canvas.drawSegment(fx, fy, tx, ty, 0.85, hex('#FFF6CC'), 0.95);
        canvas.fillCircle(tx, ty, 1.5, hex('#EEF5FA'));
      };
      drawMiniMissile(x + 41, y + 3, x + 28, y + 14);
      drawMiniMissile(x + 31, y + 2, x + 13, y + 15);
    } else if (scene === 'bills') {
      // Dusk stadium sky + green turf
      canvas.fillLinearGradientV(x, y, size, 30, hex('#122B45'), hex('#244E75'));
      canvas.fillRect(x, y + 30, size, 14, PAL.green);
      canvas.drawSegment(x, y + 30, x + size, y + 30, 1.0, hex('#DDF2E5'));
      // Yellow NFL field-goal uprights on right
      canvas.drawSegment(x + 31, y + 34, x + 31, y + 23, 2.2, PAL.gold);
      canvas.drawSegment(x + 23, y + 23, x + 39, y + 23, 2.2, PAL.gold);
      canvas.drawSegment(x + 23, y + 23, x + 23, y + 6, 2.0, PAL.gold);
      canvas.drawSegment(x + 39, y + 23, x + 39, y + 6, 2.0, PAL.gold);
      // Dotted kick trajectory arc
      const arcPts = sampleQuadratic([x + 6, y + 34], [x + 17, y + 8], [x + 31, y + 14], 12);
      for (let i = 0; i < arcPts.length - 1; i += 2) {
        canvas.drawSegment(arcPts[i][0], arcPts[i][1], arcPts[i + 1][0], arcPts[i + 1][1], 1.2, hex('#E5F2FA'), 0.85);
      }
      // Classic brown football soaring cleanly toward uprights
      const fx = x + 17;
      const fy = y + 15;
      canvas.fillEllipse(fx, fy, 8.2, 4.9, hex('#8A4720'));
      canvas.drawSegment(fx - 4.5, fy - 3.2, fx - 4.5, fy + 3.2, 1.3, PAL.white);
      canvas.drawSegment(fx + 4.5, fy - 3.2, fx + 4.5, fy + 3.2, 1.3, PAL.white);
      canvas.drawSegment(fx - 2.6, fy, fx + 2.6, fy, 1.1, PAL.white);
      canvas.drawSegment(fx - 1.2, fy - 1.3, fx - 1.2, fy + 1.3, 0.9, PAL.white);
      canvas.drawSegment(fx + 1.2, fy - 1.3, fx + 1.2, fy + 1.3, 0.9, PAL.white);
    } else if (scene === 'spacex') {
      // Deep space + glowing Earth limb
      canvas.fillLinearGradientV(x, y, size, size, hex('#08121E'), hex('#10283E'));
      canvas.fillCircle(x + 22, y + 60, 27, hex('#1B6D8A'));
      canvas.strokeCircle(x + 22, y + 60, 27, 1.8, hex('#7FD2EC'), 0.8);
      // Orbital ring arcs & tiny constellation satellites
      canvas.strokePolyline(sampleArc(x + 22, y + 54, 34, 34, -138, -42, 18), 0.9, hex('#5FA9C4'), 0.75);
      canvas.strokePolyline(sampleArc(x + 22, y + 58, 42, 42, -135, -45, 18), 0.8, hex('#5FA9C4'), 0.55);
      for (const [sx, sy] of [[8, 17], [15, 12], [29, 9], [37, 14], [12, 24], [35, 22]]) {
        canvas.fillRect(x + sx - 1.3, y + sy - 1.3, 2.6, 2.6, PAL.gold);
      }
      // Launching rocket (center-left angled slightly up-right)
      canvas.drawSegment(x + 15, y + 32, x + 23, y + 18, 4.2, hex('#EFF4F8'));
      canvas.fillPolygon([[x + 25.5, y + 13.5], [x + 20.5, y + 18.5], [x + 24.8, y + 20.8]], PAL.crimsonBright);
      // Exhaust flame
      canvas.fillPolygon([[x + 15, y + 31], [x + 12, y + 34], [x + 9, y + 40], [x + 16.5, y + 34]], PAL.amber);
      canvas.fillCircle(x + 13.5, y + 34, 2.0, hex('#FFF2A6'));
    } else if (scene === 'chess') {
      // 4x4 crisp editorial chessboard
      const cell = size / 4;
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 4; c++) {
          const dark = (r + c) % 2 === 1;
          canvas.fillRect(
            x + c * cell,
            y + r * cell,
            cell + 0.5,
            cell + 0.5,
            dark ? hex('#1B5B72') : hex('#F5F0E4'),
          );
        }
      }
      // Bold dark King piece (center-left)
      const kx = x + 15;
      canvas.drawSegment(kx, y + 7, kx, y + 13, 1.8, PAL.ink);
      canvas.drawSegment(kx - 2.6, y + 9.5, kx + 2.6, y + 9.5, 1.6, PAL.ink);
      const kingBody: Point[] = [
        [kx - 4.5, y + 14], [kx + 4.5, y + 14],
        [kx + 3.5, y + 29], [kx + 6.5, y + 35],
        [kx - 6.5, y + 35], [kx - 3.5, y + 29],
      ];
      canvas.fillPolygon(kingBody, PAL.ink);
      canvas.strokePolyline(kingBody, 1.0, PAL.gold, 0.85, true);
      // Contrasting ivory/gold King piece (center-right — symbolizing the 1.5-1.5 draw!)
      const wx = x + 30;
      canvas.drawSegment(wx, y + 11, wx, y + 17, 1.8, PAL.gold);
      canvas.drawSegment(wx - 2.4, y + 13.5, wx + 2.4, y + 13.5, 1.6, PAL.gold);
      const whiteBody: Point[] = [
        [wx - 4.2, y + 18], [wx + 4.2, y + 18],
        [wx + 3.2, y + 31], [wx + 6.0, y + 37],
        [wx - 6.0, y + 37], [wx - 3.2, y + 31],
      ];
      canvas.fillPolygon(whiteBody, PAL.white);
      canvas.strokePolyline(whiteBody, 1.3, PAL.ink, 1, true);
    } else if (scene === 'brazil') {
      canvas.fillRect(x, y, size, size, hex('#EDF5EF'));
      // Faint financial grid
      for (let k = 11; k < size; k += 11) {
        canvas.drawSegment(x, y + k, x + size, y + k, 0.6, hex('#D2E4D7'));
      }
      // Tiny stylized Brazil flag badge (top-left)
      canvas.fillRect(x + 4, y + 4, 15, 10, hex('#1B8A43'));
      canvas.fillPolygon(
        [[x + 11.5, y + 5.2], [x + 17.5, y + 9], [x + 11.5, y + 12.8], [x + 5.5, y + 9]],
        PAL.gold,
      );
      canvas.fillCircle(x + 11.5, y + 9, 2.2, hex('#123D8A'));
      // Rising market bar columns
      canvas.fillRect(x + 7, y + 33, 5, 8, hex('#84C29B'));
      canvas.fillRect(x + 15, y + 29, 5, 12, hex('#52AA75'));
      canvas.fillRect(x + 23, y + 24, 5, 17, PAL.greenBright);
      canvas.fillRect(x + 31, y + 17, 5.5, 24, PAL.green);
      // Bold upward surge arrow
      const trend: Point[] = [
        [x + 6, y + 34],
        [x + 17, y + 27],
        [x + 25, y + 21],
        [x + 37, y + 9],
      ];
      canvas.strokePolyline(trend, 2.8, PAL.teal);
      canvas.fillPolygon(
        [[x + 39.5, y + 6.5], [x + 31, y + 8.5], [x + 37.5, y + 15]],
        PAL.teal,
      );
    }
  });
  canvas.strokeRect(x, y, size, size, 0.9, PAL.ruleDark);
}

// ============================================================================
// SECTION 5: 36 Stories Dataset, Broadsheet Layout & Entrypoint
// ============================================================================

interface GridStory {
  readonly id: number;
  readonly region: string;
  readonly headline: string;
  readonly detail: string;
  readonly scene?: SceneId;
  readonly tagBadge?: 'CLAIM' | 'UNVERIFIED';
}

const LEAD_STORY = {
  region: 'N. AMERICA',
  kicker: 'LEAD \u2014 N. AMERICA',
  headline: "MACY'S 100TH PARADE POSTPONED",
  summary:
    "Nor'easter grounds the giant balloons and pushes the centennial parade to Saturday.",
};

const GRID_STORIES: readonly GridStory[] = [
  // Row 1 (2..6)
  {
    id: 2,
    region: 'GULF',
    headline: 'IRANIAN DRONES KILL TWO ITALIANS IN KUWAIT',
    detail: 'Drone hits air-defence site, Italy says; tankers hit off Oman, Dubai.',
    scene: 'kuwait',
  },
  {
    id: 3,
    region: 'MIDDLE EAST',
    headline: 'ISRAELI STRIKES KILL AT LEAST NINE IN GAZA',
    detail: 'Dead include Hamas deputy education minister, medics say.',
  },
  {
    id: 4,
    region: 'GULF',
    headline: 'HOUTHIS CLAIM STRIKE ON SAUDI REFINERY',
    detail: 'Houthis say they hit Ras Tanura; Brent jumps 3.5%.',
    scene: 'saudi',
    tagBadge: 'CLAIM',
  },
  {
    id: 5,
    region: 'GULF',
    headline: 'HOUTHI PROJECTILE HITS JIZAN PORT',
    detail: 'Coalition intercepts drone near Jeddah, missiles over Riyadh.',
  },
  {
    id: 6,
    region: 'GULF',
    headline: 'IRAN TIGHTENS HORMUZ TRANSIT CONTROLS',
    detail: 'Tanker mine claims unverified; traffic rises.',
    tagBadge: 'UNVERIFIED',
  },

  // Row 2 (7..11)
  {
    id: 7,
    region: 'MIDDLE EAST',
    headline: '31 KILLED IN CAIRO TANKER BLAST',
    detail: 'Tanker overturns on ring road; 27 vehicles burn; driver held.',
    scene: 'cairo',
  },
  {
    id: 8,
    region: 'AFRICA',
    headline: 'EBOLA OUTBREAK PASSES 12,000 CASES',
    detail: '12,021 cases, 5,904 dead; fastest outbreak ever, data show.',
    scene: 'ebola',
  },
  {
    id: 9,
    region: 'AFRICA',
    headline: 'KENYA COURT FAULTS EBOLA ISOLATION SITE',
    detail: 'US-backed facility violated constitution, court rules.',
  },
  {
    id: 10,
    region: 'AFRICA',
    headline: 'NIGERIA BIDS FOR UN RIGHTS COUNCIL SEAT',
    detail: 'Abuja declares candidacy for UN Human Rights Council.',
  },
  {
    id: 11,
    region: 'AFRICA',
    headline: 'SOUTH SUDAN PARTIES ADOPT ELECTION PLAN',
    detail: 'Rival parties agree roadmap towards elections.',
  },

  // Row 3 (12..16)
  {
    id: 12,
    region: 'EUROPE',
    headline: 'EU BUDGET SUMMIT OPENS WITH NO DEAL',
    detail: 'Leaders meet over \u20AC1.78T budget, \u20AC45B Ukraine loan.',
    scene: 'eu',
  },
  {
    id: 13,
    region: 'EUROPE',
    headline: 'MACRON: BUDGET CUTS A FUNDAMENTAL ERROR',
    detail: 'France attacks $223B cuts to EU long-term budget.',
  },
  {
    id: 14,
    region: 'EUROPE',
    headline: 'BABCOCK SIGNS RECORD $11.4B SUB DEAL',
    detail: 'Record $11.4B UK submarine contract signed.',
  },
  {
    id: 15,
    region: 'EUROPE',
    headline: 'TURKEY RESERVES FALL $17 BILLION',
    detail: 'Central bank reserves lowest since May 2025.',
  },
  {
    id: 16,
    region: 'SOUTH ASIA',
    headline: 'INDIA MARKS 26/11, EIGHTEEN YEARS ON',
    detail: 'Mumbai honours victims; France, Israel lay wreaths.',
  },

  // Row 4 (17..21)
  {
    id: 17,
    region: 'S.E. ASIA',
    headline: '14 DEAD IN ILLEGAL GOLD-MINE FLOOD',
    detail: 'Twelve missing after flooding at illegal mine.',
    scene: 'indonesia',
  },
  {
    id: 18,
    region: 'S.E. ASIA',
    headline: 'THAI-CAMBODIA BORDER FIGHTING ON HOLD',
    detail: 'Shaky truce holds after deal, reports say.',
  },
  {
    id: 19,
    region: 'S.E. ASIA',
    headline: 'PHILIPPINES COMMISSIONS THREE PATROL VESSELS',
    detail: 'Coast guard adds ships amid South China Sea drills.',
  },
  {
    id: 20,
    region: 'EAST ASIA',
    headline: 'TAIWAN JAILS NAVY SPY FOR CHINA',
    detail: 'Ex-sergeant gets six years for spying for Beijing.',
  },
  {
    id: 21,
    region: 'EAST ASIA',
    headline: 'CHINA, BRAZIL HIT BACK AT US TARIFFS',
    detail: 'Beijing calls duties political manipulation; Brazil: unacceptable.',
  },

  // Row 5 (22..26)
  {
    id: 22,
    region: 'EAST ASIA',
    headline: 'NIKKEI RALLIES AFTER JAPAN-US TRADE DEAL',
    detail: 'Tokyo stocks surge as trade deal agreed, reports say.',
    scene: 'japan',
  },
  {
    id: 23,
    region: 'EAST ASIA',
    headline: 'KIM VOWS TO EXPAND NUCLEAR PROGRAMME',
    detail: 'Kim vows growth after rejecting Trump outreach.',
  },
  {
    id: 24,
    region: 'UKRAINE',
    headline: 'MISSILES WOUND SEVEN IN KYIV OVERNIGHT',
    detail: 'Ballistic missiles strike the capital overnight, the mayor says; Russian strikes also hit two grain ships near Odesa.',
    scene: 'kyiv',
  },
  {
    id: 25,
    region: 'N. AMERICA',
    headline: 'NEW YORK ORDERS TRAVEL BAN AS STORM HITS',
    detail: "Nor'easter brings 50 mph gusts, coastal flooding.",
  },
  {
    id: 26,
    region: 'N. AMERICA',
    headline: 'BILLS BEAT CHIEFS ON FINAL-KICK FIELD GOAL',
    detail: 'Bass 57-yarder as time expires; Buffalo 13-10.',
    scene: 'bills',
  },

  // Row 6 (27..31)
  {
    id: 27,
    region: 'N. AMERICA',
    headline: 'BEARS STUN LIONS 39-35 IN THANKSGIVING THRILLER',
    detail: 'Williams TD with three seconds left, Detroit.',
  },
  {
    id: 28,
    region: 'N. AMERICA',
    headline: 'GAO: PENTAGON STOCKPILES YEARS FROM REBUILD',
    detail: 'Missile, artillery reserves drained by Iran war.',
  },
  {
    id: 29,
    region: 'N. AMERICA',
    headline: 'FINCEN CONFIRMS INTERNAL CYBER BREACH',
    detail: 'Treasury unit disconnects systems after intrusion.',
  },
  {
    id: 30,
    region: 'N. AMERICA',
    headline: 'NVIDIA TELLS PARTNERS TO PAUSE SHIPMENTS',
    detail: 'Pause on Southeast Asia shipments, Dow Jones reports.',
  },
  {
    id: 31,
    region: 'N. AMERICA',
    headline: 'SPACEX CLEARED FOR ONE MILLION SATELLITES',
    detail: 'Approval for orbital data-centre constellation.',
    scene: 'spacex',
  },

  // Row 7 (32..36)
  {
    id: 32,
    region: 'GLOBAL',
    headline: 'GUKESH-SINDAROV GAME 3: 60-MOVE DRAW',
    detail: 'Match level 1.5-1.5 after five-hour thriller, Geneva.',
    scene: 'chess',
  },
  {
    id: 33,
    region: 'LATIN AMERICA',
    headline: 'BRAZIL STOCKS JUMP 6% ON FINANCE PICK',
    detail: 'Lula taps banker Trabuco; Ibovespa up 6.07%.',
    scene: 'brazil',
  },
  {
    id: 34,
    region: 'LATIN AMERICA',
    headline: 'CARTEL VIOLENCE ERUPTS AFTER EL MENCHO DEATH',
    detail: 'US, Canada warn travel as violence spreads.',
  },
  {
    id: 35,
    region: 'LATIN AMERICA',
    headline: 'US-VENEZUELA COUNTER-CARTEL PACT BEGINS',
    detail: 'Combined operations pact operationalised, reports say.',
  },
  {
    id: 36,
    region: 'EUROPE',
    headline: 'DEPARDIEU TOLD TO STAND TRIAL',
    detail: 'Film star faces sexual assault trial, court rules.',
  },
];

interface FittedText {
  readonly lines: readonly string[];
  readonly size: number;
  readonly scaleX: number;
  readonly lineHeight: number;
}

function fitTextBox(
  text: string,
  maxWidth: number,
  maxHeight: number,
  maxSize: number,
  minSize: number,
  preferredMaxLines: number,
  fallbackMaxLines: number,
  lineHeightRatio: number,
  baseOpts: Omit<TextOptions, 'size'>,
  scaleChoices: readonly number[] = [1.0, 0.94, 0.88, 0.83],
): FittedText {
  const tryFit = (maxLines: number): FittedText | null => {
    for (let s = maxSize; s >= minSize - 0.01; s -= 0.35) {
      const size = Math.max(minSize, Number(s.toFixed(2)));
      const lineHeight = size * lineHeightRatio;
      for (const scaleX of scaleChoices) {
        const opts: TextOptions = { ...baseOpts, size, scaleX };
        const lines = wrapTextBalanced(text, maxWidth, opts, maxLines);
        if (lines.length > maxLines) continue;
        const totalH = (lines.length - 1) * lineHeight + size * 1.1;
        if (totalH > maxHeight) continue;
        let allFit = true;
        for (const line of lines) {
          if (measureText(line, opts) > maxWidth + 0.5) {
            allFit = false;
            break;
          }
        }
        if (allFit) {
          return { lines, size, scaleX, lineHeight };
        }
      }
    }
    return null;
  };

  const primary = tryFit(preferredMaxLines);
  if (primary) return primary;

  if (fallbackMaxLines > preferredMaxLines) {
    const secondary = tryFit(fallbackMaxLines);
    if (secondary) return secondary;
  }

  // Emergency guaranteed-fit shrink
  const minOpts: TextOptions = { ...baseOpts, size: minSize, scaleX: 0.78 };
  const lines = wrapTextBalanced(text, maxWidth, minOpts, fallbackMaxLines);
  let maxW = 0;
  for (const line of lines) {
    const w = measureText(line, minOpts);
    if (w > maxW) maxW = w;
  }
  const shrink = maxW > maxWidth ? maxWidth / maxW : 1;
  return {
    lines,
    size: minSize,
    scaleX: 0.78 * shrink,
    lineHeight: minSize * lineHeightRatio,
  };
}

function drawMasthead(canvas: Canvas): void {
  // Subtle editorial top frame rule
  canvas.fillRect(16, 5, 992, 2.2, PAL.ink);
  canvas.fillRect(16, 8.8, 992, 0.8, PAL.teal);

  // Broadsheet Title (serif, ~42px, centered)
  drawText(canvas, 'THE WORLD IN ONE DAY', 512, 13, {
    size: 42,
    weight: 1.5,
    color: PAL.ink,
    align: 'center',
    serif: true,
    tracking: 0.045,
  });

  // Subline (~14px, centered)
  drawText(
    canvas,
    'THURSDAY, 26 NOVEMBER 2026  \u2022  36 STORIES  \u2022  9 REGIONS',
    512,
    60,
    {
      size: 13.5,
      weight: 1.35,
      color: PAL.teal,
      align: 'center',
      tracking: 0.055,
    },
  );

  // Double rule below masthead (y0-80)
  canvas.fillRect(16, 76.5, 992, 2.2, PAL.ink);
  canvas.fillRect(16, 80.2, 992, 1.0, PAL.teal);
}

function drawLeadBand(canvas: Canvas): void {
  const x = 16;
  const y = 86;
  const w = 992;
  const h = 152;

  // White card with 6px left teal border
  canvas.fillRect(x, y, w, h, PAL.white);
  canvas.strokeRect(x, y, w, h, 1, PAL.rule);
  canvas.fillRect(x, y, 6, h, PAL.teal);

  // Left pictogram: x28, y94, w250, h136
  drawLeadScene(canvas, 28, 94, 250, 136);

  // Right editorial text block
  const tx = 294;
  const tw = 696;

  // Kicker pill + text
  const kickerOpts: TextOptions = {
    size: 9.8,
    weight: 1.5,
    color: PAL.white,
    align: 'center',
    tracking: 0.04,
  };
  const kickerW = Math.max(128, Math.ceil(measureText(LEAD_STORY.kicker, kickerOpts) + 22));
  canvas.fillRoundedRect(tx, 93, kickerW, 17, 2.5, PAL.teal);
  drawText(canvas, LEAD_STORY.kicker, tx + kickerW * 0.5, 97.2, kickerOpts);

  // Lead headline (forced balanced 2 lines, ~30-32px bold for commanding broadsheet hierarchy)
  const leadHlOpts: TextOptions = {
    size: 32,
    weight: 1.55,
    color: PAL.ink,
    tracking: 0.025,
    scaleX: 1.0,
  };
  const hlLines = wrapTextBalanced(LEAD_STORY.headline, 490, leadHlOpts, 2);
  for (let i = 0; i < hlLines.length; i++) {
    drawText(canvas, hlLines[i], tx, 114 + i * 37.5, leadHlOpts);
  }

  // Short accent rule
  canvas.fillRect(tx, 189, 64, 2.2, PAL.teal);

  // Lead summary (2 balanced lines, ~15px)
  const sumFit = fitTextBox(
    LEAD_STORY.summary,
    480,
    38,
    15.0,
    13.0,
    2,
    2,
    1.34,
    { weight: 1.08, color: PAL.inkMuted, tracking: 0.02 },
    [1.0, 0.96],
  );
  for (let i = 0; i < sumFit.lines.length; i++) {
    drawText(canvas, sumFit.lines[i], tx, 196 + i * sumFit.lineHeight, {
      size: sumFit.size,
      weight: 1.08,
      color: PAL.inkMuted,
      scaleX: sumFit.scaleX,
      tracking: 0.02,
    });
  }
}

function drawDateCheckPanel(canvas: Canvas, x: number, y: number, w: number, h: number): void {
  canvas.fillRect(x, y, w, h, PAL.tealTint);
  canvas.strokeRect(x, y, w, h, 1, hex('#B5CBD4'));
  canvas.fillRect(x, y, 4, h, PAL.teal);

  // Header
  drawText(canvas, 'DATE CHECK', x + 12, y + 6.5, {
    size: 9.8,
    weight: 1.55,
    color: PAL.teal,
    tracking: 0.04,
  });
  canvas.drawSegment(x + 12, y + 18.5, x + w - 12, y + 18.5, 0.8, hex('#B5CBD4'));

  const statements = [
    'Every story above happened, or was first reported, on Thursday 26 November 2026.',
    'No story predates 13 November 2026.',
    'Claims are labelled as claims. Unconfirmed reports are marked unverified.',
  ];

  // Auto-fit all 3 statements cleanly inside (w - 24) x (h - 24)
  const bodyW = w - 24;
  const bodyH = h - 24;
  let chosenSize = 10.6;
  let chosenScaleX = 1.0;
  let chosenBlocks: string[][] = [];

  for (let s = 12.2; s >= 8.6; s -= 0.25) {
    const size = Number(s.toFixed(2));
    for (const scaleX of [1.0, 0.94]) {
      const opts: TextOptions = { size, scaleX, weight: 1.05, tracking: 0.014 };
      const blocks = statements.map((st) => wrapTextBalanced(st, bodyW - 8, opts, 2));
      const totalLines = blocks.reduce((acc, b) => acc + b.length, 0);
      const lh = size * 1.16;
      const totalH = totalLines * lh + (statements.length - 1) * 1.0;
      let fits = totalH <= bodyH;
      if (fits) {
        for (const b of blocks) {
          for (const line of b) {
            if (measureText(line, opts) > bodyW - 7.5) {
              fits = false;
              break;
            }
          }
        }
      }
      if (fits) {
        chosenSize = size;
        chosenScaleX = scaleX;
        chosenBlocks = blocks;
        break;
      }
    }
    if (chosenBlocks.length > 0) break;
  }

  let curY = y + 20.5;
  const lh = chosenSize * 1.16;
  for (let bIdx = 0; bIdx < chosenBlocks.length; bIdx++) {
    const lines = chosenBlocks[bIdx];
    canvas.fillCircle(x + 14.5, curY + chosenSize * 0.52, 2.0, PAL.teal);
    for (let i = 0; i < lines.length; i++) {
      drawText(canvas, lines[i], x + 20, curY, {
        size: chosenSize,
        scaleX: chosenScaleX,
        weight: 1.05,
        color: PAL.ink,
        tracking: 0.014,
      });
      curY += lh;
    }
    curY += 1.0;
  }
}

function drawGridCell(
  canvas: Canvas,
  story: GridStory,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  canvas.fillRect(x, y, w, h, PAL.white);
  canvas.strokeRect(x, y, w, h, 1, PAL.rule);
  if (story.scene) {
    canvas.fillRect(x, y, w, 2.0, PAL.teal);
  } else {
    canvas.fillRect(x, y, 2.2, 13, PAL.teal, 0.75);
  }

  const padX = 6;
  const hasScene = story.scene !== undefined;
  const sceneSize = 44;

  if (hasScene && story.scene) {
    drawGridScene(canvas, story.scene, x + 5, y + 5, sceneSize);
  }

  const topX = hasScene ? x + 5 + sceneSize + 5 : x + padX;
  const topW = x + w - padX - topX;

  // Region tag (small, 8.2px, teal, uppercase)
  drawText(canvas, story.region, topX, y + 4.3, {
    size: 8.2,
    weight: 1.5,
    color: PAL.teal,
    tracking: 0.03,
  });

  // Optional Claim / Unverified badge on right side of region bar
  if (story.tagBadge) {
    const badgeColor = story.tagBadge === 'UNVERIFIED' ? hex('#AD5510') : PAL.crimson;
    const bw = story.tagBadge === 'UNVERIFIED' ? 54 : 34;
    const bx = x + w - padX - bw;
    canvas.fillRoundedRect(bx, y + 3.2, bw, 9.6, 2, badgeColor, 0.14);
    canvas.strokeRoundedRect(bx, y + 3.2, bw, 9.6, 2, 0.75, badgeColor, 0.9);
    drawText(canvas, story.tagBadge, bx + bw * 0.5, y + 4.9, {
      size: 6.5,
      weight: 1.5,
      color: badgeColor,
      align: 'center',
      tracking: 0.02,
    });
  }

  // Headline (2 lines bold auto-fit with crisp 1.28 leading so lines never kiss)
  const hlTopY = y + 16.0;
  const hlMaxH = 33.5;
  const hlFit = fitTextBox(
    story.headline,
    topW,
    hlMaxH,
    hasScene ? 13.5 : 14.5,
    hasScene ? 9.4 : 10.2,
    2,
    3,
    1.28,
    { weight: 1.42, color: PAL.ink, tracking: 0.015 },
    [1.0, 0.95, 0.90, 0.86],
  );

  // Vertically center headline cleanly inside its band
  const hlBlockH = (hlFit.lines.length - 1) * hlFit.lineHeight + hlFit.size;
  const hlStartY = hlTopY + Math.max(0, (31.5 - hlBlockH) * 0.42);
  for (let i = 0; i < hlFit.lines.length; i++) {
    drawText(canvas, hlFit.lines[i], topX, hlStartY + i * hlFit.lineHeight, {
      size: hlFit.size,
      weight: 1.42,
      color: PAL.ink,
      scaleX: hlFit.scaleX,
      tracking: 0.015,
    });
  }

  // Detail line(s) full-width at bottom (y + 50.6 .. y + 74.0)
  const detX = x + padX;
  const detW = w - padX * 2;
  const detTopY = y + 50.6;
  const detMaxH = h - 53.8; // 23.2px (leaves >=3.2px clean bottom descender clearance)

  // Prefer crisp 1-line at ~9.5-10.2px if short; otherwise balanced 2 lines with 1.24 leading
  let detFit = fitTextBox(
    story.detail,
    detW,
    detMaxH,
    10.2,
    8.3,
    1,
    2,
    1.24,
    { weight: 1.0, color: PAL.inkMuted, tracking: 0.012 },
    [1.0, 0.95, 0.90],
  );
  // For an unusually long detail that overflows 2 lines, fall back cleanly to 3 crisp lines with full descender clearance
  if (detFit.lines.length > 2 || detFit.scaleX < 0.85) {
    detFit = fitTextBox(
      story.detail,
      detW,
      detMaxH + 0.6,
      6.65,
      6.2,
      3,
      3,
      1.26,
      { weight: 1.0, color: PAL.inkMuted, tracking: 0.012 },
      [1.0, 0.96, 0.92],
    );
  }

  const detBlockH = (detFit.lines.length - 1) * detFit.lineHeight + detFit.size;
  const detStartY =
    detFit.lines.length === 1
      ? detTopY + Math.max(0, (detMaxH - detBlockH) * 0.45)
      : detFit.lines.length >= 3
        ? detTopY - 0.1
        : detTopY + Math.max(0, (detMaxH - detBlockH) * 0.1);

  for (let i = 0; i < detFit.lines.length; i++) {
    drawText(canvas, detFit.lines[i], detX, detStartY + i * detFit.lineHeight, {
      size: detFit.size,
      weight: 1.0,
      color: PAL.inkMuted,
      scaleX: detFit.scaleX,
      tracking: 0.012,
    });
  }
}

function drawGrid(canvas: Canvas): void {
  const cols = 5;
  const rows = 7;
  const marginX = 16;
  const gutterX = 8;
  const gutterY = 6;
  const cellW = (1024 - marginX * 2 - gutterX * (cols - 1)) / cols; // 192
  const startY = 339;
  const cellH = 77; // 7 * 77 + 6 * 6 = 575 -> ends at y = 914

  for (let idx = 0; idx < GRID_STORIES.length; idx++) {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    if (r >= rows) break;
    const cx = marginX + c * (cellW + gutterX);
    const cy = startY + r * (cellH + gutterY);
    drawGridCell(canvas, GRID_STORIES[idx], cx, cy, cellW, cellH);
  }
}

function drawTimeline(canvas: Canvas): void {
  const x = 16;
  const y = 921;
  const w = 992;
  const h = 46;

  canvas.fillRect(x, y, w, h, PAL.paperAlt);
  canvas.strokeRect(x, y, w, h, 1, PAL.rule);
  canvas.fillRect(x, y, 4, h, PAL.teal);

  // Header left + footnote right
  drawText(canvas, 'THE DAY IN UTC \u2014 THURSDAY 26 NOVEMBER', x + 12, y + 4.5, {
    size: 8.8,
    weight: 1.55,
    color: PAL.teal,
    tracking: 0.03,
  });
  drawText(
    canvas,
    '*After midnight UTC; still 26 Nov in New York. Times approximate where marked.',
    x + w - 10,
    y + 5.0,
    {
      size: 7.8,
      weight: 1.0,
      color: PAL.inkLight,
      align: 'right',
      tracking: 0.015,
    },
  );

  // Horizontal axis line
  const axisY = y + 18;
  canvas.drawSegment(x + 24, axisY, x + w - 24, axisY, 1.5, PAL.teal);

  const ticks: readonly { readonly time: string; readonly label: string }[] = [
    { time: '01:30', label: 'KYIV STRIKES' },
    { time: '07:00', label: 'CAIRO BLAST REPORTED' },
    { time: '14:00', label: 'CHESS GAME 3 BEGINS' },
    { time: '15:00', label: 'NYC WIND WARNING' },
    { time: '20:15', label: 'NVIDIA PAUSE, SPACEX NOD' },
    { time: '01:20*', label: 'BILLS WIN ON FINAL KICK' },
  ];

  const firstX = x + 84;
  const lastX = x + w - 84;
  const stepX = (lastX - firstX) / (ticks.length - 1);

  for (let i = 0; i < ticks.length; i++) {
    const tx = firstX + i * stepX;
    canvas.fillCircle(tx, axisY, 3.5, PAL.teal);
    canvas.fillCircle(tx, axisY, 1.4, PAL.white);
    drawText(canvas, ticks[i].time, tx, y + 23.5, {
      size: 8.2,
      weight: 1.55,
      color: PAL.teal,
      align: 'center',
      tracking: 0.02,
    });
    drawText(canvas, ticks[i].label, tx, y + 35.0, {
      size: 7.9,
      weight: 1.35,
      color: PAL.ink,
      align: 'center',
      tracking: 0.015,
    });
  }
}

function drawFooter(canvas: Canvas): void {
  canvas.fillRect(16, 972, 992, 1.5, PAL.ink);

  drawText(
    canvas,
    'Sources: wire and agency reports of 26 November 2026. Claims labelled; unconfirmed reports marked unverified.',
    512,
    979,
    {
      size: 11.5,
      weight: 1.15,
      color: PAL.ink,
      align: 'center',
      tracking: 0.015,
    },
  );

  drawText(
    canvas,
    'THE WORLD IN ONE DAY \u2014 36 stories from nine regions  \u2022  All events 26 November 2026  \u2022  No story before 13 November 2026',
    512,
    997,
    {
      size: 10.5,
      weight: 1.0,
      color: PAL.inkLight,
      align: 'center',
      tracking: 0.015,
    },
  );
}

function renderBroadsheet(): Uint8Array {
  const canvas = new Canvas(1024, 1024, PAL.paper);
  drawMasthead(canvas);
  drawLeadBand(canvas);
  drawMapPanel(canvas, 16, 246, 620, 86);
  drawDateCheckPanel(canvas, 652, 246, 356, 86);
  drawGrid(canvas);
  drawTimeline(canvas);
  drawFooter(canvas);
  return encodePngRGB8(canvas.width, canvas.height, canvas.data);
}

function renderGlyphSpecimen(): Uint8Array {
  const canvas = new Canvas(1024, 460, PAL.paper);
  canvas.fillRect(16, 14, 992, 2, PAL.ink);
  drawText(canvas, 'GLYPH SPECIMEN — FONT VERIFICATION', 512, 24, {
    size: 22,
    weight: 1.5,
    color: PAL.teal,
    align: 'center',
    serif: true,
  });

  // Required pangram + digits + symbols test line
  const pangram = 'THE QUICK BROWN FOX 0123456789 \u20AC45B $11.4B 6.07%';
  drawText(canvas, pangram, 28, 66, { size: 22, weight: 1.55, color: PAL.ink });
  drawText(canvas, pangram, 28, 102, { size: 15, weight: 1.3, color: PAL.ink });
  drawText(canvas, pangram, 28, 128, { size: 10.5, weight: 1.05, color: PAL.inkMuted });

  // Full uppercase serif & sans
  drawText(canvas, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 28, 158, {
    size: 26,
    weight: 1.5,
    color: PAL.ink,
    serif: true,
  });
  drawText(canvas, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 28, 198, {
    size: 26,
    weight: 1.5,
    color: PAL.teal,
  });

  // Full lowercase + descenders
  drawText(canvas, 'abcdefghijklmnopqrstuvwxyz  pack my box with five dozen liquor jugs', 28, 240, {
    size: 20,
    weight: 1.2,
    color: PAL.ink,
  });
  drawText(canvas, 'abcdefghijklmnopqrstuvwxyz  0123456789', 28, 278, {
    size: 13,
    weight: 1.05,
    color: PAL.inkMuted,
  });

  // Spotlight problem glyphs large
  drawText(canvas, 'G S a e g 2 5 \u20AC $ \u00A5 & % ? ! * \u2014 \u2022', 28, 312, {
    size: 40,
    weight: 1.5,
    color: PAL.ink,
  });

  // All punctuation & symbols
  drawText(canvas, "PUNCT: . , : ; ' \" - \u2013 \u2014 \u2022 / & \u20AC % $ \u00A5 ! ? ( ) * +", 28, 382, {
    size: 22,
    weight: 1.3,
    color: PAL.teal,
  });
  drawText(canvas, "SMALL 9.5px: G S a e g 2 5 \u20AC1.78T $11.4B 6.07% \u2022 26/11 (unverified) 01:20*", 28, 422, {
    size: 9.5,
    weight: 1.05,
    color: PAL.ink,
  });

  return encodePngRGB8(canvas.width, canvas.height, canvas.data);
}

function main(): void {
  const specimenPath = process.env.GLYPH_SPECIMEN_PATH;
  if (specimenPath) {
    fs.mkdirSync(path.dirname(specimenPath), { recursive: true });
    fs.writeFileSync(specimenPath, renderGlyphSpecimen());
  }

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'entry.png');
  const png = renderBroadsheet();
  fs.writeFileSync(outPath, png);
}

main();
