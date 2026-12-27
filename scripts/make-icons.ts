import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

/** Renders web/apple-touch-icon.png (180x180): same mark as favicon.svg. Run once; the PNG is committed. */
const SIZE = 180;
const BG = [0x0b, 0x5e, 0x57];
const FG = [0xff, 0xff, 0xff];

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function pixel(x: number, y: number): number[] {
  const cx = SIZE / 2;
  const dx = x + 0.5 - cx;
  const dy = y + 0.5 - cx;
  const r = Math.hypot(dx, dy);
  const upLeft = dx <= 0 && dy <= 0;
  const dot = r <= 17;
  const ring1 = upLeft && Math.abs(r - 45) <= 5.5;
  const ring2 = upLeft && Math.abs(r - 68) <= 5.5;
  return dot || ring1 || ring2 ? FG : BG;
}

const rows: Buffer[] = [];
for (let y = 0; y < SIZE; y++) {
  const row = Buffer.alloc(1 + SIZE * 3);
  for (let x = 0; x < SIZE; x++) {
    const [r, g, b] = pixel(x, y) as [number, number, number];
    row.set([r, g, b], 1 + x * 3);
  }
  rows.push(row);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr.set([8, 2, 0, 0, 0], 8);
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(Buffer.concat(rows))),
  chunk("IEND", Buffer.alloc(0)),
]);
writeFileSync(new URL("../web/apple-touch-icon.png", import.meta.url), png);
console.log(`apple-touch-icon.png ${png.length} bytes`);
