// bun --no-env-file scripts/qa-trace.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { buildElement } from "./build-element.ts";
import { BODY_SHAPES, HEAD_SHAPES, withBody } from "../packages/renderer/src/index.ts";

const packs = {};
const catalog = await Bun.file("faces/index.json").json();
for (const { id, file } of [...catalog.official, ...catalog.community]) {
	packs[id] = await Bun.file(`faces/${file}`).json();
}
const heads = HEAD_SHAPES.filter(shape => shape !== "fullscreen").map((shape, i) => {
	const pack = structuredClone(packs.default);
	pack.meta.name = shape;
	pack.geometry.head = { shape, width: 0.92, height: 0.93, verticalPosition: i % 3 ? 0.02 : -0.07, strokeWidth: 0.02 };
	if (i % 2) pack.palette.head = { fill: "#ffe390", stroke: "#243344" };
	return pack;
});
const bodies = BODY_SHAPES.map((cut, i) => withBody(i % 2 ? packs.classic : packs.owl, cut));
const browser = await chromium.launch();
try {
	const errors = [];
	const page = await browser.newPage({ offline: true });
	page.on("pageerror", e => errors.push(e.message));
	await page.route("**/*", route => route.abort());
	await page.evaluate(() => { window.requestAnimationFrame = () => 1; });
	await page.addScriptTag({ type: "module", content: await buildElement() });
	const report = await page.evaluate(async ({ packs, heads, bodies }) => {
		await customElements.whenDefined("agent-face");
		const el = document.createElement("agent-face");
		document.body.append(el);
		const r = el.renderer;
		const canvas = el.shadowRoot.querySelector("canvas");
		const ctx = canvas.getContext("2d");
		const check = (ok, msg) => { if (!ok) throw Error(msg); };
		const read = CanvasRenderingContext2D.prototype.getImageData;
		let reads = 0;
		CanvasRenderingContext2D.prototype.getImageData = function (...args) {
			reads++;
			check(this.canvas.width <= 384 && this.canvas.height <= 384, "unbounded trace read");
			return read.apply(this, args);
		};
		let now = 1000;
		performance.now = () => now;
		const trace = { style: "trace", ms: 560 };
		const load = (pack, opts) => el.loadFaceDefinition(pack, opts);
		const paint = () => { r.paint(0); return canvas.toDataURL(); };
		r.resize(160, 160);
		const { robot, axolotl, zen, classic, frog, toadstool } = packs;
		// A startup burst after a hidden resize must not freeze an empty bitmap.
		r.setVisible(false);
		r.resize(159, 159);
		r.setVisible(true);
		load(robot, trace);
		load(zen, trace);
		load(axolotl, trace);
		check(!r.change && !reads, "animated from an unpainted frame");
		r.resetFace();
		r.resize(160, 160);
		// The implicit live default counts too. It fills its display and cannot be traced.
		paint();
		load(robot, trace);
		check(r.change?.style === "blend", "implicit display did not animate");
		load(zen, { style: "cut" });
		check(!r.change && !reads, "cut kept an animation or sampled pixels");
		load(robot, trace);
		load(zen);
		check(!r.change, "omitted option did not cancel Trace");
		load(robot, { style: "blend", ms: 0 });
		check(!r.change, "zero duration did not cut");

		r.setStyle("minimal");
		let checks = 0;
		const swap = (a, b, expected) => {
			const label = `${a.meta.name} to ${b.meta.name}`;
			load(b);
			const end = paint();
			load(a);
			const start = paint();
			const before = reads;
			load(b, trace);
			check(r.change?.style === expected, `${label}: expected ${expected}`);
			check(start === paint(), `${label}: source changed`);
			for (const dt of [140, 140, 140]) {
				now += dt;
				r.paint(0);
				const pixels = read.call(ctx, 0, 0, canvas.width, canvas.height).data;
				check(!pixels[3] && !pixels.at(-1), `${label}: filled the overlay`);
				check(pixels.some((x, i) => i % 4 === 3 && x > 32), `${label}: disappeared`);
			}
			now += 140;
			check(end === paint() && !r.change, `${label}: destination changed`);
			check(reads - before === (expected === "trace" ? 2 : 0), `${label}: unexpected readback`);
			checks++;
		};
		for (const size of [64, 160, 512]) {
			r.resize(size, size);
			for (const [i, head] of heads.entries()) swap(head, heads[(i + 1) % heads.length], "trace");
			for (const pack of Object.values(packs)) {
				const shape = pack.geometry.head?.shape ?? pack.geometry.shape ?? "fullscreen";
				const mode = shape === "fullscreen" || pack.geometry.body?.enabled ? "blend" : "trace";
				swap(pack, pack === robot ? zen : robot, mode);
			}
			for (const [i, body] of bodies.entries()) swap(body, bodies[(i + 1) % bodies.length], "blend");
		}
		r.resize(160, 160);
		load(robot);
		load(zen, trace);
		now += 160;
		const inFlight = paint();
		load(structuredClone(zen), trace);
		check(r.change.trace && paint() === inFlight, "repeated selection restarted the swap");
		r.resize(0, 0);
		now += 100;
		r.paint(0);
		r.resize(160, 160);
		check(r.change.trace && paint() !== inFlight, "lost a temporarily collapsed layout");
		const corner = () => {
			r.paint(0);
			return read.call(ctx, 0, 0, 1, 1).data;
		};
		const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);
		for (const style of ["classic", "minimal"]) {
			r.setStyle(style);
			r.setDisconnected(true);
			load(robot);
			const before = corner();
			load(zen, trace);
			now += 1;
			check(near(before, corner()), "lost disconnected shade at trace start");
			now += 279;
			const shaded = corner();
			r.setDisconnected(false);
			const clear = corner();
			if (style === "classic") check(!near(shaded, clear), "ignored reconnect in mid-trace");
			else check(!shaded[3] && !clear[3], "disconnect filled a transparent overlay");
			r.setDisconnected(true);
			check(near(shaded, corner()), "shade changed after reconnect");
			now += 279;
			const after = corner();
			now += 1;
			check(near(after, corner()), "lost disconnected shade at trace end");
		}
		r.setDisconnected(false);
		r.setStyle("classic");
		load(robot);
		paint();
		load(zen, trace);
		now += 490;
		const prior = corner();
		r.setState({ color: "#ff0000" });
		check(near(prior, corner()), "late palette change flashed at zero elapsed time");
		r.paint(.016);
		check(!near(prior, corner()), "late palette change did not ease in");
		r.setState({ color: null });
		for (const cut of [4, 10, 16]) {
			load(robot);
			load(zen, trace);
			const forward = [corner()];
			for (let i = 1; i <= cut; i++) {
				now += 28;
				forward.push(corner());
			}
			load(robot, trace);
			for (let i = cut; i >= 0; i--) {
				check(near(corner(), forward[i]), "solid backdrop did not retrace the held pose");
				now += 28;
			}
		}
		for (const [a, b] of [[robot, axolotl], [zen, axolotl], [frog, toadstool]]) {
			for (const style of ["classic", "minimal"]) {
				r.setStyle(style);
				load(b);
				const end = paint();
				load(a);
				const start = paint();
				const before = reads;
				load(b, trace);
				check(r.change?.trace, "expected illustrated Trace");
				check(reads - before === 2, "expected one setup read per head");
				check(start === paint(), "source changed");
				now += 196;
				const closing = paint();
				// At 35% the shared expression is moving. No native lids or lips
				// should still be visible underneath it, even if they change color.
				const outgoing = r.change.geom;
				const saved = { ...outgoing };
				outgoing.mouthFillColor = outgoing.mouthStrokeColor = outgoing.eyeStrokeColor = "#00ff00";
				check(closing === paint(), "two feature layers visible");
				Object.assign(outgoing, saved);
				now += 84;
				paint();
				const data = read.call(ctx, 0, 0, 160, 160).data;
				check(data[(80 * 160 + 80) * 4 + 3] === 255, "empty center");
				check(data[3] === (style === "minimal" ? 0 : 255), "wrong backdrop");
				now += 280;
				check(end === paint() && !r.change, "destination changed");
				check(reads - before === 2, "recurring readback");
			}
		}

		load(axolotl);
		const original = paint();
		load(zen, trace);
		const setup = reads;
		for (const [w, h] of [[287, 161], [161, 287], [401, 101], [64, 36], [160, 160]]) {
			now += 40;
			r.resize(w, h);
			check(r.change.trace && canvas.width === w && canvas.height === h, "lost layout");
		}
		const frame = paint();
		load(structuredClone(axolotl), trace);
		check(r.change.trace && frame === paint(), "restore did not retrace the displayed pose");
		now += 200;
		check(original === paint() && !r.change && reads === setup, "restore did not settle");

		// Retain both original outlines through repeated turns, including on a
		// fractional backing scale. No stretching or reading back a new contour.
		const dpr = devicePixelRatio;
		for (const scale of [1.25, 2]) {
			Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: scale });
			r.setStyle("minimal");
			r.resize(401, 161);
			load(robot);
			paint();
			load(axolotl, trace);
			const sampled = reads;
			now += 290;
			for (const [pack, w, h] of [[robot, 161, 401], [axolotl, 401, 161]]) {
				const shown = paint();
				load(pack, trace);
				check(r.change.trace && paint() === shown && sampled === reads, "jumped on repeated reversal");
				r.resize(w, h);
				check(r.change.trace && !corner()[3], "rotation lost the contour or overlay");
				now += 84;
			}
			now += 560;
			const landed = paint();
			load(axolotl);
			check(!r.change && landed === paint(), "second reversal ended at the wrong pose");
		}
		Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
		r.resize(160, 160);
		load(zen, trace);
		now += 280;
		// Advance the real acting clock while holding the outline at midpoint.
		const silent = paint();
		r.setArticulation(true);
		r.setState({ amplitude: 1 });
		r.lastTime = now;
		for (let i = 0; i < 8; i++) {
			r.loop(now + (i + 1) * 16);
		}
		check(r.current.mouthOpen > 0.05 && silent !== paint(), "lost live articulation");
		const talking = paint();
		r.setState({ emotion: "skeptical" });
		for (let i = 0; i < 12; i++) r.loop(now + (i + 9) * 16);
		check(talking !== paint() && r.current.browLeft !== r.current.browRight, "lost live expression");
		const active = paint();
		r.setReducedMotion(true);
		check(!r.change.trace && r.change.style === "fade" && active === paint(), "reduced-motion discontinuity");
		now += 121;
		paint();
		check(!r.change, "fade not finished");
		load(robot, trace);
		check(!r.change.trace && r.change.ms <= 120, "reduced motion selected Trace");
		r.setReducedMotion(false);
		for (const [a, b, opts] of [[robot, axolotl, { style: "blend" }], [zen, axolotl, { style: "trace", ms: 239 }],
			[classic, robot, trace], [robot, classic, trace]]) {
			load(a);
			load(b, opts);
			check(!r.change.trace, "unsupported transition selected Trace");
		}
		load(robot);
		load(zen, trace);
		now += 180;
		const interrupted = paint();
		load(axolotl, { style: "trace", ms: 2000 });
		check(!r.change.trace && r.change.frozen && interrupted === paint(), "unrelated interrupt jumped");
		check(r.change.ms <= 160, "lingering snapshot obscures the incoming mouth");
		now += 161;
		paint();
		check(!r.change, "unrelated interruption did not settle");
		r.resize(512, 512);
		for (const pack of [packs.lobster, packs["space-lobster"]]) {
			load(pack);
			r.lastTime = now;
			const tick = () => { now += 16; r.loop(now); };
			for (let i = 0; i < 42; i++) tick();
			r.setState({ state: "speaking", amplitude: 0.7 });
			for (let i = 0; i < 22; i++) tick();
			check(r.accessoryPhysics.size > 0, "missing antenna simulation");
			load(robot, trace);
			now += 56;
			const retreat = paint();
			load(pack, trace);
			check(r.change.trace && retreat === paint(), `antenna jump on return: ${pack.meta.name}`);
		}
		r.resize(16, 16);
		load(robot);
		load(zen, trace);
		check(!r.change.trace, "unfit size selected Trace");
		r.resize(160, 160);
		load(robot);
		load(zen, trace);
		r.setStyle("gradient");
		check(!r.change.trace, "unsupported style kept a stale trace");
		const count = reads;
		load(robot);
		load(zen, trace);
		check(!r.change.trace && reads === count, "gradient selected Trace");
		r.setStyle("minimal");
		load(robot);
		CanvasRenderingContext2D.prototype.getImageData = () => { throw Error("blocked"); };
		load(zen, trace);
		check(!r.change.trace && r.change.style === "blend", "blocked read should fall back");
		CanvasRenderingContext2D.prototype.getImageData = read;
		el.remove();
		return { reads, catalogSwaps: checks };
	}, { packs, heads, bodies });
	assert.deepEqual(errors, []);
	console.log("PASS: Trace endpoints, resize, live acting, return, interruption and fallbacks", report);
} finally {
	await browser.close();
}
