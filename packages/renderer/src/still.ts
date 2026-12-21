import { createAnticipationState, createBlinkState, createMicroState } from "./blink.js";
import { bodyBounds } from "./body-fit.js";
import { drawFace } from "./draw.js";
import { drawBody } from "./draw/body.js";
import { browPosition, resolveBrowRenderer } from "./draw/brows.js";
import { resolveFaceColor } from "./draw/color.js";
import { computeEyeFrame } from "./draw/eyes.js";
import { computeSceneFrame } from "./draw/scene.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors, normalizeFaceDefinition } from "./face-loader.js";
import { createCurrentState, createTargetState, interpolate, type InterpolationContext } from "./interpolation.js";
import { hexToRGB } from "./math.js";
import { validatePack } from "./pack-resolver.js";
import type { CurrentState, FaceDefinition, FaceEmotion, FaceGeometry, FaceState, StyleVariant, TargetState } from "./types.js";

export type StillFocus = "face" | "eyes" | "mouth" | "body" | "icon";

export interface StillOptions {
	/** Whole face, an icon, a feature close-up, or an isolated body on transparency. */
	focus?: StillFocus;
	state?: FaceState;
	emotion?: FaceEmotion;
	lookAt?: { x: number; y: number };
	amplitude?: number;
	/** "classic" fills the background; "minimal" leaves it transparent. */
	style?: StyleVariant;
}

// Every still is laid out at this size and then scaled, so a small thumbnail has the
// same proportions as a large one. The renderer's fixed pixel margins would change them.
const LAYOUT_SIZE = 480;

/** The pose the live face comes to rest in, without breathing, blinking or sway. */
function settle(target: TargetState, geom: FaceGeometry): { current: CurrentState; ctx: InterpolationContext } {
	const current = createCurrentState();
	const ctx: InterpolationContext = {
		activeState: target.state, activeEmotion: target.emotion,
		stateTime: 0, lastLookAtElapsed: 0, transitionElapsed: 0,
		reducedMotion: true, anticipation: createAnticipationState(),
	};
	const blink = { ...createBlinkState(), nextBlink: Number.POSITIVE_INFINITY };
	const micro = createMicroState();
	for (let second = 0; second < 30; second++) interpolate(current, target, ctx, blink, micro, geom, 1);
	current.breathe = 0;
	return { current, ctx };
}

interface Box { left: number; right: number; top: number; bottom: number }

function eyeBox(geom: FaceGeometry, current: CurrentState, target: TargetState, cx: number, cy: number, unit: number): Box {
	const spacing = unit * geom.eyeSpacing;
	const eyeY = cy + unit * geom.eyeY;
	const box = { left: cx, right: cx, top: eyeY, bottom: eyeY };
	const include = (left: number, right: number, top: number, bottom: number) => {
		box.left = Math.min(box.left, left);
		box.right = Math.max(box.right, right);
		box.top = Math.min(box.top, top);
		box.bottom = Math.max(box.bottom, bottom);
	};
	const hasBrows = resolveBrowRenderer(geom, target.state, target.emotion, target.emotionSecondary, target.emotionBlend) !== "none";
	for (const side of [-1, 1]) {
		const eye = computeEyeFrame(side, current, unit, cx, eyeY, spacing, unit * geom.eyeW, unit * geom.eyeH, geom);
		include(eye.ex - eye.ew, eye.ex + eye.ew, eye.eyeY - eye.eh, eye.eyeY + eye.eh);
		if (hasBrows) {
			const raised = side === -1 ? current.browLeft : current.browRight;
			const browY = browPosition(eye, current, geom);
			const reach = eye.baseEyeW * geom.browThick + unit * 0.02 + Math.max(0, raised) * unit * geom.browCurve;
			include(eye.ex - eye.ew, eye.ex + eye.ew, browY - reach, browY + reach);
		}
	}
	for (const a of geom.accessories) {
		if (a.enabled === false || a.type !== "glasses") continue;
		const x = cx + unit * a.anchor.x;
		const y = eyeY + unit * a.anchor.y;
		const stroke = unit * (a.lineWidth ?? 0.01);
		const halfW = spacing + unit * (a.frameWidth ?? geom.eyeW * 2.15) + stroke;
		const halfH = unit * (a.frameHeight ?? geom.eyeH * 1.7) + stroke;
		include(x - halfW, x + halfW, y - halfH, y + halfH);
	}
	return box;
}

