import type { CurrentState, FaceGeometry, FaceState } from "../types.js";
import { featureFit } from "../head-fit.js";
import { maxRimStroke } from "./frames.js";
import { clamp } from "./shared.js";

const ORBIT = 0.03;
const GAP = 0.015;
const DOT = 0.009;

// Bound the moving eyelid, rather than chasing individual animation frames.
function eyeTop(g: FaceGeometry, width: number, height: number, sleep: boolean) {
	const style = g.eyeRightOverride.style || g.eyeStyle;
	const lid = height * 0.24 + width * 0.075; // slope * .4, plus the round stroke cap
	const open = height * (sleep ? 0.15 : 1.5);
	switch (style) {
		case "ink": {
			// Ink stays put during gaze. Only brow spread moves the mark;
			// its contour peaks at .43 of the aperture before the local tilt.
			const spread = g.lockEyes ? 0 : Math.abs(g.browMax - g.browMin);
			const lift = Math.min(0.025, g.eyeH * 0.18 * (1 + Math.max(0, g.breathAmt))) * spread;
			return lift + Math.max(width, open * 0.43 * 1.23);
		}
		case "dot": return Math.max(lid, Math.min(width, open));
		case "semicircle": return Math.max(lid, width);
		case "round": return Math.max(lid, Math.max(width, open) * 0.5);
		// Oval cubic: .55 * .75 at center plus at most .24 / (2 * sqrt(3)) from slope.
		case "oval": return Math.max(lid, open * 0.5);
		case "rectangle": return Math.max(lid, open * 1.24);
		default: return Math.max(lid, open);
	}
}

// The anchor follows the face, but must not jump between placements during a blink.
function cueAnchor(g: FaceGeometry, sleep: boolean, roomRight: number, roomAbove: number, fit: ReturnType<typeof featureFit>) {
	const scale = Math.max(1, g.eyeScaleMin, g.eyeScaleMax);
	const width = Math.min(g.eyeSpacing * 0.85, g.eyeW * scale);
	const height = g.eyeH * scale * (1 + Math.max(0, g.breathAmt));
	const hasBrow = g.browRenderer !== "none" || Object.keys(g.browRendererByState).length > 0
		|| Object.keys(g.browRendererByEmotion).length > 0;
	const lashes = g.eyelashStyle !== "none";
	const browPad = hasBrow ? g.eyeW * (g.browThick + Math.max(0, -g.browMin) * 0.1) : 0;
	const ink = (g.eyeRightOverride.style || g.eyeStyle) === "ink";
	const half = Math.max(width * (lashes ? 1.15 : 1.075), width * 0.85 + browPad)
		+ (ink ? width * 0.17 : 0);
	let edge = g.eyeSpacing + half;
	let center = g.eyeSpacing - half;
	let bridgeY = g.eyeY;
	let glasses = false;
	for (const a of g.accessories) {
		if (a.type !== "glasses" || a.enabled === false) continue;
		glasses = true;
		const stroke = maxRimStroke(a) / 2;
		const follow = 0.2 * clamp(a.followEyes ?? 0.5, 0, 1);
		const lens = (a.frameWidth ?? g.eyeW * 2.15) + stroke + g.eyeW * follow;
		edge = Math.max(edge, g.eyeSpacing + a.anchor.x + lens + (a.bridgeWidth ?? 0.03));
		center = Math.min(center, g.eyeSpacing - Math.abs(a.anchor.x) - lens);
		bridgeY = Math.min(bridgeY, g.eyeY + a.anchor.y - g.eyeH * follow - stroke);
	}

	const x = sleep ? 0.16 : 0.2;
	const y = sleep ? -0.09 : -0.16;
	const pad = GAP + (sleep ? 0 : ORBIT + DOT);
	const right = Math.max(x, edge + pad);
	// Guard alert bounce (1.06), tilt (.08 rad) and the whole glyph trail.
	const maxX = Math.min(0.46, roomRight / 1.06 - 0.04) - (sleep ? 0.12 : ORBIT + DOT);
	const minY = (sleep ? 0.15 : ORBIT + DOT) + 0.04 + Math.abs(g.breathY) - roomAbove / 1.06;
	if (minY > y) return null;
	const sideLimit = fit.half / fit.scale - (sleep ? 0.12 : ORBIT + DOT);
	const sideFits = right <= Math.min(maxX, sideLimit);
	// If the cue would straddle the outline, float it fully outside the
	// silhouette when the viewport allows. Reserve the entire trail.
	if (Number.isFinite(fit.half) && (!sideFits || (sleep && g.accessories.some(a => a.type === "wearable" && a.enabled !== false)))) {
		const outline = (g.headW + g.headStrokeW) / (2 * fit.scale);
		const side = Math.max(outline + pad, right);
		const limit = roomRight / 1.06 - 0.05 - (sleep ? 0.08 : ORBIT + DOT);
		if (side <= limit && g.eyeY >= minY) return { x: side, y: g.eyeY, orbit: ORBIT, compact: sleep };
	}
	// On a shaped face the temple may already extend to the outline. Use
	// the notch between the eyes, above any bridge and clear of the brim.
	if (!sideFits && (glasses || Number.isFinite(fit.half)) && center > 0.036) {
		const y = bridgeY - (sleep ? 0.027 : 0.05);
		if (y >= minY) return { x: sleep ? -0.022 : 0, y, orbit: 0.019, compact: true };
	}
	if (!hasBrow && !lashes && !glasses) {
		const rim = g.eyeY - eyeTop(g, width, height, sleep);
		// Keep the original pose if clear. Compact a raised orbit on a narrow forehead.
		const orbit = !sleep && y + pad > rim ? 0.022 : ORBIT;
		const top = Math.min(y, rim - pad + (ORBIT - orbit));
		// On raised eyes the side placement sits level with the pupil.
		// Prefer open space above it, provided the entire orbit fits.
		if (x <= maxX && top >= Math.max(-0.38, minY) && (!sideFits || y - top < right - x || g.eyeY < y + pad)) {
			return { x, y: top, orbit };
		}
	}
	if (sideFits) return { x: right, y, orbit: ORBIT };
	// Wide custom faces may leave room between the eyes. Never straddle a glasses bridge.
	const inner = Math.min(maxX, g.eyeSpacing - half - pad - (sleep ? 0.12 : 0));
	return !glasses && inner >= 0 ? { x: Math.min(x, inner), y, orbit: ORBIT } : null;
}

