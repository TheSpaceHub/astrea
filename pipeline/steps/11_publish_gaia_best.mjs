/** Copy the prepared Gaia DR3 best LPST catalog into the browser's static assets. */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir } from "node:fs/promises";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = resolve(root, "pipeline/out/gaia");
const output = resolve(root, "apps/web/public/gaia");
await mkdir(output, { recursive: true });
await copyFile(resolve(source, "gaia-dr3-best-v1.bin"), resolve(output, "gaia-dr3-best-v1.bin"));
await copyFile(resolve(source, "gaia-dr3-best-v1.json"), resolve(output, "gaia-dr3-best-v1.json"));
console.log(`Published Gaia DR3 best to ${output}`);
