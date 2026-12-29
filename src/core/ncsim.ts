// Simulación del programa NC Variforma: pasadas, herramientas, offsets F2 y círculos de rodillo.
import { simulate } from "./nc/simulate";
import { stripComments } from "./nc/comments";
import { intWords, parseWords } from "./nc/parse";
import type { SimBlock } from "./nc/types";
import { type P2, densify } from "./geom";
import { DEFAULT_TOOLS, FALLBACK_TOOL, findTool, isCancelTool } from "./tools";

export interface ToolSetup { nose: number; dia?: number; f2x: number; f2z: number } // f2x en diámetro (mm), f2z axial (mm)
export type ToolTable = Record<string, ToolSetup>;

export interface NcMove {
  n: string | null;
  g: number;
  tool: string;
  pts: P2[]; // centro de nariz (z, r) SIN offsets
  rapid: boolean;
  pass: number;
  f: number | null; // avance modal mm/min
  s: number | null; // RPM modal
  t0?: number;
  t1?: number;
  line?: number;
  text?: string;
  diecoat?: boolean;
}

export interface NcPass { id: number; tool: string; moves: NcMove[]; centers: P2[] }

/** Bloque de la línea de tiempo de un programa. */
export interface TrackBlock {
  t0: number;
  t1: number;
  line: number;
  text: string;
  tool: string;
  diecoat: boolean;
  f: number | null;
  s: number | null;
  start: P2 | null;
  end: P2 | null;
  pts: P2[];
  pass: number;
  cutting: boolean;
  ms: number[];
  toolChange: boolean;
  kind: string;
}

export interface NcProgramSim {
  moves: NcMove[];
  tools: string[];
  programs: { o: number | null; nLines: number }[];
  notes: string[];
  cuttingCount: number;
  track?: TrackBlock[];
  duration?: number;
}

export function defaultTool(tool: string): ToolSetup {
  const f = findTool(DEFAULT_TOOLS, tool);
  return { ...(f ? f.setup : FALLBACK_TOOL) };
}

export function setupOf(table: ToolTable, tool: string): ToolSetup {
  const f = findTool(table, tool);
  return f ? f.setup : FALLBACK_TOOL;
}

