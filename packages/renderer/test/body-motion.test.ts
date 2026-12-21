import { describe, expect, test } from "bun:test";
import { bodyGeometry } from "../src/body.js";
import { armPose, bodyFrame, wristAngle } from "../src/body-fit.js";
import { updateBodyPose } from "../src/body-motion.js";
import { createDefaultGeometry } from "../src/face-loader.js";
import { createCurrentState, createTargetState, interpolate } from "../src/interpolation.js";
import { FaceRenderer, type FaceDefinition } from "../src/index.js";

function rig(hz = 60) {
	const c = createCurrentState();
	const t = createTargetState();
	const g = { ...createDefaultGeometry(), ...bodyGeometry({ shape: "hoodie" }) };
	function step(seconds: number, reduced = false) {
		for (let i = 0; i < Math.round(seconds * hz); i++) updateBodyPose(c, t, g, 1 / hz, reduced);
		if (!c.bodyPose) throw new Error("Missing body pose");
		return { ...c.bodyPose };
	}
	return { c, t, g, step };
}

describe("body motion", () => {
	test("thinking and listening lead with opposite hands; zero gesture pins the wrist", () => {
		const { t, g, step } = rig();
		t.state = "thinking";
		const a = step(1);
		expect(a.right).toBeGreaterThan(a.left + .3);
		expect(armPose(g, a.right).y).toBeLessThan(armPose(g, a.left).y);
		t.state = "listening";
		const b = step(1);
		expect(b.left).toBeGreaterThan(b.right + .2);
		g.bodyMotionGesture = 0;
		expect(armPose(g, a.right)).toEqual(armPose(g, a.left));
	});

	test("equal elapsed time gives comparable moving poses at 30, 60 and 120 Hz", () => {
		function run(hz: number) {
			const { t, c, step } = rig(hz);
			t.state = "speaking";
			c.amplitude = .9;
			const attack = step(.2);
			const held = step(.6);
			c.amplitude = 0;
			return [attack, held, step(.2)];
		}
		const reference = run(60);
		for (const hz of [30, 120]) {
			run(hz).forEach((p, i) => {
				expect(p.sway).toBeCloseTo(reference[i].sway, 6);
				expect(p.voice).toBeCloseTo(reference[i].voice, 6);
				// Cascaded voice/arm filters sample the envelope once per frame.
				for (const side of ["left", "right"] as const) {
					expect(Math.abs(p[side] - reference[i][side])).toBeLessThan(.04);
				}
			});
		}
	});

	for (const emotion of ["neutral", "excited"] as const) {
		test(`${emotion} speech leaves room for alternating beats and releases`, () => {
			const { c, t, step } = rig();
			t.state = "speaking";
			t.emotion = emotion;
			const quiet = step(1);
			c.amplitude = 1;
			const beats = Array.from({ length: 180 }, () => step(1 / 60)).slice(30);
			const bias = beats.map(p => p.right - p.left);
			expect(Math.max(...bias)).toBeGreaterThan(.1);
			expect(Math.min(...bias)).toBeLessThan(-.1);
			c.amplitude = 0;
			const released = step(2);
			for (const side of ["left", "right"] as const) {
				const lifts = beats.map(p => p[side]);
				expect(Math.max(...lifts)).toBeGreaterThan(quiet[side] + .15);
				expect(Math.max(...lifts)).toBeLessThanOrEqual(1);
				expect(released[side]).toBeCloseTo(quiet[side], 2);
			}
		});
	}

	test("sleep tucks both hands despite articulation, excitement and loud input", () => {
		const { c, t, step } = rig();
		t.articulating = true;
		c.amplitude = 1;
		expect(step(1).voice).toBeGreaterThan(.9);
		t.state = "sleeping";
		t.emotion = "excited";
		const sleep = step(2);
		expect(sleep.voice).toBeCloseTo(0, 3);
		expect(sleep.sleep).toBeCloseTo(1, 3);
		expect(Math.max(sleep.left, sleep.right)).toBeLessThan(-.5);
		t.state = "idle";
		t.articulating = false;
		expect(step(2).voice).toBeCloseTo(0, 3);
	});

	test("turning on reduced motion mid-syllable never adds another hand beat", () => {
		for (const hz of [30, 60, 120]) {
			const { c, t, step } = rig(hz);
			t.state = "speaking";
			c.amplitude = 1;
			const start = step(125 / 60);
			let peak = start.right;
			for (let i = 0; i < hz; i++) peak = Math.max(peak, step(1 / hz, true).right);
			expect(peak).toBe(start.right);
		}
	});

	test("reduced motion freezes phase, suppresses bob and settles without speech beats", () => {
		const { c, t, g, step } = rig();
		t.state = "speaking";
		c.amplitude = 1;
		const live = step(1);
		expect(live.sway).toBeGreaterThan(0);
		const still = bodyFrame(g, c, 0, true);
		const moving = bodyFrame(g, c, 0, false);
		expect(moving.y).toBeLessThan(still.y);
		expect(moving.ground).toBe(still.ground);
		const settled = step(2, true);
		expect(settled.sway).toBe(live.sway);
		expect(settled.voice).toBeCloseTo(0, 3);
		expect(bodyFrame(g, c, 0, true)).toEqual(still);
		c.amplitude = 0;
		const silent = step(1, true);
		expect(silent.left).toBeCloseTo(settled.left, 3);
		expect(silent.right).toBeCloseTo(settled.right, 3);
	});

	test("enabled bodies carry motion through state changes and costume edits", () => {
		const canvas = { getContext: () => ({}) } as unknown as HTMLCanvasElement;
		const face = new FaceRenderer({ canvas });
		const pack: FaceDefinition = {
			meta: { name: "Toy" },
			geometry: {
				eyes: { style: "oval", baseWidth: .04, baseHeight: .12, spacing: .16 },
				mouth: { style: "curve", width: .12 },
			},
			palette: { states: {} },
		};
		function tick() {
			// biome-ignore lint/complexity/useLiteralKeys: Step the live renderer without scheduling animation frames.
			interpolate(face["current"], face["target"], face["interpCtx"], face["blink"], face["micro"], face["geom"], 1 / 60);
			// biome-ignore lint/complexity/useLiteralKeys: Snapshot the interpolated pose, not the public target.
			const pose = face["current"].bodyPose;
			return pose && { ...pose };
		}
		expect(tick()).toBeUndefined();
		pack.geometry.body = { shape: "rover" };
		face.loadFace(pack);
		face.setState({ state: "speaking", amplitude: 1 });
		for (let i = 0; i < 29; i++) tick();
		const prior = tick();
		if (!prior) throw new Error("Missing speaking pose");
		expect(prior.voice).toBeGreaterThan(.8);
		face.setState({ state: "thinking", emotion: "happy" });
		const next = tick();
		if (!next) throw new Error("Missing thinking pose");
		expect(next.sway).toBeGreaterThan(prior.sway);
		expect(Math.abs(next.left - prior.left)).toBeLessThan(.2);
		pack.geometry.body = { shape: "hoodie" };
		face.loadFace(pack);
		const edited = tick();
		if (!edited) throw new Error("Missing pose after edit");
		expect(edited.sway).toBeGreaterThan(next.sway);
		expect(Math.abs(edited.left - next.left)).toBeLessThan(.2);
		pack.geometry.body = { enabled: false };
		face.loadFace(pack);
		expect(tick()).toBeUndefined();
	});

	test("a sleeve rolls smoothly from hanging to raised, even with a folded elbow", () => {
		const { g } = rig();
		for (const spread of [g.bodyArmsSpread, 0]) {
			g.bodyArmsSpread = spread;
			let last = wristAngle(armPose(g, -.8));
			expect(last).toBeGreaterThan(0);
			let largestTurn = 0;
			for (let i = -79; i <= 100; i++) {
				const angle = wristAngle(armPose(g, i / 100));
				largestTurn = Math.max(largestTurn, Math.abs(angle - last));
				last = angle;
			}
			expect(last).toBeLessThan(0);
			expect(largestTurn).toBeLessThan(.08);
		}
	});
});
