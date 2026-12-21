import { browReach, featureFit, headHeight, headMounts } from "./head-fit.js";
import type {
	CurrentState,
	FaceGeometry,
	WearableDefinition,
	WearableStyle,
} from "./types.js";

// Half width, clearance above and below the attachment point (fractions of half width).
const fit: Record<WearableStyle, [number, number, number]> = {
	crown: [0.22, 1, 0.18],
	beanie: [0.31, 1.08, 0.22],
	wizard: [0.34, 1.23, 0.19],
	beret: [0.3, 0.82, 0.22],
	sailor: [0.27, 0.83, 0.21],
	flowers: [0.31, 0.48, 0.24],
	bow: [0.17, 0.31, 0.55],
	scarf: [0.3, 0.18, 0.91],
	pendant: [0.23, 0.17, 0.76],
	kerchief: [0.25, 0.17, 0.73],
	collar: [0.28, 0.16, 0.71],
	garland: [0.25, 0.18, 0.55],
};
export function wearableFrame(g: FaceGeometry, a: WearableDefinition, features = featureFit(g)) {
	const [w, up, down] = fit[a.style];
	const top = up > down;
	const floating = g.headShape !== "fullscreen";
	const mount = g.headArt?.mounts ?? headMounts(g.headShape);
	// Respect the width of an edited head without perching a full-size
	// hat above a very flat silhouette.
	const height = headHeight(g.headShape, g.headH, !!g.headArt);
	const span = g.headArt ? g.headW : Math.min(g.headW, height * 2);
	const size = w * (a.scale ?? 1) * (floating ? span / 0.94 : 1);
	const edge = floating && mount
		? g.headY + height * mount[top ? 0 : 1] / 200
		: top
			? g.eyeY - 0.17
			: g.mouthY + 0.19;
	// Small Storybook smiles use a proportionally shallower aperture.
	const mouth = g.mouthW * 0.94 * (1 + Math.max(0, g.mouthWidthMax) * 0.4);
	const jaw = g.mouthStyle === "storybook" ? Math.max(0.095, 0.24 * Math.min(1, mouth / 0.29)) : 0.095;
	const clearance = features.y + (top
		? (g.eyeY - Math.max(browReach(g), 0.103, g.eyeH * (g.eyeStyle === "oval" ? 0.56 : 1.1))) * features.scale - size * down
		: (g.mouthY + jaw) * features.scale + size * up);
	const y = top ? Math.min(edge, clearance) : Math.max(edge, clearance);
	return { x: a.anchor.x, y: y + a.anchor.y, size, up: up * size, down: down * size };
}

/** Resolve once on the private geometry so physics, scene bounds and drawing
 * share identical roots. Never bake a fitted position back into an export. */
export function fitAntennaRoots(g: FaceGeometry) {
	if (!g.accessories.some(a => a.type === "antenna" && a.followHead)) return;
	const floating = g.headShape !== "fullscreen";
	const crown = (g.headArt?.mounts ?? headMounts(g.headShape))?.[0] ?? -84;
	const width = floating ? g.headW / 0.94 : 1;
	let x = 0;
	let y = floating ? g.headY + headHeight(g.headShape, g.headH, !!g.headArt) * crown / 200 : g.eyeY - 0.17;
	for (const a of g.accessories) {
		if (a.type !== "wearable" || a.enabled === false) continue;
		const mount = wearableFrame(g, a);
		if (mount.up > mount.down) {
			x = mount.x;
			y = mount.y;
			break;
		}
	}
	for (const a of g.accessories) {
		if (a.type === "antenna" && a.followHead) a.anchor = { x: x + a.anchor.x * width, y: y + a.anchor.y };
	}
}