/** Small state cues beside the head: working and thinking dots, and sleeping z's. */
export function drawStateIndicators(
	ctx: CanvasRenderingContext2D,
	c: CurrentState,
	G: FaceGeometry,
	activeState: FaceState,
	stateTime: number,
	unit: number,
	cx: number,
	cy: number,
	breathY: number,
	roomRight: number,
	reducedMotion = false,
	articulating = false,
	fit = featureFit(G),
	pixel = 1,
): void {
	const sleep = activeState === "sleeping";
	const working = activeState === "working";
	// Readouts already have a built-in progress display.
	if (!sleep && G.mouthStyle === "readout" && !articulating) return;
	if (!sleep && !working && activeState !== "thinking") return;
	if (sleep ? c.lidTop >= 0.15 : c.pulse <= 0.01) return;

	const anchor = cueAnchor(G, sleep, roomRight, cy / unit, fit);
	if (!anchor) return;
	const originX = cx + unit * anchor.x;
	const originY = cy + breathY + unit * anchor.y;
	const time = reducedMotion ? 0 : stateTime;
	ctx.save();
	ctx.fillStyle = G.featureColor;
	if (sleep) {
		const ph = time * 0.5;
		const trail = anchor.compact ? 0.42 : 1;
		for (let i = 0; i < 3; i++) {
			const p = ((ph + i * 0.5) % 2) / 2;
			ctx.globalAlpha = 0.7 * (1 - p);
			ctx.font = `bold ${unit * (0.03 + p * 0.02)}px sans-serif`;
			ctx.fillText("z", originX + p * unit * 0.09 * trail, originY - p * unit * 0.12 * trail);
		}
	} else {
		ctx.globalAlpha = c.pulse * (working ? 0.5 : 0.6);
		const count = working ? 4 : 3;
		for (let i = 0; i < count; i++) {
			const a = time * (working ? 2 : 1.5) + i * (Math.PI * 2 / count);
			const r = working ? 0.007 : DOT * (1 - i * 0.15);
			const radius = Math.max(unit * r, Math.min(pixel * 0.8, unit * anchor.orbit * 0.45));
			ctx.beginPath();
			ctx.arc(originX + Math.cos(a) * unit * anchor.orbit,
				originY + Math.sin(a) * unit * anchor.orbit, radius, 0, Math.PI * 2);
			ctx.fill();
		}
	}
	ctx.restore();
}
