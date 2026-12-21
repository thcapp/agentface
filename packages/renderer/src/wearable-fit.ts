import { browReach, featureFit, headHeight, headMounts } from "./head-fit.js";
import { computeAutoBodyOffsetY } from "./body-fit.js";
import type {
	FaceGeometry,
	WearableDefinition,
	WearableStyle,
} from "./types.js";

// Half width, clearance above and below the attachment point (fractions of half width).
const fit: Record<WearableStyle, [number, number, number]> = {
	crown: [0.22, 1, 0.18],
	beanie: [0.31, 1.08, 0.22],
	wizard: [0.34, 1.23, 0.19],
	beret: [0.3, 0.82, 0.22],
	sailor: [0.27, 0.83, 0.21],
	flowers: [0.31, 0.48, 0.24],
	bow: [0.17, 0.31, 0.55],
	scarf: [0.3, 0.18, 0.91],
	pendant: [0.23, 0.17, 0.76],
	kerchief: [0.25, 0.17, 0.73],
	collar: [0.28, 0.16, 0.71],
	garland: [0.25, 0.18, 0.55],
};
export function wearableFrame(g: FaceGeometry, a: WearableDefinition, features = featureFit(g)) {
	const [w, up, down] = fit[a.style];
	const top = up > down;
	const floating = g.headShape !== "fullscreen";
	const mount = g.headArt?.mounts ?? headMounts(g.headShape);
	// Respect the width of an edited head without perching a full-size
	// hat above a very flat silhouette.
	const height = headHeight(g.headShape, g.headH, !!g.headArt);
	const span = g.headArt ? g.headW : Math.min(g.headW, height * 2);
	const collar = !top && g.bodyEnabled;
	const fitted = w * (floating ? span / 0.94 : 1);
	const size = (a.scale ?? 1) * (collar ? Math.min(fitted, g.bodyW * w * 1.7) : fitted);
	const edge = collar ? g.bodyAnchorY + computeAutoBodyOffsetY(g) - g.bodyH * .47 : floating && mount
		? g.headY + height * mount[top ? 0 : 1] / 200
		: top
			? g.eyeY - 0.17
			: g.mouthY + 0.19;
	// Small Storybook smiles use a proportionally shallower aperture.
	const mouth = g.mouthW * 0.94 * (1 + Math.max(0, g.mouthWidthMax) * 0.4);
	const jaw = g.mouthStyle === "storybook" ? Math.max(0.095, 0.24 * Math.min(1, mouth / 0.29)) : 0.095;
	const clearance = features.y + (top
		? (g.eyeY - Math.max(browReach(g), 0.103, g.eyeH * (g.eyeStyle === "oval" ? 0.56 : 1.1))) * features.scale - size * down
		: (g.mouthY + jaw) * features.scale + size * up);
	const y = top ? Math.min(edge, clearance) : Math.max(edge, clearance);
	return { x: a.anchor.x, y: y + a.anchor.y, size, up: up * size, down: down * size };
}

/** Resolve once on the private geometry so physics, scene bounds and drawing
 * share identical roots. Never bake a fitted position back into an export. */
export function fitAntennaRoots(g: FaceGeometry) {
	if (!g.accessories.some(a => a.type === "antenna" && a.followHead)) return;
	const floating = g.headShape !== "fullscreen";
	const crown = (g.headArt?.mounts ?? headMounts(g.headShape))?.[0] ?? -84;
	const width = floating ? g.headW / 0.94 : 1;
	let x = 0;
	let y = floating ? g.headY + headHeight(g.headShape, g.headH, !!g.headArt) * crown / 200 : g.eyeY - 0.17;
	for (const a of g.accessories) {
		if (a.type !== "wearable" || a.enabled === false) continue;
		const mount = wearableFrame(g, a);
		if (mount.up > mount.down) {
			x = mount.x;
			y = mount.y;
			break;
		}
	}
	for (const a of g.accessories) {
		if (a.type === "antenna" && a.followHead) a.anchor = { x: x + a.anchor.x * width, y: y + a.anchor.y };
	}
}
