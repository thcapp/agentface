/** Valid face states. */
export const VALID_STATES = new Set([
	"idle", "thinking", "speaking", "listening",
	"reacting", "puzzled", "alert", "working", "sleeping",
	"waiting", "loading",
]);

/** Valid emotions. */
export const VALID_EMOTIONS = new Set([
	"neutral", "happy", "sad", "confused",
	"excited", "concerned", "surprised", "playful",
	"frustrated", "skeptical", "determined", "embarrassed", "proud",
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface FaceStateData {
	state: string;
	amplitude: number;
	emotion: string;
	emotionSecondary: string;
	emotionBlend: number;
	intensity: number;
	progress: number | null;
	lookAt: { x: number; y: number };
	color: string | null;
	text: string | null;
	textDuration: number;
	detail: string | null;
	winkLeft: number;
	winkRight: number;
	_ts: number;
}

export function createDefaultState(): FaceStateData {
	return {
		state: "idle",
		amplitude: 0.0,
		emotion: "neutral",
		emotionSecondary: "neutral",
		emotionBlend: 0,
		intensity: 1,
		progress: null,
		lookAt: { x: 0, y: 0 },
		color: null,
		text: null,
		textDuration: 3000,
		detail: null,
		winkLeft: 0,
		winkRight: 0,
		_ts: Date.now(),
	};
}

/** Come to rest. A finished line keeps its mood; running out of time or losing the agent clears all of it. */
export function rest(current: FaceStateData, state: "idle" | "sleeping", keepMood: boolean): void {
	Object.assign(current, { state, amplitude: 0, text: null, _ts: Date.now() });
	if (!keepMood) Object.assign(current, { emotion: "neutral", emotionSecondary: "neutral", emotionBlend: 0, intensity: 1 });
}

/** Clamp a real number. Strings, objects and non-finite values leave the state alone. */
function number(value: unknown, min: number, max: number, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** Merge a partial update into current state with validation. */
export function mergeState(current: FaceStateData, partial: Record<string, unknown>): void {
	if (partial.type === "reset") {
		Object.assign(current, createDefaultState());
		return;
	}

	if (partial.state !== undefined && VALID_STATES.has(partial.state as string)) {
		current.state = partial.state as string;
	}
	current.amplitude = number(partial.amplitude, 0, 1, current.amplitude);
	if (partial.emotion !== undefined && VALID_EMOTIONS.has(partial.emotion as string)) {
		current.emotion = partial.emotion as string;
	}
	if (partial.emotionSecondary !== undefined && VALID_EMOTIONS.has(partial.emotionSecondary as string)) {
		current.emotionSecondary = partial.emotionSecondary as string;
	}
	current.emotionBlend = number(partial.emotionBlend, 0, 1, current.emotionBlend);
	current.intensity = number(partial.intensity, 0, 1, current.intensity);
	if (partial.progress !== undefined) {
		const progress = number(partial.progress, 0, 1, -1);
		if (partial.progress === null) current.progress = null;
		else if (progress >= 0) current.progress = progress;
	}
	if (partial.lookAt !== undefined && typeof partial.lookAt === "object" && partial.lookAt !== null) {
		const la = partial.lookAt as { x?: unknown; y?: unknown };
		current.lookAt.x = number(la.x, -1, 1, current.lookAt.x);
		current.lookAt.y = number(la.y, -1, 1, current.lookAt.y);
	}
	if (partial.color === null || (typeof partial.color === "string" && HEX_COLOR_RE.test(partial.color))) {
		current.color = partial.color;
	}
	if (partial.text !== undefined) {
		current.text = typeof partial.text === "string" ? partial.text : null;
	}
	if (partial.detail !== undefined) {
		current.detail = typeof partial.detail === "string" ? partial.detail : null;
	}
	if (partial.textDuration !== undefined) {
		current.textDuration = number(partial.textDuration, 500, 30000, 3000);
	}
	current.winkLeft = number(partial.winkLeft, 0, 1, current.winkLeft);
	current.winkRight = number(partial.winkRight, 0, 1, current.winkRight);

	current._ts = Date.now();
}

/** States an agent may hold indefinitely without being returned to idle. */
export function holdsWithoutTimeout(state: string): boolean {
	return state === "sleeping" || state === "waiting";
}

/** Text and detail belong to one update. Clear them once sent so later updates do not repeat them. */
export function clearEphemeral(current: FaceStateData): void {
	current.text = null;
	current.detail = null;
}

/** Return state without internal fields. */
export function publicState(current: FaceStateData): Omit<FaceStateData, "_ts"> {
	const { _ts, ...rest } = current;
	return rest;
}
