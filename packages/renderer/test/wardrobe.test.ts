import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	applyFaceDefinition,
	createDefaultGeometry,
	createEmotionColors,
	createStateColors,
	dressFace,
	screenHeadFill,
	OUTFITS,
	WEARABLES,
	type FaceDefinition,
} from "../src/index.js";
import { wearableFrame } from "../src/wearable-fit.js";

const read = (path: string) =>
	JSON.parse(readFileSync(resolve(import.meta.dir, "../../..", path), "utf8"));

test("taking away a luminous screen suggests a contrasting surface without editing the original", () => {
	const face = read("faces/community/robot.face.json");
	const original = structuredClone(face);
	const glass = screenHeadFill(face);
	expect(glass).toBeDefined();
	expect(face).toEqual(original);
	face.palette.head.fill = glass;
	expect(screenHeadFill(face)).toBeUndefined();
	face.palette.head.fill = original.palette.head.fill;
	face.geometry.head.artwork = "none";
	expect(screenHeadFill(face)).toBeUndefined();
});

test("each wardrobe piece is available in the schema and used by a set", () => {
	const schema = read("protocol/v1/face.schema.json");
	const rules = schema.properties.accessories.items.allOf;
	const rule = rules.find((item: any) => item.if.properties.type.const === "wearable");
	expect(rule.then.properties.style.enum).toEqual([...WEARABLES]);
	expect(new Set(OUTFITS.flatMap((o) => [o.hat, o.neck]))).toEqual(new Set(WEARABLES));
});

test("sets are independent, portable, and follow the head on every stock pack", () => {
	const index = read("faces/index.json");
	const geom = createDefaultGeometry();
	for (const item of [...index.official, ...index.community]) {
		const def = read("faces/" + item.file) as FaceDefinition;
		const original = structuredClone(def);
		for (const outfit of OUTFITS) {
			const dressed = JSON.parse(JSON.stringify(dressFace(def, outfit.id)));
			applyFaceDefinition(dressed, geom, createStateColors(), createEmotionColors());
			const pieces = geom.accessories.filter((a) => a.type === "wearable");
			expect(pieces.map((p) => p.style)).toEqual([outfit.hat, outfit.neck]);
			const [hat, neck] = pieces.map((p) => wearableFrame(geom, p));
			expect(hat.y + hat.down).toBeLessThan(geom.eyeY);
			expect(neck.y - neck.up).toBeGreaterThan(geom.mouthY);
		}
		expect(def).toEqual(original);
		expect(dressFace(def, "unknown")).toEqual(original);
	}
});

test("Bloom resolves the same fitted roots before or after head edits and preserves manual offsets", () => {
	const face = read("faces/default.face.json");
	const dressed = dressFace(face, "bloom");
	function roots(pack: FaceDefinition) {
		const g = createDefaultGeometry();
		applyFaceDefinition(pack, g, createStateColors(), createEmotionColors());
		return g.accessories.filter(a => a.type === "antenna").map(a => a.anchor);
	}
	const source = structuredClone(dressed.accessories);
	for (const y of [-0.4, 0, 0.4]) {
		face.geometry.head = dressed.geometry.head = { shape: "bunny", verticalPosition: y, width: 0.62, height: 1.12 };
		const [a, b] = roots(dressed);
		expect([a, b]).toEqual(roots(dressFace(face, "bloom")));
		expect(a.x).toBeCloseTo(-b.x, 6);
		expect(a.y).toBeCloseTo(b.y, 6);
		expect(dressed.accessories).toEqual(source);
	}
	const sprigs = dressed.accessories?.find(a => a.type === "antenna");
	if (sprigs?.type !== "antenna") throw Error("Bloom is missing antennae");
	const mounted = roots(dressed)[0];
	sprigs.anchor.y += 0.01;
	expect(roots(dressed)[0].y).toBeCloseTo(mounted.y + 0.01, 6);
	sprigs.followHead = false;
	expect(roots(dressed)[0]).toEqual(sprigs.anchor);
});

test("rejects unrecognized pieces and out-of-range scale", () => {
	const def = dressFace(read("faces/default.face.json"), "court");
	const load = () =>
		applyFaceDefinition(def, createDefaultGeometry(), createStateColors(), createEmotionColors());
	const item = def.accessories![0];
	if (item.type !== "wearable") throw new Error("missing hat");
	item.scale = 2;
	expect(load).toThrow("scale");
	Object.assign(item, { scale: 1, style: "unknown" });
	expect(load).toThrow("style");
});
