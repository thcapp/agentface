// Which names can be claimed, and which pages may act for a signed-in owner.
// A name that matches one of our own routes is never a face. Names that only read
// as ours are refused to new claims, but a face already holding one keeps working.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isReservedPathSegment, validateClaimUsername, validateFaceAddress } from "../src/username-policy.js";
import { fakeCloudflare } from "./fake-cloudflare.js";

const MY = "my.agentface.app";

test("every first path segment the worker answers itself is reserved", () => {
	// Routes the worker handles before it treats the first segment as a face.
	const routes = ["api", "auth", "health", "dashboard"];
	// Bundled files without a dot; names with one can never be usernames anyway.
	const bundled = readdirSync(fileURLToPath(new URL("../../server/public", import.meta.url))).filter(name => !name.includes("."));
	for (const segment of [...routes, ...bundled, "faces", "_headers"]) expect([segment, isReservedPathSegment(segment)]).toEqual([segment, true]);
});

/** Names that read as ours but are no route of ours: refused only to new claims. */
const OURS = ["agentface", "agent-face", "oface", "open-face", "my", "live", "lab", "builder", "use-cases", "privacy", "terms", "security", "abuse", "report", "oauth", "callback"];

test("our own brands, hosts, site pages and sign-in words cannot be claimed", () => {
	for (const name of OURS) expect([name, validateClaimUsername(name).reason]).toEqual([name, "reserved"]);
});

test("those names are not routes, so a face holding one is still a face", () => {
	for (const name of OURS) {
		expect([name, isReservedPathSegment(name)]).toEqual([name, false]);
		expect([name, validateFaceAddress(name).ok]).toEqual([name, true]);
	}
	for (const route of ["api", "auth", "dashboard", "health", "faces"]) expect([route, validateFaceAddress(route).ok]).toEqual([route, false]);
});

test("a draft character or a generic word is not reserved just because it exists", () => {
	for (const name of ["deepseek", "muse", "labs", "studio", "about", "contact"]) expect([name, validateClaimUsername(name).ok]).toEqual([name, true]);
});

test("a face claimed before its name was reserved keeps every route", async () => {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("alice", 7);
	const face = cloud.seedFace({ username: "builder", face: "robot", githubUser: "alice", githubId: 7 });
	const owner = { host: MY, cookie };
	expect((await cloud.call("GET", "/builder", { host: "live.agentface.app" })).body).toContain('face="robot"');
	expect((await cloud.call("GET", "/builder/api/config")).body).toMatchObject({ username: "builder", face: "robot" });
	expect((await cloud.call("POST", "/builder/api/state", { key: face.apiKey, body: { state: "working" } })).status).toBe(200);
	expect((await cloud.connectViewer("builder")).status).toBe(101);
	expect((await cloud.call("PUT", "/builder/api/config", { ...owner, body: { config: { outfit: "sea" } } })).status).toBe(200);
	expect((await cloud.call("POST", "/api/account/claims/builder/reveal-key", owner)).body.apiKey).toBe(face.apiKey);
	expect((await cloud.call("DELETE", "/api/account/claims/builder", owner)).status).toBe(200);
	// Once given up, nobody can claim it again.
	expect((await cloud.call("POST", "/api/claim", { ...owner, body: { username: "builder" } })).status).toBe(409);
	expect((await cloud.call("GET", "/api/check/builder", { host: MY })).body).toMatchObject({ available: false, reason: "reserved" });
});

test("a reserved name is refused at claim time too", async () => {
	const cloud = fakeCloudflare();
	const res = await cloud.call("POST", "/api/claim", { host: MY, cookie: cloud.signIn("alice"), body: { username: "agentface" } });
	expect(res.status).toBe(409);
});

