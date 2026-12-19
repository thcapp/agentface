// Embeds faces on a page from a different origin, as another website would, and
// checks that each file is downloaded once and each face opens one connection.
import { deepEqual, equal, ok } from "node:assert/strict";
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
		// One face trusts the other site's frame; one trusts nobody. A third origin also posts.
		if (pathname === "/inputs") return page(`<open-face id="open" face="classic" message-origin="http://127.0.0.1:${theirs.port}"></open-face>
			<open-face id="closed" face="classic"></open-face>
			<iframe src="http://127.0.0.1:${theirs.port}/sender?state=alert"></iframe>
			<iframe src="http://localhost:${theirs.port}/sender?state=sleeping"></iframe>`);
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
		if (pathname === "/sender") {
			const state = new URL(request.url).searchParams.get("state");
			return new Response(`<!doctype html><script>
				let sent = 0;
				const timer = setInterval(() => {
					parent.postMessage({ type: "face-state", state: ${JSON.stringify(state)}, text: "Posted by ${"$"}{location.origin}" }, "*");
					if (++sent === 15) clearInterval(timer);
				}, 100);
			</script>`, { headers: { "Content-Type": "text/html" } });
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
		deepEqual(names, Array(names.length).fill("Orbit"), "the module's Orbit, not the page's Face");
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

	const inputs = await browser.newPage();
	await inputs.goto(`http://127.0.0.1:${ours.port}/inputs`);
	await inputs.waitForFunction(() => document.querySelectorAll('open-face[loaded-face="classic"]').length === 2);
	const state = (id: string) => inputs.evaluate(id => (document.getElementById(id) as HTMLElement & { state: string }).state, id);
	await inputs.waitForFunction(() => (document.getElementById("open") as HTMLElement & { state: string }).state === "alert");
	await inputs.waitForTimeout(1800);
	equal(await state("open"), "alert", "only the listed origin may drive a face");
	equal(await state("closed"), "idle", "a face that lists no origin ignores every frame");
	equal(await inputs.evaluate(() => document.getElementById("closed")!.shadowRoot!.querySelector(".text-overlay")!.textContent), "", "an untrusted frame cannot caption the face");

	// A malformed amplitude must not stop the next valid one, a face swap or a reset.
	type Live = HTMLElement & { amplitude: number; renderer: { current: Record<string, number>; setState(u: object): void } };
	const mouth = () => inputs.evaluate(() => {
		const { amplitude, mouthOpen } = (document.getElementById("closed") as Live).renderer.current;
		return { amplitude, mouthOpen };
	});
	await inputs.evaluate(() => {
		const face = document.getElementById("closed") as Live;
		face.setAttribute("state", "speaking");
		face.setAttribute("amplitude", "loud");
		face.amplitude = Number.NaN;
	});
	await inputs.waitForTimeout(200);
	await inputs.evaluate(() => document.getElementById("closed")!.setAttribute("amplitude", "0.8"));
	await inputs.waitForTimeout(800);
	let now = await mouth();
	ok(Math.abs(now.amplitude - 0.8) < 0.1 && now.mouthOpen > 0.2, "valid speech after bad input moves the mouth: " + JSON.stringify(now));
	await inputs.evaluate(() => document.getElementById("closed")!.setAttribute("face", "robot"));
	await inputs.waitForSelector('#closed[loaded-face="robot"]', { state: "attached" });
	await inputs.waitForTimeout(300);
	now = await mouth();
	ok(Number.isFinite(now.amplitude) && Number.isFinite(now.mouthOpen), "a face swap keeps finite values");
	await inputs.evaluate(() => (document.getElementById("closed") as Live).renderer.setState({ type: "reset" }));
	await inputs.waitForTimeout(800);
	now = await mouth();
	ok(now.amplitude < 0.05 && Number.isFinite(now.mouthOpen), "reset closes the mouth: " + JSON.stringify(now));
	await inputs.close();
	console.log("Untrusted frames cannot drive a face, and malformed input never sticks");
} finally {
	await browser.close();
	ours.stop(true);
	theirs.stop(true);
}
