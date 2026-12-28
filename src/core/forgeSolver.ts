// Motor físico-geométrico de flow forming (axisimétrico, lagrangiano sobre la meridiana del mandril).
// - Nodos materiales fijos en la pared; cada nodo guarda su volumen de revolución.
// - El rodillo (círculo de nariz con offsets F2) limita el radio exterior => reduce espesor.
// - El volumen desplazado estira axialmente el material aguas abajo (conservación de volumen).
import type { P2 } from "./geom";
import { rAt } from "./profiles";
import { type NcProgramSim, type ToolTable, buildPasses, defaultTool } from "./ncsim";

export interface AlloyPreset {
  id: string;
  name: string;
  K: number;       // MPa a temperatura de referencia
  n: number;       // exponente de endurecimiento
  eps0: number;    // deformación previa
  tRef: number;    // temperatura de referencia °C
  tMelt: number;   // temperatura de referencia para ablandamiento
  soften: number;  // exponente de ablandamiento térmico
}

export const ALLOYS: AlloyPreset[] = [
  { id: "a356", name: "Aluminio A356 (fundido, 280 °C típico)", K: 330, n: 0.20, eps0: 0.01, tRef: 280, tMelt: 615, soften: 0.9 },
  { id: "6061o", name: "Aluminio 6061-O (recocido)", K: 205, n: 0.20, eps0: 0.005, tRef: 20, tMelt: 650, soften: 1.0 },
  { id: "6061t6", name: "Aluminio 6061-T6", K: 410, n: 0.05, eps0: 0.02, tRef: 20, tMelt: 650, soften: 1.0 },
];

export function flowStress(a: AlloyPreset, eps: number, tempC: number): number {
  const f = (T: number) => Math.pow(Math.max(0.05, (a.tMelt - T) / (a.tMelt - a.tRef)), a.soften);
  const kT = a.K * Math.min(3, f(tempC) / f(a.tRef) * (tempC <= a.tRef ? 1 : 1));
  return kT * Math.pow(a.eps0 + Math.max(0, eps), a.n);
}

export interface SolverOptions {
  alloy: AlloyPreset;
  tempC: number;
  heads: 1 | 2;
  enabledPasses: Set<number> | null; // null = todas
  tools: ToolTable;
  maxPassReduction: number;  // % por pasada (alerta desgarre)
  maxTotalReduction: number; // % acumulada
  minThickness: number;      // mm colisión
  frames: number;            // snapshots
  nodes: number;             // nodos materiales
  stretchDownstream: boolean;
}

export const DEFAULT_SOLVER: Omit<SolverOptions, "alloy" | "tools"> = {
  tempC: 280, heads: 1, enabledPasses: null, maxPassReduction: 45, maxTotalReduction: 70, minThickness: 0.5,
  frames: 200, nodes: 180, stretchDownstream: true,
};

export type AlertKind = "collision" | "tear" | "wrinkle";
export interface Alert { kind: AlertKind; pass: number; z: number; text: string }

export interface Snapshot {
  frame: number;
  pass: number;          // pasada activa (0 = inicio)
  passLabel: string;
  progress: number;      // 0..1 global
  tool: string;
  nose: number;
  roller: P2 | null;     // centro de nariz (con F2)
  rollerActive: boolean; // está cortando
  z: Float32Array;       // z de cada nodo material
  rm: Float32Array;      // radio del mandril bajo cada nodo
  t: Float32Array;       // espesor
  t0: Float32Array;      // espesor inicial del nodo
  red: Float32Array;     // reducción acumulada %
  redPass: Float32Array; // reducción de la pasada actual %
  eps: Float32Array;
  sig: Float32Array;     // MPa
  risk: Uint8Array;      // 0 ok, 1 separación/arruga, 2 sobre-reducción, 3 colisión
  length: number;        // largo axial actual (mm)
  tMin: number;
  redMax: number;
  sigMax: number;
  fr: number;            // kN radial
  fa: number;            // kN axial
  force: number;         // kN resultante
  block: string | null;
}

export interface PassInfo { id: number; tool: string; startFrame: number; endFrame: number; dir: 1 | -1; enabled: boolean }

export interface ForgeResult {
  snapshots: Snapshot[];
  passes: PassInfo[];
  alerts: Alert[];
  mandrel: P2[];
  preformOuter0: P2[];
  preformInner0: P2[];
  length0: number;
  thickness0: number;
  calcMs: number;
  nodeCount: number;
  maxForce: number;
  notes: string[];
  tailstock: TailstockState;
  dxfContour?: { outer: P2[]; inner?: P2[]; incompatible: boolean };
}

