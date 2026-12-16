import type { CurrentState, FaceGeometry, FaceState } from "../types.js";

/** Small state cues beside the head: working and thinking dots, and sleeping z's. */
export function drawStateIndicators(
	ctx: CanvasRenderingContext2D,
	c: CurrentState,
	G: FaceGeometry,
	activeState: FaceState,
	stateTime: number,
	unit: number,
	cx: number,
	cy: number,
	breathY: number,
): void {
	// Working dots (gear indicator)
	if (activeState === "working" && c.pulse > 0.01) {
		ctx.save();
		ctx.globalAlpha = c.pulse * 0.5;
		for (let i = 0; i < 4; i++) {
			const a = stateTime * 2 + i * Math.PI / 2;
			ctx.beginPath();
			ctx.arc(
				cx + unit * 0.2 + Math.cos(a) * unit * 0.03,
				cy - unit * 0.16 + breathY + Math.sin(a) * unit * 0.03,
				unit * 0.007, 0, Math.PI * 2,
			);
			ctx.fillStyle = G.featureColor;
			ctx.fill();
		}
		ctx.restore();
	}

	// Thinking dots
	if (activeState === "thinking" && c.pulse > 0.01) {
		ctx.save();
		ctx.globalAlpha = c.pulse * 0.6;
		for (let i = 0; i < 3; i++) {
			const a = stateTime * 1.5 + i * (Math.PI * 2 / 3);
			ctx.beginPath();
			ctx.arc(
				cx + unit * 0.2 + Math.cos(a) * unit * 0.03,
				cy - unit * 0.16 + breathY + Math.sin(a) * unit * 0.03,
				unit * 0.009 * (1 - i * 0.15), 0, Math.PI * 2,
			);
			ctx.fillStyle = G.featureColor;
			ctx.fill();
		}
		ctx.restore();
	}

	// Sleeping Zzz
	if (activeState === "sleeping" && c.lidTop < 0.15) {
		ctx.save();
		ctx.fillStyle = G.featureColor;
		const ph = stateTime * 0.5;
		for (let i = 0; i < 3; i++) {
			const p = ((ph + i * 0.5) % 2) / 2;
			ctx.globalAlpha = 0.7 * (1 - p);
			ctx.font = `bold ${unit * (0.03 + p * 0.02)}px sans-serif`;
			ctx.fillText("z", cx + unit * 0.16 + p * unit * 0.09, cy - unit * 0.09 - p * unit * 0.12);
		}
		ctx.restore();
	}
}
