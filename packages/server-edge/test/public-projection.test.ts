// What viewers see of a face comes from its room, never from KV. KV copies can be a
// minute old after a release or a new owner, and old ones may still hold the key.
import { expect, test } from "bun:test";
import { fakeCloudflare } from "./fake-cloudflare.js";

const LIVE = { host: "live.agentface.app" };
const OLD_PACK = { meta: { name: "Old Owner Art" }, geometry: { eyes: { style: "star", baseWidth: 0.05, baseHeight: 0.1, spacing: 0.18 }, mouth: { style: "curve", width: 0.12 } }, palette: { feature: "#FF00AA", states: { idle: "#4FC3F7" } } };
/** A copy KV may still serve: the old owner's art, and fields old copies carried. */
const STALE = JSON.stringify({ username: "alice", face: "robot", apiKey: "oface_ak_old_secret", githubUser: "old-owner", githubId: 99, config: { pack: { kind: "snapshot", pack: OLD_PACK }, captions: true } });

async function claim(cloud: ReturnType<typeof fakeCloudflare>, owner: string, face: string) {
	const res = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn(owner), body: { username: "alice", face } });
	expect(res.status).toBe(200);
	return res.body;
}
const release = (cloud: ReturnType<typeof fakeCloudflare>, owner: string) =>
	cloud.call("DELETE", "/api/account/claims/alice", { cookie: cloud.signIn(owner), host: "my.agentface.app" });

test("a released name stops showing its old artwork where KV still has it", async () => {
	const cloud = fakeCloudflare();
	await claim(cloud, "old-owner", "robot");
	expect((await release(cloud, "old-owner")).status).toBe(200);
	cloud.control.staleReads.set("face:alice", STALE);

	const page = await cloud.call("GET", "/alice", LIVE);
	expect(page.body).toContain("Available on Agentface");
	expect(page.body).not.toContain("Old Owner Art");
	expect((await cloud.call("GET", "/alice/api/config")).status).toBe(404);
});

test("a name with a new owner shows the new face, not the old one KV remembers", async () => {
	const cloud = fakeCloudflare();
	await claim(cloud, "old-owner", "robot");
	await release(cloud, "old-owner");
	await claim(cloud, "new-owner", "kawaii");
	cloud.control.staleReads.set("face:alice", STALE);

	const page = await cloud.call("GET", "/alice", LIVE);
	expect(page.body).toContain('face="kawaii"');
	expect(page.body).not.toContain("Old Owner Art");
	const config = await cloud.call("GET", "/alice/api/config");
	expect(config.body).toEqual({ username: "alice", face: "kawaii", config: {} });
});

test("availability follows a claim and release even while another edge sees the opposite", async () => {
	const cloud = fakeCloudflare();
	const available = async () => (await cloud.call("GET", "/api/check/alice", { host: "my.agentface.app" })).body.available;
	await claim(cloud, "old-owner", "robot");
	cloud.control.staleMisses.add("face:alice");
	const afterClaim = await available();
	cloud.control.staleMisses.clear();
	expect((await release(cloud, "old-owner")).status).toBe(200);
	cloud.control.staleReads.set("face:alice", STALE);
	expect([afterClaim, await available()]).toEqual([false, true]);
});

test("availability is uncacheable and gives only the answer, never the stored drawing", async () => {
	const cloud = fakeCloudflare();
	cloud.seedFace({ username: "alice", face: "frog", config: { pack: OLD_PACK } });
	const lookup = await cloud.call("GET", "/api/check/Alice", { host: "my.agentface.app" });
	expect(lookup.status).toBe(200);
	expect(lookup.body).toEqual({ available: false });
	expect(lookup.headers.get("Cache-Control")).toBe("no-store");
	expect(cloud.meter.roomCalls.get("alice")).toBe(1);
	for (const name of ["ali.ce", "ali/ce", "alice%2Fstate", "no_such"]) {
		const rejected = await cloud.call("GET", `/api/check/${name}`);
		expect(rejected.body).toEqual({ available: false, reason: "invalid" });
	}
	expect(cloud.meter.roomCalls.size).toBe(1);
	expect(cloud.meter.roomCalls.get("alice")).toBe(1);
});

