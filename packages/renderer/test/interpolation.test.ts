import { describe, expect, test } from "bun:test";
import { createAnticipationState, createBlinkState, createMicroState } from "../src/blink.js";
import { createDefaultGeometry } from "../src/face-loader.js";
import { interpolate, type InterpolationContext } from "../src/interpolation.js";
import { dlerp } from "../src/math.js";
import type { CurrentState, TargetState } from "../src/types.js";

function makeCurrent(): CurrentState {
	return {
		amplitude: 0,
		lookX: 0,
		lookY: 0,
		mouthOpen: 0,
		browLeft: 0,
		browRight: 0,
		lidTop: 1,
		shake: 0,
		breathe: 0,
		pulse: 0,
		happiness: 0,
		confusion: 0,
		eyeScaleL: 1,
		eyeScaleR: 1,
		tilt: 0,
		bounce: 1,
		blushAlpha: 0,
		winkL: 0,
		winkR: 0,
		squint: 0,
		mouthWidth: 0,
		mouthAsymmetry: 0,
		eyeSlopeL: 0,
		eyeSlopeR: 0,
	};
}

function makeTarget(): TargetState {
	return {
		state: "thinking",
		emotion: "neutral",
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
	};
}

describe("interpolate", () => {
	function fixture(reducedMotion = true) {
		const current = makeCurrent();
		const target = { ...makeTarget(), state: "idle" as const } as TargetState;
		const geom = createDefaultGeometry();
		const ctx: InterpolationContext = {
			activeState: "idle", activeEmotion: "neutral", stateTime: 0,
			lastLookAtElapsed: 0, transitionElapsed: 1, reducedMotion,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		blink.nextBlink = 1000;
		const micro = createMicroState();
		const step = (frames = 240, dt = 1 / 120) => {
			for (let i = 0; i < frames; i++) interpolate(current, target, ctx, blink, micro, geom, dt);
		};
		return { current, target, geom, ctx, micro, step };
	}

	test("a fitted body keeps breathing across state changes without changing portrait timing", () => {
		for (const hz of [30, 60, 120]) {
			const { current, target, geom, step, ctx } = fixture(false);
			geom.bodyEnabled = true;
			step(hz, 1 / hz);
			let phase = 1.5;
			for (const state of ["thinking", "speaking", "listening", "sleeping", "idle"] as const) {
				target.state = state;
				const before = current.breathe;
				step(1, 1 / hz);
				phase += (state === "sleeping" ? .8 : 1.5) / hz;
				expect(Math.abs(current.breathe - before)).toBeLessThan(.76 / hz);
				expect(current.breathe).toBeCloseTo(.5 + .5 * Math.sin(phase), 9);
				expect(ctx.stateTime).toBeCloseTo(1 / hz, 9);
			}
			ctx.reducedMotion = true;
			step(hz, 1 / hz);
			expect(current.breathe).toBe(.5);
			ctx.reducedMotion = false;
			step(1, 1 / hz);
			expect(current.breathe).toBeCloseTo(.5 + .5 * Math.sin(1.5 / hz), 9);
			geom.bodyEnabled = false;
			target.state = "thinking";
			step(1, 1 / hz);
			expect(current.breathe).toBeCloseTo(.5 + .5 * Math.sin(1.5 / hz), 9);
		}
	});

	test("invalid frame deltas cannot poison body motion or expression clocks", () => {
		const { current, geom, ctx, step } = fixture(false);
		geom.bodyEnabled = true;
		step(30);
		const before = structuredClone({ current, ctx });
		for (const dt of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]) step(1, dt);
		expect({ current, ctx }).toEqual(before);
		step(1);
		expect(Number.isFinite(current.bodyPose?.sway)).toBe(true);
		expect(current.breathe).toBeGreaterThan(before.current.breathe);
	});

	test("speech articulation keeps the original pose, respects jaw bounds and releases", () => {
		const a = fixture(), b = fixture();
		for (const f of [a, b]) {
			f.target.state = "puzzled";
			f.target.emotion = "sad";
			f.target.amplitude = 1;
			f.geom.mouthOpenMax = 0.52;
		}
		a.target.articulating = true;
		a.step();
		b.step();
		expect(a.current.mouthOpen).toBeCloseTo(0.52, 4);
		expect(b.current.mouthOpen).toBeLessThan(0.2);
		expect({ ...a.current, mouthOpen: 0 }).toEqual({ ...b.current, mouthOpen: 0 });
		expect(a.ctx.activeState).toBe("puzzled");
		expect(a.ctx.stateTime).toBe(b.ctx.stateTime);
		a.target.amplitude = b.target.amplitude = 0;
		a.step();
		b.step();
		expect(a.current.mouthOpen).toBeCloseTo(a.geom.speakBase, 5);
		a.target.articulating = false;
		a.step();
		b.step();
		expect(a.current.mouthOpen).toBeCloseTo(b.current.mouthOpen, 5);
	});

	test("pauses and quiet syllables stay on the audio envelope until articulation ends", () => {
		for (const emotion of ["sad", "excited", "neutral"] as const) {
			const { target, geom, current, step } = fixture();
			geom.speakBase = 0;
			geom.mouthOpenMax = 0.8;
			target.state = "reacting";
			target.emotion = emotion;
			step();
			const rest = current.mouthOpen;
			target.articulating = true;
			for (const amplitude of [1, 0.7, 0.3, 0.04, 0.01, 0]) {
				target.amplitude = amplitude;
				step();
				expect(current.mouthOpen).toBeCloseTo(0.8 * amplitude, 5);
			}
			target.articulating = false;
			step();
			expect(current.mouthOpen).toBeCloseTo(rest, 5);
		}
	});

	test("Storybook respects the speaking floor even on a held action, except on a closed consonant", () => {
		const { target, geom, current, step } = fixture();
		geom.mouthStyle = "storybook";
		geom.speakBase = 0.1;
		target.state = "alert";
		target.articulating = true;
		target.amplitude = 0;
		step();
		expect(current.mouthOpen).toBeCloseTo(0.1, 5);
		target.viseme = "closed";
		target.amplitude = 0.8;
		step();
		expect(current.mouthOpen).toBeCloseTo(0, 5);
	});

	test("changing actions interpolates from the displayed expression, not a neutral frame", () => {
		for (const hz of [30, 60, 120]) {
			const { current, target, geom, step } = fixture();
			target.emotion = "happy";
			geom.lockBrows = true; // Isolate the authored brow targets from anticipation.
			geom.stateOverrides.idle = { confusion: 0.4, brows: [-0.4, 0.2] };
			geom.stateOverrides.listening = { confusion: 0.6, brows: [-0.6, 0.4] };
			step(5 * hz, 1 / hz);
			const before = { ...current };
			target.state = "listening";
			step(1, 1 / hz);
			const first = { ...current };
			step(5 * hz, 1 / hz);
			expect(current.happiness).toBeGreaterThan(before.happiness);
			const speeds = {
				happiness: geom.lerpHappiness, confusion: geom.lerpConfusion,
				browLeft: geom.lerpBrows, browRight: geom.lerpBrows,
			};
			for (const key of Object.keys(speeds) as (keyof typeof speeds)[]) {
				expect(first[key]).toBeCloseTo(dlerp(before[key], current[key], speeds[key] * 1.5, 1 / hz), 10);
			}
		}
	});

	test("reduced motion holds a visible cue without pulsing or freezing the action clock", () => {
		const { current, target, ctx, step } = fixture();
		for (const state of ["thinking", "working", "waiting", "loading"] as const) {
			target.state = state;
			ctx.reducedMotion = true;
			step(120);
			expect(current.pulse).toBe(1);
			step(120);
			expect(current.pulse).toBe(1);
			expect(ctx.stateTime).toBeCloseTo(2, 10);
			ctx.reducedMotion = false;
			step(1);
			expect(current.pulse).toBeLessThan(1);
		}
		ctx.reducedMotion = true;
		target.state = "idle";
		step(1);
		expect(current.pulse).toBe(0);
	});

	test("preserves neutral zero and exact authored pose values", () => {
		const { current, geom, step } = fixture();
		geom.stateOverrides.idle = { mouth: 0, lid: 1, eyeScale: [1, 1] };
		step();
		expect(current.confusion).toBe(0);
		expect(current.squint).toBe(0);
		expect(current.blushAlpha).toBe(0);
		expect(current.mouthOpen).toBe(0);
		expect(current.eyeScaleL).toBe(1);
		expect(current.eyeScaleR).toBe(1);
		expect(current.lidTop).toBe(1);
	});

	test("keeps fixed constraints finite through anticipation and fast transitions", () => {
		const { current, target, geom, step } = fixture(false);
		geom.eyeScaleMin = geom.eyeScaleMax = 1;
		geom.browMin = geom.browMax = 0;
		geom.mouthOpenMin = geom.mouthOpenMax = 0;
		geom.mouthWidthMin = geom.mouthWidthMax = 0;
		geom.animSpeed = 1.4;
		geom.lerpMouth = geom.lerpBrows = geom.lerpEyeScale = 1;
		for (const state of ["alert", "speaking", "thinking", "idle"] as const) {
			target.state = state;
			target.emotion = "excited";
			target.amplitude = 1;
			for (let frame = 0; frame < 40; frame++) {
				step(1);
				expect(Object.values(current).every(Number.isFinite)).toBe(true);
				expect(current.eyeScaleL).toBe(1);
				expect(current.browLeft).toBe(0);
				expect(current.mouthOpen).toBe(0);
				expect(current.mouthWidth).toBe(0);
			}
		}
	});

	test("applies feature locks after gaze, coupling, and emotion idle motion", () => {
		const { current, target, geom, step } = fixture(false);
		geom.lockEyes = geom.lockBrows = geom.lockMouth = true;
		geom.stateOverrides.idle = { mouth: 0, brows: [0, 0], eyeScale: [1, 1] };
		target.lookX = 1;
		target.lookY = -1;
		target.emotion = "playful";
		step(600);
		expect(current.eyeScaleL).toBe(1);
		expect(current.eyeScaleR).toBe(1);
		expect(current.eyeSlopeL).toBe(0);
		expect(current.eyeSlopeR).toBe(0);
		expect(current.browLeft).toBe(0);
		expect(current.browRight).toBe(0);
		expect(current.mouthOpen).toBe(0);
	});

	test("directed glances wait for both gaze axes to return to center", () => {
		for (const state of ["thinking", "waiting"] as const) {
			for (const [x, y] of [[-1, 1], [0, 0.5], [0.5, 0]]) {
				const { current, target, ctx, step } = fixture(false);
				target.state = state;
				target.lookX = x;
				target.lookY = y;
				step(4 * 60, 1 / 60); // Both auto-glances would be active here.
				expect(current.lookX).toBeCloseTo(x, 4);
				expect(current.lookY).toBeCloseTo(y, 4);
				target.lookX = target.lookY = 0;
				ctx.lastLookAtElapsed = 0;
				step(90, 1 / 60);
				expect(Math.hypot(current.lookX, current.lookY)).toBeLessThan(0.02);
				step(14.5 * 60, 1 / 60); // At 20 s both automatic glances are active again.
				expect(Math.hypot(current.lookX, current.lookY)).toBeGreaterThan(0.1);
			}
		}
	});

	test("does not accumulate micro-expression offsets into persistent gaze", () => {
		const { current, target, micro, step } = fixture(false);
		target.lookX = 0.95;
		target.lookY = -0.95;
		micro.nextJitter = micro.nextGlance = 0;
		const command = structuredClone(target);
		step(1200);
		expect(target).toEqual(command);
		expect(Math.abs(current.lookX)).toBeLessThanOrEqual(1);
		expect(Math.abs(current.lookY)).toBeLessThanOrEqual(1);
		target.state = "thinking";
		step(600);
		expect(target.lookX).toBe(command.lookX);
		expect(target.lookY).toBe(command.lookY);
	});

	test("uses geometry eyeStateScales for base state eye targets", () => {
		const geom = createDefaultGeometry();
		geom.eyeStateScales.thinking = [0.65, 1.35];

		const current = makeCurrent();
		const target = makeTarget();
		const ctx = {
			activeState: "idle" as const,
			activeEmotion: "neutral" as const,
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: true,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		const micro = createMicroState();

		for (let i = 0; i < 30; i++) {
			interpolate(current, target, ctx, blink, micro, geom, 1 / 60);
		}

		expect(current.eyeScaleL).toBeLessThan(0.95);
		expect(current.eyeScaleR).toBeGreaterThan(1.05);
	});

	test("applies state overrides from geometry", () => {
		const geom = createDefaultGeometry();
		geom.stateOverrides.idle = { mouth: 0.4, brows: [0.2, 0.2] };

		const current = makeCurrent();
		const target = { ...makeTarget(), state: "idle" as const };
		const ctx = {
			activeState: "thinking" as const,
			activeEmotion: "neutral" as const,
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: true,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		const micro = createMicroState();

		for (let i = 0; i < 30; i++) {
			interpolate(current, target, ctx, blink, micro, geom, 1 / 60);
		}

		expect(current.mouthOpen).toBeGreaterThan(0.2);
		expect(current.browLeft).toBeGreaterThan(0.05);
	});

	test("applies emotion delta overrides from geometry", () => {
		const geom = createDefaultGeometry();
		geom.emotionOverrides.happy = { happiness: -0.8 };

		const current = makeCurrent();
		const target = { ...makeTarget(), state: "idle" as const, emotion: "happy" as const };
		const ctx = {
			activeState: "idle" as const,
			activeEmotion: "neutral" as const,
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: true,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		const micro = createMicroState();

		for (let i = 0; i < 30; i++) {
			interpolate(current, target, ctx, blink, micro, geom, 1 / 60);
		}

		expect(current.happiness).toBeLessThan(0);
	});

	test("respects feature locks for eyes, mouth, and brows", () => {
		const geom = createDefaultGeometry();
		geom.lockEyes = true;
		geom.lockMouth = true;
		geom.lockBrows = true;
		geom.eyeStateScales.alert = [1.4, 1.4];

		const current = makeCurrent();
		const target = { ...makeTarget(), state: "alert" as const, emotion: "excited" as const, amplitude: 1 };
		const ctx = {
			activeState: "idle" as const,
			activeEmotion: "neutral" as const,
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: true,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		const micro = createMicroState();

		for (let i = 0; i < 30; i++) interpolate(current, target, ctx, blink, micro, geom, 1 / 60);

		// Eyes still follow state baseline when locked.
		expect(current.eyeScaleL).toBeGreaterThan(1.1);
		// Mouth lock prevents large excited/alert openness.
		expect(current.mouthOpen).toBeLessThan(0.75);
		// Brow lock prevents exaggerated emotion offsets.
		expect(Math.abs(current.browLeft)).toBeLessThan(0.9);
	});

	test("applies geometry constraints to eye, mouth, and brow ranges", () => {
		const geom = createDefaultGeometry();
		geom.eyeScaleMin = 0.95;
		geom.eyeScaleMax = 1.05;
		geom.mouthOpenMin = 0;
		geom.mouthOpenMax = 0.2;
		geom.browMin = -0.1;
		geom.browMax = 0.1;
		geom.mouthWidthMin = -0.05;
		geom.mouthWidthMax = 0.05;

		const current = makeCurrent();
		const target = { ...makeTarget(), state: "alert" as const, emotion: "frustrated" as const, amplitude: 1 };
		const ctx = {
			activeState: "idle" as const,
			activeEmotion: "neutral" as const,
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: true,
			anticipation: createAnticipationState(),
		};
		const blink = createBlinkState();
		const micro = createMicroState();

		for (let i = 0; i < 30; i++) interpolate(current, target, ctx, blink, micro, geom, 1 / 60);

		expect(current.eyeScaleL).toBeLessThanOrEqual(1.06);
		expect(current.eyeScaleL).toBeGreaterThanOrEqual(0.94);
		expect(current.mouthOpen).toBeLessThanOrEqual(0.22);
		expect(current.browLeft).toBeLessThanOrEqual(0.12);
		expect(current.browLeft).toBeGreaterThanOrEqual(-0.12);
	});
});
