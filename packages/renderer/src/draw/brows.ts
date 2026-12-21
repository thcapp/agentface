import type { BrowRenderer, CurrentState, FaceEmotion, FaceGeometry, FaceState, TargetState } from "../types.js";
import type { EyeFrame } from "./eyes.js";
import { upperRim } from "./frames.js";

export function resolveBrowRenderer(
	geom: FaceGeometry,
	state: FaceState,
	emotion: FaceEmotion,
	emotionSecondary: FaceEmotion,
	emotionBlend: number,
): BrowRenderer {
	const stateRenderer = geom.browRendererByState[state];
	const primaryEmotionRenderer = geom.browRendererByEmotion[emotion];
	const secondaryEmotionRenderer = emotionBlend >= 0.5
		? geom.browRendererByEmotion[emotionSecondary]
		: undefined;
	return stateRenderer || primaryEmotionRenderer || secondaryEmotionRenderer || geom.browRenderer;
}

/** Preserve the brow's motion above the rim instead of pinning it to the lens. */
export function browPosition(eye: EyeFrame, c: CurrentState, g: FaceGeometry): number {
	const brow = eye.side === -1 ? c.browLeft : c.browRight;
	const lift = brow * g.browRange;
	const authored = eye.eh * g.browVert + eye.browLift + eye.unit * lift;
	const framed = upperRim(g) + Math.max(0, lift) * 0.6;
	// Ink eyes slide a little with brow spread, but their frames don't.
	const spread = eye.ink && !g.lockEyes ? (c.browRight - c.browLeft) * eye.side : 0;
	const anchor = eye.eyeY + spread * Math.min(eye.unit * 0.012, eye.baseEyeH * 0.18);
	return Math.min(eye.eyeY - authored, anchor - framed * eye.unit);
}

/** Draws one brow and returns its height, or null when the face has none. */
export function drawBrow(
	ctx: CanvasRenderingContext2D,
	eye: EyeFrame,
	c: CurrentState,
	G: FaceGeometry,
	target: TargetState,
	activeState: FaceState,
): number | null {
	const { side, ex, ew, unit, baseEyeW } = eye;
	const brow = side === -1 ? c.browLeft : c.browRight;
	const browRenderer = resolveBrowRenderer(
		G,
		activeState,
		target.emotion,
		target.emotionSecondary,
		target.emotionBlend,
	);
	if (browRenderer === "none") return null;
	const browFill = G.browColor || G.featureColor;
	const browY = browPosition(eye, c, G);
	const browThick = baseEyeW * (G.browThick + Math.max(0, -brow) * 0.1);
	const browTilt = browRenderer === "flat"
		? 0
		: (side === -1 ? 1 : -1) * c.confusion * 0.15;
	ctx.save();
	ctx.translate(ex, browY);
	ctx.rotate(browTilt);
	ctx.beginPath();
	switch (browRenderer) {
		case "flat": {
			ctx.moveTo(-ew * 0.85, 0);
			ctx.lineTo(ew * 0.85, 0);
			ctx.lineWidth = browThick;
			ctx.lineCap = "round";
			ctx.strokeStyle = browFill;
			ctx.stroke();
			break;
		}
		case "block": {
			const width = ew * 1.7;
			const height = Math.max(1, browThick * 0.9);
			ctx.rect(-width / 2, -height / 2, width, height);
			ctx.fillStyle = browFill;
			ctx.fill();
			break;
		}
		case "arch": {
			ctx.moveTo(-ew * 0.7, browThick * 0.3);
			ctx.quadraticCurveTo(0, -browThick * 0.8, ew * 0.7, browThick * 0.3);
			ctx.lineWidth = browThick;
			ctx.lineCap = "round";
			ctx.strokeStyle = browFill;
			ctx.stroke();
			break;
		}
		case "angled": {
			ctx.moveTo(-ew * 0.7, 0);
			ctx.lineTo(-ew * 0.1, -browThick * 0.6);
			ctx.lineTo(ew * 0.7, browThick * 0.2);
			ctx.lineWidth = browThick;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.strokeStyle = browFill;
			ctx.stroke();
			break;
		}
		case "thick": {
			const tw = browThick * 1.8;
			ctx.ellipse(0, 0, ew * 0.6, tw, 0, 0, Math.PI * 2);
			ctx.fillStyle = browFill;
			ctx.fill();
			break;
		}
		case "tapered": {
			const end = ew * side;
			const arch = browThick * 0.8 + brow * unit * G.browCurve;
			ctx.moveTo(-end * 0.63, -browThick * 0.55);
			ctx.quadraticCurveTo(end * 0.37, -arch - browThick, end, browThick * 0.2);
			ctx.quadraticCurveTo(end * 0.25, -arch * 0.52, -end * 0.63, browThick * 0.65);
			ctx.quadraticCurveTo(-end * 1.13, 0, -end * 0.63, -browThick * 0.55);
			ctx.fillStyle = browFill;
			ctx.fill();
			break;
		}
		case "dot": {
			ctx.arc(0, 0, browThick * 0.6, 0, Math.PI * 2);
			ctx.fillStyle = browFill;
			ctx.fill();
			break;
		}
		default: {
			browRenderer satisfies "line";
			ctx.moveTo(-ew * 0.85, 0);
			ctx.quadraticCurveTo(0, -unit * 0.02 - brow * unit * G.browCurve, ew * 0.85, 0);
			ctx.lineWidth = browThick;
			ctx.lineCap = "round";
			ctx.strokeStyle = browFill;
			ctx.stroke();
		}
	}
	ctx.restore();
	return browY;
}
