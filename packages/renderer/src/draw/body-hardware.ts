import type { BodyPaint } from "./body-paint.js";

type Brush = CanvasRenderingContext2D;

// Only literal contours go in the cache. All moving parts travel by transform.
const paths = new Map<string, Path2D>();

function paint(
	ctx: Brush,
	d: string,
	fill: string | CanvasGradient,
	edge?: string,
	weight = 7,
): void {
	let path = paths.get(d);
	if (!path) {
		path = new Path2D(d);
		paths.set(d, path);
	}
	ctx.fillStyle = fill;
	ctx.fill(path);
	if (edge) {
		ctx.strokeStyle = edge;
		ctx.lineWidth = weight;
		ctx.stroke(path);
	}
}

function tread(ctx: Brush, p: BodyPaint, side: number): void {
	ctx.save();
	ctx.scale(side, 1);
	// Slide the flex joint under the shell without moving the footplate.
	const shift = 3 * side * p.look;
	ctx.translate(shift, 0);
	paint(ctx, "M18 21L59 18L65 68L19 68Z", p.ink);
	if (p.detail) paint(ctx, "M23 40L53 35L55 43L23 49Z", "#526979");
	ctx.translate(-shift, 0);
	paint(ctx, "M7 79Q4 57 20 50Q40 40 60 47Q80 52 87 75Q94 96 70 97H27Q7 97 7 79Z", p.ink);
	paint(
		ctx,
		"M12 73Q12 55 23 52Q48 42 62 51Q85 64 83 79Q82 85 69 85H22Q12 85 12 73Z",
		p.shade,
		p.ink,
		5,
	);
	if (p.detail) paint(ctx, "M17 88H76Q72 91 64 91H29Q20 91 17 88Z", "#526979");
	paint(ctx, "M15 70Q16 56 25 54Q47 45 60 54Q72 61 75 72Q76 77 65 77H23Q14 77 15 70", p.fill);
	if (p.detail) {
		paint(ctx, "M21 66Q19 56 38 55H52Q52 60 39 60Q30 60 21 66", "#fffdf0");
		paint(ctx, "M55 69L60 68L64 77H59ZM64 68Q69 69 71 77H67Z", p.ink);
	}
	ctx.restore();
}

/** Rover: 0.43 x 0.35. Enamel #FFC039, ink #152E39, cell #81FFEA. */
export function drawRover(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	ctx.lineCap = ctx.lineJoin = "round";
	tread(ctx, p, -1);
	tread(ctx, p, 1);
	paint(ctx, "M-53 -67Q-57 -94 -29 -94H29Q57 -94 53 -67L43 -49H-43Z", p.shade, p.ink);
	ctx.save();
	ctx.translate(0, -1.75 * p.breath);
	const shell = ctx.createLinearGradient(-31, -66, 9, 38);
	shell.addColorStop(0, p.light);
	shell.addColorStop(0.47, p.fill);
	shell.addColorStop(1, p.shade);
	paint(
		ctx,
		"M0 -78C-62 -78 -93 -72 -93 -31C-93 8 -72 36 -36 39Q0 44 36 39C72 36 93 8 93 -31C93 -72 62 -78 0 -78Z",
		p.shade,
		p.ink,
	);
	paint(
		ctx,
		"M-89 -29C-89 -64 -68 -74 -9 -74Q83 -80 84 -34C85 4 61 28 28 28H-28Q-86 28 -89 -29Z",
		shell,
	);
	paint(ctx, "M-61 -71Q0 -85 61 -71Q53 -42 0 -44Q-53 -42 -61 -71", p.ink);
	if (p.detail) paint(ctx, "M-50 -67Q0 -64 50 -67Q34 -53 0 -53Q-34 -53 -50 -67Z", "#42586A");
	paint(ctx, "M-83 -38Q-80 -62 -60 -62L-53 -55Q-70 -52 -77 -37Q-83 -27 -83 -38", "#fff9df");
	if (p.shoulders) {
		paint(ctx, "M-88 -27Q-85 6 -63 16Q-74 2 -78 -24ZM88 -27Q85 6 63 16Q74 2 78 -24Z", p.ink);
	}

	// Two keyed cells leave the lightning cutout in the gasket, even at rest.
	ctx.translate(2 * p.look, 5);
	if (p.detail) paint(ctx, "M-53 5L43 5Q44 27 24 27H-37Q-52 27 -53 13Z", p.light);
	paint(
		ctx,
		"M-54 -12Q-54 -29 -38 -29H27Q40 -29 42 -17Q57 -17 57 -9V3Q57 11 42 11Q40 23 27 23H-38Q-54 23 -54 7Z",
		p.ink,
	);
	if (p.detail) paint(ctx, "M44 -11Q51 -11 51 -6V0Q51 3 47 3H44Z", "#526979");
	ctx.globalAlpha *= 1 - 0.62 * p.sleep;
	paint(ctx, "M-42 -10Q-42 -18 -34 -18H-4L-21 0H-9L-20 12H-34Q-42 12 -42 5Z", p.accent);
	if (p.detail) paint(ctx, "M-38 -9Q-38 -14 -32 -14H-19L-24 -10H-32Q-38 -7 -38 -9", "#ecfffc");
	ctx.globalAlpha *= 0.48 + 0.46 * p.voice + 0.06 * p.pulse;
	paint(ctx, "M6 -18H23Q31 -18 31 -10V5Q31 12 23 12H-10L9 -7H-4Z", p.accent);
	ctx.restore();
}

