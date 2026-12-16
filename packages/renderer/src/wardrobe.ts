import { compileArt } from "./character-art.js";
import { mounts } from "./wearables.js";
import type { AccessoryDefinition, FaceDefinition, WearableStyle } from "./types.js";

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
	const art = artwork && typeof artwork === "object" ? compileArt(artwork) : undefined;
	const builtin = typeof artwork === "string" ? artwork : "none";
	if (extra === "feelers") {
		const head = copy.geometry.head;
		const forehead = (art?.mounts ?? mounts[builtin])?.[0];
		const top =
			head?.shape && head.shape !== "fullscreen"
				? (head.verticalPosition ?? 0) - (head.height ?? 0.82) * (-(forehead ?? -84) / 200 - 0.06)
				: (eyes.verticalPosition ?? -0.05) - 0.12;
		pieces.unshift({
			id: "wardrobe-sprigs",
			type: "antenna",
			layer: "back",
			anchor: { x: 0.15, y: top },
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
		const screen =
			art?.screen ?? ["scout", "visor", "terminal", "capsule", "television", "tape"].includes(builtin);
		const width = Math.min(eyes.spacing * 0.88, Math.max(0.086, eyes.baseWidth * 1.62));
		const height = eyes.baseHeight * (eyes.style === "oval" ? 0.48 : 1);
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
			color: screen ? "#ffd689" : extra === "round" ? "#bc7721" : "#271935",
			stateOverrides: { listening: { lensAlpha: 0.16 } },
			emotionOverrides: { excited: { color: "#bf2a50" } },
		});
	}
	// A preset is a complete look. The source remains available for an exact reset.
	copy.accessories = pieces;
	return copy;
}
