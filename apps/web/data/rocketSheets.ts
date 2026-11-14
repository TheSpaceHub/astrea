/**
 * Content for the "ficha técnica" sheet: callouts on the drawing and per-component data
 * boxes. Owner: W1 / W6.
 *
 * Callout targets use the drawing's coordinates (metres): h = height above the base,
 * x = horizontal offset from the centreline (negative = left of the vehicle).
 *
 * Stage dimensions marked "≈" are rounded public figures added for the sheet; every other
 * number comes from rocketsData.ts.
 */
import type { RocketId } from "./rocketsData";

export type SheetTint = "beige" | "orange" | "lavender" | "steel" | "gray";

export interface Callout {
  label: string;
  h: number;
  x: number;
}

export interface SheetBox {
  title: string;
  tint: SheetTint;
  rows: [label: string, value: string][];
}

export interface RocketSheet {
  callouts: Callout[];
  boxes: SheetBox[];
}

export const SHEETS: Partial<Record<RocketId, RocketSheet>> = {
  "mercury-redstone": {
    callouts: [
      { label: "Torre de escape", h: 23.2, x: 0.12 },
      { label: "Cápsula Mercury", h: 19.9, x: 0.55 },
      { label: "Escudo térmico", h: 18.68, x: -0.94 },
      { label: "Instrumentación", h: 18.1, x: 0.89 },
      { label: "Etapa Redstone", h: 10.5, x: 0.89 },
      { label: "Sección de cola", h: 3.0, x: -0.6 },
      { label: "Aletas estabilizadoras", h: 1.0, x: -1.7 },
      { label: "Motor Rocketdyne A-7", h: 0.35, x: 0.3 },
    ],
    boxes: [
      {
        title: "Vehículo",
        tint: "beige",
        rows: [
          ["Altura", "25,4 m"],
          ["Diámetro", "1,78 m"],
          ["Masa al despegue", "30 t"],
          ["Empuje al despegue", "350 kN"],
          ["Etapas", "1"],
        ],
      },
      {
        title: "Etapa Redstone",
        tint: "gray",
        rows: [
          ["Motor", "1 × Rocketdyne A-7"],
          ["Combustible", "Alcohol etílico y oxígeno líquido (LOX)"],
          ["Empuje", "350 kN"],
        ],
      },
      {
        title: "Cápsula Mercury",
        tint: "lavender",
        rows: [
          ["Masa", "1,8 t"],
          ["Trayectoria", "Salto parabólico suborbital"],
          ["Órbita", "No alcanzable"],
        ],
      },
    ],
  },

  "saturn-v": {
    callouts: [
      { label: "Torre de escape (LES)", h: 104.5, x: 0.35 },
      { label: "Módulo de mando", h: 99.6, x: 1.3 },
      { label: "Módulo de servicio", h: 96, x: 1.95 },
      { label: "Adaptador del LM", h: 90, x: -2.6 },
      { label: "Unidad de instrumentos", h: 85.15, x: 3.3 },
      { label: "Tercera etapa S-IVB", h: 79, x: 3.3 },
      { label: "Interetapa", h: 69.5, x: -4.2 },
      { label: "Segunda etapa S-II", h: 57, x: 5 },
      { label: "Primera etapa S-IC", h: 31, x: 5 },
      { label: "Marcas de balanceo", h: 8, x: -3 },
      { label: "Aletas (×4)", h: 3.5, x: -8.4 },
      { label: "Motores F-1 (×5)", h: 1.2, x: 3.05 },
    ],
    boxes: [
      {
        title: "Vehículo",
        tint: "beige",
        rows: [
          ["Altura", "110,6 m"],
          ["Diámetro", "10 m"],
          ["Masa al despegue", "2 950 t"],
          ["Carga a LEO", "140 t"],
          ["Carga hacia la Luna", "43,5 t"],
        ],
      },
      {
        title: "Primera etapa S-IC",
        tint: "gray",
        rows: [
          ["Longitud", "≈ 42 m"],
          ["Diámetro", "10 m"],
          ["Motores", "5 × F-1"],
          ["Combustible", "Queroseno RP-1 y LOX"],
          ["Empuje al despegue", "33 000 kN"],
        ],
      },
      {
        title: "Segunda etapa S-II",
        tint: "steel",
        rows: [
          ["Longitud", "≈ 24,9 m"],
          ["Diámetro", "10 m"],
          ["Motores", "5 × J-2"],
          ["Combustible", "Hidrógeno líquido (LH2) y LOX"],
        ],
      },
      {
        title: "Tercera etapa S-IVB",
        tint: "lavender",
        rows: [
          ["Longitud", "≈ 17,8 m"],
          ["Diámetro", "6,6 m"],
          ["Motor", "1 × J-2"],
          ["Combustible", "LH2 y LOX"],
          ["Función", "Inyección translunar"],
        ],
      },
    ],
  },

  "sls-block-1": {
    callouts: [
      { label: "Torre de aborto (LAS)", h: 92, x: 0.5 },
      { label: "Cápsula Orion", h: 85, x: 1.9 },
      { label: "Carenado de Orion", h: 78, x: -2.6 },
      { label: "Adaptador LVSA", h: 69.5, x: 3.3 },
      { label: "Cono del propulsor", h: 51, x: -6.4 },
      { label: "Etapa central", h: 36, x: 4.2 },
      { label: "Juntas de segmento", h: 30.1, x: -8.25 },
      { label: "Propulsor sólido (SRB)", h: 22, x: 8.25 },
      { label: "Faldón de popa", h: 5, x: -8.6 },
      { label: "Motores RS-25 (×4)", h: 1.2, x: 1.75 },
    ],
    boxes: [
      {
        title: "Vehículo · Block 1",
        tint: "beige",
        rows: [
          ["Altura", "98 m"],
          ["Masa al despegue", "2 610 t"],
          ["Empuje al despegue", "39 000 kN"],
          ["Carga a LEO", "95 t"],
          ["Carga hacia la Luna", "> 27 t"],
        ],
      },
      {
        title: "Etapa central",
        tint: "orange",
        rows: [
          ["Longitud", "≈ 65 m"],
          ["Diámetro", "8,4 m"],
          ["Motores", "4 × RS-25"],
          ["Combustible", "LH2 y LOX"],
          ["Origen", "Motores del Transbordador"],
        ],
      },
      {
        title: "Propulsores sólidos (×2)",
        tint: "lavender",
        rows: [
          ["Longitud", "≈ 54 m"],
          ["Diámetro", "3,7 m"],
          ["Segmentos", "5"],
          ["Combustible", "Sólido"],
          ["Aporte", "> 75 % del empuje inicial"],
        ],
      },
      {
        title: "Etapa superior ICPS",
        tint: "steel",
        rows: [
          ["Motor", "1 × RL10"],
          ["Combustible", "LH2 y LOX"],
        ],
      },
    ],
  },

  "falcon-9": {
    callouts: [
      { label: "Cofia de carga", h: 64, x: 2.6 },
      { label: "Segunda etapa", h: 52, x: 1.85 },
      { label: "Aletas de rejilla", h: 46.6, x: -2.9 },
      { label: "Interetapa", h: 44, x: 1.85 },
      { label: "Primera etapa", h: 26, x: 1.85 },
      { label: "Patas de aterrizaje", h: 6, x: -2.0 },
      { label: "Motores Merlin 1D (×9)", h: 0.8, x: 1.25 },
    ],
    boxes: [
      {
        title: "Vehículo",
        tint: "beige",
        rows: [
          ["Altura", "70 m"],
          ["Diámetro", "3,7 m"],
          ["Masa al despegue", "549 t"],
          ["Carga a LEO (desechable)", "22,8 t"],
          ["Carga a LEO (recuperando)", "17,5 t"],
        ],
      },
      {
        title: "Primera etapa",
        tint: "gray",
        rows: [
          ["Motores", "9 × Merlin 1D"],
          ["Combustible", "Queroseno RP-1 y LOX"],
          ["Empuje al despegue", "7 600 kN"],
          ["Recuperación", "Aterrizaje vertical"],
        ],
      },
      {
        title: "Segunda etapa",
        tint: "steel",
        rows: [
          ["Motor", "1 × Merlin Vacuum"],
          ["Combustible", "RP-1 y LOX"],
          ["Reutilización", "No"],
        ],
      },
      {
        title: "Cofia",
        tint: "lavender",
        rows: [
          ["Longitud", "≈ 13,1 m"],
          ["Diámetro", "≈ 5,2 m"],
        ],
      },
    ],
  },

  starship: {
    callouts: [
      { label: "Alerones delanteros", h: 111, x: 4.1 },
      { label: "Escudo térmico", h: 100, x: -3 },
      { label: "Nave (Ship)", h: 94, x: 4.5 },
      { label: "Alerones traseros", h: 78, x: 6.6 },
      { label: "Anillo de separación", h: 70, x: -4.5 },
      { label: "Aletas de rejilla", h: 65.5, x: 7.3 },
      { label: "Conducto de servicio", h: 40, x: 2.5 },
      { label: "Propulsor Super Heavy", h: 28, x: -4.5 },
      { label: "Motores Raptor (×33)", h: 1.0, x: 3.75 },
    ],
    boxes: [
      {
        title: "Vehículo",
        tint: "beige",
        rows: [
          ["Altura", "121–124 m"],
          ["Diámetro", "9 m"],
          ["Masa al despegue", "≈ 5 000 t"],
          ["Material", "Acero inoxidable"],
          ["Carga a LEO", "> 100 t reutilizable"],
        ],
      },
      {
        title: "Propulsor Super Heavy",
        tint: "steel",
        rows: [
          ["Longitud", "72 m"],
          ["Motores", "33 × Raptor"],
          ["Combustible", "Metano líquido y LOX"],
          ["Empuje al despegue", "70 000–80 000 kN"],
          ["Recuperación", "Captura en la torre"],
        ],
      },
      {
        title: "Nave Ship",
        tint: "gray",
        rows: [
          ["Longitud", "52 m"],
          ["Motores", "6 × Raptor (3 atm. + 3 vacío)"],
          ["Protección", "Losetas cerámicas"],
          ["Aterrizaje", "Vertical"],
        ],
      },
    ],
  },
};
