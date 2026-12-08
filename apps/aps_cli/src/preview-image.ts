import { deflateSync } from "node:zlib";
import type { Part } from "./geometry.js";
import type { AssetGroup } from "./manifests.js";

const glyphs: Record<string, string> = {
  A: "01110 10001 10001 11111 10001 10001 10001",
  B: "11110 10001 10001 11110 10001 10001 11110",
  C: "01111 10000 10000 10000 10000 10000 01111",
  D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111",
  F: "11111 10000 10000 11110 10000 10000 10000",
  G: "01111 10000 10000 10111 10001 10001 01111",
  H: "10001 10001 10001 11111 10001 10001 10001",
  I: "11111 00100 00100 00100 00100 00100 11111",
  J: "00111 00010 00010 00010 00010 10010 01100",
  K: "10001 10010 10100 11000 10100 10010 10001",
  L: "10000 10000 10000 10000 10000 10000 11111",
  M: "10001 11011 10101 10101 10001 10001 10001",
  N: "10001 11001 10101 10011 10001 10001 10001",
  O: "01110 10001 10001 10001 10001 10001 01110",
  P: "11110 10001 10001 11110 10000 10000 10000",
  Q: "01110 10001 10001 10001 10101 10010 01101",
  R: "11110 10001 10001 11110 10100 10010 10001",
  S: "01111 10000 10000 01110 00001 00001 11110",
  T: "11111 00100 00100 00100 00100 00100 00100",
  U: "10001 10001 10001 10001 10001 10001 01110",
  V: "10001 10001 10001 10001 10001 01010 00100",
  W: "10001 10001 10001 10101 10101 10101 01010",
  X: "10001 10001 01010 00100 01010 10001 10001",
  Y: "10001 10001 01010 00100 00100 00100 00100",
  Z: "11111 00001 00010 00100 01000 10000 11111",
  "0": "01110 10001 10011 10101 11001 10001 01110",
  "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111",
  "3": "11110 00001 00001 01110 00001 00001 11110",
  "4": "00010 00110 01010 10010 11111 00010 00010",
  "5": "11111 10000 10000 11110 00001 00001 11110",
  "6": "01110 10000 10000 11110 10001 10001 01110",
  "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110",
  "9": "01110 10001 10001 01111 00001 00001 01110",
  "-": "00000 00000 00000 11111 00000 00000 00000",
  ".": "00000 00000 00000 00000 00000 00110 00110",
  ":": "00000 00110 00110 00000 00110 00110 00000",
  "?": "01110 10001 00010 00100 00100 00000 00100",
};

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, content: Buffer): Buffer {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(content.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, content])));
  return Buffer.concat([size, name, content, checksum]);
}

