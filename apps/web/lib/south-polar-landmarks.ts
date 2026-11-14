/**
 * South-polar geographic landmarks for map orientation (not selectable landing sites).
 * Coordinates are approximate PLACEHOLDER values for UI context.
 */
export interface PolarLandmark {
  id: string;
  name: string;
  latDeg: number;
  lonDeg: number;
}

/** Landmarks that are not already covered by a catalog site at the same spot. */
export const SOUTH_POLAR_LANDMARKS: PolarLandmark[] = [
  { id: "lm-shackleton", name: "Shackleton crater", latDeg: -89.65, lonDeg: 0 },
  { id: "lm-de-gerlache", name: "de Gerlache", latDeg: -88.5, lonDeg: -87 },
  { id: "lm-haworth", name: "Haworth", latDeg: -86.9, lonDeg: -4 },
  { id: "lm-shoemaker", name: "Shoemaker", latDeg: -88.1, lonDeg: 45 },
  { id: "lm-faustini", name: "Faustini", latDeg: -87.2, lonDeg: 84 },
  { id: "lm-malapert", name: "Malapert Massif", latDeg: -86.0, lonDeg: -2 },
  { id: "lm-nobile", name: "Nobile Rim", latDeg: -85.4, lonDeg: 37 },
  { id: "lm-leibnitz", name: "Leibnitz Plateau", latDeg: -85.5, lonDeg: 30 },
];
