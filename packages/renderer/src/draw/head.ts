import { drawArt } from "./character-art.js";
import { headHeight } from "../head-fit.js";
import { headPath } from "./head-paths.js";
import type { CurrentState, FaceGeometry } from "../types.js";
import { pathRoundedRect } from "./shared.js";

export function drawHeadLayer(
	current: CurrentState,
	ctx: CanvasRenderingContext2D,
	unit: number,
	cx: number,
	cy: number,
	breathY: number,
	geom: FaceGeometry,
	fillColor: string,
): void {
	const shape = geom.headShape;
	if (shape === "fullscreen") return;
	const hw = Math.max(1, unit * geom.headW);
	const hh = Math.max(1, unit * headHeight(shape, geom.headH, !!geom.headArt));
	const hy = cy + unit * geom.headY + breathY;
	if (geom.headArt) {
		ctx.save();
		ctx.translate(cx, hy);
		ctx.scale(hw / 200, hh / 200);
		drawArt(ctx, geom.headArt, fillColor, current);
		ctx.restore();
		return;
	}

	let outline: Path2D | undefined;
	ctx.beginPath();
	switch (shape) {
		case "circle":
		case "oval":
			ctx.ellipse(cx, hy, hw * 0.5, hh * 0.5, 0, 0, Math.PI * 2);
			break;
		case "pill":
		case "rounded": {
			const radius = shape === "pill" ? Math.min(hw, hh) * 0.5 : unit * geom.headRadius;
			pathRoundedRect(ctx, cx - hw * 0.5, hy - hh * 0.5, hw, hh, radius);
			break;
		}
		default:
			// Transform the points, not the pen. A tall head still has a uniform stroke.
			outline = new Path2D();
			outline.addPath(headPath(shape), { a: hw / 200, d: hh / 200, e: cx, f: hy });
	}
	ctx.fillStyle = fillColor;
	if (outline) ctx.fill(outline);
	else ctx.fill();

	if (geom.headStrokeW > 0 && geom.headStrokeColor) {
		ctx.lineWidth = Math.max(1, unit * geom.headStrokeW);
		ctx.strokeStyle = geom.headStrokeColor;
		ctx.save();
		ctx.lineJoin = "round";
		if (outline) ctx.stroke(outline);
		else ctx.stroke();
		ctx.restore();
	}
}
