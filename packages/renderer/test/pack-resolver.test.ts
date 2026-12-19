import { describe, expect, test } from "bun:test";
import { applyFaceDefinition, createDefaultGeometry, normalizeFaceDefinition } from "../src/face-loader.js";
import { parsePackRef, resolvePack, serializePackRef, validatePack } from "../src/pack-resolver.js";
import type { FaceDefinition } from "../src/types.js";

const validPack = {
	meta: { name: "Test Face" },
	geometry: { eyes: { style: "oval", baseWidth: 0.04, baseHeight: 0.12, spacing: 0.16 }, mouth: { style: "curve", width: 0.12 } },
	palette: { feature: "#111111", states: { idle: "#4FC3F7" } },
};

const source = (opts: { builtin?: unknown; gallery?: unknown; throws?: boolean } = {}) => ({
	builtin: async () => {
		if (opts.throws) throw new Error("network down");
		return opts.builtin ?? null;
	},
	gallery: async () => {
		if (opts.throws) throw new Error("network down");
		return opts.gallery ?? null;
	},
});

describe("validatePack", () => {
	test("accepts a structurally valid pack", () => {
		const r = validatePack(validPack);
		expect(r.ok).toBe(true);
	});

	test("does not mutate its input", () => {
		const input = structuredClone(validPack);
		const before = JSON.stringify(input);
		validatePack(input);
		expect(JSON.stringify(input)).toBe(before);
	});

	test("reports every missing section rather than the first", () => {
		const r = validatePack({});
		expect(r.ok).toBe(false);
		if (!r.ok) {
			expect(r.errors).toContain("meta is required");
			expect(r.errors).toContain("palette is required");
			expect(r.errors).toContain("geometry is required");
		}
	});

	test("rejects non-finite eye dimensions", () => {
		const bad = structuredClone(validPack);
		// biome-ignore lint/suspicious/noExplicitAny: deliberately invalid input
		(bad.geometry.eyes as any).baseWidth = Number.NaN;
		const r = validatePack(bad);
		expect(r.ok).toBe(false);
	});

	test("rejects non-objects", () => {
		for (const bad of [null, undefined, "default", 42, []]) {
			expect(validatePack(bad).ok).toBe(false);
		}
	});
});

describe("parsePackRef", () => {
	test("a bare string is a builtin, so existing records keep working", () => {
		expect(parsePackRef("default")).toEqual({ kind: "builtin", id: "default" });
	});

	test("a gallery: prefix is a gallery reference", () => {
		expect(parsePackRef("gallery:abc123")).toEqual({ kind: "gallery", id: "abc123" });
	});

	test("an inline definition becomes a snapshot", () => {
		const ref = parsePackRef(validPack);
		expect(ref?.kind).toBe("snapshot");
	});

	test("explicit refs round-trip through serialization", () => {
		for (const ref of [
			{ kind: "builtin", id: "kawaii" },
			{ kind: "gallery", id: "xyz789" },
		] as const) {
			expect(parsePackRef(serializePackRef(ref))).toEqual(ref);
		}
	});

	test("rejects ids that could escape their namespace", () => {
		for (const bad of ["../../etc/passwd", "gallery:../x", "UPPER", "has space", "", "  "]) {
			expect(parsePackRef(bad)).toBeNull();
		}
	});

	test("rejects an inline object that is not a valid face", () => {
		expect(parsePackRef({ meta: { name: "x" } })).toBeNull();
	});
});

describe("resolvePack", () => {
	test("a snapshot resolves without any fetch", async () => {
		const ref = parsePackRef(validPack);
		const r = await resolvePack(ref, source());
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.pack.meta.name).toBe("Test Face");
	});

	test("a builtin resolves through the source", async () => {
		const r = await resolvePack({ kind: "builtin", id: "default" }, source({ builtin: validPack }));
		expect(r.ok).toBe(true);
	});

	// The gallery API returns the record with the definition nested under `pack`.
	test("a gallery record is unwrapped from its envelope", async () => {
		const r = await resolvePack(
			{ kind: "gallery", id: "abc" },
			source({ gallery: { id: "abc", name: "Published", pack: validPack } }),
		);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.pack.meta.name).toBe("Test Face");
	});

	// The whole point: never present a different character as success.
	test("a missing pack fails explicitly instead of falling back to Default", async () => {
		const r = await resolvePack({ kind: "gallery", id: "gone" }, source());
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("not found");
	});

	test("a fetch failure fails explicitly", async () => {
		const r = await resolvePack({ kind: "builtin", id: "default" }, source({ throws: true }));
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("Could not load");
	});

	test("a malformed stored pack fails with field detail", async () => {
		const r = await resolvePack({ kind: "gallery", id: "bad" }, source({ gallery: { pack: { meta: {} } } }));
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toContain("not a valid face");
	});

	test("a null reference fails rather than defaulting", async () => {
		const r = await resolvePack(null, source({ builtin: validPack }));
		expect(r.ok).toBe(false);
	});
});

