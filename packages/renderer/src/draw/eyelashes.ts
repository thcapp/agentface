import type { EyelashStyle } from "../types.js";
import { inkContour } from "./eye-shapes.js";
import type { EyeFrame } from "./eyes.js";

/** Follow the contour in the same rotated space as the ink eye. */
export function drawInkLashes(
	ctx: CanvasRenderingContext2D,
	style: EyelashStyle,
	eye: EyeFrame,
	slope: number,
	color: string,
) {
	const { side, ew, openH, bottomH, ex, eyeY, unit } = eye;
	const { top, bottom, seam } = inkContour(openH, bottomH, slope);
	const edge = (u: number, pole: number) => seam + (pole - seam) * Math.sqrt(1 - u * u);
	ctx.translate(ex, eyeY);
	ctx.globalAlpha *= Math.min(1, (eye.effectiveLid - 0.25) * 5);
	ctx.strokeStyle = color;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	if (style === "simple" || style === "spider") {
		ctx.lineWidth = unit * (style === "simple" ? 0.004 : 0.003);
		ctx.beginPath();
		for (let i = style === "simple" ? 2 : -2; i <= 2; i++) {
			const u = i * 0.4 * side;
			const y = edge(u, top);
			ctx.moveTo(ew * u, y);
			ctx.lineTo(ew * u * 1.34, y - openH * (style === "simple" ? 0.29 : 0.44));
		}
		ctx.stroke();
		return;
	}
	function arc(pole: number, span: number, weight: number) {
		const y = edge(span, pole);
		const x = ew * span * side;
		ctx.lineWidth = unit * weight;
		ctx.beginPath();
		ctx.moveTo(-x, y);
		ctx.quadraticCurveTo(0, 2 * pole - y, x, y);
		if (style === "wing") ctx.lineTo(ew * side * 1.33, y - openH * 0.21);
		ctx.stroke();
	}
	if (style !== "bottom") arc(top, 0.84, style === "thick" ? 0.008 : 0.006);
	if (style === "full" || style === "bottom") arc(bottom, 0.64, 0.003);
}

export function drawEyelash(
	ctx: CanvasRenderingContext2D,
	style: EyelashStyle,
	ex: number,
	eyeY: number,
	ew: number,
	eh: number,
	side: number,
	color: string,
	unit: number,
): void {
	if (style === "none") return;
	ctx.save();
	ctx.strokeStyle = color;
	ctx.lineCap = "round";

	switch (style) {
		case "simple": {
			// Short lines at outer corner
			ctx.lineWidth = unit * 0.004;
			const ox = ex + side * ew * 0.85;
			const oy = eyeY - eh * 0.5;
			ctx.beginPath();
			ctx.moveTo(ox, oy);
			ctx.lineTo(ox + side * ew * 0.2, oy - eh * 0.3);
			ctx.stroke();
			break;
		}
		case "thick": {
			// Bold line along top of eye
			ctx.lineWidth = unit * 0.008;
			ctx.beginPath();
			ctx.moveTo(ex - ew * 0.9, eyeY - eh * 0.45);
			ctx.quadraticCurveTo(ex, eyeY - eh * 0.7, ex + ew * 0.9, eyeY - eh * 0.45);
			ctx.stroke();
			break;
		}
		case "wing": {
			// Cat-eye wing at outer corner
			ctx.lineWidth = unit * 0.005;
			ctx.beginPath();
			ctx.moveTo(ex - ew * 0.8, eyeY - eh * 0.3);
			ctx.quadraticCurveTo(ex, eyeY - eh * 0.65, ex + ew * 0.9, eyeY - eh * 0.4);
			ctx.lineTo(ex + ew * 1.15, eyeY - eh * 0.7);
			ctx.stroke();
			break;
		}
		case "bottom": {
			// Subtle line under eye
			ctx.lineWidth = unit * 0.003;
			ctx.beginPath();
			ctx.moveTo(ex - ew * 0.6, eyeY + eh * 0.4);
			ctx.quadraticCurveTo(ex, eyeY + eh * 0.55, ex + ew * 0.6, eyeY + eh * 0.4);
			ctx.stroke();
			break;
		}
		case "full": {
			// Top thick + bottom subtle
			ctx.lineWidth = unit * 0.006;
			ctx.beginPath();
			ctx.moveTo(ex - ew * 0.9, eyeY - eh * 0.4);
			ctx.quadraticCurveTo(ex, eyeY - eh * 0.65, ex + ew * 0.9, eyeY - eh * 0.4);
			ctx.stroke();
			ctx.lineWidth = unit * 0.003;
			ctx.beginPath();
			ctx.moveTo(ex - ew * 0.6, eyeY + eh * 0.4);
			ctx.quadraticCurveTo(ex, eyeY + eh * 0.5, ex + ew * 0.6, eyeY + eh * 0.4);
			ctx.stroke();
			break;
		}
		case "spider": {
			// Long individual lash lines radiating from top
			ctx.lineWidth = unit * 0.003;
			const lashes = 5;
			for (let i = 0; i < lashes; i++) {
				const t = (i / (lashes - 1)) * 0.8 + 0.1;
				const lx = ex + (t - 0.5) * 2 * ew;
				const ly = eyeY - eh * 0.5;
				const angle = -Math.PI / 2 + (t - 0.5) * 0.8;
				ctx.beginPath();
				ctx.moveTo(lx, ly);
				ctx.lineTo(lx + Math.cos(angle) * eh * 0.5, ly + Math.sin(angle) * eh * 0.5);
				ctx.stroke();
			}
			break;
		}
		default:
			style satisfies never;
	}
	ctx.restore();
}
