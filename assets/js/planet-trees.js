/* ============================================================
   ULJO — the planet's trees (pass 105: shared by the game, world.js, and My Universe, about-world.js)

   The planet is one fused model from Meshy. Its yellow trees are taken out of it here, triangle by triangle, and one of
   its own firs is lifted out as a thing of its own, to be planted again: where the yellow trees stood, and all over
   the planet as a forest (the list of those places is written by the game and kept in assets/models/forest.json for
   My Universe, so both show the same forest).
   ============================================================ */

/* what the planet says about itself (planet.bin): here only the height of the ground along a direction */
export function makeGround(buf) {
  const dv = new DataView(buf), W = dv.getUint16(4, true), H = dv.getUint16(6, true), n = W * H;
  const tmin = dv.getFloat32(8, true), tstep = dv.getFloat32(12, true), T = new Uint8Array(buf, 28, n);
  const cl = (v, a, b) => (v < a ? a : v > b ? b : v);
  return (d) => {
    const fu = (Math.atan2(d.z, d.y) + Math.PI) / (2 * Math.PI) * W - .5, fv = Math.acos(cl(d.x, -1, 1)) / Math.PI * H - .5;
    const i0 = Math.floor(fu), j0 = cl(Math.floor(fv), 0, H - 1), j1 = Math.min(H - 1, j0 + 1), a = fu - i0, b = cl(fv - j0, 0, 1);
    const ia = ((i0 % W) + W) % W, ib = (ia + 1) % W;
    return tmin + ((T[j0 * W + ia] * (1 - a) + T[j0 * W + ib] * a) * (1 - b) + (T[j1 * W + ia] * (1 - a) + T[j1 * W + ib] * a) * b) * tstep;
  };
}

/* where the yellow trees stood round the camp (x, z on the lawn's map), how tall, which way round: a fir each */
export const YARD = [[-.1, -4.3, 1, .4], [-1.05, -1.05, .5, 2.1], [-6.5, 1.25, .92, 1.3], [-4.35, 2.4, .76, 3.9], [-6.5, -2.4, .9, 5.2], [-2.75, -8.25, .9, .9],
  [4.0, -8.4, 1, 2.6], [5.3, -7.4, .84, 4.4], [4.7, -9.4, .8, .2], [1.38, 7.2, .56, 3.3]];

/* From every yellow tree's leaves (orange, well above the ground) the cut spreads through what is joined to them and
   still off the ground (branches, trunk), never into green (a fir that touches it), blue (a roof, a rock) or the house;
   what is then left hanging in the air goes too. One fir that stands alone is lifted out the same way.
   g0: the planet's geometry (its index is replaced) · mt: its material (for its picture) · ground(dir) · R: the lawn's radius.
   Returns { geo, top, cut, tris } or null. */
