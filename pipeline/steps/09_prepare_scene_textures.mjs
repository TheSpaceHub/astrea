/** Convert NASA Moon Kit source TIFFs to browser-sized textures for the scene. */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../..");
const sourceDir = resolve(repoRoot, "pipeline/raw/moon-kit");
const outputDir = resolve(repoRoot, "apps/web/public/textures");

await sharp(resolve(sourceDir, "moon-color-4k.tif"))
  .webp({ quality: 92, effort: 6 })
  .toFile(resolve(outputDir, "moon-color-4k.webp"));

await sharp(resolve(sourceDir, "moon-elevation-16.tif"))
  .toColourspace("b-w")
  .png({ compressionLevel: 9 })
  .toFile(resolve(outputDir, "moon-elevation-16.png"));

console.log(`Prepared lunar textures in ${outputDir}`);
