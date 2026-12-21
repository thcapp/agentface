import { expect, test } from "bun:test";
import { drawBrow } from "../src/draw/brows.js";
import { drawEyeShape } from "../src/draw/eye-shapes.js";
import { computeEyeFrame, drawEye } from "../src/draw/eyes.js";
import { drawMouth } from "../src/draw/mouth.js";
import { ARCHETYPES, generateFromArchetype, interpolatePacks } from "../src/face-generator.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors } from "../src/face-loader.js";
import { createCurrentState, createTargetState } from "../src/interpolation.js";
import { validatePack } from "../src/pack-resolver.js";
import type { EyeStyle, FaceState, MouthStyle } from "../src/types.js";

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

function mouth(style: MouthStyle, amplitude: number, happiness = 0, state: FaceState = "idle", unit = 200, speaking = false) {
	const g = createDefaultGeometry();
	g.mouthStyle = style;
	g.mouthW = 0.12;
	g.mouthStrokeColor = "#82ffef";
	g.mouthRenderer = "fill";
	const c = { ...createCurrentState(), amplitude, happiness, mouthOpen: amplitude, pulse: 0.5 };
	const target = { ...createTargetState(), state, articulating: speaking };
	const { ctx, ops } = recorder();
	ctx.globalAlpha = 1;
	drawMouth(ctx, c, g, target, state, unit, 0, 0, 1);
	return (operation: string) => ops.filter(op => op.startsWith(`${operation}:`))
		.map(op => op.slice(operation.length + 1).split(",").map(Number));
}

test("Readout unfolds the stroke continuously through surprise and back into a smile", () => {
	const lips = (open: number, happy: number) => {
		const path = mouth("readout", open, happy, "puzzled")("bezierCurveTo");
		expect(path).toHaveLength(2);
		expect(path[1][1]).toBeGreaterThan(path[0][1]);
		return path.flat();
	};
	for (const [a, b] of [
		[lips(0.4499, 0), lips(0.4501, 0)],
		[lips(0.6, 0.1999), lips(0.6, 0.2001)],
	]) {
		expect(Math.max(...a.map((n, i) => Math.abs(n - b[i])))).toBeLessThan(0.05);
	}
	expect(mouth("readout", 0.22, 0)("quadraticCurveTo")).toHaveLength(1);
	expect(mouth("readout", 0.6, 0)("ellipse")).toHaveLength(1);
});

test("Readout uses one status signal and switches to a responsive meter while articulating", () => {
	expect(mouth("readout", 0, 0, "thinking")("arc")).toHaveLength(3);
	expect(mouth("readout", 0, 0, "working")("arc")).toHaveLength(4);
	expect(mouth("readout", 0, 0, "alert")("ellipse")).toHaveLength(1);
	expect(mouth("readout", 0, 0.4, "sleeping")("quadraticCurveTo")[0][1]).toBeCloseTo(0);
	const overlay = mouth("readout", 0.9, -0.6, "thinking", 200, true);
	expect(overlay("arc")).toHaveLength(0);
	const high = overlay("lineTo");
	expect(high).toHaveLength(5);
	expect(high[2][1]).toBeGreaterThan(mouth("readout", 0.1, -0.6, "speaking")("lineTo")[2][1]);
	expect(mouth("readout", 0.6, 0, "speaking", 32)("lineTo")).toHaveLength(3);
});

test("a filled smile never inverts, and cat lips meet at silence without a central wedge", () => {
	for (const happiness of [-1, -0.2, 0, 0.6, 1]) {
		const closed = mouth("cat", 0, happiness);
		expect(closed("quadraticCurveTo")).toHaveLength(2);
		expect(closed("fill")).toHaveLength(0);
		for (const volume of [0.001, 0.05, 0.5, 1]) {
			const [upper, lower] = mouth("curve", volume, happiness)("bezierCurveTo");
			expect(upper[0]).toBe(lower[2]);
			expect(upper[2]).toBe(lower[0]);
			expect(lower[3] - upper[1]).toBeGreaterThan(0);
			expect(lower[1] - upper[3]).toBeCloseTo(lower[3] - upper[1]);
			const [, , roof, , lip] = mouth("cat", volume, happiness)("quadraticCurveTo");
			expect(lip[1]).toBeGreaterThanOrEqual(roof[1]);
			expect(lip[3]).toBeGreaterThan(roof[3]);
		}
	}
});

test("the carved and stepped mouths can frown as well as grin", () => {
	const fang = (smile: number) => {
		const path = mouth("fang", 0.15, smile);
		return path("quadraticCurveTo")[0][1] - path("moveTo")[0][1];
	};
	expect(fang(-0.8)).toBeLessThan(0);
	expect(fang(0.8)).toBeGreaterThan(0);
	const steps = (smile: number) => mouth("pixel", 0.15, smile)("rect").map(([, y, , h]) => y + h / 2);
	expect(steps(-0.8)[0]).toBeGreaterThan(steps(-0.8)[2]);
	expect(steps(0.8)[0]).toBeLessThan(steps(0.8)[2]);
});
