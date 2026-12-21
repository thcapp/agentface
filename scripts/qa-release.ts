// Deliberately install archives, not directories: Node treats TS under node_modules differently.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const root = resolve(import.meta.dir, "..");
const release = join(root, "dist/release");
const names = ["client", "element", "filter", "mcp", "plugin", "renderer", "server"];
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const license = readFileSync(join(root, "LICENSE"), "utf8");
for (const dir of readdirSync(join(root, "packages"))) {
	assert.equal(
		json(join(root, "packages", dir, "package.json")).private,
		true,
		`Public workspace: ${dir}`,
	);
}
assert.deepEqual(readdirSync(join(release, "packages")).sort(), names);

const temp = mkdtempSync(join(tmpdir(), "agentface-release-"));
assert(!temp.startsWith(`${root}/`), "Release consumers must live outside the checkout");
function run(cwd: string, cmd: string[], input?: string) {
	const result = Bun.spawnSync(cmd, {
		cwd,
		stdin: input ? Buffer.from(input) : "ignore",
		env: {
			PATH: process.env.PATH,
			HOME: temp,
			npm_config_offline: "true",
			npm_config_audit: "false",
			npm_config_fund: "false",
			npm_config_update_notifier: "false",
			BUN_INSTALL_CACHE_DIR: join(temp, "cache"),
		},
	});
	assert.equal(result.exitCode, 0, `${cmd.join(" ")}\n${result.stderr}\n${result.stdout}`);
	return result.stdout.toString();
}

const probes: Record<string, string> = {
	client: `
import { AgentFaceClient, OpenFaceClient, type AppearanceTransition } from "@agentface/client";
const choice: AppearanceTransition = { style: "blend" };
const motion: Parameters<AgentFaceClient["holdFace"]>[2] = choice;
new AgentFaceClient("http://127.0.0.1");
new OpenFaceClient("http://127.0.0.1");
`,
	filter: `
import { createFilter } from "@agentface/filter";
createFilter();
`,
	renderer: `
import { FaceRenderer, STATES, type AppearanceTransition } from "@agentface/renderer";
const choice: AppearanceTransition = { style: "trace" };
const motion: Parameters<FaceRenderer["loadFace"]>[1] = choice;
import { parsePackRef } from "@agentface/renderer/pack-resolver";
if (!FaceRenderer || !STATES.length || !parsePackRef("classic")) throw Error("Renderer exports");
`,
	element: `
import type { AgentFaceElement, OpenFaceElement, AppearanceTransition } from "@agentface/element";
const choice: AppearanceTransition = { style: "cut" };
const motion: Parameters<AgentFaceElement["loadFaceDefinition"]>[1] = choice;
import type { AgentFaceElement as Named } from "@agentface/element/agent-face.js";
import type { OpenFaceElement as Legacy } from "@agentface/element/open-face.js";
const state: AgentFaceElement["state"] = "thinking";
const original: OpenFaceElement["state"] = state;
const named: Named["state"] = state;
const legacy: Legacy["state"] = original;
for (const path of ["agent-face.js", "open-face.js"]) {
  if (import.meta.resolve("@agentface/element/" + path) !== import.meta.resolve("@agentface/element")) {
    throw Error("Element aliases must share one registration: " + path);
  }
}
`,
	server: `
import { createDefaultState } from "@agentface/server/state";
import "@agentface/server/appearance";
import "@agentface/server/audio";
import "@agentface/server/gateway";
import "@agentface/server/rate-limit";
import "@agentface/server/sharing";
createDefaultState();
`,
	plugin: `
import plugin from "@agentface/plugin";
const hooks: string[] = [];
plugin.register({ pluginConfig: {}, on: (name: string) => hooks.push(name) });
if (plugin.id !== "openface" || !hooks.includes("before_agent_run") || !hooks.includes("agent_end"))
  throw Error("Plugin hooks");
`,
};

const installed = (cwd: string, pkg: string) => join(cwd, pkg, "node_modules/@agentface", pkg);

