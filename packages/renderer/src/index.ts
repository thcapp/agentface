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
import { createColorState, drawFace } from "./draw.js";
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
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		this.width = width;
		this.height = height;
		// Simulated points are in CSS pixels, independent of backing resolution.
		if (layoutChanged) this.resetAccessoryPhysics();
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

	/** Load a face definition (from parsed .face.json). */
	loadFace(def: FaceDefinition): void {
		// Pack normalization adds defaults. Keep drafts and cached definitions intact,
		// and don't disturb the live scene if artwork or geometry fails to load.
		const candidate = structuredClone(def);
		const geom = createDefaultGeometry();
		const states = createStateColors();
		const emotions = createEmotionColors();
		normalizeFaceDefinition(candidate);
		applyFaceDefinition(candidate, geom, states, emotions);
		const [r, g, b] = hexToRGB(states.idle || "#4FC3F7");
		this.pacer.invalidate();
		this.setArticulation(false);
		this.geom = geom;
		this.stateColors = states;
		this.emotionColors = emotions;

		this.resetExpression();

		// Snap color to new pack's idle color
		this.colorState.r = r;
		this.colorState.g = g;
		this.colorState.b = b;

		// Reset blink and micro-expressions
		this.blink = createBlinkState();
		this.micro = createMicroState();
		this.resetAccessoryPhysics();
	}

	/** Reset to built-in default face configuration (no external face pack needed). */
	resetFace(): void {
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
		this.pacer.invalidate();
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
		if (!this.pacer.shouldPaint(dt, size, activeState, transitionElapsed, this.current, reducedMotion)) return;

		this.paint(this.pacer.elapsed);
		this.pacer.painted();
	};

	private paint(elapsed: number): void {
		drawFace(
			this.ctx, this.width, this.height,
			this.current, this.target, this.geom,
			this.colorState, this.interpCtx.activeState,
			this.interpCtx.stateTime, this.style, elapsed,
			this.stateColors, this.emotionColors,
			this.disconnected,
			this.interpCtx.reducedMotion,
			this.geom.emotionColorBlend,
			this.debugOverlay,
			this.accessoryPhysics,
		);
	}
}