function mouthBox(geom: FaceGeometry, current: CurrentState, cx: number, cy: number, unit: number): Box {
	const y = cy + unit * geom.mouthY;
	// A tiny mouth still needs some face around it to be recognizable.
	const halfW = unit * Math.max(0.12, geom.mouthW * (1 + current.mouthWidth * 0.4));
	return { left: cx - halfW, right: cx + halfW, top: y - Math.max(unit * 0.08, halfW * 0.5), bottom: y + Math.max(unit * 0.12, halfW * 0.6) };
}

/**
 * Draw one still picture of a face, filling the canvas at its current pixel size.
 *
 * It uses the live renderer's layout, pose and drawing, starts no animation, keeps no
 * reference to the canvas and never changes the definition. The same input always
 * draws the same picture. Throws if the definition is not a valid face.
 */
export function renderFaceStill(canvas: HTMLCanvasElement, definition: FaceDefinition, options: StillOptions = {}): void {
	const checked = validatePack(definition);
	if (!checked.ok) throw new Error(checked.errors.join("; "));
	const def = structuredClone(definition);
	const geom = createDefaultGeometry();
	const stateColors = createStateColors();
	const emotionColors = createEmotionColors();
	normalizeFaceDefinition(def);
	applyFaceDefinition(def, geom, stateColors, emotionColors);

	const ctx = canvas.getContext("2d");
	const { width, height } = canvas;
	if (!ctx || !width || !height) return;

	const { focus = "face", style = "classic" } = options;
	const target = createTargetState();
	target.state = options.state ?? "idle";
	target.emotion = options.emotion ?? "neutral";
	target.lookX = options.lookAt?.x ?? 0;
	target.lookY = options.lookAt?.y ?? 0;
	if (target.state === "speaking") target.amplitude = options.amplitude ?? (geom.mouthStyle === "storybook" ? 0.55 : 0);
	if (focus === "icon" && geom.headShape === "fullscreen" && geom.mouthStyle === "storybook") {
		// Optical sizing, independent of the backing-store DPR. Use less width
		// and spend the extra pixels on the eye silhouettes and stroke weight.
		geom.mouthW = Math.min(geom.mouthW, 0.345);
		geom.eyeSpacing = Math.min(geom.eyeSpacing, 0.177);
		geom.eyeW *= 1.26;
		geom.eyeH *= 1.22;
		geom.inkScale = 1.93;
	}
	const { current, ctx: pose } = settle(target, geom);

	if (focus === "body" && geom.bodyEnabled) {
		// A swatch is a view of the cut, not a cropped portrait. Center the
		// torso and keep its actual gesture, independent of head and costume.
		current.tilt = current.lookX = 0;
		current.bounce = 1;
		const b = bodyBounds(geom, current.bodyPose);
		const unit = Math.min(width / (b.maxX - b.minX), height / (b.maxY - b.minY)) / 1.14;
		const cx = (width - (b.minX + b.maxX) * unit) / 2;
		const cy = (height - (b.minY + b.maxY) * unit) / 2;
		ctx.save();
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.clearRect(0, 0, width, height);
		drawBody(ctx, unit, cx, cy, 0, current, geom, true);
		ctx.restore();
		return;
	}

	const scale = Math.min(width, height) / LAYOUT_SIZE;
	const w = width / scale;
	const h = height / scale;
	let zoom = 1, left = 0, top = 0;
	if (focus === "eyes" || focus === "mouth") {
		const scene = computeSceneFrame(w, h, geom);
		const box = focus === "eyes"
			? eyeBox(geom, current, target, scene.cx, scene.featureY, scene.featureUnit)
			: mouthBox(geom, current, scene.cx, scene.featureY, scene.featureUnit);
		zoom = Math.max(1, Math.min(w / (box.right - box.left), h / (box.bottom - box.top)) / 1.25);
		// Stay inside the drawn scene so its background always covers the canvas.
		left = Math.max(0, Math.min(w - w / zoom, (box.left + box.right - w / zoom) / 2));
		top = Math.max(0, Math.min(h - h / zoom, (box.top + box.bottom - h / zoom) / 2));
	}

	const [r, g, b] = hexToRGB(resolveFaceColor(target, stateColors, emotionColors, geom.emotionColorBlend));
	const k = scale * zoom;
	ctx.save();
	ctx.setTransform(k, 0, 0, k, -left * k, -top * k);
	drawFace(
		ctx, w, h, current, target, geom, { r, g, b }, pose.activeState, pose.stateTime, style, 0,
		stateColors, emotionColors, false, true, geom.emotionColorBlend, false, null, k,
	);
	ctx.restore();
}
