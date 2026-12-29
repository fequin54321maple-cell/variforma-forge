// Línea de tiempo de una o dos cabezas: sincronización por esperas M100–M199 (igual que Studio v2),
// estado de cada cabeza, eventos del programa y cobertura del diecoat.
import type { P2 } from "./geom";
import { setupOf, type NcProgramSim, type ToolTable, type TrackBlock } from "./ncsim";
import { FALLBACK_TOOL } from "./tools";

export const HEAD_NAMES = ["Cabeza 1", "Cabeza 2"] as const;
export const HEAD_COLORS = ["#22d3ee", "#f472b6"] as const;
export const HEAD_COLORS_LIGHT = ["#0891b2", "#db2777"] as const;
export const DIECOAT_COLOR = "#facc15";
export const headColor = (h: number, light = false) => (light ? HEAD_COLORS_LIGHT : HEAD_COLORS)[h ? 1 : 0];

const HEAD_MARK_RE = /^\s*[(;\[]?\s*(?:HEAD|CABEZA|PATH|CAB|CANAL|CHANNEL|CH)\s*[-_ ]?\s*([12])\b[^)\]]*[)\]]?\s*$/i;
const DOLLAR_RE = /^\s*\$([12])\s*$/;

/** Divide un archivo con dos canales marcados como (HEAD1)/(HEAD2), (CABEZA 1)/(CABEZA 2) o $1/$2. */
export function splitHeads(text: string): { found: boolean; head1: string; head2: string } {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const parts: Record<number, string[]> = { 1: [], 2: [] };
  let cur = 0, found = 0;
  for (const raw of lines) {
    const m = raw.match(HEAD_MARK_RE) || raw.match(DOLLAR_RE);
    if (m) { cur = parseInt(m[1], 10); found |= cur; continue; }
    if (cur) parts[cur].push(raw);
  }
  const h1 = parts[1].join("\n").trim(), h2 = parts[2].join("\n").trim();
  return { found: found === 3 && !!h1 && !!h2, head1: h1 + "\n", head2: h2 + "\n" };
}

interface Seg { g: number; l: number; wait: boolean; code: number | null }
export interface SyncInfo {
  codes: number[];
  pairs: { code: number; release: number; waiter: number | null; waitS: number }[];
  issues: string[];
  segs: Seg[][];
  totals: number[];
  ends: number[];
  total: number;
}

function waitsOf(sim: NcProgramSim, codes: Set<number>) {
  const out: { code: number; t: number; line: number }[] = [];
  for (const b of sim.track || []) for (const m of b.ms) if (codes.has(m)) out.push({ code: m, t: b.t0, line: b.line });
  return out;
}

export function syncTimeline(a: NcProgramSim, b: NcProgramSim | null): SyncInfo {
  const sims = b ? [a, b] : [a];
  const totals = sims.map((s) => s.duration || 0);
  const segs: Seg[][] = sims.map(() => [{ g: 0, l: 0, wait: false, code: null }]);
  const off = sims.map(() => 0);
  const pairs: SyncInfo["pairs"] = [];
  const issues: string[] = [];
  let codes: number[] = [];
  if (b) {
    const present = (s: NcProgramSim) => new Set((s.track || []).flatMap((q) => q.ms.filter((m) => m >= 100 && m <= 199)));
    const pa = present(a), pb = present(b);
    codes = [...pa].filter((c) => pb.has(c)).sort((x, y) => x - y);
    const set = new Set(codes);
    const waits = [waitsOf(a, set), waitsOf(b, set)];
    const n = Math.max(waits[0].length, waits[1].length);
    for (let i = 0; i < n; i++) {
      const wa = waits[0][i], wb = waits[1][i];
      if (!wa || !wb) {
        const w = wa || wb;
        issues.push("M" + w.code + " de " + HEAD_NAMES[wa ? 0 : 1] + " (línea " + w.line + ") no tiene pareja en la otra cabeza.");
        continue;
      }
      if (wa.code !== wb.code) {
        issues.push("Las esperas no coinciden en orden: M" + wa.code + " (Cabeza 1) y M" + wb.code + " (Cabeza 2). Desde ahí no se sincroniza.");
        break;
      }
      const arrive = [wa.t + off[0], wb.t + off[1]];
      const rel = Math.max(arrive[0], arrive[1]);
      let waiter: number | null = null;
      [wa, wb].forEach((w, h) => {
        if (arrive[h] < rel - 1e-9) { segs[h].push({ g: arrive[h], l: w.t, wait: true, code: w.code }); waiter = h; }
        segs[h].push({ g: rel, l: w.t, wait: false, code: null });
        off[h] = rel - w.t;
      });
      pairs.push({ code: wa.code, release: rel, waiter, waitS: waiter == null ? 0 : rel - arrive[waiter] });
    }
  }
  const ends = totals.map((t, h) => t + off[h]);
  return { codes, pairs, issues, segs, totals, ends, total: Math.max(0, ...ends) };
}

