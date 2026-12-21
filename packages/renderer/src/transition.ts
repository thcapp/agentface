import { computeSceneFrame } from "./draw/scene.js";
import { interpolateColorHSL } from "./face-generator.js";
import type { FaceDefinition, FaceGeometry } from "./types.js";

export interface AppearanceTransition {
	style: "cut" | "blend" | "trace";
	/** Duration in milliseconds, 0 to 2000. Zero always cuts. */
	ms?: number;
}

/** The frozen pose is a bitmap in backing pixels. Its unit is the short edge, not the full viewport. */
export function frameBox(source: { width: number; height: number }, width: number, height: number) {
	const scale = Math.min(width, height) / Math.min(source.width, source.height);
	const w = Math.round(source.width * scale);
	const h = Math.round(source.height * scale);
	return { x: Math.round((width - w) / 2), y: Math.round((height - h) / 2), w, h };
}

export function timing(options: AppearanceTransition | undefined, reduced: boolean) {
	const style = options?.style;
	const requested = options?.ms === undefined ? 560 : options.ms;
	if ((style !== "blend" && style !== "trace") || !Number.isInteger(requested) || requested <= 0 || requested > 2000) {
		return { style: "cut", ms: 0 } as const;
	}
	const ms = Math.max(80, requested);
	// Below seven frames at 30 Hz there isn't time to close, swap and reopen.
	if (reduced || ms < 240) return { style: "fade", ms: reduced ? Math.min(120, ms) : ms } as const;
	return { style, ms } as const;
}

export type AnimatedStyle = Exclude<ReturnType<typeof timing>["style"], "cut">;

// A restored pack can arrive as a fresh JSON object. Names alone don't
// identify a drawing, and non-JSON definitions must still be replaceable.
export function sameFace(source: FaceDefinition | undefined, candidate: FaceDefinition): boolean {
	if (!source) return false;
	try {
		return JSON.stringify(source) === JSON.stringify(candidate);
	} catch {
		return false;
	}
}

export function smooth(t: number) {
	const x = Math.max(0, Math.min(1, t));
	return x * x * (3 - 2 * x);
}

export function phase(progress: number, style: AnimatedStyle, ms = 560, hasBody = false) {
	const t = smooth(progress);
	if (style === "fade") return { t, mix: t, squash: 0 };
	// The geometry spans the full duration. The illustrated layers trade places
	// over ~260 ms during the blink, even on deliberately slow morphs.
	const beat = (progress - 0.5) * Math.max(1, ms / 560);
	return {
		t,
		// Keep a kit and its head together. Spend less time seeing two torsos.
		mix: smooth(0.5 + beat * (hasBody ? 3.35 : 2.15)),
		squash: smooth(1.08 - Math.abs(beat) * 2.45),
	};
}

/**
 * A display-wide face can be several times wider than its destination. Bring
 * the unbounded features into the *fitted* eye and mouth positions by the
 * blink. Keep the drawing, body and accessories on their authored anchors.
 */
export function meetHead(free: FaceGeometry, fitted: FaceGeometry, width: number, height: number, progress: number) {
	if (progress <= 0 || free.bodyEnabled || free.accessories.length) return free;
	const scene = computeSceneFrame(width, height, fitted);
	const unit = Math.min(width, height);
	const scale = scene.featureUnit / unit;
	const dy = (scene.featureY - height / 2) / unit;
	const t = smooth(progress / 0.58);
	const to = (start: number, end: number, y = false) => start + (end * scale + (y ? dy : 0) - start) * t;
	return {
		...free,
		eyeW: to(free.eyeW, fitted.eyeW),
		eyeH: to(free.eyeH, fitted.eyeH),
		eyeSpacing: to(free.eyeSpacing, fitted.eyeSpacing),
		eyeY: to(free.eyeY, fitted.eyeY, true),
		mouthW: to(free.mouthW, fitted.mouthW),
		mouthY: to(free.mouthY, fitted.mouthY, true),
		featureColor: interpolateColorHSL(free.featureColor, fitted.featureColor, t),
	};
}

// Use the generator's color curve but not its full editable-pack blend:
// artwork, licenses and state maps must not be cloned on every paint.
export function proportions(a: FaceGeometry, b: FaceGeometry, t: number, blendHead: boolean): Partial<FaceGeometry> {
	if (t <= 0 || t >= 1) return {};
	const lerp = (start: number, end: number) => start + (end - start) * t;
	const shared: Partial<FaceGeometry> = {
		eyeW: lerp(a.eyeW, b.eyeW), eyeH: lerp(a.eyeH, b.eyeH), eyeSpacing: lerp(a.eyeSpacing, b.eyeSpacing),
		eyeY: lerp(a.eyeY, b.eyeY), mouthW: lerp(a.mouthW, b.mouthW), mouthY: lerp(a.mouthY, b.mouthY),
		featureColor: interpolateColorHSL(a.featureColor, b.featureColor, t),
	};
	if (blendHead) {
		shared.headW = lerp(a.headW, b.headW);
		shared.headH = lerp(a.headH, b.headH);
		shared.headY = lerp(a.headY, b.headY);
		if (a.headFillColor && b.headFillColor) shared.headFillColor = interpolateColorHSL(a.headFillColor, b.headFillColor, t);
	}
	return shared;
}

export function blendGeometry(a: FaceGeometry, b: FaceGeometry, width: number, height: number, t: number) {
	const freeA = a.headShape === "fullscreen";
	const freeB = b.headShape === "fullscreen";
	if (freeA !== freeB) {
		return freeA
			? { from: meetHead(a, b, width, height, t), to: b }
			: { from: a, to: meetHead(b, a, width, height, 1 - t) };
	}
	if (a.bodyEnabled || b.bodyEnabled || t <= 0 || t >= 1) return { from: a, to: b };
	const shared = proportions(a, b, t, !freeA);
	return { from: { ...a, ...shared }, to: { ...b, ...shared } };
}
