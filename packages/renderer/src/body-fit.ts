import { headBottom } from "./head-fit.js";
import { clamp, softLimit } from "./math.js";
import type { CurrentState, FaceGeometry } from "./types.js";

/** Lowest point the eyes or a fully open, frowning mouth can reach. */
export function featureBottomY(g: FaceGeometry): number {
	const eyeScale = clamp(g.eyeScaleMax, 0.5, 2.2);
	return Math.max(g.eyeY + g.eyeH * eyeScale * 1.45, g.mouthY + 0.03 + Math.max(0, g.mouthOpenMax) * 0.16);
}

/** Right arm in torso coordinates. Reflect it about x=0 for the left. */
export function armPose(g: FaceGeometry, lift: number) {
	const t = g.bodyArmsThick;
	const sx = g.bodyW * (g.bodyShape === "trapezoid" || g.bodyShape === "capsule" ? .32 : .37);
	const sy = -g.bodyH * .255;
	const k = clamp(lift * g.bodyMotionGesture, -.8, 1.32);
	const spread = Math.max(0, g.bodyArmsSpread + k * Math.min(g.bodyH * .26, .11));
	// On a downward gesture the elbow folds inward. Do not lengthen the arm
	// through the floor as a linear extrapolation of the raised pose would do.
	const drop = g.bodyArmsDrop - Math.max(0, k) * Math.min(g.bodyH * .59, .227)
		+ Math.max(0, -k) * Math.max(0, Math.min(g.bodyH * .14, g.bodyH * .57 - g.bodyArmsDrop - t * .5));
	const bend = g.bodyArmsStyle === "line" ? 0 : g.bodyArmsBend;
	const cx = sx + spread * .48 + bend * (1 - Math.max(0, k) * .28);
	const cy = sy + drop * .45 + k * .035;
	const r = (g.bodyArmsStyle === "line" || g.bodyArmsStyle === "arc" ? .5 : .86) * t;
	return { sx, sy, cx, cy, x: sx + spread, y: sy + drop, t, r };
}

/** Aim along the forearm, not the last tangent: it can collapse at full reach. */
export function wristAngle({ sx, sy, cx, cy, x, y, t }: ReturnType<typeof armPose>) {
	const dx = (cx - sx) * .38 + (x - cx) * .62;
	const dy = (cy - sy) * .38 + (y - cy) * .62;
	// A broad paw can hide more of the curve than a narrow cuff. Keep at
	// least one palm of forward reach so a near-vertical lift rolls gently.
	return Math.atan2(dy, Math.max(t * .65, dx));
}

export function shoulders(g: FaceGeometry) {
	const t = g.bodyShouldersThick;
	const y = -g.bodyH * .355;
	return { x: g.bodyShouldersW * .5, y, tip: y + g.bodyShouldersSlope, t };
}

function hasNeck(g: FaceGeometry) {
	return g.bodyNeckEnabled && g.bodyNeckW > 0 && g.bodyNeckH > 0;
}

function torsoBounds(g: FaceGeometry, lifts: readonly number[] = [-1, 1]) {
	const shoulder = shoulders(g);
	let x = g.bodyW / 2 + .007;
	let top = -g.bodyH / 2 - .007;
	let bottom = g.bodyH / 2 + .007;
	if (g.bodyShouldersEnabled && shoulder.t > 0) {
		x = Math.max(x, shoulder.x + shoulder.t / 2);
		top = Math.min(top, shoulder.y - shoulder.t / 2, shoulder.tip - shoulder.t / 2);
		bottom = Math.max(bottom, shoulder.tip + shoulder.t / 2);
	}
	if (hasNeck(g)) {
		x = Math.max(x, g.bodyNeckW / 2 + .005);
		top = Math.min(top, g.bodyNeckOffsetY - g.bodyNeckH / 2 - .005);
		bottom = Math.max(bottom, g.bodyNeckOffsetY + g.bodyNeckH / 2 + .005);
	}
	if (g.bodyArmsEnabled && g.bodyArmsThick > 0 && g.bodyArmsStyle !== "none") {
		// Hand travel is monotone. The whole curve stays inside its control hull.
		for (const lift of lifts) {
			const a = armPose(g, lift);
			x = Math.max(x, Math.max(a.x, Math.abs(a.cx)) + a.r);
			top = Math.min(top, Math.min(a.sy, a.cy, a.y) - a.r);
			bottom = Math.max(bottom, Math.max(a.sy, a.cy, a.y) + a.r);
		}
	}
	return { x, top, bottom };
}

function centerY(g: FaceGeometry, top: number) {
	if (g.headShape === "fullscreen") {
		return Math.max(g.bodyAnchorY, featureBottomY(g) + .06 - top);
	}
	// Keep the seam fixed when changing the silhouette or moving the head.
	// An authored anchor can lengthen a neck, but never detach it.
	const chin = headBottom(g);
	const neck = hasNeck(g);
	const snug = chin + g.bodyH / 2 - Math.min(g.bodyH * .3, neck ? .016 : .035);
	const far = neck ? chin - g.bodyNeckOffsetY + g.bodyNeckH / 2 - .018 : snug;
	return clamp(g.bodyAnchorY, snug, Math.max(snug, far));
}