function png(width: number, height: number, pixels: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    pixels.copy(
      rows,
      y * (width * 3 + 1) + 1,
      y * width * 3,
      (y + 1) * width * 3,
    );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

type Point = [number, number, number];
function project([x, y, z]: Point): Point {
  return [
    (x - y) * Math.SQRT1_2,
    z * Math.sqrt(2 / 3) - (x + y) / Math.sqrt(6),
    (x + y + z) / Math.sqrt(3),
  ];
}

export function componentImage(group: AssetGroup, parts: Part[]) {
  if (!parts.length || parts.length > 120)
    throw new Error(
      `Group ${group.id}: preview requires 1 to 120 named parts.`,
    );
  const triangles = parts.reduce(
    (sum, part) =>
      sum +
      part.meshes.reduce((count, mesh) => count + mesh.triangles.length, 0),
    0,
  );
  if (triangles > 2_000_000)
    throw new Error(
      `Group ${group.id}: preview exceeds two million triangles.`,
    );
  const columns = Math.min(3, parts.length);
  const width = Math.max(960, columns * 320);
  const cellWidth = width / columns;
  const height = 100 + Math.ceil(parts.length / columns) * 320;
  const pixels = Buffer.alloc(width * height * 3, 242);
  const depth = new Float64Array(width * height).fill(-Infinity);
  function text(value: string, x: number, y: number, limit: number, scale = 2) {
    for (const [index, letter] of [
      ...value.toUpperCase().slice(0, limit),
    ].entries()) {
      if (letter === " ") continue;
      const rows = (glyphs[letter] ?? glyphs["?"]).split(" ");
      for (const [row, bits] of rows.entries())
        for (const [col, bit] of [...bits].entries())
          if (bit === "1")
            for (let dy = 0; dy < scale; dy++)
              for (let dx = 0; dx < scale; dx++) {
                const offset =
                  ((y + row * scale + dy) * width +
                    x +
                    index * 6 * scale +
                    col * scale +
                    dx) *
                  3;
                pixels[offset] = 48;
                pixels[offset + 1] = 58;
                pixels[offset + 2] = 70;
              }
    }
  }
  text(`${group.name} - ${group.revision}`, 24, 20, 75);
  text("COMPONENT LAYOUT - ASSEMBLY PLACEMENT UNAVAILABLE", 24, 49, 75);
  for (const [index, part] of parts.entries()) {
    const left = (index % columns) * cellWidth;
    const top = 100 + Math.floor(index / columns) * 320;
    const meshes = part.meshes.map((mesh) => ({
      mesh,
      points: mesh.vertices.map(project),
    }));
    const lower = [Infinity, Infinity];
    const upper = [-Infinity, -Infinity];
    for (const { points } of meshes)
      for (const point of points)
        for (let axis = 0; axis < 2; axis++) {
          lower[axis] = Math.min(lower[axis], point[axis]);
          upper[axis] = Math.max(upper[axis], point[axis]);
        }
    const spanX = upper[0] - lower[0];
    const spanY = upper[1] - lower[1];
    const scale = Math.min((cellWidth - 48) / spanX, 240 / spanY);
    if (!Number.isFinite(scale) || scale <= 0)
      throw new Error(
        `Group ${group.id}/${part.spec.id}: invalid preview bounds.`,
      );
    for (const { mesh, points } of meshes) {
      const material = group.materials.find(
        (entry) => entry.id === mesh.source.material,
      );
      if (!material)
        throw new Error(`Unknown preview material: ${mesh.source.material}`);
      const color = [1, 3, 5].map((start) =>
        parseInt(material.color.slice(start, start + 2), 16),
      );
      const screen = points.map(([x, y, z]): Point => [
        left + cellWidth / 2 + (x - (lower[0] + upper[0]) / 2) * scale,
        top + 125 - (y - (lower[1] + upper[1]) / 2) * scale,
        z,
      ]);
      for (const triangle of mesh.triangles) {
        const [a, b, c] = triangle.map((i) => screen[i]);
        const denominator =
          (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if (Math.abs(denominator) < 1e-10) continue;
        const [va, vb, vc] = triangle.map((i) => mesh.vertices[i]);
        const u = vb.map((value, axis) => value - va[axis]);
        const v = vc.map((value, axis) => value - va[axis]);
        const normal = [
          u[1] * v[2] - u[2] * v[1],
          u[2] * v[0] - u[0] * v[2],
          u[0] * v[1] - u[1] * v[0],
        ];
        const length = Math.hypot(...normal);
        const light = Math.max(
          0,
          (normal[0] * 0.3 - normal[1] * 0.4 + normal[2] * 0.85) / length,
        );
        const shade = 0.55 + 0.45 * light;
        const minX = Math.max(left, Math.floor(Math.min(a[0], b[0], c[0])));
        const maxX = Math.min(
          left + cellWidth - 1,
          Math.ceil(Math.max(a[0], b[0], c[0])),
        );
        const minY = Math.max(top, Math.floor(Math.min(a[1], b[1], c[1])));
        const maxY = Math.min(top + 255, Math.ceil(Math.max(a[1], b[1], c[1])));
        for (let y = minY; y <= maxY; y++)
          for (let x = minX; x <= maxX; x++) {
            const wa =
              ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) /
              denominator;
            const wb =
              ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) /
              denominator;
            const wc = 1 - wa - wb;
            if (wa < -1e-8 || wb < -1e-8 || wc < -1e-8) continue;
            const z = wa * a[2] + wb * b[2] + wc * c[2];
            const offset = y * width + x;
            if (z <= depth[offset]) continue;
            depth[offset] = z;
            for (let channel = 0; channel < 3; channel++)
              pixels[offset * 3 + channel] = Math.round(color[channel] * shade);
          }
      }
    }
    const labelLimit = Math.floor((cellWidth - 40) / 12);
    text(part.spec.name, left + 20, top + 270, labelLimit);
    text(
      `QTY ${part.spec.quantity} - INDEPENDENT FRAMING`,
      left + 20,
      top + 294,
      labelLimit,
      1,
    );
  }
  return { image: png(width, height, pixels), width, height };
}
