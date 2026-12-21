import { describe, expect, test } from "bun:test";
import { computeSceneFrame, computeSpecularCenter, resolveBrowRenderer, resolveFaceColor, resolveMouthRenderer } from "../src/draw.js";
import { createDefaultGeometry } from "../src/face-loader.js";
import { createCurrentState, createTargetState } from "../src/interpolation.js";
import { drawHeadLayer } from "../src/draw/head.js";
import { computeAutoBodyOffsetY } from "../src/draw/body.js";
import { featureFit, headBottom, headHeight } from "../src/head-fit.js";
import { HEAD_SHAPES } from "../src/options.js";

test("plain heads fit the whole expression, not the current pose, at either aspect ratio", () => {
	const g = createDefaultGeometry();
	g.headStrokeW = 0.012;
	g.mouthStyle = "storybook";
	g.mouthW = 0.35;
	for (const shape of HEAD_SHAPES) {
		if (shape === "fullscreen") continue;
		g.headShape = shape;
		for (const [width, height] of [[0.82, 0.82], [0.45, 1.12], [1.12, 0.45]]) {
			g.headW = width;
			g.headH = height;
			g.headY = 0;
			const { scale, half, y } = featureFit(g);
			expect(scale).toBeGreaterThan(0);
			expect(scale).toBeLessThanOrEqual(1);
			expect(half).toBeLessThan(width / 2);
			expect((g.eyeSpacing + g.eyeW) * scale).toBeLessThan(half);
			expect(g.mouthW * 1.2 * scale).toBeLessThan(half);
			const reach = (headHeight(shape, height, false) - g.headStrokeW) / 2;
			expect(y + (g.eyeY - g.eyeH) * scale).toBeGreaterThan(-reach);
			expect(y + (g.mouthY + 0.24) * scale).toBeLessThan(reach);
			g.headY = -0.17;
			expect(featureFit(g).y).toBeCloseTo(y - 0.17, 6);
			expect(featureFit(g).scale).toBeCloseTo(scale, 6);
		}
	}
});

test("head paint does not leak into later layers", () => {
	const g = createDefaultGeometry();
	g.headShape = "circle";
	g.headStrokeW = 0.025;
	g.headStrokeColor = "#a7802d";
	const pen = { lineWidth: 1, strokeStyle: "black", fillStyle: "white", lineJoin: "bevel" };
	let saved = { ...pen };
	const ctx = {
		...pen,
		save() { saved = { ...this }; },
		restore() { Object.assign(this, saved); },
		beginPath() {}, ellipse() {}, fill() {}, stroke() {},
	};
	drawHeadLayer(createCurrentState(), ctx as unknown as CanvasRenderingContext2D, 200, 100, 100, 0, g, "#4582ba");
	expect(ctx).toMatchObject(pen);
});

describe("computeSceneFrame", () => {
	test("head edits translate the whole expression and the neck still meets a raised chin", () => {
		const g = createDefaultGeometry();
		g.headShape = "pill";
		g.headW = 0.82;
		g.headH = 0.82;
		g.bodyEnabled = true;
		g.bodyNeckEnabled = true;
		const start = computeSceneFrame(448, 448, g);
		for (const y of [-0.4, -0.12, 0.12, 0.4]) {
			g.headY = y;
			const next = computeSceneFrame(448, 448, g);
			expect(next.fit.y - start.fit.y).toBeCloseTo(y, 6);
			expect(next.fit.scale).toBeCloseTo(start.fit.scale, 6);
			const neck = g.bodyAnchorY + computeAutoBodyOffsetY(g) + g.bodyNeckOffsetY - g.bodyNeckH / 2;
			expect(neck).toBeLessThan(headBottom(g));
		}
	});

	test("keeps fullscreen packs at base scale when no bounded layers exist", () => {
		const geom = createDefaultGeometry();
		geom.headShape = "fullscreen";
		geom.bodyEnabled = false;
		geom.accessories = [];
		const frame = computeSceneFrame(1280, 720, geom);
		expect(frame.scale).toBe(1);
		expect(frame.unit).toBe(720);
		expect(frame.cx).toBe(640);
		expect(frame.cy).toBe(360);
	});

	test("shrinks and recenters when bounded head/body/accessories exceed safe frame", () => {
		const geom = createDefaultGeometry();
		geom.headShape = "rounded";
		geom.headW = 0.9;
		geom.headH = 0.9;
		geom.headY = -0.08;
		geom.bodyEnabled = true;
		geom.bodyW = 0.45;
		geom.bodyH = 0.36;
		geom.bodyAnchorY = 0.36;
		geom.bodyArmsEnabled = true;
		geom.bodyArmsStyle = "arc";
		geom.bodyArmsSpread = 0.34;
		geom.bodyArmsDrop = 0.22;
		geom.accessories = [
			{
				id: "ant",
				type: "antenna",
				anchor: { x: 0.18, y: -0.24 },
				segments: 7,
				segmentLength: 0.07,
				enabled: true,
				layer: "front",
			},
		];
		const frame = computeSceneFrame(640, 360, geom);
		expect(frame.scale).toBeLessThan(1);
		expect(frame.unit).toBeLessThan(360);
		expect(Math.abs(frame.cy - 180)).toBeLessThan(40);
		expect(frame.bounds.maxY).toBeGreaterThan(geom.headY + geom.headH * 0.5);
	});
});

