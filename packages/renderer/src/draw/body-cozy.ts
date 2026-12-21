import type { BodyPaint } from "./body-paint.js";

const cream = "#fff6d9";
const glint = "#fffbeaab";
const tuck = "#26173232";

// Only literal paths enter the cache. Moving parts pivot about their real fasteners.
const paths = new Map<string, Path2D>();
const pairs = new Map<string, Path2D>();
function sewing(ctx: CanvasRenderingContext2D, ink: string) {
	ctx.lineCap = ctx.lineJoin = "round";
	function cut(d: string, fill: string, width = 0, edge = ink, mirror = false) {
		const cache = mirror ? pairs : paths;
		let path = cache.get(d);
		if (!path) {
			path = new Path2D(d);
			if (mirror) path.addPath(new Path2D(path), { a: -1 });
			cache.set(d, path);
		}
		if (fill) {
			ctx.fillStyle = fill;
			ctx.fill(path);
		}
		if (width) {
			ctx.strokeStyle = edge;
			ctx.lineWidth = width;
			ctx.stroke(path);
		}
	}
	function pair(d: string, fill: string, width = 0, edge = ink) {
		cut(d, fill, width, edge, true);
	}
	return { cut, pair };
}

/** Puff hood, bloused fleece, rope ends and little canvas slip-ons. */
export function drawHoodie(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { fill, light, shade, accent, ink, detail } = p;
	const { cut, pair } = sewing(ctx, ink);

	pair("M13 48H60L64 63Q83 67 82 84Q81 94 51 94H24Q10 94 10 82Z", cream, 6);
	pair("M13 53H57L64 64Q47 66 44 83L13 81Z", accent, 4);
	pair("M13 63Q23 67 26 82L14 81Z", tuck);
	pair("M13 81Q54 88 79 80", "", 4);
	if (detail) pair("M33 72L39 74", "", 3, cream);

	// The knit band sits behind the heavier fold at the waist.
	cut("M-70 35H70L67 55Q66 67 0 67Q-66 67 -67 55Z", shade, 6);
	cut("M-62 52Q-28 62 43 56Q4 70 -61 56Z", fill);
	if (detail) pair("M44 51L45 58M32 53L33 59M20 54L21 60M8 55L8 61", "", 3, tuck);
	cut(
		"M-81 -56Q-70 -34 -85 -6C-95 15 -94 35 -75 44C-53 59 56 59 76 43C94 31 94 14 84 -6Q72 -29 81 -56Z",
		fill,
		7,
	);
	cut(
		"M64 -42C62 -16 92 10 69 26Q65 29 60 27Q71 34 52 38Q-7 49 -63 35Q-76 33 -67 24Q-81 32 -85 24C-71 61 61 52 74 40Q97 27 81 -4L74 -40Z",
		shade,
	);
	cut("M-71 -27Q-87 3 -82 22Q-78 5 -65 -10Z", light);
	cut("M-75 -48Q-7 9 75 -41Z", tuck);
	if (p.shoulders) cut("M-55 -37Q-59 -17 -76 -11M55 -37Q59 -17 75 -11", "", 4, tuck);

	// Curved welt openings cut into a single roomy pouch.
	cut("M-28 0Q0 -3 28 0C34 1 36 15 55 19L52 32Q0 43 -52 32L-55 19C-36 15 -34 1 -28 0Z", fill, 4);
	cut("M-29 3Q4 0 29 3L34 10Q14 4 -32 9Z", light);
	pair("M30 1Q32 20 53 23L55 19Q41 15 35 5Z", ink);
	if (detail) cut("M-42 27Q-2 34 40 27", "", 2.5, shade);

	// Two thick folded edges cross under the chin.
	cut(
		"M0 -94C64 -94 91 -92 93 -69Q95 -36 9 -25C-42 -24 -96 -43 -93 -67C-91 -92 -64 -94 0 -94Z",
		shade,
		6,
	);
	cut("M-70 -73Q-8 -95 70 -73L-3 -41Z", accent, 4);
	cut("M-63 -73Q-1 -91 64 -73Q7 -65 -17 -54Z", tuck);
	cut("M-91 -64C-91 -94 -44 -63 16 -44L-6 -24C-39 -26 -90 -43 -91 -64Z", fill, 5);
	cut("M-85 -66Q-86 -83 -29 -59L5 -45Q-57 -44 -85 -66Z", light);
	cut("M-16 -29C-4 -50 39 -61 67 -76C91 -89 103 -58 74 -44C45 -29 1 -16 -16 -29Z", fill, 5.5);
	cut("M-8 -31C4 -47 44 -59 69 -73Q81 -80 86 -69C52 -67 19 -34 -8 -31Z", light);
	cut("M-77 -67Q-66 -68 -52 -63", "", 5, glint);
	if (detail) cut("M43 -58Q58 -63 68 -70", "", 3, glint);

	const sway = (p.look * 0.14 + p.breath * 0.035) * (1 - p.sleep);
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.scale(side, 1);
		ctx.translate(18, -40);
		ctx.rotate(-side * sway - p.voice * 0.11);
		if (detail) cut("M-7 0A7 7 0 1 0 7 0A7 7 0 1 0 -7 0", accent, 3);
		const short = side === 1;
		const cord = short ? "M0 0Q-4 6 1 23" : "M0 0C-9 13 2 28 -4 46";
		cut(cord, "", detail ? 11 : 13);
		cut(cord, "", detail ? 5.5 : 7, cream);
		ctx.translate(short ? 1 : -4, short ? 23 : 46);
		ctx.rotate(short ? -0.22 : 0.17);
		cut("M-5 -4H5V4C5 10 -5 10 -5 4Z", accent, 3.5);
		ctx.restore();
	}
}