function booster(ctx: Brush, p: BodyPaint, side: number): void {
	ctx.save();
	ctx.scale(side, 1);
	const thrust = p.voice * (1 - p.sleep);
	ctx.translate(0, -1 - 2.5 * thrust + side * p.look);
	paint(ctx, "M16 14L60 2C59 29 67 50 79 67Q85 79 58 89Q28 100 22 88Q15 71 16 14Z", p.shade, p.ink);
	paint(ctx, "M24 35L51 24L62 63L30 76Z", p.fill);
	paint(ctx, "M28 43L37 40L46 71L34 75Z", p.light);
	paint(ctx, "M16 83C13 63 68 43 82 64C91 78 76 90 54 95C37 99 18 99 16 83Z", p.ink);
	ctx.globalAlpha *= (0.73 + 0.27 * thrust) * (1 - 0.62 * p.sleep);
	paint(ctx, "M29 82C25 72 66 57 71 68C77 79 34 94 29 82Z", p.accent);
	if (p.detail) {
		ctx.globalAlpha *= 0.44 + 0.56 * p.pulse;
		paint(ctx, "M36 81Q38 72 58 69Q48 75 44 79Z", "#ffffff");
	}
	ctx.restore();
}

function fin(ctx: Brush, p: BodyPaint, side: number): void {
	ctx.save();
	ctx.scale(side, 1);
	paint(ctx, "M48 -31C79 -12 95 15 95 58Q95 72 84 61Q65 39 43 37Z", p.shade, p.ink);
	paint(ctx, "M55 -18Q87 11 89 51Q74 30 56 26Z", p.light);
	paint(ctx, "M55 3Q69 7 82 30Q62 20 55 19Z", p.accent);
	ctx.restore();
}

/** Rocket: 0.43 x 0.40. Hull #8371FF, ink #221A5C, ion #79FFFB. */
export function drawRocket(ctx: CanvasRenderingContext2D, p: BodyPaint): void {
	ctx.lineCap = ctx.lineJoin = "round";
	booster(ctx, p, -1);
	booster(ctx, p, 1);
	fin(ctx, p, -1);
	fin(ctx, p, 1);
	paint(ctx, "M-64 -65Q-67 -94 -34 -94H34Q67 -94 64 -65L47 -38H-47Z", p.accent, p.ink);
	const hull = ctx.createLinearGradient(-60, -42, 50, 35);
	hull.addColorStop(0, p.light);
	hull.addColorStop(0.51, p.fill);
	hull.addColorStop(1, p.shade);
	paint(
		ctx,
		"M-87 -47C-92 -71 -69 -84 -40 -74Q0 -61 40 -74C69 -84 92 -71 87 -47C78 -12 63 13 45 34Q19 63 0 64Q-19 63 -45 34C-63 13 -78 -12 -87 -47Z",
		hull,
		p.ink,
	);
	paint(ctx, "M-58 -77Q0 -63 58 -77Q42 -48 0 -39Q-42 -48 -58 -77Z", p.ink);
	if (p.detail) paint(ctx, "M-39 -61Q0 -54 39 -61Q10 -51 0 -51Q-10 -51 -39 -61", p.shade);
	paint(ctx, "M-66 -47Q-64 -55 -55 -57Q-58 -44 -40 -29Q-39 -23 -53 -27Q-65 -34 -66 -47", "#fffaf0");
	if (p.shoulders) {
		paint(
			ctx,
			"M-82 -44Q-86 -64 -66 -69L-59 -64Q-73 -60 -79 -38ZM82 -44Q86 -64 66 -69L59 -64Q73 -60 79 -38Z",
			p.shade,
		);
	}
	paint(ctx, "M-29 43Q34 43 74 -22Q51 31 0 56Q-12 55 -29 43", p.shade);
	// The swept sash follows the hull; leave the tip of the keel unbroken.
	paint(ctx, "M-69 -12Q-23 27 72 -22L62 -4Q-7 44 -52 15Z", p.ink);
	paint(ctx, "M-55 4Q-8 24 66 -13L57 -2Q-10 36 -49 12Z", p.accent);
	ctx.save();
	ctx.translate(17 + p.look * 3, 7 - 2 * p.breath);
	paint(ctx, "M-5 -28Q4 -7 24 -6Q5 4 5 25Q-6 5 -25 4Q-5 -5 -5 -28Z", "#fff8df", p.ink, 5);
	ctx.restore();
}
