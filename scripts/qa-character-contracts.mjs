import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { checkHeadFit, checkRims } from "./head-fit-check.mjs";

// Build current sources into scratch space; never audit a stale deployed bundle.
const root = fileURLToPath(new URL("../", import.meta.url));
const output = await mkdtemp(join(tmpdir(), "agentface-character-qa-"));
const entry = join(output, "entry.ts");
await Bun.write(entry, `import ${JSON.stringify(join(root, "packages/element/src/index.ts"))};
export * from ${JSON.stringify(join(root, "packages/renderer/src/index.ts"))};
export { computeSceneFrame } from ${JSON.stringify(join(root, "packages/renderer/src/draw.ts"))};`);
const build = await Bun.build({ entrypoints: [entry], outdir: output, target: "browser" });
assert.ok(build.success, build.logs.map(String).join("\n"));

const manifest = JSON.parse(await readFile(join(root, "faces/index.json"), "utf8"));
const packs = [];
for (const item of [...manifest.official, ...manifest.community]) {
	const path = resolve(root, "faces", item.file);
	assert.ok(path.startsWith(resolve(root, "faces") + "/"));
	packs.push({ id: item.id, name: item.name, definition: JSON.parse(await readFile(path, "utf8")) });
}

const server = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	fetch(request) {
		if (new URL(request.url).pathname === "/renderer.js") return new Response(Bun.file(build.outputs[0].path));
		if (new URL(request.url).pathname === "/faces/index.json") return Response.json(manifest);
		return new Response("<!doctype html><html lang='en'><title>Agentface Character QA</title><body></body></html>", {
			headers: { "Content-Type": "text/html" },
		});
	},
});

