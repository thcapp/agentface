import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAnticipationState, createBlinkState, createMicroState } from "../src/blink.js";
import { pupilVisible } from "../src/draw/pupils.js";
import { ARCHETYPES, generateFromArchetype, interpolatePacks } from "../src/face-generator.js";
import { applyFaceDefinition, createDefaultGeometry, normalizeFaceDefinition } from "../src/face-loader.js";
import { renderFaceStill } from "../src/index.js";
import { type InterpolationContext, createCurrentState, createTargetState, interpolate } from "../src/interpolation.js";
import { validatePack } from "../src/pack-resolver.js";
import { EMOTIONS, type FaceDefinition, STATES, type TargetState } from "../src/types.js";

const ROOT = resolve(import.meta.dir, "../../..");
const read = (path: string): FaceDefinition => JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));
const manifest = JSON.parse(readFileSync(resolve(ROOT, "faces/index.json"), "utf8"));
const bundled: FaceDefinition[] = [...manifest.official, ...manifest.community].map((item: { file: string }) => read(`faces/${item.file}`));

/** A copy of Classic with a pupil block, so each test starts from a real pack. */
function withPupil(pupil: Record<string, unknown>): FaceDefinition {
	const def = read("faces/community/classic.face.json");
	(def.geometry.eyes as Record<string, unknown>).pupil = { enabled: true, color: "#ff00ff", ...pupil };
	return def;
}

function load(def: FaceDefinition, geom = createDefaultGeometry()) {
	const copy = structuredClone(def);
	normalizeFaceDefinition(copy);
	applyFaceDefinition(copy, geom, {}, {});
	return geom;
}

describe("pupil visibility", () => {
	test("the loader reads visibleByState and visibleByEmotion, keeping only known keys and booleans", () => {
		const g = load(withPupil({
			visibleByState: { sleeping: false, thinking: true, dancing: false, idle: "no" },
			visibleByEmotion: { happy: false, sad: 0, bored: false },
		}));
		expect(g.pupilVisibleByState).toEqual({ sleeping: false, thinking: true });
		expect(g.pupilVisibleByEmotion).toEqual({ happy: false });
	});

	test("loading another face does not carry the maps over", () => {
		const g = load(withPupil({ visibleByState: { idle: false }, visibleByEmotion: { happy: false } }));
		load(withPupil({}), g);
		expect(g.pupilVisibleByState).toEqual({});
		expect(g.pupilVisibleByEmotion).toEqual({});
		load(read("faces/community/classic.face.json"), g);
		expect(g.pupilVisibleByState).toEqual({});
	});

	test("enabled is the master switch; an explicit state beats the primary emotion, which beats visible", () => {
		const g = load(withPupil({
			visibleByState: { idle: true, sleeping: false },
			visibleByEmotion: { happy: false, sad: true },
		}));
		expect(pupilVisible(g, "idle", "happy")).toBe(true);
		expect(pupilVisible(g, "sleeping", "sad")).toBe(false);
		expect(pupilVisible(g, "thinking", "happy")).toBe(false);
		expect(pupilVisible(g, "thinking", "sad")).toBe(true);
		expect(pupilVisible(g, "thinking", "neutral")).toBe(true);
		g.pupilEnabled = false;
		for (const s of STATES) for (const e of EMOTIONS) expect(pupilVisible(g, s, e)).toBe(false);
	});

	function rig(def: FaceDefinition, opts: Partial<TargetState>) {
		const g = load(def);
		const c = createCurrentState();
		const target = { ...createTargetState(), ...opts };
		const ctx: InterpolationContext = {
			activeState: target.state, activeEmotion: target.emotion, stateTime: 0, lastLookAtElapsed: 0,
			transitionElapsed: 1, reducedMotion: false, anticipation: createAnticipationState(),
		};
		const blink = { ...createBlinkState(), nextBlink: Number.POSITIVE_INFINITY };
		const micro = createMicroState();
		const tick = (n = 1) => { for (let i = 0; i < n; i++) interpolate(c, target, ctx, blink, micro, g, 1 / 60); };
		return { c, target, tick };
	}

	test("a face that loads hidden starts hidden, with no fade on the first frame", () => {
		const { c, tick } = rig(withPupil({ visibleByState: { idle: false } }), { state: "idle" });
		tick();
		expect(c.pupilShow).toBe(0);
	});

	test("changing state fades the pupil out and back in instead of popping", () => {
		const { c, target, tick } = rig(withPupil({ visibleByEmotion: { happy: false } }), { state: "idle" });
		tick();
		expect(c.pupilShow).toBe(1);
		target.emotion = "happy";
		tick(3);
		expect(c.pupilShow).toBeGreaterThan(0.05);
		expect(c.pupilShow).toBeLessThan(0.95);
		tick(120);
		expect(c.pupilShow).toBeLessThan(0.01);
		target.emotion = "neutral";
		tick(120);
		expect(c.pupilShow).toBeGreaterThan(0.99);
	});
});

