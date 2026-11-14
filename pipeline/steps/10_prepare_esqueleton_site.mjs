/** Prepare the supplied high-resolution Moon maps and Site 04 LOLA DEM for web use. */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const raw = resolve(root, "pipeline/raw");
const textureSource = resolve(raw, "default-data/tex/base");
const galaxySpritesSource = resolve(raw, "default-data/galaxy/sprites");
const demSource = resolve(raw, "EsqueletonPoint/Site04_final_adj_5mpp_surf.tif");
const output = resolve(root, "apps/web/public/textures");
const moon = resolve(output, "moon-site04");
await mkdir(moon, { recursive: true });
const sky = resolve(output, "sky-galaxy");
await mkdir(sky, { recursive: true });

await copyFile(resolve(textureSource, "moon-ultra.jpg"), resolve(moon, "albedo-8k.jpg"));
await copyFile(resolve(textureSource, "moon-height-ultra.jpg"), resolve(moon, "height-8k.jpg"));
await copyFile(resolve(textureSource, "moon-normal-high.jpg"), resolve(moon, "normal-4k.jpg"));
for (const file of await readdir(galaxySpritesSource)) {
  if (/^(?:blb|irr)-\d+\.jpg$/.test(file)) {
    await copyFile(resolve(galaxySpritesSource, file), resolve(sky, file));
  }
}

// Site04 is in south-polar stereographic metres. The four supplied ROI centers
// average to this point; the DEM grid is 5 m/pixel over X[-9000,7000], Y[-15000,1000].
const centerX = -2726.875;
const centerY = -6263.125;
const extentM = 4000;
const stepM = 5;
const size = extentM / stepM + 1;
const sourceWidth = 3200;
const xMin = -9000;
const yMax = 1000;
const startColumn = Math.round((centerX - extentM / 2 - xMin) / stepM);
const startRow = Math.round((yMax - (centerY + extentM / 2)) / stepM);
const { data, info } = await sharp(demSource)
  .toColourspace("b-w")
  .raw({ depth: "float" })
  .toBuffer({ resolveWithObject: true });
if (info.width !== sourceWidth || info.height !== sourceWidth || info.channels !== 1 || info.depth !== "float") {
  throw new Error(`Unexpected Site04 DEM layout: ${JSON.stringify(info)}`);
}

const sourceHeights = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
const centerColumn = startColumn + Math.floor(size / 2);
const centerRow = startRow + Math.floor(size / 2);
const centerElevationM = sourceHeights[centerRow * sourceWidth + centerColumn];
if (!Number.isFinite(centerElevationM) || centerElevationM === 0) {
  throw new Error(`Site04 center has no elevation value (${centerElevationM})`);
}

const terrain = new Float32Array(size * size);
let min = Infinity;
let max = -Infinity;
for (let row = 0; row < size; row += 1) {
  for (let column = 0; column < size; column += 1) {
    const sourceIndex = (startRow + row) * sourceWidth + startColumn + column;
    const elevation = sourceHeights[sourceIndex];
    const relativeElevation = Number.isFinite(elevation) ? elevation - centerElevationM : 0;
    terrain[row * size + column] = relativeElevation;
    min = Math.min(min, relativeElevation);
    max = Math.max(max, relativeElevation);
  }
}

const rho = Math.hypot(centerX, centerY);
const colatitude = 2 * Math.atan(rho / (2 * 1_737_400));
const centerLatDeg = -90 + (colatitude * 180) / Math.PI;
const centerLonDeg = (Math.atan2(centerX, centerY) * 180) / Math.PI;
await writeFile(resolve(moon, "site04-dem.f32"), Buffer.from(terrain.buffer));
await writeFile(
  resolve(moon, "site04-dem.json"),
  `${JSON.stringify({
    format: "float32-le",
    width: size,
    height: size,
    stepM,
    extentM,
    centerX,
    centerY,
    centerLatDeg,
    centerLonDeg,
    centerElevationM,
    relativeElevationRangeM: [min, max],
    source: "Site04_final_adj_5mpp_surf.tif, supplied in pipeline/raw/EsqueletonPoint",
  }, null, 2)}\n`,
);

// Add a lower-density outer terrain ring from the same 5 m source. The full
// source grid covers the selected site out to at least 6 km in every direction;
// sampling at 50 m keeps the distant terrain affordable on mobile GPUs.
const outerExtentM = 12000;
const outerStepM = 50;
const outerSize = outerExtentM / outerStepM + 1;
const outerTerrain = new Float32Array(outerSize * outerSize);
for (let row = 0; row < outerSize; row += 1) {
  const projectedY = centerY + outerExtentM / 2 - row * outerStepM;
  const sourceRow = Math.round((yMax - projectedY) / stepM);
  for (let column = 0; column < outerSize; column += 1) {
    const projectedX = centerX - outerExtentM / 2 + column * outerStepM;
    const sourceColumn = Math.round((projectedX - xMin) / stepM);
    const sourceElevation = sourceHeights[sourceRow * sourceWidth + sourceColumn];
    outerTerrain[row * outerSize + column] = Number.isFinite(sourceElevation)
      ? sourceElevation - centerElevationM
      : 0;
  }
}
await writeFile(resolve(moon, "site04-dem-outer.f32"), Buffer.from(outerTerrain.buffer));
await writeFile(
  resolve(moon, "site04-dem-outer.json"),
  `${JSON.stringify({ format: "float32-le", width: outerSize, height: outerSize, stepM: outerStepM, extentM: outerExtentM, source: "Site04_final_adj_5mpp_surf.tif, sampled every 50 m" }, null, 2)}\n`,
);
console.log(`Prepared Site 04 ${size}x${size} DEM (${min.toFixed(1)}..${max.toFixed(1)} m), center ${centerLatDeg.toFixed(5)}, ${centerLonDeg.toFixed(5)}`);
