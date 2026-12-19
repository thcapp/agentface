import { expect, test } from "bun:test";
import { drawBrow } from "../src/draw/brows.js";
import { drawEyeShape } from "../src/draw/eye-shapes.js";
import { computeEyeFrame, drawEye } from "../src/draw/eyes.js";
import { drawMouth } from "../src/draw/mouth.js";
import { ARCHETYPES, generateFromArchetype, interpolatePacks } from "../src/face-generator.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors } from "../src/face-loader.js";
import { createCurrentState, createTargetState } from "../src/interpolation.js";
import { validatePack } from "../src/pack-resolver.js";
import type { EyeStyle } from "../src/types.js";

function kit(eyeStyle: EyeStyle) {
	const base = ARCHETYPES[0];
	return generateFromArchetype({
		...base, style: { ...base.style, eyeStyle, browRenderer: "tapered", mouthStyle: "grill" },
	});
}

test("explicit archetype styles survive JSON, validation, loading and mixing", () => {
	const plain = generateFromArchetype(ARCHETYPES[0]);
	expect(plain.geometry.mouth.style).toBe("curve");
	for (const style of ["happy", "squeeze", "pill"] as const) {
		const face = kit(style);
		expect(face.geometry.eyes.pupil?.enabled).toBe(style === "pill");
		expect(face.geometry.eyes.specular?.enabled).toBe(style === "pill");
		face.geometry.eyes.leftOverride = { style: "happy", specularShape: "star" };
		face.geometry.eyes.rightOverride = { style: "squeeze", pupilShape: "star" };
		if (!face.geometry.brows) throw new Error("Generator omitted the requested brows");
		face.geometry.brows.rendererByState = { alert: "tapered" };
		face.geometry.brows.rendererByEmotion = { happy: "tapered" };
		const result = validatePack(JSON.parse(JSON.stringify(face)));
		if (!result.ok) throw Error(result.errors.join(", "));
		const g = createDefaultGeometry();
		applyFaceDefinition(result.pack, g, createStateColors(), createEmotionColors());
		expect(g.eyeStyle).toBe(style);
		expect(g.eyeLeftOverride).toEqual(face.geometry.eyes.leftOverride);
		expect(g.eyeRightOverride).toEqual(face.geometry.eyes.rightOverride);
		expect(g.browRendererByState.alert).toBe("tapered");
		expect(g.browRendererByEmotion.happy).toBe("tapered");
		expect(g.browRenderer).toBe("tapered");
		expect(g.mouthStyle).toBe("grill");
		const mixed = interpolatePacks(plain, result.pack, 0.75).geometry;
		expect([mixed.eyes.style, mixed.brows?.renderer, mixed.mouth.style]).toEqual([style, "tapered", "grill"]);
	}
});

function recorder() {
	const ops: string[] = [];
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get: (_, key) => (...args: number[]) => ops.push(`${String(key)}:${args.join()}`),
		set: (_, key, value) => { ops.push(`${String(key)}=${value}`); return true; },
	});
	return { ctx, ops };
}

test("marks fold inward, blink and squint without orphaned glints; the other eye keeps its layers", () => {
	const g = createDefaultGeometry();
	Object.assign(g, { eyeStyle: "pill", pupilEnabled: true, pupilColor: "#ffaabb", specularEnabled: true, specularColor: "#ffeedd" });
	function render(style: EyeStyle, side: number, lidTop = 1, winkL = 0, squint = 0) {
		g.eyeLeftOverride = { style };
		const c = { ...createCurrentState(), lidTop, winkL, squint };
		const eye = computeEyeFrame(side, c, 100, 0, 0, 20, 6, 10, g);
		const { ctx, ops } = recorder();
		drawEye(ctx, eye, c, g);
		return ops.join(" ");
	}
	for (const style of ["squeeze", "happy", "pill"] as const) {
		const left = render(style, -1);
		expect(left.includes("#ffaabb")).toBe(style === "pill");
		expect(left.includes("#ffeedd")).toBe(style === "pill");
		expect(left).not.toBe(render(style, -1, 0.45));
		expect(left).not.toBe(render(style, -1, 1, 0, 0.6));
		const shut = render(style, -1, 0);
		expect(shut).toBe(render(style, -1, 1, 1));
		expect(shut).toContain("quadraticCurveTo:");
		expect(shut).not.toMatch(/#ffaabb|#ffeedd/);
		const right = render(style, 1, 1, 1);
		expect(right).toContain("#ffaabb");
		expect(right).toContain("#ffeedd");
		expect(right).toContain("clip:");
	}
});

test("squeeze tips point at the nose, including on a mixed pair", () => {
	for (const side of [-1, 1]) {
		const { ctx, ops } = recorder();
		drawEyeShape(ctx, "squeeze", 0, 0, 10, 10, 10, 0, side);
		const xs = ops.map(op => Number(op.split(":")[1].split(",")[0]));
		expect(xs.map(Math.sign)).toEqual([side, -side, side]);
	}
});

test("lowered tapered brows leave room above pill and squeeze eyes", () => {
	const g = createDefaultGeometry();
	g.browRenderer = "tapered";
	const c = { ...createCurrentState(), browLeft: -0.3, lidTop: 0.9 };
	for (const [style, w, h] of [["pill", 4, 7.6], ["squeeze", 7.1, 7.2]] as const) {
		g.eyeStyle = style;
		const eye = computeEyeFrame(-1, c, 100, 0, 0, 16, w, h, g);
		const y = drawBrow(recorder().ctx, eye, c, g, createTargetState(), "idle");
		if (y === null) throw new Error(`Missing tapered brow above ${style}`);
		const top = style === "pill" ? -eye.openH : -eye.openH * 0.77 - w * 0.19;
		expect(y + w * 0.21).toBeLessThan(top - 0.5);
	}
});

test("grill articulates, follows the smile, and respects line and fill color overrides", () => {
	const g = createDefaultGeometry();
	g.mouthStyle = "grill";
	g.mouthRenderer = "line";
	g.mouthRendererByState.speaking = "fill";
	g.mouthFillColor = "#abc123";
	g.mouthStrokeColor = "#def456";
	function render(mouthOpen: number, happiness = 0, speaking = false) {
		const { ctx, ops } = recorder();
		drawMouth(ctx, { ...createCurrentState(), mouthOpen, happiness }, g, createTargetState(), speaking ? "speaking" : "idle", 160, 80, 90);
		return ops.join(" ");
	}
	expect(render(0)).toContain("#def456");
	expect(render(0)).not.toBe(render(0.7));
	expect(render(0)).not.toBe(render(0, 0.7));
	expect(render(0.7, 0, true)).toContain("#abc123");
	g.mouthW = 0.106;
	expect(render(0.3)).not.toBe(render(0.62));
});
