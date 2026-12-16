import { describe, expect, test } from "bun:test";
import { FramePacer } from "../src/frame-pacing.js";
import type { FaceState } from "../src/types.js";

const pose = { lidTop: 1, winkL: 0, winkR: 0, lookX: 0, lookY: 0, amplitude: 0 };

/** Frames painted in one second on a 60 Hz display. */
function paintedIn(pacer: FramePacer, size: number, state: FaceState, move: (frame: number) => Partial<typeof pose> = () => ({})) {
	let painted = 0;
	for (let frame = 0; frame < 60; frame++) {
		// Real displays do not tick evenly.
		const dt = 1 / 60 + (frame % 2 ? 0.001 : -0.001);
		if (pacer.shouldPaint(dt, size, state, 10, { ...pose, ...move(frame) })) {
			painted++;
			pacer.painted();
		}
	}
	return painted;
}

describe("FramePacer", () => {
	test("paints every frame unless asked to save", () => {
		expect(paintedIn(new FramePacer(false), 100, "idle")).toBe(60);
	});

	test("halves the frames of small or calm faces only", () => {
		for (const [size, state] of [[100, "speaking"], [800, "idle"], [800, "sleeping"]] as const) {
			const painted = paintedIn(new FramePacer(true), size, state);
			expect(painted).toBeGreaterThanOrEqual(30);
			expect(painted).toBeLessThanOrEqual(31);
		}
		expect(paintedIn(new FramePacer(true), 800, "speaking")).toBe(60);
	});

	test("keeps blinks and glances on a large calm face smooth", () => {
		expect(paintedIn(new FramePacer(true), 800, "idle", (frame) => ({ lidTop: 1 - (frame % 8) / 8 }))).toBe(60);
		expect(paintedIn(new FramePacer(true), 800, "idle", (frame) => ({ lookX: frame / 60 }))).toBe(60);
	});

	test("keeps a large face smooth just after a state change", () => {
		const pacer = new FramePacer(true);
		for (let frame = 0; frame < 10; frame++) {
			expect(pacer.shouldPaint(1 / 60, 800, "idle", 0.1, pose)).toBe(true);
			pacer.painted();
		}
	});

	test("a hidden face paints nothing, then catches up on its first visible frame", () => {
		const pacer = new FramePacer(true);
		pacer.visible = false;
		expect(paintedIn(pacer, 800, "speaking")).toBe(0);
		pacer.visible = true;
		expect(pacer.shouldPaint(1 / 60, 800, "idle", 10, pose)).toBe(true);
		expect(pacer.elapsed).toBeCloseTo(1 + 1 / 60, 3);
	});

	test("repaints at once after the canvas is cleared", () => {
		const pacer = new FramePacer(true);
		paintedIn(pacer, 100, "idle");
		pacer.painted();
		expect(pacer.shouldPaint(1 / 60, 100, "idle", 10, pose)).toBe(false);
		pacer.invalidate();
		expect(pacer.shouldPaint(1 / 1000, 100, "idle", 10, pose)).toBe(true);
	});
});
