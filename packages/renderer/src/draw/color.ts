import { hexToRGB, rgbToHex } from "../math.js";
import type { TargetState } from "../types.js";
import { clamp } from "./shared.js";

export interface ColorState {
	r: number;
	g: number;
	b: number;
}

export function createColorState(): ColorState {
	return { r: 79, g: 195, b: 247 }; // #4FC3F7 (idle blue)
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

/**
 * Resolve face color by procedurally adjusting the theme's state color.
 * Emotions shift the theme's OWN color lighter/darker/warmer/cooler —
 * no foreign emotion colors injected. Theme identity stays intact.
 */
export function resolveFaceColor(
	target: TargetState,
	stateColors: Record<string, string>,
	emotionColors: Record<string, string | null>,
	emotionColorBlend: number,
): string {
	if (target.color) return target.color;
	const stateColor = stateColors[target.state] || stateColors.idle || "#4FC3F7";
	if (target.emotion === "neutral" || target.intensity < 0.01) return stateColor;

	const emotionColor = emotionColors[target.emotion];
	if (emotionColor) {
		const [sr, sg, sb] = hexToRGB(stateColor);
		const [er, eg, eb] = hexToRGB(emotionColor);
		const t = clamp(emotionColorBlend * target.intensity, 0, 1);
		return rgbToHex(
			sr + (er - sr) * t,
			sg + (eg - sg) * t,
			sb + (eb - sb) * t,
		);
	}

	let [r, g, b] = hexToRGB(stateColor);
	const i = target.intensity;

	// Procedural emotion shifts — adjust the theme's own color
	// Doubled from original values — previous shifts were imperceptible
	switch (target.emotion) {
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
