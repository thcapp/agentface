import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createColorState, drawFace } from "../src/draw.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors } from "../src/face-loader.js";
import * as O from "../src/options.js";
import { EMOTIONS, STATES, WEARABLES, type CurrentState, type FaceDefinition, type TargetState } from "../src/types.js";

const classic = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../faces/community/classic.face.json"), "utf8"));
const schema = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../protocol/v1/face.schema.json"), "utf8"));

/** Stands in for the browser's Path2D and reads back as the calls made on it. */
function RecordingPath(data = "") {
	let log = `path:${data}`;
	return new Proxy({}, {
		get: (_, name) =>
			name === "toString" || name === Symbol.toPrimitive
				? () => log
				: (...args: unknown[]) => { log += `${String(name)}(${args})`; },
	});
}

const realPath2D = globalThis.Path2D;
beforeAll(() => { globalThis.Path2D = RecordingPath as unknown as typeof Path2D; });
afterAll(() => { globalThis.Path2D = realPath2D; });

/** Draw one frame of a pack on a canvas that only writes down what it is asked to do. */
function record(edit: (pack: FaceDefinition & Record<string, any>) => void): string {
	const pack = structuredClone(classic);
	pack.geometry.eyes.pupil = { enabled: true, size: 0.4 };
	pack.geometry.eyes.specular = { enabled: true, size: 0.2 };
	edit(pack);
	const geom = createDefaultGeometry();
	const states = createStateColors();
	const emotions = createEmotionColors();
	applyFaceDefinition(pack, geom, states, emotions);
	const current: CurrentState = {
		amplitude: 0, lookX: 0.2, lookY: 0.1, mouthOpen: 0.4, browLeft: 0.2, browRight: 0.2, lidTop: 0.8, shake: 0,
		breathe: 0, pulse: 0, happiness: 0.3, confusion: 0.2, eyeScaleL: 1, eyeScaleR: 1, tilt: 0, bounce: 1,
		blushAlpha: 0, winkL: 0, winkR: 0, squint: 0.1, mouthWidth: 0, mouthAsymmetry: 0.1, eyeSlopeL: 0.2, eyeSlopeR: 0.2,
	};
	const target: TargetState = {
		state: "idle", emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1, amplitude: 0,
		lookX: 0, lookY: 0, color: null, winkLeft: 0, winkRight: 0, progress: null,
	};
	const log: string[] = [];
	const ctx = new Proxy({} as CanvasRenderingContext2D, {
		get: (_, name) => (...args: unknown[]) => {
			log.push(`${String(name)}(${args})`);
			return { addColorStop: (...stop: unknown[]) => log.push(`stop(${stop})`), toString: () => "gradient" };
		},
		set: (_, name, value) => { log.push(`${String(name)}=${value}`); return true; },
	});
	drawFace(ctx, 400, 400, current, target, geom, createColorState(), "idle", 0, "classic", 0.016, states, emotions);
	return log.join("\n");
}

describe("every option draws something of its own", () => {
	const features: Record<string, [readonly string[], (pack: any, option: string) => void, string[][]?]> = {
		// Round only differs from oval when the eye is wider than it is tall.
		eyes: [O.EYE_STYLES, (p, v) => { Object.assign(p.geometry.eyes, { style: v, baseWidth: 0.12, baseHeight: 0.08 }); }],
		pupils: [O.PUPIL_SHAPES, (p, v) => { p.geometry.eyes.pupil.shape = v; }],
		speculars: [O.SPECULAR_SHAPES, (p, v) => { p.geometry.eyes.specular.shape = v; }],
		eyelashes: [O.EYELASH_STYLES, (p, v) => { p.geometry.eyes.eyelash = { style: v }; }],
		eyelids: [O.EYELID_RENDERERS, (p, v) => { p.geometry.eyes.eyelid = { renderer: v, strength: 1 }; }],
		brows: [O.BROW_RENDERERS, (p, v) => { p.geometry.brows = { renderer: v }; }],
		noses: [O.NOSE_STYLES, (p, v) => { p.geometry.nose = { style: v }; }],
		mouths: [O.MOUTH_STYLES, (p, v) => { p.geometry.mouth.style = v; }],
		"mouth renderers": [O.MOUTH_RENDERERS, (p, v) => { p.geometry.mouth.renderer = v; }],
		// A circle is an oval with equal sides; packs set the sides themselves.
		heads: [O.HEAD_SHAPES, (p, v) => { p.geometry.head = { shape: v, width: 0.8, height: 0.7 }; }, [["circle", "oval"]]],
		// A corner radius overrides the capsule's own, which makes it a rounded rectangle.
		bodies: [O.BODY_SHAPES, (p, v) => { p.geometry.body = { enabled: true, shape: v, radius: 0 }; }],
		arms: [O.BODY_ARM_STYLES, (p, v) => { p.geometry.body = { enabled: true, arms: { enabled: true, style: v } }; }],
		decorations: [O.DECORATION_TYPES, (p, v) => { p.decorations = [{ type: v }]; }],
	};
	for (const [name, [options, choose, same = []]] of Object.entries(features)) {
		test(name, () => {
			const drawn = new Map<string, string>();
			for (const option of options) {
				const frame = record((pack) => choose(pack, option));
				const twin = drawn.get(frame);
				if (!same.some((pair) => pair.includes(option) && pair.includes(twin ?? ""))) {
					expect(twin, `${name}: "${option}" draws the same as "${twin}"`).toBeUndefined();
				}
				drawn.set(frame, option);
			}
		});
	}
});

test("the schema offers exactly the options the renderer has", () => {
	const sorted = (list: readonly string[]) => [...list].sort().join();
	const known = new Map(
		Object.entries({ ...O, STATES, EMOTIONS, WEARABLES }).flatMap(([name, list]) =>
			Array.isArray(list) ? [[sorted(list), name] as const] : [],
		),
	);
	// Small lists that only the schema and one accessory type use.
	for (const list of [["antenna", "glasses", "wearable"], ["circle", "diamond"], ["none", "mirrorX"], ["round", "rect"]]) {
		known.set(sorted(list), "accessory");
	}
	known.set(sorted(EMOTIONS.filter((emotion) => emotion !== "neutral")), "EMOTIONS");
	const used = new Set<string>();
	const walk = (node: unknown, path: string): void => {
		if (!node || typeof node !== "object") return;
		const list = (node as { enum?: string[] }).enum;
		if (Array.isArray(list)) {
			const name = known.get(sorted(list));
			expect(name, `${path} does not match any list in options.ts`).toBeDefined();
			used.add(name as string);
		}
		for (const [key, value] of Object.entries(node)) if (key !== "enum") walk(value, `${path}.${key}`);
	};
	walk(schema, "schema");
	for (const [name, list] of Object.entries(O)) if (Array.isArray(list)) expect(used, name).toContain(name);
});
