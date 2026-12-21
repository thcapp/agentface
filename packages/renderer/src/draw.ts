import { drawAccessoriesLayer, type AccessoryDrawContext } from "./draw/accessories.js";
import { drawBody } from "./draw/body.js";
import { drawBrow } from "./draw/brows.js";
import { resolveFaceColor, shiftHexColor, type ColorState } from "./draw/color.js";
import { drawDecorations } from "./draw/decorations.js";
import { drawEyelash } from "./draw/eyelashes.js";
import { computeEyeFrame, drawBlush, drawDebugOverlay, drawEye } from "./draw/eyes.js";
import { drawHeadLayer } from "./draw/head.js";
import { drawStateIndicators } from "./draw/indicators.js";
import { drawMouth } from "./draw/mouth.js";
import { drawNose } from "./draw/nose.js";
import { computeSceneFrame, sceneCenterX } from "./draw/scene.js";
import { dlerp, hexToRGB, rgbToHex } from "./math.js";
import type {
	AccessoryPhysicsState,
	CurrentState,
	FaceGeometry,
	FaceState,
	StyleVariant,
	TargetState,
} from "./types.js";

export { resolveBrowRenderer } from "./draw/brows.js";
export { createColorState, resolveFaceColor, type ColorState } from "./draw/color.js";
export { resolveMouthRenderer } from "./draw/mouth.js";
export { computeSceneFrame, type SceneFrame } from "./draw/scene.js";
export { computeSpecularCenter } from "./draw/speculars.js";

/**
 * Draw the face onto a Canvas2D context.
 *
 * @param ctx - Canvas rendering context
 * @param w - Canvas width in CSS pixels
 * @param h - Canvas height in CSS pixels
 * @param current - Interpolated face state
 * @param target - Target state (for color resolution)
 * @param geom - Face geometry parameters
 * @param colorState - Mutable color interpolation state
 * @param activeState - Current active state name
 * @param stateTime - Time in seconds since last state change
 * @param style - Rendering style variant
 * @param dt - Delta time in seconds
 * @param disconnected - Whether to show disconnected overlay
 */