// Run the installed Bun executable in-process, never the checkout's server or a user's settings.
async function viewer(cwd: string) {
	for (const key of Object.keys(process.env)) {
		if (key.startsWith("FACE_") || key.startsWith("OPENCLAW_")) delete process.env[key];
	}
	Object.assign(process.env, {
		FACE_HOST: "127.0.0.1",
		FACE_PORT: "0",
		FACE_SETTINGS_DB: ":memory:",
		FACE_IDLE_TIMEOUT: "2000",
	});
	const relay = installed(cwd, "server");
	const bin = json(join(relay, "package.json")).bin.agentface;
	const { server } = await import(join(relay, bin));
	const base = `http://127.0.0.1:${server.port}`;
	const element = installed(cwd, "element");
	const metadata = json(join(element, "package.json"));
	assert.deepEqual(readFileSync(join(element, "agent-face.js")), readFileSync(join(element, "open-face.js")));
	const requests = new Set<string>();
	const assets = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			const path = new URL(req.url).pathname;
			if (path === "/")
				return new Response(
					`<!doctype html><script type="module" src="/pkg/${metadata.main.slice(2)}"></script><agent-face face="classic"></agent-face>`,
					{
						headers: { "content-type": "text/html" },
					},
				);
			const file = path.slice("/pkg/".length);
			if (!path.startsWith("/pkg/") || !metadata.files.includes(file))
				return new Response(null, { status: 404 });
			requests.add(file);
			return new Response(Bun.file(join(element, file)));
		},
	});
	const url = `http://127.0.0.1:${assets.port}`;
	try {
		const browser = await chromium.launch();
		try {
			const tab = await browser.newPage();
			const errors: string[] = [];
			tab.on("pageerror", (error) => errors.push(error.message));
			await tab.route("**/*", (route) =>
				[base, url].includes(new URL(route.request().url()).origin)
					? route.continue()
					: route.abort(),
			);
			tab.setDefaultTimeout(6000);
			await tab.goto(url);
			await tab.locator('agent-face[loaded-face="classic"]').waitFor({ state: "attached" });
			const ids = await tab.evaluate(() => [
				Reflect.get(window, "__AGENT_FACE_BUILD__"), Reflect.get(window, "__OPEN_FACE_BUILD__"),
			]);
			assert.match(ids[0], /^[a-f0-9]{16}$/);
			assert.equal(ids[1], ids[0]);
			assert(requests.has("faces/index.json") && requests.has("faces/community/classic.face.json"));
			await tab.goto(`${base}/?face=classic`);
			await tab.waitForFunction(
				() =>
					document.querySelector<HTMLElement & { connected: boolean }>(
						'agent-face[loaded-face="classic"]',
					)?.connected,
			);
			const { AgentFaceClient } = await import(join(installed(cwd, "client"), "index.js"));
			const client = new AgentFaceClient(base);
			await client.setState({ state: "thinking", emotion: "happy" });
			await tab.waitForFunction(
				() =>
					document.querySelector<HTMLElement & { state: string }>("agent-face")?.state ===
					"thinking",
			);
			await client.holdFace("owl", 1, { style: "blend", ms: 350 });
			await tab.waitForSelector('agent-face[loaded-face="owl"]', { state: "attached" });
			await tab.waitForSelector('agent-face[loaded-face="classic"]', { state: "attached" });
			assert.equal(await tab.locator("agent-face").evaluate(el => Reflect.get(el, "state")), "thinking");
			assert.deepEqual(errors, []);
		} finally {
			await browser.close();
		}
	} finally {
		assets.stop(true);
		server.stop(true);
	}
}

