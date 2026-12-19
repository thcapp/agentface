// Only these outputs are distribution candidates. Workspace manifests and dist/ are never packed.
import assert from "node:assert/strict";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { buildPlugin } from "./build-plugin.js";
import { readFaceFiles } from "./stage-public.js";

const root = resolve(import.meta.dir, "..");
const dist = join(root, "dist");
const release = join(dist, "release");
const marker = ".agentface-release";
const source = (name: string) => join(root, "packages", name);
const manifest = (name: string) =>
	JSON.parse(readFileSync(join(source(name), "package.json"), "utf8"));
const relayModules = ["state", "appearance", "audio", "gateway", "rate-limit", "sharing"];
const libraries = ["client", "filter", "renderer", "element", "plugin"];
const packages = [...libraries, "server", "mcp"];
const { repository } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const usage: Record<string, string> = {
	client:
		'Use `import { AgentFaceClient } from "@agentface/client"` and call `new AgentFaceClient("http://127.0.0.1:9999").setState({state:"thinking"})` with a running relay.',
	filter:
		'Use `import { createFilter } from "@agentface/filter"` to create a local filtering pipeline.',
	renderer:
		'Use `import { FaceRenderer } from "@agentface/renderer"` with a canvas. Pack utilities are also available from `@agentface/renderer/pack-resolver`.',
	element:
		'Serve `agent-face.js` and its sibling `faces/` together (`open-face.js` is the same file under its original name). Load the script as a browser module, then use `<agent-face face="classic"></agent-face>`. If bundling, copy `faces/` next to the resulting browser script.',
	plugin:
		"The installed directory is a self-contained OpenClaw plugin (ID `openface`). Validate that directory with OpenClaw before enabling it. The filter is already included.",
	mcp: "Use the installed `agentface-mcp` executable as a Node.js stdio MCP server. It connects to a running Agentface relay at `http://127.0.0.1:9999` by default; override with `FACE_URL`.",
	server:
		"Run the installed `agentface` command with Bun on PATH. Open `http://127.0.0.1:9999/?face=classic`. This is a Bun relay, not a Node.js server. Keep the included public assets next to bin/.",
};
const entry = (name: string) => join(source(name), "src/index.ts");
const exported = (module: string, js = module) => ({
	types: `./${module}.d.ts`,
	import: `./${js}.js`,
});

function put(path: string, bytes: string | Uint8Array) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, bytes);
}

// Emit the reachable JS and declaration graph without reading project references or
// incremental state. Source typechecks are separate; QA checks the installed declarations.
function emit(temp: string) {
	const result = Bun.spawnSync(
		[
			process.execPath,
			join(root, "node_modules/typescript/bin/tsc"),
			"--declaration",
			"--noCheck",
			"--strict",
			"--target",
			"es2022",
			"--module",
			"esnext",
			"--moduleResolution",
			"bundler",
			"--resolveJsonModule",
			"--rootDir",
			"packages",
			"--outDir",
			temp,
			...libraries.map(entry),
			...relayModules.map((name) => join(source("server"), "src", `${name}.ts`)),
		],
		{ cwd: root },
	);
	assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr.toString());
}

async function bundle(pkg: string, target: "browser" | "node" | "bun") {
	const build = await Bun.build({
		entrypoints: [entry(pkg)],
		target,
		format: "esm",
		minify: target === "browser",
		metafile: true,
		throw: true,
	});
	assert.equal(build.outputs.length, 1);
	return { js: await build.outputs[0].text(), inputs: Object.keys(build.metafile.inputs) };
}

// The MCP executable includes its SDK and validators. Keep their notices with the bytes.
function notices(inputs: string[]) {
	const dependencies = new Map<string, string>();
	for (const input of inputs) {
		const dir = input.replaceAll("\\", "/").match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
		if (!dir) continue;
		const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		const id = `${name}@${version}`;
		if (dependencies.has(id)) continue;
		const files = readdirSync(dir)
			.filter((file) => /^(license|notice|copying)(\.|$)/i.test(file))
			.sort();
		assert(files.length, `Missing third-party license: ${id}`);
		dependencies.set(id, files.map((file) => readFileSync(join(dir, file), "utf8")).join("\n"));
	}
	assert(dependencies.size, "Missing MCP dependency metadata");
	return [...dependencies.keys()]
		.sort()
		.map((id) => `${id}\n${dependencies.get(id)}\n`)
		.join("\n");
}

