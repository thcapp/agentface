export { OUTFITS, dressFace, screenHeadFill } from "./wardrobe.js";
export { WEARABLES, type WearableDefinition, type WearableStyle } from "./types.js";
export * from "./options.js";
export { bodyPreset, effectiveHeadShape } from "./body-choice.js";
export { resolveBody } from "./body.js";
export { BODY_LABELS, hasBody, isHeadless, parseBodyChoice, withBody, withRoundHead, type BodyChoice } from "./body-choice.js";
export type { ArtLayer, ArtNumber, ArtPaint, ArtPair, CharacterArt } from "./character-art.js";
export type {
	AccessoryDefinition,
	AccessoryLayer,
	AccessoryPhysicsState,
	AccessoryType,
	BodyArmStyle,
	BodyShape,
	BrowRenderer,
	CurrentState,
	DecorationType,
	EyelashStyle,
	EyeStyle,
	FaceDecoration,
	FaceDefinition,
	FaceEmotion,
	FaceGeometry,
	FaceState,
	HeadShape,
	MouthStyle,
	NoseStyle,
	PerEyeOverride,
	SpecularShape,
	StateUpdate,
	StyleVariant,
	TargetState,
	Viseme,
} from "./types.js";

export { STATES, EMOTIONS, VISEMES, DEFAULT_STATE_COLORS, DEFAULT_EMOTION_COLORS } from "./types.js";
export { renderFaceStill, type StillFocus, type StillOptions } from "./still.js";
export { dlerp, hexToRGB, rgbToHex } from "./math.js";
export { createDefaultGeometry, applyFaceDefinition, createStateColors, createEmotionColors } from "./face-loader.js";
export { parsePackRef, resolvePack, serializePackRef, validatePack } from "./pack-resolver.js";
export type { PackRef, PackSource, ResolveResult } from "./pack-resolver.js";
export {
	hslToHex,
	hexToHSL,
	interpolateColorHSL,
	relativeLuminance,
	contrastRatio,
	generateStateColors as generateStateColorsFromSeed,
	generateEmotionColors as generateEmotionColorsFromSeed,
	generateFullPalette,
	generateProportions,
	applyPersonalityToGeometry,
	ARCHETYPES,
	computeEnergy,
	generateFromArchetype,
	generateFromPersonality,
	generateFromDescription,
	interpolatePacks,
	evolve,
} from "./face-generator.js";
export type { Archetype, Personality } from "./face-generator.js";

import { createAnticipationState, createBlinkState, createMicroState } from "./blink.js";
import type { AnticipationState, BlinkState, MicroState } from "./blink.js";
import { createColorState, drawFace, resolveFaceColor } from "./draw.js";
import { advanceColor } from "./draw/color.js";
import { computeSceneFrame, sceneCenterX } from "./draw/scene.js";
import {
	createAntennaPhysicsState,
	isAntennaPhysicsStateValid,
	resolveAntennaPhysicsConfig,
	simulateAntennaPhysicsStep,
	type AccessorySimulationFrame,
} from "./accessory-physics.js";
import { hexToRGB } from "./math.js";
import type { ColorState } from "./draw.js";
import { FramePacer } from "./frame-pacing.js";
import { sameFace, smooth, timing, type AppearanceTransition } from "./transition.js";
import { beginChange, freezeChange, paintBlend, type Change } from "./draw/change.js";
import { paintTrace } from "./trace.js";
export type { AppearanceTransition } from "./transition.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors, normalizeFaceDefinition } from "./face-loader.js";
import { createCurrentState, createTargetState, interpolate } from "./interpolation.js";
import type { InterpolationContext } from "./interpolation.js";
import type {
	AccessoryPhysicsState,
	CurrentState,
	FaceDefinition,
	FaceEmotion,
	FaceGeometry,
	FaceState,
	StateUpdate,
	StyleVariant,
	TargetState,
	Viseme,
} from "./types.js";
import { EMOTIONS, STATES, VISEMES } from "./types.js";

function clamp(val: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, val));
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const ACCESSORY_PHYSICS_STEP_SEC = 1 / 120;
const ACCESSORY_PHYSICS_MAX_SUBSTEPS = 8;
const ACCESSORY_PHYSICS_RESET_DT_SEC = 0.25;