export function drawFace(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	current: CurrentState,
	target: TargetState,
	geom: FaceGeometry,
	colorState: ColorState,
	activeState: FaceState,
	stateTime: number,
	style: StyleVariant,
	dt: number,
	stateColors: Record<string, string>,
	emotionColors: Record<string, string | null>,
	disconnected = false,
	reducedMotion = false,
	emotionColorBlend = 0.5,
	debugOverlay = false,
	accessoryPhysics: ReadonlyMap<string, AccessoryPhysicsState> | null = null,
	outputScale = 1,
): void {
	if (!w || !h) return;

	const c = current;
	const G = geom;
	const scene = computeSceneFrame(w, h, G);
	const { unit, featureUnit, featureY } = scene;
	const cx = sceneCenterX(scene, c, stateTime, reducedMotion);
	const cy = scene.cy;

	// Interpolate face color
	const colorSpeed = activeState === "alert"
		? G.colorSpeedAlert
		: activeState === "sleeping"
			? G.colorSpeedSleeping
			: G.colorSpeedDefault;
	const targetColor = resolveFaceColor(target, stateColors, emotionColors, emotionColorBlend);
	const [tr, tg, tb] = hexToRGB(targetColor);
	colorState.r = dlerp(colorState.r, tr, colorSpeed, dt);
	colorState.g = dlerp(colorState.g, tg, colorSpeed, dt);
	colorState.b = dlerp(colorState.b, tb, colorSpeed, dt);

	const faceHex = rgbToHex(colorState.r, colorState.g, colorState.b);
	const floatingHead = G.headShape !== "fullscreen";
	const headFillHex = G.headFillColor ?? (floatingHead
		? shiftHexColor(colorState.r, colorState.g, colorState.b, 16)
		: faceHex);

	// Background
	if (style === "classic") {
		ctx.fillStyle = floatingHead
			? shiftHexColor(colorState.r, colorState.g, colorState.b, -28)
			: faceHex;
		ctx.fillRect(0, 0, w, h);
	} else if (style === "minimal") {
		ctx.clearRect(0, 0, w, h);
	} else {
		const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, unit * 0.85);
		const innerHex = floatingHead
			? shiftHexColor(colorState.r, colorState.g, colorState.b, -6)
			: shiftHexColor(colorState.r, colorState.g, colorState.b, 20);
		const outerHex = floatingHead
			? shiftHexColor(colorState.r, colorState.g, colorState.b, -34)
			: faceHex;
		grad.addColorStop(0, innerHex);
		grad.addColorStop(1, outerHex);
		ctx.fillStyle = grad;
		ctx.fillRect(0, 0, w, h);
	}

	// A transparent source has no backdrop to dim. The sleeping face still shows the disconnect.
	if (disconnected && style !== "minimal") {
		ctx.fillStyle = "rgba(128,128,128,0.3)";
		ctx.fillRect(0, 0, w, h);
	}

	const breathScale = 1 + c.breathe * G.breathAmt;
	const breathY = c.breathe * unit * G.breathY;
	drawBody(ctx, unit, cx, cy, breathY, c, G, activeState, stateTime, reducedMotion);

	// Head tilt + bounce
	ctx.save();
	ctx.translate(cx, cy);
	ctx.rotate(c.tilt);
	ctx.scale(c.bounce, c.bounce);
	ctx.translate(-cx, -cy);

	// Eyes
	const baseEyeW = featureUnit * G.eyeW;
	const baseEyeH = featureUnit * G.eyeH * breathScale;
	const eyeSpacing = featureUnit * G.eyeSpacing;
	const eyeY = featureY + featureUnit * G.eyeY + breathY;
	const accessoryContext: AccessoryDrawContext = {
		ctx,
		unit,
		fit: scene.fit,
		featureUnit,
		cx,
		cy,
		breathY,
		eyeSpacing,
		eyeY,
		baseEyeW,
		baseEyeH,
		activeState,
		target,
		current: c,
		geom: G,
		stateTime,
		reducedMotion,
		accessoryPhysics,
	};
	drawAccessoriesLayer("back", accessoryContext);
	drawHeadLayer(c, ctx, unit, cx, cy, breathY, G, headFillHex);

	for (let side = -1; side <= 1; side += 2) {
		const eye = computeEyeFrame(side, c, featureUnit, cx, eyeY, eyeSpacing, baseEyeW, baseEyeH, G);
		drawEye(ctx, eye, c, G, 1 / outputScale);
		drawBlush(ctx, eye, c, G);
		const browY = drawBrow(ctx, eye, c, G, target, activeState);
		if (debugOverlay && browY !== null) drawDebugOverlay(ctx, eye.ex, eye.eyeY, eye.ew, eye.openH, eye.bottomH, browY);
		if (!eye.ink && !eye.mark && G.eyelashStyle !== "none" && eye.effectiveLid > 0.08) {
			drawEyelash(ctx, G.eyelashStyle, eye.ex, eye.eyeY, eye.ew, eye.openH, side, G.eyeStrokeColor || G.featureColor, featureUnit);
		}
	}
	drawAccessoriesLayer("mid", accessoryContext);

	const mouthCY = featureY + featureUnit * G.mouthY + breathY;
	if (G.noseStyle !== "none") {
		const noseY = (eyeY + mouthCY) / 2 + featureUnit * G.noseVerticalPosition;
		drawNose(ctx, G.noseStyle, cx, noseY, G.noseSize, G.noseColor || G.featureColor, featureUnit);
	}
	// Live layout is in CSS pixels; stills transform a fixed layout onto the output.
	const compact = G.mouthOpticalSizing && Math.min(w, h) * outputScale < 160;
	const fittedSmile = G.mouthStyle === "storybook" && featureUnit < unit;
	const mouthPixel = G.mouthStyle === "grill" || G.mouthStyle === "readout" || compact || fittedSmile ? 1 / outputScale : 0;
	drawMouth(ctx, c, G, target, activeState, featureUnit, cx, mouthCY, mouthPixel);
	drawDecorations(ctx, { unit: featureUnit, cx, eyeY, eyeSpacing, eyeW: baseEyeW, mouthCY }, G.decorations);
	drawAccessoriesLayer("front", accessoryContext);
	drawAccessoriesLayer("overlay", accessoryContext);
	drawStateIndicators(ctx, c, G, activeState, stateTime, featureUnit, cx, featureY, breathY,
		(w - scene.cx) / featureUnit, reducedMotion, target.articulating, scene.fit, 1 / outputScale);

	// Alert flash (gated on reduced-motion for photosensitivity)
	if (activeState === "alert" && G.eyeStyle !== "ink" && stateTime < 0.3 && !reducedMotion) {
		ctx.save();
		if (style === "minimal") ctx.globalCompositeOperation = "source-atop";
		ctx.globalAlpha = (0.3 - stateTime) * 0.4;
		ctx.fillStyle = "#f00";
		ctx.fillRect(cx - w, cy - h, w * 2, h * 2);
		ctx.restore();
	}

	ctx.restore(); // head tilt
}
