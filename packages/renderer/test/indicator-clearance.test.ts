import { expect, test } from "bun:test";
import { drawStateIndicators } from "../src/draw/indicators.js";
import { drawMouth } from "../src/draw/mouth.js";
import { computeSceneFrame } from "../src/draw/scene.js";
import { applyFaceDefinition, createDefaultGeometry, normalizeFaceDefinition } from "../src/face-loader.js";
import { createCurrentState, createTargetState } from "../src/interpolation.js";
import { dressFace } from "../src/wardrobe.js";
import type { CurrentState, FaceGeometry, FaceState } from "../src/types.js";

const root = import.meta.dir + "/../../../faces/";
async function geometry(file: string) {
	const g = createDefaultGeometry();
	const pack = await Bun.file(root + file).json();
	normalizeFaceDefinition(pack);
	applyFaceDefinition(pack, g, {}, {});
	return g;
}

function marks(g: FaceGeometry, state: FaceState, time = 0, patch: Partial<CurrentState> = {}, w = 320, h = 320, reducedMotion = false) {
	const { unit: bodyUnit, featureUnit: unit, cx, featureY: cy } = computeSceneFrame(w, h, g);
	const c = { ...createCurrentState(), pulse: 1, lidTop: state === "sleeping" ? 0 : 1, ...patch };
	const result: { x: number; y: number; r: number }[] = [];
	const record = (x: number, y: number, r: number) => {
		result.push({ x: (x - cx) / unit, y: (y - cy) / unit, r: r / unit });
	};
	const ctx = {
		save() {}, restore() {}, beginPath() {}, fill() {}, arc: record, globalAlpha: 1,
		fillText(_text: string, x: number, y: number) { record(x, y, 0); },
	} as unknown as CanvasRenderingContext2D;
	const breath = c.breathe * bodyUnit * g.breathY;
	drawStateIndicators(ctx, c, g, state, time, unit, cx, cy, breath, (w - cx) / unit, reducedMotion);
	if (g.mouthStyle === "readout" && (state === "thinking" || state === "working")) {
		expect(result).toHaveLength(0); // One cue, not a second set beside the eyes.
		const my = cy + g.mouthY * unit + breath;
		ctx.translate = ctx.rotate = () => {};
		ctx.arc = (x, y, r) => record(cx + x, my + y, r);
		drawMouth(ctx, c, g, createTargetState(), state, unit, cx, my, 1);
	}
	return result;
}

test("reduced motion keeps the dots and sleeping glyphs visible and stationary", () => {
	const g = createDefaultGeometry();
	for (const state of ["thinking", "working", "sleeping"] as const) {
		const still = (time: number) => marks(g, state, time, {}, 320, 320, true);
		expect(still(2)).toHaveLength(state === "working" ? 4 : 3);
		expect(still(2)).toEqual(still(3));
		expect(marks(g, state, 2)).not.toEqual(marks(g, state, 3));
	}
});

test("all shipped characters retain visible indicators at phone, square and landscape sizes", async () => {
	const { official, community } = await Bun.file(root + "index.json").json();
	for (const { file } of [...official, ...community]) {
		const g = await geometry(file);
		for (const [w, h] of [[320, 680], [320, 320], [680, 320]]) {
			const { cx, cy, unit } = computeSceneFrame(w, h, g);
			for (const state of ["thinking", "working", "sleeping"] as const) {
				for (const t of [0, 0.49, 1, 2.49, 3.99]) {
					const all = marks(g, state, t, {}, w, h);
					expect(all.length).toBe(state === "working" ? 4 : 3);
					for (const { x, y, r } of all) {
						expect(cx + (x + (r || 0.03)) * unit).toBeLessThan(w);
						expect(cy + (y - (r || 0.03)) * unit).toBeGreaterThan(0);
					}
				}
			}
		}
	}
});

test("Face leaves every dot and sleeping glyph clear of the full right eyelid", async () => {
	const g = await geometry("community/classic.face.json");
	const edge = g.eyeSpacing + g.eyeW * g.eyeScaleMax * 1.075;
	for (const state of ["thinking", "working", "sleeping"] as const) {
		for (let i = 0; i < 64; i++) {
			const row = marks(g, state, i * 0.07);
			expect(row.length).toBeGreaterThan(0);
			for (const { x, r } of row) expect(x - r).toBeGreaterThan(edge);
		}
	}
});

