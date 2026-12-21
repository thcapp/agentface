// Exercise the built browser element and the real viewer pages, without a live account.
// Block all network traffic: Cloudflare records and the viewer socket are local fixtures.
import { deepEqual, equal, ok } from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit, type Page, type WebSocketRoute } from "playwright";
import { fakeCloudflare } from "../packages/server-edge/test/fake-cloudflare.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const [engine = "chromium", executablePath] = process.argv.slice(2);
const browserType = { chromium, firefox, webkit }[engine];
if (!browserType) throw new Error("Expected chromium, firefox or webkit");
const build = await Bun.build({ entrypoints: [root + "packages/element/src/index.ts"], target: "browser", minify: true });
if (!build.success) throw new Error(build.logs.map(String).join("\n"));
const script = await build.outputs[0].text();
const local = "http://127.0.0.1:9999/";
const live = "https://live.agentface.app/";
const old = "https://oface.io/";
const cloud = fakeCloudflare({
	"gallery:guest": { pack: await Bun.file(root + "faces/community/red-panda.face.json").json() },
});
// Claimed faces live in their rooms; viewers never read them from KV.
cloud.seedFace({ username: "milo", face: "classic" });
cloud.seedFace({ username: "missing", face: "gallery:missing" });
cloud.seedFace({ username: "guest", face: "gallery:guest" });

// Inspect the composited page, not just the canvas: CSS can make a clear face opaque.
async function pixels(page: Page) {
	// Firefox cannot omit the page background. Use a known matte on a clear root instead.
	const matte = engine === "firefox" && await page.evaluate(() =>
		getComputedStyle(document.documentElement).backgroundColor === "rgba(0, 0, 0, 0)");
	const style = matte && await page.addStyleTag({ content: "html { background: rgb(177, 8, 33) !important }" });
	const png = await page.screenshot({ omitBackground: engine !== "firefox" });
	if (style) await style.evaluate(el => el.remove());
	return page.evaluate(async ({ encoded, matte }) => {
		const image = new Image();
		image.src = "data:image/png;base64," + encoded;
		await image.decode();
		const canvas = document.createElement("canvas");
		const w = canvas.width = image.width;
		const h = canvas.height = image.height;
		const ctx = canvas.getContext("2d")!;
		ctx.drawImage(image, 0, 0);
		const data = ctx.getImageData(0, 0, w, h).data;
		let painted = 0;
		let border = 0;
		for (let i = 0; i < w * h; i++) {
			if (!data[4 * i + 3]) continue;
			if (matte && data[4 * i] === 177 && data[4 * i + 1] === 8 && data[4 * i + 2] === 33) continue;
			painted++;
			if (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1) border++;
		}
		return { corner: Array.from(data.slice(0, 4)), coverage: painted / (w * h), border };
	}, { encoded: png.toString("base64"), matte });
}

async function checkClear(page: Page) {
	const { border, coverage } = await pixels(page);
	equal(border, 0, page.url() + " must have a clear border");
	ok(coverage > 0.005 && coverage < 0.95, "expected a visible character, got coverage " + coverage);
}

// A half-second WAV. Check the actual output samples as well as the face's live amplitude.
function tone() {
	const rate = 16000;
	const wav = Buffer.alloc(44 + rate);
	wav.write("RIFF");
	wav.writeUInt32LE(wav.length - 8, 4);
	wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(rate, 24);
	wav.writeUInt32LE(rate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36);
	wav.writeUInt32LE(wav.length - 44, 40);
	for (let i = 0; i < rate / 2; i++) wav.writeInt16LE(Math.round(8000 * Math.sin(i * 2 * Math.PI * 330 / rate)), 44 + i * 2);
	return wav.toString("base64");
}

type Face = HTMLElement & {
	connected: boolean; amplitude: number; state: string;
	renderer: { geom: { bodyEnabled: boolean; bodyShape: string } };
};
async function checkVoice(page: Page, socket: WebSocketRoute, audible: boolean) {
	await page.evaluate(() => {
		const face = document.querySelector("agent-face") as Face;
		// Meter immediately before the speakers, even if the gain and analyser change order.
		const connect = AudioNode.prototype.connect;
		let meter: AnalyserNode;
		AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
			if (to === this.context.destination) {
				meter = this.context.createAnalyser();
				connect.call(this, meter);
			}
			return connect.call(this, to);
		} as typeof connect;
		const samples = new Float32Array(256);
		let mouth = 0;
		let output = 0;
		const measure = () => {
			mouth = Math.max(mouth, face.amplitude);
			if (meter) {
				meter.getFloatTimeDomainData(samples);
				for (const sample of samples) output = Math.max(output, Math.abs(sample));
			}
			if (!face.dataset.peaks) requestAnimationFrame(measure);
		};
		requestAnimationFrame(measure);
		face.addEventListener("face-audio-ended", () => {
			face.dataset.peaks = JSON.stringify({ mouth, output, measured: !!meter });
		}, { once: true });
	});
	socket.send(JSON.stringify({ type: "state", state: "speaking" }));
	socket.send(JSON.stringify({ type: "audio-seq", seq: 1 }));
	socket.send(JSON.stringify({ type: "audio", seq: 1, data: tone() }));
	socket.send(JSON.stringify({ type: "audio-done", seq: 1 }));
	const peaks = await page.locator("agent-face[data-peaks]").getAttribute("data-peaks");
	const { mouth, output, measured } = JSON.parse(peaks!);
	ok(measured && mouth > 0.1, "audio must still drive the mouth");
	if (audible) ok(output > 0.05, "audio=1 should be audible");
	else equal(output, 0, "silent source must have zero output");
	console.log("PASS", page.url(), "mouth", mouth.toFixed(2), "output", output.toFixed(2));
}

