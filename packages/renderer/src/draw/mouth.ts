import { drawExpressiveMouth } from "../expressive-mouth.js";
import type { CurrentState, FaceEmotion, FaceGeometry, FaceState, MouthStyle, TargetState } from "../types.js";
import { pathRoundedRect } from "./shared.js";

/**
 * Draw the mouth path for a given style.
 * All styles produce a path at (mx, my) with half-width mw and openness open.
 * The path is NOT begun or closed by this function — the caller manages beginPath/closePath.
 */
function drawMouthShape(
	ctx: CanvasRenderingContext2D,
	style: Exclude<MouthStyle, "curve" | "none" | "storybook" | "equalizer" | "grill">,
	mx: number, my: number, mw: number, open: number,
): void {
	switch (style) {
		case "cat": {
			// W-shaped cat mouth (3 humps)
			ctx.moveTo(mx - mw, my);
			ctx.lineTo(mx - mw * 0.3, my + open * 0.5);
			ctx.lineTo(mx, my - open * 0.2);
			ctx.lineTo(mx + mw * 0.3, my + open * 0.5);
			ctx.lineTo(mx + mw, my);
			if (open > 0.02) {
				ctx.lineTo(mx + mw * 0.3, my + open * 0.8);
				ctx.lineTo(mx, my + open * 0.3);
				ctx.lineTo(mx - mw * 0.3, my + open * 0.8);
			}
			break;
		}
		case "slit": {
			// Thin horizontal line, minimal opening
			ctx.moveTo(mx - mw, my);
			ctx.lineTo(mx + mw, my);
			if (open > 0.02) {
				ctx.lineTo(mx + mw * 0.8, my + open * 0.4);
				ctx.lineTo(mx - mw * 0.8, my + open * 0.4);
			}
			break;
		}
		case "zigzag": {
			// Jagged line
			const segs = 6;
			ctx.moveTo(mx - mw, my);
			for (let i = 1; i <= segs; i++) {
				const x = mx - mw + (2 * mw * i) / segs;
				const y = my + (i % 2 === 0 ? -1 : 1) * open * 0.3 + (i % 2 === 0 ? -1 : 1) * mw * 0.05;
				ctx.lineTo(x, y);
			}
			break;
		}
		case "pixel": {
			const step = mw * 0.4;
			const h = Math.max(open * 0.55, mw * 0.18);
			for (let i = -2; i <= 2; i++) {
				const y = my - (Math.abs(i) === 2 ? step * 0.5 : 0);
				ctx.rect(mx + (i - 0.42) * step, y - h / 2, step * 0.84, h);
			}
			break;
		}
		case "circle": {
			// Small "o" mouth
			const r = Math.max(mw * 0.25, open * 0.3);
			ctx.arc(mx, my + open * 0.2, r, 0, Math.PI * 2);
			break;
		}
		case "fang": {
			// Cut a notch out of the top edge so the tooth reads at thumbnail size.
			ctx.moveTo(mx - mw, my);
			ctx.quadraticCurveTo(mx - mw * 0.5, my + mw * 0.12, mx + mw * 0.18, my + mw * 0.1);
			ctx.lineTo(mx + mw * 0.31, my + mw * 0.26);
			ctx.lineTo(mx + mw * 0.42, my + mw * 0.07);
			ctx.lineTo(mx + mw, my);
			ctx.quadraticCurveTo(mx, my + open + mw * 0.6, mx - mw, my);
			break;
		}
		case "smirk": {
			// Asymmetric curve — right side higher
			ctx.moveTo(mx - mw, my + mw * 0.02);
			ctx.quadraticCurveTo(mx - mw * 0.3, my + open * 0.5, mx, my);
			ctx.quadraticCurveTo(mx + mw * 0.5, my - mw * 0.06, mx + mw, my - mw * 0.04);
			if (open > 0.02) {
				ctx.quadraticCurveTo(mx + mw * 0.3, my + open * 0.4, mx, my + open * 0.3);
				ctx.quadraticCurveTo(mx - mw * 0.3, my + open * 0.7, mx - mw, my + mw * 0.02);
			}
			break;
		}
		case "wave": {
			// Wobbly multi-curve line
			ctx.moveTo(mx - mw, my);
			ctx.bezierCurveTo(mx - mw * 0.5, my - mw * 0.06, mx - mw * 0.2, my + mw * 0.06, mx, my);
			ctx.bezierCurveTo(mx + mw * 0.2, my - mw * 0.06, mx + mw * 0.5, my + mw * 0.06, mx + mw, my);
			if (open > 0.02) {
				ctx.bezierCurveTo(mx + mw * 0.5, my + open * 0.5, mx - mw * 0.5, my + open * 0.5, mx - mw, my);
			}
			break;
		}
		default:
			style satisfies never;
	}
}

