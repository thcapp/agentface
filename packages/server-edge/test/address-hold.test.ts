import { expect, test } from "bun:test";
import { fakeCloudflare } from "./fake-cloudflare.js";

const username = "held-fixture";

function fixture() {
	const cloud = fakeCloudflare({ [`face:${username}`]: { username, face: "robot", config: {} } });
	Object.assign(cloud.env, { HELD_FACE_NAMES: " other-fixture, HELD-Fixture , " });
	return cloud;
}

test("an unresolved name isn't offered to visitors, including when its directory entry disappears", async () => {
	const cloud = fixture();
	for (const pass of [0, 1]) {
		if (pass) cloud.kv.delete(`face:${username}`);
		const check = await cloud.call("GET", `/api/check/${username}`, { host: "my.agentface.app" });
		expect(check.body).toEqual({ available: false, reason: "reserved" });
		expect(check.headers.get("Cache-Control")).toBe("no-store");
		const view = await cloud.call("GET", `/${username}`, { host: "live.agentface.app" });
		expect(view.status).toBe(404);
		expect(view.body).toBe("This address is not available.");
		expect((await cloud.call("GET", `/${username}/api/config`)).status).toBe(404);
	}
});

test("neither claim path may replace directory-only data or create an owner index entry", async () => {
	const cloud = fixture();
	const cookie = cloud.signIn("operator");
	const before = cloud.kv.get(`face:${username}`);
	const claim = () => cloud.call("POST", "/api/claim", { host: "my.agentface.app", cookie, body: { username: username.toUpperCase() } });
	const refused = await claim();
	expect(refused.status).toBe(409);
	expect(refused.body).toEqual({ error: "Username is reserved" });
	expect(cloud.meter.roomCalls.size).toBe(0);
	expect((await cloud.call("GET", "/api/account/claims", { cookie })).body).toEqual([]);
	cloud.env.GITHUB_CLIENT_ID = "";
	expect((await claim()).status).toBe(409);
	expect(cloud.kv.get(`face:${username}`)).toBe(before);
	expect((await cloud.call("GET", `/${username}/api/config`)).status).toBe(404);
	expect((await cloud.call("POST", "/api/claim", { body: { username: `${username}-more` } })).status).toBe(200);
});

test("the room itself refuses a held name, not just the frontend", async () => {
	const cloud = fixture();
	const result = await cloud.room(username).room.fetch(new Request("https://face.internal/internal/claim", {
		method: "POST",
		body: JSON.stringify({ username }),
	}));
	expect(result.status).toBe(409);
	expect((await cloud.call("GET", `/${username}/api/config`)).status).toBe(404);
});

test("an existing room record stays live and its owner keeps the saved look", async () => {
	const cloud = fixture();
	const old = cloud.seedFace({ username, face: "robot" });
	const page = await cloud.call("GET", `/${username}`, { host: "live.agentface.app" });
	expect(page.status).toBe(200);
	expect(page.body).toContain('face="robot"');
	expect((await cloud.call("PUT", `/${username}/api/config`, { key: old.apiKey, body: { face: "frog" } })).status).toBe(200);
	expect((await cloud.call("GET", `/${username}/api/config`)).body.face).toBe("frog");
});

test("a hold applies to exact slugs only and is re-evaluated when configuration changes", async () => {
	const cloud = fixture();
	const check = async (name: string) => (await cloud.call("GET", `/api/check/${name}`)).body;
	expect(await check("OTHER-fixture")).toEqual({ available: false, reason: "reserved" });
	expect(await check("other")).toEqual({ available: true });
	Object.assign(cloud.env, { HELD_FACE_NAMES: "other-fixture, held-fixture!, held- fixture" });
	expect(await check(username)).toEqual({ available: true });
	expect(await check("other-fixture")).toEqual({ available: false, reason: "reserved" });
});

test("without a hold, only the room owns an address, not a stale directory copy", async () => {
	const cloud = fakeCloudflare({ [`face:${username}`]: { username, face: "robot", config: {} } });
	expect((await cloud.call("GET", `/api/check/${username}`)).body.available).toBe(true);
	expect((await cloud.call("POST", "/api/claim", { cookie: cloud.signIn("second"), body: { username } })).status).toBe(200);
});

test("the hold outlives an explicit release but does not revive a released room", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("owner");
	const claim = () => cloud.call("POST", "/api/claim", { cookie, body: { username } });
	expect((await claim()).status).toBe(200);
	Object.assign(cloud.env, { HELD_FACE_NAMES: username });
	await cloud.sleep(username);
	const list = await cloud.call("GET", "/api/account/claims", { cookie });
	expect(list.body.map((item: { username: string }) => item.username)).toEqual([username]);
	expect((await cloud.call("DELETE", `/api/account/claims/${username}`, { cookie })).status).toBe(200);
	expect((await claim()).status).toBe(409);
	expect((await cloud.call("GET", `/${username}/api/config`)).status).toBe(404);
	Object.assign(cloud.env, { HELD_FACE_NAMES: "" });
	expect((await cloud.call("GET", `/api/check/${username}`)).body.available).toBe(true);
	expect((await claim()).status).toBe(200);
});
