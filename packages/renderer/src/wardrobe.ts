import { isHeadless } from "./body-choice.js";
import { compileArt } from "./character-art.js";
import { contrastRatio } from "./face-generator.js";
import type { AccessoryDefinition, FaceDefinition, WearableStyle } from "./types.js";

/** When removing a screen illustration, don't put luminous eyes on its bright casing. */
export function screenHeadFill(face: FaceDefinition): string | undefined {
	const art = face.geometry.head?.artwork;
	if (!art || art === "none" || !art.screen) return;
	const { eyeFill, feature, head, states } = face.palette;
	const eyes = eyeFill || feature;
	const surface = head?.fill || states.idle;
	if (!eyes || !surface || contrastRatio(eyes, surface) >= 3) return;
	const glass = "#18283C";
	if (contrastRatio(eyes, glass) >= 4.5) return glass;
}

interface Outfit {
	id: string;
	name: string;
	hat: WearableStyle;
	neck: WearableStyle;
	color: string;
	accent: string;
	extra?: "round" | "rect" | "feelers";
}

export const OUTFITS: readonly Outfit[] = [
	{
		id: "court",
		name: "Royal Court",
		hat: "crown",
		neck: "bow",
		color: "#ffbe38",
		accent: "#da2156",
	},
	{
		id: "snow",
		name: "Snow Day",
		hat: "beanie",
		neck: "scarf",
		color: "#ed4055",
		accent: "#fff3ce",
	},
	{
		id: "magic",
		name: "Spellcraft",
		hat: "wizard",
		neck: "pendant",
		color: "#6241be",
		accent: "#ffe778",
		extra: "round",
	},
	{
		id: "studio",
		name: "Art Club",
		hat: "beret",
		neck: "kerchief",
		color: "#ef383c",
		accent: "#ffcf44",
		extra: "rect",
	},
	{
		id: "sea",
		name: "High Seas",
		hat: "sailor",
		neck: "collar",
		color: "#fff8dc",
		accent: "#2858b0",
	},
	{
		id: "bloom",
		name: "Flower Festival",
		hat: "flowers",
		neck: "garland",
		color: "#ff6799",
		accent: "#ffdf46",
		extra: "feelers",
	},
];

// Sets expand to ordinary editable accessories, so exported JSON needs no catalogue lookup.
export function dressFace(face: FaceDefinition, id: string): FaceDefinition {
	const outfit = OUTFITS.find((o) => o.id === id);
	const copy = structuredClone(face);
	if (!outfit) return copy;
	const { hat, neck, color, accent, extra } = outfit;
	const pieces: AccessoryDefinition[] = [
		{
			id: "wardrobe-top",
			type: "wearable",
			style: hat,
			anchor: { x: 0, y: 0 },
			layer: "overlay",
			color,
			accent,
			stateOverrides: { alert: { color: "#ff7a49" } },
			emotionOverrides: { excited: { color: "#ff9c43" } },
		},
		{
			id: "wardrobe-neck",
			type: "wearable",
			style: neck,
			anchor: { x: 0, y: 0 },
			layer: "overlay",
			color,
			accent,
		},
	];
	const eyes = copy.geometry.eyes;
	const artwork = copy.geometry.head?.artwork;
	// Compiling also reports malformed pack art before anything is built on top of it.
	const art = artwork && artwork !== "none" ? compileArt(artwork) : undefined;
	if (extra === "feelers") {
		pieces.unshift({
			id: "wardrobe-sprigs",
			type: "antenna",
			layer: "back",
			followHead: true,
			anchor: { x: 0.15, y: 0.025 },
			symmetry: "mirrorX",
			segments: 5,
			segmentLength: 0.065,
			restAngle: 38,
			restCurve: 0.14,
			tipCurl: 0.09,
			color: "#164438",
			tipColor: accent,
			tipSize: 0.026,
			tipShape: "circle",
			thickness: { base: 0.016, tip: 0.009 },
			physics: { enabled: true, stiffness: 0.7, damping: 0.86, gravity: 0.05, headInfluence: 0.8 },
			stateOverrides: { sleeping: { restAngle: 69 }, alert: { restAngle: 22 } },
		});
	} else if (extra) {
		const width = Math.min(eyes.spacing * 0.88, Math.max(0.086, eyes.baseWidth * (eyes.style === "ink" ? 2.8 : 1.62)));
		// Tilted rectangular corners need more clearance than curved lids.
		const height = eyes.baseHeight * (eyes.style === "oval" ? 0.48 : eyes.style === "rectangle" ? 1.12 : 1);
		pieces.push({
			id: "wardrobe-frames",
			type: "glasses",
			shape: extra,
			layer: "overlay",
			anchor: { x: 0, y: 0 },
			frameWidth: width,
			frameHeight: Math.min(width, Math.max(0.065, height * 1.38)),
			bridgeWidth: 0.022,
			lineWidth: 0.012,
			lensAlpha: 0.075,
			followEyes: 0.24,
			color: art?.screen && !isHeadless(copy) ? "#ffd689" : extra === "round" ? "#bc7721" : "#271935",
			stateOverrides: { listening: { lensAlpha: 0.16 } },
			emotionOverrides: { excited: { color: "#bf2a50" } },
		});
	}
	// A preset is a complete look. The source remains available for an exact reset.
	copy.accessories = pieces;
	return copy;
}
