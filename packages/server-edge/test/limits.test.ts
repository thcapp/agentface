import { expect, test } from "bun:test";
import { PACK, fakeCloudflare, fakeRoom } from "./fake-cloudflare.js";

type Cloud = ReturnType<typeof fakeCloudflare>;
const claim = (cloud: Cloud, cookie: string, username: string) => cloud.call("POST", "/api/claim", { cookie, body: { username } });
const publish = (cloud: Cloud, cookie: string | undefined, fields: Record<string, unknown> = {}) =>
	cloud.call("POST", "/api/gallery", { cookie, body: { name: "Lantern", tags: ["cute"], pack: PACK, ...fields } });
function signInAdmin(cloud: Cloud) {
	cloud.env.ADMIN_GITHUB_IDS = "99";
	return cloud.signIn("boss", 99);
}

// ── Names per account ──

test("an account can hold five names and a sixth is refused until one is given up", async () => {
	const cloud = fakeCloudflare();
	const alice = cloud.signIn("alice", 1);
	for (let i = 1; i <= 5; i++) expect((await claim(cloud, alice, `alice-${i}`)).status).toBe(200);
	const sixth = await claim(cloud, alice, "alice-6");
	expect(sixth.status).toBe(429);
	expect(sixth.body.error).toContain("5 names");
	expect(cloud.json("face:alice-6")).toBeNull();

	expect((await cloud.call("DELETE", "/api/account/claims/alice-2", { cookie: alice })).status).toBe(200);
	expect((await claim(cloud, alice, "alice-6")).status).toBe(200);
});

test("names claimed at the same moment cannot pass the limit", async () => {
	const cloud = fakeCloudflare();
	const alice = cloud.signIn("alice", 1);
	const results = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(cloud, alice, `rush-${i}`)));
	expect(results.filter((r) => r.status === 200)).toHaveLength(5);
	expect(results.filter((r) => r.status === 429)).toHaveLength(3);
});

test("a claim that fails does not use up a place", async () => {
	const cloud = fakeCloudflare();
	expect((await claim(cloud, cloud.signIn("bob", 2), "taken")).status).toBe(200);
	const alice = cloud.signIn("alice", 1);
	expect((await claim(cloud, alice, "taken")).status).toBe(409);
	for (let i = 1; i <= 5; i++) expect((await claim(cloud, alice, `alice-${i}`)).status).toBe(200);
});

test("unverified KV rows are not imported as account reservations", async () => {
	const old = (username: string) => ({ username, githubUser: "alice", githubId: 1, apiKey: `k-${username}`, createdAt: "then" });
	const cloud = fakeCloudflare(Object.fromEntries(["a", "b", "c", "d", "e"].map((n) => [`face:old-${n}`, old(`old-${n}`)])));
	const cookie = cloud.signIn("alice", 1);
	expect((await claim(cloud, cookie, "one-more")).status).toBe(200);
	expect((await cloud.call("GET", "/api/account/claims", { cookie })).body.map((row: { username: string }) => row.username)).toEqual(["one-more"]);
});

test("admins are not limited", async () => {
	const cloud = fakeCloudflare();
	const admin = signInAdmin(cloud);
	for (let i = 1; i <= 7; i++) expect((await claim(cloud, admin, `house-${i}`)).status).toBe(200);
});

// ── Gallery ──

test("publishing to the Gallery needs a GitHub sign-in", async () => {
	const cloud = fakeCloudflare();
	expect((await publish(cloud, undefined)).status).toBe(401);
	expect((await publish(cloud, cloud.signIn("artist", 5))).status).toBe(201);
});

test("an account can publish ten faces an hour, however fast it asks", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist", 5);
	const results = await Promise.all(Array.from({ length: 12 }, (_, i) => publish(cloud, artist, { name: `Face ${i}` })));
	expect(results.filter((r) => r.status === 201)).toHaveLength(10);
	expect(results.filter((r) => r.status === 429)).toHaveLength(2);
	expect((await publish(cloud, cloud.signIn("someone-else", 6))).status).toBe(201);
});

