import type { CurrentState, FaceGeometry } from "../types.js";
import { drawEyeShape, getEyeSpecularBounds } from "./eye-shapes.js";
import { drawPupilShape } from "./pupils.js";
import { clamp } from "./shared.js";
import { computeSpecularCenter, drawSpecularShape } from "./speculars.js";

/** Where one eye sits this frame, in pixels. Brows, lashes and blush hang off it. */
export interface EyeFrame {
	/** -1 for the left eye, 1 for the right. */
	side: number;
	unit: number;
	ex: number;
	eyeY: number;
	/** Half-width, and half-height before the lid closes it. */
	ew: number;
	eh: number;
	/** Height above and below eyeY after lids and squint. */
	openH: number;
	bottomH: number;
	/** 0 closed, 1 open, including winks. */
	effectiveLid: number;
	baseEyeW: number;
	baseEyeH: number;
}

export function computeEyeFrame(
	side: number,
	c: CurrentState,
	unit: number,
	cx: number,
	eyeY: number,
	eyeSpacing: number,
	baseEyeW: number,
	baseEyeH: number,
): EyeFrame {
	const ex = cx + eyeSpacing * side;
	const eScale = side === -1 ? c.eyeScaleL : c.eyeScaleR;
	const rawEw = baseEyeW * eScale;
	const maxEw = eyeSpacing * 0.85; // allow large eyes (kawaii), prevent actual overlap
	const ew = Math.min(rawEw, maxEw);
	const eyeScaleClamp = rawEw > 0 ? ew / rawEw : 1;
	const eh = baseEyeH * eScale * eyeScaleClamp;
	const wink = side === -1 ? c.winkL : c.winkR;
	const effectiveLid = c.lidTop * (1 - wink);
	const openH = eh * Math.max(0.02, effectiveLid);
	// Squint amount: compress bottom of eye for Duchenne smile
	const squishFactor = 1 - c.squint * 0.7;
	const bottomH = openH * squishFactor;
	return { side, unit, ex, eyeY, ew, eh, openH, bottomH, effectiveLid, baseEyeW, baseEyeH };
}

