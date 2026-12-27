// Conversión de contornos DXF a paredes radiales mediante cortes exactos Z = constante.
import type { P2 } from "./geom";

export interface DxfChain { pts: P2[]; closed: boolean }
interface Seg { a: P2; b: P2 }

const distance = (a: P2, b: P2) => Math.hypot(a.z - b.z, a.r - b.r);

function extent(pts: P2[]) {
  let z0 = Infinity, z1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (const p of pts) {
    z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    r0 = Math.min(r0, p.r); r1 = Math.max(r1, p.r);
  }
  return { z0, z1, r0, r1 };
}

function dedupe(pts: P2[]): P2[] {
  const out: P2[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.z) || !Number.isFinite(p.r)) continue;
    const q = out[out.length - 1];
    if (!q || distance(p, q) > 1e-9) out.push({ z: p.z, r: p.r });
  }
  return out;
}

/** Une líneas y arcos sueltos por sus extremos, sin reordenar los vértices por Z. */
export function joinDxfChains(input: DxfChain[], warnings: string[]): DxfChain[] {
  const chains = input.map(c => ({ pts: dedupe(c.pts), closed: c.closed })).filter(c => c.pts.length >= 2);
  const all = chains.flatMap(c => c.pts);
  if (!all.length) return [];
  const b = extent(all);
  const size = Math.max(b.z1 - b.z0, b.r1 - b.r0, 1);
  const tol = Math.max(1e-4, Math.min(0.05, size * 1e-4));

  for (const c of chains) {
    if (c.pts.length >= 3 && distance(c.pts[0], c.pts[c.pts.length - 1]) <= tol) c.closed = true;
  }
  const result = chains.filter(c => c.closed);
  const open = chains.filter(c => !c.closed);
  const used = new Array<boolean>(open.length).fill(false);

  // Índice espacial de extremos para unir DXF formados por muchas entidades LINE.
  const cell = Math.max(tol, 1e-4);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => x + "," + y;
  open.forEach((c, i) => {
    for (const p of [c.pts[0], c.pts[c.pts.length - 1]]) {
      const k = key(Math.floor(p.z / cell), Math.floor(p.r / cell));
      const arr = grid.get(k);
      if (arr) arr.push(i); else grid.set(k, [i]);
    }
  });

  const find = (p: P2): { i: number; reverse: boolean } | null => {
    const x = Math.floor(p.z / cell), y = Math.floor(p.r / cell);
    let best: { i: number; reverse: boolean } | null = null;
    let bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of grid.get(key(x + dx, y + dy)) || []) {
        if (used[i]) continue;
        const c = open[i].pts;
        const d0 = distance(p, c[0]), d1 = distance(p, c[c.length - 1]);
        if (d0 <= tol && d0 < bd) { bd = d0; best = { i, reverse: false }; }
        if (d1 <= tol && d1 < bd) { bd = d1; best = { i, reverse: true }; }
      }
    }
    return best;
  };

  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let pts = open[i].pts.slice();
    for (let side = 0; side < 2; side++) {
      while (true) {
        if (pts.length >= 3 && distance(pts[0], pts[pts.length - 1]) <= tol) break;
        const m = find(pts[pts.length - 1]);
        if (!m) break;
        used[m.i] = true;
        const next = m.reverse ? open[m.i].pts.slice().reverse() : open[m.i].pts;
        for (let k = 1; k < next.length; k++) pts.push(next[k]);
      }
      pts.reverse();
    }
    pts = dedupe(pts);
    let closed = pts.length >= 3 && distance(pts[0], pts[pts.length - 1]) <= tol;
    if (!closed && pts.length >= 3) {
      const cb = extent(pts);
      const cs = Math.max(cb.z1 - cb.z0, cb.r1 - cb.r0);
      const gap = distance(pts[0], pts[pts.length - 1]);
      // Solo cerrar automáticamente una abertura muy pequeña; conservar perfiles abiertos.
      if (gap <= Math.min(1, cs * 0.005) && Math.abs(area(pts)) > 0.05 * (cb.z1 - cb.z0) * (cb.r1 - cb.r0)) {
        closed = true;
        warnings.push("DXF: se cerró una abertura pequeña de " + gap.toFixed(3) + " mm en el contorno.");
      }
    }
    result.push({ pts, closed });
  }
  for (const c of result) {
    if (c.closed && c.pts.length > 1 && distance(c.pts[0], c.pts[c.pts.length - 1]) <= tol) c.pts.pop();
  }
  return result;
}

