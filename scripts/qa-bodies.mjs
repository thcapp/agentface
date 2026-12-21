// bun run qa:bodies | bun --no-env-file scripts/qa-bodies.mjs [built element bundle]
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { checkBodyEdges } from "./qa-body-edges.mjs";

const bundle = await Bun.file(process.argv[2] ?? "packages/element/dist/agent-face.js").text();
const index = await Bun.file("faces/index.json").json();
const packs = [];
for (const { id, file } of [...index.official, ...index.community]) {
	packs.push({ id, pack: await Bun.file(`faces/${file}`).json() });
}
assert(new Set(packs.map(p => p.id)).size >= 32, "Expected the complete face catalogue");

const browser = await chromium.launch();
const errors = [];
try {
	for (const reducedMotion of ["no-preference", "reduce"]) {
		const page = await browser.newPage({ reducedMotion, deviceScaleFactor: 1, serviceWorkers: "block" });
		page.on("pageerror", error => errors.push(error.message));
		await page.routeWebSocket("**/*", socket => { errors.push("Unexpected socket"); socket.close(); });
		await page.route("**/*", route => {
			const url = route.request().url();
			if (url === "http://127.0.0.1/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" });
			if (url === "http://127.0.0.1/element.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
			errors.push("Unexpected request");
			return route.abort();
		});
		await page.goto("http://127.0.0.1/");
		const { summary, failures } = await page.evaluate(checkBodies, packs);
		console.log(summary);
		errors.push(...failures);
		if (reducedMotion === "no-preference") errors.push(...await checkBodyEdges(page, packs));
		await page.close();
	}
} finally {
	await browser.close();
}
if (errors.length) {
	console.error(`${errors.length} failures:\n${errors.slice(0, 40).join("\n")}`);
	process.exitCode = 1;
}

