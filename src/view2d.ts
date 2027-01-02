// Vista 2D (Canvas) de la sección meridiana Z–R: mandril, preforma, pared formada, rodillo(s).
import type { P2 } from "./core/geom";
import type { ForgeResult, Snapshot } from "./core/forgeSolver";
import { clampRoller, drawCoating2D, drawPaths2D, drawRoller2D, drawSpray2D, type Envelope } from "./overlay2d";
import { type HeatScale, nodeColor, rgbCss, HEAT_LABELS, RISK_COLORS, RISK_NAMES, fmtVal } from "./colormap";

export interface View2DState {
  result: ForgeResult;
  snap: Snapshot;
  scale: HeatScale;
  heads: 1 | 2;
  light: boolean;
  showPreform: boolean;
  showCoat?: boolean;
  phase?: number;
}

interface Theme { bg: string; grid: string; axis: string; text: string; muted: string; mandrel: string; mandrelFill: string; hatch: string; preform: string; roller: string; rollerFill: string; force: string }

const DARK: Theme = { bg: "#0b1220", grid: "#1b2740", axis: "#3b4d70", text: "#e5edf9", muted: "#8fa3c4", mandrel: "#94a3b8", mandrelFill: "#1f2a3d", hatch: "#3a4a66", preform: "#cbd5e1", roller: "#f8fafc", rollerFill: "rgba(148,163,184,.35)", force: "#f43f5e" };
const LIGHT: Theme = { bg: "#ffffff", grid: "#e5e7eb", axis: "#6b7280", text: "#111827", muted: "#4b5563", mandrel: "#374151", mandrelFill: "#e5e7eb", hatch: "#9ca3af", preform: "#6b7280", roller: "#111827", rollerFill: "rgba(107,114,128,.25)", force: "#dc2626" };

