// The author's check: what a pack asks for that the renderer would quietly ignore.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkSchema } from "../../../scripts/json-schema.js";
import { createAnticipationState, createBlinkState, createMicroState } from "../src/blink.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors, normalizeFaceDefinition } from "../src/face-loader.js";
import { createCurrentState, createTargetState, interpolate } from "../src/interpolation.js";
import { validatePack } from "../src/pack-resolver.js";
import type { FaceDefinition } from "../src/types.js";

const root = resolve(import.meta.dir, "../../..");
const read = (path: string) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const schema = read("protocol/v1/face.schema.json");
const files = ["faces/default.face.json", ...readdirSync(resolve(root, "faces/community")).filter(f => f.endsWith(".face.json")).map(f => `faces/community/${f}`)];
const findings = (pack: unknown) => checkSchema(schema, pack);
// biome-ignore lint/suspicious/noExplicitAny: these edits are wrong on purpose
type Loose = any;
const edited = (edit: (pack: Loose) => void) => {
	const pack = read("faces/community/owl.face.json");
	edit(pack);
	return pack;
};

test("every character we ship asks only for things the renderer reads", () => {
	expect(files.length).toBe(32);
	expect(files.flatMap(file => findings(read(file)).map(f => `${file} ${f.path} ${f.message}`))).toEqual([]);
});

describe("mistakes that load without an error", () => {
	for (const [name, edit, path] of [
		["a misspelled state", (p: Loose) => { p.states = { idel: { mouth: 0.1 } }; }, "states.idel"],
		["a misspelled pose field", (p: Loose) => { p.states = { idle: { hapiness: 0.4 } }; }, "states.idle.hapiness"],
		["a pose field nothing reads", (p: Loose) => { p.states = { alert: { shake: 1 } }; }, "states.alert.shake"],
		["one brow value instead of a pair", (p: Loose) => { p.states = { idle: { brows: 0.2 } }; }, "states.idle.brows"],
		["a misspelled emotion field", (p: Loose) => { p.emotionDeltas = { happy: { hapiness: 1 } }; }, "emotionDeltas.happy.hapiness"],
		["a misspelled brow setting", (p: Loose) => { p.geometry.brows.thicknes = 2; }, "geometry.brows.thicknes"],
		["a colour name instead of hex", (p: Loose) => { p.palette.emotions = { happy: "red" }; }, "palette.emotions.happy"],
		["a misspelled easing", (p: Loose) => { p.animation.lerp = { mouht: 0.2 }; }, "animation.lerp.mouht"],
		["a misspelled trait", (p: Loose) => { p.personality = { energi: 0.5 }; }, "personality.energi"],
		["a misspelled section", (p: Loose) => { p.geometry.eyebrows = {}; }, "geometry.eyebrows"],
	] as const) {
		test(name, () => {
			const pack = edited(edit);
			// Stored characters with these mistakes keep loading; only the author is told.
			expect(validatePack(pack).ok).toBe(true);
			expect(findings(pack).map(f => f.path)).toEqual([path]);
		});
	}
});

test("an emotion color the face can't use falls back instead of breaking the drawing", () => {
	for (const bad of [{}, [], 5, true, "", "red", "#fff"]) {
		const pack = edited(p => { p.palette.emotions = { happy: bad, sad: "#123456", proud: null }; });
		expect(validatePack(pack).ok).toBe(true);
		const colors = createEmotionColors();
		applyFaceDefinition(pack, createDefaultGeometry(), createStateColors(), colors);
		expect(colors).toEqual({ ...createEmotionColors(), sad: "#123456", proud: null });
	}
});

describe("the schema's pose fields", () => {
	/** Where a face settles after two seconds in one pose. */
	function settled(pack: FaceDefinition, state: "listening", emotion: "neutral" | "happy") {
		const def = structuredClone(pack);
		const geom = createDefaultGeometry();
		normalizeFaceDefinition(def);
		applyFaceDefinition(def, geom, createStateColors(), createEmotionColors());
		const target = Object.assign(createTargetState(), { state, emotion });
		const current = createCurrentState();
		const ctx = { activeState: state, activeEmotion: emotion, stateTime: 0, lastLookAtElapsed: 0, transitionElapsed: 0, reducedMotion: true, anticipation: createAnticipationState() };
		const blink = { ...createBlinkState(), nextBlink: Number.POSITIVE_INFINITY };
		for (let i = 0; i < 40; i++) interpolate(current, target, ctx as never, blink, createMicroState(), geom, 0.05);
		return JSON.stringify(current);
	}
	const pair = new Set(["brows", "eyeScale"]);

	for (const [section, key, emotion] of [["states", "listening", "neutral"], ["emotionDeltas", "happy", "happy"]] as const) {
		const allowed = schema.$defs[section === "states" ? "statePose" : "emotionDelta"].properties;
		const pack = (field?: string, low = false) => {
			const p = read("faces/community/classic.face.json");
			const value = low ? -0.3 : 0.6;
			p[section] = { [key]: field ? { [field]: pair.has(field) ? [value, value] : value } : {} };
			return settled(p, "listening", emotion);
		};
		test(`each ${section} field moves the face`, () => {
			for (const field of Object.keys(allowed)) {
				const high = pack(field);
				expect({ field, moved: high !== pack(field, true) }).toEqual({ field, moved: true });
			}
		});
		test(`fields left out of ${section} do nothing`, () => {
			const unread = section === "states" ? ["shake", "bounce", "autogaze", "blush"] : ["shake", "bounce", "lid"];
			for (const field of unread) {
				expect(allowed).not.toHaveProperty(field);
				expect(pack(field)).toBe(pack());
			}
		});
	}
});

describe("the schema reader", () => {
	test("refuses a rule it does not know instead of skipping it", () => {
		expect(() => checkSchema({ type: "string", format: "email" }, "x")).toThrow("format");
	});

	test("names the closest of several shapes", () => {
		const either = { anyOf: [{ type: "string" }, { type: "object", required: ["value"], properties: { value: { type: "number" } }, additionalProperties: false }] };
		expect(checkSchema(either, "ok")).toEqual([]);
		expect(checkSchema(either, { value: "no" })).toEqual([{ path: "value", message: "must be a number" }]);
	});
});
