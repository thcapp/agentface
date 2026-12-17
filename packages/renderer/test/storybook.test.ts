import { expect, test } from "bun:test";
import { createAnticipationState, createBlinkState, createMicroState } from "../src/blink.js";
import {
	applyFaceDefinition,
	createDefaultGeometry,
	normalizeFaceDefinition,
} from "../src/face-loader.js";
import { EMOTIONS, FaceRenderer, STATES, VISEMES } from "../src/index.js";
import {
	type InterpolationContext,
	createCurrentState,
	createTargetState,
	interpolate,
} from "../src/interpolation.js";
import type { FaceDefinition, TargetState } from "../src/types.js";

const classic: FaceDefinition = await Bun.file(
	`${import.meta.dir}/../../../faces/community/classic.face.json`,
).json();

function rig(update: Partial<TargetState>, reducedMotion = true) {
	const definition = structuredClone(classic);
	const geom = createDefaultGeometry();
	normalizeFaceDefinition(definition);
	applyFaceDefinition(definition, geom, {}, {});
	const ctx: InterpolationContext = {
		activeState: "idle",
		activeEmotion: "neutral",
		stateTime: 0,
		lastLookAtElapsed: 0,
		transitionElapsed: 1,
		reducedMotion,
		anticipation: createAnticipationState(),
	};
	const blink = { ...createBlinkState(), nextBlink: Number.POSITIVE_INFINITY };
	const micro = createMicroState();
	const current = createCurrentState();
	const target = { ...createTargetState(), ...update };
	function step(dt = 1 / 60, frames = 1) {
		for (let i = 0; i < frames; i++) interpolate(current, target, ctx, blink, micro, geom, dt);
		return current;
	}
	return { geom, target, blink, ctx, step };
}
const settle = (update: Partial<TargetState>) => rig(update).step(0.1, 60);

test("all expressions release to the underlying action, including a capped frown", () => {
	for (const state of STATES) {
		const base = settle({ state });
		for (const emotion of EMOTIONS) {
			const off = settle({ state, emotion, intensity: 0 });
			for (const key of [
				"mouthOpen",
				"happiness",
				"squint",
				"eyeScaleL",
				"tilt",
				"winkR",
			] as const) {
				expect(off[key], `${state}/${emotion}: ${key}`).toBeCloseTo(base[key], 8);
			}
			expect(off.lipRound).toBeCloseTo(base.lipRound ?? Number.NaN, 8);
			expect(off.lipTeeth).toBeCloseTo(base.lipTeeth ?? Number.NaN, 8);
			expect(off.lipFill).toBeCloseTo(base.lipFill ?? Number.NaN, 8);
			const on = settle({ state, emotion });
			expect(Object.values(on).every(Number.isFinite)).toBe(true);
			if (state === "sleeping") expect(on.lidTop + (on.lipFill ?? Number.NaN)).toBeLessThan(0.001);
		}
	}
});

test("two feelings interpolate completed mouths, not the minimum and maximum constraints", () => {
	const a = settle({ state: "reacting", emotion: "excited" });
	const b = settle({ state: "reacting", emotion: "concerned" });
	expect(a.happiness).toBeGreaterThan(0);
	expect(b.happiness).toBeLessThan(-0.3);
	for (const blend of [0, 0.25, 0.5, 0.75, 1]) {
		const c = settle({
			state: "reacting",
			emotion: "excited",
			emotionSecondary: "concerned",
			emotionBlend: blend,
		});
		expect(c.mouthOpen).toBeCloseTo(a.mouthOpen * (1 - blend) + b.mouthOpen * blend, 6);
	}
});

test("a speaking frown can open, close during a loud consonant, and return to a quiet resting pose", () => {
	const r = rig({ state: "speaking", emotion: "sad", amplitude: 1 });
	const c = r.step(1 / 60, 60);
	expect(c.mouthOpen).toBeGreaterThan(0.9);
	expect(c.happiness).toBeLessThan(0);
	r.target.viseme = "closed";
	expect(r.step(1 / 60, 6).mouthOpen).toBeLessThan(0.01);
	r.target.amplitude = 0;
	r.target.viseme = "wide";
	expect(r.step(1 / 60, 8).mouthOpen).toBeGreaterThan(0.2);
	r.target.viseme = undefined;
	expect(r.step(1 / 60, 16).mouthOpen).toBeLessThan(0.01);
});

test("lip timing respects the physical stop and doesn't replace the acting pose", () => {
	const r = rig({ state: "puzzled", emotion: "concerned", articulating: true, amplitude: 1 });
	r.geom.mouthOpenMax = 0.56;
	for (const viseme of VISEMES) {
		r.target.viseme = viseme;
		const c = r.step(1 / 60, 45);
		expect(r.ctx.activeState).toBe("puzzled");
		expect(r.ctx.activeEmotion).toBe("concerned");
		expect(c.mouthOpen).toBeLessThanOrEqual(0.56);
		expect(c.lipFill).toBeCloseTo(1);
		expect(c.lipPurse).toBeCloseTo(viseme === "purse" ? 1 : 0);
		expect(c.lipTongue).toBeCloseTo(viseme === "tongue" ? 1 : 0);
		if (viseme === "round") expect(c.lipRound).toBeCloseTo(1);
		if (viseme === "teeth") expect(c.lipTeeth).toBeCloseTo(1);
	}
});

test("visemes are local to live Storybook speech, and never survive a reset or replacement", () => {
	const f = new FaceRenderer({
		canvas: { getContext: () => ({}) } as unknown as HTMLCanvasElement,
	});
	f.loadFace(classic);
	f.setViseme("open");
	expect(f.getState().viseme).toBeUndefined();
	f.setArticulation(true);
	f.setViseme("wide");
	expect(f.getState().viseme).toBe("wide");
	f.setArticulation(false);
	expect(f.getState().viseme).toBeUndefined();
	f.setState({ state: "speaking" });
	f.setViseme("round");
	expect(f.getState().viseme).toBe("round");
	f.setState({ state: "idle" });
	expect(f.getState().viseme).toBeUndefined();
	f.setState({ state: "speaking" });
	f.setViseme("teeth");
	f.loadFace(classic);
	expect(f.getState().viseme).toBeUndefined();
	f.setViseme("open");
	f.setState({ type: "reset" });
	expect(f.getState().viseme).toBeUndefined();
	f.resetFace();
	f.setState({ state: "speaking" });
	f.setViseme("open");
	expect(f.getState().viseme).toBeUndefined();
});