interface Station { s: number; z: number; r: number; tz: number; tr: number; nz: number; nr: number }

/** Curva del mandril parametrizada por longitud de arco, extendida más allá del frente. */
class MandrelCurve {
  st: Station[] = [];
  total = 0;
  zFront = 0;
  constructor(profile: P2[], extend = 400) {
    const p = profile.slice().sort((a, b) => a.z - b.z);
    const pts: P2[] = [];
    for (const q of p) { const l = pts[pts.length - 1]; if (!l || Math.abs(q.z - l.z) > 1e-6 || Math.abs(q.r - l.r) > 1e-6) pts.push(q); }
    this.zFront = pts[pts.length - 1].z;
    // extender hacia atrás y adelante para que el material nunca salga de la curva
    const first = pts[0], last = pts[pts.length - 1];
    const back: P2 = { z: first.z - 60, r: first.r };
    const fwd: P2 = { z: last.z + extend, r: last.r + (last.r - pts[Math.max(0, pts.length - 3)].r) * 0 }; // sigue cilíndrico
    const all = [back, ...pts, fwd];
    let s = 0;
    for (let i = 0; i < all.length; i++) {
      if (i > 0) s += Math.hypot(all[i].z - all[i - 1].z, all[i].r - all[i - 1].r);
      this.st.push({ s, z: all[i].z, r: all[i].r, tz: 1, tr: 0, nz: 0, nr: 1 });
    }
    for (let i = 0; i < this.st.length; i++) {
      const a = this.st[Math.max(0, i - 1)], b = this.st[Math.min(this.st.length - 1, i + 1)];
      let tz = b.z - a.z, tr = b.r - a.r; const L = Math.hypot(tz, tr) || 1; tz /= L; tr /= L;
      this.st[i].tz = tz; this.st[i].tr = tr;
      // normal exterior: rotar tangente -90° si avanza en +z => (-tr, tz) apunta hacia +r
      let nz = -tr, nr = tz; if (nr < 0) { nz = -nz; nr = -nr; }
      this.st[i].nz = nz; this.st[i].nr = nr;
    }
    this.total = s;
  }
  at(s: number): Station {
    const st = this.st;
    if (s <= st[0].s) return { ...st[0], z: st[0].z + (s - st[0].s), s };
    const last = st[st.length - 1];
    if (s >= last.s) return { ...last, z: last.z + (s - last.s), s };
    let lo = 0, hi = st.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (st[m].s <= s) lo = m; else hi = m; }
    const a = st[lo], b = st[hi];
    const u = (s - a.s) / ((b.s - a.s) || 1);
    return { s, z: a.z + (b.z - a.z) * u, r: a.r + (b.r - a.r) * u, tz: a.tz, tr: a.tr, nz: a.nz, nr: a.nr };
  }
  /** s del punto de la curva con coordenada z (búsqueda binaria). */
  sOfZ(z: number): number {
    const st = this.st;
    if (z <= st[0].z) return st[0].s + (z - st[0].z);
    const last = st[st.length - 1];
    if (z >= last.z) return last.s + (z - last.z);
    let lo = 0, hi = st.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (st[m].z <= z) lo = m; else hi = m; }
    const a = st[lo], b = st[hi];
    const u = (z - a.z) / ((b.z - a.z) || 1e-9);
    return a.s + (b.s - a.s) * u;
  }
}

/** Radio exterior máximo permitido por el círculo del rodillo sobre la normal en (z,r). null si no toca. */
function rollerLimit(c: P2, R: number, st: Station): number | null {
  // punto de la superficie del mandril
  const pz = st.z, pr = st.r;
  const dz = pz - c.z, dr = pr - c.r;
  const b = dz * st.nz + dr * st.nr;
  const cc = dz * dz + dr * dr - R * R;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const u1 = -b - sq, u2 = -b + sq;
  // el rodillo está por fuera: interesa la entrada (menor u) si es positiva
  if (u2 <= 0) return null;
  return Math.max(0, u1);
}

export interface SolverInput {
  mandrel: P2[];
  preformOuter: P2[];      // cara exterior inicial
  preformInner?: P2[];     // cara interior inicial (si viene de STP/DXF); por defecto = mandril
  nc: NcProgramSim;
  /** Preforma real (.STP/.DXF): espesor inicial = cara exterior − mandril, solo sobre el mandril. */
  realPreform?: boolean;
  /** Preforma DXF: conservar y mostrar sus dos paredes originales. */
  dxfPreform?: boolean;
  /** Mostrar la posición radial real de la preforma en el fotograma inicial. */
  radialAdjusted?: boolean;
  /** Contrapunto (tailstock). */
  tailstock?: TailstockInput;
}