test("Gallery names and descriptions use the same word filter as face names", async () => {
	const cloud = fakeCloudflare();
	const artist = cloud.signIn("artist", 5);
	expect((await publish(cloud, artist, { name: "Shitface" })).status).toBe(400);
	expect((await publish(cloud, artist, { description: "a porn star" })).status).toBe(400);
	expect((await publish(cloud, artist, { name: "Paper Lantern", description: "Soft and warm" })).status).toBe(201);
	expect((await cloud.call("GET", "/api/gallery")).body).toHaveLength(1);
});

// ── Ban list ──

test("a banned account is signed out everywhere and cannot claim or publish", async () => {
	const cloud = fakeCloudflare();
	const admin = signInAdmin(cloud);
	const spammer = cloud.signIn("spammer", 7);
	expect((await cloud.call("GET", "/auth/me", { cookie: spammer })).body.authenticated).toBe(true);

	expect((await cloud.call("PUT", "/api/admin/bans/7", { cookie: admin, body: { reason: "spam" } })).status).toBe(200);
	expect((await cloud.call("GET", "/auth/me", { cookie: spammer })).body.authenticated).toBe(false);
	expect((await claim(cloud, spammer, "spam-1")).status).toBe(401);
	expect((await publish(cloud, spammer)).status).toBe(401);
	expect((await claim(cloud, cloud.signIn("spammer-renamed", 7), "spam-2")).status).toBe(401);

	const bans = await cloud.call("GET", "/api/admin/bans", { cookie: admin });
	expect(bans.body).toEqual([expect.objectContaining({ githubId: 7, reason: "spam" })]);

	expect((await cloud.call("DELETE", "/api/admin/bans/7", { cookie: admin })).status).toBe(200);
	expect((await claim(cloud, spammer, "spam-3")).status).toBe(200);
});

test("only admins manage bans, and an admin cannot be banned", async () => {
	const cloud = fakeCloudflare();
	const admin = signInAdmin(cloud);
	const someone = cloud.signIn("someone", 8);
	expect((await cloud.call("PUT", "/api/admin/bans/7", { cookie: someone, body: {} })).status).toBe(403);
	expect((await cloud.call("GET", "/api/admin/bans", { cookie: someone })).status).toBe(403);
	expect((await cloud.call("PUT", "/api/admin/bans/99", { cookie: admin, body: {} })).status).toBe(400);
	expect((await cloud.call("PUT", "/api/admin/bans/not-a-number", { cookie: admin, body: {} })).status).toBe(400);
	expect((await cloud.call("GET", "/auth/me", { cookie: admin })).body.authenticated).toBe(true);
});

test("the admin lists show the account number needed to ban someone", async () => {
	const cloud = fakeCloudflare();
	const admin = signInAdmin(cloud);
	await claim(cloud, cloud.signIn("spammer", 7), "spam-1");
	await publish(cloud, cloud.signIn("spammer", 7));
	expect((await cloud.call("GET", "/api/admin/claims", { cookie: admin })).body).toEqual([expect.objectContaining({ username: "spam-1", githubId: 7 })]);
	expect((await cloud.call("GET", "/api/admin/gallery", { cookie: admin })).body).toEqual([expect.objectContaining({ authorId: 7 })]);
});

// ── Update speed per face ──

test("a face accepts 30 updates a second and refuses the rest", async () => {
	const cloud = fakeCloudflare();
	const { body } = await claim(cloud, cloud.signIn("alice", 1), "quick");
	const results = await Promise.all(Array.from({ length: 40 }, () => cloud.call("POST", "/quick/api/state", { key: body.apiKey, host: "live.agentface.app", body: { state: "thinking" } })));
	expect(results.filter((r) => r.status === 200)).toHaveLength(30);
	expect(results.filter((r) => r.status === 429)).toHaveLength(10);
	await Bun.sleep(1100);
	expect((await cloud.call("POST", "/quick/api/state", { key: body.apiKey, host: "live.agentface.app", body: { state: "idle" } })).status).toBe(200);
});

test("agent socket messages share the same limit", async () => {
	const sent: string[] = [];
	const viewer = { send: (msg: string) => sent.push(msg), readyState: 1 };
	const agent = { send() {}, readyState: 1 };
	const room = fakeRoom({}, { viewer: [viewer], agent: [agent] });
	for (let i = 0; i < 40; i++) await room.room.webSocketMessage(agent as unknown as WebSocket, JSON.stringify({ state: "thinking", text: `${i}` }));
	expect(sent.filter((msg) => msg.includes('"type":"state"'))).toHaveLength(30);
});
