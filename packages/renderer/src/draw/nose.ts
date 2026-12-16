import type { NoseStyle } from "../types.js";

export function drawNose(
	ctx: CanvasRenderingContext2D,
	style: NoseStyle,
	cx: number,
	ny: number,
	size: number,
	color: string,
	unit: number,
): void {
	if (style === "none") return;
	ctx.save();
	const s = size * unit;

	switch (style) {
		case "dot": {
			ctx.fillStyle = color;
			ctx.beginPath();
			ctx.arc(cx, ny, s * 0.06, 0, Math.PI * 2);
			ctx.fill();
			break;
		}
		case "line": {
			ctx.strokeStyle = color;
			ctx.lineWidth = unit * 0.004;
			ctx.lineCap = "round";
			ctx.beginPath();
			ctx.moveTo(cx, ny - s * 0.06);
			ctx.lineTo(cx, ny + s * 0.06);
			ctx.stroke();
			break;
		}
		case "triangle": {
			ctx.fillStyle = color;
			ctx.beginPath();
			ctx.moveTo(cx, ny - s * 0.05);
			ctx.lineTo(cx + s * 0.04, ny + s * 0.05);
			ctx.lineTo(cx - s * 0.04, ny + s * 0.05);
			ctx.closePath();
			ctx.fill();
			break;
		}
		case "L": {
			ctx.strokeStyle = color;
			ctx.lineWidth = unit * 0.004;
			ctx.lineCap = "round";
			ctx.beginPath();
			ctx.moveTo(cx, ny - s * 0.06);
			ctx.lineTo(cx, ny + s * 0.04);
			ctx.lineTo(cx + s * 0.035, ny + s * 0.04);
			ctx.stroke();
			break;
		}
		case "button": {
			ctx.fillStyle = color;
			ctx.globalAlpha = 0.5;
			ctx.beginPath();
			ctx.ellipse(cx, ny, s * 0.05, s * 0.035, 0, 0, Math.PI * 2);
			ctx.fill();
			break;
		}
		default:
			style satisfies never;
	}
	ctx.restore();
}
