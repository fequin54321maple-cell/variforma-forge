// Demostración 100% sintética (mandril + preforma + programa NC multipasada inventados).
import type { P2 } from "./geom";
import { DEFAULT_MANDREL, DEFAULT_PREFORM, mandrelParametric, rAt, type MandrelParam, type PreformParam } from "./profiles";

export const DEMO_MANDREL: MandrelParam = { ...DEFAULT_MANDREL };
export const DEMO_PREFORM: PreformParam = { ...DEFAULT_PREFORM, zStart: 20 };

const fmt = (v: number) => (Math.round(v * 1000) / 1000).toFixed(3);

/**
 * Programa NC sintético de flow forming hacia adelante (+Z): 4 pasadas.
 * Coordenadas = centro del radio de nariz (sin F2). X en diámetro.
 */
export function demoNc(mandrel: P2[] = mandrelParametric(DEMO_MANDREL), pre: PreformParam = DEMO_PREFORM): string {
  const R1 = 12, R2 = 5;
  const t0 = pre.thickness;
  const zA = pre.zStart + 4;
  const zEnd0 = pre.zStart + pre.length;
  const passes = [
    { tool: "T0101", R: R1, t: t0 * 0.78, extra: 6, f: 520, label: "P1 DESBASTE" },
    { tool: "T0101", R: R1, t: t0 * 0.60, extra: 16, f: 460, label: "P2 SEMIACABADO" },
    { tool: "T0101", R: R1, t: t0 * 0.46, extra: 30, f: 420, label: "P3 ACABADO" },
    { tool: "T0205", R: R2, t: t0 * 0.38, extra: 40, f: 360, label: "P4 ACABADO FINAL" },
  ];
  const L: string[] = ["%", "O9100", "(DEMO SINTETICA VARIFORMA FORGE - FLOW FORMING)", "N0010 M98 P9101", "N0020 M02", "O9101", "N0100 M03 S220", "N0110 G00 X640.0 Z300.0"];
  let n = 120;
  const emit = (s: string) => { L.push("N" + String(n).padStart(4, "0") + " " + s); n += 10; };
  let lastTool = "";
  for (const p of passes) {
    if (p.tool !== lastTool) { emit(p.tool); lastTool = p.tool; }
    emit("(" + p.label + ")");
    const zB = zEnd0 + p.extra;
    const rc0 = rAt(mandrel, zA) + p.t + p.R;
    emit("G00 X" + fmt(2 * (rc0 + 25)) + " Z" + fmt(zA - 6));
    emit("G00 Z" + fmt(zA));
    emit("G01 X" + fmt(2 * rc0) + " F250");
    const steps = 28;
    for (let k = 1; k <= steps; k++) {
      const z = zA + ((zB - zA) * k) / steps;
      const rc = rAt(mandrel, z) + p.t + p.R;
      emit("G01 X" + fmt(2 * rc) + " Z" + fmt(z) + (k === 1 ? " F" + p.f : ""));
    }
    emit("G00 U40.0");
    emit("G00 Z" + fmt(zA - 10));
  }
  emit("M05");
  emit("M99");
  L.push("%", "");
  return L.join("\n");
}
