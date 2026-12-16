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
let sockets = 0;
const cors = { "Access-Control-Allow-Origin": "*" };
const ours = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	async fetch(request, server) {
		const { pathname } = new URL(request.url);
		if (pathname === "/ws/viewer") { server.upgrade(request); return; }
		if (pathname === "/open-face.js") return new Response(script, { headers: { ...cors, "Content-Type": "text/javascript" } });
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
		const body = faces[new URL(request.url).pathname as keyof typeof faces];
		return body ? page(body) : new Response("", { status: 404 });
	},
});
const browser = await chromium.launch();
try {
	for (const path of Object.keys(faces)) {
		served.length = 0;
		const tab = await browser.newPage();
		await tab.goto(`http://127.0.0.1:${theirs.port}${path}`);
		await tab.waitForFunction(() => [...document.querySelectorAll("open-face")].every(face => face.getAttribute("loaded-face") === "orbit"));
		await tab.waitForTimeout(300);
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
		}
		await tab.close();
	}
	console.log("Embedded faces load each file once");
} finally {
	await browser.close();
	ours.stop(true);
	theirs.stop(true);
}
