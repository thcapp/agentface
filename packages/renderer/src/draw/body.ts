import { softLimit } from "../math.js";
import { headBottom } from "../head-fit.js";
import type { CurrentState, FaceGeometry, FaceState } from "../types.js";
import { clamp, pathRoundedRect } from "./shared.js";

/** Lowest point the eyes or a fully open, frowning mouth can reach. */
export function featureBottomY(geom: FaceGeometry): number {
	const eyeScale = clamp(geom.eyeScaleMax, 0.5, 2.2);
	return Math.max(geom.eyeY + geom.eyeH * eyeScale * 1.45, geom.mouthY + 0.03 + Math.max(0, geom.mouthOpenMax) * 0.16);
}

/** Highest point of the resting body, relative to its center. */
function bodyTopY(geom: FaceGeometry): number {
	const h = Math.max(0.05, geom.bodyH);
	let top = -h * 0.52;
	if (geom.bodyNeckEnabled) top = Math.min(top, geom.bodyNeckOffsetY - geom.bodyNeckH * 0.5);
	if (geom.bodyShouldersEnabled) top = Math.min(top, -h * 0.5 + geom.bodyShouldersThick * 0.2 + Math.min(0, geom.bodyShouldersSlope));
	if (geom.bodyArmsEnabled && geom.bodyArmsStyle !== "none") {
		top = Math.min(top, -h * 0.24 + Math.min(0, geom.bodyArmsDrop) - geom.bodyArmsThick * 0.5);
	}
	return top;
}

/** How far to lower the body so a head overlaps it, or a bare face stays clear of it. */
export function computeAutoBodyOffsetY(geom: FaceGeometry): number {
	if (!geom.bodyEnabled) return 0;
	if (geom.headShape === "fullscreen") {
		// There is no chin to hide behind. Leave room for tilt, bounce and breathing.
		return Math.max(0, featureBottomY(geom) + 0.06 - (geom.bodyAnchorY + bodyTopY(geom)));
	}
	const bodyTop = geom.bodyAnchorY - Math.max(0.05, geom.bodyH) * 0.5;
	const desiredOverlap = geom.bodyNeckEnabled ? 0.03 : 0.018;
	const chin = headBottom(geom) - desiredOverlap;
	// Bring a distant neck up to the chin, but respect intentional spacing
	// while the neck still connects the two silhouettes.
	const neckTop = geom.bodyAnchorY + bodyTopY(geom);
	return chin < neckTop ? chin - neckTop : Math.max(0, chin - bodyTop);
}

