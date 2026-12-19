import { afterEach, expect, test } from "bun:test";
import {
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../..");
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const root = mkdtempSync(join(tmpdir(), "agentface-build-"));
	roots.push(root);
	const faces = join(root, "faces");
	const server = join(root, "packages/server/public");
	const edge = join(root, "packages/server-edge/public");
	const bundle = join(root, "packages/element/dist");
	for (const dir of [
		server,
		bundle,
		join(root, "packages/server-edge"),
		join(faces, "community"),
		join(root, "scripts"),
	]) {
		mkdirSync(dir, { recursive: true });
	}
	copyFileSync(join(repo, "package.json"), join(root, "package.json"));
	for (const script of ["stage-public.ts", "build-element.ts"]) {
		copyFileSync(join(repo, "scripts", script), join(root, "scripts", script));
	}
	cpSync(join(repo, "packages/renderer/src"), join(root, "packages/renderer/src"), {
		recursive: true,
	});
	for (const file of ["_headers", "dashboard.html", "index.html"])
		writeFileSync(join(server, file), file);
	for (const file of ["agent-face.js", "open-face.js"]) writeFileSync(join(bundle, file), "bundle");
	const official = [{ id: "default", file: "default.face.json" }];
	const community = [{ id: "classic", file: "community/classic.face.json" }];
	for (const { file } of [...official, ...community]) {
		copyFileSync(join(repo, "faces", file), join(faces, file));
	}
	function indexes() {
		writeFileSync(join(faces, "index.json"), JSON.stringify({ official, community }));
		const packs = community.map(({ id }) => ({ id, file: `${id}.face.json` }));
		writeFileSync(join(faces, "community/index.json"), JSON.stringify({ packs }));
	}
	indexes();
	function build(target: string) {
		const result = Bun.spawnSync([process.execPath, "--no-env-file", "run", `build:${target}`], {
			cwd: root,
			env: { PATH: process.env.PATH },
		});
		if (result.exitCode !== 0) throw new Error(result.stderr.toString());
		return result.stderr.toString();
	}
	return { root, faces, server, edge, build, official, community, indexes };
}

for (const target of ["server", "edge"] as const) {
	test(`build:${target} refuses mismatched script aliases before replacing either`, () => {
		const f = fixture();
		f.build(target);
		writeFileSync(join(f.root, "packages/element/dist/agent-face.js"), "different");
		expect(() => f.build(target)).toThrow("Run bun run build:element");
		for (const file of ["agent-face.js", "open-face.js"]) {
			expect(readFileSync(join(f[target], file), "utf8")).toBe("bundle");
		}
	});

	test(`build:${target} stages only listed packs and indexes, including on rebuild`, () => {
		const f = fixture();
		const output = join(f[target], "faces");
		for (const file of ["notes.log", "draft.face.json", "community/unlisted.face.json"]) {
			writeFileSync(join(f.faces, file), "local");
		}
		const log = f.build(target);
		expect(log).not.toContain("Previous faces saved");
		// agent-face.js is the address to use; open-face.js stays for existing pages.
		for (const bundle of ["agent-face.js", "open-face.js"])
			expect(readFileSync(join(f[target], bundle), "utf8")).toBe("bundle");
		expect(readFileSync(join(f[target], "index.html"), "utf8")).toBe("index.html");
		const files = [
			"community",
			"community/classic.face.json",
			"community/index.json",
			"default.face.json",
			"index.json",
		];
		expect(readdirSync(output, { recursive: true }).sort()).toEqual(files);
		for (const file of files.slice(1)) {
			expect(readFileSync(join(output, file))).toEqual(readFileSync(join(f.faces, file)));
		}
		writeFileSync(join(f[target], "local.txt"), "keep");
		writeFileSync(join(output, "old.log"), "old");
		f.community.length = 0;
		f.indexes();
		const rebuilt = f.build(target);
		const backup = rebuilt.match(/Previous faces saved: (.+)/)?.[1];
		expect(backup).toBeDefined();
		expect(readFileSync(join(backup ?? "", "old.log"), "utf8")).toBe("old");
		expect(readdirSync(output, { recursive: true }).sort()).toEqual(
			files.filter((file) => !file.includes("classic")),
		);
		expect(readFileSync(join(f[target], "local.txt"), "utf8")).toBe("keep");
		expect(readFileSync(join(f.faces, "notes.log"), "utf8")).toBe("local");
		expect(existsSync(join(f.faces, "community/classic.face.json"))).toBe(true);
	});
}

