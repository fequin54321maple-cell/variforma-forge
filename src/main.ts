import { IDENTITY_ADJUST, isIdentityAdjust, measureZR, applyDimAdjust, computeDimAdjust, diffDimsWarning, parseMm, type DimAdjust } from "./core/realDims";
// Variforma Forge · interfaz principal (100% local).
import "./style.css";
import type { P2 } from "./core/geom";
import { defaultOrientation, isOriented, pivotOf, mirrorCenter, orientPoint, unorientPoint, orientProfile, reversesWalls, roundAngle, levelCorrection, nearestOnProfiles, parseOrientation, type Orientation, type PivotKind } from "./core/orientation";
import { simulateNc, type ToolTable, type NcProgramSim } from "./core/ncsim";
import { DEFAULT_TOOLS, FALLBACK_TOOL, cloneTools, findTool, loadTools, normalizeTool, saveTools, toolLabel, resolveTool } from "./core/tools";
import { HEAD_NAMES, fmtTime, headColor, splitHeads } from "./core/timeline";
import { saveFile } from "./core/saveFile";
import { parseDxf } from "./core/dxf";
import { buildContactEnv, contactPoint, detectOrientation, fitMandrelToContact, seatPreformOnMandrel, type ContactSample, type RawInfo } from "./core/acomodo";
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
  mandrelAdj: { ...IDENTITY_ADJUST } as DimAdjust,
  preformAdj: { ...IDENTITY_ADJUST } as DimAdjust,
  dimTwoPts: [] as P2[],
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


// ---------- Girar / Invertir y persistencia del acomodo ----------
type OriRole = "mandrel" | "preform";
const ORI_ROLES: OriRole[] = ["mandrel", "preform"];
const oriState: Record<OriRole, Orientation> = { mandrel: defaultOrientation(), preform: defaultOrientation() };
const oriBase: { mandrel: P2[]; preOuter: P2[]; preInner: P2[] | undefined } = { mandrel: [], preOuter: [], preInner: undefined };
const oriPrefix = (role: OriRole) => role === "mandrel" ? "m" : "p";
const oriName = (role: OriRole) => role === "mandrel" ? "Mandril" : "Preforma / pieza";
const oriGroups = (role: OriRole): (P2[] | undefined)[] => role === "mandrel" ? [oriBase.mandrel] : [oriBase.preOuter, oriBase.preInner];
const oriFrames: Record<OriRole, { pivot: P2; mirror: P2 }> = {
  mandrel: { pivot: { z: 0, r: 0 }, mirror: { z: 0, r: 0 } },
  preform: { pivot: { z: 0, r: 0 }, mirror: { z: 0, r: 0 } },
};
function oriFrame(role: OriRole, groups = oriGroups(role)) {
  const o = oriState[role];
  return { pivot: pivotOf(o, groups), mirror: mirrorCenter(o, groups) };
}
function updateFrames() {
  for (const role of ORI_ROLES) oriFrames[role] = oriFrame(role);
}

const AC_STORE = "variforma.forge.acomodo.v1";
interface SavedAc {
  dz: number; dx: number; flipZ: boolean; dxfY: "diameter" | "radius";
  inner: boolean; ori: Orientation; dims: DimAdjust;
}
const acDirty: Record<OriRole, boolean> = { mandrel: false, preform: false };
const acHashes = new WeakMap<object, string>();
let acSuspend = true;
let acSuspendLoad = false;
let pendingAc: { role: OriRole; saved: SavedAc | null } | null = null;
let acLastSaved = "";
function acSrc(role: OriRole): Loaded { return role === "mandrel" ? state.mandrelSrc : state.preformSrc; }
function acKey(role: OriRole, src: Loaded = acSrc(role)): string | null {
  if (src.kind === "param" || !src.text) return null;
  let h = acHashes.get(src);
  if (!h) {
    let a = 2166136261, b = 5381;
    const t = src.text;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b, 33) ^ c;
    }
    h = src.kind + ":" + t.length + ":" + (a >>> 0).toString(36) + ":" + (b >>> 0).toString(36);
    acHashes.set(src, h);
  }
  return role + ":" + h;
}
function readAcStore(): [string, SavedAc][] {
  try {
    const v = JSON.parse(localStorage.getItem(AC_STORE) || "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function currentAc(role: OriRole): SavedAc {
  const p = oriPrefix(role);
  return {
    dz: num(p + "Dz", 0), dx: num(p + "Dx", 0),
    flipZ: $<HTMLInputElement>(p + "Flip").checked,
    dxfY: $<HTMLSelectElement>(role === "mandrel" ? "dxfY" : "pDxfY").value === "radius" ? "radius" : "diameter",
    inner: role === "mandrel" && $<HTMLInputElement>("mInner").checked,
    ori: { ...oriState[role] },
    dims: { ...(role === "mandrel" ? state.mandrelAdj : state.preformAdj) },
  };
}
function saveAc() {
  if (acSuspend || acSuspendLoad) return;
  const pending: [string, SavedAc][] = [];
  for (const role of ORI_ROLES) {
    if (!acDirty[role]) continue;
    const k = acKey(role);
    if (k) pending.push([k, currentAc(role)]);
  }
  if (!pending.length) return;
  const signature = JSON.stringify(pending);
  if (signature === acLastSaved) return;
  try {
    let entries = readAcStore();
    for (const e of pending) {
      entries = entries.filter((x) => Array.isArray(x) && x[0] !== e[0]);
      entries.push(e);
    }
    localStorage.setItem(AC_STORE, JSON.stringify(entries.slice(-40)));
    acLastSaved = signature;
  } catch { /* almacenamiento no disponible: se conserva el estado actual */ }
}
function findSavedAc(role: OriRole, src: Loaded): SavedAc | null {
  const k = acKey(role, src);
  if (!k) return null;
  const e = readAcStore().find((x) => Array.isArray(x) && x[0] === k);
  return e && e[1] && typeof e[1] === "object" ? e[1] : null;
}
function restoreAc(role: OriRole, s: SavedAc) {
  const p = oriPrefix(role);
  if (Number.isFinite(s.dz)) $<HTMLInputElement>(p + "Dz").value = String(s.dz);
  if (Number.isFinite(s.dx)) setDx(p + "Dx", s.dx);
  $<HTMLInputElement>(p + "Flip").checked = !!s.flipZ;
  $<HTMLSelectElement>(role === "mandrel" ? "dxfY" : "pDxfY").value = s.dxfY === "radius" ? "radius" : "diameter";
  if (role === "mandrel" && !$("mInnerWrap").hidden) $<HTMLInputElement>("mInner").checked = !!s.inner;
  oriState[role] = parseOrientation(s.ori);
  const d = s.dims;
  if (d && [d.scaleZ, d.scaleR, d.shiftR, d.anchorZ].every((v) => typeof v === "number" && Number.isFinite(v))) {
    const copy = { scaleZ: d.scaleZ, scaleR: d.scaleR, shiftR: d.shiftR, anchorZ: d.anchorZ };
    if (role === "mandrel") state.mandrelAdj = copy; else state.preformAdj = copy;
  }
  if (role === "preform") state.preformManual = true;
  acDirty[role] = true;
}
function markAcDirty(role?: OriRole) {
  if (role) acDirty[role] = true;
  else { acDirty.mandrel = true; acDirty.preform = true; }
}

function syncOrientationUI() {
  if (!document.getElementById("secOrientation")) return;
  for (const role of ORI_ROLES) {
    const p = oriPrefix(role), o = oriState[role];
    $<HTMLInputElement>(p + "Angle").value = String(o.angle);
    $<HTMLSelectElement>(p + "Pivot").value = o.pivot;
    for (const [id, on, label] of [
      [p + "InvZ", o.invZ, "↔ Invertir Z"],
      [p + "InvX", o.invX, "↕ Invertir X/Ø"],
    ] as const) {
      const b = $(id); b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on));
      b.textContent = label + (on ? " ✓" : "");
    }
    const f = oriFrames[role];
    const pts = role === "mandrel" ? state.mandrel : state.preOuter.concat(state.preInner || []);
    const below = isOriented(o) && pts.some((q) => q.r < -1e-6);
    setStatus(p + "OriStatus",
      "Ángulo " + signed(o.angle) + "° · pivote Z " + f.pivot.z.toFixed(2) + " / Ø " + (2 * f.pivot.r).toFixed(2) +
      (below ? " · ⚠ Parte del perfil quedó debajo del eje X0." : ""), below);

    const dx = num(p + "Dx", 0);
    const q = $<HTMLInputElement>("q" + p + "Dx");
    if (document.activeElement !== q) q.value = $<HTMLInputElement>(p + "Dx").value;
    $("q" + p + "DxText").textContent = "ΔØ " + signed(dx) + " mm · radio " + signed(dx / 2) + " mm";
  }
  const linked = acLink();
  $("oriLinkStatus").textContent = linked
    ? "🔗 Ahora se giran e invierten mandril y preforma juntos. Para ajustar uno solo, sepáralos."
    : "Ajuste independiente: cada perfil se gira e invierte por separado.";
  $("oriToggleLink").textContent = linked ? "Ajustar cada perfil por separado" : "🔗 Volver a mover juntos";
}

