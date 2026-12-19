import type { CurrentState, FaceGeometry, FaceState } from "../types.js";
import { inkTravel } from "./eyes.js";

const ORBIT = 0.03;
const GAP = 0.015;
const DOT = 0.009;

// Bound the moving eyelid, rather than chasing individual animation frames.
function eyeTop(g: FaceGeometry, width: number, height: number, sleep: boolean) {
	const style = g.eyeRightOverride.style || g.eyeStyle;
	const lid = height * 0.24 + width * 0.075; // slope * .4, plus the round stroke cap
	const open = height * (sleep ? 0.15 : 1.5);
	switch (style) {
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
function cueAnchor(g: FaceGeometry, sleep: boolean, roomRight: number, roomAbove: number) {
	const scale = Math.max(1, g.eyeScaleMin, g.eyeScaleMax);
	const width = Math.min(g.eyeSpacing * 0.85, g.eyeW * scale);
	const height = g.eyeH * scale * (1 + Math.max(0, g.breathAmt));
	const hasBrow = g.browRenderer !== "none" || Object.keys(g.browRendererByState).length > 0
		|| Object.keys(g.browRendererByEmotion).length > 0;
	const lashes = g.eyelashStyle !== "none";
	const browPad = hasBrow ? g.eyeW * (g.browThick + Math.max(0, -g.browMin) * 0.1) : 0;
	const ink = (g.eyeRightOverride.style || g.eyeStyle) === "ink";
	const half = Math.max(width * (lashes ? 1.15 : 1.075), width * 0.85 + browPad)
		+ (ink ? (sleep ? 0 : inkTravel(g)) + width * 0.17 : 0);
	let edge = g.eyeSpacing + half;
	let glasses = false;
	for (const a of g.accessories) {
		if (a.type !== "glasses" || a.enabled === false) continue;
		glasses = true;
		const lens = a.anchor.x + g.eyeSpacing + (a.frameWidth ?? g.eyeW * 2.15);
		let stroke = a.lineWidth ?? 0.01;
		for (const patches of [a.stateOverrides, a.emotionOverrides]) {
			if (patches) for (const p of Object.values(patches)) stroke = Math.max(stroke, p?.lineWidth ?? 0);
		}
		edge = Math.max(edge, lens + (a.bridgeWidth ?? 0.03) + stroke * 0.5 + g.eyeW * 0.2);
	}

	const x = sleep ? 0.16 : 0.2;
	const y = sleep ? -0.09 : -0.16;
	const pad = GAP + (sleep ? 0 : ORBIT + DOT);
	const right = Math.max(x, edge + pad);
	// Guard alert bounce (1.06), tilt (.08 rad) and the whole glyph trail.
	const maxX = Math.min(0.46, roomRight / 1.06 - 0.04) - (sleep ? 0.12 : ORBIT + DOT);
	const minY = (sleep ? 0.15 : ORBIT + DOT) + 0.04 + Math.abs(g.breathY) - roomAbove / 1.06;
	if (minY > y) return null;
	const sideFits = right <= maxX;
	if (!hasBrow && !lashes && !glasses) {
		const rim = g.eyeY - eyeTop(g, width, height, sleep) - (ink ? 0.09 : 0);
		// Keep the original pose if clear. Compact a raised orbit on a narrow forehead.
		const orbit = !sleep && y + pad > rim ? 0.022 : ORBIT;
		const top = Math.min(y, rim - pad + (ORBIT - orbit));
		if (x <= maxX && top >= Math.max(-0.38, minY) && (!sideFits || y - top < right - x)) {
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
): void {
	const sleep = activeState === "sleeping";
	const working = activeState === "working";
	if (!sleep && !working && activeState !== "thinking") return;
	if (sleep ? c.lidTop >= 0.15 : c.pulse <= 0.01) return;

	const anchor = cueAnchor(G, sleep, roomRight, cy / unit);
	if (!anchor) return;
	const originX = cx + unit * anchor.x;
	const originY = cy + breathY + unit * anchor.y;
	const time = reducedMotion ? 0 : stateTime;
	ctx.save();
	ctx.fillStyle = G.featureColor;
	if (sleep) {
		const ph = time * 0.5;
		for (let i = 0; i < 3; i++) {
			const p = ((ph + i * 0.5) % 2) / 2;
			ctx.globalAlpha = 0.7 * (1 - p);
			ctx.font = `bold ${unit * (0.03 + p * 0.02)}px sans-serif`;
			ctx.fillText("z", originX + p * unit * 0.09, originY - p * unit * 0.12);
		}
	} else {
		ctx.globalAlpha = c.pulse * (working ? 0.5 : 0.6);
		const count = working ? 4 : 3;
		for (let i = 0; i < count; i++) {
			const a = time * (working ? 2 : 1.5) + i * (Math.PI * 2 / count);
			const r = working ? 0.007 : DOT * (1 - i * 0.15);
			ctx.beginPath();
			ctx.arc(originX + Math.cos(a) * unit * anchor.orbit,
				originY + Math.sin(a) * unit * anchor.orbit, unit * r, 0, Math.PI * 2);
			ctx.fill();
		}
	}
	ctx.restore();
}
