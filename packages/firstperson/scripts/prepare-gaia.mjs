import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");
const inputPath = resolve(repoRoot, "pipeline/data/gaia/gaia-dr3-tiny-v1.bin");
const outputPath = resolve(scriptDir, "../src/data/gaia-visible-v1.json");
const headerBytes = 12;
const recordBytes = 28;
const limitingMagnitude = 6;

const input = await readFile(inputPath);
const magic = input.toString("ascii", 0, 4);
const version = input.readUInt32LE(4);
const count = input.readUInt32LE(8);

if (magic !== "LPST" || version !== 1) {
  throw new Error(`Unsupported Gaia catalog header: magic=${magic}, version=${version}`);
}
if (input.length !== headerBytes + count * recordBytes) {
  throw new Error(`Invalid Gaia catalog length: header declares ${count} records, file has ${input.length} bytes`);
}

const stars = [];
for (let offset = headerBytes; offset < input.length; offset += recordBytes) {
  const x = input.readFloatLE(offset);
  const y = input.readFloatLE(offset + 4);
  const z = input.readFloatLE(offset + 8);
  const magnitude = input.readFloatLE(offset + 12);
  if (!Number.isFinite(magnitude) || magnitude >= limitingMagnitude) continue;

  const distance = Math.hypot(x, y, z);
  if (!Number.isFinite(distance) || distance === 0) continue;

  const red = input[offset + 16];
  const green = input[offset + 17];
  const blue = input[offset + 18];
  const rgb = red * 65536 + green * 256 + blue;
  stars.push([
    Number((x / distance).toFixed(6)),
    Number((y / distance).toFixed(6)),
    Number((z / distance).toFixed(6)),
    Number(magnitude.toFixed(3)),
    rgb,
  ]);
}

const catalog = {
  source: "Gaia Sky gaia-dr3-tiny v3 / Gaia DR3 plus Hipparcos",
  sourceUrl: "https://gaiasky.space/resources/datasets/",
  epoch: 2016,
  limitingMagnitude,
  coordinateFrame: "right-handed equatorial; +X RA=0 Dec=0, +Y RA=90 Dec=0, +Z north celestial pole",
  recordLayout: ["directionX:f32", "directionY:f32", "directionZ:f32", "apparentMagnitude:f32", "rgb:u24"],
  count: stars.length,
  stars,
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(catalog)}\n`);
console.log(`Wrote ${stars.length.toLocaleString()} Gaia stars to ${outputPath}`);