let preserveOriView = false;
function applyOrientationChange() {
  markAcDirtyFromTargets();
  state.preformManual = true;
  preserveOriView = true;
  try {
    recompute(true);
    if (!state.nc) { buildMandrel(); buildPreform(); syncOrientationUI(); }
  } finally { preserveOriView = false; }
}
let oriTargets: OriRole[] = [];
function markAcDirtyFromTargets() { for (const r of oriTargets) markAcDirty(r); saveAc(); }
function targetsFor(role: OriRole): OriRole[] { return acLink() ? ["mandrel", "preform"] : [role]; }
function changeOri(role: OriRole, fn: (o: Orientation, r: OriRole) => void, targets = targetsFor(role)) {
  for (const r of targets) fn(oriState[r], r);
  oriTargets = targets;
  applyOrientationChange();
}

function bindOrientation() {
  const link = $<HTMLInputElement>("acLink");
  link.addEventListener("change", () => syncOrientationUI());
  $("oriToggleLink").onclick = () => {
    link.checked = !link.checked;
    link.dispatchEvent(new Event("change", { bubbles: true }));
  };
  for (const role of ORI_ROLES) {
    const p = oriPrefix(role);
    const input = $<HTMLInputElement>(p + "Angle");
    input.addEventListener("change", () => {
      const v = parseFloat(input.value.replace(",", "."));
      if (!Number.isFinite(v) || v < -180 || v > 180) {
        toast("Escribe un ángulo entre −180° y 180°.");
        input.value = String(oriState[role].angle);
        return;
      }
      const d = roundAngle(v) - oriState[role].angle;
      if (Math.abs(d) < 1e-12) { input.value = String(oriState[role].angle); return; }
      changeOri(role, (o) => { o.angle = roundAngle(o.angle + d); });
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
    $<HTMLSelectElement>(p + "Pivot").onchange = () => {
      const v: PivotKind = $<HTMLSelectElement>(p + "Pivot").value === "origin" ? "origin" : "center";
      changeOri(role, (o) => { o.pivot = v; });
    };
    $(p + "InvZ").onclick = () => changeOri(role, (o) => { o.invZ = !o.invZ; o.angle = roundAngle(-o.angle); });
    $(p + "InvX").onclick = () => changeOri(role, (o) => { o.invX = !o.invX; o.angle = roundAngle(-o.angle); });
    $(p + "Level").onclick = () => {
      if (acMode && acMode.kind === "level" && levelRole !== role) stopAcMode();
      levelRole = role;
      startAcMode("level");
      if (acMode && $("pane2d").clientWidth < 10) {
        document.querySelector<HTMLButtonElement>('.tab[data-view="2d"]')?.click();
      } else if (acMode && window.matchMedia("(max-width: 900px)").matches && $("views").dataset.view !== "2d") {
        document.querySelector<HTMLButtonElement>('.tab[data-view="2d"]')?.click();
      }
    };
    const canonical = $<HTMLInputElement>(p + "Dx");
    const quick = $<HTMLInputElement>("q" + p + "Dx");
    quick.addEventListener("input", () => {
      if (quick.value.trim() === "" || !Number.isFinite(parseFloat(quick.value))) return;
      canonical.value = quick.value;
      canonical.dispatchEvent(new Event("input", { bubbles: true }));
    });
    quick.addEventListener("change", () => {
      if (quick.value.trim() === "" || !Number.isFinite(parseFloat(quick.value))) quick.value = canonical.value || "0";
      else if (parseFloat(quick.value) !== num(p + "Dx", 0)) {
        canonical.value = quick.value;
        canonical.dispatchEvent(new Event("input", { bubbles: true }));
      }
      canonical.dispatchEvent(new Event("change", { bubbles: true }));
      quick.value = canonical.value;
      syncOrientationUI();
    });
  }
  document.querySelectorAll<HTMLButtonElement>("[data-ori-d]").forEach((b) => {
    b.onclick = () => {
      const role = b.dataset.oriRole as OriRole;
      const d = parseFloat(b.dataset.oriD!);
      changeOri(role, (o) => { o.angle = roundAngle(o.angle + d); });
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-ori-zero]").forEach((b) => {
    b.onclick = () => changeOri(b.dataset.oriZero as OriRole, (o) => { o.angle = 0; });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-ori-reset]").forEach((b) => {
    b.onclick = () => {
      if (acMode?.kind === "level") stopAcMode();
      const targets = targetsFor(b.dataset.oriReset as OriRole);
      for (const r of targets) oriState[r] = defaultOrientation();
      oriTargets = targets;
      applyOrientationChange();
      toast("Giro e inversión restablecidos: " + targets.map(oriName).join(" y ") + ".");
    };
  });
  $("oriResetAll").onclick = () => {
    if (acMode?.kind === "level") stopAcMode();
    oriState.mandrel = defaultOrientation(); oriState.preform = defaultOrientation();
    oriTargets = ["mandrel", "preform"];
    applyOrientationChange();
    toast("Mandril y preforma: giro e inversión restablecidos.");
  };
  document.querySelectorAll<HTMLButtonElement>("[data-dx-zero]").forEach((b) => {
    b.onclick = () => {
      const role = b.dataset.dxZero as OriRole;
      setDx(oriPrefix(role) + "Dx", 0);
      markAcDirty(role);
      preserveOriView = true;
      try { recompute(true); } finally { preserveOriView = false; }
    };
  });

  // Guardar también los demás ajustes cuando el usuario los cambia.
  const track = (e: Event) => {
    const el = e.target as HTMLElement | null;
    if (!el || !(el instanceof Element)) return;
    if (el.matches('input[type="file"]')) return;
    const relevant = el.closest(".align-box, #secAcomodo, #mInnerWrap");
    if (relevant) {
      if (el.id === "acLink" || el.id === "acTarget" || el.id === "oriToggleLink" || el.id === "fDimPiece") return;
      markAcDirty();
    }
  };
  for (const type of ["input", "change", "click"]) document.addEventListener(type, track, true);
  $("c2d").addEventListener("pointerdown", () => {
    if (acMode && (acMode.kind === "drag" || acMode.kind === "two")) markAcDirty();
  }, true);
}

function snapLevel(w: P2): P2 {
  const groups = levelRole === "mandrel" ? [state.mandrel] : [state.preOuter, state.preInner];
  const n = nearestOnProfiles(w, groups);
  return n.d * view2d.scalePx() <= 40 ? n.p : { z: w.z, r: w.r };
}
function finishLevel(a: P2, b: P2): boolean {
  const c = levelCorrection(a, b);
  if (!c) { toast("Los dos puntos están demasiado juntos. Toca otro punto."); return false; }
  const role = levelRole;
  stopAcMode();
  changeOri(role, (o) => { o.angle = roundAngle(o.angle + c.delta); });
  const msg = oriName(role) + " enderezado " + (c.vertical ? "en vertical" : "a nivel horizontal") + ": corrección " + signed(c.delta) + "°.";
  setAcStatus(msg); toast(msg);
  if (window.matchMedia("(max-width: 900px)").matches) {
    $("side").classList.add("open"); $("backdrop").classList.add("show");
  }
  return true;
}


let levelRole: OriRole = "preform";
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
    state.mandrel = applyDimAdjust(state.mandrel, state.mandrelAdj);
    oriBase.mandrel = state.mandrel;
    if (isOriented(oriState.mandrel)) {
      updateFrames();
      const f = oriFrames.mandrel;
      state.mandrel = orientProfile(state.mandrel, oriState.mandrel, f.pivot, f.mirror);
    } else oriFrames.mandrel = oriFrame("mandrel");
    setStatus("stMandrel", state.mandrelSrc.name + " · Z " + state.mandrel[0].z.toFixed(1) + " → " + state.mandrel[state.mandrel.length - 1].z.toFixed(1) + " mm");
  } catch (e) {
    setStatus("stMandrel", "Error: " + (e instanceof Error ? e.message : String(e)) + " · se usa paramétrico", true);
    state.mandrel = mandrelParametric(state.mandrelParam);
    oriBase.mandrel = state.mandrel;
  }
  showDiameter("mandrel", state.mandrel);
  updateForgeDimsUI();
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
      state.preOuter = applyDimAdjust(outer, state.preformAdj);
      state.preInner = inner ? applyDimAdjust(inner, state.preformAdj) : undefined;
    }
    oriBase.preOuter = state.preOuter; oriBase.preInner = state.preInner;
    oriFrames.preform = oriFrame("preform");
    const o = oriState.preform;
    if (isOriented(o)) {
      const f = oriFrames.preform;
      const outer = orientProfile(state.preOuter, o, f.pivot, f.mirror);
      const inner = state.preInner ? orientProfile(state.preInner, o, f.pivot, f.mirror) : undefined;
      if (inner && inner.length && reversesWalls(o)) { state.preOuter = inner; state.preInner = outer; }
      else { state.preOuter = outer; state.preInner = inner; }
    }
    const z0 = state.preOuter[0].z, z1 = state.preOuter[state.preOuter.length - 1].z;
    setStatus("stPreform", state.preformSrc.name + " · Z " + z0.toFixed(1) + " → " + z1.toFixed(1) + " mm · largo " + (z1 - z0).toFixed(1) + " mm");
  } catch (e) {
    setStatus("stPreform", "Error: " + (e instanceof Error ? e.message : String(e)) + " · se usa paramétrica", true);
    const r = preformParametric(state.preformParam, state.mandrel);
    state.preOuter = r.outer; state.preInner = r.inner;
    oriBase.preOuter = state.preOuter; oriBase.preInner = state.preInner;
  }
  showDiameter("preform", state.preOuter, state.preInner);
  updateForgeDimsUI();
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
  if (isOriented(oriState.preform)) {
    const o = oriState.preform, f = oriFrame("preform", [outer, inner]);
    const a0 = outer, b0 = inner;
    outer = orientProfile(a0, o, f.pivot, f.mirror);
    inner = b0 ? orientProfile(b0, o, f.pivot, f.mirror) : undefined;
    if (inner && inner.length && reversesWalls(o)) { const t = outer; outer = inner; inner = t; }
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
const acLast = { m: 0, p: 0 };

function recompute(keepProgress = false) {
  saveAc();
  lastRadial.m = num("mDx", 0); lastRadial.p = num("pDx", 0);
  acLast.m = num("mDz", 0); acLast.p = num("pDz", 0);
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
        radialAdjusted: isOriented(oriState.preform) || isOriented(oriState.mandrel) || num("pDx", 0) !== 0 || num("mDx", 0) !== 0 || (state.preformSrc.kind === "dxf" && $<HTMLSelectElement>("pDxfY").value === "radius"), realPreform: state.preformSrc.kind !== "param", dxfPreform: state.preformSrc.kind === "dxf",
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
  syncOrientationUI();
  saveAc();
  if (changed && !preserveOriView) refitViews();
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
        saveAc();
        if (acMode?.kind === "level") stopAcMode();
        acSuspendLoad = true;
        pendingAc = { role, saved: findSavedAc(role, loaded) };
        oriState[role] = defaultOrientation();
        acDirty[role] = false;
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
      if (pendingAc && pendingAc.saved) {
        restoreAc(pendingAc.role, pendingAc.saved);
        toast("Acomodo guardado recuperado: " + oriName(pendingAc.role) + ".");
      }
      pendingAc = null;
      acSuspendLoad = false;
      acSuspend = false;
      recompute();
      refitViews();
      updateAcomodoUI();
      if (role !== "nc") { const d = diagnoseAcomodo(); if (d.issues.length) toast("Detectado: " + d.issues.join(" · ") + ". Usa «✨ Corregir y acomodar»."); }
    } catch (e) {
      pendingAc = null;
      acSuspendLoad = false;
      acSuspend = false;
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
  saveAc();
  oriState.mandrel = defaultOrientation(); acDirty.mandrel = false;
  if (acMode?.kind === "level") stopAcMode();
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
  saveAc();
  oriState.preform = defaultOrientation(); acDirty.preform = false;
  if (acMode?.kind === "level") stopAcMode();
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
  saveAc();
  oriState.mandrel = defaultOrientation(); oriState.preform = defaultOrientation();
  acDirty.mandrel = false; acDirty.preform = false;
  if (acMode?.kind === "level") stopAcMode();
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

// ---------- Acomodo fácil (mandril y preforma respecto a la trayectoria) ----------
type AcTarget = "both" | "mandrel" | "preform";
const acLink = () => $<HTMLInputElement>("acLink").checked;
const acTarget = (): AcTarget => ($<HTMLSelectElement>("acTarget").value as AcTarget) || "both";

function rawDxfInfo(text: string | undefined): RawInfo | null {
  if (!text) return null;
  try {
    const ents = parseDxf(text);
    let yMin = Infinity, yMax = -Infinity, xMin = Infinity, xMax = -Infinity, n = 0;
    for (const e of ents) for (const p of e.pts) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      n++; yMin = Math.min(yMin, p.y); yMax = Math.max(yMax, p.y); xMin = Math.min(xMin, p.x); xMax = Math.max(xMax, p.x);
    }
    return n ? { yMin, yMax, xMin, xMax, n } : null;
  } catch { return null; }
}

/** Perfil del mandril sin ΔZ/ΔX (con Voltear Z aplicado), en su propio sistema. */
function mandrelProfileNoShift(flipZ: boolean, dxfY?: "diameter" | "radius"): P2[] {
  const a: AlignOpts = { ...DEFAULT_ALIGN, flipZ, dxfY: dxfY ?? ($<HTMLSelectElement>("dxfY").value as "diameter" | "radius") };
  try {
    if (state.mandrelSrc.kind === "step" && state.mandrelSrc.text) return profileFromStep(state.mandrelSrc.text, "mandrel", a, state.mandrelSrc.name, $<HTMLInputElement>("mInner").checked).work.pts;
    if (state.mandrelSrc.kind === "dxf" && state.mandrelSrc.text) return profileFromDxf(state.mandrelSrc.text, "mandrel", a, state.mandrelSrc.name).work.pts;
    return applyAlign(mandrelParametric(state.mandrelParam), a);
  } catch { return []; }
}

/** Sección de la preforma en (z, Ø) sin ΔZ/ΔX, antes de Voltear Z. */
function preformSectionRaw(dxfY?: "diameter" | "radius"): { pts: { z: number; d: number }[]; closed: boolean }[] {
  const mode = dxfY ?? ($<HTMLSelectElement>("pDxfY").value as "diameter" | "radius");
  try {
    if (state.preformSrc.kind === "dxf" && state.preformSrc.text) {
      return parseDxf(state.preformSrc.text).filter((e) => e.pts.length >= 2).map((e) => ({
        closed: !!e.closed || Math.hypot(e.pts[0].x - e.pts[e.pts.length - 1].x, e.pts[0].y - e.pts[e.pts.length - 1].y) < 1e-6,
        pts: e.pts.map((p) => ({ z: p.x, d: mode === "radius" ? 2 * Math.abs(p.y) : Math.abs(p.y) })),
      }));
    }
    if (state.preformSrc.kind === "step" && state.preformSrc.text) {
      const r = profileFromStep(state.preformSrc.text, "preform", { ...DEFAULT_ALIGN }, state.preformSrc.name);
      const out: { pts: { z: number; d: number }[]; closed: boolean }[] = [];
      if (r.outer) out.push({ closed: false, pts: r.outer.map((p) => ({ z: p.z, d: 2 * p.r })) });
      if (r.inner) out.push({ closed: false, pts: r.inner.map((p) => ({ z: p.z, d: 2 * p.r })) });
      return out;
    }
  } catch { /* sin sección */ }
  return [];
}

/** Muestras de contacto: punto del círculo de nariz más cercano al mandril (con F2), en cortes de ambas cabezas. */
function forgeContactEnv(mandrelRef: P2[]) {
  const samples: ContactSample[] = [];
  const ncs = [state.nc, state.heads === 2 ? state.nc2 : null];
  for (const nc of ncs) {
    if (!nc) continue;
    for (const mv of nc.moves) {
      if (mv.rapid || !mv.pts || mv.pts.length < 2) continue;
      const ts = resolveToolSafe(mv.tool);
      const zSpan = Math.abs(mv.pts[mv.pts.length - 1].z - mv.pts[0].z);
      if (zSpan < 0.5) continue;
      for (let i = 0; i < mv.pts.length; i++) {
        const p = mv.pts[i];
        const cz = p.z + ts.f2z, cr = Math.abs(p.r) + ts.f2x / 2;
        // Contacto aproximado radial: centro de nariz menos el radio de nariz (igual que Studio v2).
        void mandrelRef; void contactPoint;
        samples.push({ z: cz, rc: cr - ts.nose, nose: ts.nose });
      }
    }
  }
  return buildContactEnv(samples);
}
function resolveToolSafe(tool: string) {
  try { return resolveTool(state.tools, tool); } catch { return { nose: 12, dia: 280, f2x: 0, f2z: 0 }; }
}

function mandrelRefForContact(): P2[] {
  // Referencia: mandril colocado con el mejor ajuste aproximado no hace falta; usar el perfil actual si ya está cerca,
  // si no, el perfil en su sitio. El punto de contacto solo depende de la forma local.
  return state.mandrel.length >= 2 ? state.mandrel : mandrelProfileNoShift(false);
}

interface AcDiag { issues: string[]; mandrel?: ReturnType<typeof detectOrientation>; preform?: ReturnType<typeof detectOrientation>; mandrelFlip?: boolean; preformFlip?: boolean }
function diagnoseAcomodo(): AcDiag {
  const issues: string[] = [];
  const out: AcDiag = { issues };
  const env = forgeContactEnv(mandrelRefForContact());
  const refDia = env.diaMax;
  if (state.mandrelSrc.kind === "dxf") {
    const d = detectOrientation(rawDxfInfo(state.mandrelSrc.text), refDia);
    out.mandrel = d;
    const cur = $<HTMLSelectElement>("dxfY").value === "radius";
    const iss: string[] = [];
    // debajo del eje: Forge ya lo refleja con |r|, no es un problema
    if (d.radius !== null && d.radius !== cur) iss.push(d.radius ? "en radio (se ve a media altura)" : "en diámetro");
    if (env.ok) {
      const base = mandrelProfileNoShift(false, d.radius ? "radius" : d.radius === false ? "diameter" : undefined);
      const fit = fitMandrelToContact(base, env);
      out.mandrelFlip = fit.flipZ;
      if (fit.ok && fit.reliable && fit.flipZ !== $<HTMLInputElement>("mFlip").checked) iss.push("volteado en Z");
    }
    if (iss.length) issues.push("Mandril: " + iss.join(", "));
  }
  if (state.preformSrc.kind === "dxf") {
    const d = detectOrientation(rawDxfInfo(state.preformSrc.text), refDia);
    out.preform = d;
    const cur = $<HTMLSelectElement>("pDxfY").value === "radius";
    const iss: string[] = [];
    // debajo del eje: Forge ya lo refleja con |r|, no es un problema
    if (d.radius !== null && d.radius !== cur) iss.push(d.radius ? "en radio (se ve a media altura)" : "en diámetro");
    if (state.mandrel.length >= 2) {
      const seat = seatPreformOnMandrel(preformSectionRaw(d.radius ? "radius" : d.radius === false ? "diameter" : undefined), state.mandrel, num("mDx", 0));
      out.preformFlip = seat.flipZ;
      if (seat.ok && seat.reliable && seat.flipZ !== $<HTMLInputElement>("pFlip").checked) iss.push("volteada en Z");
    }
    if (iss.length) issues.push("Preforma: " + iss.join(", "));
  }
  return out;
}

function updateAcomodoUI() {
  const alert = document.getElementById("acAlert"); if (!alert) return;
  const d = diagnoseAcomodo();
  if (d.issues.length) {
    $("acAlertTxt").textContent = "⚠ Detectado: " + d.issues.join(" · ") + ".";
    alert.hidden = false;
  } else alert.hidden = true;
}

function setAcStatus(t: string, err = false) { setStatus("stAcomodo", t, err); }

function acomodarAuto() {
  const parts: string[] = [], warns: string[] = [];
  const hasMandrelFile = state.mandrelSrc.kind !== "param";
  // 1) Mandril bajo la trayectoria
  if (hasMandrelFile) {
    const d = state.mandrelSrc.kind === "dxf" ? detectOrientation(rawDxfInfo(state.mandrelSrc.text), forgeContactEnv(mandrelRefForContact()).diaMax) : null;
    if (d && d.radius !== null) $<HTMLSelectElement>("dxfY").value = d.radius ? "radius" : "diameter";
    const base0 = mandrelProfileNoShift(false);
    // contacto usando el mandril en su forma, colocado provisionalmente en su propio Z
    const env = forgeContactEnv(base0);
    const fit = fitMandrelToContact(base0, env);
    if (fit.ok) {
      $<HTMLInputElement>("mFlip").checked = fit.flipZ;
      setDz("mDz", fit.dz);
      setDx("mDx", 0);
      parts.push("Mandril ΔZ " + signed(fit.dz) + " mm (pared ~" + fit.meanW.toFixed(1) + " mm, mín " + fit.minW.toFixed(1) + " mm)" + (fit.flipZ ? " · Z volteada" : "") + (d?.radius ? " · radio" : ""));
      if (!fit.reliable) warns.push("mandril aproximado: revísalo con «Mover con el dedo»");
    } else warns.push(fit.msg || "mandril sin acomodar");
    setStatus("stAlignM", "✨ " + (fit.ok ? "Mandril acomodado bajo la trayectoria: ΔZ " + signed(fit.dz) + " mm" : (fit.msg || "")));
  } else {
    warns.push("el mandril es paramétrico (no se mueve)");
  }
  buildMandrel();
  // 2) Preforma asentada sobre el mandril
  if (state.preformSrc.kind !== "param" && state.preformSrc.text) {
    const env = forgeContactEnv(state.mandrel);
    if (state.preformSrc.kind === "dxf") {
      const d = detectOrientation(rawDxfInfo(state.preformSrc.text), env.diaMax);
      if (d.radius !== null) $<HTMLSelectElement>("pDxfY").value = d.radius ? "radius" : "diameter";
    }
    const sec = preformSectionRaw();
    const seat = seatPreformOnMandrel(sec, state.mandrel, num("mDx", 0));
    if (seat.ok) {
      $<HTMLInputElement>("pFlip").checked = seat.flipZ;
      setDz("pDz", seat.dz);
      setDx("pDx", 0);
      state.preformManual = true;
      parts.push("Preforma ΔZ " + signed(seat.dz) + " mm (asentada en mandril, holgura media " + seat.meanGap.toFixed(2) + " mm)" + (seat.flipZ ? " · Z volteada" : ""));
      if (!seat.reliable) warns.push("preforma aproximada");
      setStatus("stAlignP", "✨ Preforma asentada sobre el mandril: ΔZ " + signed(seat.dz) + " mm" + (seat.flipZ ? " · Z volteado" : ""));
    } else {
      const ok = autoAlignPreform(false);
      if (ok) parts.push("Preforma alineada con el método anterior");
      else warns.push(seat.msg || "preforma sin asentar");
    }
    setStatus("stRadialP", "");
  }
  recompute(true);
  refitViews();
  updateAcomodoUI();
  const txt = (parts.length ? parts.join(" · ") : "Nada que acomodar") + (warns.length ? " · ⚠ " + warns.join(" · ") : "");
  setAcStatus(txt, !parts.length);
  toast(parts.length ? "Acomodo aplicado." : txt);
}

/** Mueve capas en Z (mm) y ΔX/ΔØ (mm). Respeta «juntos». */
function acNudge(target: AcTarget, dz: number, dx: number) {
  let t = target;
  if (acLink() && t !== "both") t = "both";
  const r2 = (v: number) => Math.round(v * 100) / 100;
  if (t === "both" || t === "mandrel") { setDz("mDz", r2(num("mDz", 0) + dz)); if (dx) setDx("mDx", num("mDx", 0) + dx); }
  if (t === "both" || t === "preform") { setDz("pDz", r2(num("pDz", 0) + dz)); if (dx) setDx("pDx", num("pDx", 0) + dx); state.preformManual = true; }
  recompute(true);
  updateAcHud();
}

let acMode: null | { kind: "drag" | "two" | "measure" | "level"; step: 1 | 2; p1: { z: number; r: number } | null; lockX: boolean; includeX: boolean } = null;
let acHud: HTMLElement | null = null;
function ensureAcHud() {
  if (acHud) return acHud;
  acHud = document.createElement("div");
  acHud.className = "ac-hud"; acHud.id = "acHud"; acHud.hidden = true;
  $("pane2d").appendChild(acHud);
  return acHud;
}
function acTargetLabel() {
  const t = acTarget();
  if (t === "both" || acLink()) return "mandril + preforma";
  return t === "mandrel" ? "mandril" : "preforma";
}
function updateAcHud() {
  if (!acHud || !acMode) return;
  const title = acHud.querySelector(".ac-hud-title");
  if (!title) return;
  if (acMode.kind === "drag") title.textContent = "✋ Arrastra para mover: " + acTargetLabel() + " · Mandril ΔZ " + num("mDz", 0).toFixed(2) + " · Preforma ΔZ " + num("pDz", 0).toFixed(2);
  else if (acMode.kind === "level") title.textContent = "📏 Enderezar " + oriName(levelRole) + " " + acMode.step + "/2: " +
    (acMode.step === 1 ? "toca el primer punto de una cara recta" : "toca el segundo punto de la misma cara") + " · arrastra para mover la vista o pellizca para zoom";
  else if (acMode.kind === "measure") title.textContent = acMode.step === 1 ? "📏 Medir 1/2: toca el primer extremo de la cota en la pieza" : "📏 Medir 2/2: toca el segundo extremo de la cota en la pieza";
  else title.textContent = acMode.step === 1 ? "📍 Paso 1/2: toca un punto de referencia en la pieza" : "📍 Paso 2/2: ahora toca dónde debe quedar en la trayectoria";
}
function stopAcMode() {
  if (acMode && acMode.kind !== "drag") lastTapModeEnd = Date.now();
  acMode = null;
  const c = $("c2d"); c.classList.remove("ac-drag", "ac-tap");
  if (acHud) { acHud.hidden = true; acHud.classList.remove("ac-hud-level"); }
  if (view2d.levelMarker) { view2d.levelMarker = null; view2d.draw(); }
  for (const id of ["btnAcDrag", "btnAcTwo", "btnFDimTwo", "mLevel", "pLevel"]) { $(id).classList.remove("active"); $(id).setAttribute("aria-pressed", "false"); }
}
function showAcHud(kind: "drag" | "two" | "measure" | "level") {
  const hud = ensureAcHud();
  hud.innerHTML = '<div class="ac-hud-title"></div><div class="ac-hud-btns">' +
    (kind === "level" ? "" : kind === "drag" ? '<label class="chk"><input type="checkbox" id="acHudLockX" /> Solo Z (bloquear X)</label>' : '<label class="chk"><input type="checkbox" id="acHudIncX" /> También mover X</label>') +
    (kind === "level" ? "" : '<button type="button" class="btn mini" id="acHudFlipZ">↔ Voltear Z</button>') +
    '<button type="button" class="btn mini done" id="acHudDone">' + (kind === "drag" ? "✓ Listo" : "Cancelar") + "</button></div>";
  hud.hidden = false;
  const lock = hud.querySelector<HTMLInputElement>("#acHudLockX"); if (lock) lock.onchange = () => { if (acMode) acMode.lockX = lock.checked; };
  const inc = hud.querySelector<HTMLInputElement>("#acHudIncX"); if (inc) inc.onchange = () => { if (acMode) acMode.includeX = inc.checked; };
  hud.classList.toggle("ac-hud-level", kind === "level");
  const flipBtn = hud.querySelector<HTMLButtonElement>("#acHudFlipZ");
  if (flipBtn) flipBtn.onclick = () => {
    const t = acTarget(); const both = t === "both" || acLink();
    if (both || t === "mandrel") $<HTMLInputElement>("mFlip").checked = !$<HTMLInputElement>("mFlip").checked;
    if (both || t === "preform") { $<HTMLInputElement>("pFlip").checked = !$<HTMLInputElement>("pFlip").checked; state.preformManual = true; }
    recompute(true); updateAcHud();
  };
  hud.querySelector<HTMLButtonElement>("#acHudDone")!.onclick = () => stopAcMode();
  updateAcHud();
}
function startAcMode(kind: "drag" | "two" | "measure" | "level") {
  if (acMode && acMode.kind === kind) { stopAcMode(); return; }
  stopAcMode();
  acMode = { kind, step: 1, p1: null, lockX: false, includeX: false };
  $("c2d").classList.add(kind === "drag" ? "ac-drag" : "ac-tap");
  const b = $(kind === "drag" ? "btnAcDrag" : kind === "measure" ? "btnFDimTwo" : kind === "level" ? oriPrefix(levelRole) + "Level" : "btnAcTwo"); b.classList.add("active"); b.setAttribute("aria-pressed", "true");
  if (window.matchMedia("(max-width: 900px)").matches) { $("side").classList.remove("open"); $("backdrop").classList.remove("show"); }
  if ($("pane2d").clientWidth < 10) toast("Cambia a la vista 2D para mover con el dedo.");
  showAcHud(kind);
}

function dimPieceRole(): "mandrel" | "preform" {
  const el = document.getElementById("fDimPiece") as HTMLSelectElement | null;
  return el && el.value === "mandrel" ? "mandrel" : "preform";
}
function currentForgeDims(role: "mandrel" | "preform") {
  if (role === "mandrel") return measureZR(state.mandrel);
  const all = state.preInner ? state.preOuter.concat(state.preInner) : state.preOuter;
  return measureZR(all);
}
function updateForgeDimsUI() {
  const st = document.getElementById("stForgeDims");
  if (!st) return;
  const role = dimPieceRole();
  const cur = currentForgeDims(role);
  const adj = role === "mandrel" ? state.mandrelAdj : state.preformAdj;
  st.textContent = "Actual (" + (role === "mandrel" ? "Mandril" : "Preforma") + "): L = " + cur.length.toFixed(2) + " mm · Ø máx = " + cur.diaMax.toFixed(2) + " mm · Ø mín = " + cur.diaMin.toFixed(2) + " mm";
  const tL = parseMm(($<HTMLInputElement>("fDimL")).value);
  const tMax = parseMm(($<HTMLInputElement>("fDimDMax")).value);
  const tMin = parseMm(($<HTMLInputElement>("fDimDMin")).value);
  const warn = diffDimsWarning(cur, tL, tMax, tMin);
  const wEl = $("stForgeDimWarn");
  wEl.hidden = !warn;
  if (warn) wEl.textContent = warn;
  const btnTwo = $("btnFDimTwo");
  btnTwo.textContent = "📏 Medir 2 puntos " + (state.dimTwoPts.length === 2 ? "✓" : state.dimTwoPts.length + "/2");
  const twoMmEl = $<HTMLInputElement>("fDimTwoMm");
  twoMmEl.hidden = state.dimTwoPts.length !== 2;
  const twoSt = $("stForgeDimTwo");
  if (state.dimTwoPts.length === 2) {
    const [a, b] = state.dimTwoPts;
    twoSt.hidden = false;
    twoSt.textContent = "Medido: ΔZ = " + Math.abs(b.z - a.z).toFixed(2) + " mm · ΔØ = " + (2 * Math.abs(b.r - a.r)).toFixed(2) + " mm";
  } else {
    twoSt.hidden = true;
  }
  ($<HTMLButtonElement>("btnFDimReset")).disabled = isIdentityAdjust(adj);
}

function bindAcomodo() {
  $("btnAcAuto").onclick = () => acomodarAuto();
  $<HTMLSelectElement>("fDimPiece").onchange = () => { state.dimTwoPts = []; updateForgeDimsUI(); };
  for (const id of ["fDimL", "fDimDMax", "fDimDMin"]) $(id).addEventListener("input", () => updateForgeDimsUI());
  $("btnFDimTwo").onclick = () => startAcMode("measure");
  $("btnFDimApply").onclick = () => {
    const role = dimPieceRole();
    const oriented = isOriented(oriState[role]);
    const basePts = role === "mandrel" ? oriBase.mandrel : oriBase.preOuter.concat(oriBase.preInner || []);
    const cur = oriented ? measureZR(basePts) : currentForgeDims(role);
    const f = oriFrames[role];
    const back = (q: P2): P2 => oriented ? unorientPoint(q, oriState[role], f.pivot, f.mirror) : q;
    const prev = role === "mandrel" ? state.mandrelAdj : state.preformAdj;
    const tTwo = parseMm($<HTMLInputElement>("fDimTwoMm").value);
    const axis = ($<HTMLSelectElement>("fDimAxis").value as "z" | "dia" | "both") || "z";
    const twoPt = state.dimTwoPts.length === 2 && tTwo ? { a: back(state.dimTwoPts[0]), b: back(state.dimTwoPts[1]), realMm: tTwo, axis } : undefined;
    const res = computeDimAdjust({
      prev, current: cur,
      targetLength: parseMm($<HTMLInputElement>("fDimL").value),
      targetDiaMax: parseMm($<HTMLInputElement>("fDimDMax").value),
      targetDiaMin: parseMm($<HTMLInputElement>("fDimDMin").value),
      twoPt,
    });
    const apEl = $("stForgeDimApply");
    if (!res.ok) { toast(res.summary); apEl.hidden = false; apEl.style.color = "#f87171"; apEl.textContent = res.summary; return; }
    if (role === "mandrel") state.mandrelAdj = res.adj;
    else state.preformAdj = res.adj;
    state.dimTwoPts = []; $<HTMLInputElement>("fDimTwoMm").value = "";
    const msg = res.summary + (res.warning ? " " + res.warning : "");
    apEl.hidden = false; apEl.style.color = "#4ade80"; apEl.textContent = msg;
    recompute(true);
    updateForgeDimsUI();
    toast(msg);
  };
  $("btnFDimReset").onclick = () => {
    const role = dimPieceRole();
    if (role === "mandrel") state.mandrelAdj = { ...IDENTITY_ADJUST };
    else state.preformAdj = { ...IDENTITY_ADJUST };
    state.dimTwoPts = []; $<HTMLInputElement>("fDimTwoMm").value = "";
    const apEl = $("stForgeDimApply");
    apEl.hidden = false; apEl.style.color = "#94a3b8"; apEl.textContent = "Medidas restablecidas al DXF/STP original.";
    recompute(true);
    updateForgeDimsUI();
  };
  $("btnAcFix").onclick = () => acomodarAuto();
  $("btnAcDrag").onclick = () => startAcMode("drag");
  $("btnAcTwo").onclick = () => startAcMode("two");
  const cv = $<HTMLCanvasElement>("c2d");
  let dragPrev: { z: number; r: number } | null = null;
  let tapDown: { id: number; x: number; y: number; moved: number } | null = null;
  const ptrs = new Map<number, { x: number; y: number }>();
  let multiTouch = false;
  cv.addEventListener("pointerdown", (e) => {
    if (e.isPrimary) { ptrs.clear(); multiTouch = false; dragPrev = null; tapDown = null; }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size > 1) {
      multiTouch = true;
      tapDown = null;
      if (acMode && acMode.kind === "drag") {
        dragPrev = null;
        view2d.beginNavigation([...ptrs.entries()].map(([id, p]) => ({ id, x: p.x, y: p.y })));
      }
      return;
    }
    if (!acMode || multiTouch) return;
    if (acMode.kind === "drag") {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      try { cv.setPointerCapture(e.pointerId); } catch { /* */ }
      dragPrev = view2d.worldAt(e.clientX, e.clientY);
    } else {
      // Los modos de tocar dejan pasar el arrastre y el pellizco a la vista 2D.
      if (e.pointerType === "mouse" && e.button !== 0) return;
      tapDown = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
    }
  }, true);
  cv.addEventListener("pointermove", (e) => {
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!acMode) return;
    if (acMode.kind === "drag" && dragPrev && !multiTouch) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const w = view2d.worldAt(e.clientX, e.clientY); if (!w) return;
      const dz = w.z - dragPrev.z, dr = acMode.lockX ? 0 : w.r - dragPrev.r;
      dragPrev = w;
      acNudge(acTarget(), dz, 2 * dr);
    } else if (acMode.kind !== "drag" && tapDown && tapDown.id === e.pointerId) {
      tapDown.moved = Math.max(tapDown.moved, Math.hypot(e.clientX - tapDown.x, e.clientY - tapDown.y));
    }
  }, true);
  const up = (e: PointerEvent) => {
    ptrs.delete(e.pointerId);
    if (!acMode) { tapDown = null; return; }
    if (acMode.kind === "drag") {
      if (dragPrev) { e.stopPropagation(); e.stopImmediatePropagation(); }
      dragPrev = null;
      return;
    }
    const t = tapDown;
    if (!t || t.id !== e.pointerId) return;
    tapDown = null;
    if (multiTouch || Math.max(t.moved, Math.hypot(e.clientX - t.x, e.clientY - t.y)) >= 10) return;
    // No detener pointerup: la vista 2D debe liberar su propio puntero.
    const w = view2d.worldAt(e.clientX, e.clientY); if (!w) return;
    if (acMode.kind === "level") {
      const q = snapLevel(w);
      if (acMode.step === 1) {
        acMode.p1 = q; acMode.step = 2;
        view2d.levelMarker = q; view2d.draw();
        updateAcHud(); return;
      }
      finishLevel(acMode.p1!, q);
      return;
    }
    if (acMode.step === 1) { acMode.p1 = w; acMode.step = 2; if (acMode.kind === "measure") { state.dimTwoPts = [w]; updateForgeDimsUI(); } updateAcHud(); return; }
    const p1 = acMode.p1!;
    if (acMode.kind === "measure") {
      state.dimTwoPts = [p1, w];
      stopAcMode();
      updateForgeDimsUI();
      toast("2 puntos marcados. Escribe la medida real del plano y pulsa Aplicar medidas.");
      return;
    }
    const dz = w.z - p1.z, dx = acMode.includeX ? 2 * (Math.abs(w.r) - Math.abs(p1.r)) : 0;
    acNudge(acTarget(), dz, dx);
    const msg = "Alineado: ΔZ " + signed(dz) + " mm" + (acMode.includeX ? " · ΔX " + signed(dx) + " mm" : " (X sin cambio)") + ".";
    setAcStatus(msg); toast(msg);
    stopAcMode();
  };
  cv.addEventListener("pointerup", up, true);
  cv.addEventListener("pointercancel", (e) => { ptrs.delete(e.pointerId); dragPrev = null; tapDown = null; }, true);
  cv.addEventListener("dblclick", (e) => {
    if (acMode || Date.now() - lastTapModeEnd < 500) { e.stopPropagation(); e.stopImmediatePropagation(); }
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && acMode) stopAcMode(); });
}

