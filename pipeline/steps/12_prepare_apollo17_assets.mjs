/** Prepare available LROC global maps and the Apollo 17 5 m DTM for web use. */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const raw = resolve(root, "pipeline/raw");
const output = resolve(root, "apps/web/public/textures/apollo17");
await mkdir(output, { recursive: true });

const colorSource = resolve(raw, "lroc_color_16bit_srgb_4k.tif");
const heightSource = resolve(raw, "ldem_4.tif");
const labelPath = resolve(raw, "NAC_DTM_APOLLO17.LBL");
const localDemSource = resolve(raw, "NAC_DTM_APOLLO17.TIF");

if (existsSync(colorSource)) {
  await sharp(colorSource).jpeg({ quality: 94, mozjpeg: true }).toFile(resolve(output, "lroc-color-global-4k.jpg"));
}

let globalHeightMetadata = null;
if (existsSync(heightSource)) {
  const { data, info } = await sharp(heightSource).toColourspace("b-w").raw({ depth: "float" }).toBuffer({ resolveWithObject: true });
  const heightsKm = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
  let minKm = Infinity;
  let maxKm = -Infinity;
  for (const height of heightsKm) {
    if (!Number.isFinite(height)) continue;
    minKm = Math.min(minKm, height);
    maxKm = Math.max(maxKm, height);
  }
  const normalized = new Uint16Array(heightsKm.length);
  for (let i = 0; i < heightsKm.length; i += 1) {
    const value = heightsKm[i];
    normalized[i] = Number.isFinite(value)
      ? Math.round(Math.max(0, Math.min(1, (value - minKm) / (maxKm - minKm))) * 65535)
      : 0;
  }
  await sharp(Buffer.from(normalized.buffer), {
    raw: { width: info.width, height: info.height, channels: 1, depth: "ushort" },
  }).png({ compressionLevel: 9 }).toFile(resolve(output, "lunar-height-global-4ppd.png"));
  globalHeightMetadata = {
    file: "lunar-height-global-4ppd.png",
    width: info.width,
    height: info.height,
    source: "pipeline/raw/ldem_4.tif",
    sourceHeightRangeKm: [minKm, maxKm],
    pixelsPerDegree: info.width / 360,
    nominalGroundResolutionKmAtEquator: 1737.4 * Math.PI / 180 / (info.width / 360),
    use: "global low-resolution relief/background only; not suitable for local Apollo 17 surface geometry",
  };
}

