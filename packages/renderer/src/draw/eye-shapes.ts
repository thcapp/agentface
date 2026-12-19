import type { EyeStyle } from "../types.js";
import { pathRoundedRect } from "./shared.js";

interface EyeSpecularBounds {
	xRadius: number;
	topRadius: number;
	bottomRadius: number;
}

// Four quarter ellipses share the same seam. A smile pushes the lower
// arc above that seam; a steep frown flattens the top arc instead.
export function inkContour(openH: number, bottomH: number, slope: number) {
	const h = openH * 0.43;
	const lift = (openH - bottomH) * 0.43;
	const pinch = Math.min(1, Math.max(0, (Math.abs(slope) - 0.05) * 1.8));
	return {
		top: -h * (1 - pinch * 0.44),
		bottom: h - lift * 1.77,
		seam: lift * 0.48 - h * pinch * 0.385,
	};
}

export function getEyeSpecularBounds(style: EyeStyle, ew: number, openH: number, bottomH: number, slope = 0): EyeSpecularBounds {
	// Cubic bezier top/bottom arcs peak at 75% of control-point displacement.
	const bezierPeak = 0.55 * 0.75;
	switch (style) {
		case "happy":
		case "squeeze":
			return { xRadius: 0, topRadius: 0, bottomRadius: 0 };
		case "pill":
		case "rectangle":
			return { xRadius: ew, topRadius: openH, bottomRadius: bottomH };
		case "dot": {
			const r = Math.min(ew, (openH + bottomH) / 2);
			return { xRadius: r, topRadius: r, bottomRadius: r };
		}
		case "round": {
			const topArc = Math.max(ew, openH) * bezierPeak;
			return { xRadius: ew, topRadius: topArc, bottomRadius: bottomH * bezierPeak };
		}
		case "almond":
			// Tapered corners — similar to oval but narrower vertical reach
			return {
				xRadius: ew,
				topRadius: openH * bezierPeak,
				bottomRadius: bottomH * 0.7 * bezierPeak,
			};
		case "crescent":
			// Half-moon — very narrow vertical extent
			return {
				xRadius: ew,
				topRadius: openH * bezierPeak * 0.5,
				bottomRadius: openH * 0.2 * bezierPeak,
			};
		case "star":
			// 4-pointed star — inscribed circle bounds
			return {
				xRadius: ew * 0.45,
				topRadius: openH * 0.45,
				bottomRadius: bottomH * 0.45,
			};
		case "heart":
			// Heart — round bounds
			return {
				xRadius: ew * bezierPeak,
				topRadius: openH * bezierPeak,
				bottomRadius: bottomH * bezierPeak,
			};
		case "cat":
			// Vertical slit — narrow width
			return {
				xRadius: ew * 0.5 * bezierPeak,
				topRadius: openH * bezierPeak,
				bottomRadius: bottomH * bezierPeak,
			};
		case "cross":
			// Cross — rectangle-like bounds
			return { xRadius: ew, topRadius: openH, bottomRadius: bottomH };
		case "diamond":
			// Diamond — inscribed circle
			return {
				xRadius: ew * 0.5,
				topRadius: openH * 0.5,
				bottomRadius: bottomH * 0.5,
			};
		case "semicircle":
			// Flat bottom, round top — half the oval height
			return {
				xRadius: ew,
				topRadius: ew * bezierPeak,
				bottomRadius: 0,
			};
		case "ink": {
			const { top, bottom } = inkContour(openH, bottomH, slope);
			return { xRadius: ew, topRadius: -top, bottomRadius: bottom };
		}
		default:
			style satisfies "oval";
			return {
				xRadius: ew,
				topRadius: openH * bezierPeak,
				bottomRadius: bottomH * bezierPeak,
			};
	}
}

/**
 * Draw an eye shape with optional slope (tilts top edge).
 * slope > 0: inner corner rises (angry V). slope < 0: inner corner drops (sad droop).
 * slopeDir: -1 for the left eye, 1 for the right.
 */
