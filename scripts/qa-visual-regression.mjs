// Visual and frame-cost regression check for every bundled character and outfit.
//
//   bun scripts/qa-visual-regression.mjs             compare against references
//   bun scripts/qa-visual-regression.mjs --update    re-record references and budgets
//
// Options: --refs <dir>  reference directory   --out <dir>  report directory
//          --only <id,id>  limit to some characters
//
// Rendering is deterministic: the clock, animation frames and Math.random are
// replaced. Draw-call and gradient counts are therefore exact and machine
// independent; milliseconds are not, so they only have a generous ceiling.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { OUTFITS, dressFace } from "../packages/renderer/src/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const option = (name) => {
	const index = args.indexOf(name);
	if (index < 0) return undefined;
	const value = args[index + 1];
	if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
	return value;
};
const update = args.includes("--update");
const refs = resolve(option("--refs") ?? join(root, "packages/renderer/test/visual/references"));
const only = option("--only")?.split(",");
if (update && only) throw new Error("--update records the full set; do not combine it with --only");

const SIZE = 256;
const CHANNEL_TOLERANCE = 24; // absorbs antialiasing noise, per 0-255 channel
const MAX_CHANGED_RATIO = 0.002; // share of a pose's pixels allowed beyond tolerance
const MAX_FRAME_MS = 8; // half a 60fps frame, at 800x800
const POSES = [
	{ id: "idle", update: { state: "idle", emotion: "neutral" } },
	{ id: "speaking", update: { state: "speaking", emotion: "happy", amplitude: 0.65 } },
	{ id: "listening", update: { state: "listening", emotion: "neutral", lookAt: { x: 0.8, y: -0.6 } } },
	{ id: "thinking", update: { state: "thinking", emotion: "determined" } },
	{ id: "alert", update: { state: "alert", emotion: "surprised" } },
	{ id: "sleeping", update: { state: "sleeping", emotion: "neutral" } },
];

const out = resolve(option("--out") ?? (await mkdtemp(join(tmpdir(), "agentface-visual-"))));
await mkdir(out, { recursive: true });

// Always build current sources; never test a stale bundle.
const build = await Bun.build({
	entrypoints: [join(root, "packages/renderer/src/index.ts")],
	outdir: join(out, "bundle"),
	target: "browser",
});
if (!build.success) throw new Error(build.logs.map(String).join("\n"));

const manifest = JSON.parse(await readFile(join(root, "faces/index.json"), "utf8"));
let packs = [];
for (const item of [...manifest.official, ...manifest.community]) {
	packs.push({ id: item.id, definition: JSON.parse(await readFile(join(root, "faces", item.file), "utf8")) });
}
// Every outfit on three different builds: no head, a screen head and an organic head.
for (const wearer of ["default", "robot", "axolotl"]) {
	const base = packs.find((pack) => pack.id === wearer);
	if (!base) throw new Error(`Outfit wearer "${wearer}" is not in the manifest`);
	for (const { id } of OUTFITS) packs.push({ id: `${wearer}--${id}`, definition: dressFace(base.definition, id) });
}
if (only) {
	const missing = only.filter((id) => !packs.some((pack) => pack.id === id));
	if (missing.length) throw new Error(`Unknown character: ${missing.join(", ")}`);
	packs = packs.filter((pack) => only.includes(pack.id));
}

const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		if (new URL(request.url).pathname === "/renderer.js") return new Response(Bun.file(build.outputs[0].path));
		return new Response("<!doctype html><title>Agentface visual QA</title>", { headers: { "Content-Type": "text/html" } });
	},
});

