import type { CurrentState, HeadArtwork } from "./types.js";

type Paint = string | CanvasGradient;
type Context = CanvasRenderingContext2D;

// Only authored path literals enter the cache. All motion is applied via transforms.
const paths = new Map<string, Path2D>();
function vector(data: string) {
	let path = paths.get(data);
	if (!path) {
		path = new Path2D(data);
		paths.set(data, path);
	}
	return path;
}

// Art is local to the fitted head box (-100..100 on both axes).
export function drawArtwork(ctx: Context, style: HeadArtwork, base: string, c: CurrentState) {
	const ink = "#201b36",
		cream = "#fff6dc",
		white = "#fff";
	const pitch = c.lookY * 3 - c.amplitude * 4;
	ctx.lineCap = ctx.lineJoin = "round";
	function gradient(y: number, end: number, ...colors: string[]) {
		const g = ctx.createLinearGradient(0, y, 0, end);
		colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
		return g;
	}
	function paint(fill: Paint, stroke = "", width = 3, path?: Path2D) {
		if (fill) {
			ctx.fillStyle = fill;
			if (path) ctx.fill(path);
			else ctx.fill();
		}
		if (stroke) {
			ctx.strokeStyle = stroke;
			ctx.lineWidth = width;
			if (path) ctx.stroke(path);
			else ctx.stroke();
		}
	}
	function shape(data: string, fill: Paint, stroke = "", width = 3) {
		paint(fill, stroke, width, vector(data));
	}
	function line(data: string, stroke: string, width = 3) {
		shape(data, "", stroke, width);
	}
	function oval(
		x: number,
		y: number,
		w: number,
		h: number,
		fill: Paint,
		stroke = "",
		width = 3,
		angle = 0,
	) {
		ctx.beginPath();
		ctx.ellipse(x, y, w, h, angle, 0, Math.PI * 2);
		paint(fill, stroke, width);
	}
	function box(
		x: number,
		y: number,
		w: number,
		h: number,
		r: number,
		fill: Paint,
		stroke = "",
		width = 3,
	) {
		ctx.beginPath();
		ctx.roundRect(x, y, w, h, r);
		paint(fill, stroke, width);
	}
	function mirror(draw: () => void) {
		draw();
		ctx.save();
		ctx.scale(-1, 1);
		draw();
		ctx.restore();
	}
	switch (style) {
		case "axolotl":
			mirror(() => {
				for (let i = -1; i <= 1; i++) {
					ctx.save();
					ctx.translate(52, -4);
					ctx.scale(1, 1.42);
					ctx.rotate(i * 0.97 + pitch * 0.035 + (c.breathe - 0.5) * 0.16);
					shape(
						"M0 -6L14 -13L17 -9L24 -16L25 -10L35 -14L32 -7Q53 0 32 7L35 14L25 10L24 16L17 9L14 13L0 6Z",
						"#ff4381",
						"#822555",
						2.6,
					);
					line("M4 0H32", "#ffb1bd", 3);
					ctx.restore();
				}
			});
			shape(
				"M0 -57C46 -57 66 -31 66 8Q66 60 0 60T-66 8C-66 -31 -46 -57 0 -57Z",
				gradient(-57, 60, white, base, "#ff9bb8"),
				"#822555",
				3.5,
			);
			mirror(() => {
				oval(47, 14, 12, 7, "#ff7496");
				oval(44, 12, 2, 1.5, white);
			});
			line("M-28 -35L-22 -38M-13 -40L-9 -41", white, 4);
			break;
		case "red-panda": {
			const cocoa = "#562526";
			mirror(() => {
				ctx.save();
				ctx.translate(53, -43);
				ctx.rotate(pitch * 0.025);
				shape("M-33 0Q-24 -29 10 -43Q30 -50 29 -19Q29 10 13 21Z", cream, cocoa, 4);
				shape("M-12 -6Q20 -48 19 -20L13 7Z", cocoa);
				ctx.restore();
			});
			shape(
				"M0 -68Q61 -68 78 -17L91 5L82 6L93 21L78 20Q70 76 0 76T-78 20L-93 21L-82 6L-91 5L-78 -17Q-61 -68 0 -68Z",
				gradient(-65, 76, "#ffb14c", base, "#ac3d24"),
				cocoa,
				4,
			);
			mirror(() => {
				shape("M60 -27Q96 32 49 55L36 26Q64 13 60 -27", cream);
				oval(34, -31, 15, 7, cream, "", 0, -0.28 - c.browLeft * 0.15);
				shape("M21 0Q38 -22 54 1L38 39Z", "#8b3527");
			});
			oval(0, 37, 41, 30, cream);
			shape("M-11 17Q0 11 11 17Q11 23 0 27Q-11 23 -11 17", cocoa);
			break;
		}
		case "flapjack":
			mirror(() => {
				ctx.save();
				ctx.translate(41, -35);
				ctx.rotate(0.65 + pitch * 0.065 + 0.19 * c.breathe);
				oval(0, -21, 19, 34, base, "#872449", 3.5);
				oval(-2, -26, 10, 20, "#ffb678");
				ctx.restore();
			});
			ctx.save();
			ctx.translate(0, 4 * c.breathe);
			shape(
				"M-66 12C-59 -41 -46 -62 0 -62S59 -41 66 12Q71 36 95 42Q97 66 64 58Q57 82 28 68Q0 94 -28 68Q-57 82 -64 58Q-97 66 -95 42Q-71 36 -66 12",
				gradient(-62, 74, "#ffd080", base, "#ef3864"),
				"#872449",
				4,
			);
			mirror(() => {
				line("M64 58L57 43M28 68L26 53", "#b32c56");
				oval(48, 13, 9, 5, "#ffce82");
			});
			line("M-35 -32 Q-25 -46 -9 -47", "#fff1ad", 5);
			ctx.restore();
			break;
		case "frog":
			mirror(() => {
				oval(40, -31, 36, 37, base, "#173b35", 4);
			});
			oval(0, 9, 89, 61, base, "#173b35", 4);
			mirror(() => {
				oval(40, -31, 34, 35, base);
				oval(40, -31, 26, 27, "#fffacf");
				oval(65, 12, 11, 7, "#ff9583");
			});
			oval(0, 38, 61, 29 + c.amplitude * 4, "#eff896");
			mirror(() => oval(6, -2, 2.5, 3, "#327048"));
			break;
		case "owl":
			shape(
				"M-77 -80L-30 -60Q0 -70 30 -60L77 -80L72 -33Q96 17 66 57Q0 103 -66 57Q-96 17 -72 -33Z",
				gradient(-72, 70, "#9c7cc9", base, "#382756"),
				ink,
				4,
			);
			mirror(() => {
				oval(32, -6, 38, 44, cream, ink, 3);
				ctx.save();
				ctx.translate(65, 18);
				ctx.rotate(0.32 + pitch * 0.06);
				oval(0, 20, 16, 34, base, ink);
				line("M-6 20L0 27L6 20", "#c6a2ff");
				ctx.restore();
				line("M11 57L17 62L23 57", "#d6c0ff");
			});
			oval(0, 32, 25, 22, cream);
			shape("M-12 13L0 6L12 13L0 21Z", "#ffb242", ink, 2);
			break;
		case "orbit": {
			const tilt = -0.29 + 0.055 * c.lookY;
			function ring(front: boolean) {
				ctx.save();
				ctx.rotate(tilt);
				for (const [r, color, w] of [
					[90, "#ff875c", 10],
					[90, "#ffe5a6", 5],
					[98, "#fff6d9", 2],
				] as const) {
					ctx.beginPath();
					ctx.ellipse(0, 0, r, 44, 0, front ? 0 : Math.PI, front ? Math.PI : 2 * Math.PI);
					paint("", color, w);
				}
				ctx.restore();
			}
			ring(false);
			oval(0, 0, 66, 66, gradient(-63, 68, "#fff5c9", base, "#ee536a"), "#5e235d");
			ctx.save();
			ctx.clip();
			ctx.rotate(tilt);
			line("M-66 -43Q0 -31 66 -43M-60 51H60", "#e77862", 8);
			line("M-66 -34Q0 -22 66 -34", cream, 3);
			ctx.restore();
			ring(true);
			oval(68, -67 + c.breathe * 5, 10, 10, "#99e3ff");
			line("M-79 -41V-57M-87 -49H-71M61 57V69M55 63H67", cream, 3);
			break;
		}
		case "storm":
			shape(
				"M-56 30C-110 29 -107 -40 -59 -40C-47 -96 27 -98 41 -52Q73 -61 76 -30C109 -19 101 31 62 31Z",
				gradient(-78, 30, white, base, "#96adfa"),
				"#292654",
				4,
			);
			shape("M-8 37H22L6 59H20L-18 95L-8 69H-23Z", c.pulse > 0.55 ? white : "#ffda45", ink, 3);
			mirror(() => {
				ctx.save();
				ctx.translate(49, 53 + 9 * c.breathe + pitch);
				shape("M0 -12Q-20 12 0 12Q20 12 0 -12", "#76dfff", "#292654");
				ctx.restore();
			});
			break;
		case "ember":
			ctx.save();
			ctx.scale(1, 0.92 + 0.04 * c.breathe + 0.04 * c.amplitude);
			shape(
				"M-62 62Q-96 29 -66 -41Q-65 -17 -46 -10C-56 -52 -3 -60 -17 -97Q35 -81 31 -31Q49 -40 48 -63Q111 26 61 64Q0 113 -62 62Z",
				gradient(-90, 85, "#ff3b5d", base, "#ffca39"),
				"#841844",
				4,
			);
			shape(
				"M-48 64Q-66 37 -39 2L-31 16Q-25 -16 5 -40Q2 -12 27 1L39 -12Q70 36 45 64Q0 101 -48 64",
				gradient(-30, 82, "#ffb32e", "#fff6a0"),
			);
			ctx.restore();
			oval(-72, -62 - pitch, 5, 10, "#ffbf41", "", 0, 0.37);
			oval(74, -44 + pitch, 4, 6, "#ff6453");
			break;
		case "wisp":
			ctx.save();
			ctx.translate(0, 4 * c.breathe);
			shape(
				"M-71 -6C-71 -100 71 -100 71 -6Q71 49 90 65Q70 92 46 64Q23 93 0 64Q-23 93 -46 64Q-70 92 -90 65Q-71 49 -71 -6",
				gradient(-78, 82, white, base, "#9884fc"),
				"#49307c",
				4,
			);
			mirror(() => {
				oval(49, 16, 11, 6, "#ff94bc");
				line("M78 -32L84 -43M78 -43L84 -32", cream, 3);
			});
			shape(
				"M-16 -53L-2 -53L4 -65L9 -53L23 -52L12 -43L15 -31L3 -38L-10 -31L-7 -44Z",
				"#ffcf51",
				"#49307c",
				2,
			);
			ctx.restore();
			break;
		case "toadstool":
			shape(
				"M-37 -20Q-39 3 -54 40Q-70 88 0 88T54 40Q39 3 37 -20Z",
				gradient(-15, 87, "#e69453", "#fff5cd", "#ffdd9c"),
				"#502632",
				4,
			);
			ctx.save();
			ctx.translate(0, pitch);
			shape(
				"M-93 -12C-85 -57 -51 -88 0 -88S85 -57 93 -12Q105 13 0 0Q-105 13 -93 -12",
				gradient(-88, 4, "#ff996a", base, "#ad213d"),
				"#502632",
				4,
			);
			oval(7, -57, 23, 17, cream);
			oval(-50, -33, 15, 19, cream, "", 0, 0.54);
			oval(58, -28, 14, 12, cream);
			oval(-20, -17, 7, 6, cream);
			ctx.restore();
			break;
		case "peach":
			line("M0 -42Q-1 -76 16 -89", "#703429", 6);
			ctx.save();
			ctx.translate(0, -51);
			ctx.rotate(pitch * 0.02);
			shape("M0 0Q-41 8 -67 -38Q-8 -54 0 0", "#60ac52", "#2e553d", 3);
			line("M-47 -30L-12 -9", "#bfe874", 3);
			ctx.restore();
			shape(
				"M0 -44C58 -84 101 -20 74 31Q53 72 0 87Q-52 72 -74 31C-101 -20 -58 -84 0 -44",
				gradient(-55, 87, "#ffdc8e", base, "#f14d69"),
				"#8e3044",
				4,
			);
			line("M0 -44Q11 -34 11 -20", "#ef705d", 4);
			oval(-47, -29, 12, 6, "#fff3bf", "", 0, -0.55);
			mirror(() => {
				oval(50, 28, 14, 9, "#ff6373");
				oval(46, 26, 2, 2, cream);
				oval(54, 29, 2, 2, cream);
			});
			break;
		case "latte":
			oval(62, 7, 29, 30, "", ink, 18);
			oval(62, 7, 29, 30, "", base, 11);
			oval(-6, 70, 86, 14, cream, ink, 4);
			shape(
				"M-78 -30L-68 39Q-63 71 -21 71H5Q48 71 53 39L63 -30Z",
				gradient(-28, 71, white, base, "#56b6b0"),
				ink,
				4,
			);
			oval(-7, -30, 71, 17, cream, ink, 4);
			oval(-7, -28, 62, 11, "#633324");
			oval(-8, -28, 35, 6, "#b97441");
			shape("M-8 -22Q-45 -33 -8 -30Q24 -33 -8 -22", cream);
			for (let i = -1; i <= 1; i++) {
				ctx.save();
				ctx.translate(i * 22 - 6, -57);
				ctx.rotate(0.18 * c.lookX);
				ctx.scale(1, 0.72 + 0.22 * c.breathe + 0.15 * i);
				line("M0 0C15 -15 -13 -15 0 -34", "#fff4d7", 4);
				ctx.restore();
			}
			break;
		case "onigiri":
			shape(
				"M-23 -72Q0 -98 23 -72Q72 -17 88 35Q100 78 51 80H-51Q-100 78 -88 35Q-72 -17 -23 -72",
				gradient(-77, 80, white, base, "#ebcfa2"),
				ink,
				4,
			);
			box(-32, 42, 64, 39, 4, "#18483e", ink);
			mirror(() => {
				line("M15 52L11 71M23 51L20 61", "#427264", 3);
				oval(56, 25, 11, 6, "#ff9291");
				oval(27, -39, 6, 3, "#e5ccaa", "", 0, 0.7);
			});
			oval(-4, -56, 6, 3, "#e5ccaa", "", 0, -0.3);
			break;
		case "tape":
			box(-96, -63, 192, 132, 13, "#142434", ink, 4);
			box(-88, -54, 176, 93, 8, base, ink, 3);
			box(-88, -40, 176, 8, 0, "#ff7557");
			box(-88, -32, 176, 5, 0, "#ffcf46");
			box(-69, -24, 138, 46, 22, ink);
			mirror(() => {
				ctx.save();
				ctx.translate(43, -1);
				ctx.rotate(2 * c.breathe + c.amplitude * 0.7);
				oval(0, 0, 19, 19, ink, cream, 2);
				for (let i = 0; i < 6; i++) {
					ctx.rotate(Math.PI / 3);
					box(-2, 15, 4, 5, 1, cream);
				}
				ctx.restore();
				oval(84, 56, 4, 4, "#92a8bb");
			});
			shape("M-61 66L-50 42H50L61 66Z", "#455066", ink, 3);
			mirror(() => oval(39, 55, 5, 5, ink));
			break;
		case "television":
			mirror(() => {
				line("M0 -47L45 -87", ink, 5);
				oval(45, -87, 6, 6, cream, ink);
				box(41, 64, 17, 18, 3, ink);
			});
			box(-92, -53, 184, 124, 20, gradient(-53, 71, "#ffd492", base, "#ba4e2a"), ink, 4);
			box(-82, -42, 137, 101, 21, "#16343c", ink, 4);
			line("M-68 -21Q-66 -32 -51 -32", "#63838c", 4);
			for (let i = 0; i < 2; i++) {
				ctx.save();
				ctx.translate(72, -22 + 28 * i);
				ctx.rotate(c.lookX + i);
				oval(0, 0, 10, 10, cream, ink);
				line("M0 -7V7", ink, 3);
				ctx.restore();
			}
			for (let y = 28; y <= 52; y += 6) box(62, y, 20, 3, 1, ink);
			break;
		case "scout":
			line("M10 -50L29 -86", ink, 5);
			oval(29, -86, 10, 10, "#ff4738", ink);
			oval(26, -89, 3, 3, cream);
			box(-39, 54, 78, 27, 11, "#535466", ink, 4);
			for (let x = -25; x <= 25; x += 10) box(x - 2, 69, 4, 8, 2, ink);
			box(-98, -22, 196, 59, 14, "#ed7722", ink, 4);
			box(-85, -59, 170, 128, 39, gradient(-59, 69, "#fff39d", base, base, "#ea7922"), ink, 4);
			line("M-72 -36 Q-63 -52 -44 -52 H9", cream, 4);
			box(-74, -39, 148, 94, 31, gradient(-39, 55, "#304156", "#0b1228", "#19243b"), ink, 3);
			mirror(() => {
				box(47, 19, 16, 5, 2.5, "#ff805c");
				oval(68, -41, 2, 2, ink);
			});
			break;
		case "pumpkin":
			shape("M-14 -55Q-8 -77 -22 -90L-5 -97Q11 -84 12 -58Z", "#657342", ink, 4);
			shape("M3 -63Q12 -97 51 -88Q39 -57 3 -63", "#9db940", ink);
			mirror(() => {
				oval(44, 9, 52, 71, gradient(-60, 79, base, "#f5670b", "#a02b16"), "#561c28", 4);
				oval(24, 9, 46, 77, gradient(-69, 83, "#ffbf34", base, "#be3813"), "#cb4611", 3);
			});
			oval(0, 10, 40, 78, gradient(-68, 88, "#ffd252", base, "#e44a08"), "#df570b", 2);
			line("M-55 -44 Q-47 -55 -40 -56M-23 -43Q-16 -57 -9 -58", "#ffe28d", 5);
			break;
		case "bunny":
			mirror(() => {
				ctx.save();
				ctx.translate(37, -48);
				ctx.rotate(0.32 + pitch * 0.015);
				oval(0, -3, 21, 47, base, "#742f52", 4);
				oval(0, -6, 10, 32, "#fc88a6");
				ctx.restore();
			});
			shape(
				"M0 -48C56 -48 87 -9 88 33C89 80 44 90 0 90S-89 80 -88 33C-87 -9 -56 -48 0 -48Z",
				gradient(-47, 90, white, base, "#ffb1c8"),
				"#742f52",
				4,
			);
			mirror(() => {
				oval(56, 40, 15, 9, "#ff8baa");
				line("M52 38l-2 4M60 38l-2 4", "#ffdae0", 2);
			});
			shape("M-53 -40Q-84 -70 -86 -42T-53 -40Q-31 -68 -24 -47T-53 -40", "#ff466e", "#742f52");
			oval(-54, -43, 8, 8, "#ff7b84", "#742f52");
			break;
		case "shell":
		case "capsule": {
			const space = style === "capsule";
			const edge = space ? "#241e62" : "#67132d";
			const light = space ? "#75fdff" : "#ffb266";
			const dark = space ? "#4833a8" : "#ab1233";
			const shell = gradient(-60, 70, light, base, base, dark);
			mirror(() => {
				ctx.save();
				ctx.translate(73, 14);
				ctx.rotate(0.06 + c.amplitude * 0.12);
				shape(
					"M-18 16Q-29 -13 -15 -36Q-9 -43 -9 -30L0 -12Q13 -27 6 -47Q5 -55 14 -46Q25 -35 24 -10Q25 20 8 29L-24 41L-30 27Z",
					shell,
					edge,
					3,
				);
				line("M17 -25Q20 -12 16 -6", light, 4);
				ctx.restore();
				line("M34 49 Q64 56 65 71 M28 58Q48 70 47 79", edge, 6);
				line("M34 49 Q64 56 65 71 M28 58Q48 70 47 79", base, 3);
			});
			oval(0, 33, 46, 49, shell, edge);
			line("M-34 60 Q0 73 34 60 M-24 72Q0 80 24 72", dark, 3);
			if (space) {
				oval(0, -5, 68, 66, gradient(-70, 61, "#edfaff", base, dark), edge, 4);
				oval(0, -5, 59, 56, gradient(-60, 51, "#342582", "#120e42", "#14417a"), edge);
				line("M-44 -32 Q-34 -49 -14 -52", "#a3edff", 4);
				line("M37 23v12M31 29h12M-9 -39v6M-12 -36h6", white, 2);
			} else {
				shape("M-60 3C-62 -40 -42 -61 0 -61S62 -40 60 3Q60 54 0 55T-60 3", shell, edge, 4);
				line("M-13 -48Q0 -44 13 -48M-9 -39Q0 -36 9 -39", dark);
				mirror(() => {
					oval(42, 14, 8, 5, "#ff7950");
					oval(45, 12, 2, 2, cream);
				});
			}
			break;
		}
		case "pebble":
			oval(0, 74, 63, 16, "#224948");
			oval(0, 64, 70, 18, "#558479", "#234343");
			line("M0 -40Q-9 -68 7 -80", "#284943", 5);
			shape("M-3 -56Q-41 -48 -49 -84Q-4 -88 -3 -56", "#96c769", "#284943");
			shape("M-3 -59Q0 -96 42 -97Q38 -59 -3 -59", "#d0e682", "#284943");
			shape(
				"M-90 21C-87 -25 -51 -55 7 -55C63 -55 91 -10 90 23C89 74 -93 76 -90 21",
				gradient(-50, 62, cream, base, "#97b9a3"),
				"#224948",
				4,
			);
			line("M-59 -20Q-45 -37 -17 -42", white, 5);
			break;
		case "star": {
			const star =
				"M-14 -79Q-2 -105 13 -78L34 -44L79 -38Q103 -34 85 -13L56 19L63 63Q66 88 42 77L0 56L-39 78Q-64 92 -61 65L-55 20L-86 -10Q-105 -30 -78 -36L-35 -43Z";
			shape(star, white, white, 12);
			shape(star, gradient(-81, 83, "#fff789", base, base, "#ff8d47"), ink, 4);
			line("M-22 -48L-5 -77M-75 -25L-48 -29", white, 5);
			mirror(() => oval(43, 12, 10, 6, "#ff7355"));
			break;
		}
		case "sun":
			ctx.save();
			ctx.rotate(0.05 * c.lookX);
			for (let i = 0; i < 14; i++) {
				ctx.rotate(Math.PI / 7);
				oval(0, -73, 13, 23 + c.amplitude * 3, i % 2 ? "#ff873f" : "#ffab42", "#ba431f");
			}
			ctx.restore();
			oval(0, 0, 72, 72, gradient(-67, 73, "#fff7b5", base, "#ff993b"), "#bb4721", 4);
			mirror(() => {
				oval(46, 15, 14, 10, "#ff8258");
				oval(42, 13, 3, 2, "#ffbc77");
			});
			break;
		case "bear": {
			function clay(x: number, y: number, w: number, h: number, color: string) {
				const g = ctx.createRadialGradient(x - w * 0.3, y - h * 0.5, 0, x, y, w);
				g.addColorStop(0, "#ffbd8b");
				g.addColorStop(0.74, color);
				g.addColorStop(1, "#923e32");
				oval(x, y, w, h, g);
			}
			mirror(() => {
				clay(56, -52, 35, 34, base);
				oval(56, -52, 21, 21, "#97382d");
				oval(56, -48, 17, 16, "#ff9977");
			});
			clay(0, 9, 89, 78, base);
			oval(0, 35, 42, 33, gradient(5, 65, "#ffe8bb", "#ffbb89"));
			oval(0, 15, 10, 7, "#52222a");
			oval(-3, 13, 3, 1.5, "#ab6b5a");
			mirror(() => {
				oval(57, 21, 13, 8, "#ea6646");
				oval(55, 19, 2, 2, "#ffd7ab");
				oval(62, 22, 2, 2, "#ffd7ab");
			});
			break;
		}
		case "stationery":
			box(-69, -77, 148, 151, 8, "#203763", ink);
			shape("M-76 -88H37L71 -54V68H-76Z", base, ink, 4);
			shape("M37 -88V-54H71", "#92ceff", ink, 4);
			line("M-48 -61H8M-48 -49H-17", "#92afce", 5);
			shape("M-46 68L-27 46L0 61L26 46L48 68", "#bedefc", ink);
			shape("M-14 57H14L8 72L15 88L0 97L-15 88L-8 72Z", "#ff6351", ink);
			break;
		case "visor":
			shape(
				"M-87 -81L-32 -51H32L87 -81L80 -24L96 9L62 59L0 84L-62 59L-96 9L-80 -24Z",
				gradient(-78, 80, base, "#33196a", "#110c28"),
				"#fc54da",
				3,
			);
			shape("M-79 -31H79L67 20L34 32H-34L-67 20Z", "#100c29", "#63fbff", 2);
			mirror(() => {
				shape("M47 -49L79 -68L73 -43Z", "#ff47bc");
				line("M37 53L61 42M48 57L62 50", "#66faff", 3);
				line("M-3 -41L3 -48M8 -41L14 -48", white, 2);
			});
			break;
		case "console":
			box(-79, -90, 158, 186, 22, "#574054", ink, 4);
			box(-79, -95, 158, 181, 21, base, ink, 4);
			box(-68, -80, 136, 111, 13, "#453345", ink);
			box(-58, -70, 116, 88, 5, gradient(-70, 18, "#829354", "#d8ed80"), ink);
			box(-63, 53, 43, 13, 2, ink);
			box(-48, 38, 13, 43, 2, ink);
			oval(35, 64, 11, 11, "#f03665", ink);
			oval(58, 49, 11, 11, "#f03665", ink);
			line("M-9 73L10 68", "#706377", 6);
			break;
		case "terminal":
			box(-92, -76, 184, 152, 13, base, "#92ffc8", 3);
			line("M-92 -49H92", "#92ffc8", 2);
			for (let x = -77; x < -42; x += 13) oval(x, -62, 3, 3, "#92ffc8");
			line("M-76 47L-67 54L-76 61M-60 61H-45", "#92ffc8", 4);
			for (let y = -43; y < 69; y += 5) box(-88, y, 176, 1, 0, "#6affe219");
			break;
		case "beacon":
			oval(0, 0, 96, 96, ink);
			oval(0, 0, 88, 88, base);
			oval(0, 0, 74, 74, white, ink, 4);
			for (let i = 0; i < 12; i++) {
				ctx.rotate(Math.PI / 6);
				box(-3, -89, 6, 13, 1, ink);
			}
			shape("M-9 -59L0 -72L9 -59Z", ink);
			break;
	}
}