let browser;
const browserErrors = [];
const runs = [];
try {
	browser = await chromium.launch({ headless: true });
	for (const dpr of [1, 2]) {
		const page = await browser.newPage({ viewport: { width: 1280, height: 1080 }, deviceScaleFactor: dpr });
		page.on("pageerror", (error) => browserErrors.push(error.message));
		await page.goto(`http://127.0.0.1:${server.port}`);
		// Stills are drawn at a fixed pixel size independent of the device.
		const rims = dpr === 1 ? await page.evaluate(checkRims, packs) : null;
		const heads = dpr === 1 ? await page.evaluate(checkHeadFit, { packs, full: process.argv.includes("--full") }) : null;
		const result = await page.evaluate(async ({ packs, dpr }) => {
			const { FaceRenderer, STATES, EMOTIONS, VISEMES, computeSceneFrame } = await import("/renderer.js");
			let seed = 17;
			Math.random = () => {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				return seed / 4294967296;
			};
			let now = performance.now();
			performance.now = () => now;
			let nextId = 0;
			const callbacks = new Map();
			window.requestAnimationFrame = (callback) => { callbacks.set(++nextId, callback); return nextId; };
			window.cancelAnimationFrame = (id) => callbacks.delete(id);
			const advance = (frames, rate = 120) => {
				for (let frame = 0; frame < frames; frame++) {
					now += 1000 / rate;
					const pending = [...callbacks.values()];
					callbacks.clear();
					for (const callback of pending) callback(now);
				}
			};
			const failures = [];
			const check = (condition, message) => { if (!condition && failures.length < 100) failures.push(message); };
			const near = (a, b) => Math.abs(a - b) < 1e-6;
			let combinations = 0;
			let attachmentChecks = 0;
			let alphaChecks = 0;
			const diagnostics = [];
			const canvas = document.createElement("canvas");
			document.body.append(canvas);
			const renderer = new FaceRenderer({ canvas });
			renderer.resize(320, 240);
			renderer.start();
			for (const pack of packs) {
				renderer.loadFace(structuredClone(pack.definition));
				// These runtime fields are observed only by QA; this is not an authoring API.
				const g = renderer.geom;
				diagnostics.push({
					id: pack.id,
					pupilEnabled: g.pupilEnabled,
					pupilMatchesEyeFill: g.pupilEnabled && g.pupilColor.toLowerCase() === (g.eyeFillColor || g.featureColor).toLowerCase(),
					specularEnabled: g.specularEnabled,
				});
				for (const state of STATES) {
					for (const emotion of EMOTIONS) {
						renderer.setState({ state, emotion, amplitude: state === "speaking" ? 0.85 : 0, lookAt: { x: 0.8, y: -0.6 } });
						advance(12);
						combinations++;
						check(Object.values(renderer.current).every(Number.isFinite), `${pack.id}/${state}/${emotion}: non-finite pose`);
						check(renderer.getState().lookX === 0.8 && renderer.getState().lookY === -0.6, `${pack.id}: gaze command was mutated`);
					}
				}
				for (const [width, height] of [[96, 96], [320, 180], [180, 320], [512, 512]]) {
					renderer.resize(width, height);
					renderer.setState({ type: "reset" });
					advance(120);
					const scene = computeSceneFrame(width, height, g);
					for (const accessory of g.accessories) {
						const physics = renderer.accessoryPhysics.get(accessory.id);
						if (!physics) continue;
						attachmentChecks++;
						check(near(physics.points[0].x, scene.cx + scene.unit * accessory.anchor.x), `${pack.id}: detached antenna X at ${width}x${height}`);
						check(near(physics.points[0].y, scene.cy + scene.unit * (accessory.anchor.y + renderer.current.breathe * g.breathY)), `${pack.id}: detached antenna Y at ${width}x${height}`);
					}
					for (const style of ["minimal", "classic", "minimal"]) {
						renderer.setStyle(style);
						advance(2);
						alphaChecks++;
						const alpha = canvas.getContext("2d").getImageData(0, 0, 1, 1).data[3];
						check(alpha === (style === "minimal" ? 0 : 255), `${pack.id}: ${style} corner alpha=${alpha} at ${width}x${height}`);
					}
				}
			}
			// The display-shape tests reserve a disk of radius 0.48 for Face.
			// Check the painted pixels, including strokes, not just control points.
			let classicFrames = 0;
			let maxRadius = 0;
			renderer.resize(160, 160);
			renderer.loadFace(packs.find(pack => pack.id === "classic").definition);
			renderer.setStyle("minimal");
			const side = canvas.width;
			const inspect = label => {
				const pixels = canvas.getContext("2d").getImageData(0, 0, side, side).data;
				let reach = 0;
				for (let i = 0; i < side * side; i++) {
					if (pixels[4 * i + 3] < 32) continue;
					const x = i % side + 0.5 - side / 2;
					const y = Math.floor(i / side) + 0.5 - side / 2;
					reach = Math.max(reach, x*x + y*y);
				}
				const radius = Math.sqrt(reach) / side;
				maxRadius = Math.max(maxRadius, radius);
				check(radius > 0 && radius < 0.48, `Face ${label}: ink radius ${radius} at DPR ${dpr}`);
				classicFrames++;
			};
			for (const state of STATES) for (const emotion of EMOTIONS) {
				renderer.setState({ state, emotion, amplitude: 0, lookAt: { x: -1, y: 1 } });
				advance(6, 30);
				inspect(`${state}/${emotion}`);
				renderer.setState({ amplitude: 1, lookAt: { x: 1, y: -1 } });
				renderer.setArticulation(true);
				for (const shape of VISEMES) {
					renderer.setViseme(shape);
					advance(4, 30);
					inspect(`${state}/${emotion}/${shape}`);
				}
				renderer.setArticulation(false);
			}
			// A ResizeObserver can clear a canvas after animation callbacks but
			// before compositing. Read its pixels without advancing another frame.
			renderer.setState({ state: "speaking", emotion: "happy", amplitude: 0.8 });
			renderer.setViseme("wide");
			advance(8);
			const pose = JSON.stringify(renderer.current);
			const time = renderer.interpCtx.stateTime;
			const color = renderer.backgroundColor;
			const hasInk = () => canvas.getContext("2d")
				.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 === 3 && v > 32);
			for (const [w, h] of [[320, 96], [120, 360], [96, 96]]) {
				renderer.resize(w, h);
				check(hasInk(), `Resize blank at ${w}x${h} DPR ${dpr}`);
				check(renderer.interpCtx.stateTime === time && renderer.backgroundColor === color &&
					JSON.stringify(renderer.current) === pose, "Resize advanced a live pose");
			}
			renderer.setVisible(false);
			renderer.resize(160, 160);
			check(!hasInk(), "Resize painted a hidden face");
			renderer.setVisible(true);
			advance(1);
			check(hasInk(), "Resized face did not return on visibility");
			renderer.stop();
			renderer.resize(128, 128);
			check(!hasInk(), "Resize painted a stopped face");
			canvas.remove();

			// A 144 Hz paint can fall between 120 Hz solver steps. Inspect the
			// actual painted roots and transformed tips, not the cached simulation.
			let paintedAntennas = 0;
			for (const id of ["lobster", "space-lobster"]) {
				const { definition } = packs.find(pack => pack.id === id);
				const a = definition.accessories.find(item => item.type === "antenna");
				const el = document.createElement("open-face");
				el.style.cssText = "display:block;width:192px;height:192px";
				el.setAttribute("style-variant", "minimal");
				document.body.append(el);
				el.loadFaceDefinition(definition);
				const c = el.shadowRoot.querySelector("canvas");
				const ctx = c.getContext("2d");
				const { clearRect, moveTo, arc } = ctx;
				let paints = 0, roots = 0, tips = 0;
				let segment = 0, label;
				ctx.clearRect = function (...args) {
					paints++;
					segment = 0;
					clearRect.apply(this, args);
				};
				ctx.moveTo = function (x, y) {
					if (this.strokeStyle === a.color.toLowerCase() && segment++ % a.segments === 0) {
						const frame = el.renderer.buildAccessorySimulationFrame();
						const dx = Math.abs(x - frame.cx);
						const dy = y - frame.cy - frame.breathY;
						check(near(dx, Math.abs(a.anchor.x) * frame.unit) && near(dy, a.anchor.y * frame.unit), label + ": detached root");
						roots++;
					}
					moveTo.call(this, x, y);
				};
				ctx.arc = function (x, y, radius, ...args) {
					if (this.fillStyle === a.tipColor.toLowerCase()) {
						const m = this.getTransform();
						const point = m.transformPoint({ x, y });
						const inset = Math.min(point.x, point.y, c.width - point.x, c.height - point.y);
						check(inset >= radius * Math.hypot(m.a, m.b), label + ": clipped tip");
						tips++;
					}
					arc.call(this, x, y, radius, ...args);
				};
				el.emotion = "skeptical";
				el.lookAt = { x: 1, y: -1 };
				for (const [width, height] of [[192, 192], [390, 844]]) {
					for (const hz of [60, 144]) {
						label = `${id}/${width}x${height}/${hz}Hz`;
						const before = paints;
						el.state = "speaking";
						el.amplitude = 1;
						advance(20, hz);
						el.style.width = width + "px";
						el.style.height = height + "px";
						el.resize();
						el.state = "alert";
						advance(30, hz);
						el.state = "sleeping";
						advance(24, hz);
						el.state = "alert";
						advance(30, hz);
						check(paints > before && roots === 2 * paints && tips === roots, label + ": missed antenna paints");
					}
				}
				paintedAntennas += tips;
				el.remove();
			}

			document.body.innerHTML = `<style>
			*{box-sizing:border-box}body{margin:0;padding:24px;background:#eee9e0;color:#24231f;font-family:monospace}
			h1{font-size:22px;margin:0 0 18px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
			.card{border:1px solid #c5c1b8;background:#fff}.card div{padding:9px}
			canvas{display:block;width:100%;height:204px;background:repeating-conic-gradient(#d8d5cf 0% 25%,#eeeae3 0% 50%) 50%/18px 18px}
			</style><h1>Agentface / idle / current sources</h1><main class="grid"></main>`;
			const portraits = [];
			for (const pack of packs) {
				const card = document.createElement("section"); card.className = "card";
				const label = document.createElement("div"); label.textContent = pack.name;
				const canvas = document.createElement("canvas"); card.append(label, canvas);
				document.querySelector("main").append(card);
				const r = new FaceRenderer({ canvas, reducedMotion: true });
				r.resize(canvas.clientWidth, 204);
				r.loadFace(structuredClone(pack.definition));
				r.blink.nextBlink = Number.POSITIVE_INFINITY;
				r.start(); portraits.push(r);
			}
			advance(240);
			window.showPose = (speaking, transparent) => {
				document.querySelector("h1").textContent = `Agentface / ${speaking ? "speaking" : "idle"} / ${transparent ? "transparent" : "solid"}`;
				for (const r of portraits) {
					r.setStyle(transparent ? "minimal" : "classic");
					r.setState({ state: speaking ? "speaking" : "idle", emotion: speaking ? "happy" : "neutral", amplitude: speaking ? 0.65 : 0 });
				}
				advance(240);
			};
			return { dpr, packs: packs.length, combinations, classicFrames, maxRadius, attachmentChecks, paintedAntennas, alphaChecks, diagnostics, failures };
		}, { packs, dpr });
		result.headFits = heads?.checks ?? 0;
		result.rimChecks = rims?.checks ?? 0;
		if (rims) result.failures.push(...rims.failures);
		if (heads) result.failures.push(...heads.failures);
		runs.push(result);
		await page.screenshot({ path: join(output, `idle-dpr${dpr}.png`), fullPage: true });
		await page.evaluate(() => window.showPose(false, true));
		await page.screenshot({ path: join(output, `transparent-dpr${dpr}.png`), fullPage: true });
		await page.evaluate(() => window.showPose(true, false));
		await page.screenshot({ path: join(output, `speaking-dpr${dpr}.png`), fullPage: true });
		await page.close();
	}
} finally {
	await browser?.close();
	server.stop(true);
}

await Bun.write(join(output, "results.json"), JSON.stringify({ runs, browserErrors }, null, 2));
console.log(JSON.stringify({
	output,
	headFits: runs.reduce((n, run) => n + run.headFits, 0),
	rimChecks: runs.reduce((n, run) => n + run.rimChecks, 0),
	combinations: runs.reduce((n, run) => n + run.combinations, 0),
	classicFrames: runs.reduce((n, run) => n + run.classicFrames, 0),
	maxClassicRadius: Math.max(...runs.map(run => run.maxRadius)),
	attachmentChecks: runs.reduce((n, run) => n + run.attachmentChecks, 0),
	paintedAntennas: runs.reduce((n, run) => n + run.paintedAntennas, 0),
	alphaChecks: runs.reduce((n, run) => n + run.alphaChecks, 0),
	failures: runs.flatMap((run) => run.failures), browserErrors,
}, null, 2));
assert.deepEqual(browserErrors, []);
assert.deepEqual(runs.flatMap((run) => run.failures), []);
