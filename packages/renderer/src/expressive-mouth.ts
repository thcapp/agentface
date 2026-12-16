import type { CurrentState } from "./types.js";

type Paint = string | CanvasGradient;
type Context = CanvasRenderingContext2D;

// Only authored path literals enter the cache. All motion is applied via transforms.
const paths = new Map<string, Path2D>();
function vector(data: string) {
	let path = paths.get(data);
	if (!path) {
		path = new Path2D(data);
		paths.set(data, path);
	}
	return path;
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
	round: boolean,
) {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(unit, unit);
	ctx.rotate(c.mouthAsymmetry * 0.09);
	ctx.lineJoin = "round";
	const w = Math.min(0.44, (width / unit) * 0.94);
	const open = Math.max(0, Math.min(1, c.mouthOpen));
	ctx.lineCap = "round";
	ctx.strokeStyle = ink;
	if (style === "equalizer") {
		ctx.lineWidth = w * 0.14;
		for (let i = -4; i <= 4; i++) {
			const u = i / 4;
			const h =
				0.001 +
				open * (0.028 + 0.046 * Math.cos(i * 2 + c.amplitude * 7) ** 2) * (1 - 0.5 * Math.abs(u));
			const cy = -u * u * (0.018 + c.happiness * 0.05) + u * c.confusion * 0.02;
			ctx.beginPath();
			ctx.moveTo(u * w, cy - h);
			ctx.lineTo(u * w, cy + h);
			ctx.stroke();
		}
	} else {
		const narrow = round && !line;
		const r = w * (narrow ? 0.32 : 1 - 0.23 * c.amplitude);
		const lift = narrow
			? -0.084
			: Math.max(-0.13, Math.min(0.19, w * (0.35 + 0.88 * c.happiness - 0.22 * c.confusion))) -
				open * 0.15;
		const gap = line ? 0 : Math.min(0.24, 0.035 + 0.27 * open);
		const edge = -lift - gap * 0.35;
		const skew = c.confusion * w * 0.16;
		const top = edge + lift / 0.75;
		const side = r * (narrow ? 1 : 0.63);
		const mouth = new Path2D();
		mouth.moveTo(-r, edge);
		mouth.bezierCurveTo(-side, top + skew, side, top - skew, r, edge);
		ctx.lineWidth = Math.min(0.022, w * 0.085);
		if (!line) {
			mouth.bezierCurveTo(side, top + gap / 0.75 - skew, -side, top + gap / 0.75 + skew, -r, edge);
			mouth.closePath();
			ctx.save();
			ctx.clip(mouth);
			const g = ctx.createLinearGradient(0, -gap * 0.35, 0, gap * 0.65);
			g.addColorStop(0, "#240e25");
			g.addColorStop(1, "#84223d");
			ctx.fillStyle = g;
			ctx.fill(mouth);
			ctx.fillStyle = "#ff6983";
			ctx.beginPath();
			ctx.ellipse(-r * 0.08, gap * 0.64, r * 0.67, gap * 0.34, 0, 0, Math.PI * 2);
			ctx.fill();
			if (!narrow && gap > 0.065) {
				ctx.fillStyle = "#fffaea";
				ctx.translate(0, Math.min(0.04, gap * 0.25));
				const teeth = new Path2D();
				teeth.moveTo(-r, edge);
				teeth.bezierCurveTo(-side, top + skew, side, top - skew, r, edge);
				teeth.lineTo(r, -1);
				teeth.lineTo(-r, -1);
				ctx.fill(teeth);
			}
			ctx.restore();
		}
		ctx.stroke(mouth);
		if (!narrow && lift > 0.03) {
			for (const sign of [-1, 1]) {
				ctx.beginPath();
				ctx.moveTo(sign * (r - 0.014), edge - 0.012);
				ctx.quadraticCurveTo(sign * r, edge - 0.011, sign * (r + 0.012), edge + 0.013);
				ctx.stroke();
			}
		}
	}
	ctx.restore();
}
