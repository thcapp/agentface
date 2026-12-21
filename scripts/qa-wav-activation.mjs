// bun --no-env-file scripts/qa-wav-activation.mjs
// Real autoplay policy and user input, synthetic WAV and socket. No relay or devices.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const build = await Bun.build({
	entrypoints: [`${import.meta.dir}/../packages/element/src/index.ts`],
	target: "browser",
	minify: true,
});
assert(build.success, build.logs.join("\n"));
const bundle = await build.outputs[0].text();
const browser = await chromium.launch({
	args: ["--autoplay-policy=document-user-activation-required"],
});
const errors = [];

async function viewer(attrs = "", holdDone = false) {
	const page = await browser.newPage({
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
		serviceWorkers: "block",
	});
	page.on("pageerror", (err) => errors.push(err.message));
	await page.route("**/*", (route) => {
		if (route.request().url() === "http://127.0.0.1/")
			return route.fulfill({
				contentType: "text/html",
				body: `<!doctype html>
   <meta name="viewport" content="width=device-width,initial-scale=1">
   <agent-face id="face" style="width:320px;height:320px" tabindex="0" server="ws://127.0.0.1/ws/viewer" audio-enabled ${attrs}></agent-face>
   <script type="module" src="/element.js"></script>`,
			});
		if (route.request().url() === "http://127.0.0.1/element.js")
			return route.fulfill({ contentType: "text/javascript", body: bundle });
		errors.push("unexpected request");
		return route.abort();
	});
	await page.routeWebSocket("**/*", () => errors.push("unexpected socket"));
	await page.addInitScript((holdDone) => {
		// Automation evaluations and Playwright socket sends can grant user activation.
		// Inject locally on open, then only observe via CDP with userGesture:false.
		const stats = { starts: [], ended: 0, peak: 0, resumes: 0 };
		window.stats = stats;
		const resume = AudioContext.prototype.resume;
		AudioContext.prototype.resume = function () {
			stats.resumes++;
			return resume.call(this);
		};
		document.addEventListener("face-audio-ended", () => stats.ended++);
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			stats.starts.push(Math.round(this.buffer.duration * 1000));
			return start.apply(this, args);
		};
		const measure = () => {
			stats.peak = Math.max(stats.peak, window.face?.amplitude || 0);
			requestAnimationFrame(measure);
		};
		requestAnimationFrame(measure);
		window.WebSocket = class {
			static OPEN = 1;
			static CONNECTING = 0;
			readyState = 0;
			constructor() {
				window.peer = this;
				setTimeout(() => {
					this.readyState = 1;
					this.onopen();
					this.line(1, 400, holdDone);
				}, 10);
			}
			send() {}
			close() {
				this.readyState = 3;
			}
			push(msg) {
				this.onmessage({ data: JSON.stringify(msg) });
			}
			line(seq, ms, more = false) {
				this.push({ type: "audio-seq", seq, expectAudio: !!ms });
				this.push({ type: "state", state: ms ? "speaking" : "listening" });
				if (!ms) return;
				const bytes = new Uint8Array(44 + 16 * ms);
				const view = new DataView(bytes.buffer);
				bytes.set(new TextEncoder().encode("RIFF    WAVEfmt "));
				bytes.set(new TextEncoder().encode("data"), 36);
				for (const [offset, n] of [
					[4, bytes.length - 8],
					[16, 16],
					[24, 8000],
					[28, 16000],
					[40, bytes.length - 44],
				])
					view.setUint32(offset, n, true);
				for (const [offset, n] of [
					[20, 1],
					[22, 1],
					[32, 2],
					[34, 16],
				])
					view.setUint16(offset, n, true);
				for (let i = 44; i < bytes.length; i += 2) view.setInt16(i, 8000 * Math.sin(i / 6), true);
				this.push({ type: "audio", seq, data: btoa(String.fromCharCode(...bytes)) });
				if (!more) this.push({ type: "audio-done", seq });
			}
		};
	}, holdDone);
	const cdp = await page.context().newCDPSession(page);
	const read = async (expression) => {
		const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", {
			expression,
			userGesture: false,
			returnByValue: true,
		});
		assert(!exceptionDetails, exceptionDetails?.exception?.description);
		return result.value;
	};
	await page.goto("http://127.0.0.1/");
	await page.waitForTimeout(190);
	assert.equal(await read("navigator.userActivation.hasBeenActive"), false);
	assert.equal(await read("face.connected"), true);
	assert.deepEqual(await read("stats.starts"), []);
	const gestures = async () => {
		const { result } = await cdp.send("Runtime.evaluate", {
			expression: "document.querySelector('agent-face')",
			userGesture: false,
		});
		if (!result.objectId) return [];
		const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
			objectId: result.objectId,
		});
		return listeners
			.map((l) => l.type)
			.filter((t) => t === "click" || t === "keydown")
			.sort();
	};
	return { page, read, gestures, tap: () => page.touchscreen.tap(130, 130) };
}