// A face that keeps its voice private sends a loudness track. The mouth follows it in silence.
async function checkLevels(page: Page, socket: WebSocketRoute) {
	await page.evaluate(() => {
		const face = document.querySelector("agent-face") as Face;
		delete face.dataset.levels;
		const seen: number[] = [];
		const measure = () => {
			seen.push(face.amplitude);
			if (!face.dataset.levels) requestAnimationFrame(measure);
		};
		requestAnimationFrame(measure);
		face.addEventListener("face-audio-ended", () => {
			face.dataset.levels = JSON.stringify({ peak: Math.max(...seen), last: face.amplitude });
		}, { once: true });
	});
	socket.send(JSON.stringify({ type: "state", state: "speaking" }));
	socket.send(JSON.stringify({ type: "audio-seq", seq: 7 }));
	socket.send(JSON.stringify({ type: "audio-level", seq: 7, frameMs: 50, levels: [0, 0.6, 0.8, 0.6, 0.3, 0.7, 0.5, 0] }));
	socket.send(JSON.stringify({ type: "audio-done", seq: 7 }));
	const { peak, last } = JSON.parse((await page.locator("agent-face[data-levels]").getAttribute("data-levels")) ?? "{}");
	ok(peak > 0.3, "a loudness track must move the mouth, got " + peak);
	equal(last, 0, "the mouth closes when the track ends");
	console.log("PASS", page.url(), "loudness track mouth", peak.toFixed(2));
}