mkdirSync(dist, { recursive: true });
assert(lstatSync(dist).isDirectory(), "Refusing linked dist");
if (existsSync(release)) {
	assert(
		lstatSync(release).isDirectory() && existsSync(join(release, marker)),
		"Unmanaged dist/release",
	);
}
const stage = mkdtempSync(join(dist, ".release-"));
const out = (name: string) => join(stage, "packages", name);
try {
	const temp = join(stage, "compiler");
	emit(temp);
	const faces = readFaceFiles();
	const element = await bundle("element", "browser");
	for (const pkg of packages) {
		const dir = out(pkg);
		mkdirSync(dir, { recursive: true });
		const { name, version, description, license } = manifest(pkg);
		const metadata: Record<string, unknown> = {
			name,
			version,
			description,
			license,
			type: "module",
			repository: { ...repository, directory: `packages/${pkg}` },
		};
		put(join(dir, "README.md"), `# ${name}\n\n${description}\n\n${usage[pkg]}\n`);
		copyFileSync(join(root, "LICENSE"), join(dir, "LICENSE"));

		if (pkg !== "mcp") {
			const compiled = join(temp, pkg, "src");
			for (const file of readdirSync(compiled, { recursive: true })) {
				if (
					!file.endsWith(".d.ts") &&
					(!file.endsWith(".js") || pkg === "element" || pkg === "plugin")
				)
					continue;
				let text = readFileSync(join(compiled, file), "utf8");
				if (pkg === "element") {
					// Its browser bundle is standalone; keep the declaration graph local too.
					const renderer = relative(dirname(file), "renderer/index.js").replaceAll("\\", "/");
					text = text.replaceAll('"@agentface/renderer"', `"./${renderer}"`);
				}
				put(join(dir, file), text);
			}
		}
		if (libraries.includes(pkg)) {
			const main = exported("index", pkg === "element" ? "agent-face" : "index");
			const exports = {
				".": main,
				// Both package specifiers share a module. Direct static embeds still need both files.
				...(pkg === "element" && { "./agent-face.js": main, "./open-face.js": main }),
				...(pkg === "renderer" && { "./pack-resolver": exported("pack-resolver") }),
			};
			Object.assign(metadata, { main: main.import, types: main.types, exports });
		}
		if (pkg === "plugin") Object.assign(metadata, await buildPlugin(dir));
		if (pkg === "element" || pkg === "server") {
			const assets = pkg === "element" ? dir : join(dir, "public");
			for (const script of ["agent-face.js", "open-face.js"]) put(join(assets, script), element.js);
			for (const [file, bytes] of faces) put(join(assets, "faces", file), bytes);
			if (pkg === "element") {
				const types = join(temp, "renderer/src");
				for (const file of readdirSync(types, { recursive: true })) {
					if (file.endsWith(".d.ts"))
						put(join(dir, "renderer", file), readFileSync(join(types, file)));
				}
			} else {
				for (const file of ["index.html", "dashboard.html", "_headers"]) {
					copyFileSync(join(source(pkg), "public", file), join(assets, file));
				}
				metadata.exports = Object.fromEntries(
					relayModules.map((key) => [`./${key}`, exported(key)]),
				);
			}
		}
		if (pkg === "mcp" || pkg === "server") {
			const mcp = pkg === "mcp";
			const command = mcp ? "agentface-mcp" : "agentface";
			const runtime = mcp ? "node" : "bun";
			const { js, inputs } = await bundle(pkg, runtime);
			const bin = `bin/${command}.js`;
			put(join(dir, bin), `#!/usr/bin/env ${runtime}\n${js.replace(/^#!.*\n/, "")}`);
			chmodSync(join(dir, bin), 0o755);
			metadata.bin = { [command]: bin };
			if (mcp) put(join(dir, "THIRD_PARTY_NOTICES.txt"), notices(inputs));
		}
		metadata.files = readdirSync(dir, { recursive: true })
			.filter((file) => lstatSync(join(dir, file)).isFile())
			.sort();
		put(join(dir, "package.json"), `${JSON.stringify(metadata, null, 2)}\n`);
	}
	rmSync(temp, { recursive: true });
	put(join(stage, marker), "Generated by bun run build:release\n");
	rmSync(release, { recursive: true, force: true });
	renameSync(stage, release);
	console.log(`Built ${packages.length} release candidates in dist/release/packages`);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
