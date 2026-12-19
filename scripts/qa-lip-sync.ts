// bun --no-env-file scripts/qa-lip-sync.ts
// Synthetic audio only. Build in memory, intercept every request and mock the relay socket.
import { strict as assert } from "node:assert";
import { chromium, type WebSocketRoute } from "playwright";
import type { OpenFaceElement } from "../packages/element/src/element.js";

const root = `${import.meta.dir}/../`;
const build = await Bun.build({ entrypoints: [`${root}packages/element/src/index.ts`], target: "browser", minify: true });
if (!build.success) throw new Error(build.logs.join("\n"));
const pack = await Bun.file(`${root}faces/community/classic.face.json`).json();
const browser = await chromium.launch();
try {
	const page = await browser.newPage();
	page.setDefaultTimeout(5000);
	const errors: string[] = [];
	let socket: WebSocketRoute | undefined;
	page.on("pageerror", error => errors.push(error.message));
	await page.route("**/*", route => {
		if (route.request().url() === "http://127.0.0.1/") {
			return route.fulfill({ contentType: "text/html", body: '<agent-face state="speaking" audio-enabled volume="0"></agent-face>' });
		}
		errors.push(route.request().url());
		return route.abort();
	});
	await page.routeWebSocket("**/*", peer => { socket = peer; });
	await page.goto("http://127.0.0.1/");
	await page.addScriptTag({ type: "module", content: await build.outputs[0].text() });
	const face = page.locator("agent-face");
	await page.evaluate(() => customElements.whenDefined("agent-face").then(() => true));
	const report = await face.evaluate(async (el, pack) => {
		const f = el as OpenFaceElement;
		f.loadFaceDefinition(pack);
		const wait = () => new Promise(resolve => requestAnimationFrame(resolve));
		async function until(test: () => boolean, why: string) {
			for (let i = 0; i < 120; i++) {
				await wait();
				if (test()) return;
			}
			throw new Error(why);
		}
		const ctx = new AudioContext();
		const state = () => ctx.state;
		await ctx.suspend();
		const oscillator = ctx.createOscillator();
		const input = ctx.createGain();
		input.gain.value = 0.16;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		const output = ctx.createAnalyser();
		oscillator.connect(input).connect(gain).connect(output).connect(ctx.destination);
		oscillator.start();
		const samples = new Float32Array(output.fftSize);
		function peak() {
			output.getFloatTimeDomainData(samples);
			return Math.max(...samples);
		}
		const stop = f.attachLipSync(input);
		await wait(); await wait();
		if (state() !== "suspended" || f.amplitude) throw new Error("implicit activation");
		await ctx.resume();
		await until(() => f.amplitude > 0.2, "missing muted lip motion");
		const muted = { mouth: f.amplitude, output: peak() };
		if (muted.output !== 0 || gain.gain.value !== 0) throw new Error("muted output changed");
		f.viseme = "closed";
		f.amplitude = 0.12;
		await wait(); await wait();
		if (f.viseme !== "closed" || f.amplitude !== 0.12) throw new Error("overrode explicit timing");
		f.viseme = null;
		await until(() => f.amplitude > 0.2, "never resumed after viseme");
		await ctx.suspend();
		await until(() => f.amplitude === 0, "suspended jaw stuck");
		await ctx.resume();
		await until(() => f.amplitude > 0.2, "never resumed");

		const bus = ctx.createMediaStreamDestination();
		input.connect(bus);
		const [track] = bus.stream.getAudioTracks();
		if (!track) throw new Error("Missing synthetic audio track");
		const detachStream = f.attachLipSync(bus.stream, ctx);
		stop(); // a stale handle cannot detach the replacement
		await until(() => f.amplitude > 0.2, "no MediaStream level");
		const stream = f.amplitude;
		detachStream();
		if (track.readyState !== "live" || f.amplitude || state() !== "running") throw new Error("took over caller resources");
		f.attachLipSync(bus.stream, ctx);
		await until(() => f.amplitude > 0.2, "stream reattach failed");
		track.stop();
		await until(() => f.amplitude === 0, "ended stream stuck");
		f.attachLipSync(input);
		await until(() => f.amplitude > 0.2, "node reattach failed");
		f.remove();
		document.body.append(f);
		await wait(); await wait();
		if (f.amplitude) throw new Error("attachment survived removal");
		const detach = f.attachLipSync(input);
		await until(() => f.amplitude > 0.2, "attachment after insertion failed");
		detach();
		gain.gain.value = 0.25;
		await until(() => peak() > 0.03, "existing audio route broken by detach");
		if (gain.gain.value !== 0.25 || f.amplitude) throw new Error("volume or jaw changed after detach");
		const after = peak();
		gain.gain.value = 0;
		f.attachLipSync(input);
		return { muted, stream, after };
	}, pack);
	assert.equal(socket, undefined, "local source opened a relay");
	console.log("PASS node, suspension, mute, viseme, replacement, stream, cleanup", report);

	// Only the test page opts into a relay. Verify takeover and release through actual messages.
	await face.evaluate(el => el.setAttribute("server", "ws://127.0.0.1/ws/viewer"));
	await page.waitForFunction(() => (document.querySelector("agent-face") as OpenFaceElement).connected);
	const send = (frame: object) => {
		if (!socket) throw new Error("Missing simulated viewer socket");
		socket.send(JSON.stringify(frame));
	};
	send({ type: "audio-seq", seq: 10, expectAudio: true });
	send({ type: "state", state: "speaking", amplitude: 0 });
	send({ type: "audio-level", seq: 10, levels: [0.9, 0.9, 0.9, 0.9], frameMs: 100 });
	send({ type: "audio-done", seq: 10 });
	await page.waitForFunction(() => (document.querySelector("agent-face") as OpenFaceElement).amplitude > 0.85);
	await page.waitForFunction(() => {
		const level = (document.querySelector("agent-face") as OpenFaceElement).amplitude;
		return level > 0.2 && level < 0.45;
	});
	console.log("PASS relay wins; local motion returns after the line drains");

	// The caller makes the one permanent media-to-Web-Audio association, never the face.
	const wav = Buffer.alloc(44 + 16000);
	wav.write("RIFF");
	wav.write("WAVEfmt ", 8);
	wav.write("data", 36);
	for (const [offset, value] of [[4, wav.length - 8], [16, 16], [24, 8000], [28, 16000], [40, 16000]] as const) {
		wav.writeUInt32LE(value, offset);
	}
	for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]] as const) wav.writeUInt16LE(value, offset);
	for (let i = 0; i < 8000; i++) wav.writeInt16LE(Math.round(Math.sin(i / 4) * 12000), 44 + i * 2);
	await page.evaluate(async url => {
		const f = document.createElement("open-face") as OpenFaceElement;
		document.body.append(f);
		f.state = "speaking";
		const player = new Audio(url);
		player.loop = true;
		player.volume = 0.6;
		let refused = false;
		try { f.attachLipSync(player as unknown as AudioNode); } catch { refused = true; }
		if (!refused || !player.paused) throw new Error("raw media was not left alone");
		const ctx = new AudioContext();
		const media = ctx.createMediaElementSource(player);
		const mute = ctx.createGain();
		mute.gain.value = 0;
		media.connect(mute).connect(ctx.destination);
		const detach = f.attachLipSync(media);
		if (!player.paused) throw new Error("implicit playback");
		await ctx.resume();
		await player.play();
		for (let i = 0; i < 120 && f.amplitude < 0.1; i++) await new Promise(resolve => requestAnimationFrame(resolve));
		if (f.amplitude < 0.1) throw new Error("no local HTML media lip motion");
		detach();
		if (player.paused || player.volume !== 0.6 || mute.gain.value || f.amplitude) throw new Error("changed caller playback");
		player.pause();
		f.remove();
		await ctx.close();
	}, `data:audio/wav;base64,${wav.toString("base64")}`);
	console.log("PASS caller-owned HTML media, no implicit playback");
	assert.deepEqual(errors, []);
} finally {
	await browser.close();
}
