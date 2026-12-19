// Pupil check in a real browser: every eye style with every pupil shape, in poses that
// squint, tilt, wink, blink and look to the edges.
//
//   bun scripts/qa-pupils.ts            run the check
//   bun scripts/qa-pupils.ts --verbose  also print the measurements for each case
//
// Each case is drawn three times. With pupils off, the eye leaves a mask. With pupils on,
// the pupil's pixels must all fall inside that mask. With the canvas clip disabled, the
// same pupil shows its full size, so the share that survives the clip tells us whether the
// layout keeps the pupil inside the eye or relies on the clip to hide what spills out.

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const src = join(root, "packages/renderer/src");
const verbose = process.argv.includes("--verbose");

const out = await mkdtemp(join(tmpdir(), "agentface-pupils-"));
const entry = join(out, "entry.ts");
await writeFile(entry, `
import { drawFace } from ${JSON.stringify(join(src, "draw.js"))};
import { createAnticipationState, createBlinkState, createMicroState } from ${JSON.stringify(join(src, "blink.js"))};
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors, normalizeFaceDefinition } from ${JSON.stringify(join(src, "face-loader.js"))};
import { createCurrentState, createTargetState, interpolate } from ${JSON.stringify(join(src, "interpolation.js"))};
import { EYE_STYLES, PUPIL_SHAPES } from ${JSON.stringify(join(src, "options.js"))};
import { STATES } from ${JSON.stringify(join(src, "types.js"))};

let SIZE = 240;
const EYE = "#00ff00";
const PUPIL = "#ff00ff";
const BACK = "#202020";

function definition(style, pupil, eyes = {}) {
	return {
		meta: { name: "pupil check" },
		palette: {
			feature: EYE,
			states: Object.fromEntries(STATES.map(s => [s, BACK])),
			emotionColorBlend: 0,
		},
		geometry: {
			head: { shape: "fullscreen" },
			eyes: {
				style, baseWidth: 0.075, baseHeight: 0.09, spacing: 0.17, verticalPosition: -0.04,
				specular: { enabled: false },
				pupil: { color: PUPIL, ...pupil },
				...eyes,
			},
			mouth: { style: "none", width: 0.16 },
			brows: { renderer: "none" },
		},
	};
}

function draw(canvas, def, pose, clip) {
	const geom = createDefaultGeometry();
	const stateColors = createStateColors();
	const emotionColors = createEmotionColors();
	const d = structuredClone(def);
	normalizeFaceDefinition(d);
	applyFaceDefinition(d, geom, stateColors, emotionColors);
	geom.blushAlpha = 0;
	geom.eyelashStyle = "none";
	geom.decorations = [];
	geom.accessories = [];
	geom.microEnabled = false;
	const target = createTargetState();
	target.state = pose.state ?? "idle";
	target.emotion = pose.emotion ?? "neutral";
	target.lookX = pose.lookX ?? 0;
	target.lookY = pose.lookY ?? 0;
	const current = createCurrentState();
	const ictx = {
		activeState: target.state, activeEmotion: target.emotion, stateTime: 0, lastLookAtElapsed: 0,
		transitionElapsed: 0, reducedMotion: true, anticipation: createAnticipationState(),
	};
	const blink = { ...createBlinkState(), nextBlink: Number.POSITIVE_INFINITY };
	const micro = createMicroState();
	for (let s = 0; s < 30; s++) interpolate(current, target, ictx, blink, micro, geom, 1);
	current.breathe = 0;
	for (const [k, v] of Object.entries(pose.set ?? {})) current[k] = v;
	const ctx = canvas.getContext("2d");
	const original = CanvasRenderingContext2D.prototype.clip;
	if (!clip) CanvasRenderingContext2D.prototype.clip = function () {};
	try {
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		drawFace(ctx, SIZE, SIZE, current, target, geom, { r: 32, g: 32, b: 32 }, ictx.activeState, 0, "classic", 0,
			stateColors, emotionColors, false, true, 0);
	} finally {
		CanvasRenderingContext2D.prototype.clip = original;
	}
	return ctx.getImageData(0, 0, SIZE, SIZE).data;
}

// Share of a pixel the pupil covers. Eye (green) and backdrop (dark grey) both have little
// red and blue, so antialiased pupil edges and one-pixel lines still count by their coverage.
const cover = (d, i) => Math.max(0, Math.min(1, (Math.min(d[i], d[i + 2]) - 32) / 223));
const isPupil = (d, i) => cover(d, i) >= 0.2;
const touchesEye = (d, i) => d[i + 1] > 40 || d[i] > 40;

/** Measures one case, per eye: left half is the left eye. */
window.measure = (style, pupil, pose, size = 240, eyesExtra = {}) => {
	SIZE = size;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = SIZE;
	const def = definition(style, pupil, eyesExtra);
	const mask = draw(canvas, definition(style, { ...pupil, enabled: false }, eyesExtra), pose, true);
	const on = draw(canvas, def, pose, true);
	const free = draw(canvas, def, pose, false);
	const eyes = [0, 1].map(() => ({ shown: 0, full: 0, leak: 0, x: 0, y: 0, eye: 0, ex: 0 }));
	for (let y = 0; y < SIZE; y++)
		for (let x = 0; x < SIZE; x++) {
			const i = (y * SIZE + x) * 4;
			const e = eyes[x < SIZE / 2 ? 0 : 1];
			if (touchesEye(mask, i)) { e.eye++; e.ex += x; }
			e.full += cover(free, i);
			const a = cover(on, i);
			e.shown += a;
			e.x += x * a;
			e.y += y * a;
			if (!isPupil(on, i)) continue;
			let inside = false;
			for (let dy = -1; dy <= 1 && !inside; dy++)
				for (let dx = -1; dx <= 1 && !inside; dx++) {
					const j = ((y + dy) * SIZE + (x + dx)) * 4;
					if (j >= 0 && j < mask.length && touchesEye(mask, j)) inside = true;
				}
			if (!inside) e.leak++;
		}
	return eyes.map(e => ({
		shown: Math.round(e.shown * 10) / 10, full: Math.round(e.full * 10) / 10, leak: e.leak,
		x: e.shown >= 0.5 ? e.x / e.shown : null, y: e.shown >= 0.5 ? e.y / e.shown : null,
		eye: e.eye, eyeX: e.eye ? e.ex / e.eye : null,
	}));
};
window.EYE_STYLES = EYE_STYLES;
window.PUPIL_SHAPES = PUPIL_SHAPES;
`);

