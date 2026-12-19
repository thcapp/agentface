import { expect, test } from "bun:test";
import { fakeCloudflare, PACK } from "./fake-cloudflare.js";
import worker from "../src/worker.js";

function setup() {
	const cloud = fakeCloudflare();
	cloud.env.ADMIN_GITHUB_IDS = "99";
	const owner = cloud.signIn("river", 1);
	const other = cloud.signIn("rival", 2);
	const admin = cloud.signIn("moderator", 99);
	const claim = (username: string, cookie = owner) => cloud.call("POST", "/api/claim", { cookie, body: { username } });
	const names = async (cookie = owner) => {
		const result = await cloud.call("GET", "/api/account/claims", { cookie });
		expect(result.status).toBe(200);
		return result.body.map((row: { username: string }) => row.username).sort();
	};
	return { ...cloud, owner, admin, other, claim, names };
}

test("claim and owner listing do not scan KV or read any face replicas", async () => {
	const { env, owner, call, claim, control, kv } = setup();
	for (let i = 0; i < 1001; i++) kv.set(`face:another-${i}`, "{}");
	const registry = env.FACE_REGISTRY;
	const { get } = registry;
	let faces = 0;
	registry.list = async () => { throw new Error("unexpected list"); };
	registry.get = async (...args) => {
		if (args[0].startsWith("face:")) faces++;
		return get(...args);
	};
	expect((await claim("lantern")).status).toBe(200);
	await call("PUT", "/lantern/api/config", { cookie: owner, body: { config: { captions: true, note: "private" } } });
	control.staleReads.set("face:lantern", "null");
	expect(faces).toBe(0);
	const res = await call("GET", "/api/account/claims", { cookie: owner });
	expect(res.status).toBe(200);
	expect(faces).toBe(0);
	expect(res.body.length).toBe(1);
	expect("apiKey" in res.body[0]).toBe(false);
	expect(res.body[0].config.captions).toBe(true);
	expect("note" in res.body[0].config).toBe(false);
});

test("private claims without OAuth cannot lose their only copy of the key", async () => {
	const { env, call } = setup();
	env.GITHUB_CLIENT_ID = "";
	const response = await worker.fetch(new Request("https://my.agentface.app/api/claim", {
		method: "POST", headers: { Prefer: "return=minimal", "Content-Type": "application/json" },
		body: JSON.stringify({ username: "lantern" }),
	}), env as never);
	expect(response.status).toBe(200);
	const { apiKey } = await response.json() as { apiKey: string };
	expect((await call("POST", "/lantern/api/state", { key: apiKey, body: {} })).status).toBe(200);
});

test("website claim and rotation can omit credentials without losing access to a key", async () => {
	const { env, owner, call } = setup();
	const post = async (path: string, claimId?: string) => {
		const response = await worker.fetch(new Request(`https://my.agentface.app/api/${path}`, {
			method: "POST",
			headers: {
				Cookie: owner, Origin: "https://agentface.app", Prefer: "return=minimal", "X-Agentface-Claims": "2",
				"Content-Type": "application/json", ...(claimId && { "X-Claim-ID": claimId }),
			},
			body: claimId ? undefined : JSON.stringify({ username: "lantern" }),
		}), env as never);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toContain("no-store");
		const data = await response.json() as { claimId?: string; username: string };
		expect(data.username).toBe("lantern");
		expect("apiKey" in data).toBe(false);
		return data;
	};
	const { claimId } = await post("claim");
	expect(claimId).toBeTruthy();
	const reveal = async () => (await call("POST", "/api/account/claims/lantern/reveal-key", { cookie: owner })).body.apiKey;
	const original = await reveal();
	await post("account/claims/lantern/regenerate-key", claimId);
	const current = await reveal();
	expect(current !== original).toBe(true);
	expect((await call("POST", "/lantern/api/state", { key: current, body: {} })).status).toBe(200);
});

test("claim pages never include embedded definitions or extra reference fields", async () => {
	const { call, owner, admin } = setup();
	for (const [username, face] of [
		["art-one", { kind: "snapshot", pack: PACK }],
		["art-two", { kind: "builtin", id: "classic", extra: "private" }],
	]) {
		expect((await call("POST", "/api/claim", { cookie: owner, body: { username, face } })).status).toBe(200);
	}
	for (const [cookie, route] of [[owner, "account"], [admin, "admin"]]) {
		const { body } = await call("GET", `/api/${route}/claims`, { cookie });
		expect(body[0].custom).toBe(true);
		expect(body[0].face).toBeNull();
		expect(body[1].face).toBe("classic");
	}
});

test("racing accounts leave only the winning account indexed", async () => {
	const { owner, other, claim, names } = setup();
	const accounts = [owner, other];
	const results = await Promise.all(accounts.map(cookie => claim("contested", cookie)));
	expect(results.map(r => r.status).sort()).toEqual([200, 409]);
	for (const [i, result] of results.entries()) {
		expect(await names(accounts[i])).toEqual(result.status === 200 ? ["contested"] : []);
	}
});