test("Pond Pop keeps the orbit above its raised eyes without jumping on blinks or gaze", async () => {
	const g = await geometry("community/frog.face.json");
	for (const state of ["thinking", "working"] as const) {
		for (let i = 0; i < 48; i++) {
			const t = i * 0.1;
			const normal = marks(g, state, t);
			expect(normal).toEqual(marks(g, state, t, { lidTop: 0, eyeScaleR: g.eyeScaleMin, lookX: 1, winkR: 1 }));
			for (const dot of normal) expect(dot.y + dot.r).toBeLessThan(g.eyeY - g.eyeW * g.eyeScaleMax);
		}
	}
});

test("glasses and wing tips stay clear, including a thick line override", () => {
	const g = createDefaultGeometry();
	g.eyelashStyle = "wing";
	const wing = g.eyeSpacing + g.eyeW * 1.15 * g.eyeScaleMax;
	for (const dot of marks(g, "working")) expect(dot.x - dot.r).toBeGreaterThan(wing);
	g.accessories = [{
		type: "glasses", id: "frame", anchor: { x: 0.02, y: 0 }, shape: "rect",
		frameWidth: 0.11, bridgeWidth: 0.02, stateOverrides: { working: { lineWidth: 0.03 } },
	}];
	const row = marks(g, "working");
	expect(row).toHaveLength(4);
	for (const dot of row) expect(dot.x - dot.r).toBeGreaterThan(g.eyeSpacing + 0.02 + 0.11 + 0.02 + 0.015);
});

test("glasses leave room for Face's status cues on shaped heads", async () => {
	const face = await Bun.file(`${root}community/classic.face.json`).json();
	for (const shape of ["circle", "sprout", "pill", "star"]) for (const style of ["studio", "magic"]) {
		face.geometry.head = { shape, width: 0.82, height: 0.82, strokeWidth: 0.01 };
		const g = createDefaultGeometry();
		applyFaceDefinition(dressFace(face, style), g, {}, {});
		const frame = computeSceneFrame(320, 320, g);
		for (const state of ["thinking", "working", "sleeping"] as const) {
			const cue = marks(g, state, 0.7);
			expect(cue.length).toBe(state === "working" ? 4 : 3);
			for (const dot of cue) {
				const x = frame.cx + (dot.x + (dot.r || 0.03)) * frame.featureUnit;
				expect(x).toBeLessThan(320);
			}
		}
	}
});

test("orbiting dots clear the inward petal notch even on a large flower", async () => {
	const face = await Bun.file(`${root}default.face.json`).json();
	for (const style of [null, "studio", "magic"] as const) {
		const width = style ? 1.2 : 1.05;
		face.geometry.head = { shape: "flower", width, height: width, strokeWidth: 0.01 };
		const g = createDefaultGeometry();
		applyFaceDefinition(style ? dressFace(face, style) : face, g, {}, {});
		const { unit, featureUnit } = computeSceneFrame(320, 320, g);
		const inset = (65 * width / 200 - g.headStrokeW / 2) * unit;
		const outer = (width + g.headStrokeW) * unit / 2;
		for (const state of ["thinking", "working"] as const) {
			for (let i = 0; i < 24; i++) {
				const dots = marks(g, state, i * 0.2);
				expect(dots).toHaveLength(state === "working" ? 4 : 3);
				for (const { x, r } of dots) {
					expect((x + r) * featureUnit < inset || (x - r) * featureUnit > outer).toBe(true);
				}
			}
		}
	}
});

test("a wide custom face uses the inner gap only when there is room", () => {
	const g = createDefaultGeometry();
	g.eyeSpacing = 0.35;
	const row = marks(g, "thinking");
	expect(row).toHaveLength(3);
	for (const dot of row) expect(dot.x + dot.r).toBeLessThan(g.eyeSpacing - g.eyeW * g.eyeScaleMax);
	g.eyeW = 0.25;
	expect(marks(g, "thinking")).toHaveLength(0);
});

test("no cue for unrelated states, faded dots, or open sleeping eyes", () => {
	const g = createDefaultGeometry();
	expect(marks(g, "idle")).toHaveLength(0);
	expect(marks(g, "thinking", 0, { pulse: 0.01 })).toHaveLength(0);
	expect(marks(g, "working", 0, { pulse: 0 })).toHaveLength(0);
	expect(marks(g, "sleeping", 0, { lidTop: 0.15 })).toHaveLength(0);
});
