#!/usr/bin/env node
/** 生成 1024×1024 PNG 图标（无第三方依赖），electron-builder 会转换为 icns/ico。 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const OUT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'build', 'icon.png');

const pixels = new Uint8Array(SIZE * SIZE * 4);
const center = SIZE / 2;

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const index = (y * SIZE + x) * 4;

    const bgAlpha = 1 - smoothstep(roundedRectDistance(x, y, 44, 44, SIZE - 44, SIZE - 44, 208));
    if (bgAlpha <= 0) continue;

    // 深色渐变背景。
    const t = (x + y) / (SIZE * 2);
    let r = Math.round(14 + t * 12);
    let g = Math.round(18 + t * 18);
    let b = Math.round(24 + t * 24);
    let a = bgAlpha;

    const distance = Math.hypot(x - center, y - center);
    const ring = 1 - smoothstep(Math.abs(distance - 218) - 30);
    const dot = 1 - smoothstep(distance - 72);
    const accent = Math.max(ring, dot * 0.9);
    if (accent > 0) {
      r = Math.round(r * (1 - accent) + 106 * accent);
      g = Math.round(g * (1 - accent) + 167 * accent);
      b = Math.round(b * (1 - accent) + 255 * accent);
      a = Math.max(a, accent);
    }

    pixels[index] = r;
    pixels[index + 1] = g;
    pixels[index + 2] = b;
    pixels[index + 3] = Math.round(a * 255);
  }
}

function roundedRectDistance(x, y, left, top, right, bottom, radius) {
  const cx = Math.max(left + radius, Math.min(x, right - radius));
  const cy = Math.max(top + radius, Math.min(y, bottom - radius));
  if (x >= left + radius && x <= right - radius) return Math.max(top - y, y - bottom);
  if (y >= top + radius && y <= bottom - radius) return Math.max(left - x, x - right);
  return Math.hypot(x - cx, y - cy) - radius;
}

function smoothstep(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value * value * (3 - 2 * value);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, row + 1);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, encodePng(SIZE, SIZE, pixels));
console.log(`icon: ${OUT}`);
