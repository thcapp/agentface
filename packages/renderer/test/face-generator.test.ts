import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	ARCHETYPES,
	generateFromArchetype,
	generateFromPersonality,
	generateFromDescription,
	interpolatePacks,
	computeEnergy,
	evolve,
} from "../src/face-generator.js";
import type { Archetype, Personality } from "../src/face-generator.js";
import { validatePack } from "../src/pack-resolver.js";
import type { FaceDefinition } from "../src/types.js";

// ---------------------------------------------------------------------------
// generateFromArchetype
// ---------------------------------------------------------------------------

describe("generateFromArchetype", () => {
	for (const archetype of ARCHETYPES) {
		test(`produces valid FaceDefinition for "${archetype.name}"`, () => {
			const face = generateFromArchetype(archetype);
			expect(face.meta.name).toBe(archetype.name);
			expect(face.$type).toBe("face");
			expect(face.geometry.eyes.style).toBeTruthy();
			expect(face.geometry.eyes.baseWidth).toBeGreaterThan(0);
			expect(face.geometry.eyes.baseHeight).toBeGreaterThan(0);
			expect(face.geometry.eyes.spacing).toBeGreaterThan(0);
			expect(face.geometry.mouth.width).toBeGreaterThan(0);
			expect(face.geometry.head?.shape).toBeTruthy();
			expect(face.palette.states).toBeTruthy();
			expect(face.personality).toBeTruthy();
			expect(face.animation?.blinkInterval?.[0]).toBeGreaterThan(0);
			expect(face.animation?.blinkInterval?.[1]).toBeGreaterThan(
				face.animation!.blinkInterval![0],
			);
		});
	}

	test("variation=0 produces exact archetype values (no offsets)", () => {
		const arch = ARCHETYPES[0]; // Friendly Helper
		const faceA = generateFromArchetype(arch, 0);
		const faceB = generateFromArchetype(arch, 0);

		// Two calls with variation=0 must be identical (deterministic)
		expect(faceA.geometry.eyes.baseWidth).toBe(faceB.geometry.eyes.baseWidth);
		expect(faceA.geometry.eyes.baseHeight).toBe(faceB.geometry.eyes.baseHeight);
		expect(faceA.geometry.eyes.spacing).toBe(faceB.geometry.eyes.spacing);

		// With variation=1.0, values should differ from variation=0
		const faceC = generateFromArchetype(arch, 1.0);
		// At least some numeric values should differ
		const widthDiffers = faceA.geometry.eyes.baseWidth !== faceC.geometry.eyes.baseWidth;
		const spacingDiffers = faceA.geometry.eyes.spacing !== faceC.geometry.eyes.spacing;
		const headDiffers = faceA.geometry.head?.width !== faceC.geometry.head?.width;
		expect(widthDiffers || spacingDiffers || headDiffers).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// generateFromPersonality — input clamping
// ---------------------------------------------------------------------------

describe("generateFromPersonality", () => {
	test("clamps out-of-range inputs without error", () => {
		const extreme: Personality = {
			energy: 5.0,
			expressiveness: -2.0,
			warmth: 100,
			stability: -0.5,
			playfulness: 1.5,
		};
		const face = generateFromPersonality("test-extreme", extreme);
		expect(face.meta.name).toBe("test-extreme");
		expect(face.$type).toBe("face");

		// Blink intervals must be positive and ordered
		expect(face.animation!.blinkInterval![0]).toBeGreaterThan(0);
		expect(face.animation!.blinkInterval![1]).toBeGreaterThan(
			face.animation!.blinkInterval![0],
		);

		// Mouth constraints must be ordered
		const mc = face.geometry.mouth.constraints!;
		expect(mc.widthMax!).toBeGreaterThanOrEqual(mc.widthMin!);
		expect(mc.openMax!).toBeGreaterThanOrEqual(mc.openMin!);
	});

	test("produces valid face from normal inputs", () => {
		const face = generateFromPersonality("normal-bot", {
			energy: 0.5,
			expressiveness: 0.5,
			warmth: 0.5,
			stability: 0.5,
			playfulness: 0.5,
		});
		expect(face.meta.name).toBe("normal-bot");
		expect(face.geometry.eyes.baseWidth).toBeGreaterThan(0);
	});

	test("micro-expression intervals are positive after clamping", () => {
		const face = generateFromPersonality("micro-test", {
			energy: -10,
			expressiveness: 0.5,
			warmth: 0.5,
			stability: 0.5,
			playfulness: -5,
		});
		const micro = face.animation!.microExpressions!;
		expect(micro.eyeDart!.interval![0]).toBeGreaterThan(0);
		expect(micro.eyeDart!.interval![1]).toBeGreaterThan(micro.eyeDart!.interval![0]);
		expect(micro.mouthTwitch!.interval![0]).toBeGreaterThan(0);
		expect(micro.mouthTwitch!.interval![1]).toBeGreaterThan(micro.mouthTwitch!.interval![0]);
	});
});

// ---------------------------------------------------------------------------
// generateFromDescription — order independence
// ---------------------------------------------------------------------------

describe("generateFromDescription", () => {
	test("is order-independent for keyword matching", () => {
		const faceA = generateFromDescription("test-a", "friendly calm");
		const faceB = generateFromDescription("test-b", "calm friendly");

		// Personality traits should be identical regardless of word order
		expect(faceA.personality!.warmth).toBe(faceB.personality!.warmth);
		expect(faceA.personality!.energy).toBe(faceB.personality!.energy);
		expect(faceA.personality!.stability).toBe(faceB.personality!.stability);
		expect(faceA.personality!.expressiveness).toBe(faceB.personality!.expressiveness);
		expect(faceA.personality!.playfulness).toBe(faceB.personality!.playfulness);
	});

	test("multi-keyword order independence", () => {
		const faceA = generateFromDescription("test-a", "playful warm energetic");
		const faceB = generateFromDescription("test-b", "energetic playful warm");
		const faceC = generateFromDescription("test-c", "warm energetic playful");

		expect(faceA.personality!.energy).toBe(faceB.personality!.energy);
		expect(faceB.personality!.energy).toBe(faceC.personality!.energy);
		expect(faceA.personality!.warmth).toBe(faceC.personality!.warmth);
	});

	test("produces valid face from description", () => {
		const face = generateFromDescription("blue-bot", "a friendly warm blue robot");
		expect(face.meta.name).toBe("blue-bot");
		expect(face.geometry.eyes.style).toBeTruthy();
	});
});

describe("generated metadata", () => {
	const schema = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../protocol/v1/face.schema.json"), "utf8"));
	const limits = schema.properties.meta.properties;
	const check = ({ meta }: FaceDefinition) => {
		expect(meta.name.trim().length).toBeGreaterThan(0);
		expect([...meta.name].length).toBeLessThanOrEqual(limits.name.maxLength);
		expect([...(meta.description ?? "")].length).toBeLessThanOrEqual(limits.description.maxLength);
	};

	test("bounds custom names by code point in all generator entry points", () => {
		const full = "a".repeat(limits.name.maxLength - 1) + "\u{1D49C}";
		const name = full + "extra".repeat(50);
		for (const face of [
			generateFromArchetype({ ...ARCHETYPES[0], name }),
			generateFromPersonality(name, ARCHETYPES[0].personality),
			generateFromDescription(name, "warm"),
		]) {
			check(face);
			expect(face.meta.name).toBe(full);
		}
		check(generateFromDescription("   ", "friendly"));
	});

	test("repeated evolution reserves room for one mutation suffix", () => {
		const other = generateFromArchetype(ARCHETYPES[1]);
		for (const name of ["Fixture", "a".repeat(limits.name.maxLength)]) {
			let face = generateFromDescription(name, "warm");
			for (let i = 0; i < 8; i++) {
				face = evolve([face, other], [2, 1])[1];
				check(face);
				expect(face.meta.name.endsWith(" (mutant)")).toBe(true);
				expect(face.meta.name).not.toContain("(mutant) (mutant)");
			}
		}
	});
});

// ---------------------------------------------------------------------------
// interpolatePacks
// ---------------------------------------------------------------------------

describe("interpolatePacks", () => {
	const faceA = generateFromArchetype(ARCHETYPES[0], 0); // Friendly Helper
	const faceB = generateFromArchetype(ARCHETYPES[3], 0); // Technical Expert

	test("t=0 returns pack A values", () => {
		const result = interpolatePacks(faceA, faceB, 0);
		expect(result.geometry.eyes.baseWidth).toBe(faceA.geometry.eyes.baseWidth);
		expect(result.geometry.eyes.baseHeight).toBe(faceA.geometry.eyes.baseHeight);
		expect(result.geometry.eyes.spacing).toBe(faceA.geometry.eyes.spacing);
		expect(result.geometry.mouth.width).toBe(faceA.geometry.mouth.width);
		expect(result.geometry.eyes.style).toBe(faceA.geometry.eyes.style);
		expect(result.geometry.head?.shape).toBe(faceA.geometry.head?.shape);
	});

	test("t=1 returns pack B values", () => {
		const result = interpolatePacks(faceA, faceB, 1);
		expect(result.geometry.eyes.baseWidth).toBe(faceB.geometry.eyes.baseWidth);
		expect(result.geometry.eyes.baseHeight).toBe(faceB.geometry.eyes.baseHeight);
		expect(result.geometry.eyes.spacing).toBe(faceB.geometry.eyes.spacing);
		expect(result.geometry.mouth.width).toBe(faceB.geometry.mouth.width);
		expect(result.geometry.eyes.style).toBe(faceB.geometry.eyes.style);
		expect(result.geometry.head?.shape).toBe(faceB.geometry.head?.shape);
	});

	test("t=0.5 interpolates numeric values", () => {
		const result = interpolatePacks(faceA, faceB, 0.5);
		const expectedWidth = (faceA.geometry.eyes.baseWidth + faceB.geometry.eyes.baseWidth) / 2;
		expect(result.geometry.eyes.baseWidth).toBeCloseTo(expectedWidth, 6);
	});

	test("preserves body when present", () => {
		const withBody: FaceDefinition = {
			...faceA,
			geometry: {
				...faceA.geometry,
				body: {
					enabled: true,
					shape: "capsule",
					width: 0.5,
					height: 0.6,
				},
			},
		};

		// body from A at t=0
		const resultA = interpolatePacks(withBody, faceB, 0);
		expect(resultA.geometry.body).toBeTruthy();
		expect(resultA.geometry.body!.enabled).toBe(true);

		// body from A at t=0.3 (< 0.5)
		const resultMid = interpolatePacks(withBody, faceB, 0.3);
		expect(resultMid.geometry.body).toBeTruthy();

		// body from B at t=0.7 — B has no body, but snap to B means it falls back to A
		const resultB = interpolatePacks(withBody, faceB, 0.7);
		// Since B has no body, it falls back to A's body
		expect(resultB.geometry.body).toBeTruthy();
	});

	test("preserves accessories when present", () => {
		const withAccessories: FaceDefinition = {
			...faceA,
			accessories: [
				{ id: "hat", type: "antenna", anchor: "top", segments: 3, segmentLength: 0.05 } as any,
			],
		};

		const result = interpolatePacks(withAccessories, faceB, 0);
		expect(result.accessories).toBeTruthy();
		expect(result.accessories!.length).toBe(1);

		const resultMid = interpolatePacks(withAccessories, faceB, 0.3);
		expect(resultMid.accessories).toBeTruthy();
	});

	test("preserves palette.body when present", () => {
		const withPaletteBody: FaceDefinition = {
			...faceA,
			palette: {
				...faceA.palette,
				body: {
					fill: "#FF0000",
					stroke: "#00FF00",
				},
			},
		};

		const result = interpolatePacks(withPaletteBody, faceB, 0.2);
		expect(result.palette.body).toBeTruthy();
		expect(result.palette.body!.fill).toBe("#FF0000");
	});

	test("preserves rendererByState on mouth", () => {
		const withRenderers: FaceDefinition = {
			...faceA,
			geometry: {
				...faceA.geometry,
				mouth: {
					...faceA.geometry.mouth,
					rendererByState: { speaking: "fill" as const, thinking: "line" as const },
				},
			},
		};

		const result = interpolatePacks(withRenderers, faceB, 0.2);
		expect(result.geometry.mouth.rendererByState).toBeTruthy();
		expect(result.geometry.mouth.rendererByState!.speaking).toBe("fill");
	});

	const community = (name: string): FaceDefinition =>
		JSON.parse(readFileSync(resolve(import.meta.dir, `../../../faces/community/${name}.face.json`), "utf8"));
	const expectKept = (source: Record<string, unknown>, blended: Record<string, unknown>, path: string) => {
		for (const [key, value] of Object.entries(source)) {
			const at = `${path}.${key}`;
			expect(blended?.[key], at).toBeDefined();
			if (value && typeof value === "object" && !Array.isArray(value)) {
				expectKept(value as Record<string, unknown>, blended[key] as Record<string, unknown>, at);
			}
		}
	};

	test("keeps every field of every community character", () => {
		const dir = resolve(import.meta.dir, "../../../faces/community");
		for (const file of readdirSync(dir).filter((name) => name.endsWith(".face.json"))) {
			const { meta, ...source } = community(file.replace(".face.json", ""));
			for (const t of [0, 0.5, 1]) {
				const blended = interpolatePacks({ meta, ...source }, { meta, ...source }, t);
				expectKept(source, blended as unknown as Record<string, unknown>, file);
				expect(blended.geometry.head?.artwork).toEqual(source.geometry.head?.artwork);
			}
		}
	});

	test("returns an independent copy of a parent at either end", () => {
		const a = community("axolotl");
		const b = community("robot");
		for (const [t, parent] of [[0, a], [1, b], [-1, a], [2, b]] as const) {
			const copy = interpolatePacks(a, b, t);
			expect(copy).toEqual(parent);
			expect(copy).not.toBe(parent);
			expect(copy.geometry.eyes).not.toBe(parent.geometry.eyes);
		}
	});

	test("blended parts and one-sided overrides can be edited without changing either parent", () => {
		const a = community("lobster");
		a.geometry.body = { shape: "capsule", neck: { width: 0.2 } };
		a.palette.body = { fill: "#aaaaaa" };
		a.states = { ...a.states, thinking: { brows: [0.1, 0.2] } };
		const b = community("robot");
		delete b.accessories;
		delete b.states;
		delete b.emotionDeltas;
		const before = structuredClone([a, b]);
		for (const t of [0.25, 0.75]) {
			const child = interpolatePacks(a, b, t);
			expect(child.accessories).toEqual(a.accessories);
			child.accessories![0].anchor.x = 0.42;
			child.geometry.body!.neck!.width = 0.3;
			child.palette.body!.fill = "#bbbbbb";
			(child.states as Record<string, { brows: number[] }>).thinking.brows[0] = 0.21;
			(child.emotionDeltas!.happy.eyeScale as number[])[0] = 0.12;
			expect([a, b]).toEqual(before);
		}
	});

	test("each evolved child and survivor is independent, even with repeated parents", () => {
		const parent = community("lobster");
		const before = structuredClone(parent);
		const next = evolve([parent, parent, faceB, faceB], [4, 3, 2, 1]);
		for (const face of next) {
			expect(face.accessories).toEqual(before.accessories);
			face.accessories![0].anchor.x = 0.42;
			expect(parent).toEqual(before);
		}
	});

	test("takes artwork whole from the nearer parent", () => {
		const axolotl = community("axolotl");
		const robot = community("robot");
		expect(interpolatePacks(axolotl, robot, 0.4).geometry.head?.artwork).toEqual(axolotl.geometry.head?.artwork);
		expect(interpolatePacks(axolotl, robot, 0.6).geometry.head?.artwork).toEqual(robot.geometry.head?.artwork);
		expect(interpolatePacks(axolotl, faceB, 0.4).geometry.head?.artwork).toEqual(axolotl.geometry.head?.artwork);
		expect(interpolatePacks(axolotl, faceB, 0.6).geometry.head?.artwork).toBeUndefined();
		expect(validatePack(interpolatePacks(axolotl, robot, 0.6)).ok).toBe(true);
	});

	test("a blend keeps the drawing's own chin, portrait layers and matched costume", () => {
		const a = community("lobster");
		const b = community("robot");
		for (const t of [.25, .49, .5, .75]) {
			const artist = t < .5 ? a : b;
			const child = interpolatePacks(a, b, t);
			expect(child.geometry.head?.bodyFit).toEqual(artist.geometry.head?.bodyFit);
			expect(child.geometry.head?.bodyFit).not.toBe(artist.geometry.head?.bodyFit);
			expect(child.meta.bodyPreset).toEqual(artist.meta.bodyPreset);
			expect(child.meta.bodyPreset).not.toBe(artist.meta.bodyPreset);
			expect(validatePack(child).ok).toBe(true);
		}
	});

	test("artwork brings its own author and license through blending and evolution", () => {
		const a = community("lobster");
		const b = community("robot");
		a.meta = { name: "Reef", author: "Artist A", license: "Artist A terms" };
		b.meta = { name: "Radar", author: "Artist B", license: "Artist B terms" };
		for (const [t, source] of [[0.25, a], [0.5, b], [0.75, b]] as const) {
			const blend = interpolatePacks(a, b, t);
			expect(blend.geometry.head!.artwork).toEqual(source.geometry.head!.artwork);
			expect(blend.meta.author).toBe(source.meta.author);
			expect(blend.meta.license).toBe(source.meta.license);
		}
		const child = evolve([a, b], [2, 1])[1];
		expect(child.geometry.head!.artwork).toEqual(a.geometry.head!.artwork);
		expect(child.meta.author).toBe(a.meta.author);
		expect(child.meta.license).toBe(a.meta.license);
	});

	test("unknown artwork credits stay unknown and mixed terms do not imply MIT", () => {
		const art = community("axolotl");
		art.meta = { name: "Pond" };
		const child = interpolatePacks(art, faceB, 0.25);
		expect(child.meta).not.toHaveProperty("author");
		expect(child.meta).not.toHaveProperty("license");
		art.meta.author = "Artist";
		const evolved = evolve([art, faceB], [2, 1])[1];
		expect(evolved.meta.author).toBe("Artist");
		expect(evolved.meta).not.toHaveProperty("license");
		art.meta.license = "Artist terms";
		const plain = interpolatePacks(art, faceB, 0.75);
		expect(plain.geometry.head?.artwork).toBeUndefined();
		expect(plain.meta.author).not.toBe("Artist");
		expect(plain.meta).not.toHaveProperty("license");
	});

	test("blends fields it has no explicit rule for and leaves the parents alone", () => {
		const a = community("axolotl");
		const b = community("robot");
		a.palette.emotionColorBlend = 0.2;
		b.palette.emotionColorBlend = 0.6;
		const before = JSON.stringify([a, b]);
		const blended = interpolatePacks(a, b, 0.5);
		expect(blended.palette.emotionColorBlend).toBeCloseTo(0.4, 6);
		(blended.geometry.head!.artwork as { mounts: { top: number } }).mounts.top = 0;
		expect(JSON.stringify([a, b])).toBe(before);
	});

	test("evolved children keep their parents' artwork", () => {
		const parent = community("axolotl");
		const next = evolve([parent, parent, faceB, faceB], [5, 4, 1, 1]);
		expect(next.length).toBe(4);
		for (const face of next) {
			expect(face.geometry.head?.artwork).toEqual(parent.geometry.head?.artwork);
			expect(validatePack(face).ok).toBe(true);
		}
	});

	test("preserves rendererByEmotion on brows", () => {
		const withRenderers: FaceDefinition = {
			...faceA,
			geometry: {
				...faceA.geometry,
				brows: {
					...faceA.geometry.brows,
					rendererByEmotion: { happy: "arch" as any, sad: "flat" as any },
				},
			},
		};

		const result = interpolatePacks(withRenderers, faceB, 0.2);
		expect(result.geometry.brows?.rendererByEmotion).toBeTruthy();
		expect(result.geometry.brows!.rendererByEmotion!.happy).toBe("arch");
	});
});

// ---------------------------------------------------------------------------
// computeEnergy
// ---------------------------------------------------------------------------

describe("computeEnergy", () => {
	test("returns 0 for a well-formed pack", () => {
		// Use a generated face that should have near-zero energy
		const face = generateFromArchetype(ARCHETYPES[0], 0);
		const energy = computeEnergy(
			{
				eyeW: face.geometry.eyes.baseWidth,
				eyeH: face.geometry.eyes.baseHeight,
				eyeSpacing: face.geometry.eyes.spacing,
				eyeY: face.geometry.eyes.verticalPosition ?? -0.05,
				mouthW: face.geometry.mouth.width,
				mouthY: face.geometry.mouth.verticalPosition ?? 0.13,
				headW: face.geometry.head?.width ?? 0.82,
				headH: face.geometry.head?.height ?? 0.82,
				featureColor: face.palette.feature,
			},
			{
				stateColors: face.palette.states as Record<string, string>,
				feature: face.palette.feature,
			},
		);
		// Energy should be low for a generated face (not necessarily 0 due to density/contrast)
		expect(energy).toBeLessThan(10);
	});

	test("penalizes overlapping features", () => {
		const energy = computeEnergy(
			{
				eyeW: 0.06,
				eyeH: 0.2, // Very tall eyes
				eyeSpacing: 0.16,
				eyeY: -0.05,
				mouthW: 0.12,
				mouthY: 0.05, // Mouth very close to eyes
				headW: 0.82,
				headH: 0.82,
			},
			{},
		);
		expect(energy).toBeGreaterThan(0);
	});
});

// ---------------------------------------------------------------------------
// evolve
// ---------------------------------------------------------------------------

describe("evolve", () => {
	test("returns correct population size", () => {
		const pop = ARCHETYPES.slice(0, 4).map(arch => generateFromArchetype(arch, 0));
		const ratings = [0.9, 0.7, 0.3, 0.1];

		const next = evolve(pop, ratings);
		expect(next.length).toBe(pop.length);
	});

	test("returns empty for empty population", () => {
		expect(evolve([], []).length).toBe(0);
	});

	test("throws on mismatched lengths", () => {
		const pop = [generateFromArchetype(ARCHETYPES[0], 0)];
		expect(() => evolve(pop, [1, 2])).toThrow();
	});

	test("preserves highest-rated individuals", () => {
		const pop = ARCHETYPES.slice(0, 3).map(arch => generateFromArchetype(arch, 0));
		const ratings = [10, 5, 1]; // First face rated highest

		const next = evolve(pop, ratings);
		// Top survivor should be in the result (first element after sorting by rating)
		expect(next[0].meta.name).toBe(pop[0].meta.name);
	});

	test("all children are valid FaceDefinitions", () => {
		const pop = ARCHETYPES.slice(0, 4).map(arch => generateFromArchetype(arch, 0));
		const ratings = [0.9, 0.7, 0.5, 0.3];

		const next = evolve(pop, ratings);
		for (const face of next) {
			expect(face.geometry.eyes.baseWidth).toBeGreaterThan(0);
			expect(face.geometry.eyes.baseHeight).toBeGreaterThan(0);
			expect(face.geometry.mouth.width).toBeGreaterThan(0);
			expect(face.palette.states).toBeTruthy();
		}
	});
});
