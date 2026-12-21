/**
 * Every choice a face pack can make, in one place. Types, the pack loader and the schema
 * test all read these lists. To add an option: add its name here, then draw it in the
 * matching file under draw/ (the type checker points at the switch that is missing it).
 */
export const EYE_STYLES = ["oval", "round", "rectangle", "dot", "almond", "crescent", "star", "heart", "cat", "cross", "diamond", "semicircle", "ink", "pill", "happy", "squeeze"] as const;
export const PUPIL_SHAPES = ["circle", "slit", "star", "heart", "diamond", "cross", "ring", "flower", "spiral", "none"] as const;
export const SPECULAR_SHAPES = ["circle", "star", "crescent", "dual", "line", "cross", "ring", "none"] as const;
export const EYELASH_STYLES = ["none", "simple", "thick", "wing", "bottom", "full", "spider"] as const;
export const EYELID_RENDERERS = ["none", "cover"] as const;
export const BROW_RENDERERS = ["line", "flat", "block", "none", "arch", "angled", "thick", "dot", "tapered"] as const;
export const NOSE_STYLES = ["none", "dot", "line", "triangle", "L", "button"] as const;
export const MOUTH_STYLES = ["curve", "cat", "slit", "zigzag", "pixel", "circle", "fang", "storybook", "equalizer", "smirk", "wave", "none", "grill", "readout"] as const;
export const MOUTH_RENDERERS = ["fill", "line"] as const;
export const HEAD_SHAPES = [
	"fullscreen", "circle", "rounded", "oval", "squircle", "hexagon", "diamond", "egg", "pill", "shield", "cloud", "octagon",
	"heart", "star", "flower", "drop", "ghost", "cat", "bear", "bunny", "bubble", "toast", "gem", "sprout",
] as const;
export const BODY_SHAPES = [
	"capsule", "trapezoid", "roundedRect", "blob",
	"rover", "rocket", "hoodie", "overalls", "cub", "dino", "cloak", "bud",
] as const;
export const BODY_ARM_STYLES = ["none", "line", "arc", "joint", "sleeve", "paw", "leaf"] as const;
export const DECORATION_TYPES = ["freckles", "tears", "sweat", "scar", "stripes", "sparkles", "bandaid", "hearts", "stars", "lines"] as const;
export const ACCESSORY_LAYERS = ["back", "mid", "front", "overlay"] as const;

/** Closed expression marks have no aperture for pupils, highlights or a lid. */
export function isEyeMark(style: string): boolean {
	return style === "happy" || style === "squeeze";
}

export function isOption<T extends string>(options: readonly T[], value: unknown): value is T {
	return (options as readonly unknown[]).includes(value);
}
