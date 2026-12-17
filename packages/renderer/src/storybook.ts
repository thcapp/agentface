import { resolveMouthRenderer } from "./draw/mouth.js";
import { clamp } from "./draw/shared.js";
import { dlerp } from "./math.js";
import type { CurrentState, FaceGeometry, TargetState } from "./types.js";

/** Blend a held expression and a speech gesture before the jaw's physical stop. */
export function updateStorybook(
	current: CurrentState,
	target: TargetState,
	g: FaceGeometry,
	rest: number,
	dt: number,
): number {
	const { state, emotion, emotionSecondary, intensity } = target;
	const blend = emotionSecondary === "neutral" ? 0 : target.emotionBlend;
	const speaking = state === "speaking" || !!target.articulating;
	const pose = g.stateOverrides[state];
	const first = g.emotionOverrides[emotion];
	const second = g.emotionOverrides[emotionSecondary];

	function control(key: string, fallback: number) {
		const base = typeof pose?.[key] === "number" ? pose[key] : fallback;
		if (g.lockMouth) return clamp(base, 0, 1);
		const a = typeof first?.[key] === "number" ? first[key] : 0;
		const b = typeof second?.[key] === "number" ? second[key] : 0;
		return clamp(base + (a + (b - a) * blend) * intensity * g.animRange, 0, 1);
	}

	const mode = speaking ? "speaking" : state;
	function fillFor(feeling: typeof emotion) {
		return resolveMouthRenderer(g, mode, feeling, "neutral", 0) === "fill" ? 1 : 0;
	}
	const base = fillFor("neutral");
	const filled = fillFor(emotion) * (1 - blend) + fillFor(emotionSecondary) * blend;
	const fill = state === "sleeping" ? 0 : base + (filled - base) * intensity;
	const opening = clamp(current.amplitude, 0, 1);
	let round = control("mouthRound", state === "alert" ? 0.85 : 0);
	let teeth = control("mouthTeeth", 0.22);
	let purse = 0;
	let tongue = 0;
	let jaw = state === "sleeping" ? 0 : rest;
	if (speaking) {
		// A timed closure can occur during quite a loud /m/. In the absence of
		// timing, use the envelope alone; never guess a vowel with a clock.
		const energy = Math.sqrt(opening);
		const idle = state === "speaking" ? g.speakBase : 0;
		jaw = idle + (0.95 - idle) * (opening * 0.54 + energy * 0.46);
		round *= 0.38;
		teeth = 0.24;
		switch (target.viseme) {
			case "closed":
				jaw = 0;
				round = 0;
				break;
			case "teeth":
				jaw = 0.16 + opening * 0.09;
				teeth = 1;
				break;
			case "wide":
				jaw = 0.24 + opening * 0.32;
				round = 0;
				teeth = 0.4;
				break;
			case "purse":
				jaw = 0.16 + energy * 0.24;
				round = 0.96;
				teeth = 0;
				purse = 1;
				break;
			case "tongue":
				jaw = 0.39 + opening * 0.22;
				round = 0;
				teeth = 0.2;
				tongue = 1;
				break;
			case "round":
				jaw = 0.28 + energy * 0.48;
				round = 1;
				teeth = 0;
				break;
			case "open":
				jaw = 0.29 + energy * 0.69;
				round = 0;
				break;
		}
	}

	const speed = speaking ? 0.49 : 0.22 * g.animSpeed;
	// Cheeks have more inertia than the lips and teeth. A brief consonant
	// should not pull the entire grin in and out in a single frame.
	const cheekSpeed = speaking ? 0.32 : speed;
	current.lipRound = dlerp(current.lipRound ?? 0, round, cheekSpeed, dt);
	current.lipPurse = dlerp(current.lipPurse ?? 0, purse, cheekSpeed, dt);
	current.lipTongue = dlerp(current.lipTongue ?? 0, tongue, speed, dt);
	current.lipTeeth = dlerp(current.lipTeeth ?? 0, teeth, speed, dt);
	current.lipSpeech = dlerp(current.lipSpeech ?? 0, speaking ? 1 : 0, speed, dt);
	current.lipFill = dlerp(current.lipFill ?? 0, fill, speed, dt);
	return jaw;
}