export interface FaceRendererOptions {
	/** Canvas element to render onto. */
	canvas: HTMLCanvasElement;
	/** Initial style variant. */
	style?: StyleVariant;
	/** Respect prefers-reduced-motion. */
	reducedMotion?: boolean;
	/** Draw debug guides (anchors/bounds) over features. */
	debugOverlay?: boolean;
	/** Paint about 30 frames a second while the face is small or calm. Off by default. */
	saveFrames?: boolean;
}

/**
 * Core face renderer — framework-agnostic Canvas2D engine.
 *
 * Usage:
 * ```ts
 * const renderer = new FaceRenderer({ canvas: myCanvas });
 * renderer.start();
 * renderer.setState({ state: "thinking", emotion: "happy" });
 * ```
 */
export class FaceRenderer {
	private loadedPack?: FaceDefinition;
	private painted = false;
	private change?: Change;
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private width = 0;
	private height = 0;
	private pixelRatio = 0;
	private rafId: number | null = null;
	private started = false;
	private lastTime = 0;

	// State
	private target: TargetState;
	private current: CurrentState;
	private interpCtx: InterpolationContext;
	private blink: BlinkState;
	private micro: MicroState;
	private colorState: ColorState;
	private geom: FaceGeometry;
	private stateColors: Record<string, string>;
	private emotionColors: Record<string, string | null>;
	private style: StyleVariant;
	private disconnected = false;
	private debugOverlay = false;
	private accessoryPhysics = new Map<string, AccessoryPhysicsState>();
	private accessoryPhysicsAccumulator = 0;
	private pacer: FramePacer;

	// Callbacks
	private onStateChange: ((state: FaceState, prev: FaceState) => void) | null = null;

	constructor(options: FaceRendererOptions) {
		this.canvas = options.canvas;
		this.style = options.style ?? "classic";

		// Context attributes cannot change after creation; all styles support switching to an overlay.
		this.ctx = this.canvas.getContext("2d", { alpha: true })!;

		this.target = createTargetState();
		this.current = createCurrentState();
		this.interpCtx = {
			activeState: "idle",
			activeEmotion: "neutral",
			stateTime: 0,
			lastLookAtElapsed: 0,
			transitionElapsed: 0,
			reducedMotion: options.reducedMotion ?? false,
			anticipation: createAnticipationState(),
		};
		this.blink = createBlinkState();
		this.micro = createMicroState();
		this.colorState = createColorState();
		this.geom = createDefaultGeometry();
		this.stateColors = createStateColors();
		this.emotionColors = createEmotionColors();
		this.debugOverlay = !!options.debugOverlay;
		this.pacer = new FramePacer(!!options.saveFrames);
	}

	private resetFaceConfig(): void {
		this.setArticulation(false);
		this.pacer.invalidate();
		this.geom = createDefaultGeometry();
		this.stateColors = createStateColors();
		this.emotionColors = createEmotionColors();
		this.resetAccessoryPhysics();
	}

	private resetAccessoryPhysics(): void {
		this.accessoryPhysics.clear();
		this.accessoryPhysicsAccumulator = 0;
	}

	/** Start the animation loop. */
	start(): void {
		this.started = true;
		if (!this.pacer.visible || this.rafId !== null) return;
		this.lastTime = performance.now();
		this.rafId = requestAnimationFrame(this.loop);
	}

	/** Stop the animation loop. */
	stop(): void {
		this.started = false;
		this.cancelFrame();
	}

	private cancelFrame(): void {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
	}

	/** Whether the animation loop is running. */
	get running(): boolean {
		return this.rafId !== null;
	}

	/** Update canvas dimensions (call after resize). */
	resize(width: number, height: number): void {
		const dpr = typeof devicePixelRatio !== "undefined" ? devicePixelRatio : 1;
		const layoutChanged = width !== this.width || height !== this.height;
		if (!layoutChanged && dpr === this.pixelRatio) return;
		this.pixelRatio = dpr;
		this.canvas.width = width * dpr;
		this.canvas.height = height * dpr;
		this.painted = false;
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		this.width = width;
		this.height = height;
		// Simulated points are in CSS pixels, independent of backing resolution.
		if (layoutChanged) {
			this.resetAccessoryPhysics();
			if (this.change) {
				this.change.outgoingPhysics = undefined;
				const trace = this.change.trace;
				if (trace) {
					const forward = trace.end === 1;
					trace.from.scene = computeSceneFrame(width, height, forward ? this.change.geom : this.geom);
					trace.to.scene = computeSceneFrame(width, height, forward ? this.geom : this.change.geom);
				}
			}
		}
		this.pacer.invalidate();
		// ResizeObserver runs after animation callbacks, before compositing. A
		// cleared bitmap must show this pose now, without advancing either clock.
		if (this.running && this.pacer.visible && width > 0 && height > 0) this.paint(0);
	}

