import { expect, test } from "bun:test";
import { blendGeometry, frameBox, timing, phase, proportions, sameFace } from "../src/transition.js";
import { computeSceneFrame } from "../src/draw/scene.js";
import { withBody } from "../src/body-choice.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors } from "../src/face-loader.js";
import { interpolatePacks } from "../src/face-generator.js";
import type { FaceDefinition } from "../src/types.js";

test("frozen frames preserve proportions and land on whole backing pixels across a resize", () => {
	const wide = { width: 501, height: 201 };
	expect(frameBox(wide, 201, 501)).toEqual({ x: -150, y: 150, w: 501, h: 201 });
	expect(frameBox(wide, 501, 201)).toEqual({ x: 0, y: 0, w: 501, h: 201 });
	expect(frameBox(wide, 320, 134)).toEqual({ x: -7, y: 0, w: 334, h: 134 });
	expect(frameBox({ width: 129, height: 201 }, 402, 258)).toEqual({ x: 72, y: -72, w: 258, h: 402 });
});

function geometry(pack: FaceDefinition) {
	const result = createDefaultGeometry();
	applyFaceDefinition(pack, result, createStateColors(), createEmotionColors());
	return result;
}

test("the default and zero duration cut, including under reduced motion", () => {
	for (const reduced of [true, false]) {
		expect(timing(undefined, reduced)).toEqual({ style: "cut", ms: 0 });
		for (const style of ["cut", "blend", "trace"] as const) {
			for (const ms of [0, -1, 0.5, 2001, Number.POSITIVE_INFINITY]) {
				expect(timing({ style, ms }, reduced)).toEqual({ style: "cut", ms: 0 });
			}
		}
	}
	expect(timing({ style: "trace" }, false)).toEqual({ style: "trace", ms: 560 });
	expect(timing({ style: "blend", ms: 1 }, false)).toEqual({ style: "fade", ms: 80 });
	expect(timing({ style: "trace", ms: 2000 }, true)).toEqual({ style: "fade", ms: 120 });
});

test("Face meets the fitted screen, not an imaginary full-width Robot", async () => {
	const pack = async (id: string) => await Bun.file(new URL(`../../../faces/community/${id}.face.json`, import.meta.url)).json() as FaceDefinition;
	const face = await pack("classic");
	const robot = await pack("robot");
	expect(sameFace(face, structuredClone(face))).toBe(true);
	expect(sameFace(face, { ...robot, meta: face.meta })).toBe(false);
	const a = geometry(face);
	for (const b of [geometry(robot), geometry(withBody(robot, "rover"))]) {
		for (const [w, h] of [[64, 64], [160, 512], [512, 160]]) {
			const at = computeSceneFrame(w, h, b);
			const unit = Math.min(w, h);
			const { from, to } = blendGeometry(a, b, w, h, 0.6);
			expect(to).toBe(b);
			expect(from.mouthW * unit).toBeCloseTo(at.featureUnit * b.mouthW);
			expect(from.eyeSpacing * unit).toBeCloseTo(at.featureUnit * b.eyeSpacing);
			expect(h / 2 + from.eyeY * unit).toBeCloseTo(at.featureY + at.featureUnit * b.eyeY);
			expect(h / 2 + from.mouthY * unit).toBeCloseTo(at.featureY + at.featureUnit * b.mouthY);
			expect(blendGeometry(b, a, w, h, 0.4).to).toEqual(from);
			expect(blendGeometry(a, b, w, h, 0).from).toBe(a);
		}
	}
});

test("a live blend follows the generator without copying artwork into each frame", async () => {
	const packs = await Promise.all(["classic", "axolotl", "owl", "zen"].map(id =>
		Bun.file(new URL(`../../../faces/community/${id}.face.json`, import.meta.url)).json() as Promise<FaceDefinition>));
	for (const [i, start] of packs.entries()) {
		const end = packs[(i + 1) % packs.length];
		const a = geometry(start);
		const b = geometry(end);
		for (const t of [0.1, 0.49, 0.5, 0.51, 0.9]) {
			const projected = proportions(a, b, t, true);
			const expected = interpolatePacks(start, end, t);
			expect(projected).toMatchObject({
				eyeW: expected.geometry.eyes.baseWidth,
				eyeH: expected.geometry.eyes.baseHeight,
				eyeY: expected.geometry.eyes.verticalPosition,
				mouthY: expected.geometry.mouth.verticalPosition,
				featureColor: expected.palette.feature,
				headW: expected.geometry.head?.width,
				headFillColor: expected.palette.head?.fill,
			});
			expect(projected).not.toHaveProperty("headArt");
			expect(proportions(a, b, t, false)).not.toHaveProperty("headW");
		}
	}
});

test("reduced motion still bridges the swap but never squashes", () => {
	expect(timing({ style: "blend", ms: 900 }, true)).toEqual({ style: "fade", ms: 120 });
	expect(phase(0.5, "fade")).toMatchObject({ mix: 0.5, squash: 0 });
	expect(timing({ style: "cut" }, true).ms).toBe(0);
	expect(timing({ style: "trace", ms: Number.NaN }, false).ms).toBe(0);
});

test("discrete change is centered on the blink and endpoints are exact", () => {
	expect(phase(0, "blend")).toEqual({ t: 0, mix: 0, squash: 0 });
	expect(phase(0.5, "blend")).toEqual({ t: 0.5, mix: 0.5, squash: 1 });
	expect(phase(1, "blend")).toEqual({ t: 1, mix: 1, squash: 0 });
	for (let i = 0; i <= 100; i++) {
		const { mix, squash } = phase(i / 100, "blend");
		if (mix > 0 && mix < 1) expect(squash).toBeGreaterThan(0.5);
	}
});

test("artwork doesn't cut between samples or spend a second on a closed eye", () => {
	for (const ms of [80, 160, 239]) {
		expect(timing({ style: "blend", ms }, false)).toEqual({ style: "fade", ms });
	}
	for (const ms of [240, 320, 560, 720, 2000]) {
		expect(timing({ style: "blend", ms }, false)).toEqual({ style: "blend", ms });
		for (const fps of [30, 60]) {
			for (const offset of [0, 0.25, 0.5, 0.75]) {
				let previous = 0;
				let blended = 0;
				for (let i = 0; i <= Math.ceil(ms * fps / 1000); i++) {
					const { mix, squash } = phase((i + offset) * 1000 / fps / ms, "blend", ms);
					expect(mix).toBeGreaterThanOrEqual(previous);
					expect(mix - previous).toBeLessThan(ms >= 560 ? 0.2 : 0.45);
					if (mix > 0 && mix < 1) {
						expect(squash).toBeGreaterThan(0.5);
						blended++;
					}
					previous = mix;
				}
				expect(blended).toBeGreaterThanOrEqual(3);
				expect(previous).toBe(1);
			}
		}
	}
	expect(phase(0.3, "blend", 2000).squash).toBe(0);
	expect(phase(0.7, "blend", 2000).squash).toBe(0);
});
