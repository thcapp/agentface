import type { CurrentState } from "./types.js";

import { clamp } from "./draw/shared.js";

type Context = CanvasRenderingContext2D;

/** Uppermost y of a cubic, including the interior minimum of a lopsided lip. */
function roofY(p: number, q: number, r: number, s: number) {
	const end = Math.min(p, s);
	if (q >= end && r >= end) return end;
	// Solve y'/3 = a*t^2 + 2*b*t + c. Only the root with y'' > 0 is a minimum.
	const a = s - p + 3 * (q - r);
	const b = p - 2 * q + r;
	const c = q - p;
	const d = b * b - a * c;
	if (d <= 0) return end;
	const t = b > 0 ? -c / (b + Math.sqrt(d)) : (Math.sqrt(d) - b) / a;
	return t > 0 && t < 1 ? Math.min(end, p + t * (3 * c + t * (3 * b + t * a))) : end;
}

// Work in scene units so the stroke and the aperture scale together on resize.
export function drawExpressiveMouth(
	ctx: Context,
	style: "storybook" | "equalizer",
	c: CurrentState,
	x: number,
	y: number,
	unit: number,
	width: number,
	line: boolean,
	ink: string,
	penScale = 1,
	room = Number.POSITIVE_INFINITY,
	pixel = 0,
	solidFill = "",
) {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(unit, unit);
	if (style === "equalizer") ctx.rotate(c.mouthAsymmetry * 0.09);
	ctx.lineJoin = "round";
	const w = Math.min(0.44, (width / unit) * 0.94);
	const open = Math.max(0, Math.min(1, c.mouthOpen));
	ctx.lineCap = "round";
	ctx.strokeStyle = ink;
	if (style === "equalizer") {
		// Leave a gap between bars rather than squeezing nine strokes into a few pixels.
		const steps = pixel ? clamp(Math.round(w / (1.5 * pixel)), 1, 4) : 4;
		const stroke = w * 0.14;
		const extra = Math.max(0, Math.min(pixel * 1.1, w / steps * 0.8) - stroke);
		ctx.lineWidth = stroke + extra;
		// Center the meter below the lenses and spend any remaining travel
		// downwards. Never cut the ends off the louder bars.
		const ceiling = -room + ctx.lineWidth / 2 + 0.008 + Math.abs(c.mouthAsymmetry) * w * 0.09;
		const offset = Math.max(0, ceiling + 0.05);
		for (let i = -steps; i <= steps; i++) {
			const u = i / steps;
			const h =
				0.001 +
				open * (0.028 + 0.046 * Math.cos(i * 2 + c.amplitude * 7) ** 2 + extra) * (1 - 0.5 * Math.abs(u));
			const cy = Math.max(ceiling + h, offset - u * u * (0.018 + c.happiness * 0.05) + u * c.confusion * 0.02);
			ctx.beginPath();
			ctx.moveTo(u * w, cy - h);
			ctx.lineTo(u * w, cy + h);
			ctx.stroke();
		}
	} else {
		drawSmile(ctx, c, w, line, penScale, room, solidFill, pixel);
	}
	ctx.restore();
}

