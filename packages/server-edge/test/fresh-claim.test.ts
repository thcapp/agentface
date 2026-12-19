// The face's room is the record. KV can lag a minute behind a claim, a release
// or a new owner at other edges, so viewers are never served from it.
import { expect, test } from "bun:test";
import { fakeCloudflare } from "./fake-cloudflare.js";

async function claimNow() {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("alice-gh");
	const res = await cloud.call("POST", "/api/claim", { cookie, body: { username: "alice", face: "robot" } });
	expect(res.status).toBe(200);
	// Another edge has not seen the new record yet.
	cloud.control.staleMisses.add("face:alice");
	cloud.meter.roomCalls.clear();
	return cloud;
}

test("a face claimed a moment ago shows as itself, not as available", async () => {
	const cloud = await claimNow();
	const page = await cloud.call("GET", "/alice", { host: "live.agentface.app" });
	expect(page.status).toBe(200);
	expect(page.body).not.toContain("Available on Agentface");
	expect(page.body).toContain('face="robot"');
});

test("its config can be read while KV catches up", async () => {
	const cloud = await claimNow();
	const res = await cloud.call("GET", "/alice/api/config");
	expect(res.status).toBe(200);
	expect(res.body).toMatchObject({ username: "alice", face: "robot" });
	expect(JSON.stringify(res.body)).not.toContain("apiKey");
});

test("a name nobody claimed still offers the claim page, after asking its room once", async () => {
	const cloud = fakeCloudflare();
	const page = await cloud.call("GET", "/nobody-here", { host: "live.agentface.app" });
	expect(page.body).toContain("Available on Agentface");
	expect(cloud.meter.roomCalls.get("nobody-here")).toBe(1);
	// Asking does not create anything in the room.
	expect(cloud.room("nobody-here").room.counts.writes).toBe(0);
	expect((await cloud.call("GET", "/nobody-here/api/config")).status).toBe(404);
});

test("a name that can never be claimed does not wake a room", async () => {
	const cloud = fakeCloudflare();
	for (const name of ["a--b", "-edge"]) {
		const page = await cloud.call("GET", `/${name}`, { host: "live.agentface.app" });
		expect(page.status).toBe(404);
		expect(page.body).not.toContain("Available on Agentface");
		expect(page.body).not.toContain("Claim this face");
		expect(cloud.meter.roomCalls.get(name)).toBeUndefined();
	}
});

test("reserved names are never advertised as available, but existing addresses still render", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("alice");
	for (const username of ["builder", "robot", "pond-pop", "prickles", "firstcup"]) {
		const page = await cloud.call("GET", `/${username}`, { host: "live.agentface.app" });
		expect(page.status).toBe(404);
		expect(page.body).not.toContain("Available on Agentface");
		expect(page.body).not.toContain("Claim this face");
		expect((await cloud.call("GET", `/api/check/${username}`)).body).toEqual({ available: false, reason: "reserved" });
		expect((await cloud.call("POST", "/api/claim", {cookie, body:{username}})).status).toBe(409);
		cloud.seedFace({ username, face: "classic" });
		const claimed = await cloud.call("GET", `/${username}`, {host: "live.agentface.app"});
		expect(claimed.status).toBe(200);
		expect(claimed.body).toContain('face="classic"');
	}
});

test("a malformed claim username is rejected as input, not as a relay failure", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("wrong-shape");
	for (const username of [true, 1, [], {}, null]) {
		const response = await cloud.call("POST", "/api/claim", {cookie, body:{username}});
		expect(response.status).toBe(400);
	}
});

test("a face only KV knows about is not shown: the room is the record", async () => {
	const cloud = fakeCloudflare({ "face:alice": { username: "alice", apiKey: "k", face: "robot", config: {} } });
	expect((await cloud.call("GET", "/alice", { host: "live.agentface.app" })).body).toContain("Available on Agentface");
	expect((await cloud.call("GET", "/alice/api/config")).status).toBe(404);
});
