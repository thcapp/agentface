import type { BodyPaint } from "./body-paint.js";

type Context = CanvasRenderingContext2D;
const paths = new Map<string, Path2D>();

// Only fixed outlines enter this cache. All motion is local to the canvas transform.
function paint(ctx: Context, d: string, color: string | CanvasGradient, outline = 0) {
	let path = paths.get(d);
	if (!path) {
		path = new Path2D(d);
		paths.set(d, path);
	}
	ctx.fillStyle = color;
	ctx.fill(path);
	if (outline) {
		ctx.lineWidth = outline;
		ctx.stroke(path);
	}
}

function satin(ctx: Context, p: BodyPaint) {
	const cloth = ctx.createLinearGradient(-28, -47, 56, 61);
	cloth.addColorStop(0, p.light);
	cloth.addColorStop(0.5, p.fill);
	cloth.addColorStop(1, p.shade);
	return cloth;
}

const shine = "#ffffff98";
const shadow = "#230d493d";
const spark = "M0 -14Q2 -2 12 0Q2 2 0 14Q-2 2 -12 0Q-2 -2 0 -14Z";

/** Twilight mantle, .48 x .39. Fill #6553D9, ink #231442, accent #FFCC51. */
export function drawCloak(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { ink, shade, light, accent, detail } = p;
	const velvet = satin(ctx, p);
	const awake = 1 - p.sleep;
	const lift = awake * (p.voice * 5 + p.energy * 3 + p.breath * 1.5);
	const sway = 3 + awake * p.look * 4;
	ctx.lineJoin = "round";
	ctx.strokeStyle = ink;

	// Two turned-up boots and the velvet lining between the open skirts.
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		paint(ctx, "M12 49H48V65C55 73 68 60 74 70C82 87 57 94 31 94Q8 94 9 84Z", shade, 7);
		paint(ctx, "M13 82Q48 91 71 76Q65 90 32 91Q14 91 13 82", ink);
		if (detail) paint(ctx, "M44 78Q49 71 62 72Q58 77 44 78", light);
		ctx.restore();
	}
	paint(ctx, "M-62 -45Q0 -68 62 -45L62 42Q46 75 0 69Q-46 75 -62 42Z", shade, 7);
	paint(ctx, "M0 -24Q8 29 27 55Q0 66 -27 55Q-8 29 0 -24", p.fill);
	if (detail) paint(ctx, "M0 23Q1 41 11 54Q3 56 -3 55Z", light);

	// Swing each panel about its fastening, keeping the collar and sockets still.
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		ctx.transform(1, -(lift + 3 + side * sway) / 100, 0, 1, 0, 0);
		paint(ctx, "M0 -44Q34 -66 74 -48C63 -19 69 13 94 40Q96 51 79 62C41 85 0 39 0 -24Z", velvet, 7);
		paint(ctx, "M67 -35Q53 3 85 38Q66 33 54 11L64 18Q53 -11 67 -35", shadow);
		paint(ctx, "M4 -34C4 31 39 79 76 59Q88 53 91 42C59 71 15 42 4 -34", accent);
		paint(ctx, "M16 -19Q26 28 51 40Q30 22 24 -16Z", light);
		if (side === -1 || detail) {
			ctx.translate(45, side < 0 ? 9 : 18);
			if (side === 1) ctx.scale(0.76, 0.76);
			paint(ctx, spark, accent);
			if (detail) paint(ctx, "M5 -16a3 3 0 1 0 6 0a3 3 0 1 0-6 0", shine);
		}
		ctx.restore();
	}

	paint(ctx, "M-70 -52Q-67 -94 0 -94Q67 -94 70 -52L0 -27Z", shade, 7);
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		paint(ctx, "M0 -44C26 -69 61 -62 88 -92C87 -69 68 -65 84 -53Q79 -20 0 -24Z", p.fill, 7);
		paint(ctx, "M10 -43Q28 -55 58 -63Q71 -67 80 -78Q69 -52 10 -43", light);
		paint(ctx, "M14 -28Q57 -36 75 -57L80 -52Q70 -29 14 -28", shade);
		if (detail && p.shoulders) paint(ctx, "M47 -44Q65 -51 70 -62Q70 -50 47 -44", shine);
		ctx.restore();
	}

	// A cut-out moon cradles a single bright point.
	ctx.save();
	ctx.translate(0, -30 - p.breath * 1.6);
	paint(ctx, "M-24 0a24 24 0 1 0 48 0a24 24 0 1 0-48 0", ink);
	paint(ctx, "M4 -19A19 19 0 1 0 19 4C5 12 -8 -7 4 -19", accent);
	if (detail) paint(ctx, "M-15 -2Q-14 -13 -4 -15Q-11 -9 -15 -2", shine);
	ctx.translate(10, -10);
	const flare = 0.62 + 0.15 * p.pulse + 0.14 * p.voice;
	ctx.scale(flare, flare);
	paint(ctx, spark, "#fff8da");
	ctx.restore();
}

