import type { CurrentState, FaceState } from "./types.js";

/** Faces up to this many CSS pixels move too few pixels per frame to need every frame. */
const SMALL_FACE = 200;
/** Half of a 60 Hz display, less some slack for uneven frame times. */
const RELAXED_INTERVAL_SEC = 1 / 30 - 0.004;
const CALM_STATES: ReadonlySet<FaceState> = new Set(["idle", "sleeping", "waiting"]);
/** Change per frame above which an eye or lid movement should stay fully smooth. */
const QUICK_MOVE = 0.01;
const QUICK_PARTS = ["lidTop", "winkL", "winkR", "lookX", "lookY"] as const;

/**
 * Decides which animation frames are worth painting. Painting costs far more than working
 * out the next pose, so the pose is always updated and only the canvas work is skipped.
 */
export class FramePacer {
	/** False while the face cannot be seen; nothing is painted. */
	visible = true;
	/** Time since the last painted frame. */
	elapsed = 0;
	private due = true;
	private previous: Record<(typeof QUICK_PARTS)[number], number> | null = null;

	/** With `relax` off, every frame of a visible face is painted. */
	constructor(private readonly relax: boolean) {}

	/** Paint the next frame whatever else is true, for example because the canvas was cleared. */
	invalidate(): void {
		this.due = true;
	}

	shouldPaint(
		dt: number,
		size: number,
		state: FaceState,
		sinceTransition: number,
		current: Pick<CurrentState, (typeof QUICK_PARTS)[number] | "amplitude">,
		reducedMotion = false,
	): boolean {
		this.elapsed += dt;
		const before = this.previous;
		const quick = !before || QUICK_PARTS.some((part) => Math.abs(current[part] - before[part]) > QUICK_MOVE);
		this.previous = { lidTop: current.lidTop, winkL: current.winkL, winkR: current.winkR, lookX: current.lookX, lookY: current.lookY };
		if (!this.visible) return false;
		const staticCue = reducedMotion && (state === "thinking" || state === "working");
		const calm = (CALM_STATES.has(state) || staticCue) && sinceTransition > 0.5 && current.amplitude < 0.01 && !quick;
		const relaxed = this.relax && (size <= SMALL_FACE || calm);
		return this.due || !relaxed || this.elapsed >= RELAXED_INTERVAL_SEC;
	}

	painted(): void {
		this.elapsed = 0;
		this.due = false;
	}
}