export function localTime(sync: SyncInfo, h: number, g: number): number {
  const segs = sync.segs[h];
  let s = segs[0];
  for (const q of segs) { if (q.g <= g + 1e-9) s = q; else break; }
  if (s.wait) return s.l;
  return Math.max(0, Math.min(sync.totals[h], s.l + (g - s.g)));
}

export function globalTime(sync: SyncInfo, h: number, l: number): number {
  const segs = sync.segs[h];
  // Si hay una espera en l, el instante corresponde a la liberación.
  let best = segs[0];
  for (const s of segs) { if (!s.wait && s.l <= l + 1e-9) best = s; }
  return best.g + Math.max(0, l - best.l);
}

export function waitingAt(sync: SyncInfo, h: number, g: number): number | null {
  const segs = sync.segs[h];
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i];
    if (s.wait && g >= s.g - 1e-9 && g < segs[i + 1].g - 1e-9) return s.code;
  }
  return null;
}

export function blockIndexAt(track: TrackBlock[], t: number): number {
  let lo = 0, hi = track.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (track[mid].t0 <= t + 1e-9) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function posAt(b: TrackBlock, t: number): P2 | null {
  if (b.pts.length >= 2 && b.t1 - b.t0 > 1e-9 && t < b.t1) {
    const u = Math.max(0, Math.min(1, (t - b.t0) / (b.t1 - b.t0)));
    let total = 0;
    for (let i = 1; i < b.pts.length; i++) total += Math.hypot(b.pts[i].z - b.pts[i - 1].z, b.pts[i].r - b.pts[i - 1].r);
    let rem = total * u;
    for (let i = 1; i < b.pts.length; i++) {
      const p = b.pts[i - 1], q = b.pts[i];
      const seg = Math.hypot(q.z - p.z, q.r - p.r);
      if (rem <= seg || i === b.pts.length - 1) {
        const k = seg < 1e-12 ? 1 : Math.min(1, rem / seg);
        return { z: p.z + (q.z - p.z) * k, r: p.r + (q.r - p.r) * k };
      }
      rem -= seg;
    }
  }
  return b.end;
}

export interface HeadFrame {
  head: 0 | 1;
  tool: string;
  nose: number;
  dia: number;
  roller: P2 | null;
  x: number | null;   // X programada (diámetro)
  z: number | null;   // Z programada
  f: number | null;
  s: number | null;
  line: number;
  text: string;
  diecoat: boolean;
  active: boolean;
  pass: number;
  waiting: number | null;
  done: boolean;
  force: number;
}

export function headFrameAt(sim: NcProgramSim, sync: SyncInfo, h: 0 | 1, g: number, tools: ToolTable, enabled?: Set<number> | null): HeadFrame {
  const track = sim.track || [];
  const l = localTime(sync, h, g);
  const waiting = waitingAt(sync, h, g);
  let i = blockIndexAt(track, l);
  if (waiting != null) {
    // Mientras espera, mostrar el bloque de espera.
    const w = track.findIndex((b) => Math.abs(b.t0 - l) < 1e-9 && b.ms.includes(waiting));
    if (w >= 0) i = w;
  }
  const b = i >= 0 ? track[i] : null;
  const tool = b?.tool || sim.tools[0] || "T0101";
  const ts = setupOf(tools, tool);
  const p = b ? (waiting != null ? b.start : posAt(b, l)) : null;
  const done = g > sync.ends[h] + 1e-9;
  const cutting = !!b && b.cutting && waiting == null && !done && l <= b.t1 + 1e-9 && (!enabled || enabled.has(b.pass));
  return {
    head: h, tool, nose: ts.nose, dia: ts.dia ?? FALLBACK_TOOL.dia!,
    roller: p ? { z: p.z + ts.f2z, r: p.r + ts.f2x / 2 } : null,
    x: p ? 2 * p.r : null, z: p ? p.z : null,
    f: b?.f ?? null, s: b?.s ?? null, line: b?.line ?? 0, text: b?.text ?? "",
    diecoat: !!b?.diecoat && !done, active: cutting, pass: b?.pass || 0, waiting, done, force: 0,
  };
}

export type EventKind = "tool" | "diecoatOn" | "diecoatOff" | "passStart" | "passEnd" | "wait";
export interface ProgEvent { kind: EventKind; head: 0 | 1; t: number; frame: number; label: string; line: number }

export function collectEvents(sim: NcProgramSim, sync: SyncInfo, h: 0 | 1, tools: ToolTable, enabled?: Set<number> | null): ProgEvent[] {
  const out: ProgEvent[] = [];
  const track = sim.track || [];
  const G = (l: number) => globalTime(sync, h, l);
  let spray = false;
  const passEnd = new Map<number, TrackBlock>();
  for (const b of track) if (b.cutting) passEnd.set(b.pass, b);
  const seen = new Set<number>();
  for (const b of track) {
    if (b.toolChange) {
      const ts = setupOf(tools, b.tool);
      out.push({ kind: "tool", head: h, t: G(b.t0), frame: 0, line: b.line, label: "Herramienta " + b.tool + " · R" + ts.nose + " · Ø" + (ts.dia ?? 280) });
    }
    if (b.diecoat !== spray) {
      spray = b.diecoat;
      out.push({ kind: spray ? "diecoatOn" : "diecoatOff", head: h, t: G(b.t0), frame: 0, line: b.line, label: spray ? "M9 · Diecoat ON" : "M10 · Diecoat OFF" });
    }
    if (b.cutting && !seen.has(b.pass)) {
      seen.add(b.pass);
      if (!enabled || enabled.has(b.pass)) {
        out.push({ kind: "passStart", head: h, t: G(b.t0), frame: 0, line: b.line, label: "Inicio P" + b.pass });
        const e = passEnd.get(b.pass)!;
        // El fin de pasada se ubica justo antes de una posible espera posterior.
        const tEnd = G(e.t0) + (e.t1 - e.t0);
        out.push({ kind: "passEnd", head: h, t: tEnd, frame: 0, line: e.line, label: "Fin P" + b.pass });
      }
    }
  }
  for (const p of sync.pairs) if (p.waiter === h && p.waitS > 0.05) out.push({ kind: "wait", head: h, t: p.release - p.waitS, frame: 0, line: 0, label: "Espera M" + p.code + " (" + p.waitS.toFixed(1) + " s)" });
  return out;
}

/** Tramos de diecoat en tiempo global. */
export interface SpraySpan { head: 0 | 1; t0: number; t1: number }
export function spraySpans(sim: NcProgramSim, sync: SyncInfo, h: 0 | 1): SpraySpan[] {
  const out: SpraySpan[] = [];
  let cur: SpraySpan | null = null;
  for (const b of sim.track || []) {
    if (b.diecoat) {
      const a = globalTime(sync, h, b.t0), e = a + (b.t1 - b.t0);
      if (!cur) { cur = { head: h, t0: a, t1: e }; out.push(cur); }
      else cur.t1 = Math.max(cur.t1, e);
    } else if (cur) { cur.t1 = Math.max(cur.t1, globalTime(sync, h, b.t0)); cur = null; }
  }
  return out;
}

/** Cobertura del recubrimiento: para cada franja en Z, el primer instante en que se pintó. */
export interface Coating { z0: number; step: number; first: Float32Array }
export const SPRAY_HALF = 10;
/** Semiancho en Z de la capa de diecoat sobre el casting alrededor de la boquilla (mm). */
export const COAT_HALF = 25;

export function buildCoating(sims: (NcProgramSim | null)[], sync: SyncInfo, tools: ToolTable, zMin: number, zMax: number, castZ0 = zMin, castZ1 = zMax): Coating | null {
  const step = 1;
  const n = Math.max(1, Math.ceil((zMax - zMin) / step) + 1);
  const first = new Float32Array(n).fill(Infinity);
  let any = false;
  sims.forEach((sim, h) => {
    if (!sim) return;
    for (const b of sim.track || []) {
      if (!b.diecoat || !b.start || !b.end) continue;
      const ts = setupOf(tools, b.tool);
      const pts = b.pts.length >= 2 ? b.pts : [b.start, b.end];
      let total = 0;
      for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].z - pts[i - 1].z, pts[i].r - pts[i - 1].r);
      const g0 = globalTime(sync, h, b.t0);
      const dt = b.t1 - b.t0;
      let acc = 0;
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i];
        const seg = Math.hypot(q.z - p.z, q.r - p.r);
        const k = Math.max(1, Math.ceil(Math.abs(q.z - p.z)));
        for (let j = 0; j <= k; j++) {
          const u = j / k;
          // La capa va sobre el casting: si la boquilla está fuera de su tramo en Z (p. ej. G04 en casa),
          // se pinta la zona de entrada del casting, el extremo más cercano a la boquilla.
          const zRaw = p.z + (q.z - p.z) * u + ts.f2z;
          const z = Math.max(castZ0, Math.min(castZ1, zRaw));
          const t = g0 + (total > 0 ? ((acc + seg * u) / total) * dt : 0);
          const i0 = Math.max(0, Math.floor((Math.max(castZ0, z - COAT_HALF) - zMin) / step));
          const i1 = Math.min(n - 1, Math.ceil((Math.min(castZ1, z + COAT_HALF) - zMin) / step));
          for (let c = i0; c <= i1; c++) { any = true; if (t < first[c]) first[c] = t; }
        }
        acc += seg;
      }
    }
  });
  return any ? { z0: zMin, step, first } : null;
}

export function coatedRanges(c: Coating | null | undefined, t: number): [number, number][] {
  const out: [number, number][] = [];
  if (!c) return out;
  let s = -1;
  for (let i = 0; i <= c.first.length; i++) {
    const on = i < c.first.length && c.first[i] <= t + 1e-6;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { out.push([c.z0 + s * c.step, c.z0 + (i - 1) * c.step]); s = -1; }
  }
  return out;
}

export function fmtTime(sec: number): string {
  const s = Math.max(0, sec || 0);
  const m = Math.floor(s / 60);
  return m + ":" + (s - m * 60).toFixed(1).padStart(4, "0");
}
