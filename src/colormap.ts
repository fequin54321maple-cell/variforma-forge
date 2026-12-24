// Mapas de calor y paletas (modo oscuro y plano claro CAD).
import type { Snapshot } from "./core/forgeSolver";

export type HeatMode = "stress" | "reduction" | "strain" | "thickness" | "risk";

export const HEAT_LABELS: Record<HeatMode, string> = {
  stress: "Esfuerzo / Estrés (MPa)",
  reduction: "Reducción (%)",
  strain: "Deformación plástica (ε)",
  thickness: "Espesor (mm)",
  risk: "Riesgo / Contacto",
};

type RGB = [number, number, number];
const STOPS: RGB[] = [
  [0.19, 0.21, 0.58],
  [0.13, 0.47, 0.77],
  [0.10, 0.74, 0.61],
  [0.99, 0.85, 0.25],
  [0.96, 0.49, 0.13],
  [0.84, 0.15, 0.16],
];

export function palette(u: number): RGB {
  const x = Math.max(0, Math.min(1, u)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = STOPS[i], b = STOPS[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export const rgbCss = (c: RGB, alpha = 1) => "rgba(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + "," + alpha + ")";

export const RISK_COLORS: RGB[] = [
  [0.23, 0.62, 0.36], // ok / apoyado
  [0.98, 0.75, 0.18], // separación / arruga
  [0.95, 0.45, 0.12], // sobre-reducción
  [0.85, 0.12, 0.15], // colisión
];
export const RISK_NAMES = ["Apoyado / OK", "Separación / arruga", "Sobre-reducción", "Colisión"];

export interface HeatScale { mode: HeatMode; min: number; max: number; unit: string }

export function heatScale(snaps: Snapshot[], mode: HeatMode): HeatScale {
  let min = Infinity, max = -Infinity;
  const scan = (arr: Float32Array) => { for (let i = 0; i < arr.length; i++) { const v = arr[i]; if (v < min) min = v; if (v > max) max = v; } };
  if (mode === "thickness") {
    for (const s of snaps) scan(s.t);
    // espesor: invertir para que lo más delgado se vea "caliente"? No: escala normal.
    return { mode, min, max: Math.max(max, min + 0.1), unit: "mm" };
  }
  min = 0;
  for (const s of snaps) {
    if (mode === "stress") scan(s.sig);
    else if (mode === "reduction") scan(s.red);
    else if (mode === "strain") scan(s.eps);
  }
  if (mode === "risk") return { mode, min: 0, max: 3, unit: "" };
  const unit = mode === "stress" ? "MPa" : mode === "reduction" ? "%" : "";
  return { mode, min: 0, max: Math.max(max, 1e-3), unit };
}

export function nodeValue(s: Snapshot, mode: HeatMode, i: number): number {
  switch (mode) {
    case "stress": return s.sig[i];
    case "reduction": return s.red[i];
    case "strain": return s.eps[i];
    case "thickness": return s.t[i];
    case "risk": return s.risk[i];
  }
}

export function nodeColor(s: Snapshot, sc: HeatScale, i: number): RGB {
  if (sc.mode === "risk") return RISK_COLORS[s.risk[i]] || RISK_COLORS[0];
  const v = nodeValue(s, sc.mode, i);
  return palette((v - sc.min) / (sc.max - sc.min || 1));
}

export function fmtVal(v: number, mode: HeatMode): string {
  if (mode === "strain") return v.toFixed(3);
  if (mode === "risk") return RISK_NAMES[Math.round(v)] || "";
  return v.toFixed(mode === "thickness" ? 2 : 1);
}
