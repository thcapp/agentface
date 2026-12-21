// One malformed update must not break a face, or stop later valid updates from working.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { dlerp } from "../src/math.js";
import { FaceRenderer, type FaceDefinition, type StateUpdate } from "../src/index.js";

(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 0;

function pack(id: string): FaceDefinition {
	return JSON.parse(readFileSync(resolve(import.meta.dir, "../../../faces/community", id + ".face.json"), "utf8"));
}

function renderer() {
	const face = new FaceRenderer({ canvas: { getContext: () => ({}) } as unknown as HTMLCanvasElement });
	let now = 0;
	// Interpolate as the animation loop does, without painting.
	const frames = (count = 120) => { for (let i = 0; i < count; i++) face["loop"](now += 1000 / 60); };
	const current = () => face["current"] as Record<string, number>;
	return { face, frames, current };
}

const bad = (update: Record<string, unknown>) => update as StateUpdate;

test("a stale or invalid animation timestamp does not move the next frame's clock", () => {
	const { face, frames, current } = renderer();
	frames(60);
	const before = current().breathe;
	// biome-ignore lint/complexity/useLiteralKeys: Use the same test clock as frames().
	for (const now of [500, Number.NaN, Number.POSITIVE_INFINITY]) face["loop"](now);
	expect(current().breathe).toBe(before);
	frames(1);
	expect(current().breathe).toBeCloseTo(.5 + .5 * Math.sin(1.5 * 61 / 60), 9);
});

test("a malformed field is ignored and its valid siblings still apply", () => {
	const { face } = renderer();
	face.setState(bad({
		state: "speaking", emotion: "happy", amplitude: Number.NaN, intensity: Number.POSITIVE_INFINITY,
		emotionBlend: "0.5", lookAt: { x: Number.NaN, y: 0.5 }, winkLeft: "1", winkRight: 0.4, progress: Number.NaN,
	}));
	const target = face.getState();
	expect(target.state).toBe("speaking");
	expect(target.emotion).toBe("happy");
	expect(target.amplitude).toBe(0);
	expect(target.intensity).toBe(1);
	expect(target.emotionBlend).toBe(0);
	expect([target.lookX, target.lookY]).toEqual([0, 0.5]);
	expect(target.winkLeft).toBe(0);
	expect(target.winkRight).toBe(0.4);
	expect(target.progress).toBeNull();
});

test("gaze can be set one axis at a time, and junk gaze is ignored", () => {
	const { face } = renderer();
	face.setState(bad({ lookAt: { x: 0.3 } }));
	face.setState(bad({ lookAt: { y: -0.2 } }));
	face.setState(bad({ lookAt: "left" }));
	face.setState(bad({ lookAt: null }));
	expect([face.getState().lookX, face.getState().lookY]).toEqual([0.3, -0.2]);
});

test("only hex colors or null are accepted", () => {
	const { face } = renderer();
	face.setState(bad({ color: "red; background: url(x)" }));
	expect(face.getState().color).toBeNull();
	face.setState({ color: "#ff8800" });
	expect(face.getState().color).toBe("#ff8800");
	face.setState(bad({ color: 5 }));
	expect(face.getState().color).toBe("#ff8800");
	face.setState({ color: null });
	expect(face.getState().color).toBeNull();
});

test("after a malformed amplitude, the next valid one still moves the mouth", () => {
	const { face, frames, current } = renderer();
	face.setState({ state: "speaking" });
	face.setState(bad({ amplitude: Number.NaN }));
	frames(10);
	face.setState({ amplitude: 0.8 });
	frames();
	expect(current().amplitude).toBeCloseTo(0.8, 1);
	expect(Number.isFinite(current().mouthOpen)).toBe(true);
	expect(current().mouthOpen).toBeGreaterThan(0.2);
});

test("a face already holding a broken value heals on the next frame", () => {
	const { face, frames, current } = renderer();
	face.setState({ state: "speaking", amplitude: 0.5 });
	current().amplitude = Number.NaN;
	current().mouthOpen = Number.NaN;
	frames(2);
	expect(Number.isFinite(current().amplitude)).toBe(true);
	expect(Number.isFinite(current().mouthOpen)).toBe(true);
	frames();
	expect(current().amplitude).toBeCloseTo(0.5, 1);
});

test("loading a face or resetting does not carry a broken value over", () => {
	const { face, current } = renderer();
	current().amplitude = Number.NaN;
	current().mouthOpen = Number.POSITIVE_INFINITY;
	face.loadFace(pack("classic"));
	expect(Number.isFinite(current().amplitude)).toBe(true);
	expect(Number.isFinite(current().mouthOpen)).toBe(true);
	current().amplitude = Number.NaN;
	face.resetFace();
	expect(Number.isFinite(current().amplitude)).toBe(true);
	face.setState({ type: "reset" });
	expect(face.getState().amplitude).toBe(0);
});

test("interpolation never turns a number into NaN", () => {
	expect(dlerp(Number.NaN, 0.5, 0.2, 1 / 60)).toBe(0.5);
	expect(dlerp(0.3, Number.NaN, 0.2, 1 / 60)).toBe(0.3);
	expect(dlerp(Number.NaN, Number.NaN, 0.2, 1 / 60)).toBe(0);
	expect(dlerp(0.2, 0.6, Number.NaN, 1 / 60)).toBe(0.2);
	expect(dlerp(0.2, 0.6, 0.5, Number.NaN)).toBe(0.2);
});