let localDemMetadata = { available: false };
if (existsSync(labelPath)) {
  const label = await readFile(labelPath, "utf8");
  const number = (key) => {
    const match = label.match(new RegExp(`^\\s*${key}\\s*=\\s*([+-]?[\\d.]+)`, "mi"));
    return match ? Number(match[1]) : null;
  };
  const bounds = {
    northDeg: number("MAXIMUM_LATITUDE"),
    southDeg: number("MINIMUM_LATITUDE"),
    eastDeg: number("EASTERNMOST_LONGITUDE"),
    westDeg: number("WESTERNMOST_LONGITUDE"),
    width: number("SAMPLE_LAST_PIXEL"),
    height: number("LINE_LAST_PIXEL"),
    resolutionM: number("MAP_SCALE"),
  };
  localDemMetadata = {
    available: existsSync(localDemSource),
    label: "pipeline/raw/NAC_DTM_APOLLO17.LBL",
    source: "pipeline/raw/NAC_DTM_APOLLO17.TIF",
    ...bounds,
    noData: -3.40282266e38,
    sourceNote: "The 5 m/pixel Apollo 17 DTM label is present. The binary image file named in the label must also be placed in pipeline/raw to generate a local mesh tile.",
  };

  if (localDemMetadata.available) {
    const width = bounds.width;
    const height = bounds.height;
    if (!width || !height || !bounds.northDeg || !bounds.southDeg || !bounds.eastDeg || !bounds.westDeg || !bounds.resolutionM) {
      throw new Error("Apollo 17 DTM label is missing required raster bounds or scale fields");
    }
    const centerLatDeg = 20.191;
    const centerLonDeg = 30.772;
    const extentM = 4000;
    const radiusM = 1_737_400;
    const latRadiusDeg = (extentM / 2 / radiusM) * (180 / Math.PI);
    const lonRadiusDeg = latRadiusDeg / Math.cos((centerLatDeg * Math.PI) / 180);
    const pixelX = (longitude) => ((longitude - bounds.westDeg) / (bounds.eastDeg - bounds.westDeg)) * (width - 1);
    const pixelY = (latitude) => ((bounds.northDeg - latitude) / (bounds.northDeg - bounds.southDeg)) * (height - 1);
    const left = Math.max(0, Math.round(pixelX(centerLonDeg - lonRadiusDeg)));
    const top = Math.max(0, Math.round(pixelY(centerLatDeg + latRadiusDeg)));
    const right = Math.min(width - 1, Math.round(pixelX(centerLonDeg + lonRadiusDeg)));
    const bottom = Math.min(height - 1, Math.round(pixelY(centerLatDeg - latRadiusDeg)));
    const cropWidth = right - left + 1;
    const cropHeight = bottom - top + 1;
    const { data, info } = await sharp(localDemSource).extract({ left, top, width: cropWidth, height: cropHeight })
      .toColourspace("b-w").raw({ depth: "float" }).toBuffer({ resolveWithObject: true });
    if (info.channels !== 1 || info.depth !== "float") throw new Error(`Unexpected Apollo 17 DTM pixel layout: ${JSON.stringify(info)}`);
    const sourceHeights = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    const centerIndex = Math.floor(cropHeight / 2) * cropWidth + Math.floor(cropWidth / 2);
    const centerElevationM = sourceHeights[centerIndex];
    if (!Number.isFinite(centerElevationM) || centerElevationM < -1e20) {
      throw new Error("Apollo 17 DTM crop center is outside valid terrain coverage");
    }
    const heights = new Float32Array(sourceHeights.length);
    let minElevationM = Infinity;
    let maxElevationM = -Infinity;
    for (let i = 0; i < sourceHeights.length; i += 1) {
      const elevation = sourceHeights[i];
      const relative = Number.isFinite(elevation) && elevation > -1e20 ? elevation - centerElevationM : 0;
      heights[i] = relative;
      minElevationM = Math.min(minElevationM, relative);
      maxElevationM = Math.max(maxElevationM, relative);
    }
    await writeFile(resolve(output, "apollo17-dem-4km.f32"), Buffer.from(heights.buffer));
    localDemMetadata = {
      ...localDemMetadata,
      available: true,
      tile: "apollo17-dem-4km.f32",
      width: cropWidth,
      height: cropHeight,
      extentM,
      centerLatDeg,
      centerLonDeg,
      centerElevationM,
      relativeElevationRangeM: [minElevationM, maxElevationM],
    };
  }
}

await writeFile(resolve(output, "apollo17-assets.json"), `${JSON.stringify({
  site: { id: "apollo-17", name: "Taurus-Littrow", latDeg: 20.191, lonDeg: 30.772 },
  globalColor: existsSync(colorSource) ? "lroc-color-global-4k.jpg" : null,
  globalHeight: globalHeightMetadata,
  localDtm: localDemMetadata,
  sources: {
    color: "LROC lroc_color_16bit_srgb_4k.tif",
    globalHeight: "LOLA ldem_4.tif",
    localHeightLabel: "LROC NAC_DTM_APOLLO17.LBL",
  },
}, null, 2)}\n`);

if (!localDemMetadata.available) {
  console.warn(`Prepared available Apollo 17 global textures. Local 5 m mesh is waiting for ${localDemSource}.`);
} else {
  console.log(`Prepared Apollo 17 color and local DEM: ${JSON.stringify(localDemMetadata.relativeElevationRangeM)} m relative relief.`);
}
