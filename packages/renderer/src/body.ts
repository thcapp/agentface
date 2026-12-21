import { effectiveHeadShape, isHeadless } from "./body-choice.js";
import { clamp } from "./math.js";
import { BODY_ARM_STYLES, BODY_SHAPES, isOption } from "./options.js";
import type { BodyArmStyle, BodyShape, FaceDefinition } from "./types.js";

type Body = NonNullable<FaceDefinition["geometry"]["body"]>;
type Palette = NonNullable<FaceDefinition["palette"]["body"]>;

interface Cut {
	w: number;
	h: number;
	style: BodyArmStyle;
	spread: number;
	drop: number;
	bend: number;
	thickness: number;
	fill: string;
	ink?: string;
	accent: string;
}

// One set of proportions for the renderer, the thumbnail and the editor. A
// recipe is never written into a pack: a narrower head can refit its outfit.
const cuts: Record<BodyShape, Cut> = {
	capsule:     { w: .36,  h: .34,  style: "arc",    spread: .145, drop: .14, bend: .073, thickness: .034, fill: "#4274DB", accent: "#F1D469" },
	trapezoid:   { w: .44,  h: .33,  style: "line",   spread: .11,  drop: .16, bend: 0,    thickness: .04,  fill: "#FD8658", accent: "#FFE7AA" },
	roundedRect: { w: .385, h: .315, style: "arc",    spread: .13,  drop: .15, bend: .06,  thickness: .04,  fill: "#1BAA98", accent: "#CEF361" },
	blob:        { w: .42,  h: .325, style: "arc",    spread: .12,  drop: .13, bend: .08,  thickness: .048, fill: "#B280EC", accent: "#FFD773" },
	rover:       { w: .43,  h: .35,  style: "joint",  spread: .137, drop: .15, bend: .085, thickness: .068, fill: "#FFC039", ink: "#152E39", accent: "#81FFEA" },
	rocket:      { w: .43,  h: .4,   style: "joint",  spread: .128, drop: .1,  bend: .07,  thickness: .06,  fill: "#8371FF", ink: "#221A5C", accent: "#79FFFB" },
	hoodie:      { w: .455, h: .365, style: "sleeve", spread: .1,   drop: .16, bend: .074, thickness: .111, fill: "#22AFA3", ink: "#14283C", accent: "#FFC34E" },
	overalls:    { w: .425, h: .395, style: "sleeve", spread: .105, drop: .14, bend: .065, thickness: .096, fill: "#4677D6", ink: "#202340", accent: "#FFAE35" },
	cub:         { w: .44,  h: .36,  style: "paw",    spread: .1,   drop: .13, bend: .055, thickness: .12,  fill: "#EB652C", ink: "#411F2A", accent: "#27C5AC" },
	dino:        { w: .48,  h: .4,   style: "paw",    spread: .09,  drop: .11, bend: .06,  thickness: .105, fill: "#9CDF46", ink: "#103932", accent: "#FF835B" },
	cloak:       { w: .48,  h: .39,  style: "sleeve", spread: .09,  drop: .14, bend: .044, thickness: .105, fill: "#6553D9", ink: "#231442", accent: "#FFCC51" },
	bud:         { w: .45,  h: .36,  style: "leaf",   spread: .15,  drop: .06, bend: .052, thickness: .107, fill: "#FF6284", ink: "#531B41", accent: "#9ADF58" },
};

const number = (value: number | undefined, fallback: number, min = 0, max = 1) =>
	value !== undefined && Number.isFinite(value) ? clamp(value, min, max) : fallback;
const color = (value: string | undefined, fallback: string) =>
	typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;