// Work in scene units so the stroke and the aperture scale together on resize.
export function drawExpressiveMouth(
	ctx: Context,
	style: "storybook" | "equalizer",
	c: CurrentState,
	x: number,
	y: number,
	unit: number,
	width: number,
	line: boolean,
	ink: string,
	round: boolean,
) {
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(unit, unit);
	ctx.rotate(c.mouthAsymmetry * 0.09);
	ctx.lineJoin = "round";
	const w = Math.min(0.44, (width / unit) * 0.94);
	const open = Math.max(0, Math.min(1, c.mouthOpen));
	ctx.lineCap = "round";
	ctx.strokeStyle = ink;
	if (style === "equalizer") {
		ctx.lineWidth = w * 0.14;
		for (let i = -4; i <= 4; i++) {
			const u = i / 4;
			const h =
				0.001 +
				open * (0.028 + 0.046 * Math.cos(i * 2 + c.amplitude * 7) ** 2) * (1 - 0.5 * Math.abs(u));
			const cy = -u * u * (0.018 + c.happiness * 0.05) + u * c.confusion * 0.02;
			ctx.beginPath();
			ctx.moveTo(u * w, cy - h);
			ctx.lineTo(u * w, cy + h);
			ctx.stroke();
		}
	} else {
		const narrow = round && !line;
		const r = w * (narrow ? 0.32 : 1 - 0.23 * c.amplitude);
		const lift = narrow
			? -0.084
			: Math.max(-0.13, Math.min(0.19, w * (0.35 + 0.88 * c.happiness - 0.22 * c.confusion))) -
				open * 0.15;
		const gap = line ? 0 : Math.min(0.24, 0.035 + 0.27 * open);
		const edge = -lift - gap * 0.35;
		const skew = c.confusion * w * 0.16;
		const top = edge + lift / 0.75;
		const side = r * (narrow ? 1 : 0.63);
		const mouth = new Path2D();
		mouth.moveTo(-r, edge);
		mouth.bezierCurveTo(-side, top + skew, side, top - skew, r, edge);
		ctx.lineWidth = Math.min(0.022, w * 0.085);
		if (!line) {
			mouth.bezierCurveTo(side, top + gap / 0.75 - skew, -side, top + gap / 0.75 + skew, -r, edge);
			mouth.closePath();
			ctx.save();
			ctx.clip(mouth);
			const g = ctx.createLinearGradient(0, -gap * 0.35, 0, gap * 0.65);
			g.addColorStop(0, "#240e25");
			g.addColorStop(1, "#84223d");
			ctx.fillStyle = g;
			ctx.fill(mouth);
			ctx.fillStyle = "#ff6983";
			ctx.beginPath();
			ctx.ellipse(-r * 0.08, gap * 0.64, r * 0.67, gap * 0.34, 0, 0, Math.PI * 2);
			ctx.fill();
			if (!narrow && gap > 0.065) {
				ctx.fillStyle = "#fffaea";
				ctx.translate(0, Math.min(0.04, gap * 0.25));
				const teeth = new Path2D();
				teeth.moveTo(-r, edge);
				teeth.bezierCurveTo(-side, top + skew, side, top - skew, r, edge);
				teeth.lineTo(r, -1);
				teeth.lineTo(-r, -1);
				ctx.fill(teeth);
			}
			ctx.restore();
		}
		ctx.stroke(mouth);
		if (!narrow && lift > 0.03) {
			for (const sign of [-1, 1]) {
				ctx.beginPath();
				ctx.moveTo(sign * (r - 0.014), edge - 0.012);
				ctx.quadraticCurveTo(sign * r, edge - 0.011, sign * (r + 0.012), edge + 0.013);
				ctx.stroke();
			}
		}
	}
	ctx.restore();
}
