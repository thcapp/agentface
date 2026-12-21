import { describe, expect, test } from "bun:test";
import {
	applyFaceDefinition, BODY_ARM_STYLES, BODY_SHAPES, bodyPreset, createDefaultGeometry,
	effectiveHeadShape, type FaceDefinition, hasBody, HEAD_SHAPES, parseBodyChoice,
	parsePackRef, validatePack, withBody,
} from "../src/index.js";

const colors = { fill: "#aBcD34", stroke: "#242240", accent: "#FF8844" };
const preset = { shape: "bud", ...colors } as const;

function face(): FaceDefinition {
	return {
		meta: { name: "Seedling", bodyPreset: { ...preset } },
		geometry: {
			eyes: { style: "oval", baseWidth: 0.04, baseHeight: 0.12, spacing: 0.16 },
			mouth: { style: "curve", width: 0.12 },
		},
		palette: { states: {} },
	};
}

function load(input: FaceDefinition) {
	const geom = createDefaultGeometry();
	applyFaceDefinition(input, geom, {}, {});
	return geom;
}

function expectRejected(input: unknown, path: string) {
	const result = validatePack(input);
	expect(result.ok).toBe(false);
	if (!result.ok) expect(result.errors.join("; ")).toContain(path);
	expect(parsePackRef({ kind: "snapshot", pack: input })).toBeNull();
}

describe("matching body", () => {
	test("a preset is inert until Match is selected", () => {
		const input = face();
		expect(bodyPreset(input)).toEqual(preset);
		expect(parseBodyChoice("match")).toBe("match");
		expect(hasBody(withBody(input, "pack"))).toBe(false);
		expect(load(input)).toMatchObject({ bodyEnabled: false, headShape: "fullscreen" });
		expect(withBody(input, "bud").palette.body).toBeUndefined();
	});

	test("Match replaces a hidden kit and its colors, including an explicit no-arms choice", () => {
		const input = face();
		input.meta.bodyPreset = { ...preset, arms: "none" };
		input.geometry.head = { shape: "oval" };
		input.geometry.body = { enabled: false, shape: "blob", width: 0.7, head: "egg" };
		input.palette.body = { neck: "#112233" };
		const before = structuredClone(input);
		const out = withBody(input, "match");
		expect(out.geometry.body).toEqual({ enabled: true, shape: "bud", arms: { style: "none" } });
		expect(out.palette.body).toEqual(colors);
		expect(load(out)).toMatchObject({ headShape: "oval", bodyEnabled: true, bodyArmsEnabled: false });
		expect(input).toEqual(before);
	});

	test("the automatic circle belongs to the body, not the face", () => {
		const input = face();
		input.geometry.head = { shape: "fullscreen", artwork: "none", width: 0.7 };
		const out = withBody(input, "match");
		expect(out.geometry.head).toEqual(input.geometry.head);
		expect(out.geometry.body).toEqual({ enabled: true, shape: "bud", head: "circle" });
		expect(load(out).headShape).toBe("circle");
		expect(load(withBody(out, "none")).headShape).toBe("fullscreen");
		const bare = withBody(input, "match", { roundHead: false });
		expect(load(bare)).toMatchObject({ headShape: "fullscreen", bodyEnabled: true });
	});

	test("old packs without a preset keep their own body and colors", () => {
		const input = face();
		input.meta = { name: "Legacy" };
		input.geometry.body = { shape: "capsule" };
		input.palette.body = { fill: "#112233" };
		expect(validatePack(input).ok).toBe(true);
		expect(bodyPreset(input)).toBeUndefined();
		const out = withBody(input, "match");
		expect(out).toEqual(input);
		expect(out).not.toBe(input);
	});

	test("a plain fallback never revives dormant art or its chin, but still checks the drawing", () => {
		const input = face();
		input.geometry.head = {
			shape: "fullscreen", bodyFit: { chin: 52 },
			artwork: {
				mounts: { top: -70, bottom: 70 },
				layers: [{ type: "ellipse", at: [0, 0], radius: [70, 70], fill: "#112233" }],
			},
		};
		const out = withBody(input, "match");
		expect(out.geometry.head).toEqual(input.geometry.head);
		expect(load(out)).toMatchObject({ headShape: "circle", headArt: null, headChin: undefined });
		expect(load(withBody(out, "none"))).toMatchObject({ headShape: "fullscreen", headArt: null });
		const head = out.geometry.head;
		if (!head) throw new Error("Match discarded the dormant drawing");
		head.shape = "oval";
		expect(load(out).headChin).toBe(52);
		head.shape = "fullscreen";
		head.bodyFit = { chin: 52, portraitOnly: [0] };
		expectRejected(out, "portraitOnly");
	});

	test("Match preserves an illustration bounded by the legacy head shape", () => {
		const input = face();
		input.geometry.shape = "rounded";
		input.geometry.head = {
			artwork: {
				mounts: { top: -70, bottom: 70 },
				layers: [{ type: "ellipse", at: [0, 0], radius: [70, 70], fill: "#112233" }],
			},
		};
		const out = withBody(input, "match");
		expect(out.geometry.head).toEqual(input.geometry.head);
		expect(out.geometry.body?.head).toBeUndefined();
		const geom = load(out);
		expect(geom.headShape).toBe("rounded");
		expect(geom.headArt).toBeTruthy();
	});
});

