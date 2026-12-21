// Opens the dashboard in a browser against the real edge worker (with in-memory
// storage) and checks that the public viewer shows what the dashboard showed.
// Run `bun run build` first. Makes no outside requests.
import { deepEqual, equal, match, ok } from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PACK, fakeCloudflare } from "../packages/server-edge/test/fake-cloudflare.js";
import worker from "../packages/server-edge/src/worker.js";

const assets = fileURLToPath(new URL("../packages/server-edge/public", import.meta.url));
const cloud = fakeCloudflare({
	"gallery:lantern-1": { id: "lantern-1", name: "Paper Lantern", author: "A", authorType: "anonymous", description: "", tags: [], createdAt: "1", downloads: 0, pack: PACK },
	"gallery:gone": { id: "gone", name: "Removed Later", author: "A", authorType: "anonymous", description: "", tags: [], createdAt: "1", downloads: 0, pack: PACK },
});
const server = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	async fetch(request) {
		const { pathname } = new URL(request.url);
		const file = Bun.file(assets + (pathname === "/dashboard" ? "/dashboard.html" : pathname));
		return /\.(js|json)$|^\/dashboard$/.test(pathname) && await file.exists() ? new Response(file) : worker.fetch(request, cloud.env as never);
	},
});
const origin = `http://127.0.0.1:${server.port}`;
const browser = await chromium.launch();

async function claim(username: string) {
	const { body } = await cloud.call("POST", "/api/claim", { cookie: cloud.signIn(`${username}-gh`), body: { username } });
	return body.apiKey as string;
}
async function open(path: string, cookie?: string) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	if (cookie) await context.addCookies([{ name: "oface_session", value: cookie.split("=")[1], url: origin }]);
	await context.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
	await context.routeWebSocket("**", () => {});
	const page = await context.newPage();
	const writes: string[] = [];
	const errors: string[] = [];
	page.on("request", request => { if (request.method() === "PUT") writes.push(request.postData() ?? ""); });
	page.on("pageerror", error => errors.push(error.message));
	// Record every definition the page hands to the face.
	await page.addInitScript(() => customElements.whenDefined("agent-face").then(() => {
		const proto = (customElements.get("agent-face") as CustomElementConstructor).prototype as { loadFaceDefinition(def: unknown): unknown };
		const load = proto.loadFaceDefinition;
		proto.loadFaceDefinition = function (def: unknown) { (window as any).shown = JSON.parse(JSON.stringify(def)); return load.call(this, def); };
	}));
	await page.goto(origin + path);
	await page.waitForTimeout(700);
	return { page, writes, errors, shown: () => page.evaluate(() => (window as any).shown), close: () => context.close() };
}
const dashboard = (user: string, token = "") => `/dashboard?server=${encodeURIComponent(`ws://127.0.0.1:${server.port}/${user}/ws/viewer`)}&user=${user}${token && `&token=${token}`}`;
const choose = async (page: any, label: string, value: string) => {
	await page.locator(".footer-widget", { has: page.locator("label", { hasText: new RegExp(`^${label}$`) }) }).locator("select").selectOption(value);
	await page.waitForTimeout(250);
};
const note = (page: any) => page.locator(".save-note").textContent();

