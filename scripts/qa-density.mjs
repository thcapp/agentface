// bun scripts/qa-density.mjs [screenshot directory]
// Exercise real DPR changes without resizing a single CSS box or using the network.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const build = await Bun.build({ entrypoints: ["packages/element/src/index.ts"], target: "browser" });
assert(build.success, build.logs.map(String).join("\n"));
const browser = await chromium.launch();
try {
	const page = await browser.newPage({ viewport: { width: 740, height: 256 }, serviceWorkers: "block" });
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	await page.route("**/*", route => route.abort());
	await page.routeWebSocket("**/*", socket => socket.close());
	const cdp = await page.context().newCDPSession(page);
	const scale = (deviceScaleFactor, width = 740) => cdp.send("Emulation.setDeviceMetricsOverride", {
		width, height: 256, deviceScaleFactor, mobile: false,
	});
	await scale(1);
	await page.setContent(`<style>
		body { margin:24px; display:flex; gap:24px; align-items:center; background:#fff4df }
		agent-face, open-face { width:208px; height:200px }
		open-face { height:120px; background:repeating-conic-gradient(#ccc 0 25%,white 0 50%) 0 0/20px 20px }
	</style><agent-face></agent-face><agent-face shape="circle"></agent-face><open-face style-variant="minimal"></open-face>`);
	await page.evaluate(() => {
		const active = new Set();
		const timers = new Set();
		const interval = window.setInterval.bind(window);
		const clear = window.clearInterval.bind(window);
		window.setInterval = (...args) => {
			const id = interval(...args);
			timers.add(id);
			return id;
		};
		window.clearInterval = id => { timers.delete(id); clear(id); };
		const query = window.matchMedia.bind(window);
		window.matchMedia = media => {
			const q = query(media);
			if (!media.includes("resolution")) return q;
			const add = q.addEventListener.bind(q);
			const remove = q.removeEventListener.bind(q);
			q.addEventListener = (type, fn, ...rest) => { active.add(q); add(type, fn, ...rest); };
			q.removeEventListener = (type, fn, ...rest) => { active.delete(q); remove(type, fn, ...rest); };
			return q;
		};
		// Stop between animation frames: a cleared or deformed canvas cannot be rescued by the next tick.
		let now = 100;
		const frames = new Map();
		let next = 0;
		window.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
		window.cancelAnimationFrame = id => frames.delete(id);
		performance.now = () => now;
		window.advance = count => {
			while (count--) {
				now += 1000 / 60;
				const pending = [...frames.values()];
				frames.clear();
				for (const fn of pending) fn(now);
			}
		};
		window.faces = [...document.querySelectorAll("agent-face, open-face")];
		window.watchers = () => ({ queries: [...active].map(q => q.media), timers: timers.size });
	});
	await page.addScriptTag({ type: "module", content: await build.outputs[0].text() });
	await page.evaluate(async () => {
		await customElements.whenDefined("agent-face");
		window.advance(12);
		const [, shaped] = window.faces;
		shaped.setAttribute("shape", "spark");
		window.advance(15);
		window.read = () => window.faces.map(el => {
			const c = el.shadowRoot.querySelector("canvas");
			const ctx = c.getContext("2d");
			return {
				backing: [c.width, c.height], logical: [c.clientWidth, c.clientHeight],
				ratio: ctx.getTransform().a, css: c.style.cssText, clip: el.style.clipPath,
				corner: ctx.getImageData(0, 0, 1, 1).data[3],
				ink: ctx.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0),
			};
		});
		window.resets = 0;
		for (const face of window.faces) {
			new MutationObserver(records => { window.resets += records.length; })
				.observe(face.shadowRoot.querySelector("canvas"), { attributes: true, attributeFilter: ["width", "height"] });
		}
	});
	const baseline = await page.evaluate(() => window.read());
	assert.match(baseline[1].css, /transform: scale/);
	assert.deepEqual(baseline.map(row => row.logical), [[208, 200], [104, 104], [208, 120]]);
	async function verify(dpr, file) {
		const result = await page.evaluate(() => window.read());
		for (const [i, row] of result.entries()) {
			const { logical, css, clip } = baseline[i];
			assert.deepEqual(row.backing, logical.map(n => n * dpr), `backing at ${dpr}x, face ${i}`);
			assert.equal(row.ratio, dpr);
			assert.deepEqual(row.logical, logical);
			assert.equal(row.css, css);
			assert.equal(row.clip, clip);
			assert.equal(row.corner, i === 0 ? 255 : 0);
			assert(row.ink);
		}
		assert.deepEqual(await page.evaluate(() => window.watchers()), { queries: [`(resolution: ${dpr}dppx)`], timers: 1 });
		console.log(`${dpr}x`, result.map(row => row.backing.join("x")).join(" / "));
		if (output) {
			// Playwright's screenshot helper restores its initial device scale.
			const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
			await Bun.write(join(output, `${file}.png`), Buffer.from(data, "base64"));
		}
	}
	await verify(1, "start");
	// Some Chromium builds do not signal a scale-only emulation change at all.
	await scale(2);
	await page.waitForFunction(() => window.faces[0].shadowRoot.querySelector("canvas").width === 416,
		undefined, { polling: 30, timeout: 2200 });
	await verify(2, "dense");
	for (const [dpr, width] of [[3, 742], [1.25, 740], [1, 742]]) {
		await scale(dpr, width);
		await page.waitForFunction(expected => window.faces[0].shadowRoot.querySelector("canvas").width === expected,
			208 * dpr, { polling: 20, timeout: 1500 });
		await verify(dpr, `move-${dpr}`);
	}
	const writes = await page.evaluate(async () => {
		for (let i = 0; i < 5; i++) window.dispatchEvent(new Event("resize"));
		await Promise.resolve();
		return window.resets;
	});
	assert.equal(writes, 4 * 3 * 2);
	for (let cycle = 0; cycle < 2; cycle++) {
		assert.deepEqual(await page.evaluate(() => {
			for (const face of window.faces) face.remove();
			return window.watchers();
		}), { queries: [], timers: 0 });
		await scale(cycle ? 1 : 2);
		const reconnected = await page.evaluate(() => {
			document.body.append(...window.faces);
			window.advance(2);
			return { ...window.watchers(), widths: window.read().map(r => r.backing[0]) };
		});
		assert.equal(reconnected.queries.length, 1);
		assert.equal(reconnected.timers, 1);
		assert.deepEqual(reconnected.widths, cycle ? [208, 104, 208] : [416, 208, 416]);
	}
	// An ordinary ResizeObserver update after reconnect must replace the cached
	// destination geometry, including the shape's rounded fit and centering.
	await page.evaluate(() => {
		for (const face of window.faces) {
			face.style.width = "184px";
			face.style.height = "160px";
		}
	});
	await page.waitForFunction(() => window.faces[1].shadowRoot.querySelector("canvas").width === 83,
		undefined, { polling: 20, timeout: 1500 });
	await scale(2, 742);
	await page.waitForFunction(() => window.faces[1].shadowRoot.querySelector("canvas").width === 166,
		undefined, { polling: 20, timeout: 1500 });
	const final = await page.evaluate(() => window.read());
	assert.deepEqual(final.map(r => r.backing), [[368, 320], [166, 166], [368, 320]]);
	assert(final.every(row => row.ink && row.ratio === 2));
	assert.deepEqual(errors, []);
	console.log("PASS: backing, opacity, morph continuity, no duplicate resets or stale queries");
} finally {
	await browser.close();
}
