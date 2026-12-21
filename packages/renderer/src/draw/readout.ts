import type { CurrentState, FaceState } from "../types.js";
import { clamp } from "./shared.js";

function ease(value: number) {
	const t = clamp(value, 0, 1);
	return t * t * (3 - 2 * t);
}

/** One small illuminated mark. Only speech turns it into a waveform. */
export function drawReadout(
	ctx: CanvasRenderingContext2D,
	c: CurrentState,
	state: FaceState,
	x: number,
	y: number,
	unit: number,
	width: number,
	color: string,
	pixel: number,
): void {
	const w = width * 0.84;
	const h = Math.min(w, unit * 0.052);
	const stroke = Math.max(Math.min(pixel * 1.2, w * 0.6), h * 0.27);
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(c.mouthAsymmetry * 0.18);
	ctx.lineCap = "round";
	ctx.fillStyle = ctx.strokeStyle = color;
	ctx.lineWidth = stroke;
	if (state === "speaking") {
		// Keep a gap between adjacent LEDs, also at icon sizes.
		const n = w < 4.7 * pixel ? 1 : 2;
		// Keep the shortest bars readable when the whole meter is a few pixels.
		const gain = n === 1 && w > 0 ? clamp(1.55 * pixel / w, 1, 1.7) : 1;
		ctx.lineWidth = Math.min(w / n * 0.72, Math.max(stroke, h * 0.31)) * gain;
		for (let i = -n; i <= n; i++) {
			const at = i * w / n * ((1 + gain) / 2);
			const wave = 0.82 + 0.18 * Math.sin(i * 2 + c.amplitude * 7);
			const reach = gain * h * (0.04 + 1.24 * c.mouthOpen * wave * (1 - 0.55 * Math.abs(i / n)));
			ctx.beginPath();
			ctx.moveTo(at, -reach);
			ctx.lineTo(at, reach);
			ctx.stroke();
		}
	} else if (state === "thinking" || state === "working" || state === "loading") {
		const alpha = ctx.globalAlpha;
		const count = state === "working" ? 4 : 3;
		const step = w * (count === 4 ? 0.55 : 0.72);
		for (let i = 0; i < count; i++) {
			ctx.globalAlpha = alpha * (0.58 + 0.42 * Math.max(0, 1 - Math.abs((count - 1) * c.pulse - i)));
			ctx.beginPath();
			ctx.arc((i - (count - 1) / 2) * step, 0, Math.min(stroke * 0.89, step * 0.38), 0, 2 * Math.PI);
			ctx.fill();
		}
	} else {
		const asleep = state === "sleeping";
		const gasp = state === "alert" || state === "reacting";
		const open = asleep ? 0 : gasp ? 1 : ease((c.mouthOpen - 0.35) / 0.2) * ease((0.3 - c.happiness) / 0.2);
		const smile = asleep ? 0 : h * clamp(0.33 + c.happiness * 1.62 - c.confusion * 0.65, -0.77, 0.78);
		const tilt = asleep ? 0 : h * c.confusion * 0.25;
		const rx = h * 0.45;
		const ry = h * (0.36 + c.mouthOpen * 0.5);
		ctx.beginPath();
		if (open === 0) {
			ctx.moveTo(-w * 0.73, -smile / 2 + tilt);
			ctx.quadraticCurveTo(0, smile * 1.5, w * 0.73, -smile / 2 - tilt);
			ctx.stroke();
		} else if (open === 1) {
			ctx.ellipse(0, 0, rx, ry, 0, 0, 2 * Math.PI);
			ctx.fill();
		} else {
			// Unfold the same smile into two lips. The cubic controls start
			// on the quadratic and end tangent to the sides of the oval.
			const rest = 1 - open;
			const half = w * 0.73 * rest + rx * open;
			const left = (-smile / 2 + tilt) * rest;
			const right = (-smile / 2 - tilt) * rest;
			const bend = half * (1 - 2 * rest / 3);
			const rise = ry * open * 4 / 3;
			const a = left / 3 + smile * rest;
			const b = right / 3 + smile * rest;
			ctx.moveTo(-half, left);
			ctx.bezierCurveTo(-bend, a - rise, bend, b - rise, half, right);
			ctx.bezierCurveTo(bend, b + rise, -bend, a + rise, -half, left);
			ctx.closePath();
			ctx.fill();
			ctx.lineJoin = "round";
			ctx.lineWidth = stroke * rest;
			ctx.stroke();
		}
	}
	ctx.restore();
}