const build = await Bun.build({ entrypoints: [entry], outdir: join(out, "bundle"), target: "browser" });
if (!build.success) throw new Error(build.logs.map(String).join("\n"));
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		if (new URL(request.url).pathname === "/entry.js") return new Response(Bun.file(build.outputs[0].path));
		return new Response(`<!doctype html><script type="module" src="/entry.js"></script>`, { headers: { "content-type": "text/html" } });
	},
});

type Eye = { shown: number; full: number; leak: number; x: number | null; y: number | null; eye: number; eyeX: number | null };
type Pose = { state?: string; emotion?: string; lookX?: number; lookY?: number; set?: Record<string, number> };

// Open poses: the pupil should sit inside the eye, not rely on the clip.
const OPEN: Record<string, Pose> = {
	centre: {},
	left: { lookX: -1 },
	right: { lookX: 1 },
	up: { lookY: -1 },
	down: { lookY: 1 },
	corner: { lookX: 1, lookY: 1 },
	listening: { state: "listening", lookX: 0.8, lookY: -0.6 },
	surprised: { state: "alert", emotion: "surprised" },
};
// Poses that close part of the eye: the clip may trim the pupil, but nothing may leak.
const NARROW: Record<string, Pose> = {
	happy: { emotion: "happy", lookX: 1 },
	frustrated: { emotion: "frustrated", lookX: -1, lookY: 1 },
	sad: { emotion: "sad", lookY: 1 },
	wink: { set: { winkL: 1 } },
	halfBlink: { set: { lidTop: 0.45 } },
	nearlyShut: { set: { lidTop: 0.28 } },
	squint: { set: { squint: 0.8 }, lookX: 1 },
	tilted: { set: { eyeSlopeL: 0.6, eyeSlopeR: 0.6 }, lookX: 1, lookY: -1 },
	sleeping: { state: "sleeping" },
};
const MIN_OPEN_SHARE = 0.9;
const share = (e: Eye) => (e.full > 0 ? e.shown / e.full : 1);
// Full size and a small preview, where an eye is only a few pixels across.
const SIZES = [240, 96];
const MIXED: [[string, string], [string, string]][] = [
	[["semicircle", "star"], ["cat", "slit"]],
	[["heart", "ring"], ["ink", "circle"]],
	[["crescent", "spiral"], ["cross", "diamond"]],
	[["dot", "flower"], ["semicircle", "heart"]],
];

