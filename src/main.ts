// Variforma Forge · interfaz principal (100% local).
import "./style.css";
import type { P2 } from "./core/geom";
import { simulateNc, type ToolTable, type NcProgramSim } from "./core/ncsim";
import { DEFAULT_TOOLS, FALLBACK_TOOL, cloneTools, findTool, loadTools, normalizeTool, saveTools, toolLabel } from "./core/tools";
import { HEAD_NAMES, fmtTime, headColor, splitHeads } from "./core/timeline";
import { saveFile } from "./core/saveFile";
import { buildDxf } from "./core/export";
import {
  DEFAULT_ALIGN, DEFAULT_MANDREL, DEFAULT_PREFORM, mandrelParametric, preformParametric, profileFromDxf, profileFromStep,
  rAt, applyAlign, autoAlignPreformToMandrel, autoSeatDiameter, zRange, ncWorkZone, type AlignOpts, type MandrelParam, type PreformParam,
} from "./core/profiles";
import { DEMO_MANDREL, DEMO_PREFORM, demoNc, demoNcDual } from "./core/demo";
import { ALLOYS, DEFAULT_SOLVER, frameAtOrAfter, passName, solveForge, innerSurface, outerSurface, type AlloyPreset, type ForgeResult } from "./core/forgeSolver";
import { heatScale, type HeatMode } from "./colormap";
import { View2D } from "./view2d";
import { View3D } from "./view3d";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string, def = 0) => { const v = parseFloat(($<HTMLInputElement>(id)).value); return Number.isFinite(v) ? v : def; };

interface Loaded { kind: "param" | "step" | "dxf"; text?: string; name: string }

const state = {
  mandrelSrc: { kind: "param", name: "Paramétrico (demo)" } as Loaded,
  preformSrc: { kind: "param", name: "Paramétrica (demo)" } as Loaded,
  mandrelParam: { ...DEMO_MANDREL } as MandrelParam,
  preformParam: { ...DEMO_PREFORM } as PreformParam,
  mandrel: [] as P2[],
  preOuter: [] as P2[],
  preInner: [] as P2[] | undefined,
  ncText: demoNc(),
  ncName: "Demo sintética O9100",
  ncLoaded: false,
  nc: null as NcProgramSim | null,
  tools: loadTools() as ToolTable,
  enabled: new Set<number>(),
  nc2Text: "",
  nc2Name: "",
  nc2Loaded: false,
  nc2: null as NcProgramSim | null,
  enabled2: new Set<number>(),
  showCoat: true,
  heads: 1 as 1 | 2,
  alloy: { ...ALLOYS[0] } as AlloyPreset,
  tempC: 280,
  heat: "stress" as HeatMode,
  light: false,
  cut: 360 as 360 | 270 | 180,
  frame: 0,
  playing: false,
  speed: 1,
  result: null as ForgeResult | null,
  showPreform: true,
  rawPreOuter: null as P2[] | null,
  rawPreInner: null as P2[] | null,
  preformManual: false,
  lastAuto: null as { dz: number; flipZ: boolean; note: string } | null,
  fitKey: "",
};

const view2d = new View2D($<HTMLCanvasElement>("c2d"));
const view3d = new View3D($("c3d"), $("fallback3d"));

function toast(msg: string) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout((toast as any)._h); (toast as any)._h = setTimeout(() => (t.hidden = true), 3200);
}
function setStatus(id: string, msg: string, err = false) { const e = $(id); e.textContent = msg; e.classList.toggle("err", err); }

function align(): AlignOpts {
  return { ...DEFAULT_ALIGN, dz: num("mDz", 0), dDia: num("mDx", 0), flipZ: $<HTMLInputElement>("mFlip").checked, dxfY: ($<HTMLSelectElement>("dxfY").value as "diameter" | "radius") };
}
function alignPreform(): AlignOpts {
  return { ...DEFAULT_ALIGN, dz: num("pDz", 0), dDia: num("pDx", 0), flipZ: $<HTMLInputElement>("pFlip").checked, dxfY: ($<HTMLSelectElement>("pDxfY").value as "diameter" | "radius") };
}
function setDz(id: string, v: number) { $<HTMLInputElement>(id).value = String(Math.round(v * 100) / 100); }
function setDx(id: string, v: number) {
  const r = Math.round(v * 1e6) / 1e6;
  $<HTMLInputElement>(id).value = String(r === 0 ? 0 : r);
}
const signed = (v: number, digits = 2) => (v >= 0 ? "+" : "") + v.toFixed(digits);
function maxDiameter(pts: P2[]): number {
  let r = 0;
  for (const p of pts) if (Number.isFinite(p.r)) r = Math.max(r, p.r);
  return 2 * r;
}
function showDiameter(role: "mandrel" | "preform", pts: P2[], inner?: P2[]) {
  const el = $(role === "mandrel" ? "diaMandrel" : "diaPreform");
  let text = "Ø máx " + maxDiameter(pts).toFixed(2) + " mm";
  if (role === "preform" && inner && inner.length) text += " · Ø int. máx " + maxDiameter(inner).toFixed(2) + " mm";
  el.textContent = text;
}
function resetRadial(role: "mandrel" | "preform") {
  if (role === "mandrel") setDx("mDx", 0);
  else setDx("pDx", 0);
  setStatus("stRadialP", "");
}
const rawAlign = (): AlignOpts => ({ ...DEFAULT_ALIGN, dxfY: ($<HTMLSelectElement>("dxfY").value as "diameter" | "radius") });
const rawPreformAlign = (): AlignOpts => ({ ...DEFAULT_ALIGN, dxfY: ($<HTMLSelectElement>("pDxfY").value as "diameter" | "radius") });
const shift = (pts: P2[] | undefined, a: AlignOpts) => (pts ? applyAlign(pts, a) : undefined);

function fillParamInputs() {
  const m = state.mandrelParam, p = state.preformParam;
  const set = (id: string, v: number) => { $<HTMLInputElement>(id).value = String(v); };
  set("mZBase", m.zBase); set("mLen", m.length); set("mDBase", m.dBase); set("mDNose", m.dNose); set("mLipD", m.lipD); set("mLipLen", m.lipLen);
  set("pZStart", p.zStart); set("pLen", p.length); set("pT", p.thickness); set("pTf", p.frontThick);
}

function buildMandrel() {
  const a = align();
  try {
    if (state.mandrelSrc.kind === "step" && state.mandrelSrc.text) {
      const useInner = $<HTMLInputElement>("mInner").checked;
      const r = profileFromStep(state.mandrelSrc.text, "mandrel", a, state.mandrelSrc.name, useInner);
      state.mandrel = r.work.pts;
    } else if (state.mandrelSrc.kind === "dxf" && state.mandrelSrc.text) {
      const r = profileFromDxf(state.mandrelSrc.text, "mandrel", a, state.mandrelSrc.name);
      state.mandrel = r.work.pts;
    } else {
      state.mandrel = applyAlign(mandrelParametric(state.mandrelParam), a);
    }
    if (state.mandrel.length < 2) throw new Error("Perfil de mandril vacío.");
    setStatus("stMandrel", state.mandrelSrc.name + " · Z " + state.mandrel[0].z.toFixed(1) + " → " + state.mandrel[state.mandrel.length - 1].z.toFixed(1) + " mm");
  } catch (e) {
    setStatus("stMandrel", "Error: " + (e instanceof Error ? e.message : String(e)) + " · se usa paramétrico", true);
    state.mandrel = mandrelParametric(state.mandrelParam);
  }
  showDiameter("mandrel", state.mandrel);
}