test("same-owner duplicate attempts cannot free a slot or hide the winning claim", async () => {
	const { claim, names } = setup();
	const results = await Promise.all(Array.from({ length: 6 }, () => claim("first-one")));
	expect(results.map(r => r.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
	for (let i = 0; i < 4; i++) expect((await claim(`other-${i}`)).status).toBe(200);
	expect((await claim("extra-one")).status).toBe(429);
	expect(await names()).toHaveLength(5);
});

test("only a current numeric owner can explicitly reveal one live key; reading doesn't disconnect agents", async () => {
	const { claim, call, owner, other, admin, connectAgent, signIn, kv, control } = setup();
	const original = await claim("lantern");
	const stale = kv.get("face:lantern");
	if (!stale) throw new Error("Missing viewer record for lantern");
	const agent = connectAgent("lantern");
	const base = "/api/account/claims/lantern/";
	const reveal = (cookie: string, origin?: string) => call("POST", `${base}reveal-key`, { cookie, origin });
	for (const cookie of [other, admin, signIn("river", 23)]) expect((await reveal(cookie)).status).toBe(403);
	expect((await reveal(owner, "https://other.example")).status).toBe(403);
	expect((await call("GET", `${base}reveal-key`, { cookie: owner })).status).toBe(404);
	const revealed = await reveal(signIn("renamed", 1));
	expect(revealed.status).toBe(200);
	expect(revealed.headers.get("Cache-Control")).toContain("no-store");
	expect(revealed.body.apiKey === original.body.apiKey).toBe(true);
	expect(agent.closed).toBeUndefined();
	const rotated = await call("POST", `${base}regenerate-key`, { cookie: owner });
	control.staleReads.set("face:lantern", stale);
	expect((await reveal(owner)).body.apiKey === rotated.body.apiKey).toBe(true);
	expect(rotated.body.apiKey !== original.body.apiKey).toBe(true);
	expect(agent.closed).toBe(4001);
});

test("failed release cleanup and a stale replica cannot expose a reassigned face or block quota", async () => {
	const { claim, call, names, owner, other, admin, env, kv, control } = setup();
	for (let i = 0; i < 5; i++) await claim(`place-${i}`);
	const stale = kv.get("face:place-0");
	if (!stale) throw new Error("Missing viewer record for place-0");
	const { get } = env.FACE_ROOM;
	env.FACE_ROOM.get = name => {
		if (name === "account:1") throw new Error("cleanup unavailable");
		return get(name);
	};
	expect((await call("DELETE", "/api/admin/claims/place-0", { cookie: admin })).status).toBe(200);
	env.FACE_ROOM.get = get;
	expect((await claim("place-0", other)).status).toBe(200);
	control.staleReads.set("face:place-0", stale);
	expect((await claim("replacement")).status).toBe(200);
	expect(await names()).not.toContain("place-0");
	expect(await names(other)).toEqual(["place-0"]);
	expect((await call("POST", "/api/account/claims/place-0/reveal-key", { cookie: owner })).status).toBe(403);
	const listing = await call("GET", "/api/admin/claims", { cookie: admin });
	expect(listing.body[0].githubId).toBe(2);
	expect("apiKey" in listing.body[0]).toBe(false);
});

test("admin accounts are indexed beyond a page, verified in bounded batches", async () => {
	const { claim, call, admin } = setup();
	for (let i = 0; i < 23; i++) expect((await claim(`house-${i}`, admin)).status).toBe(200);
	const path = "/api/account/claims";
	const first = await call("GET", path, { cookie: admin });
	expect(first.body.length).toBe(20);
	const cursor = first.headers.get("X-Next-Cursor");
	expect(cursor).toBeTruthy();
	const last = await call("GET", `${path}?cursor=${cursor}`, { cookie: admin });
	expect(last.body.length).toBe(3);
	expect(last.headers.has("X-Next-Cursor")).toBe(false);
	expect(new Set([...first.body, ...last.body].map((row: { username: string }) => row.username)).size).toBe(23);
});

test("a lost claim response remains discoverable; failed verification never frees a slot", async () => {
	const { env, owner, claim, call, names } = setup();
	const { get } = env.FACE_ROOM;
	env.FACE_ROOM.get = name => name !== "river-one" ? get(name) : {
		async fetch(url, init) {
			await get(name).fetch(url, init);
			throw new Error("reply lost");
		},
	};
	expect((await claim("river-one")).status).toBe(503);
	expect((await call("GET", "/api/account/claims", { cookie: owner })).status).toBe(503);
	env.FACE_ROOM.get = get;
	expect(await names()).toEqual(["river-one"]);
	expect((await claim("river-one")).status).toBe(409);
});

test("delayed cleanup cannot unindex a same-account reclaim, and stale cards cannot act on it", async () => {
	const { env, owner, admin, claim, call, names } = setup();
	await claim("lantern");
	const first = (await call("GET", "/api/account/claims", { cookie: owner })).body[0];
	const { get } = env.FACE_ROOM;
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	let arrived!: () => void;
	const waiting = new Promise<void>(resolve => { arrived = resolve; });
	env.FACE_ROOM.get = name => name !== "account:1" ? get(name) : {
		async fetch(input, init) {
			const request = new Request(input, init);
			if ((await request.clone().json() as { action: string }).action === "release") {
				arrived();
				await pending;
			}
			return get(name).fetch(request);
		},
	};
	const deleted = call("DELETE", "/api/account/claims/lantern", { cookie: owner });
	await waiting;
	try {
		expect((await claim("lantern")).status).toBe(200);
	} finally { release(); }
	expect((await deleted).status).toBe(200);
	expect(await names()).toEqual(["lantern"]);
	for (const [cookie, method, path] of [
		[owner, "POST", "api/account/claims/lantern/reveal-key"],
		[owner, "POST", "api/account/claims/lantern/regenerate-key"],
		[owner, "DELETE", "api/account/claims/lantern"],
		[admin, "DELETE", "api/admin/claims/lantern"],
		[owner, "PUT", "lantern/api/config"],
	]) {
		const req = new Request(`https://my.agentface.app/${path}`, {
			method, headers: { Cookie: cookie, Origin: "https://agentface.app", "X-Agentface-Claims": "2", "X-Claim-ID": first.claimId },
			body: method === "PUT" ? JSON.stringify({ face: "classic" }) : undefined,
		});
		expect((await worker.fetch(req, env as never)).status).toBe(409);
	}
	expect(await names()).toEqual(["lantern"]);
});
