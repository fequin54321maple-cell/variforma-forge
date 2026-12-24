// Perfiles meridianos (z axial, r radial, mm) de mandril y preforma.
// Fuentes: .STP/.STEP, .DXF 1:1 o paramétrico. Todo local en el navegador.
import { type P2, densify } from "./geom";
import { extractStepProfile } from "./step";
import { parseDxf } from "./dxf";

export interface ZRProfile {
  pts: P2[]; // ordenados por z ascendente, z estrictamente creciente
  source: string;
  warnings: string[];
}

export interface AlignOpts { dz: number; flipZ: boolean; dxfY: "diameter" | "radius" }

export const DEFAULT_ALIGN: AlignOpts = { dz: 0, flipZ: false, dxfY: "diameter" };

/** Radio interpolado en z (extrapola con el valor del extremo). */
export function rAt(p: P2[], z: number): number {
  const n = p.length;
  if (!n) return NaN;
  if (z <= p[0].z) return p[0].r;
  if (z >= p[n - 1].z) return p[n - 1].r;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].z <= z) lo = m; else hi = m; }
  const a = p[lo], b = p[hi];
  const t = (z - a.z) / ((b.z - a.z) || 1);
  return a.r + (b.r - a.r) * t;
}

export function zRange(p: P2[]): { z0: number; z1: number } {
  let z0 = Infinity, z1 = -Infinity;
  for (const q of p) { if (q.z < z0) z0 = q.z; if (q.z > z1) z1 = q.z; }
  return { z0, z1 };
}

/** Convierte una nube de puntos en función r(z): para cada z toma el radio indicado. */
export function toFunction(pts: P2[], pick: "max" | "min", step = 0.25): P2[] {
  if (pts.length < 2) return pts.slice();
  const dense = densify(orderChain(pts), 0.1);
  const { z0, z1 } = zRange(dense);
  const n = Math.max(2, Math.ceil((z1 - z0) / step));
  const bins: number[] = new Array(n + 1).fill(NaN);
  for (const q of dense) {
    const k = Math.min(n, Math.max(0, Math.round(((q.z - z0) / ((z1 - z0) || 1)) * n)));
    const cur = bins[k];
    if (Number.isNaN(cur)) bins[k] = q.r;
    else bins[k] = pick === "max" ? Math.max(cur, q.r) : Math.min(cur, q.r);
  }
  const out: P2[] = [];
  for (let k = 0; k <= n; k++) if (!Number.isNaN(bins[k])) out.push({ z: z0 + ((z1 - z0) * k) / n, r: bins[k] });
  return out;
}

/** Ordena puntos sueltos encadenando por cercanía si vienen desordenados (aprox: por z). */
function orderChain(pts: P2[]): P2[] {
  return pts.slice().sort((a, b) => a.z - b.z || a.r - b.r);
}

function applyAlign(pts: P2[], a: AlignOpts): P2[] {
  let out = pts.map((p) => ({ z: a.flipZ ? -p.z : p.z, r: Math.abs(p.r) }));
  out.sort((x, y) => x.z - y.z);
  return out.map((p) => ({ z: p.z + a.dz, r: p.r }));
}

export type ProfileRole = "mandrel" | "preform";

/** Lee un STEP y devuelve el perfil de trabajo: mandril = superficie exterior del mandril; preforma = sección completa. */
export function profileFromStep(text: string, role: ProfileRole, a: AlignOpts, name = "STEP"): { work: ZRProfile; outer?: P2[]; inner?: P2[] } {
  const sp = extractStepProfile(text);
  const warnings = sp.warnings.slice();
  if (role === "mandrel") {
    // superficie de trabajo del mandril: envolvente exterior de la sección
    const env = toFunction(sp.loop, "max");
    return { work: { pts: applyAlign(env, a), source: name, warnings } };
  }
  const outer = toFunction(sp.outer.length > 2 ? sp.outer : sp.loop, "max");
  const inner = toFunction(sp.inner.length > 2 ? sp.inner : sp.loop, "min");
  return { work: { pts: applyAlign(outer, a), source: name, warnings }, outer: applyAlign(outer, a), inner: applyAlign(inner, a) };
}

