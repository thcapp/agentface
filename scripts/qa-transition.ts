import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import type { AppearanceTransition, FaceDefinition } from "@agentface/renderer";
import { buildElement } from "./build-element.js";

type Probe = HTMLElement & {
	loadFaceDefinition(pack: FaceDefinition, transition?: AppearanceTransition): void;
	applyAppearance(message: Record<string, unknown>): void;
	renderer: {
		resize(width: number, height: number): void;
		setStyle(style: "minimal" | "classic"): void;
		setState(update: { state: "speaking"; amplitude: number }): void;
		loop(now: number): void;
		accessoryPhysics: ReadonlyMap<string, unknown>;
		paint(dt: number): void;
		change?: { style: string; ms: number };
		setReducedMotion(value: boolean): void;
	};
};

const out = process.argv[2];
if (out) await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
	const page = await browser.newPage({ offline: true });
	const errors: string[] = [];
	page.on("pageerror", e => errors.push(e.message));
	await page.setContent('<agent-face style="width:512px;height:512px"></agent-face>');
	// Manual paints below are the only frames: do not let idle motion advance
	// between loading the element and capturing the first pose.
	await page.evaluate(() => {
		window.requestAnimationFrame = () => 1;
		let seed = 17;
		Math.random = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 4294967296;
		};
	});
	await page.addScriptTag({ type: "module", content: await buildElement() });
	const packs = await Promise.all(["classic", "axolotl", "owl", "zen"].map(id =>
		Bun.file(`faces/community/${id}.face.json`).json()));
	const plain = await Bun.file("faces/default.face.json").json();
	const robot = await Bun.file("faces/community/robot.face.json").json();
	for (const shape of ["circle", "diamond"]) {
		const pack = structuredClone(plain);
		pack.geometry.head = { shape, width: 0.9, height: 0.94 };
		pack.palette.head = { fill: shape === "circle" ? "#ffd37e" : "#62efd9" };
		packs.push(pack);
	}
	for (const size of [64, 160, 512]) {
		const result = await page.evaluate(async ({ size, packs, robot, save }) => {
			await customElements.whenDefined("agent-face");
			const face = document.querySelector<Probe>("agent-face");
			if (!face) throw Error("Element missing");
			const r = face.renderer;
			const canvas = face.shadowRoot?.querySelector("canvas");
			if (!canvas) throw Error("Canvas missing");
			r.resize(size, size);
			const strip = document.createElement("canvas");
			const frames = [0, .2, .38, .45, .5, .55, .62, .8, 1];
			strip.width = size * frames.length;
			strip.height = size * 5;
			const ctx = strip.getContext("2d");
			if (!ctx) throw Error("Canvas unavailable");
			const clock = performance.now.bind(performance);
			let now = 1000;
			performance.now = () => now;
			const times = [];
			try {
				for (const [row, [a, b, style]] of ([[0, 1, "blend"], [1, 2, "blend"], [4, 5, "trace"],
					[0, 1, "blend"], [2, 3, "trace"]] as const).entries()) {
					r.setStyle(row >= 3 ? "minimal" : "classic");
					face.loadFaceDefinition(packs[a]);
					r.paint(0);
					const original = canvas.toDataURL();
					face.loadFaceDefinition(packs[b], { style, ms: 1000 });
					if (!r.change) throw Error("No transition");
					const start = now;
					for (const [i, progress] of frames.entries()) {
						now = start + progress * 1000;
						const before = clock();
						r.paint(0);
						times.push(clock() - before);
						if (i === 0 && canvas.toDataURL() !== original) throw Error(`Changed start: ${row}`);
						ctx.drawImage(canvas, i * size, row * size);
						const data = ctx.getImageData(i * size, row * size, size, size).data;
						if (!data.some((v, j) => j % 4 === 3 && v)) throw Error("Blank frame");
						if (row >= 3 && data[3] !== 0) throw Error("Overlay background");
					}
				}
				face.loadFaceDefinition(packs[0]);
				face.applyAppearance({ pack: packs[1], transition: { style: "blend", ms: 500 } });
				now += 220;
				r.paint(0);
				const interrupted = canvas.toDataURL();
				face.applyAppearance({ pack: packs[2], transition: { style: "trace" } });
				r.paint(0);
				if (interrupted !== canvas.toDataURL()) throw Error("Interrupted frame changed");
				r.setReducedMotion(true);
				face.applyAppearance({ pack: packs[0], transition: { style: "blend" } });
				if (r.change?.style !== "fade" || r.change.ms > 120) throw Error("Reduced motion ignored");
				now += 121;
				r.paint(0);
				if (r.change) throw Error("Transition did not finish");
				r.setReducedMotion(false);

				// Switching preference mid-blink must bridge from the actual composite,
				// even when the original transition is already older than 120 ms.
				face.loadFaceDefinition(packs[0]);
				r.paint(0);
				face.loadFaceDefinition(robot, { style: "blend", ms: 560 });
				now += 560 * 0.46;
				r.paint(0);
				const beforeToggle = canvas.toDataURL();
				r.setReducedMotion(true);
				r.paint(0);
				if (canvas.toDataURL() !== beforeToggle) throw Error("Reduced motion cut the active morph");
				now += 60;
				r.paint(0);
				const middle = canvas.toDataURL();
				now += 61;
				r.paint(0);
				if (middle === beforeToggle || middle === canvas.toDataURL() || r.change) throw Error("Expected a short fade after the toggle");
				r.setReducedMotion(false);
			} finally {
				performance.now = clock;
			}
			return { png: save ? strip.toDataURL().split(",")[1] : null, p95: times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)] };
		}, { size, packs, robot, save: !!out });
		if (out && result.png) await Bun.write(join(out, `${size}.png`), Buffer.from(result.png, "base64"));
		console.log(size, "px, p95 CPU submission ms:", result.p95);
	}
	// Still-only probes never populate the antenna solver. Advance the actual
	// loop before comparing the last live frame with the first swap frame.
	const lobsters = await Promise.all(["lobster", "space-lobster"].map(id =>
		Bun.file(`faces/community/${id}.face.json`).json()));
	const jumps = await page.evaluate(({ lobsters, robot }) => {
		const clock = performance.now.bind(performance);
		let now = 1000;
		performance.now = () => now;
		const failures: string[] = [];
		try {
			for (const pack of lobsters) for (const reduced of [false, true]) {
				const face = document.createElement("agent-face") as Probe;
				face.style.cssText = "width:512px;height:512px";
				face.setAttribute("style-variant", "minimal");
				document.body.append(face);
				const r = face.renderer;
				const canvas = face.shadowRoot?.querySelector("canvas");
				if (!canvas) throw Error("Canvas missing");
				r.setReducedMotion(reduced);
				face.loadFaceDefinition(pack);
				const tick = () => { now += 1000 / 60; r.loop(now); };
				for (let i = 0; i < 42; i++) tick();
				r.setState({ state: "speaking", amplitude: 0.7 });
				for (let i = 0; i < 22; i++) tick();
				if (!r.accessoryPhysics.size) throw Error("Missing antenna simulation");
				r.paint(0);
				const before = canvas.toDataURL();
				face.loadFaceDefinition(robot, { style: "blend" });
				r.paint(0);
				if (before !== canvas.toDataURL()) failures.push(`${pack.meta.name}, reduced=${reduced}`);
				face.remove();
			}
		} finally {
			performance.now = clock;
		}
		return failures;
	}, { lobsters, robot });
	assert.deepEqual(jumps, [], "Antenna jump at transition start");
	assert.deepEqual(errors, []);
} finally {
	await browser.close();
}
