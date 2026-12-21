import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BODY_LABELS, BODY_SHAPES, effectiveHeadShape, hasBody, isHeadless, parseBodyChoice, withBody, withRoundHead, type FaceDefinition } from "../src/index.js";

const read = (path: string): FaceDefinition =>
	JSON.parse(readFileSync(resolve(import.meta.dir, "../../..", path), "utf8"));
const plain = read("faces/default.face.json");
const robot = read("faces/community/robot.face.json");
const withOwnBody = (enabled?: boolean): FaceDefinition => {
	const face = structuredClone(robot);
	face.geometry.body = { shape: "blob", width: 0.5, ...(enabled === undefined ? {} : { enabled }) };
	face.palette.body = { fill: "#123456" };
	return face;
};

describe("parseBodyChoice", () => {
	test("accepts every body shape, none and the old off", () => {
		for (const shape of BODY_SHAPES) expect(parseBodyChoice(shape)).toBe(shape);
		expect(parseBodyChoice("none")).toBe("none");
		expect(parseBodyChoice("off")).toBe("none");
	});
	test("anything else keeps the pack's body", () => {
		for (const value of [null, undefined, "", "pack", "on", "Capsule", "__proto__", 3]) expect(parseBodyChoice(value)).toBe("pack");
	});
});

test("every body shape has a label, and the original four keep the Builder's names", () => {
	expect(Object.keys(BODY_LABELS).sort()).toEqual([...BODY_SHAPES].sort());
	expect([BODY_LABELS.capsule, BODY_LABELS.trapezoid, BODY_LABELS.roundedRect, BODY_LABELS.blob]).toEqual(["Capsule", "Flared", "Rounded", "Blob"]);
});

describe("withBody", () => {
	test("a kit change respects the existing body's head choice unless explicitly overridden", () => {
		for (const head of ["egg", "fullscreen", undefined] as const) {
			const input = structuredClone(plain);
			input.geometry.body = { shape: "hoodie", ...(head ? { head } : {}) };
			for (const cut of ["match", "cloak"] as const) {
				expect(withBody(input, cut).geometry.body?.head).toBe(head);
				expect(effectiveHeadShape(withBody(input, cut))).toBe(head ?? "fullscreen");
				expect(effectiveHeadShape(withBody(input, cut, { roundHead: true }))).toBe("circle");
				expect(effectiveHeadShape(withBody(input, cut, { roundHead: false }))).toBe("fullscreen");
			}
		}
	});

	test("never changes the face it is given, so removing a choice restores it", () => {
		const face = withOwnBody();
		const before = JSON.stringify(face);
		for (const choice of ["pack", "none", "rover"] as const) withBody(face, choice, { roundHead: true });
		expect(JSON.stringify(face)).toBe(before);
		expect(withBody(face, "pack")).toEqual(face);
		expect(withBody(face, "pack")).not.toBe(face);
	});

	test("none hides the face's body but keeps its settings", () => {
		const out = withBody(withOwnBody(), "none");
		expect(out.geometry.body).toEqual({ shape: "blob", width: 0.5, enabled: false });
		expect(hasBody(out)).toBe(false);
		expect(withBody(plain, "none").geometry.body).toBeUndefined();
	});

	test("a shape always shows that kit, even over a hidden body, without the face's body colors", () => {
		for (const start of [withOwnBody(), withOwnBody(false), plain]) {
			const out = withBody(start, "hoodie");
			expect(out.geometry.body).toEqual({ enabled: true, shape: "hoodie", ...(start === plain ? { head: "circle" } : {}) });
			expect(out.palette.body).toBeUndefined();
			expect(hasBody(out)).toBe(true);
		}
	});

	test("a new cut borrows a round head without rewriting a fullscreen portrait", () => {
		expect(isHeadless(plain)).toBe(true);
		const round = withBody(plain, "capsule");
		expect(round.geometry.head).toEqual(plain.geometry.head);
		expect(effectiveHeadShape(round)).toBe("circle");
		expect(effectiveHeadShape(withBody(round, "none"))).toBe("fullscreen");
		expect(effectiveHeadShape(withBody(plain, "capsule", { roundHead: false }))).toBe("fullscreen");
		expect(effectiveHeadShape(withBody(round, "pack", { roundHead: false }))).toBe("fullscreen");
		expect(withBody(plain, "none", { roundHead: true }).geometry.head?.shape ?? "fullscreen").toBe("fullscreen");
		expect(withBody(plain, "pack", { roundHead: true }).geometry.head?.shape ?? "fullscreen").toBe("fullscreen");
	});

	test("a drawn or plain head is never replaced", () => {
		expect(isHeadless(robot)).toBe(false);
		expect(withBody(robot, "rover", { roundHead: true }).geometry.head).toEqual(robot.geometry.head);
		const oval = structuredClone(plain);
		oval.geometry.head = { shape: "oval", width: 0.7 };
		expect(withBody(oval, "rover", { roundHead: true }).geometry.head).toEqual({ shape: "oval", width: 0.7 });
	});
});

test("a new round head drops leftovers of a removed drawing and keeps explicit sizes", () => {
	const face = structuredClone(plain);
	face.geometry.head = { artwork: "none", bodyFit: { chin: 60 }, width: 0.7 };
	const out = withRoundHead(face);
	expect(out.geometry.head).toEqual({ shape: "circle", width: 0.7, height: 0.86, verticalPosition: 0, strokeWidth: 0.004 });
});
