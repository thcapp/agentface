import type { EyeStyle, SpecularShape } from "../types.js";
import { getEyeSpecularBounds, inkContour } from "./eye-shapes.js";
import { clamp, pathRoundedRect } from "./shared.js";

/** Largest square half-size that fits between the arcs, including padding. */
export function inkPupilRadius(ew: number, openH: number, bottomH: number, slope: number) {
	if (ew <= 0 || openH <= 0) return 0;
	const { top, bottom, seam } = inkContour(openH, bottomH, slope);
	const roof = Math.max(bottom, seam);
	const span = roof - top;
	const dip = roof - bottom;
	// At a centered square's outer edge q, the available height is
	// span * sqrt(1 - (q/ew)^2) - dip. Solve it for a height of 2q.
	const a = 4 + (span / ew) ** 2;
	const area = span ** 2 - dip ** 2;
	const limit = area / (2 * dip + Math.sqrt(4 * dip ** 2 + a * area));
	return Math.max(0, limit - Math.min(ew, bottom - top) * 0.045);
}

/**
 * Fit the whole mark, including its corners, into an ink eye. At normalized
 * distance u from the center, each lid follows seam + (pole - seam) sqrt(1-u^2).
 * The far edge limits clearance, except on a smiling lower lid which dips inward.
 */
export function fitInkMark(
	ew: number, openH: number, bottomH: number, slope: number,
	x: number, y: number, rx: number, ry: number,
) {
	const { top, bottom, seam } = inkContour(openH, bottomH, slope);
	const height = bottom - top;
	const pad = Math.min(ew, height) * 0.045;
	const roof = Math.max(bottom, seam);
	const span = Math.max(0.0001, roof - top);
	const needed = clamp((roof - bottom + 2 * (ry + pad)) / span, 0, 1);
	const edge = Math.max(0, ew * Math.sqrt(1 - needed * needed) - rx - pad);
	const dx = clamp(x, -edge, edge);
	const u = Math.min(1, (Math.abs(dx) + rx + pad) / Math.max(0.0001, ew));
	const arch = Math.sqrt(1 - u * u);
	const high = seam + (top - seam) * arch;
	const low = Math.min(bottom, seam + (bottom - seam) * arch);
	return { x: dx, y: clamp(y, high + ry + pad, low - ry - pad) };
}

export function computeSpecularCenter(
	style: EyeStyle,
	ex: number,
	eyeY: number,
	ew: number,
	openH: number,
	bottomH: number,
	lookX: number,
	lookY: number,
	specularShiftX: number,
	specularShiftY: number,
	specularLookFollow: number,
	rx = 0,
	ry = 0,
	slope = 0,
): { x: number; y: number } {
	const { xRadius, topRadius, bottomRadius } = getEyeSpecularBounds(style, ew, openH, bottomH, slope);
	const sx = clamp(specularShiftX, 0, 1);
	const sy = clamp(specularShiftY, 0, 1);
	const follow = clamp(specularLookFollow, 0, 1);
	const top = eyeY - topRadius;
	const totalH = topRadius + bottomRadius;
	const baseX = ex - xRadius + sx * (xRadius * 2);
	const baseY = top + sy * totalH;
	// Reflection should appear mostly light-fixed; drift opposite gaze for a more
	// convincing specular cue instead of reading like a second pupil.
	const gazeX = -lookX * xRadius * 0.18 * follow;
	const gazeY = -lookY * Math.min(topRadius, bottomRadius) * 0.14 * follow;

	const rawX = baseX + gazeX;
	const rawY = baseY + gazeY;
	if (style === "ink") {
		const pos = fitInkMark(ew, openH, bottomH, slope, rawX - ex, rawY - eyeY, rx, ry);
		return { x: ex + pos.x, y: eyeY + pos.y };
	}
	const minX = ex - xRadius + rx;
	const maxX = ex + xRadius - rx;
	const minY = top + ry;
	const maxY = eyeY + bottomRadius - ry;

	let x = minX <= maxX ? clamp(rawX, minX, maxX) : ex;
	const y = minY <= maxY ? clamp(rawY, minY, maxY) : eyeY;

	// For curved eye styles, keep specular center inside an inscribed ellipse rather
	// than a rectangular box so reflections don't clip at the corners/edges.
	if (style !== "rectangle") {
		const dy = y - eyeY;
		const axisX = Math.max(0.001, xRadius - rx);
		const axisY = dy < 0
			? Math.max(0.001, topRadius - ry)
			: Math.max(0.001, bottomRadius - ry);
		const normY = Math.min(0.999, Math.abs(dy) / axisY);
		const maxDx = axisX * Math.sqrt(Math.max(0, 1 - normY * normY));
		x = clamp(x, ex - maxDx, ex + maxDx);
	}

	return {
		x,
		y,
	};
}