export function drawEyeShape(
	ctx: CanvasRenderingContext2D,
	style: EyeStyle,
	ex: number, eyeY: number,
	ew: number, openH: number, bottomH: number,
	slope = 0, slopeDir = 1,
	closingBow = 0, closing = 0,
): void {
	// Slope offsets for inner/outer top corners
	const slopeAmt = slope * openH * 0.4;
	const innerOff = -slopeAmt * slopeDir; // inner corner moves opposite
	const outerOff = slopeAmt * slopeDir;

	switch (style) {
		case "pill":
			pathRoundedRect(ctx, ex - ew, eyeY - openH, ew * 2, openH + bottomH, ew);
			break;
		case "happy": {
			const reach = Math.min(ew, openH);
			const y = eyeY + Math.min(ew, bottomH) * 0.45;
			ctx.moveTo(ex - ew * 0.8, y + outerOff);
			ctx.lineTo(ex, eyeY - reach * 0.58);
			ctx.lineTo(ex + ew * 0.8, y + innerOff);
			break;
		}
		case "squeeze": {
			const dx = ew * 0.68 * slopeDir;
			ctx.moveTo(ex + dx, eyeY - Math.min(ew, openH) * 0.77);
			ctx.lineTo(ex - dx, eyeY + slopeAmt);
			ctx.lineTo(ex + dx, eyeY + Math.min(ew, bottomH) * 0.77);
			break;
		}
		case "rectangle":
			{
				const r = Math.min(ew, openH) * 0.15;
				const topL = eyeY - openH + (slopeDir === 1 ? outerOff : innerOff);
				const topR = eyeY - openH + (slopeDir === 1 ? innerOff : outerOff);
				const bot = eyeY + bottomH;
				// Sloped rectangle — four corners with different Y
				ctx.moveTo(ex - ew, topL);
				ctx.lineTo(ex + ew, topR);
				ctx.lineTo(ex + ew, bot);
				ctx.lineTo(ex - ew, bot);
				ctx.closePath();
			}
			break;
		case "ink": {
			// Below the last visible glint, both arcs converge on the same
			// curved lash line. A growing stroke replaces the lost aperture.
			const { seam, top, bottom } = inkContour(openH, bottomH, slope);
			const rise = seam * (1 - closing) - closingBow * 0.36;
			const lid = -top * (1 - closing) - closingBow * 0.32;
			const lower = bottom * (1 - closing) + closingBow * 0.32;
			const k = 0.55228475;
			ctx.moveTo(ex - ew, eyeY + rise);
			ctx.bezierCurveTo(ex - ew, eyeY + rise - (lid + rise) * k, ex - ew * k, eyeY - lid, ex, eyeY - lid);
			ctx.bezierCurveTo(ex + ew * k, eyeY - lid, ex + ew, eyeY + rise - (lid + rise) * k, ex + ew, eyeY + rise);
			ctx.bezierCurveTo(ex + ew, eyeY + rise + (lower - rise) * k, ex + ew * k, eyeY + lower, ex, eyeY + lower);
			ctx.bezierCurveTo(ex - ew * k, eyeY + lower, ex - ew, eyeY + rise + (lower - rise) * k, ex - ew, eyeY + rise);
			ctx.closePath();
			break;
		}
		case "dot":
			{
				const radius = Math.min(ew, (openH + bottomH) / 2);
				ctx.arc(ex, eyeY, radius, 0, Math.PI * 2);
			}
			break;
		case "round":
			{
				const r = Math.max(ew, openH);
				ctx.moveTo(ex - ew, eyeY);
				ctx.bezierCurveTo(
					ex - ew, eyeY - r * 0.55 + outerOff,
					ex + ew, eyeY - r * 0.55 + innerOff,
					ex + ew, eyeY,
				);
				ctx.bezierCurveTo(ex + ew, eyeY + bottomH * 0.55, ex - ew, eyeY + bottomH * 0.55, ex - ew, eyeY);
				ctx.closePath();
			}
			break;
		case "almond":
			ctx.moveTo(ex - ew, eyeY);
			ctx.bezierCurveTo(ex - ew * 0.5, eyeY - openH + innerOff, ex + ew * 0.5, eyeY - openH + outerOff, ex + ew, eyeY);
			ctx.bezierCurveTo(ex + ew * 0.5, eyeY + bottomH * 0.7, ex - ew * 0.5, eyeY + bottomH * 0.7, ex - ew, eyeY);
			ctx.closePath();
			break;
		case "crescent":
			ctx.moveTo(ex - ew, eyeY + openH * 0.2);
			ctx.quadraticCurveTo(ex, eyeY - openH + (innerOff + outerOff) * 0.5, ex + ew, eyeY + openH * 0.2);
			ctx.quadraticCurveTo(ex, eyeY + openH * 0.1, ex - ew, eyeY + openH * 0.2);
			ctx.closePath();
			break;
		case "star":
			{
				const points = 4;
				for (let i = 0; i <= points * 2; i++) {
					const angle = (i * Math.PI) / points - Math.PI / 2;
					const r = i % 2 === 0 ? 1 : 0.45;
					const px = ex + Math.cos(angle) * ew * r;
					const py = eyeY + Math.sin(angle) * openH * r;
					if (i === 0) ctx.moveTo(px, py);
					else ctx.lineTo(px, py);
				}
				ctx.closePath();
			}
			break;
		case "heart":
			ctx.moveTo(ex, eyeY + openH * 0.7);
			ctx.bezierCurveTo(ex - ew * 0.1, eyeY + openH * 0.3, ex - ew, eyeY + openH * 0.1, ex - ew, eyeY - openH * 0.15);
			ctx.bezierCurveTo(ex - ew, eyeY - openH * 0.8, ex, eyeY - openH * 0.5, ex, eyeY - openH * 0.1);
			ctx.bezierCurveTo(ex, eyeY - openH * 0.5, ex + ew, eyeY - openH * 0.8, ex + ew, eyeY - openH * 0.15);
			ctx.bezierCurveTo(ex + ew, eyeY + openH * 0.1, ex + ew * 0.1, eyeY + openH * 0.3, ex, eyeY + openH * 0.7);
			ctx.closePath();
			break;
		case "cat":
			ctx.moveTo(ex, eyeY - openH);
			ctx.bezierCurveTo(ex + ew * 0.5, eyeY - openH * 0.5, ex + ew * 0.5, eyeY + bottomH * 0.5, ex, eyeY + bottomH);
			ctx.bezierCurveTo(ex - ew * 0.5, eyeY + bottomH * 0.5, ex - ew * 0.5, eyeY - openH * 0.5, ex, eyeY - openH);
			ctx.closePath();
			break;
		case "cross":
			{
				const cw = ew * 0.3;
				const ch = openH * 0.3;
				ctx.moveTo(ex - cw, eyeY - openH);
				ctx.lineTo(ex + cw, eyeY - openH);
				ctx.lineTo(ex + cw, eyeY - ch);
				ctx.lineTo(ex + ew, eyeY - ch);
				ctx.lineTo(ex + ew, eyeY + ch);
				ctx.lineTo(ex + cw, eyeY + ch);
				ctx.lineTo(ex + cw, eyeY + bottomH);
				ctx.lineTo(ex - cw, eyeY + bottomH);
				ctx.lineTo(ex - cw, eyeY + ch);
				ctx.lineTo(ex - ew, eyeY + ch);
				ctx.lineTo(ex - ew, eyeY - ch);
				ctx.lineTo(ex - cw, eyeY - ch);
				ctx.closePath();
			}
			break;
		case "diamond":
			ctx.moveTo(ex, eyeY - openH);
			ctx.lineTo(ex + ew, eyeY);
			ctx.lineTo(ex, eyeY + bottomH);
			ctx.lineTo(ex - ew, eyeY);
			ctx.closePath();
			break;
		case "semicircle":
			ctx.moveTo(ex - ew, eyeY);
			ctx.arc(ex, eyeY, ew, Math.PI, 0, false);
			ctx.lineTo(ex - ew, eyeY);
			ctx.closePath();
			break;
		default:
			style satisfies "oval";
			ctx.moveTo(ex - ew, eyeY);
			ctx.bezierCurveTo(
				ex - ew, eyeY - openH * 0.55 + outerOff,
				ex + ew, eyeY - openH * 0.55 + innerOff,
				ex + ew, eyeY,
			);
			ctx.bezierCurveTo(ex + ew, eyeY + bottomH * 0.55, ex - ew, eyeY + bottomH * 0.55, ex - ew, eyeY);
			ctx.closePath();
			break;
	}
}
