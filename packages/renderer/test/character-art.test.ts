import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { dressFace, validatePack } from "../src/index.js";
import { ART_SIGNALS, compileArt } from "../src/character-art.js";

const dot = { type: "ellipse", at: [0, 0], radius: [5, 5], fill: "#ffffff" };
const art = (...layers: unknown[]) => ({ mounts: { top: -50, bottom: 50 }, layers });
const path = (d: unknown) => art({ type: "path", d, fill: "base" });
const nest = (depth: number): unknown => (depth ? { type: "group", layers: [nest(depth - 1)] } : dot);

const axolotl = () =>
	JSON.parse(readFileSync(resolve(import.meta.dir, "../../../faces/community/axolotl.face.json"), "utf8"));

test("validatePack and outfits report malformed artwork by field", () => {
	expect(validatePack(axolotl()).ok).toBe(true);
	for (const artwork of [{}, null, [], "robot"]) {
		const pack = axolotl();
		pack.geometry.head.artwork = artwork;
		const result = validatePack(pack);
		expect(result.ok ? "" : result.errors.join()).toContain("geometry.head.artwork");
	}
	const broken = axolotl();
	broken.geometry.head.artwork = {};
	expect(() => dressFace(broken, "bloom")).toThrow("artwork.mounts");
	broken.geometry.head.artwork = null;
	expect(() => dressFace(broken, "bloom")).not.toThrow();
});

describe("compileArt", () => {
	test("accepts every layer type, signal and paint", () => {
		const everySignal = Object.fromEntries(ART_SIGNALS.map((signal) => [signal, 0.1]));
		const compiled = compileArt({
			...art(
				{ type: "path", d: "M0 -6L14-13h.5V2Q1 2 3 4t1 1A9 4 0 0 1 5 5Z", fill: "base", stroke: "#12345678" },
				{ type: "rect", at: [0, 0], size: [4, 4], corner: 1, fill: { from: -1, to: 1, colors: ["base", "#000000"] } },
				{ type: "group", mirror: true, repeat: 3, move: [1, { index: 2 }], rotate: { value: 1, ...everySignal }, layers: [dot] },
			),
			screen: true,
		});
		expect(compiled.mounts).toEqual([-50, 50]);
		expect(compiled.screen).toBe(true);
		expect(compiled.layers.length).toBe(3);
	});

	test.each([
		["not an object", "robot", "must be an object"],
		["missing mounts", { layers: [dot] }, ".mounts"],
		["no layers", art(), ".layers must be a non-empty list"],
		["unknown field", art({ ...dot, colour: "#ffffff" }), '.layers[0] has an unknown field "colour"'],
		["unknown type", art({ type: "text" }), ".layers[0].type"],
		["nothing to paint", art({ type: "rect", at: [0, 0], size: [1, 1] }), "needs a fill or a stroke"],
		["css colour", art({ ...dot, fill: "url(x)" }), ".layers[0].fill"],
		["non-finite number", art({ ...dot, at: [Number.NaN, 0] }), ".layers[0].at[0]"],
		["unknown signal", art({ ...dot, angle: { time: 1 } }), '.layers[0].angle has an unknown field "time"'],
		["radius that motion makes negative", art({ ...dot, radius: [{ value: 1, lookX: 2 }, 5] }), ".radius[0] can become negative"],
		[
			"radius that repeats make negative",
			art({ type: "group", repeat: 4, layers: [{ ...dot, radius: [{ value: 2, index: -1 }, 5] }] }),
			"can become negative",
		],
		["too few gradient stops", art({ ...dot, fill: { from: 0, to: 1, colors: ["base", "base"], stops: [0] } }), "one entry per colour"],
		["unordered gradient stops", art({ ...dot, fill: { from: 0, to: 1, colors: ["base", "base"], stops: [0.5, 0.2] } }), ".stops[1]"],
		["radial gradient without a radius", art({ ...dot, fill: { center: [0, 0], focus: [0, 0], colors: ["base", "base"] } }), ".fill.radius"],
		["flash without a fill", art({ ...dot, fill: undefined, stroke: "base", flash: { color: "base", above: 0.5 } }), "needs a fill to replace"],
		["malformed clip", art({ type: "group", clip: "Z", layers: [dot] }), ".layers[0].clip"],
		["path without a move", path("L0 0"), "must start with a move"],
		["incomplete command", path("M0 0C1 2 3"), "malformed command"],
		["leading comma", path("M,0,0"), "malformed command"],
		["doubled comma", path("M0,,0L1 1"), "malformed command"],
		["trailing comma", path("M0 0 L1 1,"), "malformed command"],
		["letters between numbers", path("M0n0"), "malformed command"],
		["stray text", path("M0 0L1 x1"), "malformed command"],
		["joined arc flags", path("M0 0A1 1 0 01 5 5 5"), "arc flag"],
		["huge coordinate", path("M0 1e9"), "must be a number from"],
		["overlong path", path(`M0 0${"L1 1".repeat(600)}`), "at most 2000 characters"],
		["deep nesting", art(nest(6)), "nested more than"],
		["too many layers", art(...Array(201).fill(dot)), "more than 200 layers"],
		["fractional repeat", art({ type: "group", repeat: 1.5, layers: [dot] }), "whole number"],
		[
			"nested repeats that multiply",
			art({ type: "group", repeat: 32, layers: [{ type: "group", repeat: 32, layers: [dot] }] }),
			"drawing steps",
		],
	])("rejects %s", (_name, input, message) => {
		expect(() => compileArt(input)).toThrow(message);
	});
});
