import { expect, test } from "bun:test";
import worker from "../src/worker.js";
import { fakeCloudflare } from "./fake-cloudflare.js";

const SITE = "https://agentface.app";
const MY = "my.agentface.app";
const CURRENT = { "X-Agentface-Claims": "2" };
const CLAIMS = "/api/account/claims";
const ADMIN = "/api/admin/claims";

function fixture() {
	const cloud = fakeCloudflare();
	cloud.env.ADMIN_GITHUB_IDS = "9";
	const owner = cloud.signIn("owner", 1);
	const admin = cloud.signIn("admin", 9);

	function send(method: string, path: string, cookie: string, headers: Record<string, string> = {}, body?: object) {
		return worker.fetch(new Request(`https://${MY}${path}`, {
			method,
			headers: { Origin: SITE, ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json" }), ...headers },
			body: body && JSON.stringify(body),
		}), cloud.env as never);
	}
	return { cloud, owner, admin, send };
}

test("only authenticated sessions advertise the claims contract; preflight needs no marker", async () => {
	const { send, owner, cloud } = fixture();
	const me = await send("GET", "/auth/me", owner);
	expect(await me.json()).toMatchObject({ authenticated: true, claimsVersion: 2 });
	expect(me.headers.get("Cache-Control")).toContain("no-store");
	for (const cookie of ["", cloud.signIn("obsolete", null)]) {
		expect(await (await send("GET", "/auth/me", cookie)).json()).toEqual({ authenticated: false });
	}
	const options = await send("OPTIONS", CLAIMS, "", {
		"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "x-agentface-claims",
	});
	expect(options.status).toBe(204);
	expect(options.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
	expect(options.headers.get("Access-Control-Allow-Credentials")).toBe("true");
	expect(options.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("x-agentface-claims");
});

test("previous site cannot list, claim, reveal, rotate, edit or release, even with a valid session", async () => {
	const { send, owner, admin, cloud } = fixture();
	const name = "lantern";
	const { body } = await cloud.call("POST", "/api/claim", { host: MY, cookie: owner, body: { username: name } });
	const agent = cloud.connectAgent(name);
	const watching = cloud.watch(name);
	cloud.meter.roomCalls.clear();
	for (const [method, path, cookie, data] of [
		["POST", "/api/claim", owner, { username: "other-name" }],
		["GET", CLAIMS, owner],
		["GET", ADMIN, admin],
		["POST", `${CLAIMS}/lantern/reveal-key`, owner],
		["POST", `${CLAIMS}/lantern/regenerate-key`, owner],
		["PUT", "/lantern/api/config", owner, { face: "owl", config: { captions: true } }],
		["DELETE", `${CLAIMS}/lantern`, owner],
		["DELETE", `${ADMIN}/lantern`, admin],
	] as const) {
		for (const version of ["", "1", "20"]) {
			const headers: Record<string, string> = version ? { "X-Agentface-Claims": version, "X-Claim-ID": body.claimId } : {};
			const response = await send(method, path, cookie, headers, data);
			expect([path, response.status]).toEqual([path, 409]);
			expect(response.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
			expect(await response.json()).toEqual({ error: expect.stringMatching(/reload/i) });
		}
	}
	expect(cloud.meter.roomCalls.size).toBe(0);
	expect(watching).toEqual([]);
	expect(agent.closed).toBeUndefined();
});

test("current site still needs a session, the right account and a trusted origin", async () => {
	const { cloud, owner, admin, send } = fixture();
	const claim = (cookie: string) => send("POST", "/api/claim", cookie, CURRENT, { username: "lantern" });
	expect((await claim("")).status).toBe(401);
	expect((await claim(owner)).status).toBe(200);
	expect((await send("GET", CLAIMS, owner, CURRENT)).status).toBe(200);
	expect((await send("GET", ADMIN, owner, CURRENT)).status).toBe(403);
	expect((await send("GET", ADMIN, admin, CURRENT)).status).toBe(200);
	const edit = (cookie: string) => send("PUT", "/lantern/api/config", cookie, CURRENT, { face: "owl" });
	expect((await edit(cloud.signIn("other", 2))).status).toBe(403);
	expect((await edit(owner)).status).toBe(200);
	const banned = cloud.signIn("banned", 3);
	cloud.kv.set("ban:3", JSON.stringify({ githubId: 3 }));
	expect((await claim(banned)).status).toBe(401);
	expect(await (await send("GET", "/auth/me", banned)).json()).toEqual({ authenticated: false });
	Object.assign(cloud.env, { RETIRED_ORIGINS: SITE });
	expect((await edit(owner)).status).toBe(403);
	expect((await send("OPTIONS", CLAIMS, "")).headers.get("Access-Control-Allow-Credentials")).toBeNull();
});

test("only the split site's claims use the marker, not the dashboard, agents, or other APIs", async () => {
	const { cloud, owner, send } = fixture();
	for (const [host, origin] of [[MY, `https://${MY}`], ["127.0.0.1:9999", "http://127.0.0.1:3000"], ["oface.io", "https://openface.live"]]) {
		expect((await cloud.call("GET", CLAIMS, { host, origin, cookie: owner })).status).toBe(200);
	}
	const { body } = await cloud.call("POST", "/api/claim", { host: MY, cookie: owner, body: { username: "lantern" } });
	for (const caller of [{ cookie: owner }, { key: body.apiKey }]) {
		expect((await cloud.call("PUT", "/lantern/api/config", { host: MY, ...caller, body: { face: "owl" } })).status).toBe(200);
	}
	for (const path of ["/api/check/lantern", "/lantern/api/config", "/api/account/gallery"]) {
		expect((await send("GET", path, owner)).status).toBe(200);
	}
});