describe("pupil validation", () => {
	const errors = (pupil: Record<string, unknown>) => {
		const r = validatePack(withPupil(pupil));
		return r.ok ? [] : r.errors;
	};

	test("every bundled face and every generated archetype passes", () => {
		for (const def of bundled) expect(validatePack(def)).toMatchObject({ ok: true });
		for (const a of ARCHETYPES)
			for (const v of [0, 0.5, 1]) expect(validatePack(generateFromArchetype(a, v))).toMatchObject({ ok: true });
	});

	test("accepts a full pupil block", () => {
		expect(errors({
			shape: "slit", size: 0.3, shiftX: 0.5, shiftY: 0.4, lookFollow: 0.9,
			visibleByState: { sleeping: false }, visibleByEmotion: { happy: false, sad: true },
		})).toEqual([]);
	});

	test("names the field that is wrong", () => {
		expect(errors({ visibleByState: { idle: "no" } })).toEqual(["geometry.eyes.pupil.visibleByState.idle must be true or false"]);
		expect(errors({ visibleByState: { dancing: false } })).toEqual(["geometry.eyes.pupil.visibleByState.dancing is not a state"]);
		expect(errors({ visibleByEmotion: { bored: false } })).toEqual(["geometry.eyes.pupil.visibleByEmotion.bored is not an emotion"]);
		expect(errors({ visibleByEmotion: [false] })).toEqual(["geometry.eyes.pupil.visibleByEmotion must be an object"]);
		expect(errors({ shape: "square" })).toEqual(["geometry.eyes.pupil.shape must be one of circle, slit, star, heart, diamond, cross, ring, flower, spiral, none"]);
		expect(errors({ color: "magenta" })).toEqual(["geometry.eyes.pupil.color must be a color like #4FC3F7"]);
		expect(errors({ enabled: "yes" })).toEqual(["geometry.eyes.pupil.enabled must be true or false"]);
		expect(errors({ size: Number.NaN })).toEqual(["geometry.eyes.pupil.size must be a finite number"]);
		expect(errors({ lookFollow: "1" })).toEqual(["geometry.eyes.pupil.lookFollow must be a finite number"]);
	});

	test("the published schema describes the visibility maps", () => {
		const schema = JSON.parse(readFileSync(resolve(ROOT, "protocol/v1/face.schema.json"), "utf8"));
		const pupil = schema.properties.geometry.properties.eyes.properties.pupil.properties;
		expect(pupil.visibleByState.propertyNames.enum).toEqual([...STATES]);
		expect(pupil.visibleByState.additionalProperties).toEqual({ type: "boolean" });
		expect(pupil.visibleByEmotion.propertyNames.enum).toEqual([...EMOTIONS]);
		expect(pupil.visibleByEmotion.additionalProperties).toEqual({ type: "boolean" });
	});
});

describe("generator keeps pupil and highlight choices", () => {
	const a = withPupil({ shape: "slit", color: "#112233", visibleByState: { sleeping: false }, visibleByEmotion: { happy: false } });
	(a.geometry.eyes as Record<string, unknown>).specular = { enabled: true, shape: "star", size: 0.2 };
	const b = generateFromArchetype(ARCHETYPES[0]);

	test("blending with a generated face keeps the nearer parent's shapes, colour and maps", () => {
		const near = interpolatePacks(a, b, 0.2).geometry.eyes;
		expect(near.pupil?.shape).toBe("slit");
		expect(near.pupil?.color).toBe("#112233");
		expect(near.pupil?.visibleByState).toEqual({ sleeping: false });
		expect(near.pupil?.visibleByEmotion).toEqual({ happy: false });
		expect(near.specular?.shape).toBe("star");
		const far = interpolatePacks(a, b, 0.8).geometry.eyes;
		expect(far.pupil?.shape).toBe(b.geometry.eyes.pupil?.shape);
		expect(far.pupil?.visibleByState).toBe(b.geometry.eyes.pupil?.visibleByState);
	});

	test("two explicit pupil colours blend; an unset colour stays unset", () => {
		const c = withPupil({ color: "#332211" });
		const mid = interpolatePacks(a, c, 0.5).geometry.eyes.pupil;
		expect(mid?.color).toMatch(/^#[0-9a-f]{6}$/i);
		expect(b.geometry.eyes.pupil?.color).toBeUndefined();
		expect(interpolatePacks(b, generateFromArchetype(ARCHETYPES[3]), 0.3).geometry.eyes.pupil?.color).toBeUndefined();
	});

	test("the blend is still a valid face", () => {
		for (const t of [0.2, 0.5, 0.8]) expect(validatePack(interpolatePacks(a, b, t))).toMatchObject({ ok: true });
	});
});

describe("still previews", () => {
	/** Counts fills while the pupil colour is the fill style. */
	function pupilFills(def: FaceDefinition, state: TargetState["state"], emotion: TargetState["emotion"]) {
		let style = "";
		let fills = 0;
		const ctx = new Proxy({} as Record<string, unknown>, {
			get: (_, key: string) => {
				if (key === "createRadialGradient" || key === "createLinearGradient") return () => ({ addColorStop() {} });
				if (key === "fill") return () => { if (style.toLowerCase() === "#ff00ff") fills++; };
				return () => undefined;
			},
			set: (_, key: string, value) => { if (key === "fillStyle") style = String(value); return true; },
		});
		const scope = globalThis as { Path2D?: unknown };
		const original = scope.Path2D;
		scope.Path2D = function () { return new Proxy({}, { get: () => () => undefined }); };
		try {
			renderFaceStill({ width: 200, height: 200, getContext: () => ctx } as unknown as HTMLCanvasElement, def, { state, emotion });
		} finally {
			scope.Path2D = original;
		}
		return fills;
	}

	test("a still honours the visibility maps", () => {
		const def = withPupil({ visibleByState: { thinking: false }, visibleByEmotion: { happy: false } });
		expect(pupilFills(def, "idle", "neutral")).toBe(2);
		expect(pupilFills(def, "thinking", "neutral")).toBe(0);
		expect(pupilFills(def, "idle", "happy")).toBe(0);
	});
});
