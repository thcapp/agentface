import { armPose, wristAngle } from "../body-fit.js";
import type { FaceGeometry } from "../types.js";
import type { BodyPaint } from "./body-paint.js";

type Pen = CanvasRenderingContext2D;
function circle(ctx: Pen, x: number, y: number, r: number, fill: string) {
	ctx.beginPath();
	ctx.arc(x, y, r, 0, 2 * Math.PI);
	ctx.fillStyle = fill;
	ctx.fill();
}

/** Right side; the caller mirrors the local axes before drawing the left. */
export function drawArm(ctx: Pen, g: FaceGeometry, p: BodyPaint, lift: number) {
	const style = g.bodyArmsStyle;
	const arm = armPose(g, lift);
	const { sx, sy, cx, cy, x, y, t } = arm;
	if (style === "none" || !t) return;
	const cloth = g.bodyArmsColor;
	const thin = style === "line" || style === "arc";
	const joint = style === "joint";
	const leaf = style === "leaf";

	if (leaf) {
		// Taper the tip along the outward normal rather than rotating a fixed
		// stamp. The midrib follows the same shoulder and hand as a sleeve.
		const angle = Math.atan2(y - sy, x - sx);
		const nx = Math.sin(angle) * t;
		const ny = -Math.cos(angle) * t;
		const midX = (sx + x + cx * 2) / 4;
		const midY = (sy + y + cy * 2) / 4;
		ctx.beginPath();
		ctx.moveTo(sx, sy);
		ctx.bezierCurveTo(sx + nx * .8, sy + ny * .8, midX + nx * .7, midY + ny * .7, x, y);
		ctx.bezierCurveTo(midX - nx * .67, midY - ny * .67, sx - nx * .6, sy - ny * .6, sx, sy);
		ctx.fillStyle = cloth;
		ctx.fill();
		ctx.lineWidth = t * .135;
		ctx.strokeStyle = p.ink;
		ctx.stroke();
		ctx.beginPath();
		ctx.moveTo(sx, sy);
		ctx.quadraticCurveTo(midX, midY, x * .7 + sx * .3, y * .7 + sy * .3);
		ctx.lineWidth = t * .086;
		ctx.stroke();
		return;
	}

	ctx.beginPath();
	ctx.moveTo(sx, sy);
	if (style === "line") ctx.lineTo(x, y);
	else if (joint) {
		ctx.lineTo(cx, cy);
		ctx.lineTo(x, y);
	} else ctx.quadraticCurveTo(cx, cy, x, y);
	ctx.strokeStyle = thin ? cloth : p.ink;
	ctx.lineWidth = t;
	ctx.stroke();
	if (thin) return;
	ctx.strokeStyle = joint ? p.shade : cloth;
	ctx.lineWidth = t * .75;
	ctx.stroke();

	if (joint) {
		circle(ctx, cx, cy, t * .63, p.ink);
		circle(ctx, cx, cy, t * .44, cloth);
		if (p.detail) circle(ctx, cx, cy, t * .2, p.ink);
		circle(ctx, x, y, t * .83, p.ink);
		circle(ctx, x, y, t * .64, cloth);
		circle(ctx, x, y, t * .39, p.ink);
		circle(ctx, x, y, t * (.21 + p.voice * .06), p.accent);
		return;
	}

	ctx.translate(x, y);
	ctx.rotate(wristAngle(arm) - Math.PI / 2);
	ctx.scale(t, t);
	if (style === "sleeve") {
		// A mitten, thumb and ribbed cuff with the edge facing the hand.
		const mitten = g.bodyShape === "overalls" ? p.fill : p.accent;
		circle(ctx, 0, .29, .48, p.ink);
		circle(ctx, -.32, .14, .25, p.ink);
		circle(ctx, 0, .29, .36, mitten);
		circle(ctx, -.32, .14, .13, mitten);
		ctx.beginPath();
		ctx.moveTo(-.39, -.15);
		ctx.lineTo(.39, -.15);
		ctx.lineWidth = .36;
		ctx.strokeStyle = p.ink;
		ctx.stroke();
		ctx.strokeStyle = cloth;
		ctx.lineWidth = .17;
		ctx.stroke();
	} else {
		circle(ctx, 0, .1, .56, p.ink);
		circle(ctx, 0, .1, .435, cloth);
		if (p.detail) {
			for (const at of [-.14, .14]) {
				ctx.beginPath();
				ctx.moveTo(at, .35);
				ctx.lineTo(at, .53);
				ctx.lineWidth = .078;
				ctx.strokeStyle = p.ink;
				ctx.stroke();
			}
		}
	}
}
