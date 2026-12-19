import type { CompiledArt, CompiledGroup, CompiledNumber, CompiledShape } from "../character-art.js";
import type { CurrentState } from "../types.js";

// Keep lazy canvas caches on the compiled layers, but out of the Worker validation graph.
type Shape = CompiledShape & { path?: Path2D; gradient?: CanvasGradient };
type Layer = Shape | (CompiledGroup & { clipPath?: Path2D });
type Art = CompiledArt & { context?: CanvasRenderingContext2D; base?: string };

function read(number: CompiledNumber, current: CurrentState, index: number): number {
	if (typeof number === "number") return number;
	let result = number.value + number.index * index;
	for (const [signal, factor] of number.terms) result += current[signal] * factor;
	return result;
}

function clearGradients(layers: Layer[]): void {
	for (const layer of layers) {
		if (layer.type === "group") clearGradients(layer.layers);
		else layer.gradient = undefined;
	}
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, base: string, current: CurrentState, index: number): void {
	if (shape.type === "ellipse") {
		const [x, y] = shape.at;
		const [w, h] = shape.radius;
		ctx.beginPath();
		// Canvas throws on a negative radius; a signal overshooting its range must not.
		ctx.ellipse(
			read(x, current, index),
			read(y, current, index),
			Math.max(0, read(w, current, index)),
			Math.max(0, read(h, current, index)),
			read(shape.angle, current, index),
			0,
			Math.PI * 2,
		);
	} else if (!shape.path) {
		if (shape.type === "path") shape.path = new Path2D(shape.d);
		else {
			shape.path = new Path2D();
			shape.path.roundRect(shape.at[0] as number, shape.at[1] as number, shape.size[0], shape.size[1], shape.corner);
		}
	}
	const { path, stroke, flash } = shape;
	const fill = flash && current.pulse > flash.above ? flash.color : shape.fill;
	if (fill !== undefined) {
		if (typeof fill === "string") ctx.fillStyle = fill === "base" ? base : fill;
		else {
			if (!shape.gradient) {
				shape.gradient =
					"center" in fill
						? ctx.createRadialGradient(...fill.focus, 0, ...fill.center, fill.radius)
						: ctx.createLinearGradient(0, fill.from, 0, fill.to);
				for (const [i, stop] of fill.colors.entries()) {
					shape.gradient.addColorStop(fill.stops?.[i] ?? i / (fill.colors.length - 1), stop === "base" ? base : stop);
				}
			}
			ctx.fillStyle = shape.gradient;
		}
		if (path) ctx.fill(path);
		else ctx.fill();
	}
	if (stroke !== undefined) {
		ctx.strokeStyle = stroke === "base" ? base : stroke;
		ctx.lineWidth = shape.width;
		if (path) ctx.stroke(path);
		else ctx.stroke();
	}
}

function drawLayers(ctx: CanvasRenderingContext2D, layers: Layer[], base: string, current: CurrentState, index: number): void {
	for (const layer of layers) {
		if (layer.type !== "group") {
			drawShape(ctx, layer, base, current, index);
			continue;
		}
		for (let side = 0; side < (layer.mirror ? 2 : 1); side++) {
			for (let i = 0; i < layer.repeat; i++) {
				const at = layer.repeat > 1 ? i : index;
				ctx.save();
				if (side) ctx.scale(-1, 1);
				if (layer.move) ctx.translate(read(layer.move[0], current, at), read(layer.move[1], current, at));
				if (layer.rotate !== undefined) ctx.rotate(read(layer.rotate, current, at));
				if (layer.scale) ctx.scale(read(layer.scale[0], current, at), read(layer.scale[1], current, at));
				if (layer.clip) {
					layer.clipPath ??= new Path2D(layer.clip);
					ctx.clip(layer.clipPath);
				}
				drawLayers(ctx, layer.layers, base, current, at);
				ctx.restore();
			}
		}
	}
}

/** Draw compiled art. The caller has already moved and scaled the context into head space. */
export function drawArt(ctx: CanvasRenderingContext2D, art: Art, base: string, current: CurrentState): void {
	if (art.context !== ctx || art.base !== base) {
		clearGradients(art.layers);
		art.context = ctx;
		art.base = base;
	}
	ctx.lineCap = ctx.lineJoin = "round";
	drawLayers(ctx, art.layers, base, current, 0);
}