describe("effectiveHeadShape", () => {
	test("an authored head wins over the legacy shape, which wins over the body fallback", () => {
		const input = face();
		input.geometry.body = { head: "egg" };
		expect(effectiveHeadShape(input)).toBe("egg");
		input.geometry.shape = "heart";
		expect(effectiveHeadShape(input)).toBe("heart");
		expect(withBody(input, "match").geometry.body?.head).toBeUndefined();
		input.geometry.head = { shape: "oval" };
		expect(effectiveHeadShape(input)).toBe("oval");
		input.geometry.head.shape = "fullscreen";
		expect(effectiveHeadShape(input)).toBe("egg");
		expect(effectiveHeadShape(withBody(input, "none"))).toBe("fullscreen");
	});

	test("every valid fallback reaches the loader even when enabled is omitted", () => {
		for (const head of HEAD_SHAPES) {
			const input = face();
			input.geometry.body = { head };
			expect(validatePack(input).ok).toBe(true);
			expect(load(input).headShape).toBe(head);
		}
	});

	test("invalid fallbacks fail intake even when hidden, but direct loading ignores them", () => {
		for (const head of [null, false, "round", ["circle"], { shape: "egg" }]) {
			const input = face();
			input.geometry.body = { enabled: false };
			Object.assign(input.geometry.body, { head });
			expectRejected(input, "geometry.body.head");
			input.geometry.body.enabled = true;
			expect(load(input).headShape).toBe("fullscreen");
		}
	});
});

describe("meta.bodyPreset validation", () => {
	test("the art director can keep hands clear of a wide jaw without changing other cuts", () => {
		const input = face();
		input.meta.bodyPreset = { ...preset, gesture: 0, spread: .19 };
		const match = withBody(input, "match");
		expect(load(match)).toMatchObject({ bodyMotionGesture: 0, bodyArmsSpread: .19 });
		expect(withBody(match, "cloak").geometry.body).toEqual({ enabled: true, shape: "cloak", head: "circle" });
		expect(input.geometry.body).toBeUndefined();
	});

	test("all body shapes and arm styles are accepted and carried through Match", () => {
		for (const shape of BODY_SHAPES) {
			for (const arms of BODY_ARM_STYLES) {
				const input = face();
				input.meta.bodyPreset = { shape, arms, ...colors };
				expect(validatePack(input).ok).toBe(true);
				expect(withBody(input, "match").geometry.body).toMatchObject({ shape, arms: { style: arms } });
			}
		}
	});

	test("incomplete or malformed presets fail intake and never partially apply", () => {
		for (const bad of [
			null, [], "bud", colors, { shape: "bud" }, { ...preset, shape: "match" },
			{ ...preset, fill: "#abc" }, { ...preset, stroke: "#123456ff" }, { ...preset, accent: ["#123456"] },
			{ ...preset, arms: "wings" }, { ...preset, arms: { style: "leaf" } },
			{ ...preset, gesture: Number.POSITIVE_INFINITY }, { ...preset, gesture: -.1 }, { ...preset, gesture: 2.01 },
			{ ...preset, spread: "0.5" }, { ...preset, spread: 1.1 }, { ...preset, spread: null },
		]) {
			const input = face();
			Object.assign(input.meta, { bodyPreset: bad });
			expectRejected(input, "meta.bodyPreset");
			expect(bodyPreset(input)).toBeUndefined();
			expect(withBody(input, "match")).toEqual(input);
		}
	});
});