function buildPreform() {
  const a = alignPreform();
  state.rawPreOuter = null; state.rawPreInner = null;
  try {
    if (state.preformSrc.kind === "param" || !state.preformSrc.text) {
      const r = preformParametric(state.preformParam, state.mandrel);
      state.preOuter = applyAlign(r.outer, a); state.preInner = applyAlign(r.inner, a);
    } else {
      const r = state.preformSrc.kind === "step"
        ? profileFromStep(state.preformSrc.text, "preform", rawPreformAlign(), state.preformSrc.name)
        : profileFromDxf(state.preformSrc.text, "preform", rawPreformAlign(), state.preformSrc.name);
      const outer = shift(r.outer || r.work.pts, a)!;
      const inner = shift(r.inner, a);
      state.rawPreOuter = r.outer || r.work.pts;
      state.rawPreInner = r.inner || null;
      if (outer.length < 3) throw new Error("Perfil de preforma vacío.");
      state.preOuter = outer; state.preInner = inner;
    }
    const z0 = state.preOuter[0].z, z1 = state.preOuter[state.preOuter.length - 1].z;
    setStatus("stPreform", state.preformSrc.name + " · Z " + z0.toFixed(1) + " → " + z1.toFixed(1) + " mm · largo " + (z1 - z0).toFixed(1) + " mm");
  } catch (e) {
    setStatus("stPreform", "Error: " + (e instanceof Error ? e.message : String(e)) + " · se usa paramétrica", true);
    const r = preformParametric(state.preformParam, state.mandrel);
    state.preOuter = r.outer; state.preInner = r.inner;
  }
  showDiameter("preform", state.preOuter, state.preInner);
}

/** Asienta la preforma radialmente desde su perfil base, sin acumular ajustes anteriores. */
function autoSeatPreform() {
  buildMandrel();
  const a = alignPreform();
  const baseAlign: AlignOpts = { ...a, dDia: 0 };
  let outer: P2[], inner: P2[] | undefined;
  try {
    if (state.preformSrc.kind === "param" || !state.preformSrc.text) {
      const r = preformParametric(state.preformParam, state.mandrel);
      outer = applyAlign(r.outer, baseAlign);
      inner = applyAlign(r.inner, baseAlign);
    } else {
      buildPreform();
      if (!state.rawPreOuter) throw new Error("No se pudo leer la preforma.");
      outer = applyAlign(state.rawPreOuter, baseAlign);
      inner = state.rawPreInner ? applyAlign(state.rawPreInner, baseAlign) : undefined;
    }
  } catch (e) {
    const msg = "No se pudo auto-asentar: " + (e instanceof Error ? e.message : String(e));
    setStatus("stRadialP", msg, true); toast(msg);
    return;
  }
  const open = !inner || inner.length < 2;
  let contact = open ? outer.map((q) => ({ z: q.z, r: Math.max(0, q.r - state.preformParam.thickness) })) : inner!;
  let res = autoSeatDiameter(state.mandrel, contact);
  let movedZ = false;
  if (!res && outer.length >= 2 && state.mandrel.length >= 2) {
    // Una preforma demasiado pequeña puede haber quedado automáticamente fuera del mandril.
    const m = zRange(state.mandrel), p = zRange(outer);
    setDz("pDz", num("pDz", 0) + (m.z0 + m.z1) / 2 - (p.z0 + p.z1) / 2);
    const dz = num("pDz", 0) - a.dz;
    contact = contact.map((q) => ({ z: q.z + dz, r: q.r }));
    res = autoSeatDiameter(state.mandrel, contact);
    movedZ = true;
    state.preformManual = true;
    setStatus("stAlignP", "Preforma centrada en Z sobre el mandril: ΔZ " + signed(num("pDz", 0)) + " mm");
  }
  if (!res) {
    const msg = "No hay traslape en Z entre la preforma y el mandril. Ajusta ΔZ primero.";
    setStatus("stRadialP", msg, true); toast(msg);
    recompute(true);
    return;
  }
  // Redondear hacia arriba conserva el contacto sin introducir penetración.
  const exact = res.dDia;
  const nearest = Math.round(exact * 1e6) / 1e6;
  const rounded = Math.abs(exact - nearest) < 1e-9 ? nearest : Math.ceil(exact * 1e6) / 1e6;
  setDx("pDx", rounded);
  const msg = "Auto-asentado Ø: ΔX " + signed(rounded) + " mm";
  setStatus("stRadialP", "🎯 " + msg + " · sin penetración" + (open ? " (perfil abierto: espesor paramétrico)" : "") + (movedZ ? " · Z centrado" : ""));
  recompute(true);
  refitViews();
  toast(msg);
}

/** Alinea automáticamente la preforma cargada (.STP/.DXF) sobre el mandril ya posicionado. */
function autoAlignPreform(announce = true): boolean {
  if (state.preformSrc.kind === "param" || !state.preformSrc.text) {
    if (announce) toast("La preforma paramétrica ya se genera sobre el mandril.");
    return false;
  }
  buildMandrel();
  buildPreform();
  if (!state.rawPreOuter) return false;
  const res = autoAlignPreformToMandrel({ outer: state.rawPreOuter, inner: state.rawPreInner || undefined }, state.mandrel, ncWorkZone(state.nc));
  setDz("pDz", res.dz);
  $<HTMLInputElement>("pFlip").checked = res.flipZ;
  state.preformManual = false;
  state.lastAuto = { dz: res.dz, flipZ: res.flipZ, note: res.note };
  setStatus("stAlignP", "🎯 Auto-alineado: ΔZ " + (res.dz >= 0 ? "+" : "") + res.dz.toFixed(2) + " mm" + (res.flipZ ? " · Z volteado" : "") + " · " + res.note.split(" · ")[0]);
  if (announce) toast("Preforma auto-alineada: ΔZ " + (res.dz >= 0 ? "+" : "") + res.dz.toFixed(2) + " mm");
  return true;
}

/**
 * Auto-alinear del mandril: si el mandril no se traslapa con la zona de corte del NC, lo corre para que sí;
 * después vuelve a asentar la preforma sobre el mandril.
 */
function autoAlignMandrel() {
  buildMandrel();
  const zone = ncWorkZone(state.nc);
  let moved = 0;
  if (zone && state.mandrelSrc.kind !== "param") {
    const m0 = state.mandrel[0].z, m1 = state.mandrel[state.mandrel.length - 1].z;
    const overlap = Math.min(m1, zone.z1) - Math.max(m0, zone.z0);
    if (overlap < 0.25 * (zone.z1 - zone.z0)) {
      moved = Math.round(((zone.z0 + zone.z1) / 2 - (m0 + m1) / 2) * 100) / 100;
      setDz("mDz", num("mDz", 0) + moved);
    }
  }
  const ok = autoAlignPreform(false);
  setStatus("stAlignM", "🎯 Mandril ΔZ " + num("mDz", 0).toFixed(2) + " mm" + (moved ? " (corrido " + moved.toFixed(2) + " hacia el NC)" : " (sin cambio)") + (ok ? " · preforma re-asentada" : ""));
  recompute(true);
  refitViews();
}

function refitViews() {
  view2d.resetView();
  view3d.fit();
  view3d.render();
}

const passesOf = (nc: NcProgramSim) => [...new Set(nc.moves.filter((m) => !m.rapid).map((m) => m.pass))];
function ncSummary(name: string, nc: NcProgramSim, passes: number[]) {
  const spray = (nc.track || []).some((b) => b.diecoat) ? " · diecoat" : "";
  return name + " · " + passes.length + " pasadas · " + nc.cuttingCount + " movimientos de corte" + spray;
}

function parseNc() {
  try {
    state.nc = simulateNc(state.ncText);
    const passes = passesOf(state.nc);
    state.enabled = new Set(passes);
    setStatus("stNc", ncSummary(state.ncName, state.nc, passes));
    renderPassChecks(passes, "passChecks", state.enabled);
    renderTools();
  } catch (e) {
    setStatus("stNc", "Error al leer NC: " + (e instanceof Error ? e.message : String(e)), true);
  }
}

