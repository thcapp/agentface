import { createTrace, type Trace } from "../trace.js";
import { blendGeometry, frameBox, phase, sameFace, type AnimatedStyle } from "../transition.js";
import type { AccessoryPhysicsState, CurrentState, FaceDefinition, FaceGeometry, StyleVariant } from "../types.js";
import type { ColorState } from "./color.js";

export interface Change {
	start: number;
	ms: number;
	style: AnimatedStyle;
	geom: FaceGeometry;
	color: ColorState;
	destination: ColorState;
	layer: CanvasRenderingContext2D;
	outgoingPhysics?: ReadonlyMap<string, AccessoryPhysicsState>;
	frozen: boolean;
	trace?: Trace;
}

export function freezeChange(change: Change, canvas: HTMLCanvasElement): void {
	change.trace = undefined;
	change.outgoingPhysics = undefined;
	// Reset the transform before copying the last displayed frame in backing pixels.
	change.layer.canvas.width = canvas.width;
	change.layer.canvas.height = canvas.height;
	change.layer.drawImage(canvas, 0, 0);
	change.frozen = true;
	change.style = "fade";
}

interface Swap {
	canvas: HTMLCanvasElement;
	width: number;
	height: number;
	style: StyleVariant;
	current: CurrentState;
	color: ColorState;
	from: FaceGeometry;
	to: FaceGeometry;
	source?: FaceDefinition;
	candidate: FaceDefinition;
	destination: [number, number, number];
	physics: ReadonlyMap<string, AccessoryPhysicsState>;
	active?: Change;
}

export function beginChange(swap: Swap, duration: { style: AnimatedStyle; ms: number }): Change | undefined {
	const { canvas, active, from, to, source } = swap;
	const doc = canvas.ownerDocument;
	if (!doc || !canvas.width || !canvas.height) return;
	const layer = active?.layer ?? doc.createElement("canvas").getContext("2d");
	if (!layer) return;
	const [r, g, b] = swap.destination;
	const change: Change = {
		...duration, start: performance.now(), geom: from, color: { ...swap.color }, layer, frozen: false,
		destination: { r, g, b },
	};
	if (active) {
		if (change.style === "trace" && active.trace && source && sameFace(active.trace.source, swap.candidate)) {
			// Run the same path in reverse, retaining even the order of the arithmetic.
			// Swapping the endpoints can shift an antialiased edge by a pixel on WebKit.
			const trace = active.trace;
			const end = trace.end === 1 ? 0 : 1;
			change.ms = Math.max(1, duration.ms * Math.abs(end - trace.position));
			change.trace = { ...trace, source, start: trace.position, end };
		} else {
			// Never build a chain of interrupted scenes or hold a still mouth over a live one.
			freezeChange(change, canvas);
			change.ms = Math.min(change.ms, 160);
			return change;
		}
	} else if (change.style === "trace") {
		if (source) change.trace = createTrace(doc, source, from, to, swap.current, swap.width, swap.height,
			swap.style, swap.color, swap.destination);
		if (!change.trace) change.style = "blend";
	}
	// The incoming solver starts fresh, even if both packs reuse an antenna ID.
	if (swap.physics.size) change.outgoingPhysics = new Map(swap.physics);
	return change;
}

/** Add weighted premultiplied pixels. Ordinary source-over leaves ghosts on an OBS overlay. */
function composite(ctx: CanvasRenderingContext2D, source: HTMLCanvasElement, mix: number, transparent: boolean) {
	const { width, height } = ctx.canvas;
	if (!width || !height || !source.width || !source.height) return;
	ctx.save();
	ctx.resetTransform();
	ctx.globalAlpha = 1 - mix;
	ctx.globalCompositeOperation = "destination-out";
	ctx.fillStyle = "#000";
	ctx.fillRect(0, 0, width, height);
	ctx.globalCompositeOperation = "lighter";
	if (source.width === width && source.height === height) {
		ctx.drawImage(source, 0, 0);
	} else {
		const { x, y, w, h } = frameBox(source, width, height);
		ctx.drawImage(source, x, y, w, h);
		if (!transparent) {
			// Extend only the backdrop into extra space after a mid-fade rotation.
			if (x > 0) ctx.drawImage(source, 0, 0, 1, source.height, 0, y, x, h);
			if (y > 0) ctx.drawImage(source, 0, 0, source.width, 1, x, 0, w, y);
			if (x + w < width) ctx.drawImage(source, source.width - 1, 0, 1, source.height, x + w, y, width - x - w, h);
			if (y + h < height) ctx.drawImage(source, 0, source.height - 1, source.width, 1, x, y + h, w, height - y - h);
		}
	}
	ctx.restore();
}

export function paintBlend(
	ctx: CanvasRenderingContext2D, change: Change, next: FaceGeometry, progress: number,
	width: number, height: number, dpr: number, style: StyleVariant,
	draw: (dest: CanvasRenderingContext2D, geom: FaceGeometry, incoming: boolean, squash: number) => void,
) {
	const { layer, geom, frozen } = change;
	const { t, mix, squash } = phase(progress, change.style, change.ms, geom.bodyEnabled || next.bodyEnabled);
	const { from, to } = change.style === "blend"
		? blendGeometry(geom, next, width, height, t)
		: { from: geom, to: next };
	if (!frozen && mix === 0) return draw(ctx, from, false, squash);
	if (!frozen && mix < 1) {
		if (layer.canvas.width !== ctx.canvas.width || layer.canvas.height !== ctx.canvas.height) {
			layer.canvas.width = ctx.canvas.width;
			layer.canvas.height = ctx.canvas.height;
		}
		layer.setTransform(dpr, 0, 0, dpr, 0, 0);
		draw(layer, from, false, squash);
	}
	draw(ctx, to, true, squash);
	if (mix < 1) composite(ctx, layer.canvas, mix, style === "minimal");
}
