import { describe, expect, test } from "bun:test";
import { DISPLAY_SHAPES, ShapeOutline, isDisplayShape, shapeFit, shapePoints, shapeRadii } from "../src/shapes.js";

describe("display shapes", () => {
	test("every outline stays inside its box for minutes, quiet or loud", () => {
		for (const shape of DISPLAY_SHAPES) {
			for (let t = 0; t < 240; t += 0.5) {
				for (const level of [0, 1]) {
					for (const [x, y] of shapePoints(shapeRadii(shape, t, level), 300, 200)) {
						expect(x >= 50 - 1e-6 && x <= 250 + 1e-6 && y >= -1e-6 && y <= 200 + 1e-6).toBe(true);
					}
				}
			}
		}
	});

	test("a wide smile and a deep frown never cross the outline", () => {
		// The rendered Classic envelope includes glints, dimples, tilted
		// asymmetric frowns and the settling overshoot after an alert.
		const reach = 0.48;
		for (const shape of DISPLAY_SHAPES) {
			let closest = 1;
			for (let t = 0; t < 240; t += 0.25) {
				const radii = shapeRadii(shape, t, 1);
				// Half a polygon step accounts for the chords between samples.
				closest = Math.min(closest, Math.min(...radii) * Math.cos(Math.PI / radii.length) / 2);
			}
			expect(shapeFit(shape) * reach, shape).toBeLessThan(closest);
		}
	});

	test("the face and outline morph together, even when interrupted", () => {
		const host = { style: {} } as HTMLElement;
		const canvas = { style: { transform: "", removeProperty() { this.transform = ""; } } } as HTMLCanvasElement;
		const outline = new ShapeOutline(host, canvas, () => ({ level: 1, color: "#ffffff" }));
		outline.setVisible(false); // Step the animation ourselves.
		outline.resize(300, 300);
		const scale = () => canvas.style.transform ? Number(canvas.style.transform.slice(6, -1)) : 1;
		const advance = (ms: number) => outline["paint"](outline["morphStart"] + ms);
		for (const a of DISPLAY_SHAPES) for (const b of DISPLAY_SHAPES) {
			if (a === b) continue;
			outline.set(a);
			advance(700);
			expect(canvas.style.transform).toBe("");
			outline.set(b);
			advance(0);
			expect(scale() * shapeFit(b)).toBeCloseTo(shapeFit(a), 6);
			advance(325);
			const halfway = scale() * shapeFit(b);
			expect(halfway).toBeCloseTo((shapeFit(a) + shapeFit(b)) / 2, 6);
			outline.set(a);
			advance(0);
			expect(scale() * shapeFit(a)).toBeCloseTo(halfway, 6);
			outline.setReducedMotion(true);
			advance(10);
			expect(canvas.style.transform).toBe("");
			outline.setReducedMotion(false);
		}
	});

	test("living shapes change slowly; the circle and square do not", () => {
		for (const shape of DISPLAY_SHAPES) {
			const move = (a: number, b: number) =>
				Math.max(...shapeRadii(shape, a).map((r, i) => Math.abs(r - shapeRadii(shape, b)[i])));
			if (shape === "circle" || shape === "square") expect(move(0, 5)).toBe(0);
			else {
				expect(move(0, 3)).toBeGreaterThan(0.008);
				// No visible jump from one frame to the next.
				for (let t = 0; t < 60; t += 1) expect(move(t, t + 1 / 60)).toBeLessThan(0.006);
			}
		}
	});

	test("pulse answers the voice", () => {
		const spread = (level: number) => {
			const radii = shapeRadii("pulse", 2, level);
			return Math.max(...radii) - Math.min(...radii);
		};
		expect(spread(1)).toBeGreaterThan(spread(0) * 3);
		expect(shapeRadii("pulse", 2, Number.NaN)).toEqual(shapeRadii("pulse", 2, 0));
	});

	test("only known names are shapes", () => {
		expect(isDisplayShape("blob")).toBe(true);
		for (const value of [null, "", "pebble", "__proto__"]) expect(isDisplayShape(value)).toBe(false);
	});
});
