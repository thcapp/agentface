import type { FaceGeometry, GlassesAccessoryDefinition } from "../types.js";
import { clamp } from "./shared.js";

export function lensHeight(g: FaceGeometry, a: GlassesAccessoryDefinition) {
	return a.frameHeight ?? g.eyeH * 1.7;
}

export function maxRimStroke(a: GlassesAccessoryDefinition) {
	let stroke = a.lineWidth ?? 0.01;
	for (const map of [a.stateOverrides, a.emotionOverrides]) {
		if (map) for (const patch of Object.values(map)) stroke = Math.max(stroke, patch?.lineWidth ?? 0);
	}
	return stroke;
}

export function upperRim(g: FaceGeometry) {
	return rimReach(g, -1) + g.eyeW * (g.browThick + 0.1) + 0.008;
}

/** Furthest edge of any active rim, in feature units from the eye line.
 * Budget the entire look range and thickest stroke so speech never follows gaze. */
export function rimReach(g: FaceGeometry, direction: -1 | 1): number {
	let edge = Number.NEGATIVE_INFINITY;
	for (const a of g.accessories) {
		if (a.type !== "glasses" || a.enabled === false) continue;
		const travel = g.eyeH * (1 + Math.abs(g.breathAmt)) * 0.2 * clamp(a.followEyes ?? 0.5, 0, 1);
		edge = Math.max(edge, direction * a.anchor.y + lensHeight(g, a) + travel + maxRimStroke(a) / 2);
	}
	return edge;
}

export function mouthRoom(g: FaceGeometry): number {
	return Math.max(0, g.mouthY - g.eyeY - rimReach(g, 1));
}