async function checkBodies(packs) {
	const {
		BODY_SHAPES, HEAD_SHAPES, OUTFITS, dressFace, effectiveHeadShape, hasBody, renderFaceStill, validatePack, withBody,
	} = await import("/element.js");
	const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
	const failures = new Set();
	if (new Set(BODY_SHAPES).size < 12) failures.add("Expected at least 12 body presets; rebuild the element");

	// Keep real CSS layout and ResizeObserver, but make the renderer clock repeatable.
	let now = 0;
	let seed = 17;
	let next = 0;
	const callbacks = new Map();
	performance.now = () => now;
	Math.random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 2 ** 32;
	};
	window.requestAnimationFrame = fn => { callbacks.set(++next, fn); return next; };
	window.cancelAnimationFrame = id => callbacks.delete(id);
	function advance(ms) {
		now += ms;
		const pending = [...callbacks.values()];
		callbacks.clear();
		for (const fn of pending) fn(now);
	}

	const base = packs.find(p => p.id === "default").pack;
	const robot = packs.find(p => p.id === "robot").pack;
	const cases = [
		...packs,
		...HEAD_SHAPES.map(shape => ({
			id: `plain/${shape}`, pack: { ...base, geometry: { ...base.geometry, shape, head: { shape } } },
		})),
		...OUTFITS.map(({ id }) => ({ id: `robot/${id}`, pack: dressFace(robot, id) })),
	];
	const icon = document.createElement("canvas");
	icon.width = icon.height = 80;
	const pixels = c => c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
	function still(pack) {
		renderFaceStill(icon, pack, { style: "minimal", focus: "icon" });
		return pixels(icon);
	}

	// Flood only components crossing the midline. Ignore contact shadows and small
	// floating marks. A connected chin and torso belong to one solid component
	// even if side details (arms, ears, etc.) overlap in vertical projection.
	let queue = new Int32Array(0);
	function inspect(data, w, h, chin) {
		const alpha = i => data[4*i + 3];
		for (let x = 0; x < w; x++) {
			if (alpha(x) >= 4) return `top edge x=${x}`;
			if (alpha((h-1)*w + x) >= 4) return `bottom edge x=${x}`;
		}
		for (let y = 0; y < h; y++) {
			if (alpha(y*w) >= 4) return `left edge y=${y}`;
			if (alpha(y*w+w-1) >= 4) return `right edge y=${y}`;
		}
		const side = Math.min(w,h);
		if (!chin) return data.some((v, i) => i % 4 === 3 && v >= 64) ? null : "empty";
		if (queue.length < w*h) queue = new Int32Array(w*h);
		const parts = [];
		let end;
		const visit = i => {
			if (alpha(i) < 64) return;
			data[4*i + 3] = 0;
			queue[end++] = i;
		};
		// The edge check above guarantees no flood can leave the canvas.
		for (let p = Math.floor(w/2); p < w*h; p += w) {
			if (alpha(p) < 64) continue;
			end = 0;
			visit(p);
			for (let i = 0; i < end; i++) {
				const j = queue[i];
				for (const k of [j-w, j, j+w]) { visit(k-1); visit(k); visit(k+1); }
			}
			if (end > side*side*0.007) parts.push({ area: end, y: Math.floor(p/w) });
		}
		if (!parts.length) return "no solid silhouette";
		const head = parts.reduce((a,b) => a.area > b.area ? a : b);
		const body = parts.find(part => part.y > head.y);
		if (body) return `separate lower mass at y=${body.y} (${body.area}px)`;
	}

	// A fullscreen portrait mounts the torso below the features. The isolated
	// idle swatch must not move when only the maximum gesture changes.
	const swatch = (shape, gesture) => {
		const def = withBody(base, shape, { roundHead: false });
		def.geometry.body.motion = { gesture };
		renderFaceStill(icon, def, { focus: "body", style: "minimal" });
		return pixels(icon);
	};
	icon.height = 40;
	for (const shape of BODY_SHAPES) {
		const idle = swatch(shape, 1);
		const parked = swatch(shape, 0);
		if (!idle.some((v, i) => i % 4 === 3 && v >= 64) ||
			idle.some((v, i) => i % 4 === 3 && Math.abs(v - parked[i]) > 4)) {
			failures.add(`${shape}: empty or shifted idle body preview`);
		}
	}
	icon.height = 80;

	let count = 0;
	for (const [i, { id, pack }] of cases.entries()) {
		const [w,h] = reduced ? [80,80] : [[192,192], [288,162], [162,288]][i % 3];
		const label = `${id} ${w}x${h} ${reduced ? "reduced" : "motion"}`;
		const original = still(pack);
		const off = still(withBody(withBody(pack, "match"), "none"));
		if (hasBody(pack) || !off.every((v,j) => v === original[j])) {
			failures.add(`${label}: body must be opt-in`);
		}
		// Exercise both JSON exports and the embed attribute. Keep a bare-feature
		// case for the fullscreen mount even though new cuts now add a circle.
		const choices = [...BODY_SHAPES, "match"];
		if (effectiveHeadShape(pack) === "fullscreen") choices.push("bare");
		const row = choices.map(shape => {
			const def = shape === "bare" ? withBody(pack, "hoodie", { roundHead: false }) : withBody(pack, shape);
			const chin = effectiveHeadShape(def) !== "fullscreen";
			if (!hasBody(def)) failures.add(`${label}/${shape}: no body selected`);
			const checked = validatePack(def);
			if (!checked.ok) throw Error(`${id}/${shape}: ${checked.errors.join("; ")}`);
			if (reduced) {
				const data = still(def);
				const problem = data.every((v,j) => v === off[j]) ? "unchanged from off" : inspect(data, 80, 80, chin);
				if (problem) failures.add(`${label}/${shape} still: ${problem}`);
			}
			const el = document.createElement("agent-face");
			el.style.cssText = `position:fixed;inset:0;width:${w}px;height:${h}px`;
			el.setAttribute("style-variant", "minimal");
			const canvas = el.shadowRoot.querySelector("canvas");
			canvas.getContext("2d", { willReadFrequently: true });
			document.body.append(el);
			if (shape === "match") {
				el.loadFaceDefinition(pack);
				el.setAttribute("body", shape);
				if (el.renderer.geom.bodyShape !== def.geometry.body?.shape || el.renderer.geom.headShape !== effectiveHeadShape(def)) {
					failures.add(`${label}: body attribute differs from JSON`);
				}
			} else el.loadFaceDefinition(def);
			return { el, canvas, shape, chin };
		});
		await new Promise(resolve => {
			const observer = new ResizeObserver(() => { observer.disconnect(); resolve(); });
			observer.observe(row[0].el);
		});

		// Catch the initial alert bounce as well as the settled pose.
		const failed = new Set();
		for (const [state, emotion, x, steps] of [
			["idle", "neutral", 0, 2], ["speaking", "excited", 1, 6],
			["alert", "surprised", -1, 5], ["sleeping", "neutral", 0, 8],
		]) {
			for (const { el } of row) {
				Object.assign(el, { state, emotion, lookAt: { x, y: -x }, amplitude: state === "speaking" ? 1 : 0 });
			}
			for (let f = 0; f < steps; f++) {
				advance(state === "alert" && f < 2 ? 1000/30 : 80);
				for (const item of row) {
					const { canvas, shape, chin } = item;
					if (failed.has(shape)) continue;
					const data = pixels(canvas);
					if (state === "idle" && f === steps - 1) item.idle = data.slice();
					if (state === "speaking" && f === steps - 1 && data.every((v,j) => v === item.idle[j])) {
						failures.add(`${label}/${shape}: still showing idle after speech input`);
					}
					const problem = canvas.width !== w || canvas.height !== h
						? `unexpected canvas ${canvas.width}x${canvas.height}` : inspect(data, w, h, chin);
					count++;
					if (problem) {
						failures.add(`${label}/${shape} ${state} frame ${f}: ${problem}`);
						failed.add(shape);
					}
				}
			}
		}
		document.body.replaceChildren();
	}
	const mode = reduced ? "Reduced, 80px" : "Motion";
	const summary = `${mode}: ${packs.length} packs + ${HEAD_SHAPES.length} heads + ${OUTFITS.length} outfits x ${BODY_SHAPES.length} bodies + Match and bare examples, ${count} live frames checked`;
	return { summary, failures: [...failures] };
}
