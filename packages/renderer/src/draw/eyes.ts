import { isEyeMark } from "../options.js";
import type { CurrentState, FaceGeometry } from "../types.js";
import { drawEyeShape, getEyeSpecularBounds } from "./eye-shapes.js";
import { drawInkLashes } from "./eyelashes.js";
import { drawPupilShape, fittedPupilSpot } from "./pupils.js";
import { clamp } from "./shared.js";
import { computeSpecularCenter, drawSpecularShape, fitInkMark, inkPupilRadius } from "./speculars.js";

/** Where one eye sits this frame, in pixels. Brows, lashes and blush hang off it. */
export interface EyeFrame {
	/** -1 for the left eye, 1 for the right. */
	side: number;
	unit: number;
	ink: boolean;
	mark: boolean;
	browLift: number;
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
	anchorY: number,
	eyeSpacing: number,
	baseEyeW: number,
	baseEyeH: number,
	geom: FaceGeometry,
): EyeFrame {
	const override = side < 0 ? geom.eyeLeftOverride : geom.eyeRightOverride;
	const style = override.style ?? geom.eyeStyle;
	const ink = style === "ink";
	const mark = isEyeMark(style);
	const ex = cx + eyeSpacing * side;
	let eyeY = anchorY;
	const eScale = side === -1 ? c.eyeScaleL : c.eyeScaleR;
	const rawEw = baseEyeW * eScale;
	const maxEw = eyeSpacing * 0.85; // allow large eyes (kawaii), prevent actual overlap
	const ew = Math.min(rawEw, maxEw);
	const eyeScaleClamp = rawEw > 0 ? ew / rawEw : 1;
	const eh = baseEyeH * eScale * eyeScaleClamp;
	const wink = side === -1 ? c.winkL : c.winkR;
	let effectiveLid = c.lidTop * (1 - wink);
	if (ink && !geom.lockEyes) {
		// Ink marks hold their place for a gaze: sliding the whole eye reads wrong once it
		// squints, tilts or winks. Only a raised brow shifts them.
		const framed = geom.accessories.some(a => a.type === "glasses" && a.enabled !== false);
		const spread = (c.browRight - c.browLeft) * side;
		eyeY -= Math.min(unit * (framed ? 0.012 : 0.025), baseEyeH * 0.18) * spread;
		effectiveLid *= clamp(1 + spread * 0.26, 0.56, 1.23);
		if (framed) effectiveLid = Math.min(effectiveLid, 1.06);
	}
	// The capsule and stroked marks reach higher than the usual oval. Keep
	// brows clear without moving them on every blink or changing authored offsets.
	const browLift = mark || style === "pill" ? Math.min(ew * 0.55, eh * 0.36) : 0;
	const openH = (mark ? Math.min(ew, eh) : eh) * Math.max(0.02, effectiveLid);
	// Squint amount: compress bottom of eye for Duchenne smile
	const squishFactor = 1 - c.squint * 0.7;
	const bottomH = openH * squishFactor;
	return { side, unit, ink, mark, browLift, ex, eyeY, ew, eh, openH, bottomH, effectiveLid, baseEyeW, baseEyeH };
}

