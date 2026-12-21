// Browser-side pixel test used by qa:characters. No exported renderer hooks.
export async function checkHeadFit({ packs, full }) {
	const { renderFaceStill, HEAD_SHAPES, STATES, EMOTIONS } = await import("/renderer.js");
	const poses = full ? STATES.flatMap(s => EMOTIONS.map(e => [s, e])) : [
		["idle", "neutral"], ["speaking", "happy"], ["speaking", "sad"], ["reacting", "excited"],
		["alert", "surprised"], ["listening", "surprised"], ["puzzled", "confused"],
		["idle", "playful"], ["thinking", "skeptical"], ["idle", "frustrated"],
	];
	const size = 128;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = size;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	const fill = ctx.fill.bind(ctx);
	const pixels = () => ctx.getImageData(0, 0, size, size).data;
	let mask;
	// On a transparent canvas without a body, accessories or outline, the
	// first fill is the silhouette. Keep it separately from the facial ink.
	ctx.fill = (...args) => {
		fill(...args);
		if (mask) return;
		mask = pixels();
		ctx.save();
		ctx.resetTransform();
		ctx.clearRect(0, 0, size, size);
		ctx.restore();
	};
	// State cues may float outside the head. Sleeping glyphs are text;
	// thinking/working dots are at most 60% opaque.
	ctx.fillText = () => {};
	const failures = [];
	let checks = 0;
	for (const { id, definition } of packs) {
		const { accessories, decorations, geometry: { body, ...geometry }, ...source } = definition;
		const pack = { ...source, geometry };
		const boxes = [[0.82, 0.82]];
		if (id === "default" || id === "classic") boxes.push([0.39, 0.94], [1.09, 0.4]);
		for (const shape of HEAD_SHAPES) {
			if (shape === "fullscreen") continue;
			for (const [width, height] of boxes) {
				pack.geometry.head = { shape, width, height, strokeWidth: 0 };
				for (const [state, emotion] of poses) {
					mask = null;
					renderFaceStill(canvas, pack, { state, emotion, style: "minimal", amplitude: 1, lookAt: { x: 1, y: -1 } });
					if (!mask) throw Error(`No painted head: ${id}/${shape}`);
					const ink = pixels();
					let escaped = 0;
					let painted = 0;
					for (let i = 3; i < ink.length; i += 4) {
						if (ink[i] < 160) continue;
						painted++;
						if (mask[i] < 128) escaped++;
					}
					checks++;
					if ((!painted || escaped) && failures.length < 25) {
						failures.push(`${id}/${shape} ${width}x${height} ${state}/${emotion}: ${escaped} outside of ${painted} pixels`);
					}
				}
			}
		}
	}
	return { checks, failures };
}

/** Capture the face and the rims separately: a brow can disappear entirely
 * behind a lens even when every pixel is inside the silhouette. */
export async function checkRims(packs) {
	const { dressFace, renderFaceStill } = await import("/renderer.js");
	const features = ["#fe0000", "#00fe00", "#0000fe"];
	const rim = "#fefd00";
	const failures = [];
	let checks = 0;
	for (const size of [96, 256]) {
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = size;
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		const pixels = () => ctx.getImageData(0, 0, size, size).data;
		let ink;
		for (const method of ["stroke", "fill", "strokeRect", "fillRect", "fillText", "drawImage"]) {
			const draw = ctx[method].bind(ctx);
			ctx[method] = (...args) => {
				const color = method.startsWith("stroke") ? ctx.strokeStyle : ctx.fillStyle;
				if (color === rim && method === "stroke") {
					if (!ink) {
						ink = pixels();
						ctx.save();
						ctx.resetTransform();
						ctx.clearRect(0, 0, size, size);
						ctx.restore();
					}
					draw(...args);
				} else if (!ink && method !== "drawImage" && features.includes(color)) draw(...args);
			};
		}
		for (const { id, definition } of packs) for (const style of ["studio", "magic"]) {
			const pack = dressFace(definition, style);
			const [eye, brow, mouth] = features;
			Object.assign(pack.palette, { eyeFill: eye, eyeStroke: eye, browFill: brow, mouthFill: mouth, mouthStroke: mouth });
			const frames = pack.accessories.find(a => a.type === "glasses");
			frames.color = rim;
			for (const group of [frames.stateOverrides, frames.emotionOverrides]) {
				for (const patch of Object.values(group ?? {})) if (patch.color) patch.color = rim;
			}
			for (const [state, emotion, x, y] of [
				["idle", "neutral", 0, 0], ["working", "neutral", 0, 0], ["thinking", "neutral", 0, 0],
				["speaking", "sad", 1, 1], ["speaking", "confused", -1, 1], ["speaking", "happy", -1, 1],
				["reacting", "excited", -1, 1], ["alert", "frustrated", -1, 1], ["puzzled", "skeptical", -1, -1],
			]) {
				ink = null;
				renderFaceStill(canvas, pack, { style: "minimal", state, emotion, amplitude: state === "speaking" ? 1 : 0,
					lookAt: { x, y }, focus: size === 96 ? "icon" : "face" });
				const top = pixels();
				const key = `${id}/${style}/${state}/${emotion} at ${size}px`;
				if (!ink) throw Error(`No rims painted: ${key}`);
				let contact = 0;
				for (let i = 3; i < top.length; i += 4) if (top[i] >= 192 && ink[i] >= 192) contact++;
				// Ignore isolated edge antialiasing, not a stretch of shared ink.
				if (contact > 2) failures.push(`${key}: ${contact} solid pixels under rims`);
				checks++;
			}
		}
	}
	return { checks, failures };
}
