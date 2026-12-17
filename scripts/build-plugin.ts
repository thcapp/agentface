// Build a self-contained OpenClaw plugin folder. Copying packages/plugin by itself
// cannot work outside this repository, because it imports @agentface/filter.
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../packages/plugin/", import.meta.url));
const out = join(source, "dist");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const build = await Bun.build({ entrypoints: [join(source, "src/index.ts")], outdir: out, target: "node", format: "esm" });
if (!build.success) throw new Error(build.logs.map(String).join("\n"));

const { name, version, description, license } = await Bun.file(join(source, "package.json")).json();
await writeFile(join(out, "package.json"), `${JSON.stringify({
	name, version, description, license, type: "module", main: "index.js",
	openclaw: { extensions: ["./index.js"] },
}, null, 2)}\n`);
await copyFile(join(source, "openclaw.plugin.json"), join(out, "openclaw.plugin.json"));
await copyFile(join(source, "README.md"), join(out, "README.md"));
console.log(`Plugin ready in ${out}`);
