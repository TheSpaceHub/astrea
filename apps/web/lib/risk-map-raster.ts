/**
 * Turn a RiskMapResponse into a displayable Layer + colourised image URL.
 */
import type { Layer, RiskMapResponse } from "@lunar/contracts";
import { parseRgba, scoreToColor, UNSUITABLE_RGB } from "./risk-palette";

export interface RiskMapDisplay {
  layer: Layer;
  imageUrl: string;
  revoke: () => void;
}

/** Encode viability values as an RGBA PNG (no-go / ramp already baked in). */
export function encodeViabilityPng(
  width: number,
  height: number,
  values: number[],
  valueMax: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  const img = ctx.createImageData(width, height);
  const span = valueMax || 100;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    const o = i * 4;
    if (v < 0 || !Number.isFinite(v)) {
      img.data[o + 3] = 0;
      continue;
    }
    if (v <= 0) {
      img.data[o] = UNSUITABLE_RGB.r;
      img.data[o + 1] = UNSUITABLE_RGB.g;
      img.data[o + 2] = UNSUITABLE_RGB.b;
      img.data[o + 3] = 255;
      continue;
    }
    const [r, g, b, a] = parseRgba(scoreToColor(v, span, 1));
    img.data[o] = r;
    img.data[o + 1] = g;
    img.data[o + 2] = b;
    img.data[o + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

export function riskMapToDisplay(map: RiskMapResponse, layersBaseUrl = "/layers"): RiskMapDisplay {
  const layer: Layer = {
    id: "risk",
    title: map.placeholder ? "Landing viability (parametric)" : "Landing viability",
    url: map.url ?? "risk_parametric.png",
    format: "png8",
    projection: map.projection,
    extentM: map.extentM,
    resolutionM: map.resolutionM,
    valueMin: map.valueMin,
    valueMax: map.valueMax,
    units: map.units,
  };

  if (map.values && map.values.length === map.width * map.height) {
    return {
      layer,
      imageUrl: encodeViabilityPng(map.width, map.height, map.values, map.valueMax),
      revoke: () => {},
    };
  }
  if (map.pngBase64) {
    return { layer, imageUrl: `data:image/png;base64,${map.pngBase64}`, revoke: () => {} };
  }
  if (map.url && /^https?:\/\//i.test(map.url)) {
    return { layer, imageUrl: map.url, revoke: () => {} };
  }
  if (map.url) {
    return { layer, imageUrl: `${layersBaseUrl.replace(/\/$/, "")}/${map.url}`, revoke: () => {} };
  }
  throw new Error("RiskMapResponse has no url, pngBase64, or values");
}