function parseNc2() {
  if (!state.nc2Text) {
    state.nc2 = null; state.enabled2 = new Set();
    setStatus("stNc2", "Sin programa: carga el NC de Cabeza 2.");
    $("passChecks2").innerHTML = "";
    renderTools();
    return;
  }
  try {
    state.nc2 = simulateNc(state.nc2Text);
    const passes = passesOf(state.nc2);
    state.enabled2 = new Set(passes);
    setStatus("stNc2", ncSummary(state.nc2Name, state.nc2, passes));
    renderPassChecks(passes, "passChecks2", state.enabled2);
    renderTools();
  } catch (e) {
    state.nc2 = null;
    setStatus("stNc2", "Error al leer NC: " + (e instanceof Error ? e.message : String(e)), true);
  }
}

function renderPassChecks(passes: number[], boxId: string, set: Set<number>) {
  const box = $(boxId);
  box.innerHTML = "";
  for (const p of passes) {
    const l = document.createElement("label");
    const c = document.createElement("input"); c.type = "checkbox"; c.checked = set.has(p); c.dataset.pass = String(p);
    c.onchange = () => { if (c.checked) set.add(p); else set.delete(p); recompute(); };
    l.append(c, document.createTextNode("P" + p));
    box.append(l);
  }
}

function usedTools(): string[] {
  const all = [...(state.nc?.tools || []), ...(state.heads === 2 ? state.nc2?.tools || [] : [])];
  return [...new Set(all)];
}

function renderTools() {
  const tb = $<HTMLTableSectionElement>("toolTable").querySelector("tbody")!;
  tb.innerHTML = "";
  const used = usedTools();
  const usedKeys = new Set(used.map((t) => findTool(state.tools, t)?.key).filter(Boolean));
  const tools = Object.keys(state.tools).sort();
  for (const t of tools) {
    const ts = state.tools[t];
    const tr = document.createElement("tr");
    if (usedKeys.has(t)) tr.className = "used";
    tr.innerHTML = "<td>" + t + "</td>";
    (["nose", "dia", "f2x", "f2z"] as const).forEach((k) => {
      const td = document.createElement("td");
      const inp = document.createElement("input"); inp.type = "number"; inp.step = k === "dia" ? "1" : "0.1"; inp.value = String(ts[k] ?? FALLBACK_TOOL.dia); inp.dataset.tool = t; inp.dataset.k = k;
      inp.setAttribute("aria-label", t + " " + k);
      inp.onchange = () => {
        const v = parseFloat(inp.value);
        if (!Number.isFinite(v) || ((k === "nose" || k === "dia") && v <= 0)) { inp.value = String(state.tools[t][k]); toast("Valor no válido para " + t + "."); return; }
        state.tools[t][k] = v; saveTools(state.tools); recompute(true);
      };
      td.append(inp); tr.append(td);
    });
    const td = document.createElement("td");
    const del = document.createElement("button"); del.type = "button"; del.className = "tool-del"; del.textContent = "✕"; del.title = "Quitar " + t;
    del.onclick = () => {
      if (Object.keys(state.tools).length <= 1) { toast("Debe quedar al menos una herramienta."); return; }
      delete state.tools[t]; saveTools(state.tools); renderTools(); recompute(true);
    };
    td.append(del); tr.append(td);
    tb.append(tr);
  }
  const missing = used.filter((t) => !findTool(state.tools, t));
  const warn = $("stTools");
  warn.innerHTML = "";
  if (missing.length) {
    warn.append(document.createTextNode("No encontré " + missing.join(", ") + " en la tabla; uso un rodillo por defecto (R12 · Ø280, sin F2). "));
    for (const t of missing) {
      const b = document.createElement("button"); b.type = "button"; b.className = "btn mini"; b.textContent = "+ " + t;
      b.onclick = () => addTool(t);
      warn.append(b, document.createTextNode(" "));
    }
  }
}

function addTool(code: string) {
  const key = normalizeTool(code);
  if (!key) { toast("Escribe un código como T0303."); return; }
  if (state.tools[key]) { toast(key + " ya está en la tabla."); return; }
  state.tools[key] = { ...FALLBACK_TOOL };
  saveTools(state.tools); renderTools(); recompute(true);
  $<HTMLInputElement>("newTool").value = "";
}

function renderAlloy() {
  const sel = $<HTMLSelectElement>("alloy");
  if (!sel.options.length) for (const a of ALLOYS) { const o = document.createElement("option"); o.value = a.id; o.textContent = a.name; sel.append(o); }
  sel.value = state.alloy.id;
  $<HTMLInputElement>("alloyK").value = String(state.alloy.K);
  $<HTMLInputElement>("alloyN").value = String(state.alloy.n);
  $<HTMLInputElement>("alloyE0").value = String(state.alloy.eps0);
  $<HTMLInputElement>("temp").value = String(state.tempC);
}

let scale = heatScale([], state.heat);

const lastRadial = { m: 0, p: 0 };

function recompute(keepProgress = false) {
  lastRadial.m = num("mDx", 0); lastRadial.p = num("pDx", 0);
  if (!state.nc) return;
  buildMandrel();
  buildPreform();
  const prevProg = keepProgress && state.result ? state.frame / Math.max(1, state.result.snapshots.length - 1) : 0;
  const t0 = performance.now();
  try {
    state.result = solveForge(
      {
        mandrel: state.mandrel, preformOuter: state.preOuter, preformInner: state.preInner, nc: state.nc,
        dual: state.heads === 2, nc2: state.heads === 2 ? state.nc2 : null, enabledPasses2: state.enabled2,
        radialAdjusted: num("pDx", 0) !== 0 || num("mDx", 0) !== 0 || (state.preformSrc.kind === "dxf" && $<HTMLSelectElement>("pDxfY").value === "radius"), realPreform: state.preformSrc.kind !== "param", dxfPreform: state.preformSrc.kind === "dxf",
        tailstock: {
          active: $<HTMLInputElement>("tsActive").checked,
          z: $<HTMLInputElement>("tsAutoZ").checked ? null : num("tsZ", NaN),
          diameter: $<HTMLInputElement>("tsAutoD").checked ? null : num("tsD", NaN),
          thickness: num("tsT", 40),
          fixedSide: ($<HTMLSelectElement>("tsSide").value as "auto" | "front" | "back"),
        },
      },
      {
        ...DEFAULT_SOLVER, alloy: state.alloy, tempC: state.tempC, heads: state.heads, tools: state.tools,
        enabledPasses: state.enabled, maxPassReduction: num("limPass", 45), maxTotalReduction: num("limTotal", 70),
      },
    );
  } catch (e) {
    setStatus("stCalc", "Error de cálculo: " + (e instanceof Error ? e.message : String(e)), true);
    return;
  }
  const res = state.result;
  scale = heatScale(res.snapshots, state.heat);
  const slider = $<HTMLInputElement>("slider");
  slider.max = String(res.snapshots.length - 1);
  state.frame = Math.round(prevProg * (res.snapshots.length - 1));
  slider.value = String(state.frame);
  setStatus("stCalc", "Cálculo: " + res.calcMs.toFixed(0) + " ms · " + res.snapshots.length + " fotogramas · " + res.nodeCount + " nodos · total " + (performance.now() - t0).toFixed(0) + " ms");
  renderPassButtons();
  renderAlerts();
  renderEvents();
  renderMarks();
  if (res.dual) {
    const sy = res.sync;
    setStatus("stSync", !state.nc2 ? "Solo se simula Cabeza 1 hasta que cargues Cabeza 2."
      : "Ciclo " + fmtTime(sy.total) + " · " + (sy.pairs.length ? sy.pairs.length + " esperas sincronizadas (" + sy.codes.map((c) => "M" + c).join(", ") + ")" : "sin esperas M100–M199 comunes: ambas arrancan juntas") + (sy.issues.length ? " · " + sy.issues.join(" ") : ""), sy.issues.length > 0);
  }
  updateRemoveButtons();
  {
    const ts = res.tailstock;
    if ($<HTMLInputElement>("tsAutoZ").checked) $<HTMLInputElement>("tsZ").value = ts.z.toFixed(1);
    if ($<HTMLInputElement>("tsAutoD").checked) $<HTMLInputElement>("tsD").value = ts.diameter.toFixed(0);
    $<HTMLInputElement>("tsZ").disabled = $<HTMLInputElement>("tsAutoZ").checked;
    $<HTMLInputElement>("tsD").disabled = $<HTMLInputElement>("tsAutoD").checked;
    setStatus("stTail", !ts.active ? "Contrapunto desactivado." : ts.holding
      ? "Sujeta el frente en Z " + ts.z.toFixed(1) + " mm · flujo hacia −Z (labio trasero)."
      : "Visible en Z " + ts.z.toFixed(1) + " mm · base trasera sujeta, flujo hacia +Z.");
  }
  const fk = [state.mandrel[0]?.z.toFixed(2), state.mandrel[state.mandrel.length - 1]?.z.toFixed(2), res.preformOuter0[0]?.z.toFixed(2), res.preformOuter0[res.preformOuter0.length - 1]?.z.toFixed(2), state.heads].join("|");
  const changed = fk !== state.fitKey;
  state.fitKey = fk;
  draw();
  if (changed) refitViews();
}