export function computeAutoBodyOffsetY(g: FaceGeometry): number {
	return g.bodyEnabled ? centerY(g, g.headShape === "fullscreen" ? torsoBounds(g).top : 0) - g.bodyAnchorY : 0;
}

function shiftLimit(g: FaceGeometry) {
	// On a pointed chin even a modest lean can walk a small neck off the tip.
	if (g.headShape === "fullscreen") return g.bodyMaxShiftX;
	return Math.min(g.bodyMaxShiftX, hasNeck(g) ? g.bodyNeckW * .35 : g.bodyW * .22);
}

/** Stable composition and the extra space needed only in motion. */
export function bodyLayout(g: FaceGeometry) {
	const { x, top, bottom } = torsoBounds(g);
	const y = centerY(g, top);
	const shadow = g.bodyShadowAlpha > 0 ? g.bodyW * .56 : 0;
	const base = shadow ? g.bodyH * .557 : 0;
	const width = Math.max(x, shadow);
	const bounds = {
		minX: g.bodyAnchorX - width, maxX: g.bodyAnchorX + width,
		minY: y + top, maxY: y + Math.max(bottom, base),
	};
	// Match bodyFrame: the chin swings about the head, then the torso swings
	// about its collar. The shadow follows the foot, not the torso center.
	const free = g.headShape === "fullscreen";
	const breath = Math.abs(g.breathY);
	const joint = free ? 0 : Math.abs(headBottom(g)) + breath;
	const sway = g.bodyMotionIdleSwayRate ? g.bodyMotionIdleSway * .02 : 0;
	const sin = Math.sin(Math.min(.08 * g.bodyMotionTiltFollow + sway * .55, g.bodyMaxTilt));
	const padX = joint * 1.06 * Math.sin(.08) + Math.min(shiftLimit(g), .08 * g.bodyMotionWeightShift + sway);
	const padY = joint * .06 + (free ? 0 : breath)
		+ Math.min(g.bodyMaxShiftY, breath * g.bodyMotionBreathFollow + .03 * g.bodyMotionSpeakingBob);
	const swing = sin * (g.bodyH / 2 + Math.max(Math.abs(top), bottom));
	const full = padX + Math.max(x + swing, shadow + sin * g.bodyH);
	return {
		bounds,
		reach: {
			minX: g.bodyAnchorX - full, maxX: g.bodyAnchorX + full,
			minY: y + top - sin * x - padY, maxY: y + Math.max(bottom + sin * x + padY, base),
		},
	};
}

export function bodyBounds(g: FaceGeometry, pose?: CurrentState["bodyPose"]) {
	if (!pose) return bodyLayout(g).bounds;
	// A swatch crops around today's hands but keeps the same mount as the
	// live drawing. On a fullscreen face, the mount depends on *full* reach.
	const { x, top, bottom } = torsoBounds(g, [pose.left, pose.right]);
	const y = g.bodyAnchorY + computeAutoBodyOffsetY(g);
	const width = Math.max(x, g.bodyShadowAlpha > 0 ? g.bodyW * .56 : 0);
	return {
		minX: g.bodyAnchorX - width, maxX: g.bodyAnchorX + width,
		minY: y + top, maxY: y + Math.max(bottom, g.bodyShadowAlpha > 0 ? g.bodyH * .557 : 0),
	};
}

/** Follow the transformed chin, not the center of a bouncing head. Units are scene fractions. */
export function bodyFrame(g: FaceGeometry, c: CurrentState, breath: number, reduced: boolean) {
	const free = g.headShape === "fullscreen";
	const y = g.bodyAnchorY + computeAutoBodyOffsetY(g);
	const pose = c.bodyPose;
	const sway = !reduced && pose && g.bodyMotionIdleSwayRate ? Math.sin(pose.sway) * g.bodyMotionIdleSway * .02 * (1 - .8 * pose.sleep) : 0;
	const voice = reduced ? 0 : (pose?.voice ?? 0);
	const lean = c.lookX * g.bodyMotionWeightShift * .08 + sway;
	const tilt = softLimit(c.tilt * g.bodyMotionTiltFollow - sway * .55, -g.bodyMaxTilt, g.bodyMaxTilt);
	const seam = free ? 0 : headBottom(g);
	const joint = (seam + breath) * c.bounce;
	const chinX = free ? 0 : -Math.sin(c.tilt) * joint;
	const chinY = free ? 0 : Math.cos(c.tilt) * joint - seam - breath;
	const limit = shiftLimit(g);
	const dx = softLimit(lean, -limit, limit);
	const dy = softLimit(breath * g.bodyMotionBreathFollow - voice * g.bodyMotionSpeakingBob * .03,
		-g.bodyMaxShiftY, g.bodyMaxShiftY);
	const x = g.bodyAnchorX + chinX + dx - Math.sin(tilt) * g.bodyH / 2;
	return { x, y: y + chinY + dy, tilt, ground: y + g.bodyH * .475 };
}
