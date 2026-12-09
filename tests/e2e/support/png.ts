import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

/** Decoded 8-bit RGB(A) image. `pixel` returns [r, g, b]. */
export interface Image {
  width: number;
  height: number;
  pixel(x: number, y: number): [number, number, number];
}

const SIGNATURE = '89504e470d0a1a0a';

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Minimal PNG decoder for browser screenshots: 8-bit RGB or RGBA,
 * not interlaced. Enough to sample highlight colours without a dependency.
 */
export function decodePng(data: Buffer): Image {
  if (data.subarray(0, 8).toString('hex') !== SIGNATURE) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('ascii', offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [bitDepth, colorType, , , interlace] = body.subarray(8, 13);
      if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`unsupported PNG: depth ${bitDepth}, colour ${colorType}, interlace ${interlace}`);
      }
      channels = colorType === 6 ? 4 : 3;
    } else if (type === 'IDAT') {
      idat.push(body);
    }
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  const byte = (buffer: Buffer, i: number) => buffer.readUInt8(i);
  for (let y = 0; y < height; y++) {
    const filter = byte(raw, y * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const value = byte(raw, y * (stride + 1) + 1 + x);
      const left = x >= channels ? byte(pixels, y * stride + x - channels) : 0;
      const up = y > 0 ? byte(pixels, (y - 1) * stride + x) : 0;
      const upLeft = x >= channels && y > 0 ? byte(pixels, (y - 1) * stride + x - channels) : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, upLeft);
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }

  return {
    width,
    height,
    pixel: (x, y) => {
      const i = y * stride + x * channels;
      return [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0];
    },
  };
}

export async function readPng(file: string): Promise<Image> {
  return decodePng(await readFile(file));
}

/**
 * Most common colour inside a rect, as `#rrggbb`. Inside a line of text that
 * is the background behind the glyphs, i.e. the highlight colour if any.
 */
export function dominantColor(image: Image, rect: readonly number[]): string {
  const [x = 0, y = 0, w = 0, h = 0] = rect;
  const counts = new Map<string, number>();
  for (let py = Math.max(0, y); py < Math.min(image.height, y + h); py++) {
    for (let px = Math.max(0, x); px < Math.min(image.width, x + w); px++) {
      const hex = `#${image.pixel(px, py).map((c) => c.toString(16).padStart(2, '0')).join('')}`;
      counts.set(hex, (counts.get(hex) ?? 0) + 1);
    }
  }
  let best = '';
  let bestCount = -1;
  for (const [hex, count] of counts) {
    if (count > bestCount) [best, bestCount] = [hex, count];
  }
  return best;
}