export class View2D {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  zoom = 1; panX = 0; panY = 0;
  hover: { x: number; y: number } | null = null;
  state: View2DState | null = null;
  private env: Envelope = { z0: 0, z1: 1, r1: 1 };
  private tf: { zc: number; rc: number; cx: number; cy: number; sc: number } | null = null;
  /** Punto del mundo (z, r) bajo un punto de pantalla (clientX/clientY). */
  worldAt(clientX: number, clientY: number): { z: number; r: number } | null {
    const t = this.tf; if (!t) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    return { z: t.zc + (x - t.cx) / t.sc, r: t.rc - (y - t.cy) / t.sc };
  }
  /** Punto de pantalla (clientX/clientY) de un punto del mundo. */
  screenOf(z: number, r: number): { x: number; y: number } | null {
    const t = this.tf; if (!t) return null;
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + t.cx + (z - t.zc) * t.sc, y: rect.top + t.cy - (r - t.rc) * t.sc };
  }
  drawnHeads: { head: number; tool: string; nose: number; dia: number; diecoat: boolean; z: number; r: number }[] = [];
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  onHover: ((info: string | null) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    canvas.style.touchAction = "none";
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const f = Math.exp(-e.deltaY * 0.0015);
      this.zoomAt(mx, my, f);
    }, { passive: false });
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) this.pinchDist = this.dist2();
    });
    canvas.addEventListener("pointermove", (e) => {
      const rect = canvas.getBoundingClientRect();
      this.hover = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const p = this.pointers.get(e.pointerId);
      if (p) {
        const prev = { ...p };
        p.x = e.clientX; p.y = e.clientY;
        if (this.pointers.size === 1) { this.panX += p.x - prev.x; this.panY += p.y - prev.y; }
        else if (this.pointers.size === 2) {
          const d = this.dist2();
          if (this.pinchDist > 0) this.zoomAt(this.hover.x, this.hover.y, d / this.pinchDist);
          this.pinchDist = d;
        }
      }
      this.draw();
    });
    const up = (e: PointerEvent) => { this.pointers.delete(e.pointerId); this.pinchDist = 0; };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", () => { this.hover = null; this.draw(); this.onHover?.(null); });
    canvas.addEventListener("dblclick", () => this.resetView());
  }
  levelMarker: P2 | null = null;
  scalePx() { return this.tf ? this.tf.sc : 1; }
  beginNavigation(points: { id: number; x: number; y: number }[]) {
    this.pointers.clear();
    for (const p of points) this.pointers.set(p.id, { x: p.x, y: p.y });
    this.pinchDist = this.pointers.size === 2 ? this.dist2() : 0;
  }
  private dist2() { const [a, b] = [...this.pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); }
  private zoomAt(mx: number, my: number, f: number) {
    const nz = Math.max(0.3, Math.min(30, this.zoom * f));
    const k = nz / this.zoom;
    this.panX = mx - (mx - this.panX) * k;
    this.panY = my - (my - this.panY) * k;
    this.zoom = nz;
    this.draw();
  }
  resetView() { this.zoom = 1; this.panX = 0; this.panY = 0; this.draw(); }

  setState(s: View2DState) { this.state = s; this.draw(); }

  geometryInfo() {
    const st = this.state;
    if (!st) return null;
    const maxD = (p: P2[]) => p.reduce((m, q) => Math.max(m, 2 * q.r), 0);
    const snap = st.snap;
    let outer = 0, inner = 0;
    for (let i = 0; i < snap.z.length; i++) {
      outer = Math.max(outer, 2 * (snap.rm[i] + snap.t[i]));
      inner = Math.max(inner, 2 * snap.rm[i]);
    }
    const c = st.result.dxfContour;
    return {
      mandrel: maxD(st.result.mandrel),
      preformOuter: maxD(c ? c.outer : st.result.preformOuter0),
      preformInner: c?.inner ? maxD(c.inner) : maxD(st.result.preformInner0),
      snapOuter: outer, snapInner: inner,
      tailstock: st.result.tailstock.diameter,
    };
  }

  private size() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  draw() {
    const st = this.state;
    const { w, h } = this.size();
    const ctx = this.ctx;
    const th = st?.light ? LIGHT : DARK;
    ctx.fillStyle = th.bg; ctx.fillRect(0, 0, w, h);
    if (!st || w < 10 || h < 10) return;
    const { result, snap, heads } = st;

    // límites del mundo
    let zMin = Infinity, zMax = -Infinity, rMax = 0;
    const acc = (z: number, r: number) => { zMin = Math.min(zMin, z); zMax = Math.max(zMax, z); rMax = Math.max(rMax, r); };
    for (const p of result.mandrel) acc(p.z, p.r);
    for (const p of result.preformOuter0) acc(p.z, p.r);
    if (result.dxfContour) for (const p of result.dxfContour.outer) acc(p.z, p.r);
    for (const s of result.snapshots) {
      acc(s.z[0], 0); acc(s.z[s.z.length - 1], 0);
      if (!result.dual && s.roller && s.rollerActive) acc(s.roller.z, s.roller.r + s.nose);
    }
    for (const p of result.paths) if (!p.spray) for (const q of p.pts) acc(q.z, q.r + 12);
    {
      // Incluir el rociado sin dejar que las posiciones de casa encojan la vista.
      const bz0 = zMin, bz1 = zMax, br = rMax;
      for (const p of result.paths) if (p.spray) for (const q of p.pts) acc(Math.max(bz0 - 40, Math.min(bz1 + 40, q.z)), Math.min(br + 50, q.r + 8));
      for (const s of result.snapshots) for (const hf of s.heads) if (hf.roller && hf.diecoat) acc(Math.max(bz0 - 40, Math.min(bz1 + 40, hf.roller.z)), Math.min(br + 50, hf.roller.r + 8));
    }
    this.env = { z0: zMin - 8, z1: zMax + 8, r1: rMax + 28 };
    this.drawnHeads = [];
    for (let i = 0; i < snap.z.length; i++) rMax = Math.max(rMax, snap.rm[i] + snap.t[i]);
    const ts = result.tailstock;
    if (ts && ts.active) { acc(ts.z, ts.diameter / 2); acc(ts.z + ts.thickness, ts.diameter / 2); rMax = Math.max(rMax, ts.diameter / 2); }
    zMin -= 12; zMax += 12;
    const two = heads === 2;
    const rLo = two ? -(rMax + 40) : -Math.max(12, rMax * 0.08);
    const rHi = rMax + 40;
    const ml = 46, mr = 78, mt = 26, mb = 34;
    const pw = Math.max(10, w - ml - mr), ph = Math.max(10, h - mt - mb);
    const base = Math.min(pw / (zMax - zMin), ph / (rHi - rLo));
    const sc = base * this.zoom;
    const cx = ml + pw / 2 + this.panX, cy = mt + ph / 2 + this.panY;
    const zc = (zMin + zMax) / 2, rc = (rLo + rHi) / 2;
    const X = (z: number) => cx + (z - zc) * sc;
    const Y = (r: number) => cy - (r - rc) * sc;
    const toWorld = (x: number, y: number) => ({ z: zc + (x - cx) / sc, r: rc - (y - cy) / sc });
    this.tf = { zc, rc, cx, cy, sc };

    // rejilla
    ctx.lineWidth = 1;
    ctx.font = "10px system-ui, sans-serif";
    const stepZ = niceStep((zMax - zMin) / Math.max(3, pw / 70));
    const stepR = niceStep((rHi - rLo) / Math.max(3, ph / 50));
    ctx.strokeStyle = th.grid; ctx.fillStyle = th.muted;
    ctx.beginPath();
    for (let z = Math.ceil(zMin / stepZ) * stepZ; z <= zMax; z += stepZ) { const x = X(z); ctx.moveTo(x, mt); ctx.lineTo(x, h - mb); }
    for (let r = Math.ceil(rLo / stepR) * stepR; r <= rHi; r += stepR) { const y = Y(r); ctx.moveTo(ml, y); ctx.lineTo(w - mr, y); }
    ctx.stroke();
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (let z = Math.ceil(zMin / stepZ) * stepZ; z <= zMax; z += stepZ) ctx.fillText(String(Math.round(z)), X(z), h - mb + 4);
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (let r = Math.ceil(rLo / stepR) * stepR; r <= rHi; r += stepR) ctx.fillText("Ø" + Math.round(Math.abs(r) * 2), ml - 4, Y(r));
    ctx.fillStyle = th.muted; ctx.textAlign = "right"; ctx.fillText("Z (mm) →", w - mr, h - mb + 16);

    // eje
    ctx.strokeStyle = th.axis; ctx.setLineDash([8, 4, 2, 4]);
    ctx.beginPath(); ctx.moveTo(ml, Y(0)); ctx.lineTo(w - mr, Y(0)); ctx.stroke(); ctx.setLineDash([]);
    // Z=0
    ctx.strokeStyle = th.axis; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(X(0), mt); ctx.lineTo(X(0), h - mb); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = th.muted; ctx.textAlign = "left"; ctx.textBaseline = "top"; ctx.fillText("Z=0 base", X(0) + 3, mt + 2);

    const sides: (1 | -1)[] = two ? [1, -1] : [1];
    for (const sg of sides) this.drawSide(sg, X, Y, sc, th, st);
    if (ts && ts.active) this.drawTailstock(X, Y, th, st, two);

    // escala de colores
    this.drawLegend(w, h, th, st);

    // hover
    if (this.hover) {
      const wp = toWorld(this.hover.x, this.hover.y);
      const rr = Math.abs(wp.r);
      let best = -1, bd = Infinity;
      for (let i = 0; i < snap.z.length; i++) { const d = Math.abs(snap.z[i] - wp.z); if (d < bd) { bd = d; best = i; } }
      if (best >= 0 && bd < 6 / Math.max(0.2, this.zoom) + 3 && rr >= snap.rm[best] - 3 && rr <= snap.rm[best] + snap.t[best] + 4) {
        const i = best;
        const lines = [
          "Z " + snap.z[i].toFixed(2) + "   ØX " + (2 * (snap.rm[i] + snap.t[i])).toFixed(2),
          "t₀ " + snap.t0[i].toFixed(2) + " → t " + snap.t[i].toFixed(2) + " mm",
          "Reducción " + snap.red[i].toFixed(1) + " %  (pasada " + snap.redPass[i].toFixed(1) + " %)",
          "ε " + snap.eps[i].toFixed(3) + "   σ " + snap.sig[i].toFixed(1) + " MPa",
        ];
        ctx.strokeStyle = th.text; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(X(snap.z[i]), Y(snap.rm[i] * (wp.r < 0 ? -1 : 1))); ctx.lineTo(X(snap.z[i]), Y((snap.rm[i] + snap.t[i]) * (wp.r < 0 ? -1 : 1))); ctx.stroke();
        ctx.font = "11px system-ui, sans-serif";
        const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 14;
        const bh = lines.length * 15 + 8;
        let bx = this.hover.x + 14, by = this.hover.y + 14;
        if (bx + bw > w) bx = this.hover.x - bw - 10;
        if (by + bh > h) by = this.hover.y - bh - 10;
        ctx.fillStyle = st.light ? "rgba(255,255,255,.95)" : "rgba(15,23,42,.94)";
        ctx.strokeStyle = th.axis;
        ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 6); ctx.fill(); ctx.stroke();
        ctx.fillStyle = th.text; ctx.textAlign = "left"; ctx.textBaseline = "top";
        lines.forEach((l, k) => ctx.fillText(l, bx + 7, by + 5 + k * 15));
        this.onHover?.(lines.join(" · "));
      } else this.onHover?.(null);
    }

    if (this.levelMarker) {
      const mx = X(this.levelMarker.z), my = Y(this.levelMarker.r);
      ctx.save();
      ctx.strokeStyle = "#f97316"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(mx, my, 7, 0, Math.PI * 2);
      ctx.moveTo(mx - 12, my); ctx.lineTo(mx + 12, my);
      ctx.moveTo(mx, my - 12); ctx.lineTo(mx, my + 12);
      ctx.stroke(); ctx.restore();
    }

    // título
    ctx.fillStyle = th.text; ctx.font = "600 12px system-ui, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "top";
    ctx.fillText("2D · sección Z–R · " + snap.passLabel + (snap.rollerActive ? " (conformando)" : ""), ml, 6);
  }

  private drawTailstock(X: (z: number) => number, Y: (r: number) => number, th: Theme, st: View2DState, two: boolean) {
    const ctx = this.ctx;
    const ts = st.result.tailstock;
    const R = ts.diameter / 2;
    const z0 = ts.z, z1 = ts.z + ts.thickness;
    const fill = st.light ? "#dbeafe" : "#1e3a5f";
    const hatch = st.light ? "#3b82f6" : "#60a5fa";
    const edge = st.light ? "#1d4ed8" : "#93c5fd";
    const rLo = two ? -R : 0;
    const x0 = X(z0), x1 = X(z1), yTop = Y(R), yBot = Y(rLo);
    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(Math.min(x0, x1), yTop, Math.abs(x1 - x0), yBot - yTop);
    ctx.beginPath(); ctx.rect(Math.min(x0, x1), yTop, Math.abs(x1 - x0), yBot - yTop); ctx.clip();
    ctx.strokeStyle = hatch; ctx.lineWidth = 0.9;
    ctx.beginPath();
    const h = this.canvas.clientHeight;
    for (let x = Math.min(x0, x1) - h; x < Math.max(x0, x1) + h; x += 7) { ctx.moveTo(x, yBot); ctx.lineTo(x + (yBot - yTop), yTop); }
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = edge; ctx.lineWidth = 1.8;
    ctx.strokeRect(Math.min(x0, x1), yTop, Math.abs(x1 - x0), yBot - yTop);
    // cara de contacto resaltada
    ctx.strokeStyle = ts.holding ? "#f59e0b" : edge; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(x0, yTop); ctx.lineTo(x0, yBot); ctx.stroke();
    // eje corto hacia atrás (+Z)
    ctx.strokeStyle = edge; ctx.lineWidth = 1.4;
    const rs = Math.min(R * 0.22, 40);
    ctx.strokeRect(Math.min(x1, X(z1 + ts.thickness * 0.9)), Y(rs), Math.abs(X(z1 + ts.thickness * 0.9) - x1), Y(-rs) - Y(rs) > 0 && two ? Y(-rs) - Y(rs) : Y(two ? -rs : 0) - Y(rs));
    ctx.font = "600 11px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
    const lbl = "Contrapunto (Tailstock)";
    const lw = ctx.measureText(lbl).width;
    const lx = (x0 + x1) / 2;
    ctx.fillStyle = st.light ? "rgba(255,255,255,.85)" : "rgba(11,18,32,.85)";
    ctx.fillRect(lx - lw / 2 - 3, yTop - 18, lw + 6, 16);
    ctx.fillStyle = edge;
    ctx.fillText(lbl, lx, yTop - 4);
  }

  private drawSide(sg: 1 | -1, X: (z: number) => number, Y: (r: number) => number, sc: number, th: Theme, st: View2DState) {
    const ctx = this.ctx;
    const { result, snap } = st;
    const YY = (r: number) => Y(sg * r);
    // mandril con rayado
    const m = result.mandrel;
    ctx.beginPath();
    ctx.moveTo(X(m[0].z), YY(0));
    for (const p of m) ctx.lineTo(X(p.z), YY(p.r));
    ctx.lineTo(X(m[m.length - 1].z), YY(0));
    ctx.closePath();
    ctx.fillStyle = th.mandrelFill; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = th.hatch; ctx.lineWidth = 0.8;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    ctx.beginPath();
    for (let x = -h; x < w + h; x += 9) { ctx.moveTo(x, 0); ctx.lineTo(x + (sg > 0 ? h : -h), sg > 0 ? h : 0); if (sg < 0) { ctx.moveTo(x, h); ctx.lineTo(x + h, 0); } }
    ctx.stroke();
    ctx.restore();
    ctx.beginPath();
    m.forEach((p, i) => (i ? ctx.lineTo(X(p.z), YY(p.r)) : ctx.moveTo(X(p.z), YY(p.r))));
    ctx.strokeStyle = th.mandrel; ctx.lineWidth = 1.6; ctx.stroke();

    // preforma inicial punteada
    if (st.showPreform && result.dxfContour) {
      const c = result.dxfContour;
      ctx.save();
      ctx.setLineDash([5, 4]); ctx.strokeStyle = th.preform; ctx.lineWidth = 1.4;
      ctx.beginPath();
      c.outer.forEach((p, i) => (i ? ctx.lineTo(X(p.z), YY(p.r)) : ctx.moveTo(X(p.z), YY(p.r))));
      if (c.inner && c.inner.length) {
        for (let i = c.inner.length - 1; i >= 0; i--) ctx.lineTo(X(c.inner[i].z), YY(c.inner[i].r));
        ctx.closePath();
      }
      ctx.stroke();
      ctx.restore();
    } else if (st.showPreform) {
      ctx.save();
      ctx.setLineDash([5, 4]); ctx.strokeStyle = th.preform; ctx.lineWidth = 1.2;
      ctx.beginPath();
      result.preformOuter0.forEach((p, i) => (i ? ctx.lineTo(X(p.z), YY(p.r)) : ctx.moveTo(X(p.z), YY(p.r))));
      const a = result.preformOuter0[0], b = result.preformOuter0[result.preformOuter0.length - 1];
      const ia = result.preformInner0[0], ib = result.preformInner0[result.preformInner0.length - 1];
      if (a && ia) { ctx.moveTo(X(a.z), YY(a.r)); ctx.lineTo(X(ia.z), YY(ia.r)); }
      if (b && ib) { ctx.moveTo(X(b.z), YY(b.r)); ctx.lineTo(X(ib.z), YY(ib.r)); }
      ctx.stroke();
      ctx.restore();
    }

    // pared formada coloreada por nodo
    const n = snap.z.length;
    for (let i = 0; i < n - 1; i++) {
      const c = nodeColor(snap, st.scale, i);
      ctx.fillStyle = rgbCss(c);
      ctx.beginPath();
      ctx.moveTo(X(snap.z[i]), YY(snap.rm[i]));
      ctx.lineTo(X(snap.z[i + 1]), YY(snap.rm[i + 1]));
      ctx.lineTo(X(snap.z[i + 1]), YY(snap.rm[i + 1] + snap.t[i + 1]));
      ctx.lineTo(X(snap.z[i]), YY(snap.rm[i] + snap.t[i]));
      ctx.closePath(); ctx.fill();
    }
    // contorno exterior
    ctx.beginPath();
    for (let i = 0; i < n; i++) { const r = snap.rm[i] + snap.t[i]; i ? ctx.lineTo(X(snap.z[i]), YY(r)) : ctx.moveTo(X(snap.z[i]), YY(r)); }
    ctx.strokeStyle = st.light ? "#111827" : "#e2e8f0"; ctx.lineWidth = 1; ctx.stroke();
    // extremos
    ctx.beginPath();
    ctx.moveTo(X(snap.z[0]), YY(snap.rm[0])); ctx.lineTo(X(snap.z[0]), YY(snap.rm[0] + snap.t[0]));
    ctx.moveTo(X(snap.z[n - 1]), YY(snap.rm[n - 1])); ctx.lineTo(X(snap.z[n - 1]), YY(snap.rm[n - 1] + snap.t[n - 1]));
    ctx.stroke();

    const head: 0 | 1 = sg > 0 ? 0 : 1;
    const showCoat = st.showCoat !== false;
    if (showCoat) drawCoating2D(ctx, result, snap, X, YY, st.light);
    drawPaths2D(ctx, result, head, X, YY, st.light, showCoat);
    const hf = snap.heads[head];
    if (hf && hf.roller) {
      const { p, out } = clampRoller(hf.roller, this.env);
      if (showCoat && hf.diecoat) drawSpray2D(ctx, result, snap, hf, p, X, YY, st.light, st.phase || 0);
      drawRoller2D(ctx, result, hf, p, out, sg, X, YY, sc, st.light, showCoat);
      this.drawnHeads.push({ head, tool: hf.tool, nose: hf.nose, dia: hf.dia, diecoat: showCoat && hf.diecoat, z: hf.roller.z, r: hf.roller.r });
    }
  }

  private drawLegend(w: number, h: number, th: Theme, st: View2DState) {
    const ctx = this.ctx;
    const sc = st.scale;
    const lw = 12, lh = Math.min(150, Math.max(60, h * 0.36));
    const x = w - 62, y = 30;
    ctx.font = "10px system-ui, sans-serif";
    if (sc.mode === "risk") {
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      RISK_COLORS.forEach((c, i) => {
        ctx.fillStyle = rgbCss(c); ctx.fillRect(w - 74, y + i * 18, 12, 12);
        ctx.fillStyle = th.text; ctx.fillText("", 0, 0);
      });
      ctx.save();
      ctx.translate(w - 8, y + lh);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = th.muted; ctx.textAlign = "left"; ctx.fillText(HEAT_LABELS.risk, 0, 0);
      ctx.restore();
      ctx.fillStyle = th.text; ctx.textAlign = "right";
      RISK_NAMES.forEach((nm, i) => { ctx.fillText(nm.split(" / ")[0], w - 6, y + i * 18 + 6); });
      return;
    }
    for (let k = 0; k < lh; k++) {
      const u = 1 - k / lh;
      const stops = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0];
      void stops;
      const { palette } = legendPalette;
      ctx.fillStyle = rgbCss(palette(u));
      ctx.fillRect(x, y + k, lw, 1.2);
    }
    ctx.strokeStyle = th.axis; ctx.strokeRect(x, y, lw, lh);
    ctx.fillStyle = th.text; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(fmtVal(sc.max, sc.mode), x + lw + 3, y + 2);
    ctx.fillText(fmtVal((sc.max + sc.min) / 2, sc.mode), x + lw + 3, y + lh / 2);
    ctx.fillText(fmtVal(sc.min, sc.mode), x + lw + 3, y + lh - 2);
    ctx.save();
    ctx.translate(x - 4, y + lh);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = th.muted; ctx.textAlign = "left"; ctx.textBaseline = "bottom";
    ctx.fillText(HEAT_LABELS[sc.mode], 0, 0);
    ctx.restore();
  }

  /** PNG de alta resolución del lienzo actual. */
  toBlob(scale = 2): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const src = this.canvas;
      const c = document.createElement("canvas");
      c.width = src.clientWidth * scale; c.height = src.clientHeight * scale;
      const g = c.getContext("2d")!;
      g.drawImage(src, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo generar PNG"))), "image/png");
    });
  }
}

import { palette as pal } from "./colormap";
const legendPalette = { palette: pal };

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-6, raw))));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}
export type { P2 };
