export {
	ACCESSORY_LAYERS, BODY_ARM_STYLES, BODY_LABELS, BODY_SHAPES, BROW_RENDERERS, DECORATION_TYPES,
	bodyPreset, effectiveHeadShape,
	DEFAULT_EMOTION_COLORS, DEFAULT_STATE_COLORS, EMOTIONS, EYE_STYLES, EYELASH_STYLES,
	EYELID_RENDERERS, HEAD_SHAPES, MOUTH_RENDERERS, MOUTH_STYLES, NOSE_STYLES, OUTFITS,
	PUPIL_SHAPES, SPECULAR_SHAPES, STATES, VISEMES, WEARABLES, dressFace, hasBody, isHeadless, parseBodyChoice, renderFaceStill, resolveBody, screenHeadFill, validatePack, withBody, withRoundHead,
} from "@agentface/renderer";
export { OpenFaceElement } from "./element.js";
export { DISPLAY_SHAPES, shapePoints, shapeRadii, type DisplayShape } from "./shapes.js";

// Re-export useful types from renderer
export type { AppearanceTransition, BodyChoice, CharacterArt, FaceDefinition, FaceState, FaceEmotion, StateUpdate, StillFocus, StillOptions, StyleVariant, Viseme } from "@agentface/renderer";
declare const __AGENTFACE_BUNDLE_ID__: string;
export const AGENT_FACE_BUILD = typeof __AGENTFACE_BUNDLE_ID__ === "string" ? __AGENTFACE_BUNDLE_ID__ : "development";
export const OPEN_FACE_BUILD = AGENT_FACE_BUILD;

// Register the custom element
import { OpenFaceElement } from "./element.js";
/** The class behind <agent-face>, the name to use. <open-face> is the original name and keeps working. */
export class AgentFaceElement extends OpenFaceElement {}
if (!customElements.get("agent-face")) {
	customElements.define("agent-face", AgentFaceElement);
}
if (!customElements.get("open-face")) {
	customElements.define("open-face", OpenFaceElement);
}

try {
	const w = window as Window & { __AGENT_FACE_BUILD__?: string; __OPEN_FACE_BUILD__?: string };
	w.__AGENT_FACE_BUILD__ = w.__OPEN_FACE_BUILD__ = AGENT_FACE_BUILD;
	console.info(`[agentface] build=${AGENT_FACE_BUILD}`);
} catch {
	// Non-browser context.
}
