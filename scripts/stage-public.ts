// The two relays serve the same manifest. Never publish the rest of a local faces/ tree.
import assert from "node:assert/strict";
import {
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
import { join, resolve } from "node:path";
import { validatePack } from "../packages/renderer/src/pack-resolver.js";

const root = resolve(import.meta.dir, "..");
const source = join(root, "faces");
const packages = join(root, "packages");

function checkDirectory(path: string) {
	assert(lstatSync(path).isDirectory(), `Expected a directory, not a link: ${path}`);
}

export function readFaceFiles() {
	const files = new Map<string, Buffer>();
	function readJSON(file: string) {
		const path = join(source, file);
		assert(lstatSync(path).isFile(), `Expected a regular file: ${path}`);
		const bytes = readFileSync(path);
		const data = JSON.parse(bytes.toString());
		assert(data && typeof data === "object" && !Array.isArray(data), `Invalid object: ${path}`);
		files.set(file, bytes);
		return data;
	}

	checkDirectory(source);
	checkDirectory(join(source, "community"));
	const { official, community } = readJSON("index.json");
	const { packs } = readJSON("community/index.json");
	assert(Array.isArray(official) && Array.isArray(community), "Invalid faces/index.json");
	assert(Array.isArray(packs) && packs.length === community.length, "Community indexes disagree");
	const ids = new Set<string>();
	for (const [entries, prefix] of [
		[official, ""],
		[community, "community/"],
	] as const) {
		for (const [i, { id, file }] of entries.entries()) {
			assert(typeof id === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id), "Invalid pack id");
			assert(!ids.has(id), `Duplicate pack id: ${id}`);
			ids.add(id);
			assert.equal(file, `${prefix}${id}.face.json`, `Noncanonical path for ${id}`);
			if (prefix) {
				assert(
					packs[i]?.id === id && packs[i].file === `${id}.face.json`,
					`Community mismatch: ${id}`,
				);
			}
			const result = validatePack(readJSON(file));
			if (!result.ok) throw new Error(`${file}: ${result.errors.join("; ")}`);
		}
	}
	assert(files.has("default.face.json"), "Missing default face");

	return files;
}

if (import.meta.main) {
	const target = process.argv[2];
	assert(target === "server" || target === "server-edge", "Expected server or server-edge");
	const relay = join(packages, target);
	const output = join(relay, "public");
	const published = join(output, "faces");

	const files = readFaceFiles();
	checkDirectory(packages);
	checkDirectory(relay);
	mkdirSync(output, { recursive: true });
	checkDirectory(output);
	const existing = lstatSync(published, { throwIfNoEntry: false });
	assert(!existing || existing.isDirectory(), `Not a generated directory: ${published}`);

	// Old recursive builds may have mixed unrelated local files into public/faces.
	// Keep such trees out of both the public directory and version control.
	const extras =
		existing &&
		readdirSync(published, { recursive: true }).some(
			(file) => file !== "community" && !files.has(file),
		);
	const dist = join(relay, "dist");
	mkdirSync(dist, { recursive: true });
	checkDirectory(dist);
	const stage = mkdtempSync(join(dist, "stage-public-"));
	const next = join(stage, "faces");
	const previous = join(stage, "previous");
	try {
		mkdirSync(join(next, "community"), { recursive: true });
		for (const [file, bytes] of files) writeFileSync(join(next, file), bytes);
		// agent-face.js is the address to use; open-face.js keeps existing pages working.
		const bundles = ["agent-face.js", "open-face.js"];
		const pages = target === "server" ? [] : ["index.html", "dashboard.html", "_headers"];
		for (const file of bundles)
			copyFileSync(join(packages, "element/dist", file), join(stage, file));
		assert(
			readFileSync(join(stage, "agent-face.js")).equals(readFileSync(join(stage, "open-face.js"))),
			"Element scripts differ. Run bun run build:element before staging.",
		);
		for (const file of pages)
			copyFileSync(join(packages, "server/public", file), join(stage, file));
		for (const file of [...bundles, ...pages]) renameSync(join(stage, file), join(output, file));
		if (existing) renameSync(published, previous);
		try {
			renameSync(next, published);
		} catch (error) {
			if (existing) renameSync(previous, published);
			throw error;
		}
	} finally {
		if (existsSync(previous) && (extras || !existsSync(published))) {
			console.warn(`Previous faces saved: ${previous}`);
		} else {
			rmSync(stage, { recursive: true, force: true });
		}
	}
}
