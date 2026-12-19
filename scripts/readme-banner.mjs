#!/usr/bin/env bun
// Film the animated README banner: one message, and every character acts on it.
// Uses the real <open-face> element on a fake clock, so each run draws the same frames.
// Run `bun run build:element` first. Encoding needs Python 3 with Pillow.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const root = join(import.meta.dir, "..");
const FPS = 16;
const HOLD = 1.8; // seconds per message
const CAST = ["robot", "lobster", "frog", "toadstool", "orbit"];
const MESSAGES = [
	{ state: "idle", emotion: "happy" },
	{ state: "thinking", emotion: "neutral" },
	{ state: "speaking", emotion: "happy" },
	{ state: "puzzled", emotion: "confused" },
	{ state: "reacting", emotion: "surprised" },
	{ state: "sleeping", emotion: "neutral" },
];

const html = `<!doctype html><style>
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 440px; background: transparent; }
main { height: 100%; display: flex; gap: 44px; padding: 28px; border-radius: 28px; background: #10131c; color: #f3f3eb; font-family: "Space Grotesk", "DM Sans", sans-serif; overflow: hidden; }
open-face { display: block; overflow: hidden; border-radius: 24px; }
#lead { width: 384px; height: 384px; flex: none; }
section { flex: 1; display: flex; flex-direction: column; justify-content: space-between; min-width: 0; }
h1 { font-size: 68px; line-height: 1; letter-spacing: -2px; font-weight: 700; margin-top: 6px; }
p { font-size: 27px; color: #b4bac8; margin-top: 12px; }
code { display: block; font: 600 23px/1 "JetBrains Mono", "DejaVu Sans Mono", monospace; background: #1b2030; border-radius: 12px; padding: 18px 20px; color: #8891a5; white-space: pre; }
code b { color: #7fe3c4; } code i { color: #ffc46b; font-style: normal; }
#cast { display: flex; justify-content: space-between; }
#cast open-face { width: 126px; height: 126px; border-radius: 18px; }
</style><main><open-face id="lead" face="classic"></open-face><section>
<div><h1>Agentface</h1><p>Animated faces for AI agents</p></div>
<code>{ "state": "<b id="s"></b>", "emotion": "<i id="e"></i>" }</code>
<div id="cast">${CAST.map((id) => `<open-face face="${id}"></open-face>`).join("")}</div>
</section></main><script type="module" src="/open-face.js"></script>`;

const frames = await mkdtemp(join(tmpdir(), "agentface-banner-"));
const browser = await chromium.launch();
try {
	const page = await browser.newPage({ viewport: { width: 1200, height: 440 } });
	await page.addInitScript(() => {
		let seed = 7;
		Math.random = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 4294967296;
		};
	});
	await page.route("http://readme.test/**", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
		if (pathname === "/open-face.js") {
			return route.fulfill({
				contentType: "text/javascript",
				body: await readFile(join(root, "packages/element/dist/open-face.js"), "utf8"),
			});
		}
		if (pathname.startsWith("/faces/")) {
			return route.fulfill({ contentType: "application/json", body: await readFile(join(root, pathname), "utf8") });
		}
		return route.fulfill({ status: 404 });
	});
	await page.clock.install({ time: 0 });
	await page.goto("http://readme.test/");
	await page.waitForLoadState("networkidle");
	await page.evaluate(() => document.fonts.ready);
	await page.clock.pauseAt(1000);

	const perMessage = Math.round(FPS * HOLD);
	const total = perMessage * MESSAGES.length;
	const perform = (message, t) =>
		page.evaluate(({ message, t }) => {
			document.getElementById("s").textContent = message.state;
			document.getElementById("e").textContent = message.emotion;
			for (const face of document.querySelectorAll("open-face")) {
				face.setAttribute("state", message.state);
				face.setAttribute("emotion", message.emotion);
				face.amplitude = message.state === "speaking" ? Math.abs(Math.sin(t * 9) * Math.cos(t * 3.1)) * 0.9 : 0;
			}
		}, { message, t });

	// Settle in the final message first, so the last frame leads back into the first.
	await perform(MESSAGES.at(-1), 0);
	await page.clock.runFor(2000);
	for (let i = 0; i < total; i++) {
		await perform(MESSAGES[Math.floor(i / perMessage)], i / FPS);
		await page.clock.runFor(1000 / FPS);
		await page.screenshot({ path: join(frames, `${String(i).padStart(4, "0")}.png`), omitBackground: true });
	}
} finally {
	await browser.close();
}

await mkdir(join(root, ".github"), { recursive: true });
const encode = `
import sys, glob
from PIL import Image
frames = [Image.open(f).convert("RGBA") for f in sorted(glob.glob(sys.argv[1] + "/*.png"))]
frames[0].save(sys.argv[2] + "/banner.webp", save_all=True, append_images=frames[1:], duration=${1000 / FPS}, loop=0, lossless=True, quality=100, method=6)
frames[${Math.round(FPS * HOLD) - 1}].save(sys.argv[2] + "/banner.png", optimize=True)
`;
const done = Bun.spawnSync(["python3", "-c", encode, frames, join(root, ".github")], { stdio: ["ignore", "inherit", "inherit"] });
await rm(frames, { recursive: true });
if (done.exitCode) process.exit(done.exitCode);
console.log(".github/banner.webp and .github/banner.png");
