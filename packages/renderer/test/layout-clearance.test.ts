import { afterAll, beforeAll, expect, test } from "bun:test";
import { bodyBounds } from "../src/body-fit.js";
import { drawBody } from "../src/draw/body.js";
import { drawDecorations } from "../src/draw/decorations.js";
import { drawMouth } from "../src/draw/mouth.js";
import { computeSceneFrame } from "../src/draw/scene.js";
import { createDefaultGeometry } from "../src/face-loader.js";
import { BODY_SHAPES, DECORATION_TYPES } from "../src/options.js";
import type { CurrentState, TargetState } from "../src/types.js";

const CURRENT: CurrentState = {
	amplitude: 0, lookX: 0, lookY: 0, mouthOpen: 0, browLeft: 0, browRight: 0, lidTop: 1, shake: 0,
	breathe: 0, pulse: 0, happiness: 0, confusion: 0, eyeScaleL: 1, eyeScaleR: 1, tilt: 0, bounce: 1,
	blushAlpha: 0, winkL: 0, winkR: 0, squint: 0, mouthWidth: 0, mouthAsymmetry: 0, eyeSlopeL: 0, eyeSlopeR: 0,
};
const TARGET: TargetState = {
	state: "idle", emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1,
	amplitude: 0, lookX: 0, lookY: 0, color: null, winkLeft: 0, winkRight: 0, progress: null,
};

type Point = [number, number];

const originalPath = globalThis.Path2D;
beforeAll(() => {
	// Bun has no SVG rasterizer. Charge each painted torso its full artboard
	// below. qa:bodies exercises the individual paths on real canvases.
	globalThis.Path2D = class { addPath() {} } as unknown as typeof Path2D;
});
afterAll(() => { globalThis.Path2D = originalPath; });

/** Records painted points, sampling curves, so layout can be checked without a browser. */
function recorder() {
	let matrix = [1, 0, 0, 1, 0, 0];
	const stack: number[][] = [];
	let path: Point[] = [];
	let last: Point = [0, 0];
	const painted: Point[] = [];
	const add = (x: number, y: number) => {
		const [a, b, c, d, e, f] = matrix;
		path.push([a * x + c * y + e, b * x + d * y + f]);
		last = [x, y];
	};
	const bezier = (x1: number, y1: number, x2: number, y2: number, x: number, y: number) => {
		const [sx, sy] = last;
		for (let i = 1; i <= 24; i++) {
			const t = i / 24, u = 1 - t;
			add(u ** 3 * sx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x, u ** 3 * sy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y);
		}
	};
	const ellipse = (x: number, y: number, rx: number, ry: number) => {
		for (let i = 0; i < 24; i++) add(x + rx * Math.cos(i * Math.PI / 12), y + ry * Math.sin(i * Math.PI / 12));
	};
	const multiply = (a: number, b: number, c: number, d: number, e: number, f: number) => {
		const m = matrix;
		matrix = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
	};
	const ctx = {
		lineWidth: 1,
		save() { stack.push(matrix); },
		restore() { matrix = stack.pop() ?? matrix; },
		translate(x: number, y: number) { multiply(1, 0, 0, 1, x, y); },
		rotate(r: number) { multiply(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0); },
		scale(x: number, y: number) { multiply(x, 0, 0, y, 0, 0); },
		transform: multiply,
		createLinearGradient() { return { addColorStop() {} }; },
		beginPath() { path = []; },
		closePath() {},
		moveTo: add,
		lineTo: add,
		bezierCurveTo: bezier,
		quadraticCurveTo(x1: number, y1: number, x: number, y: number) {
			const [sx, sy] = last;
			bezier(sx + (x1 - sx) * 2 / 3, sy + (y1 - sy) * 2 / 3, x + (x1 - x) * 2 / 3, y + (y1 - y) * 2 / 3, x, y);
		},
		arcTo(x1: number, y1: number, x: number, y: number) { add(x1, y1); add(x, y); },
		rect(x: number, y: number, w: number, h: number) { add(x, y); add(x + w, y + h); },
		roundRect(x: number, y: number, w: number, h: number) { add(x, y); add(x + w, y + h); },
		arc(x: number, y: number, r: number) { ellipse(x, y, r, r); },
		ellipse,
		fill(shape?: Path2D) { if (!shape) painted.push(...path); },
		stroke(shape?: Path2D) {
			if (shape) return;
			const r = ctx.lineWidth / 2 * Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]));
			for (const [x, y] of path) painted.push([x - r, y], [x + r, y], [x, y - r], [x, y + r]);
		},
	};
	const range = (axis: 0 | 1) => {
		const values = painted.map(p => p[axis]);
		return { min: Math.min(...values), max: Math.max(...values) };
	};
	return { painted, ctx: ctx as unknown as CanvasRenderingContext2D, x: () => range(0), y: () => range(1) };
}