export function resolveMouthRenderer(
	geom: FaceGeometry,
	state: FaceState,
	emotion: FaceEmotion,
	emotionSecondary: FaceEmotion,
	emotionBlend: number,
): "fill" | "line" {
	const stateRenderer = geom.mouthRendererByState[state];
	const primaryEmotionRenderer = geom.mouthRendererByEmotion[emotion];
	const secondaryEmotionRenderer = emotionBlend >= 0.5
		? geom.mouthRendererByEmotion[emotionSecondary]
		: undefined;

	// "fill" should always win over line when multiple sources apply.
	if (stateRenderer === "fill" || primaryEmotionRenderer === "fill" || secondaryEmotionRenderer === "fill") {
		return "fill";
	}
	if (stateRenderer === "line") return "line";
	if (primaryEmotionRenderer === "line") return "line";
	if (secondaryEmotionRenderer === "line") return "line";
	return geom.mouthRenderer;
}

export function drawMouth(
	ctx: CanvasRenderingContext2D,
	c: CurrentState,
	G: FaceGeometry,
	target: TargetState,
	activeState: FaceState,
	unit: number,
	cx: number,
	mouthCY: number,
	pixel = 0,
): void {
	const mouthW = unit * G.mouthW * (1 + c.mouthWidth * 0.4);
	const smile = c.happiness;
	const asym = c.mouthAsymmetry;
	const asymL = -asym * unit * 0.03;
	const asymR = asym * unit * 0.03;
	const openness = c.mouthOpen;
	const waviness = c.confusion;

	const smileOffset = smile * unit * -0.04;
	const wavyAmt = waviness * unit * 0.025;
	const smileCurve = smile * unit * 0.06;

	const lx = cx - mouthW * 0.85;
	const rx = cx + mouthW * 0.85;
	const ly = mouthCY + smileOffset + asymL;
	const ry = mouthCY + smileOffset + asymR;

	// Per-feature mouth colors (fall back to shared featureColor)
	const mouthFill = G.mouthFillColor || G.featureColor;
	const mouthStroke = G.mouthStrokeColor || G.featureColor;

	const mouthRenderer = resolveMouthRenderer(
		G,
		target.articulating ? "speaking" : activeState,
		target.emotion,
		target.emotionSecondary,
		target.emotionBlend,
	);
	const useLineMouth = mouthRenderer === "line";
	const mStyle = G.mouthStyle;

	if (mStyle === "grill") {
		// Punch slots through one housing so the head paint shows through, even over artwork.
		const w = mouthW * 0.85;
		const h = Math.min(w * 0.32, unit * 0.034) + Math.min(w * 0.48, unit * 0.06) * openness;
		const count = w < 6 * pixel ? 3 : 5;
		const step = w * 1.64 / count;
		ctx.save();
		ctx.translate(cx, mouthCY + smileOffset * 0.48);
		ctx.rotate(asym * 0.15);
		ctx.beginPath();
		pathRoundedRect(ctx, -w, -h, 2 * w, 2 * h, h * 0.86);
		for (let i = 0; i < count; i++) {
			const x = (i - (count - 1) / 2) * step;
			const slot = h * 0.62;
			pathRoundedRect(ctx, x - step * 0.28, -slot, step * 0.56, slot * 2, step * 0.28);
		}
		ctx.fillStyle = useLineMouth ? mouthStroke : mouthFill;
		ctx.fill("evenodd");
		ctx.restore();
	} else if (mStyle === "storybook" || mStyle === "equalizer") {
		let room = Number.POSITIVE_INFINITY;
		if (mStyle === "storybook") {
			for (const a of G.accessories) {
				if (a.type !== "glasses" || a.enabled === false) continue;
				const frame = G.eyeY + a.anchor.y + (a.frameHeight ?? G.eyeH * 1.7);
				const travel = G.eyeH * 0.2 * (a.followEyes ?? 0.5);
				room = Math.min(room, G.mouthY - frame - travel - (a.lineWidth ?? 0.01) / 2 - 0.034);
			}
		}
		drawExpressiveMouth(ctx, mStyle, c, cx, mouthCY, unit, mouthW, useLineMouth, mouthStroke, G.inkScale, room, pixel / unit);
	} else if (mStyle !== "curve" && mStyle !== "none") {
		// Non-default mouth shapes — use drawMouthShape helper
		const mouthOpenPx = openness * unit * 0.14 + unit * 0.016;
		ctx.beginPath();
		drawMouthShape(ctx, mStyle, cx, mouthCY + smileOffset, mouthW * 0.85, mouthOpenPx);
		if (useLineMouth) {
			const lineW = unit * (0.01 + openness * 0.015);
			ctx.lineWidth = lineW;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.strokeStyle = mouthStroke;
			ctx.stroke();
		} else {
			ctx.closePath();
			ctx.fillStyle = mouthFill;
			ctx.fill();
		}
	} else if (mStyle === "none") {
		// No mouth — skip drawing
	} else if (useLineMouth) {
		// LINE MODE — stroked curve, original MVP style.
		// Openness increases curve deflection + line width, not fill height.
		const deflection = smileCurve + openness * unit * 0.08;
		const lineW = unit * (0.01 + openness * 0.015);
		// Spend the extra ink below the original smile, away from glasses.
		const extra = Math.max(0, pixel * 0.9 - lineW);
		ctx.beginPath();
		ctx.moveTo(lx, ly + extra);
		ctx.bezierCurveTo(
			cx - mouthW * 0.3, mouthCY + deflection + wavyAmt + extra,
			cx + mouthW * 0.3, mouthCY + deflection - wavyAmt + extra,
			rx, ry + extra,
		);
		ctx.lineWidth = lineW + extra;
		ctx.lineCap = "round";
		ctx.strokeStyle = mouthStroke;
		ctx.stroke();
	} else {
		// FILL MODE — filled bezier shape (default curve)
		const smileThickness = Math.abs(smile) * unit * 0.012;
		const baseThickness = unit * 0.016;
		const mH = baseThickness + smileThickness + openness * unit * 0.14;

		const topCpLY = mouthCY + smileCurve - mH * 0.15 + wavyAmt * 0.8;
		const topCpRY = mouthCY + smileCurve - mH * 0.15 - wavyAmt * 0.8;
		const botCpRY = mouthCY + mH * 1.6 - wavyAmt * 0.5;
		const botCpLY = mouthCY + mH * 1.6 + wavyAmt * 0.5;

		ctx.beginPath();
		ctx.moveTo(lx, ly);
		ctx.bezierCurveTo(cx - mouthW * 0.3, topCpLY, cx + mouthW * 0.3, topCpRY, rx, ry);
		ctx.bezierCurveTo(cx + mouthW * 0.3, botCpRY, cx - mouthW * 0.3, botCpLY, lx, ly);
		ctx.closePath();
		ctx.fillStyle = mouthFill;
		ctx.fill();
	}
}