const browser = await chromium.launch();
const failures: string[] = [];
let cases = 0;
try {
	const page = await browser.newPage();
	await page.goto(`http://127.0.0.1:${server.port}/`);
	await page.waitForFunction(() => typeof (window as unknown as { measure?: unknown }).measure === "function");
	const styles: string[] = await page.evaluate(() => (window as unknown as { EYE_STYLES: string[] }).EYE_STYLES);
	const shapes: string[] = (await page.evaluate(() => (window as unknown as { PUPIL_SHAPES: string[] }).PUPIL_SHAPES)).filter(s => s !== "none");
	const measure = (style: string, pupil: object, pose: Pose, size = 240, eyes: object = {}) =>
		page.evaluate(([s, p, q, z, e]) => (window as unknown as { measure: (...a: unknown[]) => Eye[] }).measure(s, p, q, z, e), [style, pupil, pose, size, eyes] as const);
	const fail = (msg: string) => failures.push(msg);

	for (const size of SIZES)
	for (const style of styles) {
		const mark = style === "happy" || style === "squeeze";
		for (const shape of shapes) {
			const pupil = { enabled: true, shape, size: 0.3 };
			const seen: Record<string, Eye[]> = {};
			for (const [name, pose] of [...Object.entries(OPEN), ...Object.entries(NARROW)]) {
				cases++;
				const eyes = await measure(style, pupil, pose, size);
				seen[name] = eyes;
				const open = name in OPEN;
				eyes.forEach((e, i) => {
					const label = `${size}px/${style}/${shape}/${name}/${i ? "right" : "left"}`;
					if (verbose) console.log(label, JSON.stringify(e));
					if (e.leak > 0) fail(`${label}: ${e.leak} pupil pixels outside the eye`);
					if (mark) {
						if (!e.eye || e.full > 0 || e.shown > 0) fail(`${label}: expected a closed mark without a pupil`);
					} else if (open) {
						if (e.shown === 0) fail(`${label}: pupil not visible`);
						else if (share(e) < MIN_OPEN_SHARE)
							fail(`${label}: only ${Math.round(100 * share(e))}% of the pupil shows`);
					}
				});
			}
			// The pupil follows the gaze; the eye itself holds still for ink.
			for (const i of [0, 1]) {
				const l = seen.left[i], r = seen.right[i], u = seen.up[i], d = seen.down[i];
				const label = `${size}px/${style}/${shape}/${i ? "right" : "left"}`;
				// Travel scales with the eye. At 96 px a crescent is three pixels tall, so the
				// antialiased centre moves by fractions of a pixel; it still has to move.
				const step = size >= 200 ? 2 : 0.75;
				const lift = size >= 200 ? 1 : 0.3;
				if (l.x !== null && r.x !== null && r.x - l.x < step) fail(`${label}: pupil does not follow a sideways gaze (${(r.x - l.x).toFixed(1)}px)`);
				if (u.y !== null && d.y !== null && d.y - u.y < lift) fail(`${label}: pupil does not follow an up/down gaze (${(d.y - u.y).toFixed(1)}px)`);
			}
		}
		if (size !== SIZES[0]) continue;
		// Hidden by the visibility maps: nothing is drawn, whatever the shape.
		for (const [pupil, pose, why] of [
			[{ enabled: true, visibleByState: { idle: false } }, {}, "visibleByState.idle false"],
			[{ enabled: true, visibleByEmotion: { happy: false } }, { emotion: "happy" }, "visibleByEmotion.happy false"],
			[{ enabled: false, visibleByState: { idle: true } }, {}, "enabled false beats visibleByState"],
		] as const) {
			cases++;
			const eyes = await measure(style, pupil, pose);
			if (eyes.some(e => e.shown >= 0.5)) fail(`${style}: pupil drawn although ${why}`);
		}
		for (const [pupil, pose, why] of [
			[{ enabled: true, visibleByState: { idle: true }, visibleByEmotion: { happy: false } }, { emotion: "happy" }, "explicit state beats emotion"],
			[{ enabled: true, visibleByEmotion: { happy: false } }, {}, "other emotions stay visible"],
		] as const) {
			cases++;
			const eyes = await measure(style, pupil, pose);
			if (mark ? eyes.some(e => e.shown > 0) : eyes.some(e => e.shown < 0.5)) fail(`${style}: wrong pupil visibility for ${why}`);
		}
	}
	// Mixed eyes: each side keeps its own style and pupil, sized and placed for that style.
	for (const [left, right] of MIXED) {
		for (const [name, pose] of Object.entries(OPEN)) {
			cases++;
			const extra = {
				leftOverride: { style: left[0], pupilShape: left[1] },
				rightOverride: { style: right[0], pupilShape: right[1] },
			};
			const eyes = await measure("oval", { enabled: true, size: 0.3 }, pose, 240, extra);
			eyes.forEach((e, i) => {
				const label = `mixed ${left.join("+")} | ${right.join("+")}/${name}/${i ? "right" : "left"}`;
				if (verbose) console.log(label, JSON.stringify(e));
				if (e.leak > 0) fail(`${label}: ${e.leak} pupil pixels outside the eye`);
				if (e.shown < 0.5) fail(`${label}: pupil not visible`);
				else if (share(e) < MIN_OPEN_SHARE) fail(`${label}: only ${Math.round(100 * share(e))}% of the pupil shows`);
			});
		}
	}
} finally {
	await browser.close();
	server.stop(true);
}

if (failures.length) {
	const shown = verbose ? failures : failures.slice(0, 80);
	console.error(shown.join("\n"));
	if (failures.length > shown.length) console.error(`... and ${failures.length - shown.length} more (--verbose lists all)`);
	console.error(`qa:pupils failed: ${failures.length} problems in ${cases} cases`);
	process.exit(1);
}
console.log(`qa:pupils passed: ${cases} cases`);
