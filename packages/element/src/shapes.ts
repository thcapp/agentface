/** Outlines for the `shape` attribute: a living silhouette around the face. */
export const DISPLAY_SHAPES = ["circle", "square", "blob", "bloom", "pulse", "spark", "cloud", "prism"] as const;
export type DisplayShape = (typeof DISPLAY_SHAPES)[number];

const POINTS = 240;
const MORPH_MS = 650;
const TURN = Math.PI * 2;

/** Puffs of the cloud: center, size, and the pace at which each one swells. */
const PUFFS = [
	[-0.56, 0.16, 0.4, 0.7], [-0.36, -0.3, 0.42, 0.53], [0.14, -0.42, 0.46, 0.61], [0.56, -0.06, 0.41, 0.83],
	[0.4, 0.34, 0.4, 0.57], [-0.1, 0.38, 0.42, 0.75],
];
/** How many neighbors on each side are averaged to round off a shape's corners. */
const ROUNDING: Partial<Record<DisplayShape, number>> = { spark: 7, cloud: 2, prism: 7 };

/** Share of the display the face may fill without its features crossing the outline. */
const FIT: Record<DisplayShape, number> = {
	circle: 0.84, square: 0.84, blob: 0.73, bloom: 0.8, pulse: 0.82, spark: 0.52, cloud: 0.66, prism: 0.8,
};

export function isDisplayShape(value: string | null): value is DisplayShape {
	return DISPLAY_SHAPES.includes(value as DisplayShape);
}

export function shapeFit(shape: DisplayShape): number {
	return FIT[shape];
}

function radiusAt(shape: DisplayShape, a: number, t: number, level: number): number {
	switch (shape) {
		case "circle":
			return 1;
		case "square": {
			// A square with generous corners, small enough to leave room around it.
			const n = 5;
			return 0.86 * (Math.abs(Math.cos(a)) ** n + Math.abs(Math.sin(a)) ** n) ** (-1 / n);
		}
		case "blob":
			// Three slow waves drifting against each other never quite repeat.
			return (1 + 0.075 * Math.sin(2 * a + 0.31 * t + 0.4) + 0.055 * Math.sin(3 * a - 0.43 * t + 1.3) +
				0.03 * Math.sin(4 * a + 0.57 * t + 4)) / 1.16;
		case "bloom": {
			// Petals that turn slowly while they open and close.
			const depth = 0.15 + 0.045 * Math.sin(0.8 * t);
			const petal = Math.cos(4 * (a - 0.1 * t));
			return 1 - depth + depth * (Math.sqrt(petal * petal + 0.012) / 1.006) ** 0.9;
		}
		case "pulse": {
			// Ripples around the rim: barely there at rest, growing with the voice.
			const size = 0.012 + 0.06 * level;
			const swell = 0.6 + 0.4 * Math.sin(2 * a - 0.9 * t);
			return (1 + size * swell * Math.sin(12 * a + 1.8 * t)) / 1.072;
		}
		case "spark": {
			// A four-point sparkle that breathes between a sharp star and a soft one.
			const n = 0.76 + 0.08 * Math.sin(0.7 * t);
			const b = a + 0.07 * Math.sin(0.5 * t);
			return (Math.abs(Math.cos(b)) ** n + Math.abs(Math.sin(b)) ** n) ** (-1 / n);
		}
		case "cloud": {
			// The far edge of whichever puff reaches furthest, each swelling at its own pace.
			let reach = 0;
			PUFFS.forEach(([x, y, size, pace], i) => {
				const r = size * (1 + 0.1 * Math.sin(pace * t + i * 2.1));
				const along = x * Math.cos(a) + y * Math.sin(a);
				const off = r * r - (x * x + y * y - along * along);
				if (off > 0) reach = Math.max(reach, along + Math.sqrt(off));
			});
			return reach * 0.96;
		}
		case "prism": {
			// A turning hexagon whose sides flex between faceted and round.
			const side = TURN / 6;
			const b = a - 0.16 * t;
			const flat = Math.cos(side / 2) / Math.cos(b - side * Math.floor(b / side) - side / 2);
			return flat + (1 - flat) * (0.22 + 0.2 * Math.sin(0.6 * t));
		}
	}
}

