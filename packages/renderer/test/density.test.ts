import { expect, test } from "bun:test";
import { FaceRenderer } from "../src/index.js";
import type { AccessoryPhysicsState, FaceDefinition } from "../src/types.js";

const lobster: FaceDefinition = await Bun.file(
	`${import.meta.dir}/../../../faces/community/lobster.face.json`,
).json();

test("resizing the bitmap alone preserves the antenna pose and substep clock", () => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "devicePixelRatio");
	let ratio = 1;
	let transforms = 0;
	const canvas = {
		getContext: () => ({ setTransform: () => { transforms++; } }),
	} as unknown as HTMLCanvasElement;
	try {
		Object.defineProperty(globalThis, "devicePixelRatio", { configurable: true, get: () => ratio });
		const face = new FaceRenderer({ canvas });
		const simulation = face as unknown as {
			updateAccessoryPhysics(dt: number, rawDt: number): void;
			accessoryPhysics: Map<string, AccessoryPhysicsState>;
			accessoryPhysicsAccumulator: number;
		};
		face.loadFace(lobster);
		face.resize(200, 160);
		simulation.updateAccessoryPhysics(0.021, 0.021);
		const antennas = simulation.accessoryPhysics;
		const pose = [...antennas.values()][0];
		const remainder = simulation.accessoryPhysicsAccumulator;
		expect(pose).toBeDefined();
		expect(remainder).toBeGreaterThan(0);
		for (ratio of [2, 3, 1.25, 1]) {
			face.resize(200, 160);
			face.resize(200, 160);
			expect([canvas.width, canvas.height]).toEqual([200 * ratio, 160 * ratio]);
			expect([...antennas.values()][0]).toBe(pose);
			expect(simulation.accessoryPhysicsAccumulator).toBe(remainder);
		}
		expect(transforms).toBe(5);
		face.resize(201, 160);
		expect(antennas.size).toBe(0);
		expect(simulation.accessoryPhysicsAccumulator).toBe(0);
	} finally {
		if (original) Object.defineProperty(globalThis, "devicePixelRatio", original);
		else Reflect.deleteProperty(globalThis, "devicePixelRatio");
	}
});
