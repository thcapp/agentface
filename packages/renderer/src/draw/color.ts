import { dlerp, hexToRGB, rgbToHex } from "../math.js";
import type { FaceGeometry, FaceState, TargetState } from "../types.js";
import { clamp } from "./shared.js";

export const DISCONNECTED_SHADE = "rgba(128,128,128,0.3)";

export interface ColorState {
	r: number;
	g: number;
	b: number;
}

export function createColorState(): ColorState {
	return { r: 79, g: 195, b: 247 }; // #4FC3F7 (idle blue)
}

export function advanceColor(color: ColorState, target: string, active: FaceState, geom: FaceGeometry, dt: number) {
	const speed = active === "alert" ? geom.colorSpeedAlert
		: active === "sleeping" ? geom.colorSpeedSleeping : geom.colorSpeedDefault;
	const [r, g, b] = hexToRGB(target);
	color.r = dlerp(color.r, r, speed, dt);
	color.g = dlerp(color.g, g, speed, dt);
	color.b = dlerp(color.b, b, speed, dt);
}

function shiftColorChannel(channel: number, delta: number): number {
	return clamp(channel + delta, 0, 255);
}

export function shiftHexColor(r: number, g: number, b: number, delta: number): string {
	return rgbToHex(
		shiftColorChannel(r, delta),
		shiftColorChannel(g, delta),
		shiftColorChannel(b, delta),
	);
}

/** Resolve each feeling against the same state before blending the two poses. */
export function resolveFaceColor(
	target: TargetState,
	stateColors: Record<string, string>,
	emotionColors: Record<string, string | null>,
	emotionColorBlend: number,
): string {
	if (target.color) return target.color;
	const stateColor = stateColors[target.state] || stateColors.idle || "#4FC3F7";
	const { emotion, emotionSecondary, emotionBlend, intensity } = target;
	if (intensity < 0.01) return stateColor;
	const first = feelingColor(stateColor, emotion, intensity, emotionColors, emotionColorBlend);
	if (emotionSecondary === "neutral" || !emotionBlend || emotionSecondary === emotion) return first;
	const second = feelingColor(stateColor, emotionSecondary, intensity, emotionColors, emotionColorBlend);
	if (emotionBlend >= 1) return second;
	return mixColor(first, second, emotionBlend);
}

export function mixColor(a: string, b: string, t: number): string {
	const [ar, ag, ab] = hexToRGB(a);
	const [br, bg, bb] = hexToRGB(b);
	return rgbToHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

function feelingColor(
	stateColor: string,
	emotion: TargetState["emotion"],
	i: number,
	emotionColors: Record<string, string | null>,
	emotionColorBlend: number,
): string {
	if (emotion === "neutral") return stateColor;
	const emotionColor = emotionColors[emotion];
	if (emotionColor) return mixColor(stateColor, emotionColor, clamp(emotionColorBlend * i, 0, 1));

	// Without a supplied palette entry, shift the state's own color.
	let [r, g, b] = hexToRGB(stateColor);
	switch (emotion) {
		case "happy":
		case "proud":
			r = Math.min(255, r + 50 * i); g = Math.min(255, g + 40 * i); b = Math.min(255, b + 15 * i);
			break;
		case "excited":
			r = Math.min(255, r + 65 * i); g = Math.min(255, g + 45 * i); b = Math.min(255, b + 5 * i);
			break;
		case "sad":
		case "concerned":
			r = Math.max(0, r - 40 * i); g = Math.max(0, g - 30 * i); b = Math.max(0, b - 10 * i);
			break;
		case "confused":
		case "skeptical":
			{ const avg = (r + g + b) / 3; const t = 0.3 * i; r += (avg - r) * t; g += (avg - g) * t; b += (avg - b) * t; }
			break;
		case "frustrated":
			r = Math.min(255, r + 35 * i); g = Math.max(0, g - 40 * i); b = Math.max(0, b - 40 * i);
			break;
		case "surprised":
			r = Math.min(255, r + 40 * i); g = Math.min(255, g + 50 * i); b = Math.min(255, b + 55 * i);
			break;
		case "playful":
			r = Math.min(255, r + 30 * i); g = Math.min(255, g + 10 * i); b = Math.min(255, b + 30 * i);
			break;
		case "determined":
			// Slightly deeper/richer
			r = Math.max(0, r - 10 * i); g = Math.min(255, g + 20 * i); b = Math.max(0, b - 10 * i);
			break;
		case "embarrassed":
			r = Math.min(255, r + 45 * i); g = Math.max(0, g - 15 * i); b = Math.min(255, b + 10 * i);
			break;
	}

	return rgbToHex(r, g, b);
}
