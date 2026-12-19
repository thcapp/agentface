import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { FaceRenderer, OUTFITS, dressFace, interpolatePacks, renderFaceStill, validatePack, type FaceDefinition, type StillOptions } from "../src/index.js";

const dir = resolve(import.meta.dir, "../../../faces/community");
const read = (file: string): FaceDefinition => JSON.parse(readFileSync(file, "utf8"));
const pack = (id: string) => read(resolve(dir, id + ".face.json"));
const packs = readdirSync(dir).filter(f => f.endsWith(".face.json")).map(f => read(resolve(dir, f)));

type Matrix = [number, number, number, number, number, number];
interface Mark { op: string; x: number; y: number }

/** Records what is drawn, in canvas pixels, without painting it. */
function canvas(width = 160, height = 120) {
	const calls: string[] = [];
	const marks: Mark[] = [];
	const widths: number[] = [];
	let m: Matrix = [1, 0, 0, 1, 0, 0];
	const stack: Matrix[] = [];
	const mul = (b: Matrix) => {
		const [a0, a1, a2, a3, a4, a5] = m;
		m = [a0 * b[0] + a2 * b[1], a1 * b[0] + a3 * b[1], a0 * b[2] + a2 * b[3], a1 * b[2] + a3 * b[3], a0 * b[4] + a2 * b[5] + a4, a1 * b[4] + a3 * b[5] + a5];
	};
	const at = (op: string, x: number, y: number) => marks.push({ op, x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
	const ops: Record<string, (...n: number[]) => unknown> = {
		save: () => stack.push(m),
		restore: () => { m = stack.pop() ?? m; },
		setTransform: (...n) => { m = n as Matrix; },
		translate: (x, y) => mul([1, 0, 0, 1, x, y]),
		scale: (x, y) => mul([x, 0, 0, y, 0, 0]),
		rotate: a => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
		fillRect: (x, y, w, h) => { at("fillRect", x, y); at("fillRect", x + w, y + h); },
		clearRect: (x, y, w, h) => { at("clearRect", x, y); at("clearRect", x + w, y + h); },
		ellipse: (x, y, rx, ry) => { at("ellipse", x - rx, y - ry); at("ellipse", x + rx, y + ry); },
		createRadialGradient: () => ({ addColorStop() {} }),
		createLinearGradient: () => ({ addColorStop() {} }),
	};
	const ctx = new Proxy({} as Record<string, unknown>, {
		get: (_, key: string) => (...args: unknown[]) => {
			calls.push(key + JSON.stringify(args));
			return ops[key]?.(...(args as number[]));
		},
		set: (_, key: string, value) => {
			if (key === "lineWidth") widths.push(value * Math.hypot(m[0], m[1]));
			calls.push(`${key}=${value}`);
			return true;
		},
	});
	const el = { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
	return { el, calls, marks, widths, transform: () => m, depth: () => stack.length };
}

function draw(def: FaceDefinition, options?: StillOptions, width?: number, height?: number) {
	const c = canvas(width, height);
	renderFaceStill(c.el, def, options);
	return c;
}

const glassesMarks = (c: ReturnType<typeof canvas>) => c.marks.filter(m => m.op === "ellipse");

describe("renderFaceStill", () => {
	const scope = globalThis as { Path2D?: unknown };
	const original = scope.Path2D;
	beforeEach(() => { scope.Path2D = class {
			constructor() { return new Proxy(this, { get: () => () => {} }); }
		}; });
	afterEach(() => { scope.Path2D = original; });

	test("draws the same still every time, for every pack and focus", () => {
		for (const def of packs) for (const focus of ["face", "eyes", "mouth", "icon"] as const) {
			const first = draw(def, { focus, state: "thinking", emotion: "playful" });
			expect(first.calls.length).toBeGreaterThan(10);
			expect(draw(def, { focus, state: "thinking", emotion: "playful" }).calls).toEqual(first.calls);
		}
	});

	test("icon focus adjusts only the fullscreen Storybook drawing, not its source pack", () => {
		const classic = pack("classic");
		const before = structuredClone(classic);
		const icon = draw(classic, { focus: "icon" }, 36, 36);
		expect(icon.calls).not.toEqual(draw(classic, { focus: "face" }, 36, 36).calls);
		expect(icon.calls).not.toEqual(draw(classic, { focus: "icon", state: "speaking" }, 36, 36).calls);
		expect(classic).toEqual(before);
		const robot = pack("robot");
		expect(draw(robot, { focus: "icon" }).calls).toEqual(draw(robot, { focus: "face" }).calls);
	});

	test("small mouth optics travel with the pack, not its name, and leave large renders alone", () => {
		for (const id of ["corporate", "tape"]) {
			const def = pack(id);
			expect(def.geometry.mouth.opticalSizing).toBe(true);
			def.meta.name = "Remix";
			const normal = structuredClone(def);
			const { opticalSizing, ...mouth } = normal.geometry.mouth;
			normal.geometry.mouth = mouth;
			const disabled = structuredClone(def);
			disabled.geometry.mouth.opticalSizing = false;
			for (const [size, bars] of [[32, 3], [48, 5], [80, 7], [160, 9], [512, 9]]) {
				const sized = draw(def, {}, size, size);
				const original = draw(normal, {}, size, size);
				expect(draw(disabled, {}, size, size).calls).toEqual(original.calls);
				if (size >= 160) expect(sized.calls).toEqual(original.calls);
				else if (id === "tape") {
					const strokes = (ops: string[]) => ops.filter(op => op === "stroke[]").length;
					expect(strokes(sized.calls) - strokes(original.calls)).toBe(bars - 9);
				} else {
					const changed = sized.widths.filter((w, i) => w !== original.widths[i]);
					expect(changed).toHaveLength(1);
					expect(changed[0]).toBeCloseTo(0.9, 8);
				}
			}
			expect(interpolatePacks(def, normal, 0.25).geometry.mouth.opticalSizing).toBe(true);
			expect(interpolatePacks(def, normal, 0.75).geometry.mouth.opticalSizing).toBeUndefined();
		}
	});

	test("invalid optical sizing fails before painting or replacing the live face", () => {
		const c = canvas();
		const face = new FaceRenderer({ canvas: c.el });
		const def = pack("robot");
		for (const invalid of [0, "true", null, {}]) {
			Object.assign(def.geometry.mouth, { opticalSizing: invalid });
			expect(validatePack(def).ok).toBe(false);
			expect(() => face.loadFace(def)).toThrow("geometry.mouth.opticalSizing");
			expect(() => renderFaceStill(c.el, def)).toThrow("geometry.mouth.opticalSizing");
		}
		expect(c.calls).toEqual([]);
	});

	test("never schedules a frame", () => {
		const g = globalThis as { requestAnimationFrame?: unknown };
		const previous = g.requestAnimationFrame;
		g.requestAnimationFrame = () => { throw new Error("a still started a loop"); };
		try { draw(pack("robot"), { state: "speaking" }); } finally { g.requestAnimationFrame = previous; }
	});

	test("leaves the definition and the canvas transform as they were", () => {
		const def = pack("axolotl");
		const before = structuredClone(def);
		const c = draw(def, { focus: "eyes" });
		expect(def).toEqual(before);
		expect(c.transform()).toEqual([1, 0, 0, 1, 0, 0]);
		expect(c.depth()).toBe(0);
	});

	test("refuses an invalid face before touching the canvas", () => {
		const def = pack("robot");
		delete (def.geometry as Partial<FaceDefinition["geometry"]>).mouth;
		const c = canvas();
		expect(() => renderFaceStill(c.el, def)).toThrow("geometry.mouth is required");
		expect(c.calls).toEqual([]);
	});

	test("fills the whole canvas with the pack's background at any crop and shape", () => {
		for (const [w, h] of [[160, 120], [96, 96], [60, 200], [400, 80]]) for (const focus of ["face", "eyes", "mouth", "icon"] as const) {
			const [a, b] = draw(pack("robot"), { focus }, w, h).marks.filter(m => m.op === "fillRect");
			expect(a.x).toBeLessThanOrEqual(0.01);
			expect(a.y).toBeLessThanOrEqual(0.01);
			expect(b.x).toBeGreaterThanOrEqual(w - 0.01);
			expect(b.y).toBeGreaterThanOrEqual(h - 0.01);
		}
	});

	test("shows the expression asked for", () => {
		const def = pack("robot");
		const idle = draw(def).calls;
		expect(draw(def, { state: "sleeping" }).calls).not.toEqual(idle);
		expect(draw(def, { emotion: "surprised" }).calls).not.toEqual(idle);
		expect(draw(def, { state: "idle", emotion: "neutral" }).calls).toEqual(idle);
	});

	test("an eye close-up is larger than the whole face and keeps glasses in frame", () => {
		const def = pack("classic");
		def.geometry.accessories = [{ id: "g", type: "glasses", shape: "round", anchor: { x: 0, y: 0 }, frameWidth: 0.11, frameHeight: 0.08, layer: "overlay" }];
		for (const [w, h] of [[160, 120], [96, 96], [60, 200]]) {
			const face = glassesMarks(draw(def, {}, w, h));
			const eyes = glassesMarks(draw(def, { focus: "eyes" }, w, h));
			const span = (all: Mark[]) => Math.max(...all.map(m => m.x)) - Math.min(...all.map(m => m.x));
			expect(span(eyes)).toBeGreaterThan(span(face) * 1.1);
			for (const m of eyes) {
				expect(m.x).toBeGreaterThanOrEqual(0);
				expect(m.x).toBeLessThanOrEqual(w);
				expect(m.y).toBeGreaterThanOrEqual(0);
				expect(m.y).toBeLessThanOrEqual(h);
			}
		}
	});

	test("draws every outfit on a face without changing it", () => {
		const def = pack("red-panda");
		const plain = draw(def).calls.length;
		for (const { id } of OUTFITS) expect(draw(dressFace(def, id)).calls.length).toBeGreaterThan(plain);
	});
});