function renderPassButtons() {
  const box = $("passBtns");
  box.innerHTML = "";
  const res = state.result; if (!res) return;
  const mk = (label: string, frame: number, id: string, cls = "") => {
    const b = document.createElement("button"); b.className = "btn mini" + cls; b.textContent = label; b.dataset.frame = String(frame); b.id = id;
    b.onclick = () => { pause(); setFrame(frame); };
    box.append(b);
  };
  mk("Inicio", 0, "pbStart");
  const ps = res.dual ? res.passes.slice().sort((a, b) => a.startFrame - b.startFrame) : res.passes;
  for (const p of ps) if (p.enabled) mk(passName(p.id, res.dual), Math.max(0, p.startFrame), "pbP" + p.id, res.dual ? (p.head ? " h2p" : " h1p") : "");
  mk("Final", res.snapshots.length - 1, "pbEnd");
}

function renderAlerts() {
  const ul = $("alerts"); ul.innerHTML = "";
  const res = state.result; if (!res) return;
  if (!res.alerts.length) { ul.innerHTML = '<li class="ok">Sin alertas</li>'; return; }
  for (const a of res.alerts) { const li = document.createElement("li"); li.className = a.kind; li.textContent = a.text; ul.append(li); }
}

function setFrame(f: number) {
  const res = state.result; if (!res) return;
  state.frame = Math.max(0, Math.min(res.snapshots.length - 1, Math.round(f)));
  $<HTMLInputElement>("slider").value = String(state.frame);
  draw();
}

let spin = 0;
let phase = 0;
function view3dState() {
  const res = state.result!;
  return { result: res, snap: res.snapshots[state.frame], scale, heads: state.heads, light: state.light, cut: state.cut, spin, showCoat: state.showCoat, phase };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function renderLive() {
  const res = state.result; if (!res) return;
  const s = res.snapshots[state.frame];
  const f1 = (v: number | null, d = 2) => (v == null ? "—" : v.toFixed(d));
  $("liveHeads").innerHTML = s.heads.map((h) => {
    const name = res.dual ? '<i class="hdot h' + (h.head + 1) + '"></i>' : "";
    const tl = toolLabel(h.tool, { nose: h.nose, dia: h.dia, f2x: 0, f2z: 0 });
    const dc = '<span class="dc' + (h.diecoat ? " on" : "") + '" data-dc="' + h.head + '">Diecoat ' + (h.diecoat ? "ON" : "OFF") + "</span>";
    const wt = h.waiting != null ? ' <span class="wt">Espera M' + h.waiting + "</span>" : h.done ? " · Fin" : "";
    const coords = "X" + f1(h.x) + " Z" + f1(h.z) + " F" + f1(h.f, 0) + " S" + f1(h.s, 0);
    return '<div class="lh' + (res.dual ? " h" + (h.head + 1) : "") + '" data-head="' + h.head + '">' +
      '<div class="r1">' + name + '<span class="tool">' + (res.dual ? "C" + (h.head + 1) + " · " : "") + tl + "</span> " + dc + wt +
      "</div>" +
      '<div class="r2">' + coords + " · L" + h.line + " " + esc(h.text) + "</div></div>";
  }).join("");
  let cur = -1;
  res.events.forEach((e, i) => { if (e.frame <= state.frame) cur = i; });
  document.querySelectorAll<HTMLElement>("#eventList .ev").forEach((el, i) => el.classList.toggle("cur", i === cur));
}

function renderEvents() {
  const res = state.result; if (!res) return;
  const box = $("eventList");
  box.innerHTML = "";
  if (!res.events.length) { box.innerHTML = '<div class="status">Sin eventos.</div>'; return; }
  res.events.forEach((e, i) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "ev " + e.kind; b.dataset.frame = String(e.frame); b.dataset.i = String(i);
    b.innerHTML = '<span class="t">' + fmtTime(e.t) + "</span>" + (res.dual ? '<i class="hdot h' + (e.head + 1) + '"></i>' : "") + '<span class="l">' + (res.dual ? "C" + (e.head + 1) + " " : "") + esc(e.label) + "</span>";
    b.onclick = () => { pause(); setFrame(e.frame); };
    box.append(b);
  });
}

function renderMarks() {
  const res = state.result; if (!res) return;
  const n = Math.max(1, res.snapshots.length - 1);
  const pct = (f: number) => ((100 * f) / n).toFixed(2) + "%";
  const out: string[] = [];
  for (const sp of res.sprays) {
    const a = frameAtOrAfter(res.snapshots, sp.t0, !res.dual), b = frameAtOrAfter(res.snapshots, sp.t1, !res.dual);
    out.push('<i class="spray" style="left:' + pct(a) + ";width:" + pct(Math.max(1, b - a)) + '"></i>');
  }
  for (const e of res.events) if (e.kind === "tool") out.push('<i class="tool" style="left:' + pct(e.frame) + '"></i>');
  $("marks").innerHTML = out.join("");
}

function jumpEvent(dir: 1 | -1) {
  const res = state.result; if (!res) return;
  const frames = [...new Set(res.events.map((e) => e.frame))].sort((a, b) => a - b);
  const f = dir > 0 ? frames.find((x) => x > state.frame) : frames.reverse().find((x) => x < state.frame);
  if (f == null) { toast(dir > 0 ? "No hay más eventos." : "No hay eventos anteriores."); return; }
  pause(); setFrame(f);
}
function draw() {
  const res = state.result; if (!res) return;
  const snap = res.snapshots[state.frame];
  view2d.setState({ result: res, snap, scale, heads: state.heads, light: state.light, showPreform: state.showPreform, showCoat: state.showCoat, phase });
  view3d.resize();
  view3d.setState(view3dState());
  $("frameLbl").textContent = state.frame + " / " + (res.snapshots.length - 1) + " · " + snap.passLabel;
  renderLive();
  renderCards();
  drawForce();
}

