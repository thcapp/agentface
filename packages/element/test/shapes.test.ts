import { describe, expect, test } from "bun:test";
import { DISPLAY_SHAPES, isDisplayShape, shapeFit, shapePoints, shapeRadii } from "../src/shapes.js";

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
		// Classic's outermost features, as shares of the face's own square.
		const features = [[0.39, 0.0], [0.375, 0.2], [0.21, -0.27]];
		for (const shape of DISPLAY_SHAPES) {
			for (let t = 0; t < 240; t += 0.5) {
				const radii = shapeRadii(shape, t, 0);
				for (const [fx, fy] of features) {
					for (const x of [fx, -fx]) {
						const i = Math.round((Math.atan2(fy, x) / (Math.PI * 2)) * radii.length + radii.length) % radii.length;
						expect(Math.hypot(x, fy) * shapeFit(shape), `${shape} at ${t}s`).toBeLessThan(radii[i] / 2);
					}
				}
			}
		}
	});

	test("living shapes change slowly; the circle does not", () => {
		for (const shape of DISPLAY_SHAPES) {
			const move = (a: number, b: number) =>
				Math.max(...shapeRadii(shape, a).map((r, i) => Math.abs(r - shapeRadii(shape, b)[i])));
			if (shape === "circle") expect(move(0, 5)).toBe(0);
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
