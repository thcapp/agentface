import type { FaceGeometry, HeadShape } from "./types.js";
import { upperRim } from "./draw/frames.js";
import { clamp } from "./math.js";

// The face sits in the broad part of each silhouette, not the center of its
// bounding box. Coordinates and attachment points use the artwork grid.
type Profile = {
	span: number; // usable half-width
	top: number;
	bottom: number;
	mounts: readonly [number, number];
	chin?: number;
};

const profiles: Record<Exclude<HeadShape, "fullscreen">, Profile> = {
	circle:   { span: 78, top: -73, bottom: 76, mounts: [-89, 89] },
	oval:     { span: 78, top: -73, bottom: 76, mounts: [-89, 89] },
	rounded:  { span: 86, top: -82, bottom: 82, mounts: [-92, 91] },
	squircle: { span: 86, top: -82, bottom: 82, mounts: [-91, 91] },
	hexagon:  { span: 82, top: -54, bottom: 68, mounts: [-82, 79], chin: 96 },
	diamond:  { span: 53, top: -45, bottom: 54, mounts: [-73, 76], chin: 91 },
	egg:      { span: 66, top: -50, bottom: 82, mounts: [-82, 89] },
	pill:     { span: 80, top: -74, bottom: 76, mounts: [-90, 90] },
	shield:   { span: 79, top: -67, bottom: 60, mounts: [-85, 78], chin: 97 },
	cloud:    { span: 70, top: -33, bottom: 64, mounts: [-56, 69], chin: 76 },
	octagon:  { span: 82, top: -72, bottom: 81, mounts: [-91, 91] },
	heart:    { span: 72, top: -57, bottom: 45, mounts: [-72, 75], chin: 95 },
	star:     { span: 59, top: -40, bottom: 60, mounts: [-68, 69], chin: 70 },
	flower:   { span: 64, top: -58, bottom: 60, mounts: [-76, 82], chin: 98 },
	drop:     { span: 64, top: -20, bottom: 82, mounts: [-56, 88] },
	ghost:    { span: 75, top: -64, bottom: 64, mounts: [-86, 79], chin: 95 },
	cat:      { span: 78, top: -55, bottom: 70, mounts: [-64, 83], chin: 92 },
	bear:     { span: 79, top: -56, bottom: 74, mounts: [-70, 88], chin: 97 },
	bunny:    { span: 71, top: -22, bottom: 79, mounts: [-42, 91] },
	bubble:   { span: 81, top: -71, bottom: 53, mounts: [-82, 60], chin: 70 },
	toast:    { span: 70, top: -74, bottom: 80, mounts: [-88, 86], chin: 95 },
	gem:      { span: 63, top: -65, bottom: 34, mounts: [-73, 69], chin: 95 },
	sprout:   { span: 77, top: -32, bottom: 76, mounts: [-43, 88], chin: 97 },
};

export function headMounts(shape: HeadShape) {
	return shape === "fullscreen" ? undefined : profiles[shape].mounts;
}

/** The neck meets the center of the underside, not a lower point off to the side. */
export function headBottom(g: FaceGeometry) {
	const chin = g.headArt ? (g.headChin ?? clamp(g.headArt.mounts[1] + 7, 0, 100))
		: g.headShape === "fullscreen" ? 100 : (profiles[g.headShape].chin ?? 100);
	return g.headY + headHeight(g.headShape, g.headH, !!g.headArt) * chin / 200;
}

export function headHeight(shape: HeadShape, height: number, illustrated: boolean): number {
	if (illustrated) return height;
	return height * (shape === "oval" ? 0.77 : shape === "pill" ? 0.64 : 1);
}

const authored = { scale: 1, y: 0, half: Number.POSITIVE_INFINITY };

/** Clearance from the eye line to the highest brow, including eyewear. */
export function browReach(g: FaceGeometry) {
	if (g.browRenderer === "none" && !Object.keys(g.browRendererByState).length && !Object.keys(g.browRendererByEmotion).length) return 0;
	const raise = Math.max(0, g.browMax * g.browRange);
	const height = g.eyeH * Math.max(1, g.eyeScaleMax, g.eyeScaleMin) * (1 + Math.abs(g.breathAmt));
	const lift = g.eyeStyle === "pill" ? Math.min(g.eyeW * g.eyeScaleMax * 0.55, height * 0.36) : 0;
	const aboveLens = upperRim(g) + raise * 0.6;
	return Math.max(aboveLens, height * g.browVert + lift + raise) + Math.max(0.025, g.eyeW * g.browThick * 1.8);
}

/** Fit once for the range of expressions, never for the current pose. */
export function featureFit(g: FaceGeometry) {
	if (g.headArt || g.headShape === "fullscreen") return authored;
	const p = profiles[g.headShape];
	const height = headHeight(g.headShape, g.headH, false);
	const stroke = Math.max(0, g.headStrokeW) / 2;
	const half = Math.max(0.001, p.span * g.headW / 200 - stroke);
	const top = g.headY + p.top * height / 200 + stroke;
	const bottom = g.headY + p.bottom * height / 200 - stroke;

	const max = Math.max(1, g.eyeScaleMax, g.eyeScaleMin);
	const ew = Math.min(g.eyeSpacing * 0.85, g.eyeW * max);
	const eh = g.eyeH * max * (1 + Math.max(0, g.breathAmt));
	const eyeTop = g.eyeY - Math.max(browReach(g), g.eyeStyle === "dot" ? ew : eh * (g.eyeStyle === "oval" || g.eyeStyle === "ink" ? 0.83 : 1.5));
	const story = g.mouthStyle === "storybook";
	const mouth = g.mouthStyle === "none" ? 0 : g.mouthW * (1 + 0.4 * Math.max(0, g.mouthWidthMax)) * (story ? 1.04 : 0.92);
	const chin = g.mouthY + (story ? 0.24 * Math.min(1, mouth / 0.29) : 0.035 + 0.16 * g.mouthOpenMax);
	const low = Math.max(g.eyeY + ew, chin);
	const scale = Math.max(0.001, Math.min(1, half / Math.max(0.001, g.eyeSpacing + ew * 1.15, mouth),
		(bottom - top) / Math.max(0.001, low - eyeTop)));
	// Preserve the author's offset until it would put a feature through the edge.
	const mid = g.headY + (p.top + p.bottom) * height / 400;
	return { scale, y: clamp(mid, top - eyeTop * scale, bottom - low * scale), half };
}