test("package-local dev builds a viewer and default and named packs from scratch", () => {
	const { root, server, faces } = fixture();
	const element = join(root, "packages/element");
	rmSync(join(element, "dist"), { recursive: true });
	mkdirSync(join(element, "src"));
	const entry = join(element, "src/index.ts");
	const source = 'export const marker = "local-viewer", build = __AGENTFACE_BUNDLE_ID__;';
	writeFileSync(entry, source);

	// Exercise Bun's real script lifecycle, replacing only the long-running watcher.
	const pkg = JSON.parse(readFileSync(join(repo, "packages/server/package.json"), "utf8"));
	expect(pkg.scripts.dev).toContain("bun --watch src/index.ts");
	pkg.scripts.dev = pkg.scripts.dev.replace("bun --watch src/index.ts", "bun --version");
	const cwd = join(root, "packages/server");
	writeFileSync(join(cwd, "package.json"), JSON.stringify(pkg));
	const result = Bun.spawnSync([process.execPath, "--no-env-file", "run", "dev"], {
		cwd,
		env: { PATH: process.env.PATH },
	});
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	for (const name of ["open-face.js", "agent-face.js"]) {
		expect(readFileSync(join(server, name), "utf8")).toContain("local-viewer");
	}
	const bundleId = () => readFileSync(join(element, "dist/agent-face.js"), "utf8").match(/[a-f0-9]{16}/)?.[0];
	const first = bundleId();
	expect(first).toBeDefined();
	const rebuild = () => {
		const result = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/build-element.ts"], { cwd: root });
		expect(result.exitCode).toBe(0);
		return bundleId();
	};
	expect(rebuild()).toBe(first);
	writeFileSync(entry, source.replace("local-viewer", "second-viewer"));
	const second = rebuild();
	expect(second).toBeDefined();
	expect(second).not.toBe(first);
	for (const file of ["index.json", "default.face.json", "community/classic.face.json"]) {
		expect(readFileSync(join(server, "faces", file))).toEqual(readFileSync(join(faces, file)));
	}
});

test("invalid input cannot replace an existing release", () => {
	const f = fixture();
	f.build("server");
	const published = join(f.server, "faces/index.json");
	const previous = readFileSync(published);
	const original = f.official[0];
	f.official.length = 0;
	f.indexes();
	expect(() => f.build("server")).toThrow();
	f.official.push(original);
	const entry = f.community[0];
	for (const file of ["../package.json", "community/other.face.json", "/classic.face.json"]) {
		entry.file = file;
		f.indexes();
		expect(() => f.build("server")).toThrow();
	}
	entry.file = "community/classic.face.json";
	f.community.push(entry);
	f.indexes();
	expect(() => f.build("server")).toThrow();
	f.community.pop();
	f.indexes();
	writeFileSync(join(f.faces, "community/index.json"), '{"packs":[]}');
	expect(() => f.build("server")).toThrow();
	f.indexes();
	const pack = join(f.faces, entry.file);
	rmSync(pack);
	expect(() => f.build("server")).toThrow();
	writeFileSync(pack, "{");
	expect(() => f.build("server")).toThrow();
	writeFileSync(pack, "{}");
	expect(() => f.build("server")).toThrow();
	rmSync(pack);
	symlinkSync(join(f.faces, "default.face.json"), pack);
	expect(() => f.build("server")).toThrow();
	expect(readFileSync(published)).toEqual(previous);
	expect(existsSync(join(f.server, "faces", entry.file))).toBe(true);
});

test("cannot stage through linked source or output directories", () => {
	const f = fixture();
	const community = join(f.faces, "community");
	const elsewhere = join(f.root, "other");
	renameSync(community, elsewhere);
	symlinkSync(elsewhere, community, "dir");
	expect(() => f.build("server")).toThrow();
	rmSync(community);
	renameSync(elsewhere, community);
	symlinkSync(f.faces, join(f.server, "faces"), "dir");
	expect(() => f.build("server")).toThrow();
	symlinkSync(f.server, f.edge, "dir");
	expect(() => f.build("edge")).toThrow();
	expect(existsSync(join(community, "classic.face.json"))).toBe(true);
});
