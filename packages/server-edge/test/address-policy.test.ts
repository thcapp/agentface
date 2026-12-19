// Which names can be claimed, and which pages may act for a signed-in owner.
// A name that matches one of our own routes, hosts or brands must never be a face.
import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isReservedPathSegment, validateClaimUsername } from "../src/username-policy.js";
import { fakeCloudflare } from "./fake-cloudflare.js";

const MY = "my.agentface.app";

test("every first path segment the worker answers itself is reserved", () => {
	// Routes the worker handles before it treats the first segment as a face.
	const routes = ["api", "auth", "health", "dashboard"];
	// Bundled files without a dot; names with one can never be usernames anyway.
	const bundled = readdirSync(fileURLToPath(new URL("../../server/public", import.meta.url))).filter(name => !name.includes("."));
	for (const segment of [...routes, ...bundled, "faces", "_headers"]) expect([segment, isReservedPathSegment(segment)]).toEqual([segment, true]);
});

test("our own hosts, brands, site pages and lab characters cannot be claimed", () => {
	const names = [
		// Brands and their spellings
		"agentface", "agent-face", "oface", "open-face", "openface",
		// Host labels people would read as ours
		"my", "live", "lab", "labs", "www", "mail", "cdn", "assets", "embed", "studio",
		// Site pages and policy addresses
		"builder", "use-cases", "privacy", "terms", "security", "abuse", "report", "about", "contact",
		// Sign-in and hooks
		"oauth", "callback", "webhook", "webhooks",
		// The first lab characters, so their official faces can use these names
		"claude", "deepseek", "meta", "muse",
	];
	for (const name of names) expect([name, validateClaimUsername(name).reason]).toEqual([name, "reserved"]);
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

test("by default oface.io still trusts its earlier site and pages on this computer", async () => {
	const { write, read } = await ofaceOwner();
	for (const origin of ["https://openface.live", "http://localhost:5173", "http://127.0.0.1:8080"]) {
		expect([origin, (await write(origin)).status]).toEqual([origin, 200]);
		expect([origin, await read(origin)]).toEqual([origin, "true"]);
	}
});

test("an operator can retire the earlier site and loopback pages for oface.io", async () => {
	const { write, read } = await ofaceOwner("https://openface.live, loopback");
	for (const origin of ["https://openface.live", "http://localhost:5173", "http://127.0.0.1:8080"]) {
		expect([origin, (await write(origin)).status]).toEqual([origin, 403]);
		expect([origin, await read(origin)]).toEqual([origin, null]);
	}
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

test("retiring loopback trust leaves a server on this computer working", async () => {
	const { write } = await ofaceOwner("loopback");
	expect((await write("http://localhost:5173", "127.0.0.1:9999")).status).toBe(200);
});

test("retiring origins changes nothing for viewers on any address", async () => {
	const { cloud } = await ofaceOwner("https://openface.live, loopback");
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
	expect((await write("http://localhost:5173")).status).toBe(200);
});