export function simulateNc(text: string): NcProgramSim {
  const sim = simulate(text, { skipBlockDelete: false });
  const moves: NcMove[] = [];
  const tools: string[] = [];
  let track: TrackBlock[] = [];
  let tool = "T0101";
  let pass = 0;
  let inCut = false;
  let clock = 0;
  const collect = (blocks: SimBlock[]) => {
    // Antes del primer T se muestra la primera herramienta real del programa.
    const firstReal = blocks.find((b) => b.tool && !isCancelTool(b.tool))?.tool;
    if (firstReal && !track.length) tool = firstReal;
    let pos: P2 | null = track.length ? track[track.length - 1].end : null;
    const base = blocks.length ? blocks[0].t0 : 0;
    const off = clock;
    for (const b of blocks) {
      const body = stripComments(b.raw || b.text || "");
      const words = parseWords(body);
      const ms = intWords(words, "M");
      const tWords = intWords(words, "T");
      const prevTool = tool;
      if (b.tool && !isCancelTool(b.tool)) tool = b.tool;
      const t0 = off + (b.t0 - base), t1 = off + (b.t1 - base);
      clock = Math.max(clock, t1);
      const pts = (b.points || []).map(([z, x]) => ({ z, r: x / 2 }));
      const start = b.startX != null && b.startZ != null ? { z: b.startZ, r: b.startX / 2 } : pos;
      const end = b.endX != null && b.endZ != null ? { z: b.endZ, r: b.endX / 2 } : start;
      pos = end;
      const tb: TrackBlock = {
        t0, t1, line: b.line, text: (b.raw || b.text || "").trim(), tool, diecoat: b.diecoat,
        f: b.f ?? null, s: b.s ?? null, start, end, pts, pass: 0, cutting: false, ms,
        toolChange: tWords.length > 0 && !isCancelTool(b.tool) && (tool !== prevTool || !track.some((q) => q.toolChange)),
        kind: b.kind,
      };
      if (b.kind !== "comment" && b.kind !== "end" && !b.skipped) track.push(tb);
      if (tWords.length && !isCancelTool(b.tool) && !tools.includes(tool)) tools.push(tool);
      if (b.kind !== "move" || !b.points || b.points.length < 2) continue;
      const g = b.g ?? 0;
      // Los movimientos con diecoat encendido son de rociado: no conforman la pieza.
      const rapid = g === 0 || b.diecoat;
      if (!rapid && (!inCut || (moves.length && moves[moves.length - 1].tool !== tool))) { pass++; inCut = true; }
      if (rapid) inCut = false;
      const t = tool;
      if (!tools.includes(t)) tools.push(t);
      tb.pass = rapid ? 0 : pass;
      tb.cutting = !rapid;
      moves.push({ n: b.n, g, tool: t, rapid, pass: rapid ? 0 : pass, f: b.f ?? null, s: b.s ?? null, pts, t0, t1, line: b.line, text: tb.text, diecoat: b.diecoat });
    }
  };
  collect(sim.blocks);
  let cuttingCount = moves.filter((m) => !m.rapid).length;
  const notes = sim.notes.slice();
  if (!cuttingCount && sim.programs.length > 1) {
    // ningún subprograma llamado: simular cada programa por separado
    moves.length = 0; tools.length = 0; pass = 0; track = []; clock = 0; tool = "T0101";
    for (const p of sim.programs) {
      if (p.o == null) continue;
      const sub = simulate("O" + p.o + "\nM98 P" + p.o + "\n" + text, { skipBlockDelete: false });
      inCut = false;
      collect(sub.blocks.filter((b) => b.oNumber === p.o));
    }
    cuttingCount = moves.filter((m) => !m.rapid).length;
  }
  // Rellenar posiciones iniciales desconocidas con la primera conocida.
  const firstPos = track.find((b) => b.start || b.end);
  const fp = firstPos ? (firstPos.start || firstPos.end) : null;
  if (fp) for (const b of track) { if (b.start || b.end) break; b.start = fp; b.end = fp; }
  for (const b of track) { if (!b.start) b.start = b.end; if (!b.end) b.end = b.start; }
  return { moves, tools, programs: sim.programs.map((p) => ({ o: p.o, nLines: p.nLines })), notes, cuttingCount, track, duration: clock };
}

export function buildPasses(sim: NcProgramSim, table: ToolTable, step = 0.1): NcPass[] {
  const map = new Map<number, NcPass>();
  for (const m of sim.moves) {
    if (m.rapid) continue;
    const ts = setupOf(table, m.tool);
    const pts = m.pts.map((p) => ({ z: p.z + ts.f2z, r: p.r + ts.f2x / 2 }));
    let ps = map.get(m.pass);
    if (!ps) { ps = { id: m.pass, tool: m.tool, moves: [], centers: [] }; map.set(m.pass, ps); }
    ps.moves.push({ ...m, pts });
    for (const p of pts) { const last = ps.centers[ps.centers.length - 1]; if (!last || Math.hypot(last.z - p.z, last.r - p.r) > 1e-9) ps.centers.push(p); }
  }
  const out = [...map.values()];
  for (const p of out) p.centers = densify(p.centers, step);
  return out;
}

export interface Disk { z: number; r: number; R: number; pass: number; tool: string }

export function rollerDisks(passes: NcPass[], table: ToolTable, include: (p: NcPass) => boolean = () => true): Disk[] {
  const out: Disk[] = [];
  for (const p of passes) {
    if (!include(p)) continue;
    const R = setupOf(table, p.tool).nose;
    for (const c of p.centers) out.push({ z: c.z, r: c.r, R, pass: p.id, tool: p.tool });
  }
  return out;
}
