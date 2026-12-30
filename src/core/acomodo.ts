// Acomodo fácil de mandril y preforma/casting respecto a la trayectoria NC.
// Solo geometría: nunca modifica el programa NC.
import type { P2 } from "./geom";

export interface ContactSample { z: number; rc: number; nose: number }
export interface ContactEnv {
  ok: boolean;
  samples: ContactSample[];
  /** Envolvente inferior de contacto por mm de Z (lo más cercano al eje). */
  bins: Map<number, number>;
  z0: number; z1: number;
  /** Ø máximo del centro de nariz en cortes. */
  diaMax: number;
}

export interface RawInfo {
  yMin: number; yMax: number;
  xMin: number; xMax: number;
  n: number;
}

export interface MandrelFit {
  ok: boolean;
  reliable: boolean;
  flipZ: boolean;
  dz: number;
  score: number;
  minW: number;
  meanW: number;
  stdW: number;
  overlap: number;
  msg?: string;
}

export interface SeatFit {
  ok: boolean;
  reliable: boolean;
  flipZ: boolean;
  dz: number;
  score: number;
  meanGap: number;
  minGap: number;
  overlap: number;
  msg?: string;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Radio de la superficie exterior del mandril en z (NaN fuera). pts ordenados por z creciente. */
export function rInProfile(p: P2[], z: number): number {
  const n = p.length;
  if (n < 2) return NaN;
  if (z < p[0].z - 1e-6 || z > p[n - 1].z + 1e-6) return NaN;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].z <= z) lo = m; else hi = m; }
  const a = p[lo], b = p[hi];
  const t = (z - a.z) / ((b.z - a.z) || 1);
  return a.r + (b.r - a.r) * t;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const u = L < 1e-12 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
  return Math.hypot(px - (ax + dx * u), py - (ay + dy * u));
}

/**
 * Punto de contacto del rodillo con la pieza: punto del círculo de nariz más cercano al mandril.
 * Devuelve null si el rodillo no está cerca del mandril (acercamientos, salidas).
 */
export function contactPoint(cz: number, cr: number, nose: number, mandrel: P2[]): { z: number; r: number } | null {
  if (mandrel.length < 2) return null;
  let bd = Infinity, bz = cz, br = cr;
  for (let i = 1; i < mandrel.length; i++) {
    const a = mandrel[i - 1], b = mandrel[i];
    const dx = b.z - a.z, dy = b.r - a.r, L = dx * dx + dy * dy;
    const u = L < 1e-12 ? 0 : Math.max(0, Math.min(1, ((cz - a.z) * dx + (cr - a.r) * dy) / L));
    const qz = a.z + dx * u, qr = a.r + dy * u;
    const d = Math.hypot(cz - qz, cr - qr);
    if (d < bd) { bd = d; bz = qz; br = qr; }
  }
  void segDist;
  if (!Number.isFinite(bd) || bd < 1e-6) return null;
  if (bd - nose > 30) return null; // lejos de la pieza
  return { z: cz + ((bz - cz) / bd) * nose, r: cr + ((br - cr) / bd) * nose };
}

export function buildContactEnv(samples: ContactSample[]): ContactEnv {
  const bins = new Map<number, number>();
  let z0 = Infinity, z1 = -Infinity, diaMax = 0;
  for (const s of samples) {
    if (!Number.isFinite(s.z) || !Number.isFinite(s.rc)) continue;
    z0 = Math.min(z0, s.z); z1 = Math.max(z1, s.z);
    diaMax = Math.max(diaMax, 2 * (s.rc + s.nose));
    const k = Math.round(s.z);
    const prev = bins.get(k);
    if (prev === undefined || s.rc < prev) bins.set(k, s.rc);
  }
  return { ok: bins.size >= 10 && diaMax > 20, samples, bins, z0, z1, diaMax };
}

/** Perfil de mandril en su propio sistema (z creciente), con flip aplicado. */
export function flippedProfile(p: P2[], flipZ: boolean): P2[] {
  if (!flipZ) return p.slice().sort((a, b) => a.z - b.z);
  return p.map((q) => ({ z: -q.z, r: q.r })).sort((a, b) => a.z - b.z);
}

/**
 * Busca ΔZ (y Voltear Z) para que el mandril quede bajo la envolvente de contacto,
 * con pared razonable y sin penetración. mandrel0: perfil SIN ΔZ ni ΔX aplicados.
 */