test("availability cannot promise a claim without its room or registry", async () => {
	for (const key of ["FACE_ROOM", "FACE_REGISTRY"]) {
		const cloud = fakeCloudflare();
		Reflect.deleteProperty(cloud.env, key);
		const result = await cloud.call("GET", "/api/check/alice", { host: "my.agentface.app" });
		expect(result.status).toBe(503);
		expect(result.body.available).toBeUndefined();
		expect(result.headers.get("Cache-Control")).toBe("no-store");
	}
});

test("release interrupts queued speech before a watching screen changes owners", async () => {
	const cloud = fakeCloudflare();
	const { apiKey: key } = await claim(cloud, "old-owner", "robot");
	const config = { captions: true, voice: true };
	expect((await cloud.call("PUT", "/alice/api/config", { cookie: cloud.signIn("old-owner"), body: { config } })).status).toBe(200);
	const seen = cloud.watch("alice");
	const line = await cloud.call("POST", "/alice/api/speak", { key, body: { text: "Old line", expectAudio: false } });
	expect(seen.at(-1).text).toBe("Old line");
	seen.length = 0;
	await cloud.sleep("alice");
	expect((await release(cloud, "old-owner")).status).toBe(200);
	await claim(cloud, "new-owner", "kawaii");
	// Idle alone doesn't cancel browser TTS waiting for a tap or an active WAV.
	const nextLook = seen.findIndex(m => m.type === "appearance" && m.pack === "kawaii");
	expect(nextLook).toBeGreaterThan(0);
	const beforeHandoff = seen.slice(0, nextLook);
	expect(beforeHandoff).toContainEqual(expect.objectContaining({ type: "audio-seq", expectAudio: false }));
	expect(beforeHandoff.find(m => m.type === "audio-seq").seq).toBeGreaterThan(line.body.seq);
});

test("no key, owner or claim number reaches a viewer", async () => {
	const cloud = fakeCloudflare();
	const face = cloud.seedFace({ username: "alice", face: "robot", githubUser: "alice-gh", githubId: 7, config: { captions: true, outfit: "snow", notes: "private to the owner" } });
	cloud.control.staleReads.set("face:alice", STALE);

	const config = await cloud.call("GET", "/alice/api/config");
	expect(config.body).toEqual({ username: "alice", face: "robot", config: { captions: true, outfit: "snow" } });
	const seen = JSON.stringify([config.body, (await cloud.call("GET", "/alice", LIVE)).body, (await cloud.connectViewer("alice")).socket?.sent]);
	for (const secret of [face.apiKey, "oface_ak_old_secret", "alice-gh", "old-owner", face.claimId, "private to the owner"]) expect(seen).not.toContain(secret);
});

test("a viewer that connects after a release is told to show the default", async () => {
	const cloud = fakeCloudflare();
	await claim(cloud, "old-owner", "robot");
	await release(cloud, "old-owner");
	const { socket } = await cloud.connectViewer("alice");
	expect(socket?.sent).toContainEqual({ type: "appearance", pack: "default" });
});

test("viewers already watching see a new owner's face as soon as the name is claimed", async () => {
	const cloud = fakeCloudflare();
	await claim(cloud, "old-owner", "robot");
	const seen = cloud.watch("alice");
	await release(cloud, "old-owner");
	await claim(cloud, "new-owner", "kawaii");
	const looks = seen.filter(m => m.type === "appearance").map(m => m.pack);
	expect(looks).toEqual(["default", "kawaii"]);
});

test("a viewer page reads the room, not KV, and names that cannot be claimed wake nothing", async () => {
	const cloud = fakeCloudflare();
	cloud.seedFace({ username: "alice", face: "robot" });
	const reads = cloud.meter.kvReads;
	await cloud.call("GET", "/alice", LIVE);
	expect(cloud.meter.kvReads).toBe(reads);
	expect(cloud.meter.roomCalls.get("alice")).toBe(1);
	await cloud.call("GET", "/a--b", LIVE);
	expect(cloud.meter.roomCalls.get("a--b")).toBeUndefined();
});
