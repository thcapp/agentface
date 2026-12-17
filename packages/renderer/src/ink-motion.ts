import type { InterpolationContext } from "./interpolation.js";
import type { TargetState } from "./types.js";

// A beat has a soft attack and release. It is sampled on the action clock;
// changing the frame rate cannot lengthen it or make the recoil repeat.
function beat(time: number, start: number, duration: number): number {
	const t = (time - start) / duration;
	return t <= 0 || t >= 1 ? 0 : Math.sin(t * Math.PI) ** 2;
}

/** Secondary acting for the ink eye. Explicit gaze always takes priority. */
export function inkMotion(t: TargetState, ctx: InterpolationContext) {
	const time = ctx.stateTime;
	const since = ctx.transitionElapsed;
	const free = ctx.lastLookAtElapsed > 0.3 && t.lookX === 0 && t.lookY === 0;
	let zoom = 0;
	let tilt = 0;
	let lid = 0;
	let scale = 0;
	let gaze: [number, number] | undefined;
	switch (t.state) {
		case "alert":
		case "reacting": {
			const startle = t.state === "alert";
			const windup = beat(time, 0, 0.12);
			const spring = beat(time, 0.07, startle ? 0.23 : 0.34);
			zoom = 0.054 * spring - 0.025 * windup;
			lid = (startle ? -0.55 : -0.32) * windup;
			if (!startle) tilt = -0.025 * spring + 0.014 * beat(time, 0.37, 0.28);
			break;
		}
		case "thinking":
			if (free) gaze = [0.56 - beat(time % 5.4, 2.5, 1.15), -0.6];
			break;
		case "working":
			if (free) {
				// Read across, then flick back to the start of the next line.
				const line = time % 2.6;
				gaze = [line < 2.24 ? -0.55 + Math.floor(line / 0.56) * 0.36 : -0.55, 0.39];
			}
			break;
		case "listening":
			tilt = 0.022 * beat(time, 0.18, 0.35) - 0.044 * beat(time, 0.56, 0.6);
			zoom = 0.034 * beat(time, 0.08, 1.03);
			break;
		case "puzzled":
			tilt = -0.091 * beat(time, 0, 0.42);
			scale = 0.09 * beat(time, 0.34, 0.35);
			break;
		case "waiting":
			if (free && time % 5 < 1.55) gaze = [-0.59, 0.26];
			break;
		case "loading":
			if (t.progress == null) lid = 0.23 * beat(time % 2.4, 0.55, 1.22);
			break;
	}
	if (t.state !== "sleeping") {
		const pop = beat(since, 0.04, 0.31) - 0.44 * beat(since, 0.33, 0.26);
		const blend = t.emotionSecondary === "neutral" ? 0 : t.emotionBlend;
		const accent = (emotion: TargetState["emotion"], weight: number) => {
			const amount = pop * t.intensity * weight;
			if (emotion === "excited" || emotion === "surprised") scale += 0.15 * amount;
			if (emotion === "playful" || emotion === "skeptical") tilt -= 0.035 * amount;
		};
		accent(t.emotion, 1 - blend);
		if (blend) accent(t.emotionSecondary, blend);
	}
	return { zoom, tilt, scale, lid, gaze };
}
