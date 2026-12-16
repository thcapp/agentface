/**
 * Character artwork as data.
 *
 * A pack can describe its own head in `geometry.head.artwork` instead of naming a
 * drawing compiled into the renderer. Art is a list of shapes and groups in head
 * space: -100..100 on both axes, scaled to the pack's head width and height.
 *
 * Packs can be submitted by strangers, so parsing is strict and bounded, and motion
 * is a linear sum of named signals rather than any kind of expression.
 */

import type { CurrentState } from "./types.js";

/** Motion inputs and the range each is designed for. +y is down, so lookY 1 looks down. */
const SIGNAL_RANGE = {
	lookX: [-1, 1],
	lookY: [-1, 1],
	breathe: [0, 1],
	amplitude: [0, 1],
	browLeft: [-2, 2],
	browRight: [-2, 2],
} as const;
type ArtSignal = keyof typeof SIGNAL_RANGE;
export const ART_SIGNALS = Object.keys(SIGNAL_RANGE) as ArtSignal[];

/**
 * A constant, or `value` plus each signal times its factor. `index` is multiplied by the
 * copy number, from 0, of the nearest enclosing group that repeats (0 if none does).
 * Angles are in radians, clockwise.
 */
export type ArtNumber = number | ({ value?: number; index?: number } & Partial<Record<ArtSignal, number>>);
export type ArtPair = [ArtNumber, ArtNumber];
/**
 * `"base"` is the pack's head fill. A linear gradient runs vertically from y = `from` to
 * y = `to`; a radial one spreads from the `focus` point to the circle. Colours are spaced
 * evenly unless `stops` gives their positions from 0 to 1.
 */
export type ArtPaint =
	| string
	| { from: number; to: number; colors: string[]; stops?: number[] }
	| { center: [number, number]; focus: [number, number]; radius: number; colors: string[]; stops?: number[] };

interface ArtShape {
	fill?: ArtPaint;
	stroke?: string;
	width?: number;
	/** Replace the fill while the thinking/working pulse (0 to 1) is above a level. */
	flash?: { color: string; above: number };
}
export type ArtLayer =
	| (ArtShape & { type: "path"; d: string })
	| (ArtShape & { type: "ellipse"; at: ArtPair; radius: ArtPair; angle?: ArtNumber })
	| (ArtShape & { type: "rect"; at: [number, number]; size: [number, number]; corner?: number })
	| {
			type: "group";
			/**
			 * Draw everything again, flipped left to right. Order is always mirror, repeat,
			 * move, rotate, scale, so a move is not scaled; nest groups for another order.
			 */
			mirror?: boolean;
			repeat?: number;
			move?: ArtPair;
			rotate?: ArtNumber;
			scale?: ArtPair;
			/** SVG path, in the group's own space, that its layers cannot paint outside. */
			clip?: string;
			layers: ArtLayer[];
	  };

export interface CharacterArt {
	/** Where hats and neckwear attach, in head space. */
	mounts: { top: number; bottom: number };
	/** The face sits on a dark screen, so eyewear needs a light frame. */
	screen?: boolean;
	layers: ArtLayer[];
}

const LIMITS = { depth: 6, layers: 200, draws: 400, repeat: 32, path: 2000, coordinate: 1000, colors: 6, width: 100 };
const HEX = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const PATH_ARGUMENTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const PATH_NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

type CompiledNumber = number | { value: number; index: number; terms: [ArtSignal, number][] };
type CompiledPair = [CompiledNumber, CompiledNumber];
interface CompiledShape {
	type: "path" | "ellipse" | "rect";
	fill?: ArtPaint;
	stroke?: string;
	flash?: { color: string; above: number };
	width: number;
	d: string;
	at: CompiledPair;
	radius: CompiledPair;
	angle: CompiledNumber;
	size: [number, number];
	corner: number;
	path?: Path2D;
	gradient?: CanvasGradient;
}
interface CompiledGroup {
	type: "group";
	mirror: boolean;
	repeat: number;
	move?: CompiledPair;
	rotate?: CompiledNumber;
	scale?: CompiledPair;
	clip?: string;
	clipPath?: Path2D;
	layers: CompiledLayer[];
}
type CompiledLayer = CompiledShape | CompiledGroup;

