import { DISCONNECTED_SHADE, shiftHexColor, type ColorState } from "./draw/color.js";
import { drawHeadLayer } from "./draw/head.js";
import { drawMouth } from "./draw/mouth.js";
import { computeSceneFrame, type SceneFrame } from "./draw/scene.js";
import { hexToRGB, rgbToHex } from "./math.js";
import type { CurrentState, FaceDefinition, FaceGeometry, FaceState, StyleVariant, TargetState } from "./types.js";

const SIZE = 192;
const RAYS = 192;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function band(p: number, a: number, b: number) {
	const t = Math.max(0, Math.min(1, (p - a) / (b - a)));
	return t * t * (3 - 2 * t);
}

// Sample in local head units, not backing pixels: density and scene fit can
// change during a swap without invalidating either contour.
function sample(ctx: CanvasRenderingContext2D, geom: FaceGeometry, state: CurrentState) {
	const mid = SIZE / 2;
	const unit = SIZE * .8 / Math.max(.01, geom.headW, geom.headH);
	ctx.clearRect(0, 0, SIZE, SIZE);
	// Use the actual head path (including fitted heights, ears and stroke). Center
	// the sampler on the head, not the origin of its enclosing scene.
	drawHeadLayer(state, ctx, unit, mid, mid - geom.headY * unit, 0, geom, geom.headFillColor ?? geom.featureColor);
	const pixels = ctx.getImageData(0, 0, SIZE, SIZE).data;
	if (pixels[(mid * SIZE + mid) * 4 + 3] < 120) return;
	const points = new Float32Array(RAYS * 2);
	const radii = new Float32Array(RAYS);
	for (let i = 0; i < RAYS; i++) {
		const angle = i * 2 * Math.PI / RAYS;
		const x = Math.cos(angle);
		const y = Math.sin(angle);
		points[2 * i] = x;
		points[2 * i + 1] = y;
		const edge = Math.floor((mid - 1) / Math.max(Math.abs(x), Math.abs(y)));
		for (let r = edge; r > 0; r -= 0.5) {
			const at = Math.floor(mid + y * r) * SIZE + Math.floor(mid + x * r);
			if (pixels[at * 4 + 3] <= 120) continue;
			if (r >= edge - 1) return;
			radii[i] = r / unit;
			break;
		}
		if (radii[i] < 0.06) return;
	}
	// Four circular 1:2:1 passes soften the individual pixel steps.
	for (let k = 0; k < 4; k++) {
		const first = radii[0];
		let prev = radii[RAYS - 1];
		for (let i = 0; i < RAYS; i++) {
			const r = radii[i];
			radii[i] = (prev + 2 * r + (radii[i + 1] ?? first)) / 4;
			prev = r;
		}
	}
	for (let i = 0; i < points.length; i++) points[i] *= radii[i >> 1];
	return points;
}

interface Side {
	points: Float32Array;
	fill: number[];
	headY: number;
	scene: SceneFrame;
}

export interface Trace {
	from: Side;
	to: Side;
	source: FaceDefinition;
	start: number;
	position: number;
	end: 0 | 1;
	mouth: FaceGeometry;
}