function renderCards() {
  const res = state.result; if (!res) return;
  const s = res.snapshots[state.frame];
  const dl = s.length - res.length0;
  const alertsNow = res.dual
    ? res.alerts.filter((a) => { const p = res.passes.find((q) => q.id === a.pass); return !p || p.startFrame <= state.frame; }).length
    : res.alerts.filter((a) => a.pass <= s.pass || s.pass === 0 && false).length;
  const cards: [string, string, boolean?][] = [
    ["Largo inicial → actual", res.length0.toFixed(1) + " → " + s.length.toFixed(1) + " mm"],
    ["Estiramiento", (dl >= 0 ? "+" : "") + dl.toFixed(1) + " mm"],
    ["Espesor mín", s.tMin.toFixed(2) + " mm"],
    ["Reducción máx", s.redMax.toFixed(1) + " %"],
    ["Estrés máx", s.sigMax.toFixed(0) + " MPa"],
    ["Fuerza rodillo", s.force.toFixed(1) + " kN"],
    ["Fuerza máx", res.maxForce.toFixed(1) + " kN"],
    ["Alertas", String(alertsNow), alertsNow > 0],
  ];
  $("cards").innerHTML = cards.map(([k, v, a]) => '<div class="card' + (a ? " alert" : "") + '"><div class="k">' + k + '</div><div class="v">' + v + "</div></div>").join("");
}

function drawForce() {
  const res = state.result; if (!res) return;
  const c = $<HTMLCanvasElement>("cForce");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = state.light ? "#ffffff" : "#0b1322"; g.fillRect(0, 0, w, h);
  const snaps = res.snapshots;
  const mx = Math.max(1, res.maxForce);
  const X = (i: number) => 4 + ((w - 8) * i) / Math.max(1, snaps.length - 1);
  const Y = (v: number) => h - 14 - ((h - 22) * v) / mx;
  // bandas de pasada
  for (const p of res.passes) if (p.enabled && p.id % 2 === 0) { g.fillStyle = state.light ? "#f1f5f9" : "#111c30"; g.fillRect(X(p.startFrame), 0, X(p.endFrame) - X(p.startFrame), h); }
  for (const sp of res.sprays) {
    const a = frameAtOrAfter(snaps, sp.t0, !res.dual), b = frameAtOrAfter(snaps, sp.t1, !res.dual);
    g.fillStyle = "rgba(250,204,21,.35)"; g.fillRect(X(a), 0, Math.max(2, X(b) - X(a)), h);
  }
  g.lineWidth = 1.2;
  for (const e of res.events) if (e.kind === "tool") {
    g.strokeStyle = res.dual ? headColor(e.head, state.light) : "#a78bfa";
    g.setLineDash([2, 2]); g.beginPath(); g.moveTo(X(e.frame), 0); g.lineTo(X(e.frame), h); g.stroke(); g.setLineDash([]);
    g.fillStyle = g.strokeStyle; g.fillRect(X(e.frame) - 2, 0, 4, 4);
  }
  g.strokeStyle = "#f97316"; g.lineWidth = 1.5; g.beginPath();
  snaps.forEach((s, i) => (i ? g.lineTo(X(i), Y(s.force)) : g.moveTo(X(i), Y(s.force))));
  g.stroke();
  g.strokeStyle = "#38bdf8"; g.setLineDash([3, 3]); g.beginPath();
  snaps.forEach((s, i) => (i ? g.lineTo(X(i), Y(s.fr)) : g.moveTo(X(i), Y(s.fr))));
  g.stroke(); g.setLineDash([]);
  const x = X(state.frame);
  g.strokeStyle = state.light ? "#111827" : "#e5edf9"; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  g.fillStyle = state.light ? "#374151" : "#8fa3c4"; g.font = "10px system-ui, sans-serif"; g.textBaseline = "bottom";
  g.fillText("Fuerza rodillo (kN) · máx " + mx.toFixed(1) + " · Fr punteada", 6, h - 1);
}

// ---------- reproducción ----------
let lastT = 0, acc = 0;
function tick(ts: number) {
  const dt = lastT ? (ts - lastT) / 1000 : 0; lastT = ts;
  if (state.playing && state.result) {
    const fps = 24 * state.speed;
    acc += dt * fps;
    if (acc >= 1) {
      const step = Math.floor(acc); acc -= step;
      if (state.frame + step >= state.result.snapshots.length - 1) { setFrame(state.result.snapshots.length - 1); pause(); }
      else setFrame(state.frame + step);
    }
    spin += dt * 2.2 * state.speed;
    phase += dt;
    if (view3d.ok) view3d.setState(view3dState());
  } else if (state.showCoat && state.result && state.result.snapshots[state.frame]?.heads.some((q) => q.diecoat)) {
    phase += dt;
    if (view2d.state) { view2d.state.phase = phase; view2d.draw(); }
    if (view3d.ok) view3d.setState(view3dState());
  } else if (view3d.ok && view3d.controls) {
    view3d.render();
  }
  requestAnimationFrame(tick);
}
function play() {
  if (!state.result) return;
  if (state.frame >= state.result.snapshots.length - 1) setFrame(0);
  state.playing = true; $("btnPlay").textContent = "⏸ Pausa";
}
function pause() { state.playing = false; $("btnPlay").textContent = "▶ Play"; }

// ---------- archivos ----------
async function readFile(f: File): Promise<string> {
  const buf = await f.arrayBuffer();
  let txt = new TextDecoder("utf-8").decode(buf);
  if (txt.includes("\uFFFD")) txt = new TextDecoder("latin1").decode(buf);
  return txt;
}
function kindOf(name: string, text: string): "step" | "dxf" | "nc" {
  const n = name.toLowerCase();
  if (n.endsWith(".stp") || n.endsWith(".step") || /ISO-10303-21/i.test(text.slice(0, 200))) return "step";
  if (n.endsWith(".dxf") || /^\s*0\s*\r?\n\s*SECTION/m.test(text.slice(0, 400))) return "dxf";
  return "nc";
}

function bindFile(id: string, role: "mandrel" | "preform" | "nc") {
  $<HTMLInputElement>(id).addEventListener("change", async (ev) => {
    const inp = ev.target as HTMLInputElement;
    const f = inp.files?.[0]; if (!f) return;
    try {
      const text = await readFile(f);
      const k = kindOf(f.name, text);
      if (role === "nc") {
        if (!loadDualFile(text, f.name)) {
          state.ncText = text; state.ncName = f.name; state.ncLoaded = true; parseNc();
          if (state.heads === 2 && state.nc2 && !state.nc2Loaded) { state.nc2Text = ""; state.nc2Name = ""; parseNc2(); }
        }
      } else {
        if (k === "nc") throw new Error("Formato no reconocido: usa .STP, .STEP o .DXF");
        const loaded: Loaded = { kind: k, text, name: f.name };
        if (role === "mandrel") {
          state.mandrelSrc = loaded;
          resetRadial("mandrel");
          setStatus("stAlignM", "");
          if (k === "step") {
            // rin como mandril: activar por defecto "Usar cara interior del .STP" si hay pared interior y exterior separadas
            try {
              const probe = profileFromStep(text, "mandrel", rawAlign(), f.name, false);
              $("mInnerWrap").hidden = !probe.separated;
              $<HTMLInputElement>("mInner").checked = probe.separated;
            } catch { $("mInnerWrap").hidden = true; }
          } else $("mInnerWrap").hidden = true;
        } else {
          state.preformSrc = loaded;
          resetRadial("preform");
          state.preformManual = false;
          setDz("pDz", 0); $<HTMLInputElement>("pFlip").checked = false;
        }
      }
      if (role !== "nc" || state.preformSrc.kind !== "param") {
        if (state.preformSrc.kind !== "param" && !state.preformManual) autoAlignPreform(false);
      }
      recompute();
      refitViews();
    } catch (e) {
      setStatus(role === "mandrel" ? "stMandrel" : role === "preform" ? "stPreform" : "stNc", "Error: " + (e instanceof Error ? e.message : String(e)), true);
    }
    inp.value = "";
  });
}

function updateRemoveButtons() {
  $<HTMLButtonElement>("btnRemoveMandrel").disabled = state.mandrelSrc.kind === "param";
  $<HTMLButtonElement>("btnRemovePreform").disabled = state.preformSrc.kind === "param";
  $<HTMLButtonElement>("btnRemoveNc").disabled = !state.ncLoaded;
  $<HTMLButtonElement>("btnRemoveNc2").disabled = !state.nc2Text;
}