try {
	const { page, read, tap, gestures } = await viewer();
	const attempts = await read("stats.resumes");
	await read("face.click()");
	assert.equal(await read("stats.resumes"), attempts);
	await tap();
	await page.waitForTimeout(640);
	const result = await read("stats");
	assert.deepEqual(result.starts, [400], "the first tap should play the blocked line");
	assert.equal(result.ended, 1);
	assert(result.peak > 0.1);
	assert.deepEqual(await gestures(), []);
	await page.close();
	console.log("PASS: first tap starts the early WAV once");

	for (const [name, interrupt] of [
		["mute", "face.setAttribute('volume','0')"],
		["opt out", "face.removeAttribute('audio-enabled')"],
		["disconnect", "peer.onclose()"],
		["supersede", "peer.line(2,0)"],
		["settled pose", "peer.push({type:'state',state:'idle'})"],
		["expire", null],
	]) {
		const v = await viewer("", name === "expire");
		assert.deepEqual(await v.gestures(), ["click", "keydown"]);
		if (interrupt) await v.read(interrupt);
		else {
			await v.page.waitForTimeout(750);
			await v.read("peer.line(1,300)");
			await v.page.waitForTimeout(850);
		}
		assert.deepEqual(await v.gestures(), [], name);
		// An untouched viewer never hears the line, but its mouth still says it.
		if (!interrupt) assert((await v.read("stats.peak")) > 0.1, "a line nobody unlocked should still animate");
		await v.read("face.setAttribute('audio-enabled','');face.setAttribute('volume','1')");
		await v.tap();
		await v.page.waitForTimeout(130);
		assert.deepEqual(await v.read("stats.starts"), [], name);
		assert.equal(await v.read("stats.ended"), 0, name);
		if (name !== "disconnect") {
			await v.read("peer.line(3,200)");
			await v.page.waitForTimeout(410);
			assert.deepEqual(await v.read("stats.starts"), [200], name);
		}
		await v.page.close();
		console.log("PASS: no stale WAV after", name);
	}
	const keys = await viewer();
	await keys.read("peer.line(2,250)");
	const before = await keys.read("stats.resumes");
	await keys.page.touchscreen.tap(350, 500);
	assert.equal(await keys.read("stats.resumes"), before);
	assert.deepEqual(await keys.read("stats.starts"), []);
	await keys.read("face.focus()");
	await keys.page.keyboard.press("Enter");
	assert.equal(await keys.read("stats.resumes"), before + 1);
	await keys.page.waitForTimeout(450);
	assert.deepEqual(await keys.read("stats.starts"), [250]);
	assert.equal(await keys.read("stats.ended"), 1);
	assert.deepEqual(await keys.gestures(), []);
	await keys.page.close();
	console.log("PASS: keyboard activates only the replacement");

	const muted = await viewer('volume="0"');
	assert.deepEqual(await muted.gestures(), []);
	await muted.page.waitForTimeout(460);
	const quiet = await muted.read("stats");
	assert.equal(quiet.resumes, 0);
	assert(quiet.peak > 0.1, "a blocked muted WAV should still animate");
	assert.equal(quiet.ended, 1);
	await muted.read("face.setAttribute('volume','1')");
	await muted.tap();
	await muted.page.waitForTimeout(100);
	assert.deepEqual(await muted.read("stats.starts"), []);
	await muted.page.close();
	console.log("PASS: silent WAV drives the jaw without a gesture or stale output");
	assert.deepEqual(errors, []);
} finally {
	await browser.close();
}
