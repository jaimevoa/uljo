// The land data of the planet, read the same way assets/js/world.js reads it (planet.bin grids + planet.json).
// Directions are unit vectors [x, y, z] from the planet's centre; +Y is the campfire pole.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function loadLand(root = ROOT) {
  const buf = fs.readFileSync(path.join(root, 'assets/models/planet.bin'));
  const info = JSON.parse(fs.readFileSync(path.join(root, 'assets/models/planet.json'), 'utf8'));
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const W = dv.getUint16(4, true), H = dv.getUint16(6, true), n = W * H;
  const tmin = dv.getFloat32(8, true), tstep = dv.getFloat32(12, true), hstep = dv.getFloat32(16, true), smin = dv.getFloat32(20, true), sstep = dv.getFloat32(24, true);
  const T = buf.subarray(28, 28 + n), HU = buf.subarray(28 + n, 28 + 2 * n), SD = buf.subarray(28 + 2 * n, 28 + 3 * n), KD = buf.subarray(28 + 3 * n, 28 + 4 * n);
  const R = info.R;
  const fuv = (d) => [(Math.atan2(d[2], d[1]) + Math.PI) / (2 * Math.PI) * W - .5, Math.acos(clamp(d[0], -1, 1)) / Math.PI * H - .5];
  const tap = (A, d) => {
    const [fu, fv] = fuv(d);
    const i0 = Math.floor(fu), j0 = clamp(Math.floor(fv), 0, H - 1), j1 = Math.min(H - 1, j0 + 1), a = fu - i0, b = clamp(fv - j0, 0, 1);
    const ia = ((i0 % W) + W) % W, ib = (ia + 1) % W;
    return (A[j0 * W + ia] * (1 - a) + A[j0 * W + ib] * a) * (1 - b) + (A[j1 * W + ia] * (1 - a) + A[j1 * W + ib] * a) * b;
  };
  const cell = (d) => { const [fu, fv] = fuv(d); return clamp(Math.round(fv), 0, H - 1) * W + (((Math.round(fu) % W) + W) % W); };
  const dirOf = (c) => { const j = Math.floor(c / W), i = c - j * W, th = (j + .5) / H * Math.PI, ph = (i + .5) / W * 2 * Math.PI - Math.PI; return [Math.cos(th), Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph)]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const lakes = info.lakes.map((l) => ({ c: l.c, e1: l.e1, e2: cross(l.c, l.e1), rim: l.rim, level: l.level || R }));
  /* metres inside a lake's rim (negative on land); .lake = which one */
  function lakeAt(d) {
    let bd = -1e9; lakeAt.lake = lakes[0];
    for (const L of lakes) {
      const dd = dot(d, L.c); if (dd < .3) continue;
      const N = L.rim.length, a = ((Math.atan2(dot(d, L.e2), dot(d, L.e1)) / 6.283185 + 1) % 1) * N, i0 = Math.floor(a) % N, f = a - Math.floor(a);
      const inside = L.rim[i0] * (1 - f) + L.rim[(i0 + 1) % N] * f - Math.acos(Math.min(1, dd)) * R;
      if (inside > bd) { bd = inside; lakeAt.lake = L; }
    }
    return bd;
  }
  /* world.js at(x, z): metres east / metres toward the title camera, on the lawn's dome */
  const at = (x, z) => { const d = Math.hypot(x, z); if (d < 1e-6) return [0, 1, 0]; const a = d / R; return [Math.sin(a) * x / d, Math.cos(a), Math.sin(a) * z / d]; };
  /* inverse of at(): map coordinates of a direction */
  const mapOf = (d) => { const a = Math.acos(clamp(d[1], -1, 1)), s = Math.hypot(d[0], d[2]) || 1; return [a * R * d[0] / s, a * R * d[2] / s]; };
  return { W, H, n, T, HU, SD, KD, R, tmin, tstep, hstep, smin, sstep, info, lakes, lakeAt, at, mapOf, cell, dirOf, dot, cross,
    ground: (d) => tmin + tap(T, d) * tstep, hullH: (d) => tap(HU, d) * hstep, free: (d) => smin + tap(SD, d) * sstep, kind: (d) => KD[cell(d)],
    trail: info.trail, portal: info.portal,
    /* metres per cell at a grid row (the grid's poles are on ±X) */
    cellSize: (j) => [2 * Math.PI * R * Math.sin((j + .5) / H * Math.PI) / W, Math.PI * R / H] };
}
export const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
/* geodesic distance in metres on the R-sphere */
export const arc = (a, b, R) => Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * R;
