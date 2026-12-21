import type { BodyPaint } from "./body-paint.js";

// Only literal outlines enter this cache. Moving parts use local transforms.
const paths = new Map<string, Path2D>();

function brushes(ctx: CanvasRenderingContext2D, p: BodyPaint) {
	ctx.lineJoin = ctx.lineCap = "round";
	const edge = p.detail ? 6.6 : 8;
	function path(d: string, fill: string | CanvasGradient, width = 0) {
		let shape = paths.get(d);
		if (!shape) {
			shape = new Path2D(d);
			paths.set(d, shape);
		}
		if (fill) {
			ctx.fillStyle = fill;
			ctx.fill(shape);
		}
		if (width) {
			ctx.lineWidth = width;
			ctx.strokeStyle = p.ink;
			ctx.stroke(shape);
		}
	}
	const coat = ctx.createLinearGradient(-42, -74, 14, 73);
	coat.addColorStop(0, p.light);
	coat.addColorStop(0.52, p.fill);
	coat.addColorStop(1, p.shade);
	return { path, edge, coat };
}

// Seated fox cub. 0.44 x 0.36; #EB652C / #411F2A / #27C5AC.
export function drawCub(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { path, edge, coat } = brushes(ctx, p);
	const cream = "#FFF3CF";
	const puff = p.breath * 0.023 + p.voice * 0.055;

	// The shoulder tufts and haunches share one contour.
	path(
		"M0 -94C-47 -94 -74 -83 -86 -47L-75 -50Q-78 -36 -90 -24L-75 -25C-72 -8 -91 2 -88 34Q-85 84 0 83Q85 84 88 34C91 2 72 -8 75 -25L90 -24Q78 -36 75 -50L86 -47C74 -83 47 -94 0 -94Z",
		coat,
		edge,
	);
	path("M-84 21Q-63 63 -8 63C47 63 73 32 73 -14Q106 71 0 79Q-82 78 -84 21Z", p.shade);
	if (p.shoulders) {
		path(
			"M-78 -32Q-68 -46 -68 -59L-57 -53Q-65 -36 -78 -32M78 -32Q68 -46 68 -59L57 -53Q65 -36 78 -32",
			p.light,
		);
	}

	ctx.save();
	ctx.translate(p.look * 3, -16);
	ctx.scale(1 + puff, 1 + puff);
	path(
		"M-42 -55Q-43 -30 -66 -9L-52 -11Q-66 24 -38 52Q-35 47 -36 41Q-20 65 0 73Q20 65 36 41Q35 47 38 52Q66 24 52 -11L66 -9Q43 -30 42 -55Z",
		"#FFC58C",
	);
	path(
		"M-42 -55Q-43 -30 -66 -9L-51 -12Q-57 16 -40 33L-38 22Q-23 47 0 59Q23 47 38 22L40 33Q57 16 51 -12L66 -9Q43 -30 42 -55Z",
		cream,
	);
	if (p.detail) {
		path("M-28 -8Q-21 2 -4 6L-8 -4Q6 2 22 -3L3 14L1 10L-6 18Q-24 7 -28 -8", "#FFC58C");
	}
	ctx.restore();

	// Kerchief, tied off on one side. The knot stays pinned as the end lifts.
	path("M-67 -76Q-7 -57 57 -83L62 -49C32 -20 -38 -22 -69 -52Z", p.accent, 5.7);
	path("M-65 -62Q-21 -35 41 -60Q-17 -22 -65 -54Z", "#12323B52");
	if (p.detail) path("M-56 -61Q-32 -54 -16 -55Q-28 -47 -55 -56Z", cream);
	ctx.save();
	ctx.translate(46, -49);
	ctx.rotate(-0.16 * p.voice - 0.08 * p.energy + 0.15 * p.sleep + p.breath * 0.04);
	path("M0 0Q34 2 39 38L26 31L23 46Q-2 33 0 0Z", p.accent, 5);
	path("M4 2Q19 8 20 31L5 14Z", "#12323B60");
	ctx.restore();
	path("M32 -57Q40 -69 58 -61Q68 -52 57 -37Q44 -32 33 -42Q29 -48 32 -57Z", p.accent, 5);
	if (p.detail) path("M36 -53Q42 -63 54 -57Q45 -58 36 -48", cream);

	// Forward-facing soles, with a small gap below the belly.
	for (const side of [-1, 1]) {
		ctx.save();
		ctx.translate(54 * side, 53);
		ctx.scale(side, 1);
		ctx.rotate(0.31);
		path("M-34 9C-36 -16 -22 -43 1 -43C25 -43 38 -18 35 11C31 52 -30 53 -34 9Z", "#723337", edge);
		path("M-32 3C-22 -24 24 -28 33 1C35 53 -33 53 -32 3", p.ink);
		if (p.detail) path("M-15 -32Q0 -44 16 -32Q3 -38 -15 -32", "#DA6F57");
		path(
			"M-20 17C-22 8 -10 -5 0 -5C10 -5 22 8 20 17Q19 28 6 23Q0 19 -6 23Q-19 28 -20 17",
			"#FF987B",
		);
		path(
			"M-24 -13C-27 -26 -14 -28 -12 -15C-11 -5 -21 -3 -24 -13M-7 -24C-7 -37 8 -37 7 -23C7 -11 -7 -11 -7 -24M12 -15C14 -28 27 -26 24 -13C21 -3 11 -5 12 -15",
			"#FFB28A",
		);
		if (p.detail)
			path("M-14 12Q-13 5 -4 2Q-2 5 -6 7L-12 13ZM-4 -26Q-4 -32 2 -30Q3 -27 -4 -26Z", cream);
		ctx.restore();
	}
}

