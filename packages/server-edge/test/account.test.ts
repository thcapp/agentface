import { expect, test } from "bun:test";
import { PACK, fakeCloudflare } from "./fake-cloudflare.js";

/** Sign in as the one configured admin. */
function signInAdmin(cloud: ReturnType<typeof fakeCloudflare>) {
	cloud.env.ADMIN_GITHUB_IDS = "99";
	return cloud.signIn("site-admin", 99);
}

async function claimed(username = "alice") {
	const cloud = fakeCloudflare();
	const owner = cloud.signIn("alice-gh");
	const claim = await cloud.call("POST", "/api/claim", { cookie: owner, body: { username } });
	expect(claim.status).toBe(200);
	return { cloud, owner, key: claim.body.apiKey as string };
}

test("simultaneous claims have exactly one winner, and its key works", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("a");
	const results = await Promise.all(Array.from({ length: 5 }, () => cloud.call("POST", "/api/claim", { cookie, body: { username: "alice" } })));
	expect(results.map(r => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
	const key = results.find(r => r.status === 200)!.body.apiKey;
	expect((await cloud.call("POST", "/alice/api/state", { key, body: { state: "thinking" } })).status).toBe(200);
});

test("a deleted name can be claimed by someone else, even while KV still serves the old record", async () => {
	const { cloud, owner, key } = await claimed();
	const agent = cloud.connectAgent("alice");
	await cloud.call("POST", "/alice/api/state", { key, body: { state: "working" } });
	const old = cloud.kv.get("face:alice")!;

	expect((await cloud.call("DELETE", "/api/account/claims/alice", { cookie: owner })).status).toBe(200);
	expect(cloud.kv.has("face:alice")).toBe(false);
	expect(agent.closed).toBe(4001);
	expect((await cloud.call("GET", "/alice/api/state")).body.state).toBe("idle");

	cloud.control.staleReads.set("face:alice", old);
	const next = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("bob-gh"), body: { username: "alice" } });
	expect(next.status).toBe(200);
	cloud.control.staleReads.clear();
	expect(next.body.apiKey).not.toBe(key);
	expect((await cloud.call("POST", "/alice/api/state", { key, body: {} })).status).toBe(401);
	expect((await cloud.call("DELETE", "/api/account/claims/alice", { cookie: owner })).status).toBe(403);
});

test("a new key replaces the old one and survives later settings changes", async () => {
	const { cloud, owner, key } = await claimed();
	const agent = cloud.connectAgent("alice");
	const rotated = await cloud.call("POST", "/api/account/claims/alice/regenerate-key", { cookie: owner });
	expect(agent.closed).toBe(4001);
	expect((await cloud.call("PUT", "/alice/api/config", { key, body: {} })).status).toBe(401);
	expect((await cloud.call("PUT", "/alice/api/config", { key: rotated.body.apiKey, body: { face: "kawaii" } })).status).toBe(200);
	expect(cloud.json("face:alice").face).toBe("kawaii");
	expect("apiKey" in cloud.json("face:alice")).toBe(false);
	expect("githubUser" in cloud.json("face:alice")).toBe(false);
});

test("settings saved at the same time are all kept", async () => {
	const { cloud, key } = await claimed();
	await Promise.all(["a", "b", "c"].map(name => cloud.call("PUT", "/alice/api/config", { key, body: { config: { [name]: 1 } } })));
	expect(cloud.json("face:alice").config).toEqual({ a: 1, b: 1, c: 1 });
});

test("a stale KV record cannot grant access or block a fresh claim", async () => {
	const cloud = fakeCloudflare({ "face:alice": { username: "alice", apiKey: "k", face: "zen", config: { outfit: "snow" }, githubUser: "alice-gh" } });
	expect((await cloud.call("PUT", "/alice/api/config", { key: "k", body: { config: { head: "on" } } })).status).toBe(401);
	expect((await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("b"), body: { username: "alice" } })).status).toBe(200);
	expect(cloud.json("face:alice").config).toEqual({});
});

test("the newest appearance choice is the one shown", async () => {
	const { cloud, key } = await claimed();
	const put = (body: unknown) => cloud.call("PUT", "/alice/api/config", { key, body });
	await put({ face: "zen", config: { pack: { kind: "snapshot", pack: PACK }, look: { head: "on" } } });
	expect((await cloud.call("GET", "/alice")).body).toContain("Paper Lantern");
	await put({ config: { outfit: "snow" } });
	expect((await cloud.call("GET", "/alice")).body).toContain("Paper Lantern");
	await put({ face: "kawaii" });
	expect((await cloud.call("GET", "/alice")).body).toContain('face="kawaii"');
	expect(cloud.json("face:alice").config).toEqual({ outfit: "snow" });
});

test("invalid or oversized settings change nothing", async () => {
	const { cloud, key } = await claimed();
	const before = cloud.kv.get("face:alice");
	for (const [body, status] of [
		[{ face: "../../etc/passwd" }, 400], [{ config: { pack: { kind: "snapshot", pack: {} } } }, 400], [{ config: [1] }, 400],
		[null, 400], [{ config: { note: "x".repeat(300_000) } }, 413],
	] as const) expect((await cloud.call("PUT", "/alice/api/config", { key, body })).status).toBe(status);
	expect(cloud.kv.get("face:alice")).toBe(before);
});