export function drawBody(
	ctx: CanvasRenderingContext2D,
	unit: number,
	cx: number,
	cy: number,
	breathY: number,
	current: CurrentState,
	geom: FaceGeometry,
	activeState: FaceState,
	stateTime: number,
	reducedMotion: boolean,
): void {
	if (!geom.bodyEnabled) return;

	const motionMul = reducedMotion ? 0 : 1;
	const maxShiftX = Math.max(0, geom.bodyMaxShiftX) * unit;
	const maxShiftY = Math.max(0, geom.bodyMaxShiftY) * unit;
	const maxTilt = Math.max(0, geom.bodyMaxTilt);
	const idleSway = motionMul
		? Math.sin(stateTime * Math.max(0.1, geom.bodyMotionIdleSwayRate)) * unit * geom.bodyMotionIdleSway * 0.02
		: 0;
	const speakingBob = motionMul && activeState === "speaking"
		? current.amplitude * unit * geom.bodyMotionSpeakingBob * 0.03
		: 0;
	const shiftXRaw = current.lookX * unit * geom.bodyMotionWeightShift * 0.08 + idleSway;
	const shiftYRaw = breathY * geom.bodyMotionBreathFollow + speakingBob;
	const shiftX = maxShiftX > 0 ? softLimit(shiftXRaw, -maxShiftX, maxShiftX) : 0;
	const shiftY = maxShiftY > 0 ? softLimit(shiftYRaw, -maxShiftY, maxShiftY) : 0;
	const bodyTiltRaw = current.tilt * geom.bodyMotionTiltFollow;
	const bodyTilt = maxTilt > 0 ? softLimit(bodyTiltRaw, -maxTilt, maxTilt) : 0;
	const autoBodyOffsetY = computeAutoBodyOffsetY(geom);
	const bx = cx + unit * geom.bodyAnchorX + shiftX;
	const by = cy + unit * (geom.bodyAnchorY + autoBodyOffsetY) + shiftY;
	const bw = Math.max(1, unit * geom.bodyW);
	const bh = Math.max(1, unit * geom.bodyH);
	const rr = Math.max(0, Math.min(unit * geom.bodyRadius, bw * 0.5, bh * 0.5));

	ctx.save();
	ctx.translate(bx, by);
	ctx.rotate(bodyTilt);

	// Soft contact shadow to anchor the silhouette spatially.
	const shadowAlpha = clamp(geom.bodyShadowAlpha, 0, 1);
	if (shadowAlpha > 0.001) {
		ctx.save();
		ctx.globalAlpha = shadowAlpha;
		ctx.fillStyle = geom.bodyShadowColor;
		ctx.beginPath();
		ctx.ellipse(0, bh * 0.58, bw * 0.72, bh * 0.18, 0, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}

	if (geom.bodyShouldersEnabled) {
		const sw = Math.max(1, unit * geom.bodyShouldersW);
		const ss = unit * geom.bodyShouldersSlope;
		const st = Math.max(1, unit * geom.bodyShouldersThick);
		const sy = -bh * 0.5 + st * 0.2;
		ctx.beginPath();
		// Fall away evenly from the collar on both sides.
		const collar = sw * 0.14;
		ctx.moveTo(-sw * 0.5, sy + ss);
		ctx.lineTo(-collar, sy);
		ctx.lineTo(collar, sy);
		ctx.lineTo(sw * 0.5, sy + ss);
		ctx.lineTo(sw * 0.5, sy + ss + st);
		ctx.lineTo(collar, sy + st);
		ctx.lineTo(-collar, sy + st);
		ctx.lineTo(-sw * 0.5, sy + ss + st);
		ctx.closePath();
		ctx.fillStyle = geom.bodyStrokeColor;
		ctx.fill();
	}

	ctx.beginPath();
	switch (geom.bodyShape) {
		case "trapezoid": {
			const topW = bw * 0.68;
			ctx.moveTo(-topW * 0.5, -bh * 0.5);
			ctx.lineTo(topW * 0.5, -bh * 0.5);
			ctx.lineTo(bw * 0.5, bh * 0.5);
			ctx.lineTo(-bw * 0.5, bh * 0.5);
			ctx.closePath();
			break;
		}
		case "blob":
			ctx.moveTo(-bw * 0.42, -bh * 0.45);
			ctx.bezierCurveTo(-bw * 0.66, -bh * 0.18, -bw * 0.6, bh * 0.38, -bw * 0.2, bh * 0.5);
			ctx.bezierCurveTo(bw * 0.05, bh * 0.58, bw * 0.5, bh * 0.45, bw * 0.56, bh * 0.12);
			ctx.bezierCurveTo(bw * 0.62, -bh * 0.22, bw * 0.3, -bh * 0.56, -bw * 0.1, -bh * 0.52);
			ctx.closePath();
			break;
		case "roundedRect":
			pathRoundedRect(ctx, -bw * 0.5, -bh * 0.5, bw, bh, rr);
			break;
		default: {
			geom.bodyShape satisfies "capsule";
			const capsuleRadius = Math.min(rr || bw * 0.5, bw * 0.5, bh * 0.5);
			pathRoundedRect(ctx, -bw * 0.5, -bh * 0.5, bw, bh, capsuleRadius);
			break;
		}
	}
	ctx.fillStyle = geom.bodyFillColor;
	ctx.fill();
	ctx.lineWidth = Math.max(1, unit * 0.006);
	ctx.strokeStyle = geom.bodyStrokeColor;
	ctx.stroke();

	if (geom.bodyNeckEnabled) {
		const nw = Math.max(1, unit * geom.bodyNeckW);
		const nh = Math.max(1, unit * geom.bodyNeckH);
		const ny = unit * geom.bodyNeckOffsetY;
		ctx.beginPath();
		pathRoundedRect(ctx, -nw * 0.5, ny - nh * 0.5, nw, nh, Math.min(nw, nh) * 0.45);
		ctx.fillStyle = geom.bodyNeckColor;
		ctx.fill();
	}

	if (geom.bodyArmsEnabled && geom.bodyArmsStyle !== "none") {
		const spread = unit * geom.bodyArmsSpread;
		const drop = unit * geom.bodyArmsDrop;
		const bend = unit * geom.bodyArmsBend;
		const baseX = bw * 0.42;
		const baseY = -bh * 0.24;
		ctx.strokeStyle = geom.bodyArmsColor;
		ctx.lineWidth = Math.max(1, unit * geom.bodyArmsThick);
		ctx.lineCap = "round";
		for (const side of [-1, 1] as const) {
			const sx = side * baseX;
			const ex = side * (baseX + spread);
			const ey = baseY + drop;
			ctx.beginPath();
			ctx.moveTo(sx, baseY);
			if (geom.bodyArmsStyle === "line") {
				ctx.lineTo(ex, ey);
			} else {
				ctx.quadraticCurveTo(side * (baseX + spread * 0.48 + bend), baseY + drop * 0.45, ex, ey);
			}
			ctx.stroke();
		}
	}

	ctx.restore();
}
