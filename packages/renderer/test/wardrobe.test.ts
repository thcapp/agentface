import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	applyFaceDefinition,
	createDefaultGeometry,
	createEmotionColors,
	createStateColors,
	dressFace,
	OUTFITS,
	WEARABLES,
	type FaceDefinition,
} from "../src/index.js";
import { wearableFrame } from "../src/wearables.js";

const read = (path: string) =>
	JSON.parse(readFileSync(resolve(import.meta.dir, "../../..", path), "utf8"));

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