export function fitMandrelToContact(mandrel0: P2[], env: ContactEnv): MandrelFit {
  const fail = (msg: string): MandrelFit => ({ ok: false, reliable: false, flipZ: false, dz: 0, score: Infinity, minW: 0, meanW: 0, stdW: 0, overlap: 0, msg });
  if (!env.ok) return fail("Carga un programa NC con cortes para acomodar el mandril.");
  if (mandrel0.length < 2) return fail("No hay perfil de mandril.");
  const keys = [...env.bins.keys()].sort((a, b) => a - b);
  let best: MandrelFit | null = null;
  for (const flipZ of [false, true]) {
    const m = flippedProfile(mandrel0, flipZ);
    const rMax = Math.max(...m.map((p) => p.r));
    const mz0 = m[0].z, mz1 = m[m.length - 1].z;
    const evalDz = (dz: number) => {
      const walls: number[] = [];
      for (const k of keys) {
        const rm = rInProfile(m, k - dz);
        if (!Number.isFinite(rm) || rm < rMax * 0.35) continue;
        walls.push(env.bins.get(k)! - rm);
      }
      if (walls.length < Math.max(15, keys.length * 0.42)) return null;
      const minW = Math.min(...walls);
      const meanW = walls.reduce((a, b) => a + b, 0) / walls.length;
      const stdW = Math.sqrt(walls.reduce((a, b) => a + (b - meanW) ** 2, 0) / walls.length);
      const pen = (minW < 1.0 ? (1.0 - minW) * 25 : 0) + (meanW < 2 ? (2 - meanW) * 5 : 0) + (meanW > 14 ? (meanW - 14) * 2 : 0);
      return { score: stdW + pen, minW, meanW, stdW, overlap: walls.length / keys.length };
    };
    const dzStart = Math.floor(env.z0 - mz1) - 2, dzEnd = Math.ceil(env.z1 - mz0) + 2;
    let lBest: ReturnType<typeof evalDz> = null, lDz = dzStart;
    for (let dz = dzStart; dz <= dzEnd; dz += 2) {
      const r = evalDz(dz);
      if (r && (!lBest || r.score < lBest.score)) { lBest = r; lDz = dz; }
    }
    if (!lBest) continue;
    for (let dz = lDz - 3; dz <= lDz + 3 + 1e-9; dz += 0.25) {
      const r = evalDz(dz);
      if (r && (!best || r.score < best.score - 1e-9)) best = { ok: true, reliable: false, flipZ, dz: r3(dz), ...r };
    }
  }
  if (!best) return fail("No hay suficiente traslape entre el mandril y la trayectoria.");
  best.reliable = best.overlap >= 0.45 && best.stdW <= 5.5 && best.minW >= 0.5;
  return best;
}

export interface SectionEnv { z0: number; z1: number; dMax: number; lo: Map<number, number>; hi: Map<number, number> }

/** Envolventes inferior/superior (en Ø) de una sección por mm de Z. pts en (z, Ø). */
export function sectionEnv(pts: { z: number; d: number }[], closed: boolean): SectionEnv {
  const lo = new Map<number, number>(), hi = new Map<number, number>();
  let z0 = Infinity, z1 = -Infinity, dMax = -Infinity;
  const n = pts.length;
  const lim = closed ? n : n - 1;
  for (let i = 0; i < lim; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    z0 = Math.min(z0, a.z, b.z); z1 = Math.max(z1, a.z, b.z);
    dMax = Math.max(dMax, a.d, b.d);
    const k0 = Math.ceil(Math.min(a.z, b.z)), k1 = Math.floor(Math.max(a.z, b.z));
    const put = (k: number, d: number) => {
      const c0 = lo.get(k); if (c0 === undefined || d < c0) lo.set(k, d);
      const c1 = hi.get(k); if (c1 === undefined || d > c1) hi.set(k, d);
    };
    if (k0 > k1) { put(Math.round((a.z + b.z) / 2), (a.d + b.d) / 2); continue; }
    for (let k = k0; k <= k1; k++) {
      const t = Math.abs(b.z - a.z) < 1e-6 ? 0.5 : (k - a.z) / (b.z - a.z);
      put(k, a.d + t * (b.d - a.d));
    }
  }
  return { z0, z1, dMax, lo, hi };
}

/**
 * Asienta la preforma/casting sobre el mandril: compara la pared interior del barril
 * (Ø interior) con la superficie del mandril ya colocado. pre: sección en (z, Ø) SIN ΔZ.
 * mandrel: perfil colocado (z mundo, r).
 */
