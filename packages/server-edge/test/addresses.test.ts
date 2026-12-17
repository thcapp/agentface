// Three addresses, one worker: live.agentface.app shows a face to anyone,
// my.agentface.app is for its signed-in owner, and oface.io still does both.
import { expect, test } from "bun:test";
import { fakeCloudflare } from "./fake-cloudflare.js";

const LIVE = "live.agentface.app";
const MY = "my.agentface.app";

async function claimed() {
	const cloud = fakeCloudflare();
	const cookie = cloud.signIn("alice");
	const claim = await cloud.call("POST", "/api/claim", { host: MY, cookie, body: { username: "milo" } });
	return { cloud, cookie, claim, key: claim.body.apiKey as string };
}

test("claiming a name gives live addresses, and the face is there", async () => {
	const { cloud, claim, key } = await claimed();
	expect(claim.body).toMatchObject({
		url: "https://live.agentface.app/milo",
		wsUrl: "wss://live.agentface.app/milo/ws/viewer",
		pushUrl: "https://live.agentface.app/milo/api/state",
	});
	const page = await cloud.call("GET", "/milo", { host: LIVE });
	expect(page.status).toBe(200);
	expect(page.body).toContain('server="wss://live.agentface.app/milo/ws/viewer"');
	expect((await cloud.call("POST", "/milo/api/state", { host: LIVE, key, body: { state: "working" } })).status).toBe(200);
	// One face, whichever address is asked.
	for (const host of [LIVE, MY, "oface.io"]) expect((await cloud.call("GET", "/milo/api/state", { host })).body.state).toBe("working");
});

test("the live address has nothing to do with accounts, even for a signed-in owner", async () => {
	const { cloud, cookie } = await claimed();
	const admin = cloud.signIn("site-admin");
	for (const [method, path] of [
		["GET", "/auth/login"], ["GET", "/auth/me"], ["POST", "/auth/logout"], ["POST", "/api/claim"], ["GET", "/api/check/other"],
		["GET", "/api/account/claims"], ["POST", "/api/account/claims/milo/regenerate-key"], ["GET", "/api/admin/claims"],
		["GET", "/api/gallery"], ["POST", "/api/gallery"], ["GET", "/milo/dashboard"],
	] as const) {
		expect([path, (await cloud.call(method, path, { host: LIVE, cookie: admin, ...(method === "POST" && { body: {} }) })).status]).toEqual([path, 404]);
	}
	const settings = { cookie, body: { config: { outfit: "sea" } } };
	expect((await cloud.call("PUT", "/milo/api/config", { host: LIVE, ...settings })).status).toBe(401);
	expect((await cloud.call("PUT", "/milo/api/config", { host: MY, ...settings })).status).toBe(200);
});

test("the private address sends visitors to the live face and opens settings in place", async () => {
	const { cloud } = await claimed();
	const face = await cloud.call("GET", "/milo?tts=1", { host: MY });
	expect([face.status, face.headers.get("Location")]).toEqual([302, "https://live.agentface.app/milo?tts=1"]);
	const settings = await cloud.call("GET", "/milo/dashboard", { host: MY });
	const to = new URL(settings.headers.get("Location")!, "https://my.agentface.app");
	// The dashboard saves to the host of this address, where the session cookie is.
	expect([to.host, to.pathname, to.searchParams.get("server")]).toEqual([MY, "/dashboard", "wss://my.agentface.app/milo/ws/viewer"]);
});

test("a key in a private link is not passed on to the public address", async () => {
	const { cloud, key } = await claimed();
	const face = await cloud.call("GET", `/milo?token=${key}&bg=face&audio=1&captions=1&tts-voice=Zoe&next=x`, { host: MY });
	expect(face.headers.get("Location")).toBe("https://live.agentface.app/milo?bg=face&audio=1&captions=1&tts-voice=Zoe");
});

test("any other agentface.app hostname gets no account access", async () => {
	const { cloud, cookie } = await claimed();
	for (const host of ["agentface.app", "www.agentface.app", "my.agentface.app.agentface.app"]) {
		expect([host, (await cloud.call("GET", "/api/account/claims", { host, cookie })).status]).toEqual([host, 404]);
	}
});

test("a bare address leads to the website", async () => {
	const { cloud } = await claimed();
	const at = async (host: string) => (await cloud.call("GET", "/", { host })).headers.get("Location");
	expect(await at(LIVE)).toBe("https://agentface.app/");
	expect(await at(MY)).toBe("https://agentface.app/account");
});

test("an unclaimed name shows its own address", async () => {
	const { cloud } = await claimed();
	const page = await cloud.call("GET", "/nobody", { host: LIVE });
	expect(page.status).toBe(404);
	expect(page.body).toContain("live.agentface.app/nobody");
	expect(page.body).not.toContain("oface.io");
	expect(page.body).not.toContain("openface.live");
});

test("only the website may use a signed-in visitor's account", async () => {
	const { cloud, cookie } = await claimed();
	const credentials = async (host: string, origin: string) => (await cloud.call("GET", "/milo/api/state", { host, origin, cookie })).headers.get("Access-Control-Allow-Credentials");
	const me = async (host: string, origin: string) => (await cloud.call("GET", "/auth/me", { host, origin, cookie })).headers.get("Access-Control-Allow-Credentials");
	expect(await me(MY, "https://agentface.app")).toBe("true");
	for (const origin of ["https://live.agentface.app", "https://openface.live", "http://localhost:3000", "https://agentface.app.evil.test"]) expect([origin, await me(MY, origin)]).toEqual([origin, null]);
	expect(await credentials(LIVE, "https://agentface.app")).toBe(null);
	expect(await me("oface.io", "https://openface.live")).toBe("true");
});

test("signing in stays on its own address", async () => {
	const { cloud } = await claimed();
	const start = async (host: string, returnTo: string) => {
		const res = await cloud.call("GET", `/auth/login?returnTo=${encodeURIComponent(returnTo)}`, { host });
		const to = new URL(res.headers.get("Location")!);
		const state = cloud.json(`oauthstate:${to.searchParams.get("state")}`);
		return [to.searchParams.get("redirect_uri"), state.returnTo];
	};
	expect(await start(MY, "https://agentface.app/builder")).toEqual(["https://my.agentface.app/auth/callback", "https://agentface.app/builder"]);
	expect(await start(MY, "https://openface.live/")).toEqual(["https://my.agentface.app/auth/callback", "https://agentface.app/account"]);
	expect(await start("oface.io", "https://openface.live/builder")).toEqual(["https://oface.io/auth/callback", "https://openface.live/builder"]);
});

test("a local server names itself", async () => {
	const { cloud } = await claimed();
	const page = await cloud.call("GET", "/milo", { host: "127.0.0.1:8787" });
	expect(page.body).toContain('server="wss://127.0.0.1:8787/milo/ws/viewer"');
});
