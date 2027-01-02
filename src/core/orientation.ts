// Giro e inversión de perfiles en el plano físico Z–R (mm). No modifica el NC.
import type { P2 } from "./geom";

export type PivotKind = "center" | "origin";
export interface Orientation {
  angle: number;          // grados; positivo = antihorario en la vista 2D
  pivot: PivotKind;
  invZ: boolean;
  invX: boolean;
}
export const defaultOrientation = (): Orientation => ({ angle: 0, pivot: "center", invZ: false, invX: false });
export const isOriented = (o: Orientation | null | undefined): boolean =>
  !!o && (Math.abs(o.angle) > 1e-12 || o.invZ || o.invX);

export function centerOf(groups: (readonly P2[] | undefined | null)[]): P2 {
  let z0 = Infinity, z1 = -Infinity, r0 = Infinity, r1 = -Infinity;
  for (const g of groups) {
    if (!g) continue;
    for (const p of g) {
      if (!Number.isFinite(p.z) || !Number.isFinite(p.r)) continue;
      if (p.z < z0) z0 = p.z;
      if (p.z > z1) z1 = p.z;
      if (p.r < r0) r0 = p.r;
      if (p.r > r1) r1 = p.r;
    }
  }
  if (!Number.isFinite(z0)) return { z: 0, r: 0 };
  return { z: (z0 + z1) / 2, r: (r0 + r1) / 2 };
}

export const pivotOf = (o: Orientation, groups: (readonly P2[] | undefined | null)[]): P2 =>
  o.pivot === "origin" ? { z: 0, r: 0 } : centerOf(groups);

/** Los espejos conservan la posición de la figura: se hacen sobre el centro del perfil. */
export function mirrorCenter(_o: Orientation, groups: (readonly P2[] | undefined | null)[]): P2 {
  return centerOf(groups);
}

export function orientPoint(p: P2, o: Orientation, pivot: P2, mirror: P2): P2 {
  const qz = o.invZ ? 2 * mirror.z - p.z : p.z;
  const qr = o.invX ? 2 * mirror.r - p.r : p.r;
  const t = o.angle * Math.PI / 180;
  const c = Math.cos(t), s = Math.sin(t);
  const z = qz - pivot.z, r = qr - pivot.r;
  return { z: pivot.z + z * c - r * s, r: pivot.r + z * s + r * c };
}

export function unorientPoint(p: P2, o: Orientation, pivot: P2, mirror: P2): P2 {
  const t = -o.angle * Math.PI / 180;
  const c = Math.cos(t), s = Math.sin(t);
  const z = p.z - pivot.z, r = p.r - pivot.r;
  const qz = pivot.z + z * c - r * s;
  const qr = pivot.r + z * s + r * c;
  return { z: o.invZ ? 2 * mirror.z - qz : qz, r: o.invX ? 2 * mirror.r - qr : qr };
}

export function orientProfile(pts: P2[], o: Orientation, pivot: P2, mirror: P2): P2[] {
  if (!isOriented(o)) return pts;
  return pts.map((p) => orientPoint(p, o, pivot, mirror)).sort((a, b) => a.z - b.z);
}

/** La pared interior y la exterior intercambian su posición radial. */
export function reversesWalls(o: Orientation): boolean {
  return (o.invX ? -1 : 1) * Math.cos(o.angle * Math.PI / 180) < -1e-9;
}

export function roundAngle(a: number): number {
  let v = Math.round(a * 1000) / 1000;
  while (v > 180) v -= 360;
  while (v < -180) v += 360;
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

/** Corrección para dejar la línea horizontal (o vertical si está más cerca de una cara vertical). */
export function levelCorrection(a: P2, b: P2): { delta: number; vertical: boolean } | null {
  const dz = b.z - a.z, dr = b.r - a.r;
  if (Math.hypot(dz, dr) < 0.05) return null;
  let ang = Math.atan2(dr, dz) * 180 / Math.PI;
  if (ang > 90) ang -= 180;
  if (ang <= -90) ang += 180;
  if (Math.abs(ang) <= 45) return { delta: -ang, vertical: false };
  return { delta: ang > 0 ? 90 - ang : -90 - ang, vertical: true };
}

export function nearestOnProfiles(p: P2, groups: (readonly P2[] | undefined | null)[]): { p: P2; d: number } {
  let best = { z: p.z, r: p.r }, bd = Infinity;
  for (const g of groups) {
    if (!g || !g.length) continue;
    if (g.length === 1) {
      const d = Math.hypot(g[0].z - p.z, g[0].r - p.r);
      if (d < bd) { bd = d; best = { ...g[0] }; }
    }
    for (let i = 1; i < g.length; i++) {
      const a = g[i - 1], b = g[i];
      const dz = b.z - a.z, dr = b.r - a.r, L = dz * dz + dr * dr;
      const u = L < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.z - a.z) * dz + (p.r - a.r) * dr) / L));
      const q = { z: a.z + u * dz, r: a.r + u * dr };
      const d = Math.hypot(q.z - p.z, q.r - p.r);
      if (d < bd) { bd = d; best = q; }
    }
  }
  return { p: best, d: bd };
}

export function parseOrientation(v: any): Orientation {
  const o = defaultOrientation();
  if (!v || typeof v !== "object") return o;
  if (typeof v.angle === "number" && Number.isFinite(v.angle)) o.angle = roundAngle(v.angle);
  if (v.pivot === "origin") o.pivot = "origin";
  o.invZ = v.invZ === true;
  o.invX = v.invX === true;
  return o;
}