export function bodyGeometry(body?: Body, palette?: Palette, feature = "#111111", headWidth = .82) {
	const shape = isOption(BODY_SHAPES, body?.shape) ? body.shape : "capsule";
	const cut = cuts[shape];
	const scale = number(headWidth / .86, 1, .6, 1.36);
	const w = number(body?.width, cut.w * scale, .05);
	const h = number(body?.height, cut.h * scale, .05);
	const arm = body?.arms;
	const style = isOption(BODY_ARM_STYLES, arm?.style) ? arm.style : cut.style;
	const motion = body?.motion;
	const limits = body?.constraints;
	const ink = color(palette?.stroke, cut.ink ?? feature);
	const fill = color(palette?.fill, cut.fill);
	const accent = color(palette?.accent, cut.accent);
	const strokeArm = style === "line" || style === "arc";
	const sleeve = style === "leaf" || (style === "sleeve" && shape === "overalls") ? accent : fill;
	return {
		bodyEnabled: !!body && body.enabled !== false,
		bodyShape: shape,
		bodyW: w,
		bodyH: h,
		bodyAnchorX: number(body?.anchor?.x, 0, -1),
		bodyAnchorY: number(body?.anchor?.y, .26, -1),
		bodyRadius: number(body?.radius, shape === "capsule" ? 0 : .035, 0, .5),
		bodyNeckEnabled: body?.neck?.enabled !== false,
		bodyNeckW: number(body?.neck?.width, w * .34, 0, .5),
		bodyNeckH: number(body?.neck?.height, h * .27, 0, .5),
		bodyNeckOffsetY: number(body?.neck?.offsetY, -h * .49, -.8, .8),
		bodyShouldersEnabled: body?.shoulders?.enabled !== false,
		bodyShouldersW: number(body?.shoulders?.width, w * .88, 0, 1.2),
		bodyShouldersSlope: number(body?.shoulders?.slope, h * .16, -.5, .5),
		bodyShouldersThick: number(body?.shoulders?.thickness, h * .165, 0, .5),
		bodyArmsEnabled: arm?.enabled !== false && style !== "none",
		bodyArmsStyle: style,
		bodyArmsSpread: number(arm?.spread, cut.spread * scale),
		bodyArmsDrop: number(arm?.drop, cut.drop * scale, -.5),
		bodyArmsBend: number(arm?.bend, cut.bend * scale, -.5, .5),
		bodyArmsThick: number(arm?.thickness, (style === cut.style ? cut.thickness : strokeArm ? .035 : style === "joint" ? .065 : .105) * scale, 0, .5),
		bodyMotionBreathFollow: number(motion?.breathFollow, .75, 0, 2),
		bodyMotionTiltFollow: number(motion?.tiltFollow, .55, 0, 2),
		bodyMotionWeightShift: number(motion?.weightShift, .4, 0, 2),
		bodyMotionIdleSway: number(motion?.idleSway, .25, 0, 2),
		bodyMotionIdleSwayRate: number(motion?.idleSwayRate, .8, 0, 8),
		bodyMotionSpeakingBob: number(motion?.speakingBob, .3, 0, 2),
		bodyMotionGesture: number(motion?.gesture, 1, 0, 2),
		bodyMaxTilt: number(limits?.maxTilt, .05, 0, .5),
		bodyMaxShiftX: number(limits?.maxShiftX, .06, 0, .5),
		bodyMaxShiftY: number(limits?.maxShiftY, .05, 0, .5),
		bodyFillColor: fill,
		bodyAccentColor: accent,
		bodyStrokeColor: ink,
		bodyNeckColor: color(palette?.neck, cut.ink ? ink : feature),
		bodyArmsColor: color(palette?.arms, strokeArm ? (cut.ink ? ink : feature) : sleeve),
		bodyShadowColor: color(palette?.shadow, "#101327"),
		bodyShadowAlpha: number(palette?.shadowAlpha, .16),
	};
}

/** Read effective fit, motion and colors without baking defaults into a remix. */
export function resolveBody(pack: FaceDefinition) {
	const { head, body } = pack.geometry;
	const free = effectiveHeadShape(pack) === "fullscreen";
	const ink = !isHeadless(pack) && head?.artwork && head.artwork !== "none" && head.artwork.screen ? "#192139" : pack.palette.feature;
	return bodyGeometry(body, pack.palette.body, ink, free ? .82 : head?.width);
}