// The corners and the speaking aperture are independent. Both meet the
// same cheek curve, so a speaker can keep smiling even on a narrow vowel.
function drawSmile(
	ctx: Context, c: CurrentState, width: number, line: boolean, penScale: number, room: number, solidFill: string, pixel: number,
) {
	const {
		lipRound: round = 0, lipSpeech: speech = 0, lipTeeth: teeth = 0.23,
		lipFill: fill = line ? 0 : 1, lipPurse: purse = 0, lipTongue: tongue = 0,
	} = c;
	if (width <= 0) return;
	const jaw = clamp(c.mouthOpen, 0, 1) * fill;
	const ink = Math.max(Math.min(0.0175, width * 0.076) * penScale, Math.min(width * 0.27, pixel * 1.32));
	const scale = Math.min(1, width / 0.29);
	const r = width * (1 - round * 0.77 - 0.014 * purse - 0.045 * speech * jaw);
	const gap = jaw * scale * (0.244 + round * 0.068);
	const span = 0.58 + jaw * 0.24 - speech * 0.065 - tongue * 0.105;
	const pucker = clamp((round - 0.52) / 0.34, 0, 1);
	const spanRound = 1 - (1 - span) * (1 - round) * (1 - pucker * pucker * (3 - 2 * pucker));
	const k = spanRound * (1 - 0.057 * purse);
	const a = r * k;
	// A compressed, uncertain mouth pulls toward the higher cheek.
	ctx.translate(c.mouthAsymmetry * round * (1 - speech) * width * 1.58, 0);
	const smile = clamp(0.39 + c.happiness * 0.89 - c.confusion * 0.37, -0.43, 0.56);
	let lift = r * smile * (1 - 0.98 * round + 0.09 * purse) * (1 - 0.12 * jaw);
	let wave = r * c.confusion * 0.43 * (1 - round);
	let skew = r * c.mouthAsymmetry * 0.33 * (1 - round);
	if (room < Number.POSITIVE_INFINITY) {
		// Highest corner plus the interior peak of u^3-u. Leave space for
		// the dimples without moving the chin into a collar.
		const peak = Math.max(0, lift * 0.78) + Math.abs(skew) + wave * 0.385;
		const fit = clamp((room - 0.034 - gap * 0.13) / Math.max(peak, 0.001), 0, 1);
		lift *= fit;
		wave *= fit;
		skew *= fit;
	}
	const mid = lift * 0.22 - gap * 0.13;

	const curve = (u: number) => mid - lift * u * u + wave * (u * u * u - u) - skew * u;
	const slope = (u: number) => -2 * lift * u + wave * (3 * u * u - 1) - skew;
	const top = mid - gap * (0.37 - smile * 0.42 * (1 - round));
	const bottom = top + gap;
	const edgeL = curve(-k);
	const edgeR = curve(k);

	// Hermite interpolation reproduces the cubic cheek exactly when closed.
	// Pull the handles out toward vertical tangents for rounded vowels.
	const t = k / 3;
	const opening = clamp(jaw * 4, 0, 1);
	const oval = (round * 0.44 + round * round * 0.56) * opening;
	const innerX = a * (1 / 3 + opening * 0.19 + oval * 0.03);
	const outerX = a * (2 / 3 + opening * 0.062 + oval * (1 / 3 - 0.062));
	const centerTangent = t * slope(0) * (1 - oval);
	const leftTangent = t * slope(-k) * (1 - oval);
	const rightTangent = t * slope(k) * (1 - oval);
	const upper = gap * (0.05 + oval * 0.188);
	const lower = gap * (0.235 + oval * 0.118);
	const left = edgeL + leftTangent - upper;
	const right = edgeR - rightTangent - upper;
	if (Number.isFinite(room)) {
		// Clear the rim even on a raised, asymmetric vowel. Translate the entire
		// lip, teeth and tongue together without reducing the speaking aperture.
		const peak = Math.min(roofY(edgeL, left, top - centerTangent, top), roofY(top, top + centerTangent, right, edgeR));
		ctx.translate(0, Math.max(0, ink / 2 + 0.008 - room - peak));
	}
	function roof(path: Path2D) {
		path.moveTo(-a, edgeL);
		path.bezierCurveTo(-outerX, left, -innerX, top - centerTangent, 0, top);
		path.bezierCurveTo(innerX, top + centerTangent, outerX, right, a, edgeR);
	}
	const lips = new Path2D();
	roof(lips);
	ctx.lineWidth = ink;
	if (gap > ink * 0.1) {
		lips.bezierCurveTo(outerX, edgeR - rightTangent + lower, innerX, bottom + centerTangent, 0, bottom);
		lips.bezierCurveTo(-innerX, bottom - centerTangent, -outerX, edgeL + leftTangent + lower, -a, edgeL);
		lips.closePath();
		// A display can paint the same moving aperture with a single phosphor.
		if (solidFill) {
			ctx.fillStyle = solidFill;
			ctx.fill(lips);
		} else {
			ctx.save();
			ctx.clip(lips);
			const interior = ctx.createLinearGradient(0, top, 0, bottom);
			interior.addColorStop(0, "#30132b");
			interior.addColorStop(0.62, "#641630");
			interior.addColorStop(1, "#ad2746");
			ctx.fillStyle = interior;
			ctx.fill(lips);

			// A toothy grin parts into a laugh as the jaw drops. The teeth
			// stay attached to the upper lip, not stretched across the gap.
			const release = clamp((jaw - 0.47) / 0.24, 0, 1);
			const bite = Math.min(teeth, 1 - 0.76 * release ** 2 * (3 - 2 * release));
			if (gap > ink * 1.5 && bite < 0.92) {
				// The tongue rises behind the lower lip; two lobes meet at the notch.
				const h = gap * (0.33 + jaw * 0.085 - round * 0.26 + 0.46 * tongue);
				const w = a * (0.77 - tongue * 0.18);
				const x = -a * c.mouthAsymmetry * 0.19;
				ctx.beginPath();
				ctx.moveTo(x - w, bottom);
				ctx.bezierCurveTo(x - w * 0.85, bottom - h, x - w * 0.18, bottom - h * 1.18, x, bottom - h * 0.76);
				ctx.bezierCurveTo(x + w * 0.23, bottom - h * 1.16, x + w * 0.86, bottom - h, x + w, bottom);
				ctx.lineTo(w + x, bottom + gap);
				ctx.lineTo(x - w, bottom + gap);
				const tint = ctx.createLinearGradient(x, bottom - h, x, bottom);
				tint.addColorStop(0, "#ff91a5");
				tint.addColorStop(1, "#ff597b");
				ctx.fillStyle = tint;
				ctx.fill();
			}
			if (bite > 0.02) {
				const enamel = new Path2D();
				roof(enamel);
				enamel.lineTo(a, -1);
				enamel.lineTo(-a, -1);
				ctx.translate(0, gap * bite * (1 - round * 0.9));
				ctx.fillStyle = "#fff9e9";
				ctx.fill(enamel);
			}
			ctx.restore();
		}
	}
	ctx.stroke(lips);

	const tail = (1 - k) / 3;
	if (tail <= 0) return;
	const dimple = clamp((smile - 0.055) * 4.2, 0, 1) * (1 - round) * (1 - pucker);
	for (const side of [-1, 1]) {
		const y = curve(side);
		const x = side * r;
		const path = new Path2D();
		path.moveTo(side * a, curve(side * k));
		path.bezierCurveTo(
			side * (a + r * tail), curve(side * k) + side * tail * slope(side * k),
			x - side * r * tail, y - side * tail * slope(side), x, y,
		);
		ctx.stroke(path);
		if (dimple > 0.02) {
			// The midpoint of this rounded crease sits on the end of the grin.
			const w = Math.min(width * 0.1, 0.037) * dimple;
			const s = side * w;
			ctx.beginPath();
			ctx.moveTo(x - s, y - 0.23 * w);
			ctx.quadraticCurveTo(x + s * 0.18, y - 0.31 * w, x + 0.64 * s, y + 0.85 * w);
			ctx.lineWidth = ink * 0.83 * Math.min(1, dimple * 1.75);
			ctx.stroke();
			ctx.lineWidth = ink;
		}
	}
}