	/** Let the existing amplitude drive only the speaking mouth over the current pose. */
	setArticulation(enabled: boolean): void {
		const state = this.target.state;
		const next = enabled && state !== "sleeping" && state !== "listening" && state !== "speaking";
		if (!enabled) this.setViseme(null);
		if (next === !!this.target.articulating) return;
		this.target.articulating = next;
		this.pacer.invalidate();
	}

	/** Optional local timing for a speaking mouth. Clear it to resume amplitude alone. */
	setViseme(shape: Viseme | null): void {
		const speaking = this.target.state === "speaking" || this.target.articulating;
		const next = speaking && this.geom.mouthStyle === "storybook" && shape && VISEMES.includes(shape) ? shape : undefined;
		if (next === this.target.viseme) return;
		this.target.viseme = next;
		this.pacer.invalidate();
	}

	/** Apply a partial state update. */
	setState(update: StateUpdate): void {
		if (update.type === "reset") {
			this.setArticulation(false);
			this.target.state = "idle";
			this.target.emotion = "neutral";
			this.target.emotionSecondary = "neutral";
			this.target.emotionBlend = 0;
			this.target.intensity = 1.0;
			this.target.amplitude = 0;
			this.target.lookX = 0;
			this.target.lookY = 0;
			this.target.color = null;
			this.target.winkLeft = 0;
			this.target.winkRight = 0;
			this.target.progress = null;
			return;
		}
		if (update.state && STATES.includes(update.state) && this.target.state !== update.state) {
			this.setArticulation(false);
			this.target.state = update.state;
		}
		if (update.emotion && EMOTIONS.includes(update.emotion)) this.target.emotion = update.emotion;
		if (update.emotionSecondary && EMOTIONS.includes(update.emotionSecondary)) this.target.emotionSecondary = update.emotionSecondary;
		// Updates come from sockets, attributes and scripts. A field that is not a real
		// number is skipped on its own; the rest of the update still applies.
		const unit = (value: unknown, min = 0) => typeof value === "number" && Number.isFinite(value) ? clamp(value, min, 1) : undefined;
		const t = this.target;
		t.emotionBlend = unit(update.emotionBlend) ?? t.emotionBlend;
		t.intensity = unit(update.intensity) ?? t.intensity;
		t.amplitude = unit(update.amplitude) ?? t.amplitude;
		if (typeof update.lookAt === "object" && update.lookAt !== null) {
			const x = unit(update.lookAt.x, -1);
			const y = unit(update.lookAt.y, -1);
			if (x !== undefined) t.lookX = x;
			if (y !== undefined) t.lookY = y;
			if (x !== undefined || y !== undefined) this.interpCtx.lastLookAtElapsed = 0;
		}
		if (update.color === null || (typeof update.color === "string" && HEX_COLOR.test(update.color))) t.color = update.color;
		t.winkLeft = unit(update.winkLeft) ?? t.winkLeft;
		t.winkRight = unit(update.winkRight) ?? t.winkRight;
		if (update.progress === null) t.progress = null;
		else if (unit(update.progress) !== undefined) t.progress = unit(update.progress)!;
	}

	private resetExpression(): void {
		// Preserve the live input envelope, blink and breathing phases while a
		// draft is edited. No pack-specific expression or lip shape crosses over.
		const fresh = createCurrentState();
		if (this.geom.bodyEnabled) fresh.bodyPose = this.current.bodyPose;
		const keep = (key: "amplitude" | "mouthOpen" | "lidTop" | "breathe" | "pulse") =>
			Number.isFinite(this.current[key]) ? this.current[key] : fresh[key];
		this.current = { ...fresh, amplitude: keep("amplitude"), mouthOpen: keep("mouthOpen"), lidTop: keep("lidTop"), breathe: keep("breathe"), pulse: keep("pulse") };
	}