export function createTrace(doc: Document, source: FaceDefinition, a: FaceGeometry, b: FaceGeometry,
	state: CurrentState, w: number, h: number, style: StyleVariant, current: ColorState, destination: number[]): Trace | undefined {
	if (style === "gradient" || Math.min(w, h) < 24 || a.headShape === "fullscreen" || b.headShape === "fullscreen" ||
		a.bodyEnabled || b.bodyEnabled) return;
	try {
		const canvas = doc.createElement("canvas");
		canvas.width = canvas.height = SIZE;
		const ctx = canvas.getContext("2d", { willReadFrequently: true });
		if (!ctx) return;
		const left = sample(ctx, a, state);
		if (!left) return;
		const right = sample(ctx, b, state);
		if (!right) return;
		const x = hexToRGB(a.headFillColor ?? shiftHexColor(current.r, current.g, current.b, 16));
		const y = hexToRGB(b.headFillColor ?? shiftHexColor(destination[0], destination[1], destination[2], 16));
		const luma = (x[0] + y[0]) * .2126 + (x[1] + y[1]) * .7152 + (x[2] + y[2]) * .0722;
		const ink = luma < 226 ? "#fff7e4" : "#251f35";
		return {
			source, start: 0, position: 0, end: 1,
			from: { points: left, fill: x, headY: a.headY, scene: computeSceneFrame(w, h, a) },
			to: { points: right, fill: y, headY: b.headY, scene: computeSceneFrame(w, h, b) },
			mouth: { ...a, mouthStyle: "curve", mouthRenderer: "fill", mouthRendererByState: {}, mouthRendererByEmotion: {},
				mouthFillColor: ink, mouthStrokeColor: ink, featureColor: ink },
		};
	} catch {
		// Canvas privacy settings can reject readback. Preserve the existing blend.
		return;
	}
}

function contour(ctx: CanvasRenderingContext2D, a: Side, b: Side, t: number, pad: number) {
	const cx = mix(a.scene.cx, b.scene.cx, t);
	const cy = mix(a.scene.cy + a.scene.unit * a.headY, b.scene.cy + b.scene.unit * b.headY, t);
	const u = a.scene.unit * (1 - t);
	const v = b.scene.unit * t;
	ctx.beginPath();
	for (let i = 0; i < RAYS * 2; i += 2) {
		const x = a.points[i] * u + b.points[i] * v;
		const y = a.points[i + 1] * u + b.points[i + 1] * v;
		const k = pad ? 1 + pad / Math.max(1, Math.sqrt(x * x + y * y)) : 1;
		ctx.lineTo(cx + x * k, cy + y * k);
	}
	ctx.closePath();
}

function features(ctx: CanvasRenderingContext2D, trace: Trace, a: FaceGeometry, b: FaceGeometry,
	t: number, d: number, c: CurrentState, target: TargetState, active: FaceState) {
	const l = trace.from.scene;
	const r = trace.to.scene;
	const x = mix(l.cx, r.cx, t);
	const y = mix(l.featureY + l.featureUnit * a.eyeY, r.featureY + r.featureUnit * b.eyeY, t);
	const spacing = mix(l.featureUnit * a.eyeSpacing, r.featureUnit * b.eyeSpacing, t);
	const span = Math.min(d * .047, mix(l.featureUnit * a.eyeW, r.featureUnit * b.eyeW, t));
	const bend = .68 - 1.45 * c.squint - .72 * Math.max(0, c.happiness);
	ctx.strokeStyle = trace.mouth.featureColor;
	ctx.lineCap = "round";
	ctx.lineWidth = d * .017;
	for (let sign = -1; sign <= 1; sign += 2) {
		const eye = x + sign * spacing;
		const brow = sign < 0 ? c.browLeft : c.browRight;
		const slope = sign < 0 ? c.eyeSlopeL : c.eyeSlopeR;
		const dy = -sign * slope * span * 1.18;
		const base = y - d * .018 * brow;
		ctx.beginPath();
		ctx.moveTo(eye - span, base - dy);
		ctx.quadraticCurveTo(eye, base + span * bend, eye + span, base + dy);
		ctx.stroke();
		const lift = band(Math.max(Math.abs(brow), Math.abs(slope)), .061, .28);
		if (lift > 0) {
			ctx.save();
			ctx.globalAlpha *= .81 * lift;
			ctx.lineWidth *= .63;
			const top = base - d * (.034 + .025 * Math.max(0, brow));
			ctx.beginPath();
			ctx.moveTo(eye - span * .76, top - dy);
			ctx.quadraticCurveTo(eye, top - span * Math.max(.05, brow * 1.16), eye + span * .76, top + dy);
			ctx.stroke();
			ctx.restore();
		}
	}
	const unit = mix(l.featureUnit, r.featureUnit, t);
	trace.mouth.mouthW = Math.min(.086 * d, .72 * mix(l.featureUnit * a.mouthW, r.featureUnit * b.mouthW, t)) / unit;
	const lip = mix(l.featureY + l.featureUnit * a.mouthY, r.featureY + r.featureUnit * b.mouthY, t);
	drawMouth(ctx, c, trace.mouth, target, active, unit * .77, x, lip);
}