const tools = ["npm", "bun"];
function pack() {
	const hashes: string[] = [];
	for (const tool of tools) {
		const out = join(release, tool);
		mkdirSync(out, { recursive: true });
		for (const name of names) {
			const folder = join(release, "packages", name);
			const pkg = json(join(folder, "package.json"));
			assert.equal(pkg.name, `@agentface/${name}`);
			assert(!pkg.private && !JSON.stringify(pkg).includes("workspace:"));
			run(
				folder,
				tool === "npm"
					? [
							"npm",
							"pack",
							"--workspaces=false",
							"--offline",
							"--ignore-scripts",
							"--pack-destination",
							out,
						]
					: ["bun", "pm", "pack", "--ignore-scripts", "--destination", out],
			);
			const file = `${tool}/agentface-${name}-${pkg.version}.tgz`;
			const hash = createHash("sha256")
				.update(readFileSync(join(release, file)))
				.digest("hex");
			hashes.push(`${hash}  ${file}`);
		}
	}
	return hashes;
}

try {
	const first = pack();
	run(root, [process.execPath, "--no-env-file", "scripts/build-release.ts"]);
	assert.deepEqual(pack(), first, "Rebuilding changed release tarballs");
	writeFileSync(join(release, "SHA256SUMS"), `${first.join("\n")}\n`);
	console.log("PASS byte-identical release rebuild for both packers");
	for (const tool of tools) {
		const cwd = join(temp, tool);
		for (const name of names) {
			const folder = join(release, "packages", name);
			const pkg = json(join(folder, "package.json"));
			const archive = join(release, tool, `agentface-${name}-${pkg.version}.tgz`);
			const consumer = join(cwd, name);
			mkdirSync(consumer, { recursive: true });
			writeFileSync(join(consumer, "package.json"), '{"private":true,"type":"module"}');
			run(consumer, [
				tool,
				"install",
				"--ignore-scripts",
				"--offline",
				"--registry=http://127.0.0.1:1",
				archive,
			]);
			const dir = installed(cwd, name);
			assert.equal(readFileSync(join(dir, "LICENSE"), "utf8"), license);
			const files = readdirSync(dir, { recursive: true }).filter((f) =>
				statSync(join(dir, f)).isFile(),
			);
			assert.deepEqual(files.sort(), [...pkg.files, "package.json"].sort());
			assert(!files.some((file) => /\.(?:map|tsbuildinfo|tgz)$|(?<!\.d)\.ts$/.test(file)));
			if (name === "mcp" || name === "server") {
				const command = name === "mcp" ? "agentface-mcp" : "agentface";
				const executable = join(consumer, "node_modules/.bin", command);
				assert(statSync(executable).mode & 0o111);
				assert.equal(
					readFileSync(executable, "utf8").split("\n")[0],
					`#!/usr/bin/env ${name === "mcp" ? "node" : "bun"}`,
				);
			}
			if (name === "mcp") {
				const notices = readFileSync(join(dir, "THIRD_PARTY_NOTICES.txt"), "utf8");
				assert(notices.includes("@modelcontextprotocol/sdk@") && notices.includes("zod@"));
			}
			if (name === "plugin") {
				assert.deepEqual(json(join(dir, "package.json")).openclaw.extensions, ["./index.js"]);
				assert.equal(json(join(dir, "openclaw.plugin.json")).id, "openface");
			}
			if (probes[name]) writeFileSync(join(consumer, "consumer.ts"), probes[name]);
		}
		const consumers = Object.keys(probes).map((name) => join(name, "consumer"));
		run(cwd, [
			"node",
			join(root, "node_modules/typescript/bin/tsc"),
			"--strict",
			"--module",
			"nodenext",
			"--target",
			"es2022",
			...consumers.map((file) => `${file}.ts`),
		]);
		for (const file of consumers) {
			run(cwd, ["node", `${file}.js`]);
			run(cwd, ["bun", "--no-install", `${file}.js`]);
		}
		const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
		const reply = JSON.parse(
			run(join(cwd, "mcp"), ["npx", "--offline", "--no-install", "agentface-mcp"], `${request}\n`),
		);
		assert(reply.result.tools.some((t: { name: string }) => t.name === "set_face_state"));
		await viewer(cwd);
		console.log(
			`PASS ${tool}: strict types, Node/Bun imports, plugin, MCP stdio, Face embed, Bun relay update and timed character return`,
		);
	}
} finally {
	rmSync(temp, { recursive: true, force: true });
}
