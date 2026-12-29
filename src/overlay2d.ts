// Dibujo 2D de rodillos por cabeza, trayectorias y diecoat.
import type { P2 } from "./core/geom";
import type { ForgeResult, Snapshot } from "./core/forgeSolver";
import { coatedRanges, headColor, SPRAY_HALF, type HeadFrame } from "./core/timeline";
import { toolLabel } from "./core/tools";

export const coatColor = (light: boolean) => (light ? "#ca8a04" : "#facc15");

/**
 * Radio de la cara exterior del casting (preforma/pieza) en z, siguiendo su contorno actual.
 * null fuera del casting: el diecoat nunca se deposita sobre el mandril.
 */
export function surfaceAt(res: ForgeResult, snap: Snapshot, z: number): number | null {
  void res;
  const n = snap.z.length;
  if (n > 1 && z >= snap.z[0] - 1e-6 && z <= snap.z[n - 1] + 1e-6) {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (snap.z[m] <= z) lo = m; else hi = m; }
    const u = (z - snap.z[lo]) / ((snap.z[hi] - snap.z[lo]) || 1);
    const a = snap.rm[lo] + snap.t[lo], b = snap.rm[hi] + snap.t[hi];
    return a + (b - a) * u;
  }
  return null;
}

/** Punto de la cara exterior del casting más cercano en Z a la boquilla (hacia donde va el rocío). */
export function castingTarget(snap: Snapshot, z: number): { z: number; r: number } | null {
  const n = snap.z.length;
  if (n < 2) return null;
  const zc = Math.max(snap.z[0], Math.min(snap.z[n - 1], z));
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (snap.z[m] <= zc) lo = m; else hi = m; }
  const u = (zc - snap.z[lo]) / ((snap.z[hi] - snap.z[lo]) || 1);
  const a = snap.rm[lo] + snap.t[lo], b = snap.rm[hi] + snap.t[hi];
  return { z: zc, r: a + (b - a) * u };
}

export interface Envelope { z0: number; z1: number; r1: number }

export function clampRoller(p: P2, env: Envelope): { p: P2; out: boolean } {
  const z = Math.max(env.z0, Math.min(env.z1, p.z));
  const r = Math.max(0, Math.min(env.r1, p.r));
  return { p: { z, r }, out: z !== p.z || r !== p.r };
}

export function drawPaths2D(ctx: CanvasRenderingContext2D, res: ForgeResult, head: 0 | 1, X: (z: number) => number, YY: (r: number) => number, light: boolean, showCoat: boolean) {
  ctx.save();
  ctx.lineWidth = 1;
  for (const p of res.paths) {
    if (p.head !== head || p.pts.length < 2) continue;
    if (p.spray && !showCoat) continue;
    if (!p.spray && !res.dual) continue;
    ctx.strokeStyle = p.spray ? coatColor(light) : headColor(head, light);
    ctx.globalAlpha = p.spray ? 0.7 : 0.35;
    ctx.setLineDash(p.spray ? [4, 3] : []);
    ctx.beginPath();
    p.pts.forEach((q, i) => (i ? ctx.lineTo(X(q.z), YY(q.r)) : ctx.moveTo(X(q.z), YY(q.r))));
    ctx.stroke();
  }
  ctx.restore();
}

