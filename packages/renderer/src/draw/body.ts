import { bodyFrame, shoulders } from "../body-fit.js";
import { clamp } from "../math.js";
import type { CurrentState, FaceGeometry } from "../types.js";
import { drawArm } from "./body-arms.js";
import { drawHoodie, drawOveralls } from "./body-cozy.js";
import { drawCub, drawDino } from "./body-creature.js";
import { drawRover, drawRocket } from "./body-hardware.js";
import { drawBud, drawCloak } from "./body-magic.js";
import type { BodyPaint } from "./body-paint.js";
import { mixColor } from "./color.js";
import { pathRoundedRect } from "./shared.js";

export { computeAutoBodyOffsetY, featureBottomY } from "../body-fit.js";
const illustrated = {
	rover: drawRover, rocket: drawRocket, cub: drawCub, dino: drawDino,
	hoodie: drawHoodie, overalls: drawOveralls, cloak: drawCloak, bud: drawBud,
};

function torso(ctx: CanvasRenderingContext2D, g: FaceGeometry, p: BodyPaint) {
	const w = g.bodyW;
	const h = g.bodyH;
	ctx.beginPath();
	switch (g.bodyShape) {
		case "trapezoid":
			ctx.moveTo(-w * .23, -h * .5);
			ctx.lineTo(w * .23, -h * .5);
			ctx.quadraticCurveTo(w * .32, -h * .5, w * .36, -h * .32);
			ctx.lineTo(w * .49, h * .35);
			ctx.quadraticCurveTo(w * .52, h * .49, w * .38, h * .49);
			ctx.lineTo(-w * .38, h * .49);
			ctx.quadraticCurveTo(-w * .52, h * .49, -w * .49, h * .35);
			ctx.lineTo(-w * .36, -h * .32);
			ctx.quadraticCurveTo(-w * .32, -h * .5, -w * .23, -h * .5);
			break;
		case "blob":
			ctx.moveTo(0, -h * .5);
			ctx.bezierCurveTo(-w * .36, -h * .5, -w * .49, -h * .23, -w * .49, h * .09);
			ctx.bezierCurveTo(-w * .49, h * .54, -w * .29, h * .54, -w * .06, h * .45);
			ctx.bezierCurveTo(w * .15, h * .36, w * .35, h * .58, w * .46, h * .28);
			ctx.bezierCurveTo(w * .6, -h * .04, w * .25, -h * .5, 0, -h * .5);
			break;
		case "capsule":
		case "roundedRect":
			pathRoundedRect(ctx, -w / 2, -h / 2, w, h, g.bodyShape === "capsule" ? Math.min(w, h) / 2 : g.bodyRadius);
			break;
		default:
			ctx.scale(w / 200, h / 200);
			illustrated[g.bodyShape](ctx, p);
			return;
	}
	ctx.closePath();
	const material = ctx.createLinearGradient(-.2 * w, -.42 * h, .18 * w, .47 * h);
	material.addColorStop(0, p.light);
	material.addColorStop(.4, p.fill);
	material.addColorStop(1, p.shade);
	ctx.fillStyle = material;
	ctx.fill();
	ctx.strokeStyle = p.ink;
	ctx.lineWidth = Math.min(.013, w * .046);
	ctx.stroke();
	// A small, readable mark, even when the body has no other features.
	ctx.fillStyle = p.accent;
	ctx.beginPath();
	switch (g.bodyShape) {
		case "capsule":
			ctx.ellipse(0, -h * .045, w * .255, h * (.23 + .035 * p.voice), 0, 0, Math.PI * 2);
			break;
		case "trapezoid":
			ctx.moveTo(-w * .34, h * .24);
			ctx.quadraticCurveTo(0, h * .32, w * .34, h * .24);
			ctx.lineTo(w * .36, h * .35);
			ctx.quadraticCurveTo(0, h * .43, -w * .36, h * .35);
			ctx.closePath();
			break;
		case "roundedRect":
			pathRoundedRect(ctx, -w * .29, -h * .16, w * .58, h * .32, w * .09);
			break;
		case "blob":
			ctx.ellipse(-w * .15, h * .09, w * .19, h * .15, -.45, 0, 2 * Math.PI);
			ctx.moveTo(w * .18, -.1 * h);
			ctx.ellipse(w * .095, -h * .1, w * .075, h * .085, -.45, 0, 2 * Math.PI);
			break;
	}
	ctx.fill();
}