export function drawEye(ctx: CanvasRenderingContext2D, eye: EyeFrame, c: CurrentState, G: FaceGeometry, pixel = 0): void {
	const { side, ex, eyeY, ew, eh, openH, bottomH, effectiveLid, baseEyeW, baseEyeH, ink } = eye;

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

	const slope = side < 0 ? c.eyeSlopeL : c.eyeSlopeR;
	const lidInk = Math.min(ew * 0.54, pixel * 0.92);
	const pill = eyeStyle === "pill" && effectiveLid > 0.08;
	if (ink || pill) {
		// Keep the highlight, pupil and closing lid in the same local frame.
		ctx.save();
		ctx.translate(ex, eyeY);
		ctx.rotate(-side * slope * (ink ? 1.04 : 0.6));
		ctx.translate(-ex, -eyeY);
	}
	if (ink || effectiveLid > 0.08) {
		// Open eye — draw shape then clip pupil/specular layers inside it
		ctx.save();
		ctx.beginPath();
		const closing = ink ? clamp(1 - effectiveLid / 0.25, 0, 1) : 0;
		// A wink lifts the lid; sleeping lets both lids hang softly.
		const bend = clamp(1 - c.squint * 3 - (side < 0 ? c.winkL : c.winkR) * 2, -1, 1);
		const bow = Math.min(ew, eh * 0.5) * bend * 0.55 * closing;
		drawEyeShape(ctx, eyeStyle, ex, eyeY, ew, openH, bottomH, slope, side, bow, closing);
		if (eye.mark) {
			ctx.lineJoin = ctx.lineCap = "round";
			ctx.lineWidth = ew * (0.15 + 0.24 * Math.min(1, effectiveLid));
			ctx.strokeStyle = eyeFill;
			ctx.stroke();
			ctx.restore();
			return;
		}
		ctx.fillStyle = eyeFill;
		ctx.fill();
		if (closing > 0) {
			ctx.lineJoin = "round";
			ctx.lineWidth = Math.max(lidInk, ew * 0.29 * G.inkScale) * closing;
			ctx.strokeStyle = eyeStroke;
			ctx.stroke();
		}
		// Hardware clip — pupil/specular pixels cannot render outside the eye path
		ctx.clip();

		if (effectiveLid > 0.25) {
			const { xRadius, topRadius, bottomRadius } = getEyeSpecularBounds(eyeStyle, ew, openH, bottomH, slope);
			const height = topRadius + bottomRadius;
			const show = c.pupilShow ?? 1;
			if (G.pupilEnabled && show > 0.01) {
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
				const fading = show < 0.999;
				if (fading) {
					ctx.save();
					ctx.globalAlpha *= show;
				}
				const fitted = ink ? null : fittedPupilSpot(eyeStyle, ew, openH, bottomH, G.pupilSize, sx, sy, c.lookX, c.lookY, follow);
				if (ink) {
					const r = Math.max(0, Math.min(prx, height * 0.33, inkPupilRadius(ew, openH, bottomH, slope)));
					const dy = height * ((sy - 0.5) * 0.35 + c.lookY * 0.14 * follow);
					const pos = fitInkMark(ew, openH, bottomH, slope, px - ex, (bottomRadius - topRadius) / 2 + dy, r, r);
					drawPupilShape(ctx, pupilShape, ex + pos.x, eyeY + pos.y, r);
				} else if (fitted) {
					drawPupilShape(ctx, pupilShape, ex + fitted.x, eyeY + fitted.y, Math.max(1, fitted.r));
				} else {
					drawPupilShape(ctx, pupilShape, px, py, Math.max(1, Math.min(prx, pry)));
				}
				if (fading) ctx.restore();
			}
			if (G.specularEnabled && G.specularAlpha > 0) {
				const yRadius = Math.min(topRadius, bottomRadius);
				// Shape-aware specular size responds to true eye contour bounds.
				let srx = Math.min(baseEyeW * specSize, xRadius * 0.35);
				let sry = Math.min(baseEyeH * specSize, yRadius * 0.45, xRadius * 0.3);
				if (ink) {
					srx = Math.max(0, Math.min(ew * specSize, ew * 0.32, height * 0.18));
					sry = Math.min(srx * 1.16, height * 0.2);
					if (specShape !== "circle") sry = srx;
				}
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
					slope,
				);
				ctx.save();
				ctx.globalAlpha = clamp(G.specularAlpha, 0, 1) * (ink ? clamp((effectiveLid - 0.25) * 5, 0, 1) : 1);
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
		const slopeAmt = slope * eh * 0.4;
		ctx.beginPath();
		ctx.moveTo(ex - ew, eyeY + slopeAmt * side);
		// Collapse a capsule to its rounded centerline rather than switching to a hairline arc.
		ctx.quadraticCurveTo(ex, eyeY + (eyeStyle === "pill" ? 0 : eh * 0.3), ex + ew, eyeY - slopeAmt * side);
		ctx.lineWidth = Math.max(lidInk, ew * (eyeStyle === "pill" ? 0.32 : 0.15));
		ctx.lineCap = "round";
		ctx.strokeStyle = eyeStroke;
		ctx.stroke();
	}
	if (ink || pill) {
		if (ink && G.eyelashStyle !== "none" && effectiveLid > 0.25) {
			drawInkLashes(ctx, G.eyelashStyle, eye, slope, eyeStroke);
		}
		ctx.restore();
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