/** Parsed art, plus canvas objects cached for the one context and base colour in use. */
export interface CompiledArt {
	mounts: [number, number];
	screen: boolean;
	layers: CompiledLayer[];
	context?: CanvasRenderingContext2D;
	base?: string;
}

function fail(where: string, problem: string): never {
	throw new Error(`[openface] geometry.head.artwork${where} ${problem}.`);
}

function record(value: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) fail(where, "must be an object");
	for (const key of Object.keys(value)) if (!keys.includes(key)) fail(where, `has an unknown field "${key}"`);
	return value as Record<string, unknown>;
}

function finite(value: unknown, where: string, min = -LIMITS.coordinate, max = LIMITS.coordinate): number {
	if (typeof value !== "number" || !(value >= min && value <= max)) fail(where, `must be a number from ${min} to ${max}`);
	return value;
}

function animated(value: unknown, where: string): CompiledNumber {
	if (typeof value === "number") return finite(value, where);
	const source = record(value, where, ["value", "index", ...ART_SIGNALS]);
	const terms: [ArtSignal, number][] = [];
	for (const signal of ART_SIGNALS) {
		if (source[signal] !== undefined) terms.push([signal, finite(source[signal], `${where}.${signal}`)]);
	}
	return {
		value: source.value === undefined ? 0 : finite(source.value, `${where}.value`),
		index: source.index === undefined ? 0 : finite(source.index, `${where}.index`),
		terms,
	};
}

/** Lowest value a number can reach while every signal stays in its documented range. */
function lowest(number: CompiledNumber, repeat: number): number {
	if (typeof number === "number") return number;
	let result = number.value + Math.min(0, number.index * (repeat - 1));
	for (const [signal, factor] of number.terms) {
		const [min, max] = SIGNAL_RANGE[signal];
		result += Math.min(factor * min, factor * max);
	}
	return result;
}

/** Canvas silently stops at the first bad path command, so check the whole string here. */
function pathData(value: unknown, where: string): string {
	if (typeof value !== "string" || value.length > LIMITS.path) {
		fail(where, `must be SVG path data of at most ${LIMITS.path} characters`);
	}
	const commands = value.trim().split(/(?=[MLHVCSQTAZ])/i);
	if (!/^m/i.test(commands[0])) fail(where, "must start with a move command");
	for (const command of commands) {
		const name = command[0].toUpperCase();
		const numbers = command.slice(1).match(PATH_NUMBER) ?? [];
		const needed = PATH_ARGUMENTS[name];
		const complete = needed ? numbers.length > 0 && numbers.length % needed === 0 : numbers.length === 0;
		const separated = /^\s*(?:n(?:\s*,?\s*n)*\s*)?$/.test(command.slice(1).replace(PATH_NUMBER, "n"));
		if (!complete || !separated || /n/i.test(command)) {
			fail(where, `has a malformed command "${command.slice(0, 40)}"`);
		}
		for (const [i, number] of numbers.entries()) {
			finite(Number(number), where);
			if (name === "A" && (i % 7 === 3 || i % 7 === 4) && number !== "0" && number !== "1") {
				fail(where, "has an arc flag that is not a separate 0 or 1");
			}
		}
	}
	return value;
}

function pair<T>(value: unknown, where: string, read: (item: unknown, where: string) => T): [T, T] {
	if (!Array.isArray(value) || value.length !== 2) fail(where, "must be a pair of numbers");
	return [read(value[0], `${where}[0]`), read(value[1], `${where}[1]`)];
}