/** Lee un DXF 1:1 (por defecto X_dxf = Z, Y_dxf = ØX) y devuelve todas sus polilíneas en (z, r). */
export function dxfPolylines(text: string, a: AlignOpts): P2[][] {
  const ents = parseDxf(text);
  const polys: P2[][] = [];
  for (const e of ents) {
    if (e.pts.length < 2) continue;
    polys.push(e.pts.map((p) => ({ z: p.x, r: a.dxfY === "diameter" ? p.y / 2 : p.y })));
  }
  return polys;
}

export function profileFromDxf(text: string, role: ProfileRole, a: AlignOpts, name = "DXF"): { work: ZRProfile; outer?: P2[]; inner?: P2[] } {
  const polys = dxfPolylines(text, { ...a, dz: 0, flipZ: false });
  if (!polys.length) throw new Error("El DXF no contiene líneas, arcos o polilíneas legibles.");
  const warnings: string[] = [];
  const all = polys.flat().map((p) => ({ z: p.z, r: Math.abs(p.r) }));
  if (role === "mandrel") {
    const env = toFunction(all, "max");
    return { work: { pts: applyAlign(env, a), source: name, warnings } };
  }
  // preforma: si hay dos niveles de radio (interior y exterior) se separan
  const outer = toFunction(all, "max");
  const inner = toFunction(all, "min");
  let sep = 0;
  for (const q of outer) sep = Math.max(sep, q.r - rAt(inner, q.z));
  if (polys.length >= 2 && sep > 0.8) {
    return { work: { pts: applyAlign(outer, a), source: name, warnings }, outer: applyAlign(outer, a), inner: applyAlign(inner, a) };
  }
  warnings.push("El DXF de preforma trae un solo perfil: se toma como cara exterior.");
  return { work: { pts: applyAlign(outer, a), source: name, warnings }, outer: applyAlign(outer, a) };
}

// ---------------- Paramétrico ----------------
export interface MandrelParam {
  zBase: number;     // cara base trasera (Z=0 normalmente)
  length: number;    // largo Z del mandril
  dBase: number;     // Ø en la base
  dNose: number;     // Ø en la nariz (frente)
  lipD: number;      // Ø del escalón/pestaña trasera (0 = sin escalón)
  lipLen: number;    // largo del escalón trasero
}

export const DEFAULT_MANDREL: MandrelParam = { zBase: 0, length: 250, dBase: 452, dNose: 438, lipD: 470, lipLen: 14 };

export function mandrelParametric(m: MandrelParam): P2[] {
  const z0 = m.zBase, z1 = m.zBase + m.length;
  const rb = m.dBase / 2, rn = m.dNose / 2;
  const pts: P2[] = [];
  const zLip = z0 + Math.max(0, m.lipLen);
  if (m.lipD > 0 && m.lipLen > 0) {
    pts.push({ z: z0, r: m.lipD / 2 });
    pts.push({ z: zLip, r: m.lipD / 2 });
    pts.push({ z: zLip + 3, r: rb + (rn - rb) * (3 / m.length) });
  } else {
    pts.push({ z: z0, r: rb });
  }
  const za = pts[pts.length - 1].z;
  const n = 60;
  for (let k = 1; k <= n; k++) {
    const z = za + ((z1 - za) * k) / n;
    pts.push({ z, r: rb + (rn - rb) * ((z - z0) / m.length) });
  }
  return pts;
}

export interface PreformParam {
  zStart: number;    // inicio del barril de la preforma
  length: number;    // largo inicial del barril
  thickness: number; // espesor inicial de barril
  frontThick: number;// espesor en el frente (si difiere, transición)
}

export const DEFAULT_PREFORM: PreformParam = { zStart: 14, length: 118, thickness: 15, frontThick: 15 };

/** Cara exterior inicial de la preforma = mandril + espesor. */
export function preformParametric(p: PreformParam, mandrel: P2[]): { inner: P2[]; outer: P2[] } {
  const inner: P2[] = [], outer: P2[] = [];
  const n = 160;
  for (let k = 0; k <= n; k++) {
    const u = k / n;
    const z = p.zStart + p.length * u;
    const t = p.thickness + (p.frontThick - p.thickness) * Math.max(0, (u - 0.75) / 0.25);
    const rm = rAt(mandrel, z);
    inner.push({ z, r: rm });
    outer.push({ z, r: rm + t });
  }
  return { inner, outer };
}
