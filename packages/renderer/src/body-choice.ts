import { BODY_ARM_STYLES, BODY_SHAPES, HEAD_SHAPES, isOption } from "./options.js";
import type { BodyShape, FaceDefinition, HeadShape } from "./types.js";

/** "pack" keeps the face's own body, "none" hides it, a shape swaps in that kit. */
export type BodyChoice = "pack" | "none" | "match" | BodyShape;

/** What people see for each body. The four original shapes keep the Builder's names. */
export const BODY_LABELS: Record<BodyShape, string> = {
	capsule: "Capsule",
	trapezoid: "Flared",
	roundedRect: "Rounded",
	blob: "Blob",
	rover: "Rover",
	rocket: "Rocket",
	hoodie: "Hoodie",
	overalls: "Overalls",
	cub: "Cub",
	dino: "Dino",
	cloak: "Cloak",
	bud: "Bud",
};

/** Read a value from an attribute, a menu or saved settings. Anything unknown means "pack". */
export function parseBodyChoice(value: unknown): BodyChoice {
	if (value === "none" || value === "off") return "none";
	if (value === "match") return value;
	return isOption(BODY_SHAPES, value) ? value : "pack";
}

/** True when the face draws a body after any choice has been applied. */
export function hasBody(face: FaceDefinition): boolean {
	const body = face.geometry?.body;
	return !!body && typeof body === "object" && body.enabled !== false;
}

/** True when the portrait has no authored head, independent of its body. */
export function isHeadless(face: FaceDefinition): boolean {
	return (face.geometry?.head?.shape ?? face.geometry?.shape ?? "fullscreen") === "fullscreen";
}

/** The fallback belongs to the body, so turning it off restores the unbounded face. */
export function effectiveHeadShape(face: FaceDefinition): HeadShape {
	const { head, shape, body } = face.geometry;
	const actual = head?.shape ?? shape ?? "fullscreen";
	if (actual === "fullscreen" && hasBody(face) && isOption(HEAD_SHAPES, body?.head)) return body.head;
	return actual;
}

export function bodyPreset(face: FaceDefinition) {
	const preset = face.meta?.bodyPreset;
	if (preset && isOption(BODY_SHAPES, preset.shape)
		&& [preset.fill, preset.stroke, preset.accent].every(s => typeof s === "string" && /^#[0-9a-f]{6}$/i.test(s))
		&& (preset.spread === undefined || (Number.isFinite(preset.spread) && preset.spread >= 0 && preset.spread <= 1))
		&& (preset.gesture === undefined || (Number.isFinite(preset.gesture) && preset.gesture >= 0 && preset.gesture <= 2))
		&& (preset.arms === undefined || isOption(BODY_ARM_STYLES, preset.arms))) return preset;
}

/**
 * Give a headless face a plain round head, as the dashboards' "Enabled" head does.
 * Returns a copy. A face that already has a head, plain or drawn, is copied unchanged.
 */
export function withRoundHead(face: FaceDefinition): FaceDefinition {
	const copy = structuredClone(face);
	if (!isHeadless(face)) return copy;
	// A drawing and its body fit describe the old head, never the new one.
	const { artwork: _artwork, bodyFit: _bodyFit, ...head } = copy.geometry.head ?? {};
	head.shape = "circle";
	head.width ??= 0.86;
	head.height ??= 0.86;
	head.verticalPosition ??= 0;
	head.strokeWidth ??= 0.004;
	copy.geometry.head = head;
	return copy;
}

/**
 * Apply a body choice to a copy of the face. The input is never changed, so
 * dropping the choice and re-applying "pack" restores the original exactly.
 *
 * - "pack": the face's own body, or none if it has none.
 * - "none": keeps the face's body settings but hides it.
 * - "match": the author's suggested cut and colors, if present.
 * - a shape: that kit with its own proportions and colors, even if the face's
 *   body was hidden. Nothing is baked in, so a narrower head refits the kit.
 *
 * Only the first body on a fullscreen portrait defaults to a circle.
 * Cut changes keep the existing head choice, including bare features.
 */
export function withBody(face: FaceDefinition, choice: BodyChoice, options: { roundHead?: boolean } = {}): FaceDefinition {
	const copy = structuredClone(face);
	if (choice === "none") {
		const body = copy.geometry.body;
		if (body && typeof body === "object") copy.geometry.body = { ...body, enabled: false };
		return copy;
	}
	if (choice === "match") {
		const preset = bodyPreset(copy);
		if (!preset) return copy;
		const { shape, fill, stroke, accent, arms, gesture, spread } = preset;
		const body: NonNullable<FaceDefinition["geometry"]["body"]> = { enabled: true, shape };
		if (arms) body.arms = { style: arms };
		if (spread !== undefined) body.arms = { ...body.arms, spread };
		if (gesture !== undefined) body.motion = { gesture };
		copy.geometry.body = body;
		copy.palette.body = { fill, stroke, accent };
	} else if (choice !== "pack") {
		copy.geometry.body = { enabled: true, shape: choice };
		// The face's colors were chosen for its own body, not this kit.
		const { body: _body, ...palette } = copy.palette;
		copy.palette = palette;
	}
	const body = copy.geometry.body;
	if (body && hasBody(copy) && isHeadless(copy)) {
		if (options.roundHead === false) {
			const { head: _head, ...bare } = body;
			copy.geometry.body = bare;
		} else if (options.roundHead || !face.geometry.body) {
			body.head = "circle";
		} else if (face.geometry.body.head) {
			body.head = face.geometry.body.head;
		}
	}
	return copy;
}