function color(value: unknown, where: string): string {
	if (value !== "base" && (typeof value !== "string" || !HEX.test(value))) fail(where, 'must be "base" or a hex colour');
	return value as string;
}

function paint(value: unknown, where: string): ArtPaint {
	if (typeof value !== "object" || value === null) return color(value, where);
	const radial = "center" in value;
	const source = record(value, where, [...(radial ? ["center", "focus", "radius"] : ["from", "to"]), "colors", "stops"]);
	const { colors, stops } = source;
	if (!Array.isArray(colors) || colors.length < 2 || colors.length > LIMITS.colors) {
		fail(`${where}.colors`, `must list 2 to ${LIMITS.colors} colours`);
	}
	const ramp: { colors: string[]; stops?: number[] } = {
		colors: colors.map((item, i) => color(item, `${where}.colors[${i}]`)),
	};
	if (stops !== undefined) {
		if (!Array.isArray(stops) || stops.length !== colors.length) fail(`${where}.stops`, "must have one entry per colour");
		ramp.stops = stops.map((item, i) => finite(item, `${where}.stops[${i}]`, i ? stops[i - 1] : 0, 1));
	}
	if (!radial) return { from: finite(source.from, `${where}.from`), to: finite(source.to, `${where}.to`), ...ramp };
	return {
		center: pair(source.center, `${where}.center`, finite),
		focus: pair(source.focus, `${where}.focus`, finite),
		radius: finite(source.radius, `${where}.radius`, 0.1),
		...ramp,
	};
}

const SHAPE_KEYS = ["type", "fill", "stroke", "width", "flash"];