export function seatPreformOnMandrel(preChains: { pts: { z: number; d: number }[]; closed: boolean }[], mandrel: P2[], mandrelDxDia = 0): SeatFit {
  const fail = (msg: string): SeatFit => ({ ok: false, reliable: false, flipZ: false, dz: 0, score: Infinity, meanGap: 0, minGap: 0, overlap: 0, msg });
  if (mandrel.length < 2) return fail("No hay mandril.");
  if (!preChains.length) return fail("No hay preforma.");
  const mWorld = new Map<number, number>();
  const md = mandrel.slice().sort((a, b) => a.z - b.z);
  const mz0 = Math.ceil(md[0].z), mz1 = Math.floor(md[md.length - 1].z);
  const mDiaMax = 2 * Math.max(...md.map((p) => p.r));
  for (let k = mz0; k <= mz1; k++) {
    const r = rInProfile(md, k);
    if (Number.isFinite(r)) mWorld.set(k, 2 * r + mandrelDxDia);
  }
  let best: SeatFit | null = null;
  for (const flipZ of [false, true]) {
    const chains = preChains.map((c) => ({ closed: c.closed, pts: flipZ ? c.pts.map((p) => ({ z: -p.z, d: p.d })) : c.pts }));
    const all = chains.flatMap((c) => c.pts);
    if (all.length < 3) continue;
    // envolvente combinada
    const lo = new Map<number, number>();
    let dMax = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const c of chains) {
      const e = sectionEnv(c.pts, c.closed);
      dMax = Math.max(dMax, e.dMax); z0 = Math.min(z0, e.z0); z1 = Math.max(z1, e.z1);
      e.lo.forEach((v, k) => { const p = lo.get(k); if (p === undefined || v < p) lo.set(k, v); });
    }
    const pick = (frac: number) => [...lo.entries()].filter(([, v]) => v > dMax * frac);
    let barrel = pick(0.55);
    if (barrel.length < 8) barrel = pick(0.2);
    if (barrel.length < 6) continue;
    const evalDz = (dz: number) => {
      const gaps: number[] = [];
      for (const [zc, cIn] of barrel) {
        const mw = mWorld.get(Math.round(zc + dz));
        if (mw === undefined || mw < mDiaMax * 0.45) continue;
        gaps.push((cIn - mw) / 2);
      }
      if (gaps.length < Math.max(8, barrel.length * 0.5)) return null;
      const minGap = Math.min(...gaps);
      const meanAbs = gaps.reduce((a, b) => a + Math.abs(b), 0) / gaps.length;
      const meanGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const pen = minGap < -2 ? (-2 - minGap) * 8 : 0;
      return { score: meanAbs + pen, meanGap, minGap, overlap: gaps.length / barrel.length };
    };
    const dzStart = Math.floor(md[0].z - z1) - 2, dzEnd = Math.ceil(md[md.length - 1].z - z0) + 2;
    let lBest: ReturnType<typeof evalDz> = null, lDz = dzStart;
    for (let dz = dzStart; dz <= dzEnd; dz += 2) {
      const r = evalDz(dz);
      if (r && (!lBest || r.score < lBest.score)) { lBest = r; lDz = dz; }
    }
    if (!lBest) continue;
    for (let dz = lDz - 3; dz <= lDz + 3 + 1e-9; dz += 0.25) {
      const r = evalDz(dz);
      if (r && (!best || r.score < best.score - 1e-9)) best = { ok: true, reliable: false, flipZ, dz: r3(dz), ...r };
    }
  }
  if (!best) return fail("No se encontró traslape entre la preforma y el mandril.");
  best.reliable = best.overlap >= 0.5 && best.score <= 6;
  return best;
}

/** Detecta si el DXF viene debajo del eje y si su Y está en radio o diámetro. */
export function detectOrientation(raw: RawInfo | null, refDiaMax: number): { below: boolean; radius: boolean | null; maxAbs: number } {
  if (!raw || !raw.n) return { below: false, radius: null, maxAbs: 0 };
  const below = (raw.yMax <= 5 && raw.yMin < -10) || (Math.abs(raw.yMin) > 2 * Math.max(0, raw.yMax) && raw.yMin < -10);
  const maxAbs = below ? Math.abs(raw.yMin) : Math.max(0, raw.yMax);
  let radius: boolean | null = null;
  if (refDiaMax > 50 && maxAbs > 5) {
    const errDia = Math.abs(maxAbs - refDiaMax) / refDiaMax;
    const errRad = Math.abs(2 * maxAbs - refDiaMax) / refDiaMax;
    radius = errRad < errDia * 0.65;
  }
  return { below, radius, maxAbs };
}