function joints(ctx: CanvasRenderingContext2D, g: FaceGeometry, p: BodyPaint) {
	if (g.bodyShouldersEnabled && g.bodyShouldersThick) {
		const { x, y, tip, t } = shoulders(g);
		ctx.beginPath();
		ctx.moveTo(0, y);
		ctx.quadraticCurveTo(-x * .85, y, -x, tip);
		ctx.moveTo(0, y);
		ctx.quadraticCurveTo(x * .85, y, x, tip);
		ctx.strokeStyle = p.ink;
		ctx.lineWidth = t;
		ctx.stroke();
		ctx.strokeStyle = p.shade;
		ctx.lineWidth = t * .67;
		ctx.stroke();
	}
	if (g.bodyNeckEnabled && g.bodyNeckH && g.bodyNeckW) {
		const w = g.bodyNeckW;
		const h = g.bodyNeckH;
		const y = g.bodyNeckOffsetY - h / 2;
		ctx.beginPath();
		pathRoundedRect(ctx, -w / 2, y, w, Math.max(h, -g.bodyH * .3 - y), Math.min(h, w) * .34);
		ctx.fillStyle = g.bodyNeckColor;
		ctx.fill();
		ctx.strokeStyle = p.ink;
		ctx.lineWidth = .008;
		ctx.stroke();
	}
}

export function drawBody(
	ctx: CanvasRenderingContext2D, unit: number, cx: number, cy: number, breathY: number,
	current: CurrentState, g: FaceGeometry, reduced: boolean, outputScale = 1,
): void {
	if (!g.bodyEnabled || !unit) return;
	const { x, y, tilt, ground } = bodyFrame(g, current, breathY / unit, reduced);
	const pose = current.bodyPose;
	const paint: BodyPaint = {
		fill: g.bodyFillColor, ink: g.bodyStrokeColor, accent: g.bodyAccentColor,
		light: mixColor(g.bodyFillColor, "#FFFCE0", .48),
		shade: mixColor(g.bodyFillColor, g.bodyStrokeColor, .42),
		breath: reduced ? 0 : current.breathe * 2 - 1,
		pulse: current.pulse, look: current.lookX,
		energy: clamp(Math.max(0, pose?.left ?? 0, pose?.right ?? 0), 0, 1),
		voice: reduced ? 0 : (pose?.voice ?? 0), sleep: pose?.sleep ?? 0,
		detail: Math.min(g.bodyW, g.bodyH) * unit * outputScale >= 48,
		shoulders: g.bodyShouldersEnabled && g.bodyShouldersThick > 0,
	};

	ctx.save();
	ctx.translate(cx, cy);
	ctx.scale(unit, unit);
	ctx.lineJoin = ctx.lineCap = "round";
	if (g.bodyShadowAlpha > 0) {
		ctx.save();
		ctx.globalAlpha *= g.bodyShadowAlpha;
		ctx.fillStyle = g.bodyShadowColor;
		ctx.beginPath();
		ctx.ellipse(x - Math.sin(tilt) * g.bodyH / 2, ground, g.bodyW * .56, g.bodyH * .082, 0, 0, Math.PI * 2);
		ctx.fill();
		ctx.restore();
	}
	ctx.translate(x, y);
	ctx.rotate(tilt);
	if (g.bodyArmsEnabled) {
		for (const side of [-1, 1]) {
			ctx.save();
			ctx.scale(side, 1);
			drawArm(ctx, g, paint, (side === 1 ? pose?.right : pose?.left) ?? 0);
			ctx.restore();
		}
	}
	joints(ctx, g, paint);
	torso(ctx, g, paint);
	ctx.restore();
}
