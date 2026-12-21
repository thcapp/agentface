import { describe, expect, test } from "bun:test";
import { bodyErrors } from "../src/body-validation.js";
import { applyFaceDefinition, createDefaultGeometry } from "../src/face-loader.js";
import { BODY_ARM_STYLES, BODY_SHAPES } from "../src/options.js";
import { parsePackRef, resolvePack, validatePack } from "../src/pack-resolver.js";
import type { FaceDefinition } from "../src/types.js";

function pack(body?: unknown, colors?: unknown) {
	return {
		meta: { name: "Test outfit" },
		geometry: {
			eyes: { style: "oval", baseWidth: 0.04, baseHeight: 0.12, spacing: 0.16 },
			mouth: { style: "curve", width: 0.12 },
			body,
		},
		palette: { states: {}, body: colors },
	};
}

describe("body validation", () => {
	test("both blocks are optional; validation never fills in defaults", () => {
		for (const input of [pack(), pack({}), pack({ enabled: false }), pack(undefined, { accent: "#FbA041" })]) {
			const before = structuredClone(input);
			expect(validatePack(input).ok).toBe(true);
			expect(input).toEqual(before);
		}
		for (const shape of BODY_SHAPES) {
			for (const style of BODY_ARM_STYLES) expect(bodyErrors({ shape, arms: { style } }, {})).toEqual([]);
		}
	});

	test("accepts inclusive endpoints, zeroes and signed offsets", () => {
		expect(bodyErrors({
			anchor: { x: -1, y: 1 }, width: 0.05, height: 1, radius: 0,
			neck: { enabled: true, width: 0, height: 0.5, offsetY: -0.8 },
			shoulders: { width: 1.2, slope: -0.5, thickness: 0.5 },
			arms: { enabled: false, spread: 1, drop: 1, bend: -0.5, thickness: 0 },
			motion: { idleSwayRate: 8, gesture: 2, tiltFollow: 0 },
			constraints: { maxTilt: 0.5, maxShiftX: 0, maxShiftY: 0.5 },
		}, { shadowAlpha: 0, shadow: "#000000" })).toEqual([]);
	});

	test("rejects malformed blocks, even on disabled bodies", () => {
		for (const bad of [null, false, 0, [], "cloak"]) {
			expect(bodyErrors(bad, bad)).toEqual(["geometry.body must be an object", "palette.body must be an object"]);
			for (const key of ["anchor", "neck", "shoulders", "arms", "motion", "constraints"]) {
				expect(bodyErrors({ enabled: false, [key]: bad }, undefined)).toEqual([`geometry.body.${key} must be an object`]);
			}
		}
	});

	test("rejects unknown keys, including names inherited by ordinary objects", () => {
		for (const key of ["extra", "__proto__", "toString", "constructor"]) {
			const unknown = { [key]: 0 };
			expect(bodyErrors({ ...unknown, arms: unknown }, unknown)).toEqual([
				`geometry.body.${key} is not allowed`,
				`geometry.body.arms.${key} is not allowed`,
				`palette.body.${key} is not allowed`,
			]);
		}
	});

	test("reports every invalid field, without coercing values", () => {
		const errors = bodyErrors({
			enabled: 1, shape: "cape", width: Number.NaN, anchor: { x: -1.1 },
			neck: { enabled: "true" }, shoulders: { thickness: 0.51 },
			arms: { style: "string", bend: Number.POSITIVE_INFINITY }, motion: { gesture: 2.01, idleSway: "0" },
			constraints: { maxShiftY: -0.1 },
		}, { fill: "red", shadowAlpha: 1.01 });
		expect(errors.map((error) => error.split(" ")[0])).toEqual([
			"geometry.body.enabled", "geometry.body.shape", "geometry.body.width", "geometry.body.anchor.x",
			"geometry.body.neck.enabled", "geometry.body.shoulders.thickness", "geometry.body.arms.style",
			"geometry.body.arms.bend", "geometry.body.motion.gesture", "geometry.body.motion.idleSway",
			"geometry.body.constraints.maxShiftY", "palette.body.fill", "palette.body.shadowAlpha",
		]);
	});

	test("colors must be six hex digits, including for palette-only overrides", () => {
		for (const key of ["fill", "stroke", "neck", "arms", "accent", "shadow"]) {
			for (const bad of ["#fff", "#111111ff", "112233", "#gg0000", null, ["#123456"]]) {
				expect(bodyErrors(undefined, { [key]: bad })[0]).toStartWith(`palette.body.${key} `);
			}
		}
	});

	test("snapshots and gallery reject what direct application safely defaults", async () => {
		const input = pack({ motion: { idleSway: "0", tiltFollow: 0 } }, { accent: "#oops" });
		expect(parsePackRef(input)).toBeNull();
		expect(parsePackRef({ kind: "snapshot", pack: input })).toBeNull();
		const result = await resolvePack({ kind: "gallery", id: "sample" }, {
			builtin: async () => null, gallery: async () => ({ pack: input }),
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toContain("geometry.body.motion.idleSway");
			expect(result.error).toContain("palette.body.accent");
		}

		const defaults = createDefaultGeometry();
		const g = createDefaultGeometry();
		applyFaceDefinition(input as FaceDefinition, g, {}, {});
		expect(g.bodyMotionIdleSway).toBe(defaults.bodyMotionIdleSway);
		expect(g.bodyMotionTiltFollow).toBe(0);
		expect(g.bodyAccentColor).toBe(defaults.bodyAccentColor);
	});
});
