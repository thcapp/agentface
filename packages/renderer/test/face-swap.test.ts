import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FaceRenderer, type FaceDefinition } from "../src/index.js";

function pack(id: string): FaceDefinition {
	return JSON.parse(readFileSync(resolve(import.meta.dir, "../../../faces/community", id + ".face.json"), "utf8"));
}

// Loading a definition must not require a paint or a running animation loop.
function renderer() {
	return new FaceRenderer({ canvas: { getContext: () => ({}) } as unknown as HTMLCanvasElement });
}

test("normalization does not rewrite the author's pack or retain mutable settings", () => {
	const face = renderer();
	const input = pack("axolotl");
	delete input.palette.emotions;
	const original = structuredClone(input);
	Object.freeze(input.palette);
	face.loadFace(input);
	expect(input).toEqual(original);
	expect(face["geom"].headArt).toBeTruthy();
	input.geometry.eyes.baseWidth = 0.2;
	expect(face["geom"].eyeW).toBe(original.geometry.eyes.baseWidth);
});

test("a rejected replacement preserves the live art, palette, pose and next successful swap", () => {
	const face = renderer();
	face.loadFace(pack("robot"));
	face.setState({ state: "speaking", amplitude: 0.8 });
	const prior = face["geom"];
	const palette = face["stateColors"];
	const invalid = pack("axolotl");
	invalid.geometry.head!.artwork = { mounts: { top: -50, bottom: 50 }, layers: [] };
	const input = structuredClone(invalid);
	expect(() => face.loadFace(invalid)).toThrow("geometry.head.artwork.layers");
	expect(invalid).toEqual(input);
	expect(face["geom"]).toBe(prior);
	expect(face["stateColors"]).toBe(palette);
	expect(face.getState().state).toBe("speaking");
	expect(face.getState().amplitude).toBe(0.8);
	face.loadFace(pack("classic"));
	expect(face["geom"].headArt).toBeNull();
	face.loadFace(pack("robot"));
	expect(face["geom"].headArt).toEqual(prior.headArt);
});

test("articulation is opt-in, local to one face, and cannot outlive its action or pack", () => {
	const face = renderer();
	const other = renderer();
	face.setState({ state: "thinking", amplitude: 0.8 });
	face.setArticulation(true);
	expect(face.getState().articulating).toBe(true);
	expect(other.getState().articulating).toBeFalsy();
	for (const state of ["listening", "sleeping", "speaking"] as const) {
		face.setState({ state });
		face.setArticulation(true);
		expect(face.getState().articulating).toBeFalsy();
	}
	face.setState({ state: "idle" });
	face.setArticulation(true);
	face.loadFace(pack("robot"));
	expect(face.getState().articulating).toBeFalsy();
	face.setArticulation(true);
	face.resetFace();
	expect(face.getState().articulating).toBeFalsy();
	face.setArticulation(true);
	face.setState({ type: "reset" });
	expect(face.getState().articulating).toBeFalsy();
});