const cache = new Map<string, Path2D>();
export function drawWearable(
	ctx: CanvasRenderingContext2D,
	f: ReturnType<typeof wearableFrame>,
	a: WearableDefinition,
	c: CurrentState,
	cx: number,
	cy: number,
	unit: number,
	override?: string,
) {
	const primary = override ?? a.color ?? "#dc395b",
		trim = a.accent ?? "#ffdb66",
		ink = "#22192e",
		white = "#fff9e7";
	ctx.save();
	ctx.translate(cx + unit * f.x, cy + unit * f.y);
	ctx.scale((f.size * unit) / 100, (f.size * unit) / 100);
	ctx.rotate(0.028 * c.lookX + 0.024 * c.confusion);
	ctx.lineJoin = ctx.lineCap = "round";
	function paint(p: Path2D, fill: string, edge: string, width: number) {
		if (fill) {
			ctx.fillStyle = fill;
			ctx.fill(p);
		}
		if (edge) {
			ctx.strokeStyle = edge;
			ctx.lineWidth = width;
			ctx.stroke(p);
		}
	}
	function path(d: string, fill: string, edge = ink, width = 5) {
		let p = cache.get(d);
		if (!p) {
			p = new Path2D(d);
			cache.set(d, p);
		}
		paint(p, fill, edge, width);
	}
	function dot(x: number, y: number, r: number, fill: string, edge = ink, width = 4) {
		const p = new Path2D();
		p.arc(x, y, r, 0, Math.PI * 2);
		paint(p, fill, edge, width);
	}
	function pair(draw: () => void) {
		draw();
		ctx.save();
		ctx.scale(-1, 1);
		draw();
		ctx.restore();
	}
	function flower(x: number, y: number, r: number, color: string) {
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(c.breathe * 0.14);
		ctx.scale(r / 20, r / 20);
		path(
			"M0 -13C14 -33 20 -11 13 -6C34 1 19 16 10 10C12 31 -11 27 -9 11C-26 22 -31 -3 -14 -5C-28 -20 -7 -27 0 -13Z",
			color,
			ink,
			3,
		);
		dot(0, 0, 7, trim, ink, 2);
		ctx.restore();
	}
	switch (a.style) {
		case "crown":
			path("M-72 6L-92 -69L-43 -40L0 -86L43 -40L92 -69L72 6Q0 18 -72 6Z", primary);
			path("M-76 -15Q0 -4 76 -15", "", ink);
			pair(() => {
				dot(88, -71, 8, trim);
				dot(48, -25, 5, white, "");
			});
			dot(0, -85, 9, trim);
			path("M0 -61L17 -39L0 -20L-17 -39Z", trim);
			break;
		case "beanie":
			dot(0, -82 - 3 * c.breathe, 18, trim);
			path("M-82 -15Q-77 -78 0 -78Q77 -78 82 -15Z", primary);
			pair(() => path("M25 -70Q46 -53 47 -27M11 -70L16 -30", "", "#ffffff55", 5));
			path("M-91 -23Q0 -35 91 -23L93 12Q0 0 -93 12Z", trim);
			path("M27 -24H61V3H27Z", primary, ink, 3);
			path("M37 -10H51M44 -17V-3", "", white, 4);
			break;
		case "wizard":
			path("M-74 -10Q-30 -62 -21 -104Q-18 -132 62 -77L17 -79L65 -8Z", primary);
			path("M-54 -36Q0 -50 50 -34L61 -13H-64Z", trim);
			path("M-95 3C-92 -29 89 -32 95 3Q93 16 0 7Q-93 16 -95 3", primary);
			path("M-11 -89L-5 -75L10 -72L-4 -65L-9 -51L-14 -65L-27 -71L-16 -75Z", trim, "");
			dot(61, -77 + 4 * c.amplitude, 9, trim);
			break;
		case "beret":
			ctx.rotate(-0.11);
			path("M-14 -46L-4 -72L7 -69L4 -43Z", ink);
			path("M-75 -3C-145 -48 34 -73 79 -42Q103 -26 60 -6Z", primary);
			path("M-69 -12Q0 -20 65 -14L64 5Q0 -3 -69 6Z", primary);
			path("M-65 -32Q-51 -43 -24 -45", "", "#ffffff88", 6);
			dot(47, -26, 9, trim);
			break;
		case "sailor":
			path("M-75 -13Q-123 -50 -57 -61Q0 -92 61 -58Q120 -46 74 -12Z", primary);
			path("M-76 -25Q0 -38 76 -25L73 10Q0 -2 -73 10Z", trim);
			dot(0, -32, 21, primary);
			dot(0, -42, 4, primary, trim, 3);
			path("M0 -37V-21M-12 -29Q0 -14 12 -29M-7 -34H7", "", trim, 4);
			break;
		case "flowers":
			pair(() => {
				path("M24 -5Q62 -44 96 -22Q78 2 24 -5Z", "#5ec472", ink, 3);
				flower(66, 0, 14, white);
				flower(36, -12, 17, primary);
			});
			flower(0, -17, 22, white);
			break;
		case "bow":
			pair(() => {
				path("M0 11Q98 -58 92 -5L86 40Q80 64 0 12Z", trim, ink, 6);
				path("M12 11L50 7", "", ink, 6);
			});
			dot(0, 12, 23, primary, ink, 6);
			break;
		case "scarf":
			ctx.save();
			ctx.translate(46, 10);
			ctx.rotate(-0.25 + 0.11 * c.amplitude);
			path("M-18 0H18V68H-18Z", primary);
			path("M-15 48H15M-15 59H15", "", trim, 6);
			ctx.restore();
			path("M-90 -11Q0 5 90 -11Q104 15 83 22Q0 37 -83 22Q-104 15 -90 -11Z", primary);
			pair(() => path("M54 -4L45 25M68 -5L59 23", "", trim, 7));
			break;
		case "pendant":
			path("M-86 -9Q0 22 86 -9L57 30L0 47L-57 30Z", primary);
			path("M0 0L23 28L0 65L-23 28Z", trim);
			dot(0, 26, 8, white, "");
			break;
		case "kerchief":
			path("M-89 -9L0 4L91 -9L0 64Z", primary);
			path("M-47 12L0 46L47 12", "", trim, 6);
			dot(0, 25, 5, white, "");
			break;
		case "collar":
			pair(() => {
				path("M0 11L89 -9L66 39Z", trim);
				path("M8 13L64 29L78 -3", "", primary, 4);
			});
			path("M-14 13L0 6L14 13L8 30L23 59L0 47L-23 59L-8 30Z", "#ee3848");
			break;
		case "garland":
			path("M-88 -2Q0 65 88 -2", "", "#164438", 9);
			pair(() => {
				flower(74, 6, 15, primary);
				flower(40, 24, 17, white);
			});
			flower(0, 31, 18, primary);
			break;
	}
	ctx.restore();
}
