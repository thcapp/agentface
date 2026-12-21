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

/** Clamp a real number. Strings, objects and non-finite values are not numbers. */
function number(value: unknown, min: number, max: number): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : undefined;
}

/** How each field is read. Undefined means the face cannot use the value. */
const READERS: Record<string, (value: unknown) => unknown> = {
	state: value => VALID_STATES.has(value as string) ? value : undefined,
	emotion: value => VALID_EMOTIONS.has(value as string) ? value : undefined,
	emotionSecondary: value => VALID_EMOTIONS.has(value as string) ? value : undefined,
	emotionBlend: value => number(value, 0, 1),
	intensity: value => number(value, 0, 1),
	amplitude: value => number(value, 0, 1),
	progress: value => value === null ? null : number(value, 0, 1),
	color: value => value === null || (typeof value === "string" && HEX_COLOR_RE.test(value)) ? value : undefined,
	text: value => value === null || typeof value === "string" ? value : undefined,
	detail: value => value === null || typeof value === "string" ? value : undefined,
	textDuration: value => number(value, 500, 30000),
	winkLeft: value => number(value, 0, 1),
	winkRight: value => number(value, 0, 1),
};

const MAX_NAMED = 10;
const MAX_NAME_CHARS = 40;
/** Fields that say how to send an update rather than what the face does. */
const ENVELOPE = new Set(["type", "_ts"]);

export interface Update {
	reset: boolean;
	changes: Partial<Omit<FaceStateData, "lookAt">> & { lookAt?: { x?: number; y?: number } };
	/** Names, never values, of the fields the face cannot use. Short enough to send back. */
	ignored: string[];
}

/**
 * Read an update without applying it. Strings where numbers belong, unknown names
 * and values outside a list are ignored and named; numbers out of range are clamped.
 * `line` also accepts the fields that only /api/speak uses.
 */
export function readUpdate(partial: Record<string, unknown>, line = false): Update {
	const changes: Update["changes"] = {};
	const ignored: string[] = [];
	const ignore = (name: string) => { if (ignored.length < MAX_NAMED) ignored.push(name.slice(0, MAX_NAME_CHARS)); };
	for (const [name, read] of Object.entries(READERS)) {
		if (partial[name] === undefined) continue;
		const value = read(partial[name]);
		if (value === undefined) ignore(name);
		else Object.assign(changes, { [name]: value });
	}
	const gaze = partial.lookAt;
	if (typeof gaze === "object" && gaze !== null) {
		for (const [axis, given] of Object.entries(gaze)) {
			const value = axis === "x" || axis === "y" ? number(given, -1, 1) : undefined;
			if (value === undefined) ignore(`lookAt.${axis}`);
			else changes.lookAt = { ...changes.lookAt, [axis]: value };
		}
	} else if (gaze !== undefined) ignore("lookAt");

	const reset = partial.type === "reset";
	if (partial.type !== undefined && partial.type !== "state" && !reset) ignore("type");
	if (line && partial.releaseAfterMs !== undefined && releaseDelay(partial.releaseAfterMs) === null) ignore("releaseAfterMs");
	for (const name of Object.keys(partial)) {
		if (Object.hasOwn(READERS, name) || name === "lookAt" || ENVELOPE.has(name)) continue;
		if (!line || (name !== "expectAudio" && name !== "releaseAfterMs")) ignore(name);
	}
	return { reset, changes, ignored };
}

/** Nothing in it could be used. An empty update is not useless: it keeps a face awake. */
export function isUseless(update: Update): boolean {
	return update.ignored.length > 0 && !update.reset && Object.keys(update.changes).length === 0;
}

/** Milliseconds until a line releases itself, or null when it was not asked to. */
export function releaseDelay(value: unknown): number | null {
	return typeof value === "number" && value >= 1 && value <= 30_000 ? Math.ceil(value) : null;
}

/** Merge a partial update into current state with validation. */
export function mergeState(current: FaceStateData, partial: Record<string, unknown>): void {
	const { reset, changes: { lookAt, ...changes } } = readUpdate(partial);
	if (reset) {
		Object.assign(current, createDefaultState());
		return;
	}
	Object.assign(current, changes, { _ts: Date.now() });
	Object.assign(current.lookAt, lookAt);
	// One-off words that cannot be shown clear the ones before them.
	if (partial.text !== undefined && changes.text === undefined) current.text = null;
	if (partial.detail !== undefined && changes.detail === undefined) current.detail = null;
	if (partial.textDuration !== undefined && changes.textDuration === undefined) current.textDuration = 3000;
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
