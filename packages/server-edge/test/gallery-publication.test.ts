import { expect, test } from "bun:test";
import { PACK, fakeCloudflare } from "./fake-cloudflare.js";

const faces = `${import.meta.dir}/../../../faces`;

test("rejects invalid expanded accessories before storing a listing or spending a publication", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("artist");
	const lobster = await Bun.file(`${faces}/community/lobster.face.json`).json();
	const antenna = lobster.accessories[0];
	const pairs = Array.from({ length: 4 }, (_, i) => ({
		...antenna, id: `pair-${i}`, segments: 7, physics: { enabled: true },
	}));
	const submit = (pack: unknown) => cloud.call("POST", "/api/gallery", {
		cookie, body: { name: "Reef", tags: ["organic"], pack },
	});
	for (const [accessories, reason] of [
		[[antenna, { ...antenna, id: `${antenna.id}--mirror`, symmetry: "none" }], "duplicate id"],
		[[...pairs, antenna], "max count"],
		[pairs.map(pair => ({ ...pair, segments: 8 })), "dynamic point budget"],
	] as const) {
		const rejected = await submit({ ...lobster, accessories });
		expect(rejected.status).toBe(400);
		expect(rejected.body.error).toContain(reason);
	}
	expect([...cloud.kv.keys()].some(key => key.startsWith("gallery:"))).toBe(false);
	expect((await cloud.call("GET", "/api/gallery")).body).toEqual([]);
	for (let i = 0; i < 10; i++) expect((await submit({ ...lobster, accessories: pairs })).status).toBe(201);
});

test("all catalog faces publish intact, without renderer defaults or expanded mirrors", async () => {
	const { official, community } = await Bun.file(`${faces}/index.json`).json();
	for (const { file } of [...official, ...community]) {
		const cloud = fakeCloudflare();
		const pack = await Bun.file(`${faces}/${file}`).json();
		const { status, body } = await cloud.call("POST", "/api/gallery", {
			cookie: cloud.signIn("artist"), body: { name: "Studio", tags: ["cute"], pack },
		});
		expect(status).toBe(201);
		expect(cloud.json(`gallery:${body.id}`).pack).toEqual(pack);
	}
});

test("publication links open the submitted face in the gallery's namespaced detail view", async () => {
	const cloud = fakeCloudflare();
	const { status, body } = await cloud.call("POST", "/api/gallery", {
		cookie: cloud.signIn("artist"),
		body: { name: "Paper Lantern", author: "Test Artist", tags: ["organic"], pack: PACK },
	});
	expect(status).toBe(201);
	const url = new URL(body.url);
	expect(url.origin).toBe("https://agentface.app");
	expect(url.pathname).toBe("/gallery");
	expect(new URLSearchParams(url.hash.slice(1)).get("pack")).toBe(`gallery:${body.id}`);
	expect(cloud.json(`gallery:${body.id}`).pack).toEqual(PACK);
});