const browser = await browserType.launch({ executablePath });
try {
	const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
	page.setDefaultTimeout(8000);
	const errors: string[] = [];
	const sockets: WebSocketRoute[] = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.addInitScript(() => {
		const warn = console.warn;
		console.warn = (...args) => {
			if (String(args[1]).includes("could not be loaded")) document.documentElement.dataset.warned = "yes";
			warn(...args);
		};
	});
	await page.routeWebSocket("**/*", socket => {
		sockets.push(socket);
		socket.send(JSON.stringify({ type: "state", state: "idle", text: "On the air", textDuration: 30000 }));
	});
	await page.route("**/*", async route => {
		const url = new URL(route.request().url());
		const path = url.pathname;
		if (path === "/agent-face.js") return route.fulfill({ contentType: "text/javascript", body: script });
		if (/^\/faces\/[\w./-]+\.json$/.test(path)) return route.fulfill({ path: root + path.slice(1) });
		if (url.origin + path === local) return route.fulfill({ path: root + "packages/server/public/index.html" });
		if (route.request().isNavigationRequest() && [live, old].includes(url.origin + "/")) {
			const res = await cloud.call("GET", path + url.search, { host: url.host });
			return route.fulfill({ status: res.status, contentType: "text/html", body: res.body });
		}
		return route.abort();
	});
	async function visit(url: string, captions = false) {
		const before = sockets.length;
		await page.goto(url);
		const face = page.locator("agent-face");
		await page.waitForFunction(() => document.querySelector<Face>("agent-face")?.connected);
		await face.waitFor({ state: "visible" });
		const text = face.locator(".text-overlay.visible");
		await text.waitFor({ state: "attached" });
		equal(await text.isVisible(), captions, "captions: " + url);
		equal(sockets.length, before + 1, "one connection per viewer");
		return sockets[before];
	}

	const expectBody = async (value: string | null) => {
		await page.waitForFunction(expected => {
			const geom = document.querySelector<Face>("agent-face")?.renderer?.geom;
			return geom && (geom.bodyEnabled ? geom.bodyShape : null) === expected;
		}, value);
		await checkClear(page);
	};
	const first = await visit(live + "milo");
	equal(first.url(), "wss://live.agentface.app/milo/ws/viewer");
	await checkVoice(page, first, false);
	for (const [width, height] of [[800, 600], [1920, 1080], [375, 700], [480, 480]]) {
		await page.setViewportSize({ width, height });
		await page.waitForFunction(w => document.querySelector("agent-face")?.shadowRoot?.querySelector("canvas")?.width === w, width);
		await checkClear(page);
	}
	// Interrupt a live line without audio-done, while more audio is queued.
	first.send(JSON.stringify({ type: "audio-seq", seq: 42 }));
	for (let i = 0; i < 4; i++) first.send(JSON.stringify({ type: "audio", seq: 42, data: tone() }));
	await page.waitForFunction(() => (document.querySelector("agent-face") as Face).amplitude > 0.1);
	await first.close({ code: 1001 });
	await page.waitForFunction(() => document.querySelector<Face>("agent-face")?.state === "sleeping");
	await checkClear(page);
	equal(await page.locator("agent-face").evaluate(el => (el as Face).amplitude), 0);
	equal(await page.locator(".text-overlay.visible").count(), 0);
	await page.waitForFunction(() => document.querySelector<Face>("agent-face")?.state === "idle");
	equal(sockets.length, 2, "one retry after a dropped connection");
	equal(sockets[1].url(), first.url());
	await checkClear(page);
	sockets[1].send(JSON.stringify({ type: "audio", seq: 1, data: tone() }));
	await page.waitForFunction(() => (document.querySelector("agent-face") as Face).amplitude > 0.1);
	console.log("PASS transparent Face, four viewports, disconnect and reconnect");

	const voiced = await visit(live + "milo?audio=1&captions=1&bg=face", true);
	await checkVoice(page, voiced, true);
	equal((await pixels(page)).coverage, 1);
	const silent = await visit(live + "milo?bg=chroma&audio=0&tts=1");
	deepEqual((await pixels(page)).corner, [0, 255, 0, 255]);
	await checkLevels(page, silent);
	const face = page.locator("agent-face");
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), "0");
	await visit(live + "milo?bg=unknown&tts=false&audio=maybe&captions=false");
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), "0");
	await checkClear(page);
	await visit(live + "milo?tts=1&tts-voice=en-US&tts-rate=1.2&tts-pitch=0.9");
	for (const [key, value] of Object.entries({ tts: "", "tts-voice": "en-US", "tts-rate": "1.2", "tts-pitch": "0.9", volume: null })) {
		equal(await face.getAttribute(key), value);
	}
	await visit(live + "guest?bg=transparent");
	equal(await page.locator("#face-pack-data").count(), 1);
	await checkClear(page);
	const gallery = await visit(`${live}guest?body=match`);
	await expectBody("cub");
	equal(gallery.url(), "wss://live.agentface.app/guest/ws/viewer");
	equal(await face.getAttribute("volume"), "0");
	const pinned = await visit(`${live}milo?body=hoodie`);
	await expectBody("hoodie");
	pinned.send(JSON.stringify({ type: "appearance", pack: "robot" }));
	await page.locator('agent-face[loaded-face="robot"]').waitFor();
	await expectBody("hoodie");
	await visit(`${live}milo?body=not-a-cut`);
	await page.locator('agent-face[loaded-face="classic"]').waitFor();
	await expectBody(null);
	console.log("PASS display-only matched and fixed bodies, inline packs and unknown body fallback");

	const missing = await visit(live + "missing");
	equal(await page.locator("#face-notice").count(), 0);
	equal(await page.locator("html").getAttribute("data-warned"), "yes");
	await page.evaluate(() => {
		const face = document.querySelector("agent-face") as Face;
		const ctx = face.shadowRoot!.querySelector("canvas")!.getContext("2d")!;
		let frames = 0;
		let alpha = 0;
		const sample = () => {
			if (face.state === "alert") {
				alpha = Math.max(alpha, ctx.getImageData(0, 0, 1, 1).data[3]);
				if (++frames === 8) { face.dataset.alpha = String(alpha); return; }
			}
			requestAnimationFrame(sample);
		};
		sample();
	});
	missing.send(JSON.stringify({ type: "state", state: "alert" }));
	equal(await page.locator("[data-alpha]").getAttribute("data-alpha"), "0", "alert must not tint the whole stream");
	console.log("PASS backgrounds, speech options, captions, inline appearance, load failure, alert");
	await visit(old + "missing?tts=off", true);
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), null);
	equal((await pixels(page)).coverage, 1);
	ok(await page.locator("#face-notice").isVisible());
	const muted = await visit(`${old}milo?audio=0&tts=1&captions=off`);
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), "0");
	await checkVoice(page, muted, false);
	await visit(`${old}milo?audio=false&captions=1&tts=on`, true);
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), "0");
	await visit(`${old}milo?captions=NO&tts=1`);
	equal(await face.getAttribute("tts"), "");
	equal(await face.getAttribute("volume"), null);
	await visit(local, true);
	equal((await pixels(page)).coverage, 1);
	await page.evaluate(() => {
		localStorage.setItem("of:style", "gradient");
		localStorage.setItem("of:tts", "true");
	});
	await visit(local + "?face=classic&bg=transparent&audio=0&captions=0");
	await checkClear(page);
	equal(await face.getAttribute("tts"), null);
	equal(await face.getAttribute("volume"), "0");
	await visit(local, true);
	equal(await face.getAttribute("style-variant"), "gradient");
	equal(await face.getAttribute("tts"), "");
	equal(await face.getAttribute("volume"), null);
	await visit(local + "?bg=chroma", true);
	deepEqual((await pixels(page)).corner, [0, 255, 0, 255]);
	deepEqual(errors, []);
	console.log("PASS legacy viewer and local browser source");
} finally {
	await browser.close();
}