/** Lantern flower, .45 x .36. Fill #FF6284, ink #531B41, accent #9ADF58. */
export function drawBud(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { ink, shade, light, accent, detail } = p;
	const petal = satin(ctx, p);
	const open = (0.32 + p.energy * 0.4 + p.voice * 0.28 + p.breath * 0.08) * (1 - p.sleep);
	ctx.lineJoin = "round";
	ctx.strokeStyle = ink;

	// Pointed leaf slippers, with their tips curled back towards the blossom.
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		paint(ctx, "M10 39Q55 32 49 64Q62 69 77 58C76 85 52 96 27 94Q0 93 10 39Z", accent, 7);
		paint(ctx, "M11 52Q43 69 70 67Q41 75 37 90Q14 94 11 80Z", shadow);
		if (detail) paint(ctx, "M26 85Q47 70 64 71Q46 75 26 85", ink);
		ctx.restore();
	}

	paint(ctx, "M0 -75C-95 -71 -89 49 -41 56Q0 79 41 56C89 49 95 -71 0 -75Z", ink, 7);
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		ctx.translate(0, -51);
		ctx.rotate(-0.087 * open);
		ctx.translate(0, 51);
		paint(ctx, "M2 -56C53 -66 68 -33 75 9Q78 18 88 9C87 49 59 61 28 49Q2 43 2 -56Z", petal, 6);
		paint(ctx, "M41 28Q74 45 84 20Q76 54 37 48Z", shade);
		paint(ctx, "M41 -29C68 -20 51 34 80 19Q63 45 41 -29", light);
		if (detail) paint(ctx, "M61 21Q72 28 79 20Q69 35 61 21", shine);
		ctx.restore();
	}

	// The large front petal laps over the two curling outer petals.
	ctx.save();
	ctx.transform(1, 0, p.look * 0.06 * (1 - p.sleep), 1 - open * 0.055, 0, 0);
	paint(ctx, "M-6 -61C-59 -16 -58 39 -13 64L0 75C10 57 70 57 44 -13Q35 -34 -6 -61Z", petal, 6);
	paint(ctx, "M-36 35Q0 67 46 15C46 47 8 57 0 69Q-26 50 -36 35", shade);
	paint(ctx, "M-31 20C-39 0 -20 -19 -13 -13C-7 -6 -28 -6 -31 20", shine);
	if (detail) {
		paint(ctx, "M-29 26a4 4 0 1 0 8 0a4 4 0 1 0-8 0", shine);
		paint(ctx, "M17 -21Q37 -2 29 18Q29 0 17 -21", shadow);
	}
	ctx.restore();

	// The collar is a small unfurling leaf tucked into a larger one.
	paint(ctx, "M-54 -60Q-48 -94 0 -94Q56 -94 60 -56L-16 -38Z", accent, 7);
	paint(ctx, "M-44 -69Q-31 -84 34 -80L44 -60L-35 -48Z", shadow);
	paint(ctx, "M-4 -62C-48 -98 -86 -72 -92 -29C-57 -49 -53 -7 -23 -33Z", accent, 6);
	paint(ctx, "M-78 -38Q-49 -51 -27 -46L-29 -33Q-41 -25 -56 -35Q-65 -41 -78 -38", shadow);
	paint(ctx, "M-31 -47C-3 -100 85 -90 91 -27C47 -62 34 -3 -31 -47Z", accent, 7);
	paint(ctx, "M-19 -48Q18 -59 49 -41Q11 -27 -19 -48", shadow);
	paint(ctx, "M-16 -53Q20 -79 69 -55Q25 -68 -16 -53", "#fffbb081");
	if (detail && p.shoulders) paint(ctx, "M-74 -45Q-62 -73 -36 -62Q-58 -61 -74 -45", shine);
	paint(ctx, "M-29 -61C-48 -61 -48 -31 -29 -31C-9 -31 -9 -61 -29 -61Z", "#ffdd6a", 5);
	if (detail) paint(ctx, "M-37 -52a5 4 0 1 0 10 0a5 4 0 1 0-10 0", shine);
}
