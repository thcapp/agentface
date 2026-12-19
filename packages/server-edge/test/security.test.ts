import { expect, test } from "bun:test";
import { PACK, fakeCloudflare } from "./fake-cloudflare.js";

const EVIL = "https://evil.example";

async function claimed(cloud = fakeCloudflare()) {
	const owner = cloud.signIn("alice-gh", 1);
	const claim = await cloud.call("POST", "/api/claim", { cookie: owner, body: { username: "alice" } });
	expect(claim.status).toBe(200);
	return { cloud, owner, key: claim.body.apiKey as string };
}

// ── Keys are checked by the room that owns them, not by a copy that can lag ──

test("an old key stops working at once, even where KV still serves it", async () => {
	const { cloud, owner, key } = await claimed();
	const old = cloud.kv.get("face:alice")!;
	const rotated = await cloud.call("POST", "/api/account/claims/alice/regenerate-key", { cookie: owner });
	expect(rotated.status).toBe(200);

	cloud.control.staleReads.set("face:alice", old);
	for (const [method, path] of [["POST", "/alice/api/state"], ["PUT", "/alice/api/config"], ["POST", "/alice/api/speak"], ["POST", "/alice/api/audio-done"]]) {
		expect([path, (await cloud.call(method, path, { key, body: {} })).status]).toEqual([path, 401]);
	}
	expect((await cloud.call("POST", "/alice/api/state", { key: rotated.body.apiKey, body: { state: "thinking" } })).status).toBe(200);
});

test("a released name's key and owner are refused while KV still serves the old record", async () => {
	const { cloud, owner, key } = await claimed();
	const old = cloud.kv.get("face:alice")!;
	expect((await cloud.call("DELETE", "/api/account/claims/alice", { cookie: owner })).status).toBe(200);

	cloud.control.staleReads.set("face:alice", old);
	expect((await cloud.call("POST", "/alice/api/state", { key, body: {} })).status).toBe(401);
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: owner, body: { face: "zen" } })).status).not.toBe(200);
});

test("the agent socket checks its key in the room", async () => {
	const { cloud, owner, key } = await claimed();
	const old = cloud.kv.get("face:alice")!;
	await cloud.call("POST", "/api/account/claims/alice/regenerate-key", { cookie: owner });
	cloud.control.staleReads.set("face:alice", old);
	expect((await cloud.call("GET", `/alice/ws/agent?token=${key}`, { upgrade: true })).status).toBe(401);
});

// ── A signed-in visitor's session works only from our own pages ──

test("another site can't use a visitor's session to change anything", async () => {
	const { cloud, owner } = await claimed();
	for (const [method, path, body] of [
		["POST", "/api/claim", { username: "bobby" }],
		["POST", "/api/account/claims/alice/regenerate-key", undefined],
		["DELETE", "/api/account/claims/alice", undefined],
		["PUT", "/alice/api/config", { face: "zen" }],
		["POST", "/api/gallery", { name: "x" }],
		["POST", "/auth/logout", undefined],
	] as const) {
		expect([path, (await cloud.call(method, path, { cookie: owner, origin: EVIL, body })).status]).toEqual([path, 403]);
		expect([path, (await cloud.call(method, path, { cookie: owner, origin: "none", body })).status]).toEqual([path, 403]);
	}
	expect(cloud.json("face:bobby")).toBeNull();
	expect(cloud.json("face:alice").face).toBe("default");
});

test("our own pages and keyed agents still work from anywhere", async () => {
	const { cloud, owner, key } = await claimed();
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: owner, origin: "https://openface.live", body: { face: "zen" } })).status).toBe(200);
	expect((await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("bob", 2), origin: "https://my.agentface.app", host: "my.agentface.app", body: { username: "bobby" } })).status).toBe(200);
	expect((await cloud.call("POST", "/alice/api/state", { key, origin: EVIL, body: { state: "thinking" } })).status).toBe(200);
});