const failures = [];
const budgets = {};
let browser;
try {
	const budgetPath = join(refs, "budgets.json");
	const expected = !update && existsSync(budgetPath) ? JSON.parse(await readFile(budgetPath, "utf8")) : {};
	if (!update && !existsSync(budgetPath)) throw new Error(`No references in ${refs}. Record them with --update.`);

	browser = await chromium.launch({ headless: true });
	const page = await browser.newPage({ viewport: { width: 800, height: 800 }, deviceScaleFactor: 1 });
	page.on("pageerror", (error) => failures.push(`browser error: ${error.message}`));
	await page.goto(`http://127.0.0.1:${server.port}`);
	await page.evaluate(async () => {
		const { FaceRenderer } = await import("/renderer.js");
		const realNow = performance.now.bind(performance);
		let now = 0;
		let seed = 17;
		let pending = null;
		performance.now = () => now;
		Math.random = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 4294967296;
		};
		window.requestAnimationFrame = (callback) => {
			pending = callback;
			return 1;
		};
		window.cancelAnimationFrame = () => {
			pending = null;
		};
		const advance = (frames) => {
			for (let i = 0; i < frames; i++) {
				now += 1000 / 60;
				const callback = pending;
				pending = null;
				callback?.(now);
			}
		};
		const start = (definition, size) => {
			now = 0;
			seed = 17;
			const canvas = document.createElement("canvas");
			const renderer = new FaceRenderer({ canvas });
			renderer.resize(size, size);
			renderer.loadFace(structuredClone(definition));
			renderer.start();
			return { canvas, renderer };
		};

		// Each pose starts from a fresh renderer, so one pose cannot affect the next.
		window.renderSheet = (definition, poses, size) => {
			const sheet = document.createElement("canvas");
			sheet.width = size * poses.length;
			sheet.height = size;
			const context = sheet.getContext("2d");
			poses.forEach((pose, index) => {
				const { canvas, renderer } = start(definition, size);
				renderer.setState(pose.update);
				advance(150);
				renderer.stop();
				context.drawImage(canvas, index * size, 0);
			});
			window.sheet = sheet;
			return sheet.toDataURL("image/png");
		};

		window.compareSheet = async (reference, poses, size, tolerance) => {
			const image = new Image();
			image.src = reference;
			await image.decode();
			const { width, height } = window.sheet;
			if (image.width !== width || image.height !== height) return { sizeMismatch: true };
			const canvas = document.createElement("canvas");
			canvas.width = width;
			canvas.height = height;
			const context = canvas.getContext("2d");
			context.drawImage(image, 0, 0);
			const before = context.getImageData(0, 0, width, height);
			const after = window.sheet.getContext("2d").getImageData(0, 0, width, height);
			const changed = poses.map(() => 0);
			for (let i = 0; i < after.data.length; i += 4) {
				let different = false;
				for (let c = 0; c < 4; c++) {
					if (Math.abs(before.data[i + c] - after.data[i + c]) > tolerance) different = true;
				}
				if (different) changed[Math.floor(((i / 4) % width) / size)]++;
				const grey = (after.data[i] + after.data[i + 1] + after.data[i + 2]) / 6 + 110;
				before.data.set(different ? [230, 0, 60, 255] : [grey, grey, grey, 255], i);
			}
			context.putImageData(before, 0, 0);
			return { ratios: changed.map((count) => count / (size * size)), diff: canvas.toDataURL("image/png") };
		};

		window.measureFrame = (definition, pose) => {
			const { canvas, renderer } = start(definition, 800);
			renderer.setState(pose.update);
			advance(60);
			const prototype = CanvasRenderingContext2D.prototype;
			const originals = {};
			const counts = { draws: 0, gradients: 0 };
			const count = (methods, key) => {
				for (const method of methods) {
					const original = prototype[method];
					originals[method] = original;
					prototype[method] = function (...parameters) {
						counts[key]++;
						return original.apply(this, parameters);
					};
				}
			};
			count(["fill", "stroke", "fillRect", "strokeRect", "drawImage", "fillText"], "draws");
			count(["createLinearGradient", "createRadialGradient", "createConicGradient"], "gradients");
			advance(1);
			Object.assign(prototype, originals);
			const context = canvas.getContext("2d");
			const begin = realNow();
			advance(120);
			context.getImageData(0, 0, 1, 1); // force queued drawing to finish
			const ms = (realNow() - begin) / 120;
			renderer.stop();
			return { ...counts, ms };
		};
	});

	if (update) await mkdir(refs, { recursive: true });
	const png = (dataUrl) => Buffer.from(dataUrl.split(",")[1], "base64");
	const speaking = POSES.find((pose) => pose.id === "speaking");
	for (const pack of packs) {
		const sheet = await page.evaluate(([d, p, s]) => window.renderSheet(d, p, s), [pack.definition, POSES, SIZE]);
		const cost = await page.evaluate(([d, p]) => window.measureFrame(d, p), [pack.definition, speaking]);
		budgets[pack.id] = { draws: cost.draws, gradients: cost.gradients };
		console.log(`${pack.id.padEnd(18)} ${String(cost.draws).padStart(3)} draws ${cost.gradients} gradients ${cost.ms.toFixed(2)} ms`);
		if (cost.ms > MAX_FRAME_MS) failures.push(`${pack.id}: ${cost.ms.toFixed(2)} ms per frame exceeds ${MAX_FRAME_MS} ms`);

		const path = join(refs, `${pack.id}.png`);
		if (update) {
			await writeFile(path, png(sheet));
			continue;
		}
		const budget = expected[pack.id];
		if (!budget || !existsSync(path)) {
			failures.push(`${pack.id}: no reference recorded`);
			continue;
		}
		for (const key of ["draws", "gradients"]) {
			if (cost[key] > budget[key]) failures.push(`${pack.id}: ${key} per frame rose from ${budget[key]} to ${cost[key]}`);
		}
		const reference = `data:image/png;base64,${(await readFile(path)).toString("base64")}`;
		const result = await page.evaluate(([r, p, s, t]) => window.compareSheet(r, p, s, t), [reference, POSES, SIZE, CHANNEL_TOLERANCE]);
		if (result.sizeMismatch) {
			failures.push(`${pack.id}: reference has different dimensions`);
			continue;
		}
		const broken = POSES.filter((_, index) => result.ratios[index] > MAX_CHANGED_RATIO);
		if (!broken.length) continue;
		await writeFile(join(out, `${pack.id}.actual.png`), png(sheet));
		await writeFile(join(out, `${pack.id}.diff.png`), png(result.diff));
		for (const pose of broken) {
			failures.push(`${pack.id}/${pose.id}: ${(result.ratios[POSES.indexOf(pose)] * 100).toFixed(2)}% of pixels changed`);
		}
	}
	if (!update && !only) {
		for (const id of Object.keys(expected)) if (!budgets[id]) failures.push(`${id}: has a reference but is no longer in the manifest`);
	}
	if (update && !failures.length) await writeFile(budgetPath, `${JSON.stringify(budgets, null, "\t")}\n`);
} finally {
	await browser?.close();
	server.stop(true);
}

if (failures.length) {
	console.error(`\n${failures.length} failure(s):\n  ${failures.join("\n  ")}\nReport: ${out}`);
	process.exit(1);
}
console.log(update ? `\nRecorded ${packs.length} looks in ${refs}` : `\n${packs.length} looks match their references`);
