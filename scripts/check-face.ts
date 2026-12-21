/**
 * Check a character file and draw it in every state and emotion.
 *
 *   bun run check:face faces/community/owl.face.json
 *   bun run check:face my.face.json --out pictures
 *   bun run check:face --all --no-pictures
 *
 * Errors stop the face from loading. Warnings are settings the renderer would
 * quietly ignore. Pictures use the same drawing code as every other still.
 */

import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { EMOTIONS, STATES, validatePack } from "../packages/renderer/src/index.js";
import { checkSchema } from "./json-schema.js";

const root = resolve(import.meta.dir, "..");
const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: { all: { type: "boolean" }, out: { type: "string" }, "no-pictures": { type: "boolean" } },
});
const files = options.all
	? [...new Bun.Glob("faces/**/*.face.json").scanSync(root)].sort().map(file => join(root, file))
	: positionals.map(file => resolve(file));
if (!files.length) {
	console.error("Usage: bun run check:face <file.face.json ...> [--out folder] [--no-pictures], or --all");
	process.exit(2);
}

const schema = JSON.parse(readFileSync(join(root, "protocol/v1/face.schema.json"), "utf8"));
const drawable: { name: string; pack: unknown }[] = [];
let broken = 0;
let warned = 0;
for (const file of files) {
	const name = basename(file).replace(/(\.face)?\.json$/, "");
	let pack: unknown;
	try {
		pack = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		broken++;
		console.log(`${name}: can't be read. ${(error as Error).message}`);
		continue;
	}
	const checked = validatePack(pack);
	const errors = checked.ok ? [] : checked.errors;
	const warnings = checkSchema(schema, pack).filter(({ path }) => !errors.some(error => error.startsWith(`${path} `)));
	if (checked.ok) drawable.push({ name, pack });
	else broken++;
	if (warnings.length) warned++;
	console.log(`${name}: ${errors.length ? "does not load" : warnings.length ? "loads, with warnings" : "ok"}`);
	for (const error of errors) console.log(`  error    ${error}`);
	for (const { path, message } of warnings) console.log(`  warning  ${path || "the file"} ${message}`);
}
if (!options["no-pictures"] && drawable.length) {
	const { chromium } = await import("playwright");
	const build = await Bun.build({ entrypoints: [join(root, "packages/renderer/src/index.ts")], target: "browser", format: "esm" });
	if (!build.success) throw new Error(build.logs.join("\n"));
	const out = options.out ? resolve(options.out) : mkdtempSync(join(tmpdir(), "agentface-check-"));
	mkdirSync(out, { recursive: true });
	const used = new Set<string>();
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		await page.route("**/*", route => route.fulfill(route.request().url().endsWith("/renderer.js")
			? { contentType: "text/javascript", body: rendererSource }
			: { contentType: "text/html", body: "<!doctype html><title>Character check</title>" }));
		const rendererSource = await build.outputs[0].text();
		await page.goto("http://127.0.0.1/");
		for (const { name, pack } of drawable) {
			const { png, failed } = await page.evaluate(async ({ pack, name, states, emotions }) => {
				const { renderFaceStill } = await import("/renderer.js" as string);
				const [tile, small, label, head] = [120, 48, 96, 64];
				const sheet = document.createElement("canvas");
				sheet.width = label + states.length * tile;
				sheet.height = head + small + 16 + emotions.length * tile;
				const ctx = sheet.getContext("2d") as CanvasRenderingContext2D;
				ctx.fillStyle = "#fff";
				ctx.fillRect(0, 0, sheet.width, sheet.height);
				ctx.fillStyle = "#1c2430";
				ctx.font = "600 20px sans-serif";
				ctx.fillText(name, 12, 28);
				ctx.font = "12px sans-serif";
				const failed: string[] = [];
				const draw = (size: number, x: number, y: number, state: string, emotion: string) => {
					const still = document.createElement("canvas");
					still.width = still.height = size;
					try {
						renderFaceStill(still, pack, { state, emotion, amplitude: state === "speaking" ? 0.6 : 0 });
						ctx.drawImage(still, x, y);
					} catch (error) {
						failed.push(`${state} + ${emotion}: ${(error as Error).message}`);
					}
				};
				ctx.fillText("48 px", 12, head + small / 2 + 4);
				states.forEach((state, i) => {
					const x = label + i * tile;
					ctx.fillText(state, x + 6, head - 8);
					draw(small, x + (tile - small) / 2, head, state, "neutral");
					emotions.forEach((emotion, j) => draw(tile - 4, x + 2, head + small + 16 + j * tile + 2, state, emotion));
				});
				ctx.fillStyle = "#1c2430";
				emotions.forEach((emotion, j) => ctx.fillText(emotion, 12, head + small + 16 + (j + 0.5) * tile + 4));
				return { png: sheet.toDataURL("image/png").split(",")[1], failed };
			}, { pack, name, states: [...STATES], emotions: [...EMOTIONS] });
			// Two folders can hold files with the same name.
			let file = name;
			for (let copy = 2; used.has(file); copy++) file = `${name}-${copy}`;
			used.add(file);
			const path = join(out, `${file}.png`);
			await Bun.write(path, Buffer.from(png, "base64"));
			console.log(`${name}: drawn at ${path}`);
			if (failed.length) {
				broken++;
				console.log(`  error    ${failed.length} poses could not be drawn. First: ${failed[0]}`);
			}
		}
	} finally {
		await browser.close();
	}
}
console.log(`${files.length} checked, ${broken} broken, ${warned} with warnings`);
process.exit(broken ? 1 : 0);