function area(p: P2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a.z * b.r - b.z * a.r;
  }
  return s / 2;
}

/** Filtro conservador: quita micro-dientes aislados sin redondear escalones reales. */
function removeMicroTeeth(p: P2[], amplitude: number, width: number): P2[] {
  const out = p.map(q => ({ ...q }));
  if (p.length < 5) return out;
  for (let i = 1; i < p.length - 1; i++) {
    // Probar ventanas desde la más pequeña para eliminar dientes de pocos píxeles.
    let fixed = false;
    for (let span = 1; span <= 4 && !fixed; span++) {
      const aIdx = Math.max(0, i - span), bIdx = Math.min(p.length - 1, i + span);
      if (p[bIdx].z - p[aIdx].z > width * 2) break;
      const a = out[aIdx], b = p[bIdx];
      const dz = b.z - a.z;
      if (dz <= 1e-9 || Math.abs(b.r - a.r) > amplitude) continue;
      let maxPos = 0, maxNeg = 0;
      for (let k = aIdx + 1; k < bIdx; k++) {
        const base = a.r + (b.r - a.r) * (p[k].z - a.z) / dz;
        const d = p[k].r - base;
        maxPos = Math.max(maxPos, d); maxNeg = Math.max(maxNeg, -d);
      }
      const dev = Math.max(maxPos, maxNeg);
      if (dev < 1e-5 || dev > amplitude) continue;
      // Requiere que la señal vuelva: un escalón monotónico no se modifica.
      let up = false, down = false;
      for (let k = aIdx + 1; k <= bIdx; k++) {
        const prev = k - 1 === aIdx ? a.r : p[k - 1].r;
        const d = p[k].r - prev;
        if (d > amplitude * 0.08) up = true;
        if (d < -amplitude * 0.08) down = true;
      }
      if (!up || !down) continue;
      // El punto actual debe ser un extremo local.
      const cur = p[i].r;
      const base = a.r + (b.r - a.r) * (p[i].z - a.z) / dz;
      if (Math.abs(cur - base) < dev * 0.65) continue;
      // Comprobar continuidad exterior para no recortar la esquina de un escalón.
      const before = p[Math.max(0, aIdx - 1)], after = p[Math.min(p.length - 1, bIdx + 1)];
      if (Math.abs(before.r - a.r) > amplitude || Math.abs(after.r - b.r) > amplitude) continue;
      for (let k = aIdx + 1; k < bIdx; k++) {
        out[k].r = a.r + (b.r - a.r) * (p[k].z - a.z) / dz;
      }
      i = bIdx - 1;
      fixed = true;
    }
  }
  return out;
}

export interface DxfSection {
  inner: P2[];
  outer: P2[];
  closed: boolean;
  hasInner: boolean;
}