export function drawCoating2D(ctx: CanvasRenderingContext2D, res: ForgeResult, snap: Snapshot, X: (z: number) => number, YY: (r: number) => number, light: boolean) {
  const ranges = coatedRanges(res.coating, snap.time);
  if (!ranges.length) return;
  ctx.save();
  ctx.strokeStyle = coatColor(light);
  ctx.lineWidth = 3.2;
  ctx.globalAlpha = 0.9;
  ctx.lineCap = "round";
  for (const [a, b] of ranges) {
    ctx.beginPath();
    let pen = false;
    for (let z = a; z <= b + 1e-6; z += 1) {
      const r = surfaceAt(res, snap, z);
      if (r == null) { pen = false; continue; }
      const x = X(z), y = YY(r + 0.8);
      if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      pen = true;
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSpray2D(ctx: CanvasRenderingContext2D, res: ForgeResult, snap: Snapshot, hf: HeadFrame, c: P2, X: (z: number) => number, YY: (r: number) => number, light: boolean, phase: number) {
  // El rocío va hacia el casting; si la boquilla está fuera de su tramo en Z, hacia el extremo más cercano.
  const aim = castingTarget(snap, c.z);
  const tz = aim ? aim.z : c.z;
  const target = aim ? Math.min(aim.r, c.r - 4) : c.r - 30;
  const col = coatColor(light);
  ctx.save();
  const x0 = X(c.z), y0 = YY(c.r);
  const xa = X(tz - SPRAY_HALF * 1.6), xb = X(tz + SPRAY_HALF * 1.6), yb = YY(target);
  const g = ctx.createLinearGradient(x0, y0, x0, yb);
  g.addColorStop(0, light ? "rgba(202,138,4,.55)" : "rgba(250,204,21,.6)");
  g.addColorStop(1, light ? "rgba(202,138,4,.12)" : "rgba(250,204,21,.15)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(xa, yb); ctx.lineTo(xb, yb); ctx.closePath(); ctx.fill();
  ctx.fillStyle = col;
  for (let i = 0; i < 46; i++) {
    const seed = (i * 0.6180339887 + hf.head * 0.31) % 1;
    const u = (seed + phase * 1.7 + i * 0.137) % 1;
    const spread = ((i * 0.7548776662) % 1) * 2 - 1;
    const z = c.z + (tz - c.z) * u + spread * SPRAY_HALF * 1.6 * u;
    const r = c.r + (target - c.r) * u;
    ctx.globalAlpha = 0.95 - 0.5 * u;
    ctx.beginPath(); ctx.arc(X(z), YY(r), 1.3 + (i % 3) * 0.45, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = light ? "#111827" : "#f8fafc";
  ctx.fillRect(x0 - 4, y0 - 4, 8, 8);
  ctx.restore();
}

export function drawRoller2D(ctx: CanvasRenderingContext2D, res: ForgeResult, hf: HeadFrame, c: P2, out: boolean, sg: 1 | -1, X: (z: number) => number, YY: (r: number) => number, sc: number, light: boolean, showCoat: boolean) {
  const R = hf.nose;
  const col = res.dual ? headColor(hf.head, light) : (light ? "#111827" : "#f8fafc");
  const edge = hf.active ? "#f43f5e" : col;
  const x = X(c.z), y = YY(c.r);
  const up = sg > 0 ? -1 : 1;
  ctx.save();
  if (out || (hf.diecoat && showCoat)) ctx.globalAlpha = 0.45;
  // Sección del cuerpo del rodillo: la longitud visible es proporcional a su diámetro.
  const bodyLen = Math.max(R * 1.5, (hf.dia / 2) * 0.22);
  const halfW = Math.max(R * 1.15, 4);
  const rpx = Math.max(R * sc, 2.5);
  const wpx = Math.max(halfW * sc, rpx + 1);
  const lpx = Math.max(bodyLen * sc, rpx + 6);
  ctx.beginPath();
  ctx.moveTo(x - wpx, y + up * lpx);
  ctx.lineTo(x - wpx, y);
  ctx.arc(x, y, rpx, Math.PI, 0, sg > 0);
  ctx.lineTo(x + wpx, y);
  ctx.lineTo(x + wpx, y + up * lpx);
  ctx.closePath();
  ctx.fillStyle = res.dual ? col : (light ? "#6b7280" : "#94a3b8");
  const a0 = ctx.globalAlpha;
  ctx.globalAlpha = a0 * 0.22; ctx.fill();
  ctx.globalAlpha = a0 * 0.8; ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.globalAlpha = a0;
  ctx.beginPath(); ctx.arc(x, y, rpx, 0, Math.PI * 2);
  ctx.fillStyle = res.dual ? col : (light ? "#6b7280" : "#94a3b8");
  ctx.globalAlpha = a0 * 0.35; ctx.fill(); ctx.globalAlpha = a0;
  ctx.strokeStyle = edge; ctx.lineWidth = hf.active ? 2.2 : 1.6; ctx.stroke();
  ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
  if (hf.active && hf.force > 0.05) {
    const len = Math.min(50, 14 + hf.force * 0.5);
    const y0 = y + up * (lpx + 4);
    ctx.strokeStyle = "#f43f5e"; ctx.fillStyle = "#f43f5e"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y0 + up * len); ctx.lineTo(x, y0); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x - 4, y0 + up * 8); ctx.lineTo(x + 4, y0 + up * 8); ctx.closePath(); ctx.fill();
    ctx.font = "600 10px system-ui, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(hf.force.toFixed(1) + " kN", x + 7, y0 + up * len);
  }
  const lbl = (res.dual ? "C" + (hf.head + 1) + " " : "") + toolLabel(hf.tool, { nose: hf.nose, dia: hf.dia, f2x: 0, f2z: 0 }) + (out ? " (fuera de vista)" : "");
  ctx.font = "600 10px system-ui, sans-serif";
  const tw = ctx.measureText(lbl).width;
  const W = ctx.canvas.clientWidth;
  let lx = x + wpx + 5;
  if (lx + tw > W - 80) lx = x - wpx - 5 - tw;
  lx = Math.max(2, lx);
  const H = ctx.canvas.clientHeight;
  const ly = Math.max(30, Math.min(H - 42, y + up * Math.max(10, lpx * 0.6)));
  ctx.fillStyle = light ? "rgba(255,255,255,.85)" : "rgba(11,18,32,.8)";
  ctx.fillRect(lx - 3, ly - 7, tw + 6, 14);
  ctx.fillStyle = col; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  ctx.fillText(lbl, lx, ly);
  ctx.restore();
}