/** Distances from the centre (0 to 1), clockwise from the right, `seconds` into the motion. */
export function shapeRadii(shape: DisplayShape, seconds = 0, level = 0): number[] {
	const loud = Math.max(0, Math.min(1, level || 0));
	const radii = Array.from({ length: POINTS }, (_, i) => radiusAt(shape, (i / POINTS) * TURN, seconds, loud));
	const near = ROUNDING[shape];
	if (!near) return radii;
	return radii.map((_, i) => {
		let sum = 0;
		for (let k = -near; k <= near; k++) sum += radii[(i + k + POINTS) % POINTS];
		return sum / (2 * near + 1);
	});
}

/** The outline as "x y" pairs in a box of the given size, for an SVG path or a CSS polygon. */
export function shapePoints(radii: number[], width: number, height: number): [number, number][] {
	const half = Math.min(width, height) / 2;
	return radii.map((r, i) => {
		const a = (i / radii.length) * TURN;
		return [width / 2 + Math.cos(a) * r * half, height / 2 + Math.sin(a) * r * half];
	});
}

/** Clips an element to a shape and keeps the outline moving. */
export class ShapeOutline {
	private shape: DisplayShape | null = null;
	private radii: number[] | null = null;
	private from: number[] | null = null;
	private fit = 1;
	private fromFit = 1;
	private morphStart = 0;
	private clock = 0;
	private last = 0;
	private level = 0;
	private frame: number | null = null;
	private width = 0;
	private height = 0;
	private clip = "";
	private fill = "";
	private visible = true;
	private still = false;

	constructor(
		private host: HTMLElement,
		private canvas: HTMLCanvasElement,
		private read: () => { level: number; color: string },
	) {}

	set(shape: DisplayShape | null): void {
		if (shape === this.shape) return;
		this.from = shape && !this.still ? this.radii : null;
		this.fromFit = this.fit;
		this.morphStart = performance.now();
		this.shape = shape;
		if (shape) {
			this.paint(performance.now());
			this.run();
		} else this.clear();
	}

	resize(width: number, height: number): void {
		this.width = width;
		this.height = height;
		if (this.shape) this.paint(performance.now());
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.run();
	}

	setReducedMotion(still: boolean): void {
		this.still = still;
		if (still) this.from = null;
	}

	stop(): void {
		if (this.frame !== null) cancelAnimationFrame(this.frame);
		this.frame = null;
	}

	private clear(): void {
		this.stop();
		this.radii = null;
		this.canvas.style.removeProperty("transform");
		this.clip = this.fill = "";
		this.host.style.removeProperty("clip-path");
		this.host.style.removeProperty("background-color");
	}

	private run(): void {
		if (!this.shape || !this.visible) return this.stop();
		if (this.frame !== null) return;
		this.last = performance.now();
		const tick = (now: number) => {
			this.paint(now);
			this.frame = requestAnimationFrame(tick);
		};
		this.frame = requestAnimationFrame(tick);
	}

	private paint(now: number): void {
		if (!this.shape || !this.width || !this.height) return;
		const { level, color } = this.read();
		const step = Math.max(0, Math.min(0.1, (now - this.last) / 1000));
		this.last = now;
		if (!this.still) {
			this.clock += step;
			// Follow the voice quickly and settle gently.
			this.level += (level - this.level) * Math.min(1, step * (level > this.level ? 18 : 7));
		}
		let radii = shapeRadii(this.shape, this.still ? 0 : this.clock, this.still ? 0 : this.level);
		const fit = shapeFit(this.shape);
		this.fit = fit;
		if (this.from) {
			const p = Math.min(1, Math.max(0, (now - this.morphStart) / MORPH_MS));
			const ease = p * p * (3 - 2 * p);
			const from = this.from;
			radii = radii.map((r, i) => from[i] + (r - from[i]) * ease);
			if (p === 1) this.from = null;
			else this.fit = this.fromFit + (fit - this.fromFit) * ease;
		}
		// The canvas is already laid out at its destination size. Ease only
		// its presentation, without clearing pixels or resetting physics.
		if (this.from) this.canvas.style.transform = `scale(${this.fit / fit})`;
		else if (this.canvas.style.transform) this.canvas.style.removeProperty("transform");
		this.radii = radii;
		const points = shapePoints(radii, this.width, this.height);
		const clip = `polygon(${points.map(([x, y]) => `${x.toFixed(2)}px ${y.toFixed(2)}px`).join(",")})`;
		if (clip !== this.clip) this.host.style.clipPath = this.clip = clip;
		if (color !== this.fill) this.host.style.backgroundColor = this.fill = color;
	}
}
