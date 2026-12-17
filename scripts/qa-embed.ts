// Embeds faces on a page from a different origin, as another website would, and
// checks that each file is downloaded once and each face opens one connection.
import { deepEqual, equal } from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = await Bun.build({ entrypoints: [`${root}packages/element/src/index.ts`], target: "browser" });
if (!built.success) throw new Error(built.logs.map(String).join("\n"));
const script = await built.outputs[0].text();

const served: string[] = [];
const local: string[] = [];
const classic = await Bun.file(root + "faces/community/classic.face.json").json();
let sockets = 0;
const cors = { "Access-Control-Allow-Origin": "*" };
const ours = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	async fetch(request, server) {
		const { pathname } = new URL(request.url);
		if (pathname === "/ws/viewer") { server.upgrade(request); return; }
		if (pathname === "/open-face.js") return new Response(script, { headers: { ...cors, "Content-Type": "text/javascript" } });
		if (pathname === "/same") return page('<open-face face="missing"></open-face>');
		if (pathname === "/both") return page('<agent-face face="robot"></agent-face><open-face face="robot"></open-face>');
		served.push(pathname);
		const file = Bun.file(root + pathname.slice(1));
		return await file.exists() ? new Response(file, { headers: cors }) : new Response("", { status: 404, headers: cors });
	},
	websocket: { open() { sockets++; }, message() {} },
});
const page = (body: string) => new Response(`<!doctype html><script type="module" src="http://127.0.0.1:${ours.port}/open-face.js"></script>${body}`, { headers: { "Content-Type": "text/html" } });
const faces = {
	"/one": `<open-face face="orbit" server="ws://127.0.0.1:${ours.port}/ws/viewer"></open-face>`,
	"/three": '<open-face face="orbit"></open-face>'.repeat(3),
};
const theirs = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	fetch: request => {
		const { pathname } = new URL(request.url);
		if (pathname.startsWith("/faces/")) local.push(pathname);
		if (pathname === "/faces/index.json") return Response.json({ community: [
			{ id: "orbit", file: "community/orbit.face.json" },
			{ id: "garden", file: "different-name.json" },
		] });
		// A host with its own Orbit filename must not replace the module's artwork.
		if (pathname === "/faces/community/orbit.face.json" || pathname === "/faces/different-name.json") {
			return Response.json(classic);
		}
		const body = faces[pathname as keyof typeof faces];
		return body ? page(body) : new Response("", { status: 404 });
	},
});
const browser = await chromium.launch();
try {
	for (const path of Object.keys(faces)) {
		served.length = local.length = 0;
		const tab = await browser.newPage();
		await tab.goto(`http://127.0.0.1:${theirs.port}${path}`);
		await tab.waitForFunction(() => [...document.querySelectorAll("open-face")].every(face => face.getAttribute("loaded-face") === "orbit"));
		await tab.waitForTimeout(300);
		const names = await tab.locator("open-face").evaluateAll(elements =>
			elements.map(el => (el as HTMLElement & { baseDefinition: { meta: { name: string } } }).baseDefinition.meta.name));
		deepEqual(names, Array(names.length).fill("Orbit"), "the module's Orbit, not the page's Classic");
		deepEqual(local, [], "no host lookups for stock names");
		deepEqual(served.sort(), ["/faces/community/orbit.face.json", "/faces/index.json"], `${path}: each file once`);
		if (path === "/one") {
			equal(sockets, 1, "one connection for one face");
			await tab.evaluate(() => document.querySelector("open-face")!.setAttribute("face", "cactus"));
			await tab.waitForFunction(() => document.querySelector("open-face")!.getAttribute("loaded-face") === "cactus");
			// Moving a face in the page reconnects it and keeps its look.
			await tab.evaluate(() => { const box = document.createElement("div"); document.body.append(box); box.append(document.querySelector("open-face")!); });
			await tab.waitForTimeout(300);
			equal(await tab.evaluate(() => document.querySelector("open-face")!.getAttribute("loaded-face")), "cactus");
			equal(sockets, 2);
		} else {
			await tab.evaluate(() => document.querySelectorAll("open-face").forEach(el => el.setAttribute("face", "garden")));
			await tab.waitForFunction(() => document.querySelectorAll('open-face[loaded-face="garden"]').length === 3);
			deepEqual(local, ["/faces/index.json", "/faces/different-name.json"], "shared host manifest and custom mapping");
		}
		await tab.close();
	}
	served.length = 0;
	const same = await browser.newPage();
	await same.goto(`http://127.0.0.1:${ours.port}/same`);
	await same.waitForSelector('open-face[loaded-face="default"]', { state: "attached" });
	deepEqual(served, ["/faces/index.json", "/faces/missing.face.json", "/faces/community/missing.face.json"],
		"the same folder is searched once even when the requested face is absent");
	await same.close();

	// <agent-face> is the current name; it must behave like <open-face>, side by side.
	const both = await browser.newPage();
	await both.goto(`http://127.0.0.1:${ours.port}/both`);
	await both.waitForFunction(() => [...document.querySelectorAll("agent-face, open-face")].every(face => face.getAttribute("loaded-face") === "robot"));
	await both.evaluate(() => document.querySelector("agent-face")!.setAttribute("face", "frog"));
	await both.waitForFunction(() => document.querySelector("agent-face")!.getAttribute("loaded-face") === "frog");
	equal(await both.evaluate(() => document.querySelector("agent-face")!.shadowRoot?.querySelector("canvas") ? "drawn" : "empty"), "drawn");
	await both.close();
	console.log("Embedded faces prefer the module, preserve custom mappings and load each file once");
} finally {
	await browser.close();
	ours.stop(true);
	theirs.stop(true);
}
