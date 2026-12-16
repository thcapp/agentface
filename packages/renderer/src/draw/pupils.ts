import type { PupilShape } from "../types.js";

export function drawPupilShape(ctx: CanvasRenderingContext2D, shape: PupilShape, px: number, py: number, pr: number): void {
	ctx.beginPath();
	switch (shape) {
		case "slit": {
			// Vertical narrow ellipse
			ctx.ellipse(px, py, pr * 0.3, pr, 0, 0, Math.PI * 2);
			break;
		}
		case "star": {
			const points = 4;
			for (let i = 0; i <= points * 2; i++) {
				const angle = (i * Math.PI) / points - Math.PI / 2;
				const r = i % 2 === 0 ? pr : pr * 0.4;
				const x = px + Math.cos(angle) * r;
				const y = py + Math.sin(angle) * r;
				if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			break;
		}
		case "heart": {
			const s = pr;
			ctx.moveTo(px, py + s * 0.6);
			ctx.bezierCurveTo(px - s * 0.05, py + s * 0.2, px - s, py + s * 0.05, px - s, py - s * 0.2);
			ctx.bezierCurveTo(px - s, py - s * 0.7, px, py - s * 0.5, px, py - s * 0.1);
			ctx.bezierCurveTo(px, py - s * 0.5, px + s, py - s * 0.7, px + s, py - s * 0.2);
			ctx.bezierCurveTo(px + s, py + s * 0.05, px + s * 0.05, py + s * 0.2, px, py + s * 0.6);
			break;
		}
		case "diamond": {
			ctx.moveTo(px, py - pr);
			ctx.lineTo(px + pr * 0.7, py);
			ctx.lineTo(px, py + pr);
			ctx.lineTo(px - pr * 0.7, py);
			break;
		}
		case "cross": {
			const w = pr * 0.3;
			ctx.moveTo(px - w, py - pr);
			ctx.lineTo(px + w, py - pr);
			ctx.lineTo(px + w, py - w);
			ctx.lineTo(px + pr, py - w);
			ctx.lineTo(px + pr, py + w);
			ctx.lineTo(px + w, py + w);
			ctx.lineTo(px + w, py + pr);
			ctx.lineTo(px - w, py + pr);
			ctx.lineTo(px - w, py + w);
			ctx.lineTo(px - pr, py + w);
			ctx.lineTo(px - pr, py - w);
			ctx.lineTo(px - w, py - w);
			break;
		}
		case "ring": {
			// Donut — outer circle then inner circle (counterclockwise for cutout)
			ctx.arc(px, py, pr, 0, Math.PI * 2);
			ctx.moveTo(px + pr * 0.5, py);
			ctx.arc(px, py, pr * 0.5, 0, Math.PI * 2, true);
			break;
		}
		case "flower": {
			// 4-petal clover
			const petalR = pr * 0.55;
			const dist = pr * 0.35;
			for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
				ctx.moveTo(px + dx * dist + petalR, py + dy * dist);
				ctx.arc(px + dx * dist, py + dy * dist, petalR, 0, Math.PI * 2);
			}
			break;
		}
		case "spiral": {
			// Simple spiral approximation — stroked, not filled
			const turns = 2.5;
			const steps = 60;
			for (let i = 0; i <= steps; i++) {
				const t = i / steps;
				const angle = t * turns * Math.PI * 2;
				const r = pr * t;
				const x = px + Math.cos(angle) * r;
				const y = py + Math.sin(angle) * r;
				if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			ctx.lineWidth = pr * 0.15;
			ctx.stroke();
			ctx.beginPath(); // reset so fill doesn't happen
			return; // exit early since we stroked instead of filling
		}
		case "none":
			return; // no pupil drawn
		default: {
			shape satisfies "circle";
			ctx.arc(px, py, pr, 0, Math.PI * 2);
			break;
		}
	}
	ctx.closePath();
	ctx.fill();
}
