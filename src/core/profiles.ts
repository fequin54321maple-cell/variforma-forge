// Perfiles meridianos (z axial, r radial, mm) de mandril y preforma.
// Fuentes: .STP/.STEP, .DXF 1:1 o paramétrico. Todo local en el navegador.
import { type P2, densify } from "./geom";
import { extractStepProfile } from "./step";
import { parseDxf } from "./dxf";
import { sectionDxf } from "./dxfSection";

export interface ZRProfile {
  pts: P2[]; // ordenados por z ascendente, z estrictamente creciente
  source: string;
  warnings: string[];
}

export interface AlignOpts { dz: number; flipZ: boolean; dxfY: "diameter" | "radius"; dDia?: number }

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
export function toFunction(pts: P2[], pick: "max" | "min", step = 0.25, ordered = false): P2[] {
  if (pts.length < 2) return pts.slice();
  // ordered=true: respeta el orden original de la polilínea (contornos cerrados de mandril con cara frontal
  // que regresa hacia el eje); ordenar por z conectaría la pared exterior con el regreso interior y crearía una zanja.
  const dense = densify(ordered ? pts.slice() : orderChain(pts), 0.1);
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

export function applyAlign(pts: P2[], a: AlignOpts): P2[] {
  let out = pts.map((p) => ({ z: a.flipZ ? -p.z : p.z, r: Math.abs(p.r) }));
  out.sort((x, y) => x.z - y.z);
  const dr = (a.dDia || 0) / 2;
  return out.map((p) => ({ z: p.z + a.dz, r: dr === 0 ? p.r : Math.max(0, p.r + dr) }));
}

export type ProfileRole = "mandrel" | "preform";

/** ¿La sección tiene pared interior y exterior claramente separadas (p. ej. un rin)? */
export function wallsSeparated(inner: P2[] | undefined, outer: P2[] | undefined): boolean {
  if (!inner || !outer || inner.length < 3 || outer.length < 3) return false;
  let sep = 0, cnt = 0;
  for (const q of outer) { const d = q.r - rAt(inner, q.z); if (d > 1.5) cnt++; sep = Math.max(sep, d); }
  return sep > 2 && cnt > outer.length * 0.25;
}

/**
 * Perfil de la cara interior de un rin usado como mandril: sigue la meridiana interior desde el labio trasero
 * hasta el fondo (nariz) y descarta la cara frontal que regresa hacia el labio delantero.
 */
export function innerMandrelSurface(innerPath: P2[]): P2[] {
  if (innerPath.length < 3) return innerPath.slice();
  let kMin = 0;
  for (let i = 1; i < innerPath.length; i++) if (innerPath[i].r < innerPath[kMin].r) kMin = i;
  const part = innerPath.slice(0, Math.max(2, kMin + 1));
  return toFunction(part, "max");
}

/** Lee un STEP y devuelve el perfil de trabajo: mandril = superficie exterior del mandril; preforma = sección completa. */
export interface StepProfiles { work: ZRProfile; outer?: P2[]; inner?: P2[]; innerMandrel?: P2[]; separated: boolean }

export function profileFromStep(text: string, role: ProfileRole, a: AlignOpts, name = "STEP", useInner = false): StepProfiles {
  const sp = extractStepProfile(text);
  const warnings = sp.warnings.slice();
  if (role === "mandrel") {
    // superficie de trabajo del mandril: envolvente exterior de la sección, o cara interior si es un rin
    const outer = toFunction(sp.outer.length > 2 ? sp.outer : sp.loop, "max");
    const inner = sp.inner.length > 2 ? sp.inner : undefined;
    const separated = wallsSeparated(inner ? toFunction(inner, "min") : undefined, outer);
    const innerMandrel = inner && separated ? innerMandrelSurface(inner) : undefined;
    if (useInner && innerMandrel && innerMandrel.length > 2) {
      return { work: { pts: applyAlign(innerMandrel, a), source: name, warnings }, outer: applyAlign(outer, a), innerMandrel: applyAlign(innerMandrel, a), separated };
    }
    const env = toFunction(sp.loop, "max");
    return { work: { pts: applyAlign(env, a), source: name, warnings }, outer: applyAlign(outer, a), innerMandrel: innerMandrel ? applyAlign(innerMandrel, a) : undefined, separated };
  }
  const outer = toFunction(sp.outer.length > 2 ? sp.outer : sp.loop, "max");
  const inner = toFunction(sp.inner.length > 2 ? sp.inner : sp.loop, "min");
  return { work: { pts: applyAlign(outer, a), source: name, warnings }, outer: applyAlign(outer, a), inner: applyAlign(inner, a), separated: wallsSeparated(inner, outer) };
}

/** Lee un DXF 1:1 (por defecto X_dxf = Z, Y_dxf = ØX) y devuelve todas sus polilíneas en (z, r). */
/**
 * Envolvente exterior de un mandril DXF siguiendo el orden real del contorno.
 * Además recorta el perfil de trabajo del barril cuando el contorno cerrado baja hacia el eje (R → 0)
 * por la cara frontal/disco: esa bajada y el regreso interior no son superficie de apoyo del barril.
 */
export function mandrelEnvelope(poly: P2[]): P2[] {
  const pts = poly.map((p) => ({ z: p.z, r: Math.abs(p.r) }));
  const env = toFunction(pts, "max", 0.25, true);
  return trimMandrelToBarrel(env);
}

/**
 * Recorta una envolvente de mandril si presenta una caída brusca de radio (zanja) seguida de una subida
 * hacia la nariz/disco frontal: se conserva el barril hasta la cara de apoyo del disco y se continúa
 * con el frente sin hundir la malla en la hendidura.
 */
export function trimMandrelToBarrel(env: P2[]): P2[] {
  if (env.length < 6) return env;
  const rMax = Math.max(...env.map((p) => p.r));
  // buscar caída fuerte (> 25 % del radio máx.) respecto al máximo previo, en la mitad delantera
  let drop = -1;
  let runMax = 0;
  for (let i = 0; i < env.length; i++) {
    runMax = Math.max(runMax, env[i].r);
    if (i > env.length * 0.4 && env[i].r < runMax - 0.25 * rMax) { drop = i; break; }
  }
  if (drop < 0) return env;
  // ¿vuelve a subir después (nariz/disco)?
  let rise = -1;
  for (let i = drop; i < env.length; i++) if (env[i].r > runMax - 0.12 * rMax) { rise = i; break; }
  const out = env.slice(0, drop);
  const a = out[out.length - 1];
  if (rise > 0) {
    const b = env[rise];
    out.push({ z: b.z, r: a.r + (b.r - a.r) });
    for (let i = rise + 1; i < env.length; i++) out.push(env[i]);
  }
  return out.length > 3 ? out : env;
}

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
  const entities = parseDxf(text).filter((e) => e.pts.length >= 2);
  if (!entities.length) throw new Error("El DXF no contiene líneas, arcos o polilíneas legibles.");
  const warnings: string[] = [];
  const chains = entities.map((e) => ({
    pts: e.pts.map((p) => ({ z: p.x, r: a.dxfY === "diameter" ? p.y / 2 : p.y })),
    closed: !!e.closed,
  }));
  const section = sectionDxf(chains, warnings);
  if (!section) throw new Error("El DXF no contiene un perfil con longitud axial válida.");
  const outer = section.outer;
  const inner = section.inner;

  if (role === "mandrel") {
    let env = outer.map((p) => ({ ...p }));
    if (section.closed && env.length > 4) {
      // Una cara extrema casi vertical puede dejar una franja mínima con radio incorrecto.
      const L = env[env.length - 1].z - env[0].z;
      const narrow = Math.min(0.5, L * 0.002);
      let k = 0;
      while (k + 1 < env.length && env[k + 1].z - env[0].z <= narrow) k++;
      if (k > 0) {
        let best = 0;
        for (let i = 1; i <= k; i++) if (env[i].r > env[best].r) best = i;
        // Solo si el extremo sube bruscamente hasta la pared exterior.
        if (best > 0 && env[best].r - env[0].r > 2) {
          for (let i = 0; i < best; i++) env[i].r = env[best].r;
        }
      }
    }
    if (a.flipZ) {
      // Con Z volteada, recortar el barril en la orientación final (el recorte depende del sentido).
      env = env.map((q) => ({ z: -q.z, r: q.r })).sort((x, y) => x.z - y.z);
      env = trimMandrelToBarrel(env);
      env = env.map((q) => ({ z: -q.z, r: q.r })).sort((x, y) => x.z - y.z);
    } else env = trimMandrelToBarrel(env);
    // El recorte histórico del mandril puede introducir un salto; conservar orden estricto.
    env = env.filter((p, i) => i === 0 || p.z > env[i - 1].z);
    return { work: { pts: applyAlign(env, a), source: name, warnings } };
  }
  if (section.hasInner) {
    return {
      work: { pts: applyAlign(outer, a), source: name, warnings },
      outer: applyAlign(outer, a),
      inner: applyAlign(inner, a),
    };
  }
  warnings.push("El DXF de preforma trae un solo perfil abierto: se toma como cara exterior.");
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

// ---------------- Auto-alineado axial ----------------
/** Radio interpolado solo dentro del rango z del perfil (NaN fuera). */
export function rIn(p: P2[], z: number): number {
  if (!p.length) return NaN;
  if (z < p[0].z - 1e-6 || z > p[p.length - 1].z + 1e-6) return NaN;
  return rAt(p, z);
}

function flipped(p: P2[], flip: boolean): P2[] {
  if (!flip) return p;
  return p.map((q) => ({ z: -q.z, r: q.r })).sort((a, b) => a.z - b.z);
}

export interface NcZone { z0: number; z1: number; pts: P2[] }

export interface AutoAlignResult {
  dz: number;
  flipZ: boolean;
  score: number;
  contact: number;     // muestras con la cara interior apoyada en el mandril
  method: "interior" | "exterior" | "rango";
  note: string;
}

/**
 * Busca el ΔZ (y Voltear Z si mejora claramente) que mejor asienta la preforma sobre el mandril.
 * preform y mandrel deben venir SIN ΔZ de preforma (mandril ya en su posición aplicada).
 * - Con cara interior: maximiza las muestras donde |r_interior(z+ΔZ) − r_mandril(z+ΔZ)| ≤ 1 mm.
 * - Solo cara exterior: busca ΔZ donde r_exterior ≥ r_mandril en la zona de trabajo y el rango Z
 *   coincide con la zona de trabajo del mandril / NC.
 */
export function autoAlignPreformToMandrel(
  preform: { outer: P2[]; inner?: P2[] },
  mandrel: P2[],
  ncZone?: NcZone | null,
): AutoAlignResult {
  const m = mandrel.slice().sort((a, b) => a.z - b.z);
  const mz0 = m[0].z, mz1 = m[m.length - 1].z;
  const hasInner = !!preform.inner && preform.inner.length > 2 && wallsSeparated(preform.inner, preform.outer);
  const span = Math.max(mz1 - mz0, preform.outer.length ? preform.outer[preform.outer.length - 1].z - preform.outer[0].z : 0);
  // Limitar el costo cuando el DXF viene con una escala equivocada o es muy largo.
  const step = Math.max(0.5, span / 1200);

  const evalInner = (inner: P2[], dz: number) => {
    let contact = 0, overlap = 0, pen = 0, left = 0;
    const z0 = inner[0].z + dz, z1 = inner[inner.length - 1].z + dz;
    for (let z = inner[0].z; z <= inner[inner.length - 1].z + 1e-9; z += step) {
      const zz = z + dz;
      const rm = rIn(m, zz);
      if (Number.isNaN(rm)) continue;
      overlap++;
      const d = rAt(inner, z) - rm;
      if (Math.abs(d) <= 1.0) contact++;
      else if (d < -1.0) pen += Math.min(3, -d / 10);
    }
    // nada colgando a la izquierda del mandril
    if (z0 < mz0 - 0.5) left = (mz0 - z0) / 5;
    void z1;
    return { contact, score: contact - pen * 0.15 - left + overlap * 0.001 };
  };

  const evalOuter = (outer: P2[], dz: number) => {
    let ok = 0, overlap = 0, bad = 0;
    for (let z = outer[0].z; z <= outer[outer.length - 1].z + 1e-9; z += step) {
      const zz = z + dz;
      const rm = rIn(m, zz);
      if (Number.isNaN(rm)) continue;
      overlap++;
      if (rAt(outer, z) >= rm - 0.2) ok++; else bad++;
    }
    const z0 = outer[0].z + dz, z1 = outer[outer.length - 1].z + dz;
    const wz0 = ncZone ? Math.max(mz0, Math.min(ncZone.z0, mz1)) : mz0;
    const wz1 = ncZone ? Math.min(mz1, Math.max(ncZone.z1, mz0)) : mz1;
    const centerPen = Math.abs((z0 + z1) / 2 - (wz0 + wz1) / 2) / 50;
    const left = z0 < mz0 - 0.5 ? (mz0 - z0) / 5 : 0;
    return { contact: ok, score: ok - bad * 2 - centerPen - left };
  };

  if (hasInner && m.length && preform.outer.length) {
    let pMax = -Infinity;
    for (const q of preform.outer) pMax = Math.max(pMax, q.r);
    let blocked = 0;
    for (let i = 0; i < 100; i++) {
      const z = mz0 + (mz1 - mz0) * (i + 0.5) / 100;
      if (pMax <= rAt(m, z) + 0.15) blocked++;
    }
    if (blocked > 90) {
      const dz = Math.round((mz1 + 5 - preform.outer[0].z) * 100) / 100;
      return { dz, flipZ: false, score: 0, contact: 0, method: "rango",
        note: "Preforma más pequeña que el mandril: se colocó a su derecha para revisar el DXF" };
    }
  }

  let best: AutoAlignResult | null = null;
  const second: Record<string, number> = {};
  for (const flip of [false, true]) {
    const src = hasInner ? flipped(preform.inner!, flip) : flipped(preform.outer, flip);
    if (src.length < 2) continue;
    const pz0 = src[0].z, pz1 = src[src.length - 1].z;
    const lo = mz0 - pz1 - 5, hi = mz1 - pz0 + 5;
    const evalAt = (dz: number) => (hasInner ? evalInner(src, dz) : evalOuter(src, dz));
    let bDz = 0, bScore = -Infinity, bContact = 0;
    const coarse = Math.max(1, Math.ceil((hi - lo) / 1500));
    for (let dz = Math.floor(lo); dz <= hi; dz += coarse) {
      const e = evalAt(dz);
      if (e.score > bScore + 1e-9) { bScore = e.score; bDz = dz; bContact = e.contact; }
    }
    const fine: { dz: number; score: number; contact: number }[] = [];
    if (coarse > 1) {
      const center = bDz;
      for (let dz = center - coarse; dz <= center + coarse; dz += 1) {
        const e = evalAt(dz);
        if (e.score > bScore + 1e-9) { bScore = e.score; bDz = dz; bContact = e.contact; }
      }
    }
    for (let dz = bDz - 1; dz <= bDz + 1 + 1e-9; dz += 0.05) {
      const e = evalAt(dz);
      fine.push({ dz, score: e.score, contact: e.contact });
      if (e.score > bScore + 1e-9) { bScore = e.score; bDz = dz; bContact = e.contact; }
    }
    // meseta de contacto: centrar ΔZ dentro de los valores casi óptimos (apoyo medio)
    const top = fine.filter((f) => f.score >= bScore - 0.5 && f.contact >= bContact - 1);
    if (top.length > 1) {
      bDz = (top[0].dz + top[top.length - 1].dz) / 2;
      const e = evalAt(bDz); bContact = e.contact;
    }
    bDz = Math.round(bDz * 100) / 100;
    second[String(flip)] = bScore;
    const cand: AutoAlignResult = {
      dz: bDz, flipZ: flip, score: bScore, contact: bContact,
      method: hasInner ? "interior" : "exterior",
      note: "",
    };
    if (!best) best = cand;
    else if (flip && cand.score > best.score * 1.08 + 2) best = cand;
  }
  if (!best) return { dz: 0, flipZ: false, score: 0, contact: 0, method: "rango", note: "Sin perfiles" };
  // si con cara interior casi no hay contacto, caer a alineado por rango
  if (hasInner && best.contact < 6) {
    const outer = preform.outer;
    const dz = Math.round(((mz0 + mz1) / 2 - (outer[0].z + outer[outer.length - 1].z) / 2) * 100) / 100;
    return { dz, flipZ: false, score: 0, contact: best.contact, method: "rango", note: "Poco contacto interior: se alineó por rango Z" };
  }
  best.note = (best.method === "interior" ? "Cara interior apoyada en el mandril" : "Cara exterior sobre el mandril") + " · ΔZ " + (best.dz >= 0 ? "+" : "") + best.dz.toFixed(2) + " mm" + (best.flipZ ? " · Z volteado" : "");
  return best;
}

/** Desplazamiento diametral que asienta la pared interior sobre el mandril sin penetración.
 * Ambos perfiles ya están posicionados en Z; la preforma viene sin desplazamiento radial. */
export function autoSeatDiameter(mandrel: P2[], inner: P2[]): { dDia: number; z0: number; z1: number; contactZ: number } | null {
  if (mandrel.length < 2 || inner.length < 2) return null;
  const m = zRange(mandrel), p = zRange(inner);
  const z0 = Math.max(m.z0, p.z0), z1 = Math.min(m.z1, p.z1);
  if (z1 - z0 <= 1e-6) return null;
  const zs = new Set<number>([z0, z1]);
  for (const q of mandrel) if (q.z > z0 && q.z < z1) zs.add(q.z);
  for (const q of inner) if (q.z > z0 && q.z < z1) zs.add(q.z);
  let best = -Infinity, contactZ = z0, fallback = -Infinity, fallbackZ = z0;
  for (const z of zs) {
    const rm = rAt(mandrel, z), ri = rAt(inner, z);
    if (!Number.isFinite(rm) || !Number.isFinite(ri)) continue;
    const d = rm - ri;
    if (d > fallback) { fallback = d; fallbackZ = z; }
    if (ri > 1e-6 && d > best) { best = d; contactZ = z; }
  }
  if (!Number.isFinite(best)) { best = fallback; contactZ = fallbackZ; }
  if (!Number.isFinite(best)) return null;
  return { dDia: 2 * best, z0, z1, contactZ };
}

/** Zona de trabajo del NC: rango Z de los movimientos de corte. */
export function ncWorkZone(nc: { moves: { rapid: boolean; pts: P2[] }[] } | null | undefined): NcZone | null {
  if (!nc) return null;
  const pts: P2[] = [];
  for (const mv of nc.moves) if (!mv.rapid) for (const p of mv.pts) pts.push(p);
  if (!pts.length) return null;
  const { z0, z1 } = zRange(pts);
  return { z0, z1, pts };
}