export function swapTrees(THREE, g0, mt, ground, R) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z), UP = V(0, 1, 0);
  const at = (x, z) => { const d = Math.hypot(x, z); if (d < 1e-6) return V(0, 1, 0); const a = d / R; return V(Math.sin(a) * x / d, Math.cos(a), Math.sin(a) * z / d); };
  const pos = g0.attributes.position, uv = g0.attributes.uv, nor = g0.attributes.normal, idx = g0.index.array, N = pos.count, NT = idx.length / 3;
  try {
    const img = mt.map && mt.map.image; if (!img || !uv) return null;
    const S = 1024, cv = document.createElement('canvas'); cv.width = cv.height = S;
    const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, S, S);
    const px = cx.getImageData(0, 0, S, S).data, flip = mt.map.flipY;
    const FIRD = at(-2.15, 6.1), FIRC = Math.cos(1.7 / R);
    const hgt = new Float32Array(N), kind = new Uint8Array(N), wid = new Int32Array(N);      // kind: 1 orange · 2 green · 4 blue · 8 the house · 16 by the fir to copy
    const v = new THREE.Vector3(), d = new THREE.Vector3(), weld = new Map(); let nw = 0;
    for (let i = 0; i < N; i++) {
      const X = pos.getX(i), Y = pos.getY(i), Z = pos.getZ(i);
      const key = (Math.round(X * 1500) + 32768) * 4294967296 + (Math.round(Y * 1500) + 32768) * 65536 + (Math.round(Z * 1500) + 32768);
      let w = weld.get(key); if (w === undefined) { w = nw++; weld.set(key, w); } wid[i] = w;
      v.set(X, Y, Z); const rl = v.length(); d.copy(v).divideScalar(rl); hgt[i] = rl - ground(d);
      let u = uv.getX(i), t = uv.getY(i); u -= Math.floor(u); t -= Math.floor(t); if (flip) t = 1 - t;
      const o = (Math.min(S - 1, t * S | 0) * S + Math.min(S - 1, u * S | 0)) * 4, cr = px[o], cg = px[o + 1], cb = px[o + 2];
      const a = Math.acos(Math.min(1, d.y)), sn = Math.hypot(d.x, d.z) || 1e-9, mx = a * R * d.x / sn, mz = a * R * d.z / sn;
      kind[i] = (cr > 150 && cg > 80 && cg < 215 && cb < 110 && cr > cg * 1.12 ? 1 : 0) | (cg > cr * 1.05 && cg > cb * 1.05 && cg < 140 ? 2 : 0) | (cb > cr * 1.08 ? 4 : 0)
        | (d.y > 0 && mx > .95 && mx < 4.4 && mz > -5.4 && mz < -1.4 ? 8 : 0) | (d.dot(FIRD) > FIRC ? 16 : 0);
    }
    /* which triangles touch (points at the same spot are one point): only those with something off the ground */
    const HI = .22, tris = [], cntP = new Uint32Array(nw + 1);
    for (let t = 0; t < idx.length; t += 3) if (hgt[idx[t]] > HI || hgt[idx[t + 1]] > HI || hgt[idx[t + 2]] > HI) { tris.push(t); cntP[wid[idx[t]]]++; cntP[wid[idx[t + 1]]]++; cntP[wid[idx[t + 2]]]++; }
    const offP = new Uint32Array(nw + 1); for (let i = 0, a = 0; i <= nw; i++) { offP[i] = a; a += cntP[i] || 0; }
    const lst = new Uint32Array(tris.length * 3), fill = offP.slice();
    tris.forEach((t, n) => { for (let j = 0; j < 3; j++) lst[fill[wid[idx[t + j]]]++] = n; });
    const flood = (got, st, ok) => { while (st.length) { const n = st.pop(), t = tris[n]; for (let j = 0; j < 3; j++) { const w = wid[idx[t + j]]; for (let q = offP[w], e = offP[w] + cntP[w]; q < e; q++) { const m = lst[q]; if (!got[m] && ok(tris[m], m)) { got[m] = 1; st.push(m); } } } } return got; };
    const grow = (seed, ok) => { const got = new Uint8Array(tris.length), st = []; tris.forEach((t, n) => { if (seed(t)) { got[n] = 1; st.push(n); } }); return flood(got, st, ok); };
    const all = (t, f) => f(idx[t]) && f(idx[t + 1]) && f(idx[t + 2]), cnt = (t, f) => (f(idx[t]) ? 1 : 0) + (f(idx[t + 1]) ? 1 : 0) + (f(idx[t + 2]) ? 1 : 0);
    const yel = grow((t) => cnt(t, (i) => (kind[i] & 1) && !(kind[i] & 24)) >= 2 && all(t, (i) => hgt[i] > .7 && !(kind[i] & 24)),
      (t) => all(t, (i) => hgt[i] > HI && !(kind[i] & 30)));
    const fir = grow((t) => cnt(t, (i) => kind[i] & 2) >= 2 && all(t, (i) => hgt[i] > 1 && (kind[i] & 16)),
      (t) => all(t, (i) => hgt[i] > .15 && (kind[i] & 16)));
    /* what no longer reaches the ground through what remains */
    { const got = new Uint8Array(tris.length), st = [];
      tris.forEach((t, n) => { if (!yel[n] && (hgt[idx[t]] <= HI || hgt[idx[t + 1]] <= HI || hgt[idx[t + 2]] <= HI)) { got[n] = 1; st.push(n); } });
      flood(got, st, (t, m) => !yel[m]);
      tris.forEach((t, n) => { if (!yel[n] && !got[n]) yel[n] = 1; }); }
    /* the yellow trees leave the planet */
    const gone = new Uint8Array(NT); let ny = 0; tris.forEach((t, n) => { if (yel[n]) { gone[t / 3] = 1; ny++; } });
    const keep = new Uint32Array(idx.length - ny * 3); for (let t = 0, o = 0; t < idx.length; t += 3) if (!gone[t / 3]) { keep[o++] = idx[t]; keep[o++] = idx[t + 1]; keep[o++] = idx[t + 2]; }
    g0.setIndex(new THREE.BufferAttribute(keep, 1));
    /* the fir, as a thing of its own: its foot at the origin, standing along Y */
    const fp = [], fn = [], fu = [], fi = [], map = new Map(), e1 = V(0, 0, 0), e2 = V(0, 0, 0), ax = V(0, 0, 0); let nf = 0, low = 0;
    tris.forEach((t, n) => { if (fir[n]) for (let j = 0; j < 3; j++) { const i = idx[t + j]; if (hgt[i] < .7) { ax.add(v.fromBufferAttribute(pos, i)); low++; } } });
    if (!low) return null;
    ax.normalize(); e1.copy(ax).cross(Math.abs(ax.y) < .95 ? UP : V(1, 0, 0)).normalize(); e2.copy(ax).cross(e1);
    const foot = ax.clone().multiplyScalar(ground(ax)); let top = 0;
    tris.forEach((t, n) => { if (!fir[n]) return; for (let j = 0; j < 3; j++) { const i = idx[t + j]; let k = map.get(i);
      if (k === undefined) { k = nf++; map.set(i, k); v.fromBufferAttribute(pos, i).sub(foot); fp.push(v.dot(e1), v.dot(ax), v.dot(e2)); top = Math.max(top, v.dot(ax));
        if (nor) { d.fromBufferAttribute(nor, i); fn.push(d.dot(e1), d.dot(ax), d.dot(e2)); } fu.push(uv.getX(i), uv.getY(i)); }
      fi.push(k); } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(fu, 2));
    if (nor) g.setAttribute('normal', new THREE.Float32BufferAttribute(fn, 3)); else g.computeVertexNormals();
    g.setIndex(fi); g.computeBoundingSphere(); g.computeBoundingBox();
    return { geo: g, top, cut: ny, tris: fi.length / 3 };
  } catch (e) { console.warn('trees', e); return null; }
}

/* a light copy of the fir (about 3,400 triangles), for the forest */
export async function liteFir(THREE, geo, MeshoptSimplifier) {
  try {
    await MeshoptSimplifier.ready;
    const ia = new Uint32Array(geo.index.array), pa = new Float32Array(geo.attributes.position.array);
    const out = MeshoptSimplifier.simplify(ia, pa, 3, Math.min(ia.length, 1400 * 3), .25);
    if (out && out[0] && out[0].length >= 300) { const g = new THREE.BufferGeometry(); for (const n in geo.attributes) g.setAttribute(n, geo.attributes[n]); g.setIndex(new THREE.BufferAttribute(out[0], 1)); g.boundingSphere = geo.boundingSphere; g.boundingBox = geo.boundingBox; return g; }
  } catch (e) { console.warn('fir', e); }
  return geo;
}
