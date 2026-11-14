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
const panoramaSource = resolve(raw, "apollo17/apollo17-station1-panorama.tif");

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
let localColorMetadata = null;
let panoramaMetadata = null;
if (existsSync(panoramaSource)) {
  await sharp(panoramaSource).jpeg({ quality: 92, mozjpeg: true }).toFile(resolve(output, "apollo17-station1-panorama.jpg"));
  panoramaMetadata = {
    file: "apollo17-station1-panorama.jpg",
    source: "NASA SVS AS17-134-20430 3x3 surface panorama, Station 1",
    use: "visual reference for the human-scale horizon; not a 360 degree environment map",
  };
}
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
    sourceNote: existsSync(localDemSource)
      ? "Prepared from the supplied 5 m/pixel LROC Apollo 17 NAC DTM."
      : "The label is present, but the binary image file named in it is required to generate a local mesh tile.",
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

    // Distant LOD from the same NAC DEM. The 100 m ring reaches the massifs and
    // valley skyline while keeping the far mesh light enough for phones.
    const outerExtentM = 50000;
    const outerStepM = 100;
    const outerSize = outerExtentM / outerStepM + 1;
    const latRadiusOuterDeg = (outerExtentM / 2 / radiusM) * (180 / Math.PI);
    const lonRadiusOuterDeg = latRadiusOuterDeg / Math.cos(centerLatDeg * Math.PI / 180);
    const outerLeft = Math.max(0, Math.round(pixelX(centerLonDeg - lonRadiusOuterDeg)));
    const outerTop = Math.max(0, Math.round(pixelY(centerLatDeg + latRadiusOuterDeg)));
    const outerRight = Math.min(width - 1, Math.round(pixelX(centerLonDeg + lonRadiusOuterDeg)));
    const outerBottom = Math.min(height - 1, Math.round(pixelY(centerLatDeg - latRadiusOuterDeg)));
    const { data: outerData, info: outerInfo } = await sharp(localDemSource)
      .extract({ left: outerLeft, top: outerTop, width: outerRight - outerLeft + 1, height: outerBottom - outerTop + 1 })
      .resize(outerSize, outerSize, { fit: "fill", kernel: "nearest" })
      .toColourspace("b-w").raw({ depth: "float" }).toBuffer({ resolveWithObject: true });
    const outerSource = new Float32Array(outerData.buffer, outerData.byteOffset, outerData.byteLength / 4);
    const outerHeights = new Float32Array(outerSize * outerSize);
    let outerMinM = Infinity;
    let outerMaxM = -Infinity;
    for (let i = 0; i < outerHeights.length; i += 1) {
      const value = outerSource[i];
      const relative = Number.isFinite(value) && value > -1e20 ? value - centerElevationM : 0;
      outerHeights[i] = relative;
      outerMinM = Math.min(outerMinM, relative);
      outerMaxM = Math.max(outerMaxM, relative);
    }
    await writeFile(resolve(output, "apollo17-dem-outer-50km.f32"), Buffer.from(outerHeights.buffer));
    const outerDemMetadata = {
      file: "apollo17-dem-outer-50km.f32",
      width: outerSize,
      height: outerSize,
      extentM: outerExtentM,
      stepM: outerStepM,
      source: "LROC NAC_DTM_APOLLO17.TIF, nearest-sampled from 5 m/pixel",
      relativeElevationRangeM: [outerMinM, outerMaxM],
    };

    // The NASA SVS NAC orthomosaic crop is a real grayscale high-resolution
    // surface image. It is oriented west-up/north-right and centered on the LM;
    // resample it to DEM scale and fill its uncovered margins with LROC global color.
    const orthoSource = resolve(raw, "apollo17/apollo17-orthomosaic-crop.tif");
    if (existsSync(orthoSource) && existsSync(colorSource)) {
      const ORTHO_WIDTH = 9600;
      const ORTHO_HEIGHT = 3240;
      const ORTHO_METRES_PER_PIXEL = 0.48;
      const orthoWidthAtDemScale = 960;
      const orthoHeightAtDemScale = 324;
      const { data: orthoSmall } = await sharp(orthoSource)
        .resize(orthoWidthAtDemScale, orthoHeightAtDemScale, { fit: "fill", kernel: "lanczos3" })
        .toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
      const { data: globalColor, info: globalInfo } = await sharp(colorSource)
        .toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
      const colorTile = Buffer.alloc(cropWidth * cropHeight * 3);
      const bilinear = (buffer, width, height, channels, x, y, channel) => {
        const x0 = Math.max(0, Math.min(width - 1, Math.floor(x)));
        const y0 = Math.max(0, Math.min(height - 1, Math.floor(y)));
        const x1 = Math.min(width - 1, x0 + 1);
        const y1 = Math.min(height - 1, y0 + 1);
        const fx = Math.max(0, Math.min(1, x - x0));
        const fy = Math.max(0, Math.min(1, y - y0));
        const a = buffer[(y0 * width + x0) * channels + channel];
        const b = buffer[(y0 * width + x1) * channels + channel];
        const c = buffer[(y1 * width + x0) * channels + channel];
        const d = buffer[(y1 * width + x1) * channels + channel];
        return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
      };
      for (let row = 0; row < cropHeight; row += 1) {
        const northM = extentM / 2 - row * (extentM / (cropHeight - 1));
        const lat = centerLatDeg + (northM / radiusM) * (180 / Math.PI);
        for (let column = 0; column < cropWidth; column += 1) {
          const eastM = -extentM / 2 + column * (extentM / (cropWidth - 1));
          const lon = centerLonDeg + (eastM / (radiusM * Math.cos(centerLatDeg * Math.PI / 180))) * (180 / Math.PI);
          const orthoX = (4800 + northM / ORTHO_METRES_PER_PIXEL) * (orthoWidthAtDemScale / ORTHO_WIDTH);
          const orthoY = (1983 + eastM / ORTHO_METRES_PER_PIXEL) * (orthoHeightAtDemScale / ORTHO_HEIGHT);
          const out = (row * cropWidth + column) * 3;
          if (orthoX >= 0 && orthoX < orthoWidthAtDemScale && orthoY >= 0 && orthoY < orthoHeightAtDemScale) {
            const gray = bilinear(orthoSmall, orthoWidthAtDemScale, orthoHeightAtDemScale, 1, orthoX, orthoY, 0);
            colorTile[out] = gray;
            colorTile[out + 1] = gray;
            colorTile[out + 2] = gray;
          } else {
            const u = ((lon + 180) / 360 + 1) % 1;
            const v = Math.max(0, Math.min(1, (90 - lat) / 180));
            const gx = u * (globalInfo.width - 1);
            const gy = v * (globalInfo.height - 1);
            for (let channel = 0; channel < 3; channel += 1) {
              colorTile[out + channel] = bilinear(globalColor, globalInfo.width, globalInfo.height, 3, gx, gy, channel);
            }
          }
        }
      }
      await sharp(colorTile, { raw: { width: cropWidth, height: cropHeight, channels: 3 } })
        .jpeg({ quality: 96, mozjpeg: true }).toFile(resolve(output, "apollo17-ortho-4km.jpg"));
      localColorMetadata = {
        file: "apollo17-ortho-4km.jpg",
        dimensions: [cropWidth, cropHeight],
        sources: ["NASA SVS apollo17_orthomosaic_crop.tif (0.48 m/px central coverage)", "LROC global 4k color outside orthomosaic coverage"],
      };
    }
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
      outerLod: outerDemMetadata,
    };
  }
}

await writeFile(resolve(output, "apollo17-assets.json"), `${JSON.stringify({
  site: { id: "apollo-17", name: "Taurus-Littrow", latDeg: 20.191, lonDeg: 30.772 },
  globalColor: existsSync(colorSource) ? "lroc-color-global-4k.jpg" : null,
  globalHeight: globalHeightMetadata,
  localDtm: localDemMetadata,
  localColor: localColorMetadata,
  panoramaReference: panoramaMetadata,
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
