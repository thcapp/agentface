// bun scripts/qa-heartbeat.ts: real viewer and controlled time, no network or relay needed.
import { deepEqual, equal, ok } from "node:assert/strict";
import { chromium, type WebSocketRoute } from "playwright";
import { fakeRoom } from "../packages/server-edge/test/fake-cloudflare.js";

const built = await Bun.build({
	entrypoints: [new URL("../packages/element/src/index.ts", import.meta.url).pathname],
	target: "browser",
});
const script = await built.outputs[0].text();
const browser = await chromium.launch();
const local = "ws://127.0.0.1:9999/ws/viewer";
const hosted = "wss://live.agentface.app/fixture/ws/viewer";
const heartbeat = fakeRoom({}).autoResponse;
ok(heartbeat);
const { request: ping, response: pong } = heartbeat;
equal(ping, '{"type":"ping"}');
equal(pong, '{"type":"pong"}');
type Face = HTMLElement & { connected: boolean; amplitude: number; state: string };

async function fixture(url: string) {
	const page = await browser.newPage({ serviceWorkers: "block" });
	page.setDefaultTimeout(3000);
	const sockets: WebSocketRoute[] = [];
	const live = new Set<WebSocketRoute>();
	const sent: string[] = [];
	await page.routeWebSocket("**/*", peer => {
		sockets.push(peer);
		live.add(peer);
		peer.onClose(() => { live.delete(peer); });
		peer.onMessage(message => { sent.push(String(message)); });
		peer.send('{"type":"state","state":"listening"}');
	});
	await page.route("**/*", route => route.request().isNavigationRequest()
		? route.fulfill({ contentType: "text/html", body: '<open-face volume="0" audio-enabled></open-face><script type="module" src="/open-face.js"></script>' })
		: route.fulfill({ contentType: "text/javascript", body: script }));
	const start = Date.UTC(2026, 0, 1);
	await page.clock.install({ time: start });
	await page.clock.pauseAt(start + 1000);
	await page.goto("http://127.0.0.1/display");
	const face = page.locator("open-face");
	const source = (server: string) => face.evaluate((el, value) => el.setAttribute("server", value), server);
	const state = (expected: string) => page.waitForFunction(value =>
		document.querySelector<Face>("open-face")?.state === value, expected, { polling: 10 });
	const visible = (show: boolean) => page.evaluate(value => {
		Object.defineProperty(document, "hidden", { configurable: true, value: !value });
		document.dispatchEvent(new Event("visibilitychange"));
	}, show);
	await page.evaluate(() => {
		for (const type of ["face-connected", "face-disconnected"]) {
			document.addEventListener(type, () => document.body.append(type, " "));
		}
	});
	await source(url);
	await state("listening");
	return { page, face, source, state, visible, sockets, live, sent, tick: (ms: number) => page.clock.fastForward(ms) };
}

try {
	for (const url of [local, hosted]) {
		const { page, face, state, sockets, live, sent, tick } = await fixture(url);
		const [peer] = sockets;
		await tick(30_000);
		// A speech frame is not a pong. Simulate a lost audio-done on a muted display.
		peer.send(JSON.stringify({ type: "state", state: "speaking", text: "old", textDuration: 60_000 }));
		peer.send(JSON.stringify({ type: "audio-level", seq: 42, levels: Array(600).fill(0.6), frameMs: 50 }));
		await state("speaking");
		await tick(14_999);
		deepEqual(sent, [ping]);
		ok(await face.evaluate(el => (el as Face).amplitude > 0 && (el as Face).connected));
		await tick(1);
		deepEqual(await face.evaluate(el => {
			const f = el as Face;
			return [f.connected, f.state, f.amplitude, f.shadowRoot?.querySelector(".text-overlay")?.textContent];
		}), [false, "sleeping", 0, ""], "missing pong must retire the stale viewer and its speech");
		await tick(1500);
		await state("listening");
		deepEqual(sockets.map(peer => peer.url()), [url, url]);
		equal(live.size, 1);
		equal(await page.locator("body").textContent(), "face-connected face-disconnected face-connected ");
		sockets[1].send('{"type":"audio-level","seq":1,"levels":[0.7,0.7],"frameMs":50}');
		await tick(20);
		ok(await face.evaluate(el => (el as Face).amplitude > 0), "new sequence can start below the old one");
		await page.close();
	}
	console.log("PASS silent loss: local and hosted, speech cleanup, one reconnect");

	{
		const { page, sockets, live, sent, visible, tick, face } = await fixture(hosted);
		const [peer] = sockets;
		for (let i = 0; i < 4; i++) {
			await tick(30_000);
			peer.send(pong);
		}
		await tick(15_000);
		deepEqual(sent, Array(4).fill(ping), "one exact hibernation ping per interval");
		await visible(false);
		await visible(true);
		await visible(true);
		peer.send(pong);
		await tick(15_000);
		peer.send(pong);
		await tick(15_000);
		deepEqual(sent, Array(6).fill(ping), "one probe on return, one at the next interval");
		ok(await face.evaluate(el => (el as Face).connected));
		equal(sockets.length, 1);
		equal(live.size, 1);
		await page.close();
	}
	console.log("PASS pongs keep an idle viewer alive across visibility changes");

	{
		const { page, sockets, state, sent, visible, tick, live } = await fixture(local);
		await tick(30_000);
		await tick(14_000);
		await visible(false);
		await visible(true);
		await visible(false);
		// Advance wall time without running timers, as when a tab is frozen.
		await page.clock.setSystemTime(Date.UTC(2026, 0, 2));
		await visible(true);
		await state("sleeping");
		deepEqual(sent, [ping], "resuming cannot extend a missed deadline");
		await visible(true);
		await state("listening");
		await tick(2000);
		equal(sockets.length, 2, "immediate visibility retry supersedes backoff");
		equal(live.size, 1);
		await page.close();
	}
	console.log("PASS overdue probe after sleep, one retry");

	for (const pending of ["pong", "retry"]) {
		const { page, face, sockets, sent, tick, source, state, live } = await fixture(local);
		sockets[0].send('{"type":"state","state":"speaking","text":"old"}');
		await state("speaking");
		await tick(30_000);
		if (pending === "retry") await tick(15_000);
		await source(hosted);
		await state("listening");
		await tick(16_000);
		deepEqual(sockets.map(peer => peer.url()), [local, hosted]);
		equal(live.size, 1);
		equal(await face.locator(".text-overlay").textContent(), "");
		await tick(14_000);
		if (pending === "retry") await tick(15_000);
		await face.evaluate(el => el.remove());
		await tick(120_000);
		deepEqual(sent, [ping, ping], "no old heartbeat or detached viewer traffic");
		equal(sockets.length, 2, "no old or detached retries");
		equal(live.size, 0);
		await page.close();
	}
	console.log("PASS source replacement and teardown during both pong and retry waits");
} finally {
	await browser.close();
}