	/** Replace the character. Omit transition to cut immediately, including during an active swap. */
	loadFace(def: FaceDefinition, options?: AppearanceTransition): void {
		// Pack normalization adds defaults. Keep drafts and cached definitions intact,
		// and don't disturb the live scene if artwork or geometry fails to load.
		const candidate = structuredClone(def);
		const geom = createDefaultGeometry();
		const states = createStateColors();
		const emotions = createEmotionColors();
		normalizeFaceDefinition(candidate);
		applyFaceDefinition(candidate, geom, states, emotions);
		const duration = timing(options, this.interpCtx.reducedMotion);
		const active = this.change;
		let change: Change | undefined;
		if (duration.style !== "cut" && this.running && this.painted) {
			if (sameFace(this.loadedPack, candidate)) return;
			change = beginChange({
				canvas: this.canvas, width: this.width, height: this.height, style: this.style, current: this.current,
				from: this.geom, to: geom, color: this.colorState, source: this.loadedPack, candidate, active,
				destination: hexToRGB(resolveFaceColor(this.target, states, emotions, geom.emotionColorBlend)),
				physics: this.accessoryPhysics,
			}, duration);
		}

		this.change = change;
		this.loadedPack = candidate;
		this.geom = geom;
		this.stateColors = states;
		this.emotionColors = emotions;
		this.resetAccessoryPhysics();
		this.pacer.invalidate();
		if (change) {
			// Preserve the acting clock and live speech, but not unsupported lip shapes.
			if (geom.mouthStyle !== "storybook") this.setViseme(null);
			// Only a retrace returns to the exact pack that owned these points.
			if (change.trace && active?.outgoingPhysics) {
				for (const [id, state] of active.outgoingPhysics) this.accessoryPhysics.set(id, state);
			}
			return;
		}
		this.setArticulation(false);
		this.resetExpression();
		const [r, g, b] = hexToRGB(states.idle || "#4FC3F7");
		// Snap color to new pack's idle color
		this.colorState.r = r;
		this.colorState.g = g;
		this.colorState.b = b;

		// Reset blink and micro-expressions
		this.blink = createBlinkState();
		this.micro = createMicroState();
	}

	/** Reset to built-in default face configuration (no external face pack needed). */
	resetFace(): void {
		this.change = undefined;
		this.loadedPack = undefined;
		this.resetFaceConfig();
		this.resetExpression();
		const idleColor = this.stateColors.idle || "#4FC3F7";
		const [r, g, b] = hexToRGB(idleColor);
		this.colorState.r = r;
		this.colorState.g = g;
		this.colorState.b = b;
		this.blink = createBlinkState();
		this.micro = createMicroState();
		this.resetAccessoryPhysics();
	}

	private buildAccessorySimulationFrame(): AccessorySimulationFrame | null {
		if (!this.width || !this.height) return null;
		const scene = computeSceneFrame(this.width, this.height, this.geom);
		const unit = scene.unit;
		const cx = sceneCenterX(scene, this.current, this.interpCtx.stateTime, this.interpCtx.reducedMotion);
		const cy = scene.cy;
		const breathY = this.current.breathe * unit * this.geom.breathY;
		return {
			unit,
			cx,
			cy,
			breathY,
			stateTime: this.interpCtx.stateTime,
			reducedMotion: this.interpCtx.reducedMotion,
			activeState: this.interpCtx.activeState,
			target: this.target,
			current: this.current,
		};
	}