test("account and key responses are never cached", async () => {
	const { cloud, owner } = await claimed();
	for (const [method, path] of [["GET", "/api/account/claims"], ["POST", "/api/account/claims/alice/regenerate-key"], ["GET", "/auth/me"]]) {
		expect([path, (await cloud.call(method, path, { cookie: owner })).headers.get("Cache-Control")]).toEqual([path, "private, no-store"]);
	}
	const claim = await cloud.call("POST", "/api/claim", { cookie: owner, body: { username: "second" } });
	expect(claim.headers.get("Cache-Control")).toBe("private, no-store");
});

// ── Accounts belong to a GitHub account number, not a name someone else could take ──

test("nobody is an admin unless their GitHub account number is configured", async () => {
	const cloud = fakeCloudflare();
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: cloud.signIn("site-admin", 9) })).status).toBe(403);
	cloud.env.ADMIN_GITHUB_IDS = "9, 12";
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: cloud.signIn("renamed", 9) })).status).toBe(200);
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: cloud.signIn("site-admin", 10) })).status).toBe(403);
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: cloud.signIn("old-session", null) })).status).toBe(403);
});

test("a renamed GitHub account keeps its names, and a newcomer with the old name gets none", async () => {
	const { cloud } = await claimed();
	const newcomer = cloud.signIn("alice-gh", 2);
	expect((await cloud.call("GET", "/api/account/claims", { cookie: newcomer })).body).toEqual([]);
	expect((await cloud.call("DELETE", "/api/account/claims/alice", { cookie: newcomer })).status).toBe(403);
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: newcomer, body: { face: "zen" } })).status).not.toBe(200);

	const renamed = cloud.signIn("alice-new", 1);
	expect((await cloud.call("GET", "/api/account/claims", { cookie: renamed })).body.map((c: { username: string }) => c.username)).toEqual(["alice"]);
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: renamed, body: { face: "zen" } })).status).toBe(200);
});

test("a login match cannot adopt a KV record or reveal its key", async () => {
	const cloud = fakeCloudflare({ "face:alice": { username: "alice", apiKey: "k", face: "default", config: {}, githubUser: "alice-gh" } });
	const cookie = cloud.signIn("alice-gh", 1);
	expect((await cloud.call("GET", "/api/account/claims", { cookie })).body).toHaveLength(0);
	expect((await cloud.call("POST", "/api/account/claims/alice/reveal-key", { cookie })).status).toBe(404);
	expect((await cloud.call("PUT", "/alice/api/config", { cookie, body: { face: "zen" } })).status).not.toBe(200);
	expect(cloud.json("face:alice").githubId).toBeUndefined();
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: cloud.signIn("alice-gh", 2), body: { face: "kawaii" } })).status).not.toBe(200);
});

test("the Gallery never shows a publisher's GitHub account number", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist", 31);
	const published = await cloud.call("POST", "/api/gallery", { cookie: artist, body: { name: "Mine", tags: ["cute"], pack: PACK } });
	expect(published.body.url).toStartWith("https://agentface.app/gallery#pack=");
	const id = published.body.id;
	for (const path of ["/api/gallery", `/api/gallery/${id}`]) {
		expect([path, JSON.stringify((await cloud.call("GET", path)).body).includes("authorId")]).toEqual([path, false]);
	}
	// It is still used to recognise the author.
	expect((await cloud.call("GET", "/api/account/gallery", { cookie: cloud.signIn("renamed", 31) })).body).toHaveLength(1);
});

test("a sign-in from before account numbers were kept has to sign in again", async () => {
	const cloud = fakeCloudflare();
	const old = cloud.signIn("alice-gh", null);
	expect((await cloud.call("GET", "/auth/me", { cookie: old })).body).toEqual({ authenticated: false });
	expect((await cloud.call("POST", "/api/claim", { cookie: old, body: { username: "alice" } })).status).toBe(401);
	expect(cloud.json("face:alice")).toBeNull();
	const published = await cloud.call("POST", "/api/gallery", { cookie: old, body: { name: "Mine", tags: ["cute"], pack: PACK } });
	expect(published.body.authorType).not.toBe("github");
});