/**
 * Draw the specular reflection shape matching the eye style and specular shape config.
 * The specularShape parameter controls the highlight shape; eyeStyle provides fallback
 * behavior for rectangles when specularShape is "circle" (default).
 */
export function drawSpecularShape(
	ctx: CanvasRenderingContext2D,
	eyeStyle: EyeStyle,
	hx: number, hy: number, rx: number, ry: number,
	specularShape: SpecularShape = "circle",
): void {
	const hr = Math.max(rx, ry);
	switch (specularShape) {
		case "star": {
			// 4-pointed sparkle
			const pts = 4;
			for (let i = 0; i <= pts * 2; i++) {
				const angle = (i * Math.PI) / pts - Math.PI / 2;
				const r = i % 2 === 0 ? hr : hr * 0.3;
				const x = hx + Math.cos(angle) * r;
				const y = hy + Math.sin(angle) * r;
				if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			ctx.closePath();
			break;
		}
		case "crescent": {
			// Arc catch light
			ctx.arc(hx, hy, hr, -Math.PI * 0.8, -Math.PI * 0.2);
			ctx.arc(hx + hr * 0.2, hy - hr * 0.1, hr * 0.7, -Math.PI * 0.2, -Math.PI * 0.8, true);
			ctx.closePath();
			break;
		}
		case "dual": {
			// Two small dots — requires separate fill calls from caller;
			// draw both sub-paths here so a single fill works.
			ctx.arc(hx - hr * 0.4, hy - hr * 0.3, hr * 0.45, 0, Math.PI * 2);
			ctx.moveTo(hx + hr * 0.5 + hr * 0.25, hy + hr * 0.4);
			ctx.arc(hx + hr * 0.5, hy + hr * 0.4, hr * 0.25, 0, Math.PI * 2);
			break;
		}
		case "line": {
			// Horizontal dash
			const lw = hr * 2;
			const lh = hr * 0.3;
			const lr = hr * 0.15;
			pathRoundedRect(ctx, hx - hr, hy - lh / 2, lw, lh, lr);
			break;
		}
		case "cross": {
			// + sparkle
			const cw = hr * 0.2;
			ctx.rect(hx - cw, hy - hr, cw * 2, hr * 2);
			ctx.rect(hx - hr, hy - cw, hr * 2, cw * 2);
			break;
		}
		case "ring": {
			// Hollow circle
			ctx.arc(hx, hy, hr, 0, Math.PI * 2);
			ctx.arc(hx, hy, hr * 0.55, 0, Math.PI * 2, true);
			ctx.closePath();
			break;
		}
		case "none":
			// No specular — skip
			break;
		default: {
			specularShape satisfies "circle";
			// Default behavior — shape follows eye style
			switch (eyeStyle) {
				case "rectangle":
				case "cross": {
					// Rounded-rect specular reflection
					const r = Math.min(rx, ry) * 0.3;
					ctx.moveTo(hx - rx + r, hy - ry);
					ctx.lineTo(hx + rx - r, hy - ry);
					ctx.arcTo(hx + rx, hy - ry, hx + rx, hy - ry + r, r);
					ctx.lineTo(hx + rx, hy + ry - r);
					ctx.arcTo(hx + rx, hy + ry, hx + rx - r, hy + ry, r);
					ctx.lineTo(hx - rx + r, hy + ry);
					ctx.arcTo(hx - rx, hy + ry, hx - rx, hy + ry - r, r);
					ctx.lineTo(hx - rx, hy - ry + r);
					ctx.arcTo(hx - rx, hy - ry, hx - rx + r, hy - ry, r);
					ctx.closePath();
					break;
				}
				default:
					// Ellipse for oval/round/dot/almond/crescent/star/heart/cat/diamond/semicircle.
					ctx.ellipse(hx, hy, rx, ry, 0, 0, Math.PI * 2);
					break;
			}
			break;
		}
	}
}