export function drawEye(ctx: CanvasRenderingContext2D, eye: EyeFrame, c: CurrentState, G: FaceGeometry): void {
	const { side, ex, eyeY, ew, eh, openH, bottomH, effectiveLid, baseEyeW, baseEyeH } = eye;

	// Per-eye overrides (heterochromia, mixed styles)
	const override = side === -1 ? G.eyeLeftOverride : G.eyeRightOverride;
	const eyeStyle = override.style || G.eyeStyle;
	const pupilShape = override.pupilShape || G.pupilShape;
	const pupilColor = override.pupilColor || G.pupilColor;
	const specShape = override.specularShape || G.specularShape;
	const specSize = override.specularSize !== undefined ? override.specularSize : G.specularSize;

	// Per-feature eye colors (fall back to shared featureColor)
	const eyeFill = G.eyeFillColor || G.featureColor;
	const eyeStroke = G.eyeStrokeColor || G.featureColor;

	if (effectiveLid > 0.08) {
		// Open eye — draw shape then clip pupil/specular layers inside it
		ctx.save();
		ctx.beginPath();
		const slope = side === -1 ? c.eyeSlopeL : c.eyeSlopeR;
		drawEyeShape(ctx, eyeStyle, ex, eyeY, ew, openH, bottomH, slope, side);
		ctx.fillStyle = eyeFill;
		ctx.fill();
		// Hardware clip — pupil/specular pixels cannot render outside the eye path
		ctx.clip();

		if (effectiveLid > 0.25) {
			if (G.pupilEnabled) {
				const { xRadius, topRadius, bottomRadius } = getEyeSpecularBounds(eyeStyle, ew, openH, bottomH);
				const yRadius = Math.min(topRadius, bottomRadius);
				const prx = Math.min(ew * G.pupilSize, xRadius * 0.75);
				const pry = Math.min(openH * G.pupilSize, yRadius * 0.85, prx);
				const sx = clamp(G.pupilShiftX, 0, 1);
				const sy = clamp(G.pupilShiftY, 0, 1);
				const follow = clamp(G.pupilLookFollow, 0, 1);
				const px = ex - xRadius * 0.35 + sx * (xRadius * 0.7) + c.lookX * xRadius * 0.35 * follow;
				const py = eyeY - yRadius * 0.35 + sy * (yRadius * 0.7) + c.lookY * yRadius * 0.28 * follow;
				ctx.fillStyle = pupilColor;
				ctx.strokeStyle = pupilColor;
				const pr = Math.max(1, Math.min(prx, pry));
				drawPupilShape(ctx, pupilShape, px, py, pr);
			}
			if (G.specularEnabled && G.specularAlpha > 0) {
				const { xRadius, topRadius, bottomRadius } = getEyeSpecularBounds(eyeStyle, ew, openH, bottomH);
				const yRadius = Math.min(topRadius, bottomRadius);
				// Shape-aware specular size responds to true eye contour bounds.
				let srx = Math.min(baseEyeW * specSize, xRadius * 0.35);
				let sry = Math.min(baseEyeH * specSize, yRadius * 0.45, xRadius * 0.3);
				if (eyeStyle === "dot") {
					srx *= 0.85;
					sry *= 0.85;
				}
				const { x: sx, y: sy } = computeSpecularCenter(
					eyeStyle,
					ex,
					eyeY,
					ew,
					openH,
					bottomH,
					c.lookX,
					c.lookY,
					G.specularShiftX,
					G.specularShiftY,
					G.specularLookFollow,
					srx,
					sry,
				);
				ctx.save();
				ctx.globalAlpha = clamp(G.specularAlpha, 0, 1);
				ctx.beginPath();
				drawSpecularShape(ctx, eyeStyle, sx, sy, srx, sry, specShape);
				ctx.fillStyle = G.specularColor;
				ctx.fill();
				ctx.restore();
			}
		}
		if (G.eyelidRenderer === "cover") {
			const cover = clamp((1 - effectiveLid) * G.eyelidStrength, 0, 1);
			if (cover > 0.01) {
				const top = eyeY - openH;
				const height = (openH + bottomH) * cover;
				ctx.fillStyle = G.eyelidColor;
				ctx.fillRect(ex - ew, top, ew * 2, height);
			}
		}
		ctx.restore();
	} else {
		// Closed eye (line) — tilt endpoints to match slope
		const slope = side === -1 ? c.eyeSlopeL : c.eyeSlopeR;
		const slopeAmt = slope * eh * 0.4;
		ctx.beginPath();
		ctx.moveTo(ex - ew, eyeY + slopeAmt * side);
		ctx.quadraticCurveTo(ex, eyeY + eh * 0.3, ex + ew, eyeY - slopeAmt * side);
		ctx.lineWidth = ew * 0.15;
		ctx.lineCap = "round";
		ctx.strokeStyle = eyeStroke;
		ctx.stroke();
	}
}

export function drawBlush(ctx: CanvasRenderingContext2D, eye: EyeFrame, c: CurrentState, G: FaceGeometry): void {
	if (c.blushAlpha <= 0.02) return;
	const { side, ex, eyeY, ew, eh } = eye;
	ctx.save();
	ctx.globalAlpha = c.blushAlpha * G.blushAlpha;
	ctx.beginPath();
	ctx.ellipse(
		ex + ew * 0.2 * side, eyeY + eh * 1.0,
		ew * G.blushSize, ew * 0.35,
		0, 0, Math.PI * 2,
	);
	ctx.fillStyle = G.blushColor;
	ctx.fill();
	ctx.restore();
}

export function drawDebugOverlay(
	ctx: CanvasRenderingContext2D,
	ex: number,
	eyeY: number,
	ew: number,
	openH: number,
	bottomH: number,
	browY: number,
): void {
	ctx.save();
	ctx.strokeStyle = "rgba(255,255,255,0.25)";
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.rect(ex - ew, eyeY - openH, ew * 2, openH + bottomH);
	ctx.stroke();
	ctx.beginPath();
	ctx.moveTo(ex - ew, browY);
	ctx.lineTo(ex + ew, browY);
	ctx.stroke();
	ctx.beginPath();
	ctx.arc(ex, eyeY, 1.8, 0, Math.PI * 2);
	ctx.fillStyle = "rgba(255,255,255,0.5)";
	ctx.fill();
	ctx.restore();
}