function removeMandrel() {
  resetRadial("mandrel");
  state.mandrelSrc = { kind: "param", name: "Paramétrico" };
  setDz("mDz", 0); $<HTMLInputElement>("mFlip").checked = false;
  $<HTMLInputElement>("mInner").checked = false; $("mInnerWrap").hidden = true;
  $<HTMLInputElement>("fileMandrel").value = "";
  setStatus("stAlignM", "");
  if (state.preformSrc.kind !== "param" && !state.preformManual) autoAlignPreform(false);
  recompute();
  refitViews();
  toast("Mandril quitado: se usa el mandril paramétrico.");
}
function removePreform() {
  resetRadial("preform");
  $<HTMLSelectElement>("pDxfY").value = "diameter";
  state.preformSrc = { kind: "param", name: "Paramétrica" };
  setDz("pDz", 0); $<HTMLInputElement>("pFlip").checked = false;
  $<HTMLInputElement>("filePreform").value = "";
  state.preformManual = false;
  state.rawPreOuter = null; state.rawPreInner = null;
  setStatus("stAlignP", "Preforma paramétrica sobre el mandril actual.");
  recompute();
  refitViews();
  toast("Preforma quitada: se usa la preforma paramétrica sobre el mandril.");
}
function setDemo1() {
  if (state.heads === 2) { state.ncText = demoNcDual()[0]; state.ncName = "Demo sintética O9201"; }
  else { state.ncText = demoNc(); state.ncName = "Demo sintética O9100"; }
  state.ncLoaded = false;
}
function setDemo2() { state.nc2Text = demoNcDual()[1]; state.nc2Name = "Demo sintética O9202"; state.nc2Loaded = false; }

function loadDualFile(text: string, name: string): boolean {
  const sp = splitHeads(text);
  if (!sp.found) return false;
  setHeads(2, false);
  state.ncText = sp.head1; state.ncName = name + " · HEAD1"; state.ncLoaded = true;
  state.nc2Text = sp.head2; state.nc2Name = name + " · HEAD2"; state.nc2Loaded = true;
  parseNc(); parseNc2();
  toast("Archivo de dos canales: repartido en Cabeza 1 y Cabeza 2.");
  return true;
}

function setHeads(n: 1 | 2, refresh = true) {
  state.heads = n;
  document.querySelectorAll<HTMLElement>("[data-heads]").forEach((x) => x.classList.toggle("active", x.dataset.heads === String(n)));
  const two = n === 2;
  $("secNc").classList.toggle("dual", two);
  $("headTitle1").hidden = !two; $("headBox2").hidden = !two; $("dualOpts").hidden = !two;
  $("lblNc").textContent = two ? "📂 Cargar Cabeza 1" : "📂 Cargar programa NC";
  if (!refresh) return;
  if (!state.ncLoaded) setDemo1();
  if (two && !state.nc2Loaded) {
    if (!state.ncLoaded) setDemo2(); else { state.nc2Text = ""; state.nc2Name = ""; }
  }
  if (!state.ncLoaded) parseNc();
  parseNc2();
  recompute(true);
}

function removeNc2() {
  state.nc2Text = ""; state.nc2Name = ""; state.nc2Loaded = false;
  $<HTMLInputElement>("fileNc2").value = "";
  parseNc2(); recompute(); refitViews();
  toast("Programa de Cabeza 2 quitado.");
}

function swapHeads() {
  if (!state.nc2Text) { toast("Primero carga un programa en Cabeza 2."); return; }
  [state.ncText, state.nc2Text] = [state.nc2Text, state.ncText];
  [state.ncName, state.nc2Name] = [state.nc2Name, state.ncName];
  [state.ncLoaded, state.nc2Loaded] = [state.nc2Loaded, state.ncLoaded];
  parseNc(); parseNc2(); recompute(); refitViews();
  toast("Programas de " + HEAD_NAMES[0] + " y " + HEAD_NAMES[1] + " intercambiados.");
}

function removeNc() {
  setDemo1();
  if (state.heads === 2 && !state.nc2Loaded) { setDemo2(); }
  $<HTMLInputElement>("fileNc").value = "";
  parseNc();
  parseNc2();
  if (state.preformSrc.kind !== "param" && !state.preformManual) autoAlignPreform(false);
  recompute();
  refitViews();
  toast("Programa NC quitado: se usa el programa de demo.");
}

function loadDemo(heads: 1 | 2 = 1) {
  setHeads(heads, false);
  state.nc2Text = ""; state.nc2Name = ""; state.nc2Loaded = false;
  if (heads === 2) setDemo2();
  state.mandrelSrc = { kind: "param", name: "Paramétrico (demo)" };
  state.preformSrc = { kind: "param", name: "Paramétrica (demo)" };
  state.mandrelParam = { ...DEMO_MANDREL };
  state.preformParam = { ...DEMO_PREFORM };
  setDemo1();
  setDz("mDz", 0); setDz("pDz", 0);
  resetRadial("mandrel"); resetRadial("preform");
  $<HTMLSelectElement>("pDxfY").value = "diameter";
  $<HTMLInputElement>("mFlip").checked = false; $<HTMLInputElement>("pFlip").checked = false;
  $<HTMLInputElement>("mInner").checked = false; $("mInnerWrap").hidden = true;
  state.preformManual = false;
  setStatus("stAlignP", "Al cargar una preforma .STP/.DXF se alinea sola sobre el mandril."); setStatus("stAlignM", "");
  fillParamInputs();
  parseNc();
  parseNc2();
  recompute();
  setFrame(0);
  play();
}

// ---------- exportaciones ----------
function stamp() { const d = new Date(); const p = (n: number) => String(n).padStart(2, "0"); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()); }

async function composePng(): Promise<Blob> {
  const views = $("views").dataset.view;
  const parts: { bmp: ImageBitmap | HTMLCanvasElement; w: number; h: number }[] = [];
  const load = (b: Blob) => createImageBitmap(b);
  if (views !== "3d") { const b = await view2d.toBlob(2); const bmp = await load(b); parts.push({ bmp, w: bmp.width, h: bmp.height }); }
  if (views !== "2d" && view3d.ok) { const b = await view3d.toBlob(); const bmp = await load(b); parts.push({ bmp, w: bmp.width, h: bmp.height }); }
  if (!parts.length) { const b = await view2d.toBlob(2); const bmp = await load(b); parts.push({ bmp, w: bmp.width, h: bmp.height }); }
  const W = parts.reduce((a, p) => a + p.w, 0), H = Math.max(...parts.map((p) => p.h));
  const c = document.createElement("canvas"); c.width = W; c.height = H + 40;
  const g = c.getContext("2d")!;
  g.fillStyle = state.light ? "#ffffff" : "#0b1220"; g.fillRect(0, 0, c.width, c.height);
  let x = 0; for (const p of parts) { g.drawImage(p.bmp, x, 40, p.w, p.h); x += p.w; }
  const s = state.result!.snapshots[state.frame];
  g.fillStyle = state.light ? "#111827" : "#e5edf9"; g.font = "600 18px system-ui, sans-serif"; g.textBaseline = "middle";
  g.fillText("Variforma Forge · " + s.passLabel + " · Largo " + s.length.toFixed(1) + " mm · t mín " + s.tMin.toFixed(2) + " mm · Estrés máx " + s.sigMax.toFixed(0) + " MPa", 12, 20);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("PNG"))), "image/png"));
}