try {
	// Opening never writes; changes are saved and shown again.
	const key = await claim("alice");
	let view = await open(dashboard("alice", key));
	equal(view.writes.length, 0, "opening the dashboard must not save anything");
	await choose(view.page, "Face", "robot");
	const robot = await view.shown();
	await choose(view.page, "Head Shape", "sprout");
	const plain = await view.shown();
	equal(plain.geometry.head.shape, "sprout");
	equal(plain.geometry.head.artwork, undefined);
	equal(plain.palette.feature, robot.palette.feature);
	equal(plain.palette.head.fill, "#18283C");
	await choose(view.page, "Head Shape", "pack");
	deepEqual(await view.shown(), robot, "switching back restores the original artwork and casing color");
	await choose(view.page, "Face", "cactus");
	equal(await note(view.page), "Saved");
	await choose(view.page, "Head Shape", "rounded");
	await choose(view.page, "Body", "on");
	equal((await view.shown()).geometry.body.enabled, true, "showing the pack body enables it");
	equal((await view.shown()).geometry.body.shape, (await view.shown()).meta.bodyPreset.shape, "use the character's matching cut");
	equal((await view.shown()).palette.body.fill, (await view.shown()).meta.bodyPreset.fill, "use the matching fabric");
	await choose(view.page, "Body", "off");
	equal((await view.shown()).geometry.body, undefined, "hiding a body the pack never had adds nothing");
	await choose(view.page, "Body", "rover");
	await choose(view.page, "Accessories", "set:snow");
	const chosen = await view.shown();
	deepEqual(chosen.geometry.body, { enabled: true, shape: "rover" }, "a named body shows its kit");
	const look = JSON.parse(view.writes.at(-1) ?? "{}").config?.look;
	deepEqual([look?.body, look?.bodyShape], ["on", "rover"], "saved looks keep the fields older readers know");
	equal(chosen.geometry.head.shape, "rounded");
	equal(chosen.geometry.head.artwork, undefined, "a drawn head must not hide the chosen shape");
	if (process.env.QA_SCREENSHOT) await view.page.screenshot({ path: process.env.QA_SCREENSHOT });
	deepEqual(view.errors, []);
	await view.close();

	view = await open(dashboard("alice", key));
	deepEqual(await view.shown(), chosen, "reload must show the same face");
	equal(view.writes.length, 0);
	await view.close();
	view = await open("/alice");
	deepEqual(await view.shown(), chosen, "the public viewer must show the same face");
	await view.close();

	// Back to an ordinary face: no leftover custom look.
	view = await open(dashboard("alice", key));
	for (const label of ["Head Shape", "Body", "Accessories"]) await choose(view.page, label, "pack");
	await choose(view.page, "Face", "kawaii");
	await view.close();
	match((await cloud.call("GET", "/alice")).body, /face="kawaii"/);

	// Gallery and custom faces open as themselves.
	await cloud.call("PUT", "/alice/api/config", { key, body: { face: "gallery:lantern-1" } });
	view = await open(dashboard("alice", key));
	equal((await view.shown()).meta.name, "Paper Lantern");
	await view.close();
	const gallery = await cloud.call("GET", "/api/gallery");
	equal(gallery.body.find((item: { id: string }) => item.id === "lantern-1").downloads, 0, "previewing a submission is not a download");
	await cloud.call("PUT", "/alice/api/config", { key, body: { config: { pack: { kind: "snapshot", pack: { ...PACK, meta: { name: "Mine" } } } } } });
	view = await open(dashboard("alice", key));
	equal((await view.shown()).meta.name, "Mine");
	const custom = await view.shown();
	await choose(view.page, "Body", "hoodie");
	equal((await view.shown()).geometry.body.shape, "hoodie");
	await choose(view.page, "Body", "on");
	deepEqual(await view.shown(), custom, "Match preserves a custom face without a body recommendation");
	await choose(view.page, "Accessories", "glasses");
	const edited = await view.shown();
	await view.close();
	view = await open("/alice");
	deepEqual(await view.shown(), edited);
	await view.close();

	// The signed-in owner can save without the key; a stranger is told it is a preview.
	view = await open(dashboard("alice"), cloud.signIn("alice-gh"));
	await choose(view.page, "Face", "zen");
	equal(await note(view.page), "Saved");
	await view.close();
	const before = cloud.kv.get("face:alice");
	view = await open(dashboard("alice"));
	await choose(view.page, "Face", "cactus");
	match(await note(view.page) ?? "", /^Preview only, not saved/);
	equal(cloud.kv.get("face:alice"), before);
	deepEqual(view.errors, []);
	await view.close();

	// A gallery face removed after it was chosen is named, and not overwritten.
	equal((await cloud.call("PUT", "/alice/api/config", { key, body: { face: "gallery:gone" } })).status, 200);
	cloud.kv.delete("gallery:gone");
	view = await open(dashboard("alice", key));
	match(await note(view.page) ?? "", /could not be loaded/);
	equal(view.writes.length, 0);
	ok(cloud.json("face:alice").face === "gallery:gone");
	await view.close();
	console.log("Dashboard, reload and public viewer agree");
} finally {
	await browser.close();
	server.stop(true);
}