// Hatchling. 0.48 x 0.40; #9CDF46 / #103932 / #FF835B.
export function drawDino(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	const { path, edge, coat } = brushes(ctx, p);
	const cream = "#FFFBD4";
	const yolk = "#FFD063";

	// The tail tip and its back plate tilt together from the hip.
	ctx.save();
	ctx.translate(24, 58);
	ctx.rotate(0.035 * p.look - 0.045 * p.energy - 0.03 * p.voice + 0.03 * p.sleep);
	path("M34 -27Q31 -47 42 -64Q55 -60 62 -45L45 -19Z", p.accent, 5);
	path("M-5 -28Q39 -15 59 -73Q62 -83 65 -71C76 -18 53 19 -6 16Z", p.fill, edge);
	path("M64 -63Q60 -6 4 3L4 12Q67 11 64 -63", p.shade);
	if (p.detail) path("M39 -25Q53 -40 60 -61Q60 -38 39 -25", p.light);
	ctx.restore();

	path("M-58 -35Q-77 -37 -92 -27Q-96 -14 -70 3Q-84 2 -95 14Q-94 29 -61 33Z", p.accent, edge);
	path(
		"M0 -94C-47 -94 -81 -82 -83 -50Q-85 -40 -68 -30C-71 -5 -78 7 -73 32Q-75 72 -9 79Q54 78 56 37C58 15 43 -11 53 -27Q89 -44 82 -54C75 -87 46 -94 0 -94Z",
		coat,
		edge,
	);
	path("M-70 23Q-63 51 -24 55Q45 59 45 -3Q79 68 -8 75Q-70 68 -70 23Z", p.shade);
	if (p.shoulders) {
		path("M-73 -50Q-64 -70 -48 -71Q-51 -48 -73 -50M44 -68Q65 -68 72 -49Q52 -48 44 -68", p.accent);
	}
	if (p.detail) {
		path("M42 -37Q43 -45 51 -42Q52 -33 42 -37M54 -40Q53 -46 58 -45Q60 -40 54 -40", p.shade);
		path("M-76 -55Q-74 -74 -47 -80Q-65 -69 -76 -55", cream);
	}

	// Shield scales overlap from throat to belly. The uppermost arc rises on speech.
	ctx.save();
	ctx.translate(-8 + p.look * 2, 7);
	ctx.scale(1 + 0.022 * p.breath + 0.04 * p.voice, 1);
	path("M-43 28Q-47 56 0 63Q47 56 43 28L0 9Z", yolk, 4.6);
	path("M-42 -2Q-52 28 -34 37Q0 54 34 37Q52 28 42 -2Z", "#FFEA89", 4.6);
	path("M-39 -38Q-54 3 -36 9Q0 28 36 9Q54 3 39 -38Z", "#FFF6A1", 4.6);
	path(
		"M-41 2Q-8 28 43 -8Q41 15 0 16Q-29 14 -41 2M-39 31Q6 48 42 19Q39 44 0 43Q-29 40 -39 31",
		"#EF963374",
	);
	if (p.detail)
		path(
			"M-35 -18Q-44 -7 -33 0Q-27 1 -29 -5Q-34 -12 -30 -16Q-30 -20 -35 -18ZM-34 16Q-38 22 -29 28Q-26 28 -27 24Q-30 22 -29 17",
			"#FFFDF0",
		);
	ctx.translate(0, -5 * p.voice - 2 * p.breath);
	path("M-32 -77Q-50 -48 -40 -34C-26 -18 26 -18 40 -34Q50 -48 32 -77Q0 -60 -32 -77Z", cream, 4.6);
	ctx.restore();

	for (const side of [-1, 1]) {
		ctx.save();
		ctx.translate(side * 50 - 8, 58);
		ctx.scale(side, 1);
		path(
			"M-27 -4Q-29 -28 -8 -30Q14 -33 20 -9C42 -1 37 29 19 33Q-4 39 -25 33C-40 29 -41 9 -27 -4Z",
			coat,
			edge,
		);
		path("M-32 13Q-9 26 30 10Q30 34 -9 31Q-32 32 -32 13", p.shade);
		path("M-31 21Q-3 28 29 20L22 31Q-2 38 -27 32Z", p.ink);
		if (p.detail) path("M-23 -10Q-21 -25 -7 -24Q-2 -22 -7 -19Q-17 -18 -23 -10", p.light);
		path(
			"M-33 25Q-29 8 -22 10Q-15 11 -16 32Q-26 32 -33 25ZM-12 33Q-12 6 -2 6Q7 7 7 33Q-1 36 -12 33ZM11 32Q11 10 19 10Q26 9 29 24Q23 31 11 32Z",
			cream,
			4.2,
		);
		ctx.restore();
	}
}