let lastTapModeEnd = 0;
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
  for (const id of ["mFlip", "dxfY", "mInner"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  $("mDz").addEventListener("change", () => {
    if (acLink()) { const d = num("mDz", 0) - acLast.m; setDz("pDz", Math.round((num("pDz", 0) + d) * 100) / 100); state.preformManual = true; }
    acLast.m = num("mDz", 0);
    recompute(true); refitViews();
  });
  for (const id of ["pDz", "pFlip"]) $(id).addEventListener("change", () => {
    if (id === "pDz" && acLink()) { const d = num("pDz", 0) - acLast.p; setDz("mDz", Math.round((num("mDz", 0) + d) * 100) / 100); }
    acLast.p = num("pDz", 0); acLast.m = num("mDz", 0);
    state.preformManual = true; setStatus("stAlignP", "Ajuste manual: ΔZ " + num("pDz", 0).toFixed(2) + " mm"); recompute(true); refitViews();
  });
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
    if (document.getElementById("acLink") && acLink()) {
      const d = parseFloat(b.dataset.d!);
      const isX = id === "mDx" || id === "pDx";
      acNudge("both", isX ? 0 : d, isX ? d : 0);
      refitViews();
      return;
    }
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
    saveAc();
    oriState.mandrel = defaultOrientation(); acDirty.mandrel = false;
    state.mandrelSrc = { kind: "param", name: "Paramétrico" };
    resetRadial("mandrel");
    recompute();
  };
  $("btnPreformParam").onclick = () => {
    state.preformParam = { zStart: num("pZStart"), length: num("pLen", 118), thickness: num("pT", 15), frontThick: num("pTf", 15) };
    saveAc();
    oriState.preform = defaultOrientation(); acDirty.preform = false;
    state.preformSrc = { kind: "param", name: "Paramétrica" };
    resetRadial("preform");
    recompute();
  };
  $("btnRemoveMandrel").onclick = () => removeMandrel();
  $("btnRemovePreform").onclick = () => removePreform();
  $("btnRemoveNc").onclick = () => removeNc();
  for (const id of ["tsActive", "tsAutoZ", "tsAutoD", "tsSide"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  for (const id of ["tsZ", "tsD", "tsT"]) $(id).addEventListener("change", () => { recompute(true); refitViews(); });
  bindAcomodo();
  bindOrientation();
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
  orientationInfo() {
    return {
      orientations: JSON.parse(JSON.stringify(oriState)),
      base: oriBase, frames: oriFrames,
      mode: acMode ? { kind: acMode.kind, step: acMode.step } : null,
      view: { zoom: view2d.zoom, panX: view2d.panX, panY: view2d.panY },
    };
  },
  screenOf(z: number, r: number) { return view2d.screenOf(z, r); },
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
acSuspend = false;
requestAnimationFrame(tick);
