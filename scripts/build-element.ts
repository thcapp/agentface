import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const element = resolve(import.meta.dir, "../packages/element");
const marker = "AGENTFACE_BUILD_PLACEHOLDER";

// Hash the emitted code with the same placeholder in every checkout. No git
// metadata, timestamps or absolute paths are needed in Docker or a source archive.
export async function buildElement(): Promise<string> {
	const build = await Bun.build({
		entrypoints: [join(element, "src/index.ts")],
		target: "browser",
		format: "esm",
		minify: true,
		define: { __AGENTFACE_BUNDLE_ID__: JSON.stringify(marker) },
		throw: true,
	});
	assert.equal(build.outputs.length, 1);
	const code = await build.outputs[0].text();
	assert(code.includes(marker), "Missing element build identifier");
	const id = createHash("sha256").update(code).digest("hex").slice(0, 16);
	return code.replaceAll(marker, id);
}

if (import.meta.main) {
	const js = await buildElement();
	const dir = join(element, "dist");
	mkdirSync(dir, { recursive: true });
	for (const file of ["agent-face.js", "open-face.js"]) writeFileSync(join(dir, file), js);
}
