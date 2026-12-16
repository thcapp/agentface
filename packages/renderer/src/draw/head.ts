import { drawArt } from "../character-art.js";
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
	const hh = Math.max(1, unit * geom.headH);
	const hy = cy + unit * geom.headY + breathY;
	if (geom.headArt) {
		ctx.save();
		ctx.translate(cx, hy);
		ctx.scale(hw / 200, hh / 200);
		drawArt(ctx, geom.headArt, fillColor, current);
		ctx.restore();
		return;
	}

	ctx.beginPath();
	switch (shape) {
		case "circle":
		case "oval": {
			ctx.ellipse(cx, hy, hw * 0.5, hh * 0.5, 0, 0, Math.PI * 2);
			break;
		}
		case "squircle": {
			const hx2 = cx;
			const hy2 = hy;
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			const k = 0.85;
			ctx.moveTo(hx2, hy2 - shh);
			ctx.bezierCurveTo(hx2 + shw * k, hy2 - shh, hx2 + shw, hy2 - shh * k, hx2 + shw, hy2);
			ctx.bezierCurveTo(hx2 + shw, hy2 + shh * k, hx2 + shw * k, hy2 + shh, hx2, hy2 + shh);
			ctx.bezierCurveTo(hx2 - shw * k, hy2 + shh, hx2 - shw, hy2 + shh * k, hx2 - shw, hy2);
			ctx.bezierCurveTo(hx2 - shw, hy2 - shh * k, hx2 - shw * k, hy2 - shh, hx2, hy2 - shh);
			ctx.closePath();
			break;
		}
		case "hexagon": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			for (let i = 0; i < 6; i++) {
				const angle = (i * Math.PI) / 3 - Math.PI / 2;
				const px = cx + Math.cos(angle) * shw;
				const py = hy + Math.sin(angle) * shh;
				if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
			}
			ctx.closePath();
			break;
		}
		case "diamond": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			ctx.moveTo(cx, hy - shh);
			ctx.lineTo(cx + shw, hy);
			ctx.lineTo(cx, hy + shh);
			ctx.lineTo(cx - shw, hy);
			ctx.closePath();
			break;
		}
		case "egg": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			ctx.moveTo(cx, hy - shh);
			ctx.bezierCurveTo(cx + shw * 1.1, hy - shh, cx + shw * 1.1, hy, cx + shw * 0.75, hy + shh * 0.4);
			ctx.bezierCurveTo(cx + shw * 0.5, hy + shh, cx + shw * 0.1, hy + shh, cx, hy + shh);
			ctx.bezierCurveTo(cx - shw * 0.1, hy + shh, cx - shw * 0.5, hy + shh, cx - shw * 0.75, hy + shh * 0.4);
			ctx.bezierCurveTo(cx - shw * 1.1, hy, cx - shw * 1.1, hy - shh, cx, hy - shh);
			ctx.closePath();
			break;
		}
		case "pill": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			const pr = Math.min(shw, shh);
			ctx.moveTo(cx - shw + pr, hy - shh);
			ctx.lineTo(cx + shw - pr, hy - shh);
			ctx.arc(cx + shw - pr, hy, pr, -Math.PI / 2, Math.PI / 2);
			ctx.lineTo(cx - shw + pr, hy + shh);
			ctx.arc(cx - shw + pr, hy, pr, Math.PI / 2, -Math.PI / 2);
			ctx.closePath();
			break;
		}
		case "shield": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			ctx.moveTo(cx - shw, hy - shh * 0.3);
			ctx.quadraticCurveTo(cx - shw, hy - shh, cx, hy - shh);
			ctx.quadraticCurveTo(cx + shw, hy - shh, cx + shw, hy - shh * 0.3);
			ctx.lineTo(cx + shw, hy + shh * 0.2);
			ctx.quadraticCurveTo(cx + shw * 0.5, hy + shh, cx, hy + shh);
			ctx.quadraticCurveTo(cx - shw * 0.5, hy + shh, cx - shw, hy + shh * 0.2);
			ctx.closePath();
			break;
		}
		case "cloud": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			const bumps = 8;
			for (let i = 0; i <= bumps; i++) {
				const angle = (i / bumps) * Math.PI * 2 - Math.PI / 2;
				const bumpR = 1 + Math.sin(i * 2.5) * 0.08;
				const px = cx + Math.cos(angle) * shw * bumpR;
				const py = hy + Math.sin(angle) * shh * bumpR;
				if (i === 0) {
					ctx.moveTo(px, py);
				} else {
					const prevAngle = ((i - 1) / bumps) * Math.PI * 2 - Math.PI / 2;
					const cpx = cx + Math.cos((prevAngle + angle) / 2) * shw * 1.1;
					const cpy = hy + Math.sin((prevAngle + angle) / 2) * shh * 1.1;
					ctx.quadraticCurveTo(cpx, cpy, px, py);
				}
			}
			ctx.closePath();
			break;
		}
		case "octagon": {
			const shw = hw * 0.5;
			const shh = hh * 0.5;
			for (let i = 0; i < 8; i++) {
				const angle = (i * Math.PI) / 4 - Math.PI / 8;
				const px = cx + Math.cos(angle) * shw;
				const py = hy + Math.sin(angle) * shh;
				if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
			}
			ctx.closePath();
			break;
		}
		default: {
			shape satisfies "rounded";
			const r = Math.max(0, Math.min(unit * geom.headRadius, hw * 0.5, hh * 0.5));
			pathRoundedRect(ctx, cx - hw * 0.5, hy - hh * 0.5, hw, hh, r);
		}
	}
	ctx.fillStyle = fillColor;
	ctx.fill();

	if (geom.headStrokeW > 0 && geom.headStrokeColor) {
		ctx.lineWidth = Math.max(1, unit * geom.headStrokeW);
		ctx.strokeStyle = geom.headStrokeColor;
		ctx.stroke();
	}
}
