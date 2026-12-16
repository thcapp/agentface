import type { EyelashStyle } from "../types.js";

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