/** Validate untrusted art and prepare it for drawing. Throws with the path of the first problem. */
export function compileArt(input: unknown): CompiledArt {
	const source = record(input, "", ["mounts", "screen", "layers"]);
	const mounts = record(source.mounts, ".mounts", ["top", "bottom"]);
	if (source.screen !== undefined && typeof source.screen !== "boolean") fail(".screen", "must be true or false");
	let layerCount = 0;
	let drawCount = 0;

	// Groups cost work even when they paint little, so each copy counts as one draw.
	function spend(draws: number): void {
		drawCount += draws;
		if (drawCount > LIMITS.draws) fail(".layers", `needs more than ${LIMITS.draws} drawing steps per frame`);
	}

	// `copies` is how often this list is drawn, so nested repeats cannot hide their real cost.
	function compileLayers(value: unknown, where: string, depth: number, copies: number, indexes: number): CompiledLayer[] {
		if (!Array.isArray(value) || !value.length) fail(where, "must be a non-empty list");
		if (depth > LIMITS.depth) fail(where, `is nested more than ${LIMITS.depth} deep`);
		return value.map((item, i) => compileLayer(item, `${where}[${i}]`, depth, copies, indexes));
	}

	function compileLayer(value: unknown, where: string, depth: number, copies: number, indexes: number): CompiledLayer {
		if (++layerCount > LIMITS.layers) fail(".layers", `has more than ${LIMITS.layers} layers`);
		const type = (value as { type?: unknown } | null)?.type;
		if (type === "group") {
			const s = record(value, where, ["type", "mirror", "repeat", "move", "rotate", "scale", "clip", "layers"]);
			if (s.mirror !== undefined && typeof s.mirror !== "boolean") fail(`${where}.mirror`, "must be true or false");
			const mirror = s.mirror === true;
			const repeat = s.repeat === undefined ? 1 : finite(s.repeat, `${where}.repeat`, 1, LIMITS.repeat);
			if (!Number.isInteger(repeat)) fail(`${where}.repeat`, "must be a whole number");
			const total = copies * repeat * (mirror ? 2 : 1);
			spend(total);
			return {
				type,
				mirror,
				repeat,
				move: s.move === undefined ? undefined : pair(s.move, `${where}.move`, animated),
				rotate: s.rotate === undefined ? undefined : animated(s.rotate, `${where}.rotate`),
				scale: s.scale === undefined ? undefined : pair(s.scale, `${where}.scale`, animated),
				clip: s.clip === undefined ? undefined : pathData(s.clip, `${where}.clip`),
				layers: compileLayers(s.layers, `${where}.layers`, depth + 1, total, repeat > 1 ? repeat : indexes),
			};
		}
		if (type !== "path" && type !== "ellipse" && type !== "rect") {
			fail(`${where}.type`, "must be path, ellipse, rect or group");
		}
		const own = { path: ["d"], ellipse: ["at", "radius", "angle"], rect: ["at", "size", "corner"] }[type];
		const s = record(value, where, [...SHAPE_KEYS, ...own]);
		if (s.fill === undefined && s.stroke === undefined) fail(where, "needs a fill or a stroke");
		let flash: CompiledShape["flash"];
		if (s.flash !== undefined) {
			const f = record(s.flash, `${where}.flash`, ["color", "above"]);
			flash = { color: color(f.color, `${where}.flash.color`), above: finite(f.above, `${where}.flash.above`, 0, 1) };
			if (s.fill === undefined) fail(`${where}.flash`, "needs a fill to replace");
		}
		spend(copies * (Number(s.fill !== undefined) + Number(s.stroke !== undefined)));
		const shape: CompiledShape = {
			type,
			fill: s.fill === undefined ? undefined : paint(s.fill, `${where}.fill`),
			stroke: s.stroke === undefined ? undefined : color(s.stroke, `${where}.stroke`),
			flash,
			width: s.width === undefined ? 3 : finite(s.width, `${where}.width`, 0.1, LIMITS.width),
			d: "",
			at: [0, 0],
			radius: [0, 0],
			angle: 0,
			size: [0, 0],
			corner: 0,
		};
		if (type === "path") {
			shape.d = pathData(s.d, `${where}.d`);
		} else if (type === "ellipse") {
			shape.at = pair(s.at, `${where}.at`, animated);
			shape.radius = pair(s.radius, `${where}.radius`, (item, at) => {
				const radius = animated(item, at);
				if (lowest(radius, indexes) < 0) fail(at, "can become negative when the face moves");
				return radius;
			});
			if (s.angle !== undefined) shape.angle = animated(s.angle, `${where}.angle`);
		} else {
			shape.at = pair(s.at, `${where}.at`, finite);
			shape.size = pair(s.size, `${where}.size`, (n, at) => finite(n, at, 0));
			if (s.corner !== undefined) shape.corner = finite(s.corner, `${where}.corner`, 0);
		}
		return shape;
	}

	return {
		mounts: [finite(mounts.top, ".mounts.top"), finite(mounts.bottom, ".mounts.bottom")],
		screen: source.screen === true,
		layers: compileLayers(source.layers, ".layers", 1, 1, 1),
	};
}

function read(number: CompiledNumber, current: CurrentState, index: number): number {
	if (typeof number === "number") return number;
	let result = number.value + number.index * index;
	for (const [signal, factor] of number.terms) result += current[signal] * factor;
	return result;
}

function clearGradients(layers: CompiledLayer[]): void {
	for (const layer of layers) {
		if (layer.type === "group") clearGradients(layer.layers);
		else layer.gradient = undefined;
	}
}

function drawShape(ctx: CanvasRenderingContext2D, shape: CompiledShape, base: string, current: CurrentState, index: number): void {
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

function drawLayers(ctx: CanvasRenderingContext2D, layers: CompiledLayer[], base: string, current: CurrentState, index: number): void {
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
export function drawArt(ctx: CanvasRenderingContext2D, art: CompiledArt, base: string, current: CurrentState): void {
	if (art.context !== ctx || art.base !== base) {
		clearGradients(art.layers);
		art.context = ctx;
		art.base = base;
	}
	ctx.lineCap = ctx.lineJoin = "round";
	drawLayers(ctx, art.layers, base, current, 0);
}