export interface TailstockInput {
  active: boolean;
  /** Posición Z manual (cara de contacto); null = Auto. */
  z: number | null;
  /** Ø plato manual; null = Auto. */
  diameter: number | null;
  thickness: number;
  /** Lado fijo: auto = según sentido de las pasadas. */
  fixedSide: "auto" | "front" | "back";
}

export interface TailstockState {
  active: boolean;
  z: number;          // cara de contacto (lado del rin)
  diameter: number;
  thickness: number;
  fixedSide: "front" | "back"; // front = +Z sujeto por el contrapunto, flujo hacia -Z
  holding: boolean;   // el contrapunto sujeta realmente el extremo +Z
}

/** La preforma es demasiado pequeña para montarse sobre prácticamente todo el mandril. */
export function dxfTooSmallForMandrel(outer: P2[], mandrel: P2[]): boolean {
  if (!outer.length || !mandrel.length) return false;
  let pMax = -Infinity;
  for (const p of outer) pMax = Math.max(pMax, p.r);
  let blocked = 0;
  const n = 100;
  const z0 = mandrel[0].z, z1 = mandrel[mandrel.length - 1].z;
  for (let i = 0; i <= n; i++) {
    const z = z0 + (z1 - z0) * (i + 0.5) / (n + 1);
    if (pMax <= rAt(mandrel, z) + 0.15) blocked++;
  }
  return blocked > n * 0.9;
}

export function solveForge(inp: SolverInput, opt: SolverOptions): ForgeResult {
  const res = solveForgeAligned(inp, opt);
  if (inp.radialAdjusted && !res.dxfContour?.incompatible && inp.preformInner && inp.preformInner.length > 1) {
    // El fotograma inicial representa las dos paredes tal como el usuario las alineó.
    const s = res.snapshots[0];
    if (s) {
      let minT = Infinity;
      for (let i = 0; i < s.z.length; i++) {
        const ri = Math.max(0, rAt(inp.preformInner, s.z[i]));
        const ro = Math.max(ri, rAt(inp.preformOuter, s.z[i]));
        s.rm[i] = ri;
        s.t[i] = ro - ri;
        minT = Math.min(minT, s.t[i]);
      }
      s.tMin = minT;
    }
    res.preformInner0 = res.preformOuter0.map((p) => ({ z: p.z, r: Math.max(0, rAt(inp.preformInner!, p.z)) }));
    if (!inp.dxfPreform) {
      // Conservar también el contorno completo de STEP y de la preforma paramétrica.
      res.dxfContour = { outer: inp.preformOuter.slice(), inner: inp.preformInner.slice(), incompatible: false };
    }
  }
  return res;
}

function solveForgeAligned(inp: SolverInput, opt: SolverOptions): ForgeResult {
  const hasInner = !!inp.dxfPreform && !!inp.preformInner && inp.preformInner.length > 1;
  if (!inp.dxfPreform) return solveForgeBase(inp, opt);
  const po = inp.preformOuter, mm = inp.mandrel;
  let pm = 0, mmax = 0;
  for (const p of po) pm = Math.max(pm, p.r);
  for (const p of mm) mmax = Math.max(mmax, p.r);
  const pLen = po.length ? po[po.length - 1].z - po[0].z : 0;
  const mLen = mm.length ? mm[mm.length - 1].z - mm[0].z : 0;
  const oversized = hasInner && mLen > 0 && mmax > 0 && (pLen > 3 * mLen || pm > 3 * mmax);
  const incompatible = hasInner && (oversized || dxfTooSmallForMandrel(po, mm));
  const res = solveForgeBase(inp, opt);
  res.dxfContour = { outer: inp.preformOuter.slice(), inner: hasInner ? inp.preformInner!.slice() : undefined, incompatible };
  if (incompatible) {
    const outer = inp.preformOuter, inner = inp.preformInner!;
    const z0 = outer[0].z, z1 = outer[outer.length - 1].z;
    const msg = oversized
      ? "La preforma DXF mide " + pLen.toFixed(1) + " mm de largo y Ø máx. " + (2 * pm).toFixed(1) +
        " mm, mucho más que el mandril. Se muestra el DXF original sin simular; revisa la calibración de escala."
      : "La preforma DXF (Ø máx. " + (2 * pm).toFixed(1) + " mm) es más pequeña que el mandril (Ø máx. " +
        (2 * mmax).toFixed(1) + " mm). Se muestra el DXF original sin simular; revisa la escala y los archivos cargados.";
    const N = res.nodeCount;
    const z = new Float32Array(N), rm = new Float32Array(N), t = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      z[i] = z0 + (z1 - z0) * i / (N - 1);
      rm[i] = rAt(inner, z[i]);
      t[i] = Math.max(0, rAt(outer, z[i]) - rm[i]);
    }
    for (const s of res.snapshots) {
      s.z = z.slice(); s.rm = rm.slice(); s.t = t.slice(); s.t0 = t.slice();
      s.red.fill(0); s.eps.fill(0); s.sig.fill(0); s.risk.fill(0);
      s.length = z1 - z0; s.tMin = Math.min(...t); s.redMax = 0;
      s.sigMax = 0; s.fr = 0; s.fa = 0; s.force = 0;
    }
    res.preformOuter0 = outer.slice();
    res.preformInner0 = inner.slice();
    res.length0 = z1 - z0;
    res.thickness0 = t.reduce((a, b) => a + b, 0) / N;
    res.maxForce = 0;
    res.alerts = [{ kind: "collision", pass: 0, z: z0, text: msg }];
    res.notes.push(msg);
  }
  return res;
}

