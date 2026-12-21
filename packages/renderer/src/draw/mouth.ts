import { drawExpressiveMouth } from "../expressive-mouth.js";
import { mouthRoom } from "./frames.js";
import { drawReadout } from "./readout.js";
import type { CurrentState, FaceEmotion, FaceGeometry, FaceState, MouthStyle, TargetState } from "../types.js";
import { clamp, pathRoundedRect } from "./shared.js";

/**
 * Draw the mouth path for a given style.
 * All styles produce a path at (mx, my) with half-width mw and openness open.
 * The path is NOT begun or closed by this function — the caller manages beginPath/closePath.
 */
function drawMouthShape(
	ctx: CanvasRenderingContext2D,
	style: Exclude<MouthStyle, "curve" | "cat" | "none" | "storybook" | "equalizer" | "grill" | "readout">,
	mx: number, my: number, mw: number, open: number, smile: number, ceiling: number,
): void {
	switch (style) {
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
			const h = Math.max(open * 0.82, mw * 0.18);
			const stepY = Math.round(Math.max(-2, Math.min(2, 0.8 + smile * 4))) * step * 0.5;
			const center = Math.max(my, ceiling + Math.max(stepY + mw * 0.09, h / 2));
			for (let i = -2; i <= 2; i++) {
				const side = Math.abs(i) === 2;
				const bar = side ? mw * 0.18 : h;
				const y = center - (side ? stepY : 0);
				ctx.rect(mx + (i - 0.42) * step, y - bar / 2, step * 0.84, bar);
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
			// Both edges follow the mood. Split the top parabola at x/w = .18
			// and .42 so the tooth stays attached and inside even on a frown.
			const lift = mw * clamp(0.065 + smile * 0.76, -0.38, 0.24) - open * 0.1;
			const gap = mw * 0.22 + open * 0.5;
			const edge = (u: number) => my + lift * (1 - u * u);
			ctx.moveTo(mx - mw, my);
			ctx.quadraticCurveTo(mx - mw * 0.41, my + lift * 1.18, mx + mw * 0.18, edge(0.18));
			ctx.lineTo(mx + mw * 0.31, edge(0.31) + Math.min(mw * 0.18, gap * 0.67));
			ctx.lineTo(mx + mw * 0.42, edge(0.42));
			ctx.quadraticCurveTo(mx + mw * 0.71, my + lift * 0.58, mx + mw, my);
			ctx.quadraticCurveTo(mx, my + (lift + gap) * 2, mx - mw, my);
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
	const corners = G.mouthStyle === "curve"
		? Math.max(smileOffset, unit * (0.014 - mouthRoom(G)) + Math.abs(asymL))
		: smileOffset;
	const ly = mouthCY + corners + asymL;
	const ry = mouthCY + corners + asymR;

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

	if (mStyle === "readout") {
		drawReadout(ctx, c, target.articulating ? "speaking" : activeState, cx, mouthCY, unit, mouthW, mouthStroke, pixel);
	} else if (mStyle === "grill") {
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
		drawExpressiveMouth(
			ctx, mStyle, c, cx, mouthCY, unit, mouthW, useLineMouth, mouthStroke, G.inkScale, mouthRoom(G), pixel / unit, G.mouthFillColor,
		);
	} else if (mStyle === "cat") {
		// The two cheek arcs meet at the nose. The inner halves are also the
		// roof of the opening, so neither a smile nor a frown detaches the jaw.
		const w = mouthW * 0.85;
		const y = mouthCY - smileOffset * 0.15;
		const arc = w * Math.max(-0.24, Math.min(0.42, 0.19 + smile * 0.54));
		const stroke = Math.max(Math.min(unit * 0.012, w * 0.23), pixel * 0.95);
		ctx.save();
		ctx.translate(cx, y);
		ctx.rotate(asym * 0.2);
		ctx.lineWidth = stroke;
		ctx.lineCap = ctx.lineJoin = "round";
		ctx.strokeStyle = mouthStroke;
		ctx.beginPath();
		ctx.moveTo(-w, 0);
		ctx.quadraticCurveTo(-w / 2, arc * 2, 0, 0);
		ctx.quadraticCurveTo(w / 2, arc * 2, w, 0);
		ctx.stroke();
		if (!useLineMouth && openness > 0) {
			// Match both roof quadratics at zero. As the jaw opens, ease the
			// center cusp into a round lip, never crossing the roof on a frown.
			const round = Math.min(1, openness * 4);
			const bottom = Math.max(arc, 0) * round + Math.min(unit * 0.1125, w * 1.5) * openness;
			const shoulder = arc + Math.max(0, bottom - arc) * round;
			ctx.beginPath();
			ctx.moveTo(-w / 2, arc);
			ctx.quadraticCurveTo(-w / 4, arc, 0, 0);
			ctx.quadraticCurveTo(w / 4, arc, w / 2, arc);
			ctx.quadraticCurveTo(w / 4, shoulder, 0, bottom);
			ctx.quadraticCurveTo(-w / 4, shoulder, -w / 2, arc);
			ctx.fillStyle = mouthFill;
			ctx.fill();
		}
		ctx.restore();
	} else if (mStyle !== "curve" && mStyle !== "none") {
		// Non-default mouth shapes — use drawMouthShape helper
		const mouthOpenPx = openness * unit * 0.14 + unit * 0.016;
		ctx.beginPath();
		const ceiling = mouthCY - unit * (mouthRoom(G) - (useLineMouth ? 0.017 : 0.008));
		drawMouthShape(ctx, mStyle, cx, mouthCY + smileOffset, mouthW * 0.85, mouthOpenPx, smile, ceiling);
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
		// Matching x controls and a positive gap give a separation of
		// 3*t*(1-t)*gap. A wide smile can no longer invert the two curves.
		const gap = Math.max(unit * 0.022, pixel * 1.3) + openness * Math.min(unit * 0.215, mouthW * 2.25);
		const mid = mouthCY + smileCurve * 0.76 - gap * 0.18;
		const topCpLY = mid + wavyAmt * 0.68;
		const topCpRY = mid - wavyAmt * 0.68;

		ctx.beginPath();
		ctx.moveTo(lx, ly);
		ctx.bezierCurveTo(cx - mouthW * 0.3, topCpLY, cx + mouthW * 0.3, topCpRY, rx, ry);
		ctx.bezierCurveTo(cx + mouthW * 0.3, topCpRY + gap, cx - mouthW * 0.3, topCpLY + gap, lx, ly);
		ctx.closePath();
		ctx.fillStyle = mouthFill;
		ctx.fill();
	}
}