describe("a valid face can be drawn", () => {
	const load = (pack: unknown) => {
		const def = structuredClone(pack) as FaceDefinition;
		normalizeFaceDefinition(def);
		applyFaceDefinition(def, createDefaultGeometry(), {}, {});
	};
	test("faces the renderer would refuse are not valid", () => {
		const { mouth, ...noMouth } = validPack.geometry;
		for (const pack of [
			{ ...validPack, geometry: noMouth },
			{ ...validPack, geometry: { ...noMouth, mouth: { ...mouth, speakingFill: true } } },
			{ ...validPack, palette: { ...validPack.palette, highlight: "#FFFFFF" } },
		]) {
			expect(validatePack(pack).ok).toBe(false);
			expect(() => load(pack)).toThrow();
		}
		expect(() => load(validPack)).not.toThrow();
	});

	test("validation matches loader failures including normalized accessory limits", () => {
		const antenna = {
			id: "feelers", type: "antenna", anchor: { x: 0.1, y: 0 }, symmetry: "mirrorX",
			segments: 8, segmentLength: 0.04, physics: { enabled: true },
		};
		const pairs = Array.from({ length: 4 }, (_, i) => ({ ...antenna, id: `pair-${i}` }));
		const { geometry, palette } = validPack;
		for (const patch of [
			{ geometry: { ...geometry, shape: "unknown" } },
			{ geometry: { ...geometry, head: { shape: "unknown" } } },
			{ geometry: { ...geometry, eyes: { ...geometry.eyes, style: "unknown" } } },
			{ geometry: { ...geometry, eyes: { ...geometry.eyes, highlight: {} } } },
			{ geometry: { ...geometry, eyes: { ...geometry.eyes, stateScales: "invalid" } } },
			{ palette: { ...palette, emotions: "invalid" } },
			{ accessories: {} },
			{ accessories: [{ ...antenna, type: "wearable", style: "crown", scale: 3 }] },
			{ accessories: [antenna, { ...antenna, id: "feelers--mirror", symmetry: "none" }] },
			{ accessories: [...pairs, antenna] },
			{ accessories: pairs },
		]) {
			const pack = { ...validPack, ...patch };
			expect(() => load(pack)).toThrow();
			expect(validatePack(pack).ok).toBe(false);
		}
		// Four mirrored pairs of seven segments use exactly 8 slots and 64 points.
		const pack = { ...validPack, accessories: pairs.map(pair => ({ ...pair, segments: 7 })) };
		const before = structuredClone(pack);
		expect(validatePack(pack)).toEqual({ ok: true, pack: before });
		expect(pack).toEqual(before);
		expect(() => load(pack)).not.toThrow();
	});
});

test("state colors are required, as in the published schema", () => {
	for (const states of [undefined, null, [], { idle: "blue" }, { idle: 5 }]) {
		const result = validatePack({ ...validPack, palette: { ...validPack.palette, states } });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.errors.join()).toContain("palette.states");
	}
});

describe("pack errors carry the project name", () => {
	const broken = { ...validPack, accessories: "hat" };

	test("a thrown error is tagged [agentface]", () => {
		expect(() => applyFaceDefinition(broken as unknown as FaceDefinition, createDefaultGeometry(), {}, {})).toThrow(/^\[agentface\] accessories must be an array/);
	});

	test("validatePack shows the message without the tag", () => {
		const r = validatePack(broken);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.errors).toEqual(["accessories must be an array."]);
	});
});
