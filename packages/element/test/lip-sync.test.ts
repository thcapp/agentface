import { afterEach, beforeEach, expect, test } from "bun:test";

Object.assign(globalThis, { HTMLElement: class {} });
const { OpenFaceElement } = await import("../src/element.js");

const frames = new Map<number, FrameRequestCallback>();
const request = globalThis.requestAnimationFrame;
const cancel = globalThis.cancelAnimationFrame;
beforeEach(() => {
	let id = 0;
	globalThis.requestAnimationFrame = callback => { frames.set(++id, callback); return id; };
	globalThis.cancelAnimationFrame = key => { frames.delete(key); };
});
afterEach(() => {
	frames.clear();
	globalThis.requestAnimationFrame = request;
	globalThis.cancelAnimationFrame = cancel;
});
function tick() {
	for (const [key, frame] of [...frames]) {
		frames.delete(key);
		frame(0);
	}
}

function fixture() {
	const target = { state: "speaking", amplitude: 0, viseme: null as string | null, articulating: false };
	const face = Object.assign(Object.create(OpenFaceElement.prototype), {
		isConnected: true,
		renderer: { getState: () => target, setState: (patch: object) => Object.assign(target, patch) },
	});
	const routes = new Set<unknown>(["original output"]);
	const analyser = { fftSize: 0, getFloatTimeDomainData: (data: Float32Array) => data.fill(0.25) };
	const context = Object.assign(new EventTarget(), {
		state: "running",
		createAnalyser: () => analyser,
		createMediaStreamSource: () => node,
	});
	const node = {
		context,
		connect(to: unknown) { routes.add(to); },
		disconnect(to: unknown) { expect(to).toBe(analyser); routes.delete(to); },
	};
	const state = (value: string) => { context.state = value; context.dispatchEvent(new Event("statechange")); };
	return { target, face, routes, analyser, context, node, state };
}

test("an analyser tap waits for the caller to run the context; suspend, resume and close are reversible", () => {
	const { target, face, routes, node, state } = fixture();
	state("suspended");
	const detach = face.attachLipSync(node);
	expect(frames.size).toBe(0);
	expect(routes.size).toBe(2);
	state("running");
	tick();
	expect(target.amplitude).toBeCloseTo(0.75);
	state("suspended");
	expect(target.amplitude).toBe(0);
	expect(frames.size).toBe(0);
	state("running");
	tick();
	expect(target.amplitude).toBeCloseTo(0.75);
	state("closed");
	expect(target.amplitude).toBe(0);
	expect([...routes]).toEqual(["original output"]);
	expect(frames.size).toBe(0);
	detach();
});

test("an old detach handle cannot disconnect a replacement, and a failed attachment preserves it", () => {
	const { face, node, routes } = fixture();
	const next = fixture();
	const old = face.attachLipSync(node);
	tick();
	const stale = [...frames.values()][0];
	if (!stale) throw new Error("No frame scheduled by the first audio source");
	const detach = face.attachLipSync(next.node);
	expect([...routes]).toEqual(["original output"]);
	old();
	stale(1);
	expect(frames.size).toBe(1);
	expect(() => face.attachLipSync({ play() {} })).toThrow();
	expect(() => face.attachLipSync({ getAudioTracks: () => [] }, next.context)).toThrow();
	tick();
	expect(face.amplitude).toBeCloseTo(0.75);
	detach();
	detach();
	expect(frames.size).toBe(0);
	expect([...next.routes]).toEqual(["original output"]);
	expect(face.amplitude).toBe(0);
});

test("local level yields to explicit timing, relay audio, TTS and non-speaking poses", () => {
	const { target, face, node } = fixture();
	const detach = face.attachLipSync(node);
	for (const owner of ["viseme", "relay", "tts", "idle"]) {
		target.viseme = owner === "viseme" ? "closed" : null;
		target.state = owner === "idle" ? "idle" : "speaking";
		face.audioAuthoritative = owner === "relay";
		face.ttsUtterance = owner === "tts" ? {} : null;
		target.amplitude = 0.4;
		tick();
		expect(target.amplitude).toBe(0.4);
	}
	target.articulating = true;
	tick();
	expect(target.amplitude).toBeCloseTo(0.75);
	face.audioAuthoritative = true;
	target.amplitude = 0.35;
	detach();
	expect(target.amplitude).toBe(0.35);
	expect(target.state).toBe("idle");
	expect(target.articulating).toBe(true);
});

test("a pending line does not freeze the last local level or overwrite relay frames", () => {
	const { face, target, node } = fixture();
	const detach = face.attachLipSync(node);
	tick();
	expect(face.amplitude).toBeCloseTo(0.75);
	face.audioPhase = "pending";
	face.audioAuthoritative = true;
	tick();
	expect(face.amplitude).toBe(0);
	face.audioPhase = "active";
	target.amplitude = 0.6;
	tick();
	expect(face.amplitude).toBe(0.6);
	detach();
});

test("a viseme releases only the local sample, never the caller's timing controls", () => {
	const { target, face, node } = fixture();
	const detach = face.attachLipSync(node);
	tick();
	expect(target.amplitude).toBeCloseTo(0.75);
	target.viseme = "closed";
	tick();
	detach();
	expect(target.viseme).toBe("closed");
	expect(target.amplitude).toBe(0);
});

test("an existing stream is observed without taking ownership of its track", () => {
	const { context, face, routes } = fixture();
	const track = Object.assign(new EventTarget(), { readyState: "live", muted: false, enabled: true });
	const stream = { getAudioTracks: () => [track] };
	expect(() => face.attachLipSync(stream)).toThrow();
	const detach = face.attachLipSync(stream, context);
	tick();
	expect(face.amplitude).toBeCloseTo(0.75);
	track.enabled = false;
	tick();
	expect(face.amplitude).toBe(0);
	track.enabled = true;
	tick();
	expect(face.amplitude).toBeCloseTo(0.75);
	track.readyState = "ended";
	tick();
	expect(face.amplitude).toBe(0);
	expect(frames.size).toBe(0);
	expect([...routes]).toEqual(["original output"]);
	detach();
});
