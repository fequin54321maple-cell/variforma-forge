// Tabla de herramientas (rodillos) con persistencia local.
import type { ToolSetup, ToolTable } from "./ncsim";

export const TOOLS_KEY = "variforma-forge-tools-v1";

export const DEFAULT_TOOLS: ToolTable = {
  T0101: { nose: 12, dia: 280, f2x: 0.5, f2z: 0 },
  T0205: { nose: 5, dia: 270, f2x: 1, f2z: -1 },
  // Máquina de 2 cabezas: T0006 es el rodillo R12 (mismos datos que T0101).
  T0006: { nose: 12, dia: 280, f2x: 0.5, f2z: 0 },
};

export const FALLBACK_TOOL: ToolSetup = { nose: 12, dia: 280, f2x: 0, f2z: 0 };

export function cloneTools(t: ToolTable): ToolTable {
  const out: ToolTable = {};
  for (const k of Object.keys(t)) out[k] = { ...t[k] };
  return out;
}

/** Normaliza un código T a Txxyy. */
export function normalizeTool(code: string): string | null {
  const m = String(code || "").trim().toUpperCase().match(/^T?\s*(\d{1,4})$/);
  if (!m) return null;
  return "T" + m[1].padStart(4, "0");
}

export function toolParts(code: string): { tool: number; offset: number } {
  const n = parseInt(String(code).replace(/\D/g, "") || "0", 10);
  return { tool: Math.floor(n / 100), offset: n % 100 };
}

export function isCancelTool(code: string | null | undefined): boolean {
  return !!code && parseInt(code.replace(/\D/g, "") || "0", 10) === 0;
}

/** Busca la herramienta: código exacto, mismo número de herramienta xx, o alias conocido T0006. */
export function findTool(table: ToolTable, code: string): { key: string; setup: ToolSetup } | null {
  if (table[code]) return { key: code, setup: table[code] };
  const p = toolParts(code);
  if (p.tool > 0) {
    for (const k of Object.keys(table).sort()) if (toolParts(k).tool === p.tool) return { key: k, setup: table[k] };
  }
  if (p.tool === 0 && p.offset === 6 && table.T0101) return { key: "T0101", setup: table.T0101 };
  return null;
}

export function resolveTool(table: ToolTable, code: string): ToolSetup {
  const f = findTool(table, code);
  return f ? f.setup : FALLBACK_TOOL;
}

export function toolLabel(code: string, s: ToolSetup): string {
  const n = (v: number) => String(Math.round(v * 100) / 100);
  return code + " · R" + n(s.nose) + " · Ø" + n(s.dia ?? FALLBACK_TOOL.dia!);
}

function clean(v: any): ToolSetup | null {
  if (!v || typeof v !== "object") return null;
  const nose = Number(v.nose), dia = Number(v.dia), f2x = Number(v.f2x), f2z = Number(v.f2z);
  if (![nose, dia, f2x, f2z].every(Number.isFinite) || nose <= 0 || dia <= 0) return null;
  return { nose, dia, f2x, f2z };
}

export function loadTools(): ToolTable {
  try {
    const raw = localStorage.getItem(TOOLS_KEY);
    if (!raw) return cloneTools(DEFAULT_TOOLS);
    const obj = JSON.parse(raw);
    const out: ToolTable = {};
    for (const k of Object.keys(obj || {})) {
      const key = normalizeTool(k), v = clean(obj[k]);
      if (key && v) out[key] = v;
    }
    if (!Object.keys(out).length) return cloneTools(DEFAULT_TOOLS);
    // Tablas guardadas antes: mostrar T0006 (R12 de 2 cabezas) con los datos de T0101.
    if (!out.T0006) out.T0006 = { ...(out.T0101 || DEFAULT_TOOLS.T0006) };
    return out;
  } catch { return cloneTools(DEFAULT_TOOLS); }
}

export function saveTools(t: ToolTable) {
  try { localStorage.setItem(TOOLS_KEY, JSON.stringify(t)); } catch { /* almacenamiento no disponible */ }
}