/** Rolled work denim, a folded hankie and matching rubber boots. */
export function drawOveralls(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { fill, light, shade, accent, ink, detail } = p;
	const { cut, pair } = sewing(ctx, ink);

	pair("M13 40H64L65 56Q90 57 90 80Q90 94 55 94H19Q8 94 9 84Z", accent, 6);
	pair("M14 51L62 52L65 60Q30 62 30 81L13 80Z", tuck);
	pair("M10 78Q57 86 89 76C96 92 74 94 54 94H17Q6 94 10 78Z", shade, 5);
	pair("M61 63Q71 62 77 68", "", 5, glint);
	if (detail) pair("M22 92V88M33 92V88M44 92V88", "", 3);

	cut(
		"M0 -94Q82 -94 88 -56Q91 -43 74 -21L67 15H-67L-74 -21Q-91 -43 -88 -56Q-82 -94 0 -94Z",
		accent,
		6,
	);
	cut("M-41 -87Q0 -43 41 -87Q0 -101 -41 -87Z", shade, 5);
	cut("M-25 -69Q-3 -53 21 -67", "", 4, glint);
	pair("M48 -39Q63 -15 85 -48L72 -22L65 1H48Z", tuck);
	if (p.shoulders) pair("M56 -32L81 -49M59 -44L80 -59", "", 4, cream);

	// The upper bib flares into full legs with a notch between the cuffs.
	cut(
		"M-44 -45Q0 -49 44 -45Q46 -17 75 -11Q91 15 76 52L9 54L4 34Q0 26 -4 34L-9 54L-76 52Q-91 15 -75 -11Q-46 -17 -44 -45Z",
		fill,
		7,
	);
	cut("M-70 -8Q-58 -9 -47 -24Q-49 -11 -64 0Q-77 10 -74 26Q-80 9 -70 -8Z", light);
	cut("M-24 -43Q0 -47 24 -43L22 -37Q3 -40 -23 -37Z", light);
	cut("M70 -9Q79 18 59 28L46 26L53 32Q28 40 8 29L11 49L73 49Q88 14 72 -7Z", shade);
	cut("M-77 23Q-63 37 -19 35L-8 29L-10 49H-73Z", shade);
	if (detail) pair("M50 -8Q54 9 78 10", "", 3, shade);
	pair("M8 39Q9 35 15 36Q43 41 76 31Q84 30 83 50Q83 60 16 61Q3 61 8 39Z", light, 5.5);
	pair("M10 44Q26 55 69 47L76 35Q79 35 81 49Q71 56 14 59Q8 58 10 44Z", fill);
	if (detail) pair("M48 42L64 39", "", 3, glint);
	pair("M33 -87Q48 -89 62 -82L47 -27C41 -10 13 -16 19 -36Z", fill, 5.5);
	pair("M36 -84L49 -83L38 -48Q32 -49 25 -46Z", light);
	pair("M23 -33A10 10 0 1 0 43 -33A10 10 0 1 0 23 -33", accent, 4);
	if (detail) pair("M26 -30Q35 -26 40 -36Q40 -26 33 -25Q29 -25 26 -30", tuck);
	pair("M28 -34Q29 -38 33 -38", "", 3, cream);

	ctx.save();
	ctx.translate(0, -3 - 1.6 * p.breath);
	ctx.rotate(-0.06);
	ctx.save();
	ctx.rotate(0.13 * p.look + 0.17 * p.voice);
	cut("M-18 -1L-3 -24L5 -14L11 -19L16 0Z", cream, 3.5);
	cut("M-12 -2L5 -14L-2 -1Z", accent);
	ctx.restore();
	cut("M-24 -6Q0 -3 24 -6L22 13Q21 22 1 22Q-21 22 -22 14Z", fill, 4.5);
	cut("M-21 -3Q1 0 21 -3V2Q1 5 -21 2Z", light);
	if (detail) cut("M-18 10Q-17 18 2 17Q18 16 18 10", "", 2.5, shade);
	ctx.restore();
}