/** An owner signed in on oface.io, with a claimed face. */
async function ofaceOwner(retired?: string) {
	const cloud = fakeCloudflare();
	if (retired !== undefined) Object.assign(cloud.env, { RETIRED_ORIGINS: retired });
	const cookie = cloud.signIn("alice");
	expect((await cloud.call("POST", "/api/claim", { cookie, body: { username: "alice" } })).status).toBe(200);
	const write = (origin: string, host = "oface.io") => cloud.call("PUT", "/alice/api/config", { host, cookie, origin, body: { config: { outfit: "sea" } } });
	const read = async (origin: string, host = "oface.io") => (await cloud.call("GET", "/auth/me", { host, cookie, origin })).headers.get("Access-Control-Allow-Credentials");
	return { cloud, cookie, write, read };
}

const LOOPBACK = ["http://localhost:5173", "http://127.0.0.1:8080"];

test("a public address does not let pages on the visitor's computer use their sign-in", async () => {
	const { write, read } = await ofaceOwner();
	for (const origin of LOOPBACK) {
		expect([origin, (await write(origin)).status]).toEqual([origin, 403]);
		expect([origin, await read(origin)]).toEqual([origin, null]);
	}
});

test("a server on this computer still trusts pages on this computer", async () => {
	const { write, read } = await ofaceOwner();
	for (const origin of LOOPBACK) {
		expect([origin, (await write(origin, "127.0.0.1:9999")).status]).toEqual([origin, 200]);
		expect([origin, await read(origin, "localhost:9999")]).toEqual([origin, "true"]);
	}
});

test("by default oface.io still trusts its earlier site", async () => {
	const { write, read } = await ofaceOwner();
	expect((await write("https://openface.live")).status).toBe(200);
	expect(await read("https://openface.live")).toBe("true");
});

test("an operator can retire the earlier site for oface.io", async () => {
	const { write, read } = await ofaceOwner("https://openface.live");
	expect((await write("https://openface.live")).status).toBe(403);
	expect(await read("https://openface.live")).toBe(null);
	// oface.io's own pages still work.
	expect((await write("https://oface.io")).status).toBe(200);
});

test("a retired origin is no longer a place to return to after sign-in", async () => {
	const { cloud } = await ofaceOwner("https://openface.live");
	const res = await cloud.call("GET", "/auth/login?returnTo=https://openface.live/builder");
	const state = [...cloud.kv.entries()].find(([key]) => key.startsWith("oauthstate:"));
	expect(res.status).toBe(302);
	if (!state) throw new Error("Sign-in stored no state");
	expect(JSON.parse(state[1]).returnTo).toBe("https://agentface.app/account");
});

test("retiring origins changes nothing for viewers on any address", async () => {
	const { cloud } = await ofaceOwner("https://openface.live");
	for (const host of ["oface.io", "live.agentface.app", "127.0.0.1:9999"]) {
		const page = await cloud.call("GET", "/alice", { host, origin: "https://openface.live" });
		expect([host, page.status]).toEqual([host, 200]);
		expect((await cloud.call("GET", "/alice/api/state", { host, origin: "http://localhost:5173" })).status).toBe(200);
	}
});

test("a misspelt retirement entry is ignored, not a reason to trust nothing", async () => {
	const { write } = await ofaceOwner("not a url, , https://openface.live/with/path");
	// The path is dropped: the origin itself is what is retired.
	expect((await write("https://openface.live")).status).toBe(403);
	expect((await write("https://oface.io")).status).toBe(200);
});

test("every bundled character's name is kept from new claims, and stays a face address", async () => {
	const manifest = await Bun.file(fileURLToPath(new URL("../../../faces/index.json", import.meta.url))).json();
	const ids: string[] = [...manifest.official, ...manifest.community].map((item: { id: string }) => item.id);
	expect(ids.length).toBeGreaterThan(20);
	for (const id of ids) {
		expect([id, validateClaimUsername(id).ok]).toEqual([id, false]);
		if (id !== "default") expect([id, validateFaceAddress(id).ok]).toEqual([id, true]);
	}
});