	private updateAccessoryPhysics(dt: number, rawDt: number): void {
		if (!this.geom.accessories.length || !this.width || !this.height) {
			this.resetAccessoryPhysics();
			return;
		}
		if (rawDt > ACCESSORY_PHYSICS_RESET_DT_SEC) {
			this.resetAccessoryPhysics();
		}

		const frame = this.buildAccessorySimulationFrame();
		if (!frame) return;

		const activeAntennaIds = new Set<string>();
		for (const accessory of this.geom.accessories) {
			if (accessory.enabled === false || accessory.type !== "antenna") continue;
			const physics = resolveAntennaPhysicsConfig(accessory, this.interpCtx.activeState, this.target);
			if (!physics.enabled) continue;
			activeAntennaIds.add(accessory.id);
		}

		if (!activeAntennaIds.size) {
			this.resetAccessoryPhysics();
			return;
		}
		for (const id of this.accessoryPhysics.keys()) {
			if (!activeAntennaIds.has(id)) this.accessoryPhysics.delete(id);
		}

		this.accessoryPhysicsAccumulator = Math.min(
			this.accessoryPhysicsAccumulator + dt,
			ACCESSORY_PHYSICS_STEP_SEC * ACCESSORY_PHYSICS_MAX_SUBSTEPS,
		);

		let steps = Math.floor(this.accessoryPhysicsAccumulator / ACCESSORY_PHYSICS_STEP_SEC);
		if (steps <= 0) return;
		steps = Math.min(steps, ACCESSORY_PHYSICS_MAX_SUBSTEPS);
		this.accessoryPhysicsAccumulator -= steps * ACCESSORY_PHYSICS_STEP_SEC;

		for (let stepIndex = 0; stepIndex < steps; stepIndex++) {
			const stepTime = ACCESSORY_PHYSICS_STEP_SEC * (stepIndex + 1);
			const stepFrame: AccessorySimulationFrame = {
				...frame,
				stateTime: frame.stateTime - dt + stepTime,
			};

			for (const accessory of this.geom.accessories) {
				if (accessory.enabled === false || accessory.type !== "antenna") continue;
				const physics = resolveAntennaPhysicsConfig(accessory, this.interpCtx.activeState, this.target);
				if (!physics.enabled) {
					this.accessoryPhysics.delete(accessory.id);
					continue;
				}

				let state = this.accessoryPhysics.get(accessory.id);
				if (!state || !isAntennaPhysicsStateValid(state, accessory)) {
					state = createAntennaPhysicsState(accessory, stepFrame);
					this.accessoryPhysics.set(accessory.id, state);
				}

				const ok = simulateAntennaPhysicsStep(
					state,
					accessory,
					physics,
					stepFrame,
					ACCESSORY_PHYSICS_STEP_SEC,
				);
				if (!ok) {
					this.accessoryPhysics.set(accessory.id, createAntennaPhysicsState(accessory, stepFrame));
				}
			}
		}
	}

	/** Set the rendering style variant. */
	setStyle(style: StyleVariant): void {
		// A snapshot includes its backdrop. Never draw a cached opaque rectangle into an overlay.
		if (this.change?.frozen && style !== this.style) this.finishChange(this.change);
		this.pacer.invalidate();
		if (style === "gradient" && this.change?.trace) {
			this.change.trace = undefined;
			this.change.style = "blend";
		}
		this.style = style;
	}

	/** Mark as disconnected (shows overlay). */
	setDisconnected(disconnected: boolean): void {
		this.pacer.invalidate();
		this.disconnected = disconnected;
	}

	/** Hidden faces retain the latest target but pause simulation and paint. */
	setVisible(visible: boolean): void {
		if (visible === this.pacer.visible) return;
		this.pacer.visible = visible;
		if (!visible) return this.cancelFrame();
		this.pacer.invalidate();
		if (this.started) this.start();
	}

	/** Update reduced-motion preference reactively. */
	setReducedMotion(reduced: boolean): void {
		if (this.interpCtx.reducedMotion === reduced) return;
		this.interpCtx.reducedMotion = reduced;
		this.pacer.invalidate();
		const change = this.change;
		if (reduced && change) {
			const now = performance.now();
			const remaining = change.ms - (now - change.start);
			if (remaining <= 0 || !this.painted) {
				this.finishChange(change);
				return;
			}
			freezeChange(change, this.canvas);
			change.color = { ...this.colorState };
			change.start = now;
			change.ms = Math.min(120, remaining);
		}
	}

	setDebugOverlay(enabled: boolean): void {
		this.debugOverlay = enabled;
	}

	/** Register a callback for state changes. */
	onStateChanged(cb: (state: FaceState, prev: FaceState) => void): void {
		this.onStateChange = cb;
	}

	/** Get current target state. */
	getState(): Readonly<TargetState> {
		return this.target;
	}

	/** The background color on screen now, part-way through any color change. */
	get backgroundColor(): string {
		const { r, g, b } = this.colorState;
		return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
	}

	/** Get current active state name. */
	get activeState(): FaceState {
		return this.interpCtx.activeState;
	}

	// --- Animation loop ---

