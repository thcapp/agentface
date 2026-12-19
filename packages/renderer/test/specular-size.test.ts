import { expect, test } from "bun:test";
import source from "../../../faces/default.face.json";
import schema from "../../../protocol/v1/face.schema.json";
import { FaceRenderer, renderFaceStill, validatePack, type FaceDefinition } from "../src/index.js";

const eyes = schema.properties.geometry.properties.eyes.properties;

test("the schema permits zero but not negative shine sizes", () => {
	expect(eyes.specular.properties.size.minimum).toBe(0);
	expect(eyes.leftOverride.properties.specularSize.minimum).toBe(0);
	expect(eyes.rightOverride.properties.specularSize.minimum).toBe(0);
});

for (const layer of ["specular", "leftOverride", "rightOverride"] as const) {
	const key = layer === "specular" ? "size" : "specularSize";
	const path = `geometry.eyes.${layer}.${key}`;
	function pack(value: unknown): FaceDefinition {
		const def = structuredClone(source) as FaceDefinition;
		def.geometry.eyes[layer] = { [key]: value };
		return def;
	}

	test(`${path}: validate the supplied size without changing the pack`, () => {
		for (const value of [-0.1, NaN, Infinity, -Infinity, null, "0.2"]) {
			const def = pack(value);
			const result = validatePack(def);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.errors[0]).toContain(path);
			expect(def).toEqual(pack(value));
		}
		for (const value of [undefined, 0, 0.2]) expect(validatePack(pack(value)).ok).toBe(true);
	});

	test(`${path}: reject before replacing a live scene or touching a still`, () => {
		let contexts = 0;
		const canvas = { getContext: () => { contexts++; return {}; } } as unknown as HTMLCanvasElement;
		const face = new FaceRenderer({ canvas });
		face.loadFace(pack(0.3));
		face.setState({ state: "speaking", amplitude: 0.8 });
		const geometry = face["geom"];
		const pose = face.getState();
		for (const value of [-0.1, NaN, Infinity, null, "0.2"]) {
			expect(() => face.loadFace(pack(value))).toThrow(path);
			expect(face["geom"]).toBe(geometry);
			expect(face.getState()).toEqual(pose);
			expect(() => renderFaceStill(canvas, pack(value))).toThrow(path);
		}
		expect(contexts).toBe(1);
		face.loadFace(pack(0));
		expect(face["geom"]).not.toBe(geometry);
	});
}