export function paintTrace(ctx: CanvasRenderingContext2D, w: number, h: number, trace: Trace, a: FaceGeometry, b: FaceGeometry,
	state: CurrentState, target: TargetState, active: FaceState, style: StyleVariant, base: ColorState, disconnected: boolean,
	drawArt: (incoming: boolean, shut: number, featureAlpha: number) => void) {
	const { position: p, from, to } = trace;
	const forward = trace.end === 1;
	const edge = Math.min(p, 1 - p);
	const d = Math.min(w, h);
	const pos = band(p, .09, .91);
	const cover = band(edge, .05, .485);
	const shut = band(edge, .018, .245);
	const takeover = band(edge, .179, .245);
	ctx.clearRect(0, 0, w, h);
	ctx.save();
	ctx.translate(w / 2, h / 2);
	ctx.scale(1 + .018 * shut, 1 - .115 * shut);
	ctx.translate(-w / 2, -h / 2);
	// Only one live drawing is ever present. At the crossing neither is
	// painted; the shared contour and expression own the whole frame.
	if (cover < 1) {
		ctx.save();
		if (edge > .044) {
			contour(ctx, from, to, pos, d * mix(.065, -.008, band(edge, .044, .363)));
			ctx.clip();
		}
		drawArt((p > .5) === forward, shut, 1 - takeover);
		ctx.restore();
	}
	if (cover > 0) {
		const t = band(p, 0, 1);
		const red = mix(mix(from.fill[0], to.fill[0], t), 246, .06);
		const green = mix(mix(from.fill[1], to.fill[1], t), 216, .06);
		const blue = mix(mix(from.fill[2], to.fill[2], t), 213, .06);
		const fill = ctx.createLinearGradient(0, h / 2 - d * .24, 0, h / 2 + d * .24);
		fill.addColorStop(0, rgbToHex(mix(red, 255, .38), mix(green, 255, .38), mix(blue, 245, .38)));
		fill.addColorStop(.5, rgbToHex(red, green, blue));
		fill.addColorStop(1, rgbToHex(mix(red, 117, .23), mix(green, 31, .23), mix(blue, 81, .23)));
		ctx.fillStyle = fill;
		ctx.globalCompositeOperation = "source-atop";
		ctx.globalAlpha = cover;
		ctx.fillRect(-w, -h, 3 * w, 3 * h);
		contour(ctx, from, to, pos, 0);
		ctx.globalCompositeOperation = "destination-over";
		ctx.globalAlpha = band(edge, .055, .30);
		ctx.fill();
		ctx.globalCompositeOperation = "source-over";
		ctx.globalAlpha = band(edge, .125, .32);
		ctx.lineJoin = "round";
		ctx.strokeStyle = "#2c1d36";
		ctx.lineWidth = d * .017;
		ctx.stroke();
		if (takeover > 0) {
			ctx.globalAlpha = takeover;
			ctx.clip();
			features(ctx, trace, forward ? a : b, forward ? b : a, band(p, .245, .755), d, state, target, active);
		}
	}
	ctx.restore();
	if (style === "classic") {
		ctx.save();
		ctx.globalCompositeOperation = "destination-over";
		// With destination-over the tint goes behind the face before we fill the background.
		if (disconnected) {
			ctx.fillStyle = DISCONNECTED_SHADE;
			ctx.fillRect(0, 0, w, h);
		}
		ctx.fillStyle = shiftHexColor(base.r, base.g, base.b, -28);
		ctx.fillRect(0, 0, w, h);
		ctx.restore();
	}
}
