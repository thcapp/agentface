import { expect, test } from "bun:test";
import { createAnticipationState, createBlinkState, createMicroState } from "../src/blink.js";
import { inkContour } from "../src/draw/eye-shapes.js";
import { computeEyeFrame } from "../src/draw/eyes.js";
import { computeSpecularCenter, fitInkMark, inkPupilRadius } from "../src/draw/speculars.js";
import {
	applyFaceDefinition,
	createDefaultGeometry,
	normalizeFaceDefinition,
} from "../src/face-loader.js";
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
normalizeFaceDefinition(classic);

function rig(opts: Partial<TargetState>, reducedMotion = false) {
	const g = createDefaultGeometry();
	applyFaceDefinition(classic, g, {}, {});
	const c = createCurrentState();
	const target = { ...createTargetState(), ...opts };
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
	const eye = (side: number) =>
		computeEyeFrame(side, c, 1, 0, g.eyeY, g.eyeSpacing, g.eyeW, g.eyeH, g);
	function tick(count = 1) {
		for (let i = 0; i < count; i++) interpolate(c, target, ctx, blink, micro, g, 1 / 60);
	}
	return { tick, eye, ctx, blink, c, g, target };
}

test("both edges of every glint stay within the tilted lid, including the lifted smiling lower lid", () => {
	for (const w of [4, 30, 80])
		for (const h of [5, 31, 80]) {
			for (const slope of [0, 0.12, -0.29, 0.4, -0.6])
				for (const squint of [0, 0.27, 0.65, 0.8]) {
					const lower = h * (1 - squint * 0.7);
					const { top, bottom, seam } = inkContour(h, lower, slope);
					const rx = Math.min(w * 0.32, (bottom - top) * 0.18);
					const ry = Math.min(rx * 1.16, (bottom - top) * 0.2);
					for (const x of [0, 0.65, 1])
						for (const y of [0, 0.325, 1]) {
							const p = computeSpecularCenter(
								"ink",
								0,
								0,
								w,
								h,
								lower,
								1 - 2 * x,
								1 - 2 * y,
								x,
								y,
								1,
								rx,
								ry,
								slope,
							);
							for (const edge of [p.x - rx, p.x, p.x + rx]) {
								const arc = Math.sqrt(1 - (edge / w) ** 2);
								expect(p.y - ry).toBeGreaterThan(seam + (top - seam) * arc);
								expect(p.y + ry).toBeLessThan(seam + (bottom - seam) * arc);
							}
						}
				}
		}
});

test("a large pupil still fits when a tall eye's smiling lower lid rises above its seam", () => {
	for (const w of [4, 15, 80])
		for (const h of [5, 24, 80]) {
			for (const slope of [0, 0.3, 0.6])
				for (const squint of [0, 0.5, 0.8]) {
					const lower = h * (1 - squint * 0.7);
					const { top, bottom, seam } = inkContour(h, lower, slope);
					const r = Math.min(w * 0.75, (bottom - top) * 0.33, inkPupilRadius(w, h, lower, slope));
					expect(r).toBeGreaterThan(0);
					for (const dir of [-1, 0, 1]) {
						const { x, y } = fitInkMark(w, h, lower, slope, w * dir, h * dir, r, r);
						for (const edge of [x - r, x, x + r]) {
							const arc = Math.sqrt(1 - (edge / w) ** 2);
							expect(y - r).toBeGreaterThan(seam + (top - seam) * arc);
							expect(y + r).toBeLessThan(seam + (bottom - seam) * arc);
						}
					}
				}
		}
});

test("a wink does not become two shut eyes when a blink is due", () => {
	for (const opts of [{ emotion: "playful" as const }, { winkRight: 1 }]) {
		const { tick, eye, blink } = rig(opts);
		tick(36);
		blink.nextBlink = 0;
		for (let i = 0; i < 28; i++) {
			tick();
			expect(eye(1).effectiveLid).toBeLessThan(0.02);
			expect(eye(-1).effectiveLid).toBeGreaterThan(0.65);
		}
	}
});

test("a gaze command takes priority over directed glances, with less travel for a separate pupil", () => {
	const { tick, eye, target, c, ctx, g } = rig({ state: "thinking" });
	tick(75);
	expect(c.lookY).toBeLessThan(-0.5);
	target.lookX = -1;
	target.lookY = 1;
	ctx.lastLookAtElapsed = 0;
	tick(220);
	expect(c.lookX).toBeCloseTo(-1, 5);
	expect(c.lookY).toBeCloseTo(1, 5);
	const d = g.eyeSpacing - eye(1).ex;
	expect(d).toBeGreaterThan(0.025);
	g.pupilEnabled = true;
	expect(g.eyeSpacing - eye(1).ex).toBeLessThan(d / 2);
	g.lockEyes = true;
	expect(eye(1).ex).toBe(g.eyeSpacing);
});

test("only round ink eyes slide to follow a gaze; squinted, tilted or winking eyes stay put", () => {
	const travel = (opts: Partial<TargetState>) => {
		const { tick, eye, target, ctx, g } = rig(opts);
		g.microEnabled = false;
		target.lookX = 1;
		target.lookY = 1;
		ctx.lastLookAtElapsed = 0;
		tick(240);
		return [-1, 1].map(side => {
			const { ex, eyeY } = eye(side);
			const rest = rig(opts);
			rest.g.microEnabled = false;
			rest.tick(240);
			const still = rest.eye(side);
			return Math.hypot(ex - still.ex, eyeY - still.eyeY);
		});
	};
	for (const round of [{}, { emotion: "excited" as const }, { state: "listening" as const }])
		for (const d of travel(round)) expect(d).toBeGreaterThan(0.012);
	for (const shaped of [
		{ state: "speaking" as const, emotion: "happy" as const },
		{ emotion: "proud" as const },
		{ emotion: "sad" as const },
		{ emotion: "determined" as const },
		{ emotion: "frustrated" as const },
		{ state: "alert" as const, emotion: "concerned" as const },
		{ state: "listening" as const, emotion: "playful" as const },
	])
		for (const d of travel(shaped)) expect(d).toBeLessThan(0.001);
});

test("the ends of a live emotion blend include the second feeling's motion", () => {
	const mixed = rig({ emotion: "excited", emotionSecondary: "skeptical", emotionBlend: 1 });
	const pure = rig({ emotion: "skeptical" });
	mixed.g.microEnabled = false;
	pure.g.microEnabled = false;
	for (let frame = 0; frame < 120; frame++) {
		mixed.tick();
		pure.tick();
		for (const key of [
			"eyeScaleL",
			"eyeScaleR",
			"browLeft",
			"browRight",
			"tilt",
			"mouthOpen",
		] as const) {
			expect(mixed.c[key]).toBeCloseTo(pure.c[key], 8);
		}
	}
});

test("motion has a bounded impulse, not a pixel shake, and respects reduced motion", () => {
	for (const reduced of [false, true]) {
		const { tick, c } = rig({ state: "alert" }, reduced);
		let peak = 1;
		for (let i = 0; i < 100; i++) {
			tick();
			expect(c.shake).toBe(0);
			peak = Math.max(peak, c.bounce);
		}
		if (reduced) expect(peak).toBe(1);
		else expect(peak).toBeGreaterThan(1.03);
		expect(peak).toBeLessThanOrEqual(1.06);
		expect(c.bounce).toBeCloseTo(1, 6);
	}
});