describe("computeSpecularCenter", () => {
	test("uses pack specular shift as base position", () => {
		const center = computeSpecularCenter(
			"oval",
			100, 50, 20, 12, 10,
			0, 0,
			0.25, 0.25,
			0,
			4, 3,
		);
		expect(center.x).toBeLessThan(100);
		expect(center.y).toBeLessThan(50);
	});

	test("keeps specular inside eye bounds", () => {
		const center = computeSpecularCenter(
			"oval",
			100, 50, 20, 12, 10,
			1, 1,
			1, 1,
			1,
			4, 3,
		);
		expect(center.x).toBeLessThanOrEqual(116);
		expect(center.x).toBeGreaterThanOrEqual(84);
		expect(center.y).toBeLessThanOrEqual(57);
		expect(center.y).toBeGreaterThanOrEqual(41);
	});

	test("keeps oval specular center within curved eye profile", () => {
		const center = computeSpecularCenter(
			"oval",
			100, 50, 20, 6, 6,
			1, 1,
			1, 1,
			1,
			5, 2,
		);
		const dx = center.x - 100;
		const dy = center.y - 50;
		// Inside shrunken ellipse bounds (allow tiny floating error).
		const ellipseValue = (dx * dx) / (15 * 15) + (dy * dy) / (4 * 4);
		expect(ellipseValue).toBeLessThanOrEqual(1.0001);
	});

	test("supports decoupled gaze follow for pupil/specular separation", () => {
		const fixed = computeSpecularCenter(
			"oval",
			100, 50, 20, 12, 10,
			1, 0,
			0.5, 0.5,
			0,
			2, 2,
		);
		const following = computeSpecularCenter(
			"oval",
			100, 50, 20, 12, 10,
			1, 0,
			0.5, 0.5,
			1,
			2, 2,
		);
		expect(following.x).toBeLessThan(fixed.x);
		expect(following.y).toBe(fixed.y);
	});
});

describe("resolveFaceColor", () => {
	test("compound expressions mix palette and procedural colors, without overriding an explicit color", () => {
		const t = createTargetState();
		const color = () => resolveFaceColor(t, { idle: "#202020" }, { happy: "#f0d090", sad: "#102070" }, 1);
		t.emotion = "happy";
		t.emotionSecondary = "sad";
		const primary = color();
		expect(primary).toBe("#f0d090");
		t.emotionBlend = 0.5;
		expect(color()).toBe("#807880");
		t.emotionBlend = 1;
		expect(color()).toBe("#102070");
		t.emotionSecondary = "excited";
		const procedural = color();
		t.emotion = "excited";
		t.emotionBlend = 0;
		expect(color()).toBe(procedural);
		t.emotion = "neutral";
		t.emotionBlend = 1;
		expect(color()).toBe(procedural);
		t.intensity = 0;
		expect(color()).toBe("#202020");
		t.color = "#ffff00";
		expect(color()).toBe("#ffff00");
	});

	test("blends state and emotion palette colors by intensity and blend factor", () => {
		const color = resolveFaceColor(
			{
				state: "idle",
				emotion: "happy",
				emotionSecondary: "neutral",
				emotionBlend: 0,
				intensity: 1,
				amplitude: 0,
				lookX: 0,
				lookY: 0,
				color: null,
				winkLeft: 0,
				winkRight: 0,
				progress: null,
			},
			{ idle: "#000000" },
			{ neutral: null, happy: "#ffffff" },
			0.5,
		);
		expect(color).toBe("#808080");
	});

	test("returns explicit override color when provided", () => {
		const color = resolveFaceColor(
			{
				state: "idle",
				emotion: "happy",
				emotionSecondary: "neutral",
				emotionBlend: 0,
				intensity: 1,
				amplitude: 0,
				lookX: 0,
				lookY: 0,
				color: "#112233",
				winkLeft: 0,
				winkRight: 0,
				progress: null,
			},
			{ idle: "#000000" },
			{ neutral: null, happy: "#ffffff" },
			0.5,
		);
		expect(color).toBe("#112233");
	});
});

describe("resolveMouthRenderer", () => {
	test("uses emotion override to force fill over line base", () => {
		const geom = createDefaultGeometry();
		geom.mouthRenderer = "line";
		geom.mouthRendererByEmotion.excited = "fill";
		const renderer = resolveMouthRenderer(geom, "idle", "excited", "neutral", 0);
		expect(renderer).toBe("fill");
	});

	test("uses state override when emotion has no override", () => {
		const geom = createDefaultGeometry();
		geom.mouthRenderer = "line";
		geom.mouthRendererByState.alert = "fill";
		const renderer = resolveMouthRenderer(geom, "alert", "neutral", "neutral", 0);
		expect(renderer).toBe("fill");
	});
});

describe("resolveBrowRenderer", () => {
	test("uses brow state override first", () => {
		const geom = createDefaultGeometry();
		geom.browRenderer = "line";
		geom.browRendererByState.alert = "flat";
		geom.browRendererByEmotion.excited = "block";
		const renderer = resolveBrowRenderer(geom, "alert", "excited", "neutral", 0);
		expect(renderer).toBe("flat");
	});

	test("uses brow emotion override when state override is absent", () => {
		const geom = createDefaultGeometry();
		geom.browRenderer = "line";
		geom.browRendererByEmotion.skeptical = "block";
		const renderer = resolveBrowRenderer(geom, "idle", "skeptical", "neutral", 0);
		expect(renderer).toBe("block");
	});
});