function buildCsv(): string {
  const res = state.result!; const s = res.snapshots[state.frame];
  const rows = ["nodo;Z_mm;X_diam_exterior_mm;X_diam_mandril_mm;espesor_inicial_mm;espesor_actual_mm;reduccion_acum_pct;reduccion_pasada_pct;deformacion_eps;esfuerzo_MPa;riesgo"];
  const riskTxt = ["ok", "separacion_arruga", "sobrereduccion", "colision"];
  for (let i = 0; i < s.z.length; i++) {
    rows.push([i + 1, s.z[i].toFixed(3), (2 * (s.rm[i] + s.t[i])).toFixed(3), (2 * s.rm[i]).toFixed(3), s.t0[i].toFixed(3), s.t[i].toFixed(3), s.red[i].toFixed(2), s.redPass[i].toFixed(2), s.eps[i].toFixed(4), s.sig[i].toFixed(1), riskTxt[s.risk[i]]].join(";"));
  }
  rows.push("");
  rows.push("fotograma;pasada;largo_mm;espesor_min_mm;reduccion_max_pct;estres_max_MPa;Fr_kN;Fa_kN;F_kN");
  res.snapshots.forEach((q, i) => rows.push([i, q.passLabel, q.length.toFixed(3), q.tMin.toFixed(3), q.redMax.toFixed(2), q.sigMax.toFixed(1), q.fr.toFixed(2), q.fa.toFixed(2), q.force.toFixed(2)].join(";")));
  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}

function buildProfileDxf(): string {
  const res = state.result!; const s = res.snapshots[state.frame];
  return buildDxf([
    { layer: "MANDRIL", pts: res.mandrel },
    { layer: "PREFORMA_INICIAL", pts: res.preformOuter0 },
    { layer: "PERFIL_FORMADO_EXT", pts: outerSurface(s) },
    { layer: "PERFIL_FORMADO_INT", pts: innerSurface(s) },
  ]);
}

