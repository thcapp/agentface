import type { FaceDecoration } from "../types.js";

interface DecorationAnchors {
	unit: number;
	cx: number;
	eyeY: number;
	eyeSpacing: number;
	eyeW: number;
	mouthCY: number;
}

/** The default size of 0.5 is natural scale; 0.1 stays visible and 2 is about three times larger. */
const sizeScale = (size: number) => 0.35 + size * 1.3;

function pathStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, points: number, inner: number): void {
	ctx.beginPath();
	for (let i = 0; i < points * 2; i++) {
		const angle = (i * Math.PI) / points - Math.PI / 2;
		const reach = i % 2 === 0 ? r : r * inner;
		const px = x + Math.cos(angle) * reach;
		const py = y + Math.sin(angle) * reach;
		if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
	}
	ctx.closePath();
}

function pathHeart(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
	ctx.beginPath();
	ctx.moveTo(x, y + r);
	ctx.bezierCurveTo(x - r * 0.35, y + r * 0.65, x - r, y + r * 0.2, x - r, y - r * 0.3);
	ctx.bezierCurveTo(x - r, y - r, x - r * 0.15, y - r, x, y - r * 0.35);
	ctx.bezierCurveTo(x + r * 0.15, y - r, x + r, y - r, x + r, y - r * 0.3);
	ctx.bezierCurveTo(x + r, y + r * 0.2, x + r * 0.35, y + r * 0.65, x, y + r);
	ctx.closePath();
}

/** A drop hanging from its point at (x, y). */
function pathDrop(ctx: CanvasRenderingContext2D, x: number, y: number, length: number): void {
	const w = length * 0.5;
	ctx.beginPath();
	ctx.moveTo(x, y);
	ctx.bezierCurveTo(x + w * 0.3, y + length * 0.35, x + w, y + length * 0.5, x + w * 0.72, y + length * 0.8);
	ctx.bezierCurveTo(x + w * 0.45, y + length * 1.07, x - w * 0.45, y + length * 1.07, x - w * 0.72, y + length * 0.8);
	ctx.bezierCurveTo(x - w, y + length * 0.5, x - w * 0.3, y + length * 0.35, x, y);
	ctx.closePath();
}

function strokeLine(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
	ctx.beginPath();
	ctx.moveTo(x1, y1);
	ctx.lineTo(x2, y2);
	ctx.stroke();
}

export function drawDecorations(ctx: CanvasRenderingContext2D, anchors: DecorationAnchors, decorations: readonly FaceDecoration[]): void {
	const { unit, cx, eyeY, eyeSpacing, eyeW, mouthCY } = anchors;
	// Positions follow the eyes and mouth. Only the mark itself uses size.
	const gap = mouthCY - eyeY;
	const cheekX = eyeSpacing + eyeW * 0.6;
	const cheekY = eyeY + gap * 0.62;

	for (const deco of decorations) {
		if (!deco.enabled) continue;
		const s = unit * sizeScale(deco.size);
		ctx.save();
		ctx.globalAlpha = deco.alpha;
		ctx.fillStyle = deco.color;
		ctx.strokeStyle = deco.color;
		ctx.lineCap = "round";

		switch (deco.type) {
			case "freckles":
				for (const side of [-1, 1]) {
					for (const [dx, dy] of [[0.62, 0.52], [0.86, 0.66], [1.12, 0.54]] as const) {
						ctx.beginPath();
						ctx.arc(cx + side * dx * eyeSpacing, eyeY + dy * gap, s * 0.0105, 0, Math.PI * 2);
						ctx.fill();
					}
				}
				break;
			case "tears":
				for (const side of [-1, 1]) {
					pathDrop(ctx, cx + side * (eyeSpacing + eyeW * 0.3), eyeY + gap * 0.42, s * 0.07);
					ctx.fill();
				}
				break;
			case "sweat":
				pathDrop(ctx, cx - eyeSpacing - eyeW * 1.3, eyeY - gap * 0.85, s * 0.075);
				ctx.fill();
				break;
			case "stripes":
				ctx.lineWidth = s * 0.009;
				for (const side of [-1, 1]) {
					const x = cx + side * cheekX;
					for (let i = -1; i <= 1; i++) strokeLine(ctx, x - s * 0.032, cheekY + i * s * 0.022, x + s * 0.032, cheekY + i * s * 0.022);
				}
				break;
			case "sparkles":
				for (const [dx, dy, r] of [[-1.5, -0.75, 0.03], [1.6, -0.5, 0.024], [-1.6, 0.6, 0.02], [1.5, 0.75, 0.028]] as const) {
					pathStar(ctx, cx + dx * eyeSpacing, eyeY + dy * gap, s * r, 4, 0.3);
					ctx.fill();
				}
				break;
			case "hearts":
				for (const side of [-1, 1]) {
					pathHeart(ctx, cx + side * cheekX, cheekY, s * 0.034);
					ctx.fill();
				}
				break;
			case "stars":
				for (const side of [-1, 1]) {
					pathStar(ctx, cx + side * cheekX, cheekY, s * 0.034, 5, 0.42);
					ctx.fill();
				}
				break;
			case "lines":
				ctx.lineWidth = s * 0.006;
				for (let i = -2; i <= 2; i++) {
					const x = cx + i * s * 0.022;
					const y = eyeY + gap * 0.5;
					strokeLine(ctx, x - s * 0.006, y + s * 0.014, x + s * 0.006, y - s * 0.014);
				}
				break;
			case "scar": {
				const x = cx - eyeSpacing;
				ctx.lineWidth = s * 0.01;
				strokeLine(ctx, x - s * 0.045, eyeY - s * 0.08, x + s * 0.045, eyeY + s * 0.08);
				break;
			}
			case "bandaid": {
				const x = cx + cheekX;
				ctx.lineWidth = s * 0.022;
				strokeLine(ctx, x - s * 0.03, cheekY - s * 0.02, x + s * 0.03, cheekY + s * 0.02);
				strokeLine(ctx, x + s * 0.03, cheekY - s * 0.02, x - s * 0.03, cheekY + s * 0.02);
				break;
			}
			default:
				deco.type satisfies never;
		}
		ctx.restore();
	}
}
