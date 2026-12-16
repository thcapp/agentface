import type { FaceDecoration } from "../types.js";

export function drawDecorations(
	ctx: CanvasRenderingContext2D,
	unit: number,
	cx: number,
	eyeY: number,
	eyeSpacing: number,
	mouthCY: number,
	decorations: readonly FaceDecoration[],
): void {
	if (!decorations || decorations.length === 0) return;

	for (const deco of decorations) {
		if (!deco.enabled) continue;
		ctx.save();
		ctx.globalAlpha = deco.alpha;
		ctx.fillStyle = deco.color;
		const s = deco.size * unit;

		switch (deco.type) {
			case "freckles": {
				const cheekY = (eyeY + mouthCY) / 2;
				const offsets: [number, number][] = [[-0.6, -0.3], [-0.3, -0.5], [-0.5, 0.1], [0.6, -0.3], [0.3, -0.5], [0.5, 0.1]];
				for (const [dx, dy] of offsets) {
					ctx.beginPath();
					ctx.arc(cx + dx * eyeSpacing * 0.7, cheekY + dy * s * 2, s * 0.12, 0, Math.PI * 2);
					ctx.fill();
				}
				break;
			}
			case "tears": {
				for (const side of [-1, 1]) {
					const tx = cx + side * eyeSpacing * 0.5;
					const ty = eyeY + s * 1.5;
					ctx.beginPath();
					ctx.moveTo(tx, ty - s * 0.3);
					ctx.quadraticCurveTo(tx + s * 0.25, ty + s * 0.2, tx, ty + s * 0.4);
					ctx.quadraticCurveTo(tx - s * 0.25, ty + s * 0.2, tx, ty - s * 0.3);
					ctx.fill();
				}
				break;
			}
			case "stripes": {
				ctx.strokeStyle = deco.color;
				ctx.lineWidth = s * 0.08;
				ctx.lineCap = "round";
				for (const side of [-1, 1]) {
					const sx = cx + side * eyeSpacing * 0.6;
					const sy = (eyeY + mouthCY) * 0.5;
					for (let i = -1; i <= 1; i++) {
						ctx.beginPath();
						ctx.moveTo(sx - s * 0.3, sy + i * s * 0.2);
						ctx.lineTo(sx + s * 0.3, sy + i * s * 0.2);
						ctx.stroke();
					}
				}
				break;
			}
			case "sparkles": {
				const positions: [number, number][] = [[-0.7, -0.8], [0.8, -0.6], [-0.5, 0.3], [0.6, 0.2]];
				for (const [dx, dy] of positions) {
					const sx = cx + dx * eyeSpacing * 0.6;
					const sy = eyeY + dy * s * 2;
					const sr = s * 0.15;
					ctx.beginPath();
					for (let i = 0; i <= 8; i++) {
						const angle = (i * Math.PI) / 4 - Math.PI / 2;
						const r = i % 2 === 0 ? sr : sr * 0.3;
						const px = sx + Math.cos(angle) * r;
						const py = sy + Math.sin(angle) * r;
						if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
					}
					ctx.closePath();
					ctx.fill();
				}
				break;
			}
			case "hearts": {
				for (const side of [-1, 1]) {
					const hx = cx + side * eyeSpacing * 0.65;
					const hy = (eyeY + mouthCY) * 0.5;
					const hr = s * 0.2;
					ctx.beginPath();
					ctx.moveTo(hx, hy + hr * 0.6);
					ctx.bezierCurveTo(hx - hr * 0.05, hy + hr * 0.2, hx - hr, hy, hx - hr, hy - hr * 0.2);
					ctx.bezierCurveTo(hx - hr, hy - hr * 0.7, hx, hy - hr * 0.5, hx, hy - hr * 0.1);
					ctx.bezierCurveTo(hx, hy - hr * 0.5, hx + hr, hy - hr * 0.7, hx + hr, hy - hr * 0.2);
					ctx.bezierCurveTo(hx + hr, hy, hx + hr * 0.05, hy + hr * 0.2, hx, hy + hr * 0.6);
					ctx.fill();
				}
				break;
			}
			case "stars": {
				for (const side of [-1, 1]) {
					const sx = cx + side * eyeSpacing * 0.65;
					const sy = (eyeY + mouthCY) * 0.5;
					const sr = s * 0.18;
					ctx.beginPath();
					for (let i = 0; i <= 10; i++) {
						const angle = (i * Math.PI) / 5 - Math.PI / 2;
						const r = i % 2 === 0 ? sr : sr * 0.4;
						const px = sx + Math.cos(angle) * r;
						const py = sy + Math.sin(angle) * r;
						if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
					}
					ctx.closePath();
					ctx.fill();
				}
				break;
			}
			case "lines": {
				ctx.strokeStyle = deco.color;
				ctx.lineWidth = s * 0.06;
				ctx.lineCap = "round";
				const ny = (eyeY + mouthCY) * 0.45;
				for (let i = -2; i <= 2; i++) {
					ctx.beginPath();
					ctx.moveTo(cx + i * s * 0.15 - s * 0.08, ny - s * 0.12);
					ctx.lineTo(cx + i * s * 0.15 + s * 0.08, ny + s * 0.12);
					ctx.stroke();
				}
				break;
			}
			case "scar": {
				ctx.strokeStyle = deco.color;
				ctx.lineWidth = s * 0.08;
				ctx.lineCap = "round";
				const scarX = cx - eyeSpacing * 0.5;
				ctx.beginPath();
				ctx.moveTo(scarX - s * 0.4, eyeY - s * 0.6);
				ctx.lineTo(scarX + s * 0.4, eyeY + s * 0.6);
				ctx.stroke();
				break;
			}
			case "sweat": {
				const sx = cx - eyeSpacing * 0.8;
				const sy = eyeY - s * 1.2;
				ctx.beginPath();
				ctx.moveTo(sx, sy - s * 0.4);
				ctx.quadraticCurveTo(sx + s * 0.2, sy + s * 0.1, sx, sy + s * 0.3);
				ctx.quadraticCurveTo(sx - s * 0.2, sy + s * 0.1, sx, sy - s * 0.4);
				ctx.fill();
				break;
			}
			case "bandaid": {
				ctx.strokeStyle = deco.color;
				ctx.lineWidth = s * 0.12;
				ctx.lineCap = "round";
				const bx = cx + eyeSpacing * 0.6;
				const by = (eyeY + mouthCY) * 0.5;
				ctx.beginPath();
				ctx.moveTo(bx - s * 0.2, by - s * 0.2);
				ctx.lineTo(bx + s * 0.2, by + s * 0.2);
				ctx.stroke();
				ctx.beginPath();
				ctx.moveTo(bx + s * 0.2, by - s * 0.2);
				ctx.lineTo(bx - s * 0.2, by + s * 0.2);
				ctx.stroke();
				break;
			}
			default:
				deco.type satisfies never;
		}
		ctx.restore();
	}
}