// ---------- eventos ----------
function bindUI() {
  $("btnDemo").onclick = () => loadDemo(1);
  $("btnDemo2").onclick = () => loadDemo(2);
  $("btnPrevEv").onclick = () => jumpEvent(-1);
  $("btnNextEv").onclick = () => jumpEvent(1);
  const setCoat = (on: boolean) => {
    state.showCoat = on;
    $<HTMLInputElement>("showCoat").checked = on;
    $("btnCoat").classList.toggle("active", on); $("btnCoat").setAttribute("aria-pressed", String(on));
    draw();
  };
  $("btnCoat").onclick = () => setCoat(!state.showCoat);
  $<HTMLInputElement>("showCoat").onchange = (e) => setCoat((e.target as HTMLInputElement).checked);
  $("btnAddTool").onclick = () => addTool($<HTMLInputElement>("newTool").value);
  $("btnResetTools").onclick = () => { state.tools = cloneTools(DEFAULT_TOOLS); saveTools(state.tools); renderTools(); recompute(true); toast("Tabla de herramientas restablecida."); };
  $("btnRemoveNc2").onclick = () => removeNc2();
  $("btnSwapHeads").onclick = () => swapHeads();
  $<HTMLInputElement>("fileNc2").addEventListener("change", async (ev) => {
    const inp = ev.target as HTMLInputElement;
    const f = inp.files?.[0]; if (!f) return;
    try {
      const text = await readFile(f);
      if (!loadDualFile(text, f.name)) { state.nc2Text = text; state.nc2Name = f.name; state.nc2Loaded = true; parseNc2(); }
      recompute(); refitViews();
    } catch (e) { setStatus("stNc2", "Error: " + (e instanceof Error ? e.message : String(e)), true); }
    inp.value = "";
  });
  $<HTMLInputElement>("fileNcBoth").addEventListener("change", async (ev) => {
    const inp = ev.target as HTMLInputElement;
    const fs = [...(inp.files || [])];
    inp.value = "";
    if (!fs.length) return;
    try {
      const items = await Promise.all(fs.slice(0, 2).map(async (f) => ({ name: f.name, text: await readFile(f) })));
      if (items.length === 1) {
        if (!loadDualFile(items[0].text, items[0].name)) { toast("Elige dos archivos o uno con (HEAD1) y (HEAD2)."); return; }
      } else {
        const hint = (n: string) => (/(HEAD|CABEZA|CAB|PATH|C)\s*[-_ ]?2(?!\d)|_2(\.|$)/i.test(n) ? 2 : /(HEAD|CABEZA|CAB|PATH|C)\s*[-_ ]?1(?!\d)|_1(\.|$)/i.test(n) ? 1 : 0);
        const lean = (t: string) => (/\bT\s*0*(?:5|205)(?!\d)/i.test(t) ? 10 : 0) - (/\bM\s*0*9(?!\d)/i.test(t) ? 2 : 0);
        let [a, b] = items;
        const ha = hint(a.name), hb = hint(b.name);
        if (ha === 2 || hb === 1 || (!ha && !hb && lean(b.text) > lean(a.text))) [a, b] = [b, a];
        state.ncText = a.text; state.ncName = a.name; state.ncLoaded = true;
        state.nc2Text = b.text; state.nc2Name = b.name; state.nc2Loaded = true;
        parseNc(); parseNc2();
        toast("Cabeza 1: " + a.name + " · Cabeza 2: " + b.name);
      }
      if (state.preformSrc.kind !== "param" && !state.preformManual) autoAlignPreform(false);
      recompute(); refitViews();
    } catch (e) { toast("Error: " + (e instanceof Error ? e.message : String(e))); }
  });
  $("btnPlay").onclick = () => (state.playing ? pause() : play());
  $<HTMLInputElement>("slider").oninput = (e) => { pause(); setFrame(parseInt((e.target as HTMLInputElement).value, 10)); };
  document.querySelectorAll<HTMLButtonElement>("[data-speed]").forEach((b) => b.onclick = () => {
    state.speed = parseFloat(b.dataset.speed!);
    document.querySelectorAll("[data-speed]").forEach((x) => x.classList.toggle("active", x === b));
  });
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => b.onclick = () => {
    $("views").dataset.view = b.dataset.view!;
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
    requestAnimationFrame(() => { view2d.draw(); view3d.resize(); view3d.render(); drawForce(); });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-heads]").forEach((b) => b.onclick = () => {
    setHeads(b.dataset.heads === "2" ? 2 : 1);
  });
  document.querySelectorAll<HTMLButtonElement>(".cut").forEach((b) => b.onclick = () => {
    state.cut = parseInt(b.dataset.cut!, 10) as 360 | 270 | 180;
    document.querySelectorAll(".cut").forEach((x) => x.classList.toggle("active", x === b));
    draw();
  });
  document.querySelectorAll<HTMLButtonElement>(".fit").forEach((b) => b.onclick = () => { if (b.dataset.fit === "2d") view2d.resetView(); else view3d.fit(); view3d.render(); });
  $("btnLight").onclick = () => { state.light = !state.light; document.body.classList.toggle("light", state.light); $("btnLight").classList.toggle("active", state.light); draw(); };
  $<HTMLSelectElement>("heat").onchange = (e) => { state.heat = (e.target as HTMLSelectElement).value as HeatMode; if (state.result) scale = heatScale(state.result.snapshots, state.heat); draw(); };
  $<HTMLInputElement>("showPreform").onchange = (e) => { state.showPreform = (e.target as HTMLInputElement).checked; draw(); };
  $<HTMLSelectElement>("alloy").onchange = (e) => {
    const a = ALLOYS.find((x) => x.id === (e.target as HTMLSelectElement).value) || ALLOYS[0];
    state.alloy = { ...a };
    state.tempC = a.id === "a356" ? 280 : 20;
    renderAlloy(); recompute(true);
  };
  for (const [id, key] of [["alloyK", "K"], ["alloyN", "n"], ["alloyE0", "eps0"]] as const) {
    $<HTMLInputElement>(id).onchange = () => { (state.alloy as any)[key] = num(id, (state.alloy as any)[key]); recompute(true); };
  }
  $<HTMLInputElement>("temp").onchange = () => { state.tempC = num("temp", state.tempC); recompute(true); };
  $<HTMLInputElement>("limPass").onchange = () => recompute(true);
  $<HTMLInputElement>("limTotal").onchange = () => recompute(true);
  for (const id of ["mDz", "mFlip", "dxfY", "mInner"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  for (const id of ["pDz", "pFlip"]) $(id).addEventListener("change", () => { state.preformManual = true; setStatus("stAlignP", "Ajuste manual: ΔZ " + num("pDz", 0).toFixed(2) + " mm"); recompute(true); refitViews(); });
  const radialChanged = (id: string) => {
    if (id === "pDx") setStatus("stRadialP", "Ajuste manual: ΔX " + signed(num("pDx", 0)) + " mm");
    else setStatus("stRadialP", "");
    recompute(true); refitViews();
  };
  for (const id of ["mDx", "pDx"]) {
    const input = $<HTMLInputElement>(id);
    input.addEventListener("input", () => {
      if (input.value.trim() === "" || !Number.isFinite(parseFloat(input.value))) return;
      radialChanged(id);
    });
    input.addEventListener("change", () => {
      if (input.value.trim() === "" || !Number.isFinite(parseFloat(input.value))) input.value = "0";
      const applied = id === "mDx" ? lastRadial.m : lastRadial.p;
      if (applied !== num(id, 0)) radialChanged(id);
    });
  }
  $<HTMLSelectElement>("pDxfY").addEventListener("change", () => {
    const mode = $<HTMLSelectElement>("pDxfY").value === "radius" ? "R (radio)" : "Ø (diámetro)";
    if (state.preformSrc.kind === "dxf") {
      setStatus("stRadialP", "DXF de preforma interpretado como " + mode + ".");
      // Si quedó fuera del mandril por la interpretación anterior, volver a alinearla en Z.
      if (!state.preformManual) {
        buildMandrel(); buildPreform();
        const m = zRange(state.mandrel), p = zRange(state.preOuter);
        if (Math.min(m.z1, p.z1) - Math.max(m.z0, p.z0) <= 1e-6) autoAlignPreform(false);
      }
    } else {
      setStatus("stRadialP", "DXF Y de preforma: " + mode + ". Se aplicará al cargar un DXF.");
    }
    recompute(true); refitViews();
  });
  document.querySelectorAll<HTMLButtonElement>("[data-nudge]").forEach((b) => b.onclick = () => {
    const id = b.dataset.nudge!;
    if (id === "mDx" || id === "pDx") {
      setDx(id, num(id, 0) + parseFloat(b.dataset.d!));
      radialChanged(id);
      return;
    }
    setDz(id, num(id, 0) + parseFloat(b.dataset.d!));
    if (id === "pDz") { state.preformManual = true; setStatus("stAlignP", "Ajuste manual: ΔZ " + num("pDz", 0).toFixed(2) + " mm"); }
    recompute(true); refitViews();
  });
  $("btnAutoPreform").onclick = () => { autoAlignPreform(true); setStatus("stRadialP", ""); recompute(true); refitViews(); };
  $("btnAutoSeatPreform").onclick = () => autoSeatPreform();
  $("btnAutoMandrel").onclick = () => autoAlignMandrel();
  $("btnMandrelParam").onclick = () => {
    state.mandrelParam = { zBase: num("mZBase"), length: num("mLen", 250), dBase: num("mDBase", 452), dNose: num("mDNose", 438), lipD: num("mLipD"), lipLen: num("mLipLen") };
    state.mandrelSrc = { kind: "param", name: "Paramétrico" };
    resetRadial("mandrel");
    recompute();
  };
  $("btnPreformParam").onclick = () => {
    state.preformParam = { zStart: num("pZStart"), length: num("pLen", 118), thickness: num("pT", 15), frontThick: num("pTf", 15) };
    state.preformSrc = { kind: "param", name: "Paramétrica" };
    resetRadial("preform");
    recompute();
  };
  $("btnRemoveMandrel").onclick = () => removeMandrel();
  $("btnRemovePreform").onclick = () => removePreform();
  $("btnRemoveNc").onclick = () => removeNc();
  for (const id of ["tsActive", "tsAutoZ", "tsAutoD", "tsSide"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  for (const id of ["tsZ", "tsD", "tsT"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  bindFile("fileMandrel", "mandrel");
  bindFile("filePreform", "preform");
  bindFile("fileNc", "nc");

  $("btnPng").onclick = async () => {
    try { const b = await composePng(); const r = await saveFile(b, { suggestedName: "variforma_forge_" + stamp() + ".png", mime: "image/png", ext: ".png", description: "Imagen PNG" }); if (r !== "cancelled") toast("PNG: " + (r === "saved" ? "guardado" : r === "shared" ? "compartido" : "descargado")); }
    catch (e) { toast("Error PNG: " + (e instanceof Error ? e.message : String(e))); }
  };
  $("btnCsv").onclick = async () => {
    try { const r = await saveFile(buildCsv(), { suggestedName: "variforma_forge_esfuerzos_" + stamp() + ".csv", mime: "text/csv", ext: ".csv", description: "Tabla CSV" }); if (r !== "cancelled") toast("CSV: " + (r === "saved" ? "guardado" : r === "shared" ? "compartido" : "descargado")); }
    catch (e) { toast("Error CSV: " + (e instanceof Error ? e.message : String(e))); }
  };
  $("btnDxf").onclick = async () => {
    try { const r = await saveFile(buildProfileDxf(), { suggestedName: "variforma_forge_perfil_" + stamp() + ".dxf", mime: "application/dxf", ext: ".dxf", description: "DXF 1:1" }); if (r !== "cancelled") toast("DXF: " + (r === "saved" ? "guardado" : r === "shared" ? "compartido" : "descargado")); }
    catch (e) { toast("Error DXF: " + (e instanceof Error ? e.message : String(e))); }
  };

  const side = $("side"), back = $("backdrop");
  $("btnMenu").onclick = () => { side.classList.add("open"); back.classList.add("show"); };
  const close = () => { side.classList.remove("open"); back.classList.remove("show"); };
  $("btnCloseSide").onclick = close; back.onclick = close;

  window.addEventListener("resize", () => { view2d.draw(); view3d.resize(); view3d.render(); drawForce(); });
  new ResizeObserver(() => { view2d.draw(); view3d.resize(); view3d.render(); drawForce(); }).observe($("views"));
}

// API de depuración/pruebas (solo local)
(window as any).__forge = {
  get state() { return state; },
  setFrame, recompute,
  geometry() {
    return { view2d: view2d.geometryInfo(), view3d: view3d.geometryInfo() };
  },
  heads() {
    const r = state.result; if (!r) return null;
    const s = r.snapshots[state.frame];
    return { frame: state.frame, time: s.time, dual: r.dual, heads: s.heads, v2d: view2d.drawnHeads, v3d: view3d.drawnHeads, sprays3d: view3d.diecoat?.activeSprays ?? 0, coat3d: view3d.diecoat?.coatVisible ?? false, events: r.events, sprays: r.sprays, sync: { codes: r.sync.codes, pairs: r.sync.pairs, total: r.sync.total } };
  },
  summary() {
    const r = state.result; if (!r) return null;
    const a = r.snapshots[0], b = r.snapshots[state.frame], e = r.snapshots[r.snapshots.length - 1];
    return {
      frames: r.snapshots.length, frame: state.frame, calcMs: r.calcMs, passes: r.passes.map((p) => p.id),
      length0: r.length0, lengthNow: b.length, lengthEnd: e.length, tMinStart: a.tMin, tMinEnd: e.tMin,
      redMaxEnd: e.redMax, sigMaxEnd: e.sigMax, maxForce: r.maxForce, alerts: r.alerts, heads: state.heads, heat: state.heat, webgl: view3d.ok,
    };
  },
};

bindUI();
renderAlloy();
loadDemo();
requestAnimationFrame(tick);
