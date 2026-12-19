import { describe, expect, test } from "bun:test";
import { OFACE } from "../src/addresses.js";
import { serveFaceViewer } from "../src/face-routes.js";
import { fakeCloudflare } from "./fake-cloudflare.js";

const validPack = {
	meta: { name: "Published Design" },
	geometry: { eyes: { style: "star", baseWidth: 0.05, baseHeight: 0.1, spacing: 0.18 }, mouth: { style: "curve", width: 0.12 } },
	palette: { feature: "#FF00AA", states: { idle: "#4FC3F7" } },
};

/** `face:<name>` entries are claimed faces, stored in their rooms; the rest go to KV. */
function envWith(seed: Record<string, unknown>) {
	const cloud = fakeCloudflare(Object.fromEntries(Object.entries(seed).filter(([key]) => !key.startsWith("face:"))));
	for (const [key, record] of Object.entries(seed)) {
		if (key.startsWith("face:")) cloud.seedFace({ ...record as object, username: key.slice("face:".length) });
	}
	return cloud.env;
}

// biome-ignore lint/suspicious/noExplicitAny: test env double
const serve = (username: string, env: any) => serveFaceViewer(username, env, {}, OFACE);

/** The inline data block is conditional; the loader script always mentions its id. */
const DATA_BLOCK = '<script type="application/json" id="face-pack-data">';

describe("hosted viewer appearance resolution", () => {
	test("an unclaimed name gets the unclaimed page", async () => {
		const res = await serve("nobody", envWith({}));
		const html = await res.text();
		expect(html).toContain("Available on Agentface");
	});

	test("a bundled pack is passed by name and not inlined", async () => {
		const env = envWith({ "face:alice": { username: "alice", face: "kawaii" } });
		const html = await (await serve("alice", env)).text();
		expect(html).toContain('face="kawaii"');
		expect(html).not.toContain(DATA_BLOCK);
	});

	test("passes the wardrobe choice alongside named and inline packs", async () => {
		for (const face of ["default", "gallery:abc123"]) {
			const env = envWith({
				"face:alice": { face, config: { outfit: "snow" } },
				"gallery:abc123": { pack: validPack },
			});
			const html = await (await serve("alice", env)).text();
			expect(html).toContain('outfit="snow"');
			expect(html.includes(DATA_BLOCK)).toBe(face !== "default");
		}
	});

	// The headline defect: a published gallery design rendered as Default.
	test("a gallery appearance is resolved and delivered inline", async () => {
		const env = envWith({
			"face:alice": { username: "alice", face: "gallery:abc123" },
			"gallery:abc123": { id: "abc123", name: "Published Design", pack: validPack },
		});
		const html = await (await serve("alice", env)).text();
		expect(html).toContain(DATA_BLOCK);
		expect(html).toContain("Published Design");
		expect(html).toContain("loadFaceDefinition");
	});

	test("an applied config appearance overrides the claim-time choice", async () => {
		const env = envWith({
			"face:alice": { username: "alice", face: "kawaii", config: { pack: { kind: "snapshot", pack: validPack } } },
		});
		const html = await (await serve("alice", env)).text();
		expect(html).toContain(DATA_BLOCK);
		expect(html).toContain("Published Design");
	});

	// A visible error is recoverable; the wrong character shown as success is not.
	test("an unresolvable appearance says so instead of silently substituting", async () => {
		const env = envWith({ "face:alice": { username: "alice", face: "gallery:missing" } });
		const html = await (await serve("alice", env)).text();
		expect(html).toContain("could not be loaded");
		expect(html).toContain("face-notice");
		expect(html).not.toContain(DATA_BLOCK);
	});

	test("a stored appearance that is not a valid face reports the failure", async () => {
		const env = envWith({
			"face:alice": { username: "alice", face: "gallery:broken" },
			"gallery:broken": { id: "broken", pack: { meta: {} } },
		});
		const html = await (await serve("alice", env)).text();
		expect(html).toContain("could not be loaded");
	});

	// A definition containing "</script>" must not be able to break out of its block.
	test("an inline definition cannot escape its script block", async () => {
		const hostile = structuredClone(validPack);
		hostile.meta.name = "</script><script>alert(1)</script>";
		const env = envWith({
			"face:alice": { username: "alice", face: "gallery:x1" },
			"gallery:x1": { id: "x1", pack: hostile },
		});
		const html = await (await serve("alice", env)).text();
		expect(html).not.toContain("</script><script>alert(1)");
		expect(html).toContain("\\u003c/script");
	});
});

describe("dashboard identity", () => {
	test("the redirect names the account explicitly, and keeps the legacy param", async () => {
		const { serveFaceDashboard } = await import("../src/face-routes.js");
		const res = serveFaceDashboard("alice", OFACE);
		const loc = new URL(res.headers.get("Location") as string, "https://oface.io");

		expect(res.status).toBe(302);
		expect(loc.searchParams.get("user")).toBe("alice");
		expect(loc.searchParams.get("server")).toBe("wss://oface.io/alice/ws/viewer");
		// still sent so already-deployed dashboards do not regress
		expect(loc.searchParams.get("face")).toBe("alice");
	});
});