function solveForgeBase(inp: SolverInput, opt: SolverOptions): ForgeResult {
  const tStart = performance.now();
  const notes: string[] = [];
  const curve = new MandrelCurve(inp.mandrel);
  let outer0 = inp.preformOuter.slice().sort((a, b) => a.z - b.z);
  let zP0 = outer0[0].z, zP1 = outer0[outer0.length - 1].z;
  const mand = inp.mandrel.slice().sort((a, b) => a.z - b.z);
  const zMandrelMin = mand[0].z, zMandrelMax = mand[mand.length - 1].z;
  if (inp.realPreform) {
    // Solo el tramo donde la preforma cubre el mandril: nada colgando a la izquierda (Z < zMandrelMin)
    // ni más allá del frente del mandril, y solo donde la cara exterior queda fuera del mandril.
    const lo = Math.max(zP0, zMandrelMin), hi = Math.min(zP1, zMandrelMax);
    const ok = (z: number) => rAt(outer0, z) > rAt(mand, z) + 0.15;
    let a = lo, b = hi;
    if (hi > lo) {
      const zs: number[] = [];
      for (let z = lo; z <= hi + 1e-9; z += 0.25) zs.push(z);
      // tramo continuo más largo con material fuera del mandril
      let bestA = -1, bestB = -1, curA = -1;
      for (let k = 0; k <= zs.length; k++) {
        const good = k < zs.length && ok(zs[k]);
        if (good && curA < 0) curA = k;
        if (!good && curA >= 0) { if (bestA < 0 || k - 1 - curA > bestB - bestA) { bestA = curA; bestB = k - 1; } curA = -1; }
      }
      if (bestA >= 0) { a = zs[bestA]; b = zs[bestB]; }
    }
    // zona de nariz/fondo: donde el mandril cae hacia el centro (receso) y la "pared" deja de ser pared de barril
    if (b - a > 2) {
      const ts: number[] = [];
      const dxfInner = inp.dxfPreform && inp.preformInner && inp.preformInner.length > 1 ? inp.preformInner : null;
      for (let z = a; z <= b + 1e-9; z += 0.5) {
        // En un DXF cerrado se usa el espesor real entre sus dos paredes,
        // salvo que la pared interior quede claramente dentro del mandril.
        if (dxfInner) {
          const ri = rAt(dxfInner, z), rm = rAt(mand, z);
          const base = ri < rm - 2 ? rm : ri;
          ts.push(Math.max(0, rAt(outer0, z) - base));
        } else ts.push(Math.max(0, rAt(outer0, z) - rAt(mand, z)));
      }
      const sorted = ts.slice().sort((x, y) => x - y);
      const med = sorted[Math.floor(sorted.length / 2)] || 1;
      // avanzar desde atrás por el barril y cortar donde el espesor salta (inicio del receso de nariz)
      const lim = Math.max(3 * med, med + 15);
      let kEnd = ts.length - 1;
      let seenBarrel = false;
      for (let k = 0; k < ts.length; k++) {
        if (ts[k] <= lim) seenBarrel = true;
        else if (seenBarrel && k > ts.length * 0.5) { kEnd = k - 1; break; }
      }
      const bNew = a + kEnd * 0.5;
      if (bNew < b - 0.5 && bNew - a > 2) { b = bNew; notes.push("Preforma real: se excluye la zona de nariz/fondo (Z > " + b.toFixed(1) + ") donde el espesor no es pared de barril."); }
    }
    if (b - a > 2) {
      zP0 = a; zP1 = b;
      outer0 = [{ z: a, r: rAt(outer0, a) }, ...outer0.filter((q) => q.z > a + 1e-6 && q.z < b - 1e-6), { z: b, r: rAt(outer0, b) }];
    }
  }
  const N = Math.max(40, Math.min(400, opt.nodes | 0));

  // nodos materiales equiespaciados en z sobre la preforma inicial
  const zN = new Float64Array(N), sN = new Float64Array(N);
  const t = new Float64Array(N), t0 = new Float64Array(N), tPass = new Float64Array(N);
  const eps = new Float64Array(N), vol = new Float64Array(N);
  const innerAt = (z: number) => {
    const rm = rAt(inp.mandrel, z);
    if (inp.realPreform) return rm; // la preforma se apoya en el mandril: t0 = r_exterior − r_mandril
    return inp.preformInner && inp.preformInner.length > 1 ? Math.max(rm, rAt(inp.preformInner, z)) : rm;
  };
  for (let i = 0; i < N; i++) {
    const z = zP0 + ((zP1 - zP0) * i) / (N - 1);
    zN[i] = z; sN[i] = curve.sOfZ(z);
    const tt = Math.max(inp.realPreform ? 0.05 : 0.2, rAt(outer0, z) - innerAt(z));
    t[i] = tt; t0[i] = tt; tPass[i] = tt;
  }
  const volumeOf = (i: number, ds: number) => {
    const st = curve.at(sN[i]);
    const rMid = st.r + t[i] / 2;
    return 2 * Math.PI * rMid * t[i] * ds;
  };
  const dsOf = (i: number) => {
    if (N === 1) return 1;
    if (i === 0) return (sN[1] - sN[0]) / 2 + (sN[1] - sN[0]) / 2;
    if (i === N - 1) return sN[N - 1] - sN[N - 2];
    return (sN[i + 1] - sN[i - 1]) / 2;
  };
  for (let i = 0; i < N; i++) vol[i] = volumeOf(i, dsOf(i));
  const length0 = zP1 - zP0;
  const thickness0 = t0.reduce((a, b) => a + b, 0) / N;

  // trayectoria de corte
  const passesAll = buildPasses(inp.nc, opt.tools, 0.25);
  const feedOf = new Map<number, { f: number; s: number }>();
  for (const m of inp.nc.moves) if (!m.rapid && !feedOf.has(m.pass)) feedOf.set(m.pass, { f: m.f || 450, s: m.s || 200 });

  interface Sample { z: number; r: number; pass: number; tool: string; R: number; rapid: boolean; block: string | null; f: number; rpm: number }
  const samples: Sample[] = [];
  const passDir = new Map<number, 1 | -1>();
  for (const p of passesAll) {
    const enabled = !opt.enabledPasses || opt.enabledPasses.has(p.id);
    const fs = feedOf.get(p.id) || { f: 450, s: 200 };
    const R = (opt.tools[p.tool] || defaultTool(p.tool)).nose;
    const cs = p.centers;
    if (cs.length < 2) continue;
    const dir: 1 | -1 = cs[cs.length - 1].z >= cs[0].z ? 1 : -1;
    passDir.set(p.id, dir);
    if (!enabled) continue;
    // acercamiento rápido (visual)
    samples.push({ z: cs[0].z, r: cs[0].r + 25, pass: p.id, tool: p.tool, R, rapid: true, block: null, f: fs.f, rpm: fs.s });
    samples.push({ z: cs[0].z, r: cs[0].r, pass: p.id, tool: p.tool, R, rapid: true, block: null, f: fs.f, rpm: fs.s });
    const blk = p.moves[0]?.n ?? null;
    for (const c of cs) samples.push({ z: c.z, r: c.r, pass: p.id, tool: p.tool, R, rapid: false, block: blk, f: fs.f, rpm: fs.s });
    const e = cs[cs.length - 1];
    samples.push({ z: e.z, r: e.r + 25, pass: p.id, tool: p.tool, R, rapid: true, block: null, f: fs.f, rpm: fs.s });
  }

  // ---- Contrapunto / lado fijo ----
  const tsIn: TailstockInput = inp.tailstock || { active: false, z: null, diameter: null, thickness: 40, fixedSide: "auto" };
  let negDir = 0, posDir = 0;
  for (const p of passesAll) { if (opt.enabledPasses && !opt.enabledPasses.has(p.id)) continue; if ((passDir.get(p.id) || 1) < 0) negDir++; else posDir++; }
  let fixedSide: "front" | "back";
  if (tsIn.fixedSide === "front" || tsIn.fixedSide === "back") fixedSide = tsIn.fixedSide;
  else fixedSide = negDir > posDir ? "front" : "back";
  const holdFront = tsIn.active && fixedSide === "front";
  const mandMaxR = Math.max(...mand.map((q) => q.r));
  const tsZAuto = zMandrelMax;
  const tsZ = tsIn.z != null && Number.isFinite(tsIn.z) ? tsIn.z : tsZAuto;
  const tsD = tsIn.diameter != null && tsIn.diameter > 1 ? tsIn.diameter : Math.round(2 * mandMaxR * 0.8);
  const tailstock: TailstockState = { active: tsIn.active, z: tsZ, diameter: tsD, thickness: Math.max(2, tsIn.thickness || 40), fixedSide, holding: holdFront };
  if (tsIn.active) notes.push(holdFront
    ? "Contrapunto activo: sujeta el frente (+Z) en Z " + tsZ.toFixed(1) + "; el material fluye hacia -Z (base trasera / labio)."
    : "Contrapunto visible en Z " + tsZ.toFixed(1) + "; lado fijo: base trasera (-Z), flujo hacia +Z.");

  const alerts: Alert[] = [];
  const alertKeys = new Set<string>();
  const addAlert = (a: Alert) => { const k = a.kind + ":" + a.pass; if (!alertKeys.has(k)) { alertKeys.add(k); alerts.push(a); } };

  const snapshots: Snapshot[] = [];
  const risk = new Uint8Array(N);
  let curPass = 0;
  let curTool = passesAll[0]?.tool || "T0101";
  let curNose = 12;
  let lastRoller: P2 | null = null;
  let fr = 0, fa = 0;

  const snapshot = (frame: number, progress: number, smp: Sample | null, active: boolean): Snapshot => {
    const z = new Float32Array(N), rm = new Float32Array(N), tt = new Float32Array(N), tt0 = new Float32Array(N);
    const red = new Float32Array(N), rp = new Float32Array(N), ee = new Float32Array(N), sg = new Float32Array(N);
    let tMin = Infinity, redMax = 0, sigMax = 0;
    for (let i = 0; i < N; i++) {
      const st = curve.at(sN[i]);
      z[i] = st.z; rm[i] = st.r; tt[i] = t[i]; tt0[i] = t0[i];
      red[i] = ((t0[i] - t[i]) / t0[i]) * 100;
      rp[i] = ((tPass[i] - t[i]) / tPass[i]) * 100;
      ee[i] = eps[i];
      sg[i] = eps[i] > 1e-6 ? flowStress(opt.alloy, eps[i], opt.tempC) : 0;
      if (t[i] < tMin) tMin = t[i];
      if (red[i] > redMax) redMax = red[i];
      if (sg[i] > sigMax) sigMax = sg[i];
    }
    const length = z[N - 1] - z[0];
    return {
      frame, pass: curPass, passLabel: curPass ? "P" + curPass : "Inicio", progress,
      tool: smp?.tool || curTool, nose: smp?.R || curNose,
      roller: smp ? { z: smp.z, r: smp.r } : lastRoller, rollerActive: active,
      z, rm, t: tt, t0: tt0, red, redPass: rp, eps: ee, sig: sg, risk: risk.slice(),
      length, tMin, redMax, sigMax, fr, fa, force: Math.hypot(fr, fa), block: smp?.block ?? null,
    };
  };

  snapshots.push(snapshot(0, 0, null, false));

  const total = samples.length;
  const framesTarget = Math.max(30, Math.min(400, opt.frames));
  const every = Math.max(1, Math.floor(total / framesTarget));
  const passFrames: PassInfo[] = passesAll.map((p) => ({ id: p.id, tool: p.tool, startFrame: -1, endFrame: -1, dir: passDir.get(p.id) || 1, enabled: !opt.enabledPasses || opt.enabledPasses.has(p.id) }));

  const anchorBack = true; // la base (extremo trasero) queda sujeta; el material fluye hacia el frente
  void anchorBack;

  for (let k = 0; k < total; k++) {
    const smp = samples[k];
    lastRoller = { z: smp.z, r: smp.r };
    if (smp.pass !== curPass) {
      // nueva pasada: guardar espesor al inicio de pasada
      curPass = smp.pass;
      for (let i = 0; i < N; i++) tPass[i] = t[i];
      risk.fill(0);
    }
    curTool = smp.tool; curNose = smp.R;
    const dir = passDir.get(smp.pass) || 1;
    if (!smp.rapid) {
      const c: P2 = { z: smp.z, r: smp.r };
      let contactLen = 0, sigSum = 0, nContact = 0, depthMax = 0;
      let minGap = Infinity;
      // 1) reducción por el rodillo
      const reduced: number[] = [];
      for (let i = 0; i < N; i++) {
        const st = curve.at(sN[i]);
        if (Math.abs(st.z - c.z) > smp.R + 2 && Math.hypot(st.z - c.z, st.r - c.r) > smp.R + t[i] + 2) continue;
        // distancia del centro al mandril
        const dCentre = Math.hypot(st.z - c.z, st.r - c.r);
        // Solo superficies que miran hacia afuera en radial (no caras de hombro/tope axiales)
        if (st.nr < 0.35) continue;
        const lim = rollerLimit(c, smp.R, st);
        if (lim == null) {
          if (dCentre < smp.R + 0.5 && Math.abs(st.z - c.z) < smp.R) minGap = Math.min(minGap, dCentre - smp.R);
          continue;
        }
        minGap = Math.min(minGap, lim);
        if (lim < t[i] - 1e-4) {
          const tNew = Math.max(0.05, lim);
          const depth = t[i] - tNew;
          eps[i] += (2 / Math.sqrt(3)) * Math.abs(Math.log(t[i] / tNew));
          t[i] = tNew;
          reduced.push(i);
          depthMax = Math.max(depthMax, depth);
          contactLen += 1;
          sigSum += flowStress(opt.alloy, eps[i], opt.tempC);
          nContact++;
          if (tNew <= opt.minThickness) { risk[i] = 3; addAlert({ kind: "collision", pass: smp.pass, z: st.z, text: "Colisión rodillo–mandril en P" + smp.pass + " (Z " + st.z.toFixed(1) + ", espesor " + tNew.toFixed(2) + " mm)" }); }
        }
      }
      if (minGap <= opt.minThickness && minGap < Infinity && minGap <= 0.5) {
        addAlert({ kind: "collision", pass: smp.pass, z: c.z, text: "Rodillo muy cerca del mandril en P" + smp.pass + " (holgura " + minGap.toFixed(2) + " mm)" });
      }
      // 2) estiramiento por conservación de volumen
      if (reduced.length) {
        const newS = new Float64Array(N);
        // Preforma real (.STP de rin ya formado): la base/labio trasero queda sujeto y el material fluye hacia +Z,
        // aunque el rodillo avance hacia -Z (nunca se empuja material detrás del mandril).
        if (holdFront) {
          // Contrapunto sujeta el frente (+Z): tope rígido, el material fluye hacia -Z.
          const sTs = curve.sOfZ(tsZ);
          newS[N - 1] = Math.min(sN[N - 1], sTs);
          for (let i = N - 2; i >= 0; i--) {
            const dsOld = sN[i + 1] - sN[i];
            const st = curve.at((sN[i] + sN[i + 1]) / 2);
            const rMid = st.r + t[i] / 2;
            const dsNew = vol[i] / (2 * Math.PI * Math.max(1, rMid) * Math.max(opt.minThickness, t[i]));
            newS[i] = newS[i + 1] - Math.max(dsOld, dsNew);
          }
        } else if (dir >= 0 || inp.realPreform) {
          // base sujeta: recalcular espaciamientos desde atrás hacia adelante
          newS[0] = sN[0];
          for (let i = 1; i < N; i++) {
            const dsOld = sN[i] - sN[i - 1];
            const j = i - 1; // elemento entre i-1 e i, representado por nodo i-1
            const st = curve.at((sN[i] + sN[i - 1]) / 2);
            const rMid = st.r + t[j] / 2;
            const dsNew = vol[j] / (2 * Math.PI * Math.max(1, rMid) * Math.max(opt.minThickness, t[j]));
            // no permitir compresión axial del elemento
            newS[i] = newS[i - 1] + Math.max(dsOld, dsNew);
            void j;
          }
        } else {
          // avance hacia -Z: frente sujeto, material fluye hacia atrás
          newS[N - 1] = sN[N - 1];
          for (let i = N - 2; i >= 0; i--) {
            const dsOld = sN[i + 1] - sN[i];
            const st = curve.at((sN[i] + sN[i + 1]) / 2);
            const rMid = st.r + t[i] / 2;
            const dsNew = vol[i] / (2 * Math.PI * Math.max(1, rMid) * Math.max(opt.minThickness, t[i]));
            newS[i] = newS[i + 1] - Math.max(dsOld, dsNew);
          }
        }
        for (let i = 0; i < N; i++) sN[i] = newS[i];
      }
      if (holdFront) {
        const sTs = curve.sOfZ(tsZ);
        for (let i = 0; i < N; i++) if (sN[i] > sTs) sN[i] = sTs - (N - 1 - i) * 1e-4;
      }
      // 3) fuerzas
      if (nContact > 0) {
        const sig = sigSum / nContact;
        const feedRev = smp.f / Math.max(20, smp.rpm); // mm/rev
        const lc = Math.sqrt(Math.max(0.01, 2 * smp.R * depthMax)); // longitud de contacto meridiana
        const width = Math.max(0.3, feedRev * 1.6 + 0.8);
        const area = lc * width * opt.heads; // mm²
        const F = (sig * area * 1.15) / 1000; // kN
        fr = F * 0.86; fa = F * 0.5;
      } else {
        fr *= 0.8; fa *= 0.8;
        if (fr < 0.05) { fr = 0; fa = 0; }
      }
      // 4) alertas de reducción y arruga (se evalúan por nodo)
      for (let i = 0; i < N; i++) {
        const rp = ((tPass[i] - t[i]) / tPass[i]) * 100;
        const rc = ((t0[i] - t[i]) / t0[i]) * 100;
        if (risk[i] !== 3 && (rp > opt.maxPassReduction || rc > opt.maxTotalReduction)) {
          risk[i] = 2;
          addAlert({ kind: "tear", pass: smp.pass, z: curve.at(sN[i]).z, text: "Sobre-reducción / riesgo de desgarre en P" + smp.pass + " (Z " + curve.at(sN[i]).z.toFixed(1) + ": pasada " + rp.toFixed(0) + " %, acumulada " + rc.toFixed(0) + " %)" });
        }
      }
    } else {
      fr *= 0.5; fa *= 0.5; if (fr < 0.05) { fr = 0; fa = 0; }
    }

    const pf = passFrames.find((p) => p.id === smp.pass);
    if (pf) { if (pf.startFrame < 0) pf.startFrame = snapshots.length; pf.endFrame = snapshots.length; }

    const isPassEnd = k === total - 1 || samples[k + 1].pass !== smp.pass;
    if (k % every === 0 || isPassEnd || smp.rapid) {
      if (isPassEnd) {
        // arrugas: salto brusco de espesor entre nodos vecinos ya formados
        for (let i = 1; i < N - 1; i++) {
          const jump = Math.abs(t[i + 1] - t[i - 1]) / Math.max(0.5, t[i]);
          // zona de entrada (material aún sin formar junto a material formado) no cuenta como arruga
          const formed = t[i - 1] < 0.92 * t0[i - 1] && t[i + 1] < 0.92 * t0[i + 1];
          if (jump > 0.6 && formed && risk[i] === 0 && t[i] < t0[i] - 0.05) {
            risk[i] = 1;
            addAlert({ kind: "wrinkle", pass: smp.pass, z: curve.at(sN[i]).z, text: "Cambio brusco de espesor / riesgo de arruga en P" + smp.pass + " (Z " + curve.at(sN[i]).z.toFixed(1) + ")" });
          }
        }
      }
      snapshots.push(snapshot(snapshots.length, (k + 1) / total, smp, !smp.rapid));
      if (pf) pf.endFrame = snapshots.length - 1;
    }
  }
  if (!samples.length) notes.push("El programa NC no tiene movimientos de corte (G01/G02/G03) en las pasadas activas.");
  // fijar fin de pasada
  for (const p of passFrames) if (p.startFrame < 0) { p.startFrame = snapshots.length - 1; p.endFrame = snapshots.length - 1; }
  const last = snapshots[snapshots.length - 1];
  last.progress = 1;
  // Si el contrapunto no sujeta el frente (base trasera fija, flujo hacia +Z), se dibuja justo detrás
  // del extremo libre final para no atravesar el material estirado (demo hacia adelante).
  if (tsIn.active && !holdFront && !(tsIn.z != null && Number.isFinite(tsIn.z))) {
    let zFree = zMandrelMax;
    for (const sn of snapshots) zFree = Math.max(zFree, sn.z[sn.z.length - 1]);
    tailstock.z = Math.ceil((zFree + 3) * 10) / 10;
  }
  const maxForce = snapshots.reduce((m, s) => Math.max(m, s.force), 0);
  const preformInner0: P2[] = [];
  for (let i = 0; i < N; i++) { const z = zP0 + ((zP1 - zP0) * i) / (N - 1); preformInner0.push({ z, r: innerAt(z) }); }
  return {
    snapshots, passes: passFrames, alerts, mandrel: inp.mandrel, preformOuter0: outer0, preformInner0,
    length0, thickness0, calcMs: performance.now() - tStart, nodeCount: N, maxForce, notes, tailstock,
  };
}

/** Puntos de la cara exterior del rin en un snapshot. */
export function outerSurface(s: Snapshot): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < s.z.length; i++) out.push({ z: s.z[i], r: s.rm[i] + s.t[i] });
  return out;
}
export function innerSurface(s: Snapshot): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < s.z.length; i++) out.push({ z: s.z[i], r: s.rm[i] });
  return out;
}
