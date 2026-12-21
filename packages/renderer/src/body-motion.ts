import { clamp, dlerp } from "./math.js";
import type { CurrentState, FaceEmotion, FaceGeometry, FaceState, TargetState } from "./types.js";

// Positive lifts a hand out from the body. A negative value tucks it in.
// Right is on the viewer's right, as for winkRight.
const stance: Record<FaceState, [number, number]> = {
	idle: [0, 0], thinking: [-.16, .58], listening: [.46, .06], speaking: [.08, .18],
	reacting: [.74, .86], puzzled: [.65, .32], alert: [.93, .95], sleeping: [-.76, -.76],
	working: [.23, .02], waiting: [-.14, .04], loading: [.14, .14],
};
const feeling: Record<FaceEmotion, [number, number]> = {
	neutral: [0, 0], happy: [.22, .3], sad: [-.63, -.51], confused: [.18, .38],
	excited: [.84, .9], concerned: [-.34, .14], surprised: [.69, .74], playful: [.19, .8],
	frustrated: [.54, -.19], skeptical: [.4, -.26], determined: [.29, .29],
	embarrassed: [-.28, -.38], proud: [.12, .5],
};

export function updateBodyPose(c: CurrentState, t: TargetState, g: FaceGeometry, dt: number, reduced: boolean) {
	c.bodyPose ??= { left: 0, right: 0, voice: 0, sleep: 0, sway: 0 };
	const pose = c.bodyPose;
	const speed = clamp(g.animSpeed, .1, 3);
	const asleep = t.state === "sleeping";
	const talking = !asleep && (t.state === "speaking" || t.articulating);
	const loud = talking && !reduced ? clamp(c.amplitude, 0, 1) : 0;
	pose.voice = dlerp(pose.voice, loud, (loud > pose.voice ? .22 : .098) * speed, dt);
	pose.sleep = dlerp(pose.sleep, asleep ? 1 : 0, .085 * speed, dt);
	// Unlike the expression timer this phase survives every change of mood or state.
	if (!reduced && g.bodyMotionIdleSwayRate > 0) {
		pose.sway = (pose.sway + dt * g.bodyMotionIdleSwayRate * (1 - pose.sleep * .62)) % (2 * Math.PI);
	}
	const base = stance[t.state];
	const a = feeling[t.emotion];
	const b = feeling[t.emotionSecondary];
	const blend = t.emotionSecondary === "neutral" ? 0 : t.emotionBlend;
	const emphasis = asleep ? 0 : t.intensity * clamp(g.animRange, .3, 1.45);
	const beat = reduced || !talking ? 0 : Math.sin(pose.sway * 3);
	const speedUp = t.state === "alert" || t.state === "reacting";
	for (const side of [0, 1] as const) {
		const key = side === 0 ? "left" : "right";
		const mood = (a[side] + (b[side] - a[side]) * blend) * emphasis;
		// Leave room for a syllable to lift a hand even in the happiest pose.
		const resting = clamp(base[side] + mood, -1, talking && !reduced ? .62 : 1);
		const speak = reduced ? 0 : pose.voice * (.52 + (side ? beat : -beat) * .38);
		const lift = resting + speak * Math.min(1, 1 - resting);
		pose[key] = dlerp(pose[key], lift, (speedUp ? .24 : side ? .136 : .114) * speed, dt);
	}
}