export function sectionDxf(input: DxfChain[], warnings: string[]): DxfSection | null {
  const chains = joinDxfChains(input, warnings);
  if (!chains.length) return null;

  // Si hay contornos cerrados, las líneas abiertas adicionales suelen ser ejes o cotas.
  const closedChains = chains.filter(c => c.pts.length >= 3 && c.closed && Math.abs(area(c.pts)) > 1e-8);
  let active = chains;
  if (closedChains.length) {
    active = closedChains;
    if (closedChains.length < chains.length) warnings.push("DXF: se ignoraron líneas abiertas adicionales (ejes o cotas) junto al contorno cerrado.");
  }
  const all = active.flatMap(c => c.pts);
  const b = extent(all);
  const L = b.z1 - b.z0;
  if (!(L > 1e-9)) return null;

  // Reflejar una sección dibujada completamente bajo el eje antes de cortar.
  const sign = b.r1 <= 0 ? -1 : 1;
  const segs: Seg[] = [];
  for (const c of active) {
    const p = c.pts;
    const count = c.closed ? p.length : p.length - 1;
    for (let i = 0; i < count; i++) {
      const a = p[i], q = p[(i + 1) % p.length];
      segs.push({ a: { z: a.z, r: sign * a.r }, b: { z: q.z, r: sign * q.r } });
    }
  }

  const n = Math.max(2, Math.min(6000, Math.ceil(L / 0.25)));
  const step = L / n;
  const buckets: number[][] = Array.from({ length: n + 1 }, () => []);
  const bucket = (z: number) => Math.max(0, Math.min(n, Math.floor((z - b.z0) / L * n)));
  segs.forEach((s, i) => {
    const lo = bucket(Math.min(s.a.z, s.b.z)), hi = bucket(Math.max(s.a.z, s.b.z));
    for (let k = lo; k <= hi; k++) buckets[k].push(i);
  });

  const hitsAt = (z: number): number[] => {
    const hits: number[] = [];
    for (const i of buckets[bucket(z)]) {
      const { a, b: q } = segs[i];
      const lo = Math.min(a.z, q.z), hi = Math.max(a.z, q.z);
      if (z < lo || z > hi) continue;
      if (hi - lo <= 1e-12) {
        hits.push(Math.abs(a.r), Math.abs(q.r));
        if (a.r * q.r < 0) hits.push(0);
      } else {
        const t = (z - a.z) / (q.z - a.z);
        hits.push(Math.abs(a.r + t * (q.r - a.r)));
      }
    }
    return hits;
  };

  const eps = Math.min(step * 0.02, L * 1e-6);
  const samples = new Set<number>();
  for (let k = 1; k < n; k++) samples.add(b.z0 + k * step);
  samples.add(b.z0 + eps);
  samples.add(b.z1 - eps);

  // Conservar escalones: muestrear a ambos lados de cada cambio brusco.
  const radial = Math.max(b.r1 - b.r0, 1e-6);
  const steps: Seg[] = segs.filter(s => {
    const dz = Math.abs(s.b.z - s.a.z), dr = Math.abs(s.b.r - s.a.r);
    return dr > Math.max(0.4, radial * 0.015) && dz <= step && dr > dz * 4;
  });
  if (steps.length <= 1000) {
    for (const s of steps) {
      for (const z of [Math.min(s.a.z, s.b.z) - eps, Math.min(s.a.z, s.b.z), Math.max(s.a.z, s.b.z), Math.max(s.a.z, s.b.z) + eps]) {
        if (z <= b.z0 + eps || z >= b.z1 - eps) continue;
        // No evaluar exactamente sobre una cara vertical: mezclaría sus dos extremos.
        if (Math.abs(s.b.z - s.a.z) <= 1e-12 && Math.abs(z - s.a.z) <= 1e-12) continue;
        samples.add(z);
      }
    }
  }
  const zs = [...samples].sort((x, y) => x - y);
  const unique: number[] = [];
  for (const z of zs) if (!unique.length || z - unique[unique.length - 1] > 1e-8) unique.push(z);

  const inner: P2[] = [], outer: P2[] = [];
  let missing = 0;
  for (const z of unique) {
    const h = hitsAt(z);
    if (!h.length || (closedChains.length && h.length < 2)) { missing++; continue; }
    let lo = Infinity, hi = -Infinity;
    for (const v of h) { if (v < lo) lo = v; if (v > hi) hi = v; }
    inner.push({ z, r: lo });
    outer.push({ z, r: hi });
  }
  if (outer.length < 2) return null;

  // Extender hasta los extremos axiales reales usando el corte interior más cercano.
  for (const p of [inner, outer]) {
    p.unshift({ z: b.z0, r: p[0].r });
    p.push({ z: b.z1, r: p[p.length - 1].r });
  }
  if (missing) warnings.push("DXF: se interpolaron " + missing + " cortes sin intersección completa.");

  const amplitude = Math.min(0.6, Math.max(0.08, Math.min(L, radial) * 0.008));
  const width = Math.min(1.5, Math.max(step * 3, Math.min(L * 0.008, 1.5)));
  let fi = removeMicroTeeth(inner, amplitude, width);
  let fo = removeMicroTeeth(outer, amplitude, width);
  for (let i = 0; i < fi.length; i++) {
    if (fi[i].r > fo[i].r) { fi[i] = { ...inner[i] }; fo[i] = { ...outer[i] }; }
  }

  let separated = 0;
  for (let i = 0; i < fi.length; i++) if (fo[i].r - fi[i].r > 0.4) separated++;
  const hasInner = (closedChains.length > 0 || active.length >= 2) && separated > fi.length * 0.25;
  return { inner: fi, outer: fo, closed: closedChains.length > 0, hasInner };
}