test("simultaneous publishes are all listed", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist");
	const results = await Promise.all(Array.from({ length: 6 }, (_, i) => cloud.call("POST", "/api/gallery", { cookie: artist, body: { name: `Face ${i}`, author: "Artist", tags: ["cute"], pack: PACK } })));
	expect(results.map(r => r.status)).toEqual(Array(6).fill(201));
	const list = (await cloud.call("GET", "/api/gallery")).body as any[];
	expect(list.map(entry => entry.name).sort()).toEqual([0, 1, 2, 3, 4, 5].map(i => `Face ${i}`));
	expect(list[0].pack).toBeUndefined();
});

test("the listing is rebuilt from published faces, including ones an old list lost", async () => {
	const old = (id: string) => ({ id, name: id, author: "a", authorType: "anonymous", description: "", tags: [], createdAt: id, downloads: 2, pack: PACK });
	const cloud = fakeCloudflare({ "gallery:__index__": [{ id: "one" }], "gallery:one": old("one"), "gallery:two": old("two"), "gallery:three": old("three") });
	cloud.control.kvDown = true;
	expect((await cloud.call("GET", "/api/gallery")).status).toBe(503);
	cloud.control.kvDown = false;
	expect((await cloud.call("GET", "/api/gallery")).body.map((entry: any) => entry.id)).toEqual(["one", "three", "two"]);
	expect((await cloud.call("GET", "/api/gallery/two")).body.downloads).toBe(2);
	expect((await cloud.call("POST", "/api/gallery/two/download")).body.downloads).toBe(3);
	expect(cloud.json("gallery:two").downloads).toBe(2);
});

test("only the author or an admin can remove a published face", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist");
	const publish = async () => (await cloud.call("POST", "/api/gallery", { cookie: artist, body: { name: "Mine", tags: ["cute"], pack: PACK } })).body.id;
	const [first, second] = [await publish(), await publish()];
	expect((await cloud.call("DELETE", `/api/account/gallery/${first}`, { cookie: cloud.signIn("other") })).status).toBe(403);
	expect((await cloud.call("DELETE", `/api/account/gallery/${first}`, { cookie: artist })).status).toBe(200);
	const admin = signInAdmin(cloud);
	expect((await cloud.call("PUT", `/api/admin/gallery/${second}`, { cookie: admin, body: { featured: true, name: "Renamed" } })).status).toBe(200);
	expect((await cloud.call("GET", "/api/account/gallery", { cookie: artist })).body).toMatchObject([{ id: second, featured: true, name: "Renamed" }]);
	expect((await cloud.call("GET", `/api/gallery/${second}`)).body).toMatchObject({ name: "Renamed", pack: PACK });
	expect((await cloud.call("DELETE", `/api/admin/gallery/${second}`, { cookie: admin })).status).toBe(200);
	expect((await cloud.call("GET", "/api/gallery")).body).toEqual([]);
});

test("a face that cannot be drawn is refused with a reason", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist");
	for (const pack of [{ meta: {}, geometry: {}, palette: {} }, { ...PACK, palette: { feature: "#E87C42" } }, null, "x"]) {
		const res = await cloud.call("POST", "/api/gallery", { cookie: artist, body: { name: "Bad", author: "Artist", tags: ["cute"], pack } });
		expect(res.status).toBe(400);
		expect(res.body.error).toContain("cannot be published");
	}
	expect((await cloud.call("POST", "/api/gallery", { cookie: artist, body: null })).status).toBe(400);
});

test("account lists cover every page", async () => {
	const { cloud, owner } = await claimed("face-0");
	for (let i = 1; i < 5; i++) await cloud.call("POST", "/api/claim", { cookie: owner, body: { username: `face-${i}` } });
	expect((await cloud.call("GET", "/api/account/claims", { cookie: owner })).body).toHaveLength(5);
	const seen = [];
	const cookie = signInAdmin(cloud);
	let cursor: string | null = null;
	do {
		const page = await cloud.call("GET", "/api/admin/claims" + (cursor ? "?cursor=" + cursor : ""), { cookie });
		expect(page.body.length).toBeLessThanOrEqual(2);
		seen.push(...page.body.map((r: { username: string }) => r.username));
		cursor = page.headers.get("X-Next-Cursor");
	} while (cursor && seen.length < 5);
	expect(seen).toEqual(["face-0", "face-1", "face-2", "face-3", "face-4"]);
});

test("a storage failure is reported and leaves the claim as it was", async () => {
	const { cloud, key } = await claimed();
	const before = cloud.kv.get("face:alice");
	const registry = cloud.env.FACE_REGISTRY;
	const { put, delete: remove, list } = registry;
	const down = async () => { throw new Error("down"); };
	Object.assign(registry, { put: down, delete: down, list: down });
	const admin = signInAdmin(cloud);
	expect((await cloud.call("PUT", "/alice/api/config", { key, body: { face: "zen" } })).status).toBe(503);
	expect((await cloud.call("DELETE", "/api/admin/claims/alice", { cookie: admin })).status).toBe(503);
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: admin })).status).toBe(503);
	Object.assign(registry, { put, delete: remove, list });
	expect(cloud.kv.get("face:alice")).toBe(before);
	expect((await cloud.call("POST", "/api/claim", { cookie: admin, body: { username: "alice" } })).status).toBe(409);
});

test("internal room addresses cannot be reached from outside", async () => {
	const { cloud, key } = await claimed();
	for (const path of ["/alice/internal/record", "/alice/internal/claim", "/alice/internal/gallery"]) {
		expect((await cloud.call("POST", path, { key, body: { action: "release", username: "alice" } })).status).toBe(404);
	}
});