function decorate(type: (typeof DECORATION_TYPES)[number], size: number, w = 400, h = 400) {
	const geom = createDefaultGeometry();
	const { unit, cx, cy } = computeSceneFrame(w, h, geom);
	const r = recorder();
	const anchors = { unit, cx, eyeY: cy + geom.eyeY * unit, eyeSpacing: geom.eyeSpacing * unit, eyeW: geom.eyeW * unit, mouthCY: cy + geom.mouthY * unit };
	drawDecorations(r.ctx, anchors, [{ type, size, enabled: true, alpha: 1, color: "#000000" }]);
	return { x: r.x(), y: r.y() };
}

for (const type of DECORATION_TYPES) {
	test(`${type} stays in the picture, keeps its place and grows with size`, () => {
		const areas = [0.1, 0.5, 2].map((size) => {
			const { x, y } = decorate(type, size);
			expect(Math.min(x.min, y.min)).toBeGreaterThanOrEqual(0);
			expect(Math.max(x.max, y.max)).toBeLessThanOrEqual(400);
			return (x.max - x.min) * (y.max - y.min);
		});
		expect(areas[1]).toBeGreaterThan(areas[0]);
		expect(areas[2]).toBeGreaterThan(areas[1]);
		// Position depends on the face, not on the canvas around it.
		const square = decorate(type, 0.5), tall = decorate(type, 0.5, 400, 900);
		expect(tall.y.min - 450).toBeCloseTo(square.y.min - 200, 6);
		expect(tall.x.min).toBeCloseTo(square.x.min, 6);
	});
}

test("a body stays below an open, moving mouth when there is no head to cover it", () => {
	for (const shape of BODY_SHAPES) for (const mouthStyle of ["curve", "fang", "circle", "cat"] as const) for (const extra of [{}, { bodyW: 0.52, bodyH: 0.38, bodyAnchorY: 0.34 }, { bodyNeckEnabled: false, bodyShouldersSlope: -0.1 }, { bodyArmsDrop: -0.3 }]) {
		const geom = Object.assign(createDefaultGeometry(), { bodyEnabled: true, bodyShape: shape, bodyShadowAlpha: 0, mouthStyle, mouthRenderer: "fill" }, extra);
		const { unit, cx, cy } = computeSceneFrame(400, 400, geom);
		for (const happiness of [-1, 0, 1]) for (const tilt of [-0.08, 0, 0.08]) {
			const current = Object.assign({ ...CURRENT }, { mouthOpen: geom.mouthOpenMax, amplitude: 1, happiness, tilt, breathe: -1 });
			const breathY = -unit * geom.breathY;
			const body = recorder(), mouth = recorder();
			drawBody(body.ctx, unit, cx, cy, breathY, current, geom, false);
			const torsoTop = cy + unit * bodyBounds(geom).minY;
			mouth.ctx.translate(cx, cy);
			mouth.ctx.rotate(tilt);
			mouth.ctx.scale(1.06, 1.06);
			mouth.ctx.translate(-cx, -cy);
			drawMouth(mouth.ctx, current, geom, TARGET, "reacting", unit, cx, cy + unit * geom.mouthY + breathY);
			expect(mouth.y().max).toBeLessThan(Math.min(torsoTop, body.y().min));
		}
	}
});

test("shoulders fall away evenly on both sides", () => {
	const geom = Object.assign(createDefaultGeometry(), { bodyEnabled: true, bodyShape: "capsule", bodyShadowAlpha: 0, bodyNeckEnabled: false, bodyArmsEnabled: false, bodyShouldersW: .48 });
	const r = recorder();
	drawBody(r.ctx, 400, 0, 0, 0, CURRENT, geom, true);
	const edge = (x: number) => r.painted.filter(p => Math.abs(p[0] - x) < 1e-6).map(p => p[1]).sort((a, b) => a - b);
	const { min, max } = r.x();
	expect(min).toBeCloseTo(-max, 6);
	expect(edge(min)).toEqual(edge(max));
});
