// Run once on qa-bodies' routed motion page, immediately before page.close().
export async function checkBodyEdges(page, packs) {
	return page.evaluate(async base => {
		const { validatePack } = await import("/element.js");
		const failures = [];
		const off = { enabled: false };
		const shell = { enabled: true, shape: "roundedRect", arms: off, shoulders: off, neck: off };
		const oval = { shape: "circle", width: .67, height: .94 };
		const small = { ...shell, width: .34, height: .28, anchor: { y: .91 } };
		const tall = {
			...shell, width: .6, height: 1, radius: 0,
			motion: { tiltFollow: 2, idleSway: 0, weightShift: 0 },
			constraints: { maxTilt: .5, maxShiftX: 0, maxShiftY: 0 },
		};

		// The matrix's clock is private. Drive this last element a frame at a time.
		let now = performance.now();
		let id = 0;
		const callbacks = new Map();
		window.requestAnimationFrame = fn => { callbacks.set(++id, fn); return id; };
		window.cancelAnimationFrame = key => callbacks.delete(key);
		function tick(hz) {
			now += 1000 / hz;
			const frame = [...callbacks.values()];
			callbacks.clear();
			for (const fn of frame) fn(now);
		}

		const el = document.createElement("agent-face");
		el.style.cssText = "position:fixed;inset:0;width:112px;height:384px";
		el.setAttribute("style-variant", "minimal");
		const canvas = el.shadowRoot.querySelector("canvas");
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		document.body.append(el);
		await new Promise(resolve => {
			const observer = new ResizeObserver(() => { observer.disconnect(); resolve(); });
			observer.observe(el);
		});
		const { width: w, height: h } = canvas;
		if (w !== 112 * devicePixelRatio || h !== 384 * devicePixelRatio) throw Error("Unexpected body edge canvas size");

		function settle(body, { head = oval, x = 0, tilt = 0, alert = -tilt, shadowAlpha = 0 } = {}) {
			const pack = structuredClone(base);
			pack.geometry.shape = head.shape;
			pack.geometry.head = head;
			pack.geometry.body = body;
			pack.palette.body = { shadowAlpha };
			pack.states.idle.tilt = tilt;
			pack.states.alert.tilt = alert;
			const valid = validatePack(pack);
			if (!valid.ok) throw Error(valid.errors.join("; "));
			el.loadFaceDefinition(pack);
			el.state = "idle";
			el.lookAt = { x, y: .2 };
			for (let i = 0; i < 72; i++) tick(60);
		}

		// A pointed chin can slip off the neck without leaving a clear row.
		// Flood solid idle silhouettes using the matrix's 8-neighbour rule.
		function checkIdle(name, body, pose) {
			settle(body, pose);
			const stride = w + 2; // Transparent border prevents wraparound during the flood.
			const data = ctx.getImageData(-1, -1, stride, h + 2).data;
			let left = w;
			let right = -1;
			let parts = 0;
			for (let i = 0; i < data.length / 4; i++) {
				if (data[4*i+3] < 64) continue;
				const queue = [i];
				data[4*i+3] = 0;
				for (let j = 0; j < queue.length; j++) {
					const p = queue[j];
					left = Math.min(left, p % stride);
					right = Math.max(right, p % stride);
					for (const k of [p-stride, p, p+stride]) for (let n = k-1; n <= k+1; n++) {
						if (data[4*n+3] >= 64) { data[4*n+3] = 0; queue.push(n); }
					}
				}
				if (queue.length > 12 * devicePixelRatio ** 2) parts++;
			}
			if (parts !== 1) failures.push(`${name}: expected attached torso, got ${parts} masses`);
			return right - left + 1;
		}

		const reference = checkIdle("disabled joints", small);
		for (const [name, patch] of [
			["arms", { arms: { style: "arc", spread: .55, thickness: 0 } }],
			["shoulders", { shoulders: { width: 1.2, thickness: 0 } }],
			["neck width", { neck: { width: 0, height: .1, offsetY: -.32 } }],
			["neck height", { neck: { width: .1, height: 0, offsetY: -.32 } }],
		]) {
			const actual = checkIdle(`zero ${name}`, { ...small, ...patch });
			if (Math.abs(actual - reference) > 1) failures.push(`zero ${name}: ink width ${actual}px vs disabled ${reference}px`);
		}
		const rover = {
			shape: "rover", width: .2, height: .18, anchor: { y: .78 },
			motion: { weightShift: 2, gesture: 2, idleSway: 0 }, constraints: { maxShiftX: .3 },
		};
		const gem = { shape: "gem", width: .79, height: .82 };
		for (const x of [-1, 1]) checkIdle(`gem/rover gaze ${x}`, rover, { head: gem, x });

		// Widen only the bitmap. The layout stays 112px wide. A single synchronous
		// alert paint can now leave measurable ink beyond either viewport edge.
		const pad = Math.ceil(16 * devicePixelRatio);
		const ink = (x, width) => ctx.getImageData(x, 0, width, h).data.some((v, i) => i % 4 === 3 && v >= 4);
		for (const [name, hz, body, pose] of [
			["reverse", 144, tall, { tilt: -.08 }],
			["hold", 60, tall, { tilt: .08, alert: .08 }],
			["shadow", 144, { ...tall, shape: "rocket" }, { tilt: -.08, shadowAlpha: .2 }],
		]) {
			settle(body, pose);
			canvas.width = w + 2*pad; // Also clears the previous pose.
			ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, pad, 0);
			el.state = "alert";
			tick(hz);
			if (!ink(pad, w)) throw Error(`No alert paint: ${name}`);
			const side = ink(0, pad) ? "left" : ink(pad+w, pad) ? "right" : null;
			if (side) failures.push(`alert ${name} ${hz}Hz: ink past ${side} edge of 112px viewport`);
		}
		el.remove();
		return failures;
	}, packs.find(p => p.id === "default").pack);
}