	private loop = (now: number): void => {
		// Schedule before dispatching events so a listener can cancel the next frame.
		this.rafId = requestAnimationFrame(this.loop);
		// A callback timestamp can predate start() if it was sampled earlier in the frame.
		if (!Number.isFinite(now) || now < this.lastTime) return;
		const rawDt = (now - this.lastTime) / 1000;
		const dt = Math.min(rawDt, 0.1);
		this.lastTime = now;

		const prevState = this.interpCtx.activeState;
		const changed = interpolate(
			this.current, this.target, this.interpCtx,
			this.blink, this.micro, this.geom, dt,
		);
		if (changed && this.onStateChange) {
			this.onStateChange(this.interpCtx.activeState, prevState);
		}
		if (!this.running) return;
		this.updateAccessoryPhysics(dt, rawDt);

		const size = Math.max(this.width, this.height);
		const { activeState, transitionElapsed, reducedMotion } = this.interpCtx;
		if (this.change) this.pacer.invalidate();
		if (!this.pacer.shouldPaint(dt, size, activeState, transitionElapsed, this.current, reducedMotion)) return;

		this.paint(this.pacer.elapsed);
		this.pacer.painted();
	};

	private finishChange(change: Change) {
		this.colorState = change.destination;
		this.change = undefined;
	}

	private paint(elapsed: number): void {
		if (!this.canvas.width || !this.canvas.height) return;
		this.painted = true;
		const change = this.change;
		if (change) {
			const progress = (performance.now() - change.start) / change.ms;
			if (progress < 1) {
				// A new mood mid-change must ease in at this pack's usual speed, not
				// flash the backdrop to a new destination at the end of the change.
				const color = resolveFaceColor(this.target, this.stateColors, this.emotionColors, this.geom.emotionColorBlend);
				advanceColor(change.destination, color, this.interpCtx.activeState, this.geom, elapsed);
				this.paintChange(change, progress);
				return;
			}
			this.finishChange(change);
		}
		this.draw(this.ctx, this.geom, this.colorState, elapsed, 0);
	}

	private paintChange(change: Change, progress: number) {
		const { r, g, b } = change.destination;
		// The backdrop spans the display. A constant rate keeps it out of the
		// blink's acceleration and retraces any fraction on a shortened return.
		const colorT = change.trace && this.style === "classic" ? clamp(progress, 0, 1) : smooth(progress);
		this.colorState = {
			r: change.color.r + (r - change.color.r) * colorT,
			g: change.color.g + (g - change.color.g) * colorT,
			b: change.color.b + (b - change.color.b) * colorT,
		};
		if (change.trace) {
			const trace = change.trace;
			trace.position = trace.start + (trace.end - trace.start) * Math.max(0, progress);
			if (trace.position <= 0 || trace.position >= 1) {
				const incoming = trace.position === trace.end;
				this.draw(this.ctx, incoming ? this.geom : change.geom, this.colorState, 0, 0, incoming);
				return;
			}
			paintTrace(this.ctx, this.width, this.height, trace, change.geom, this.geom, this.current, this.target,
				this.interpCtx.activeState, this.style, this.colorState, this.disconnected, (incoming, shut, alpha) => {
					this.draw(this.ctx, incoming ? this.geom : change.geom, this.colorState, 0, 0, incoming, "minimal", shut, alpha);
				});
			return;
		}
		paintBlend(this.ctx, change, this.geom, progress, this.width, this.height, this.pixelRatio, this.style,
			(ctx, geom, incoming, squash) => {
				const color = change.style === "blend" ? this.colorState : incoming ? change.destination : change.color;
				this.draw(ctx, geom, color, 0, squash, incoming);
			});
	}

	private draw(ctx: CanvasRenderingContext2D, geom: FaceGeometry, color: ColorState, elapsed: number, squash: number,
		incoming = true, style = this.style, shut = squash, featureAlpha = 1) {
		const current = shut ? { ...this.current, lidTop: this.current.lidTop * (1 - shut) } : this.current;
		drawFace(
			ctx, this.width, this.height,
			current, this.target, geom,
			color, this.interpCtx.activeState,
			this.interpCtx.stateTime, style, elapsed,
			this.stateColors, this.emotionColors,
			this.disconnected,
			this.interpCtx.reducedMotion,
			this.geom.emotionColorBlend,
			this.debugOverlay,
			incoming ? this.accessoryPhysics : this.change?.outgoingPhysics ?? null, 1, geom.bodyEnabled ? 0 : squash, featureAlpha,
		);
	}
}
