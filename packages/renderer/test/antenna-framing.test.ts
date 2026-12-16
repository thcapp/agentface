import { expect, test } from "bun:test";
import { computeAntennaRestPoint } from "../src/accessory-physics.js";
import { computeSceneFrame, sceneCenterX } from "../src/draw/scene.js";
import { applyFaceDefinition, createDefaultGeometry, createEmotionColors, createStateColors } from "../src/face-loader.js";
import type { AccessoryOverridePatch, AntennaAccessoryDefinition, FaceGeometry } from "../src/types.js";

function checkPose(geom: FaceGeometry, antenna: AntennaAccessoryDefinition, patch: AccessoryOverridePatch) {
	const pose = {
		restAngle: patch.restAngle ?? antenna.restAngle ?? 0,
		restCurve: patch.restCurve ?? antenna.restCurve ?? 0,
		tipCurl: patch.tipCurl ?? antenna.tipCurl ?? 0,
	};
	for (const [w, h] of [[96, 96], [192, 192], [390, 844], [844, 390], [800, 800]]) {
		const frame = computeSceneFrame(w, h, geom);
		for (let i = 0; i <= antenna.segments; ++i) {
			const point = computeAntennaRestPoint(antenna, pose, { ...frame, breathY: 0 }, i);
			const radius = i === antenna.segments ? Math.max(1, (patch.tipSize ?? antenna.tipSize ?? 0.012) * frame.unit) : 0;
			for (const tilt of [-0.08, 0, 0.08]) {
				const x = (point.x - frame.cx) * 1.06;
				const y = (point.y - frame.cy) * 1.06;
				const px = frame.cx + x * Math.cos(tilt) - y * Math.sin(tilt);
				const py = frame.cy + x * Math.sin(tilt) + y * Math.cos(tilt);
				expect(Math.min(px, w - px, py, h - py)).toBeGreaterThanOrEqual(radius * 1.06);
			}
		}
	}
}

for (const id of ["lobster", "space-lobster"]) {
	test(`${id} fits all authored antenna poses on both sides, including alert bounce and head tilt`, async () => {
		const pack = await Bun.file(`${import.meta.dir}/../../../faces/community/${id}.face.json`).json();
		const geom = createDefaultGeometry();
		applyFaceDefinition(pack, geom, createStateColors(), createEmotionColors());
		const antennas = geom.accessories.filter(a => a.type === "antenna");
		expect(antennas).toHaveLength(2);
		for (const antenna of antennas) {
			checkPose(geom, antenna, {});
			for (const pose of Object.values(antenna.stateOverrides ?? {})) checkPose(geom, antenna, pose);
		}
	});
}

test("the outer segment of a curled antenna counts, even if its tip returns toward the root", () => {
	const geom = createDefaultGeometry();
	const antenna: AntennaAccessoryDefinition = {
		id: "curl", type: "antenna", anchor: { x: 0.2, y: -0.2 },
		segments: 8, segmentLength: 0.15, restAngle: 0, tipCurl: 1,
		stateOverrides: { thinking: { restAngle: 85 } },
		emotionOverrides: { proud: { restCurve: 0.15, tipSize: 0.09 } },
	};
	geom.accessories = [antenna];
	checkPose(geom, antenna, {});
	checkPose(geom, antenna, { restAngle: 85, restCurve: 0.15, tipSize: 0.09 });
	antenna.enabled = false;
	expect(computeSceneFrame(390, 844, geom).scale).toBe(1);
});

test("alert shake respects the available space without weakening the fullscreen or wide scene", async () => {
	const geom = createDefaultGeometry();
	const time = 1 / (4 * 40); // sine peak
	const shake = { shake: 15 };
	expect(sceneCenterX(computeSceneFrame(96, 96, geom), shake, time, false)).toBe(63);
	const pack = await Bun.file(`${import.meta.dir}/../../../faces/community/lobster.face.json`).json();
	applyFaceDefinition(pack, geom, createStateColors(), createEmotionColors());
	const wide = computeSceneFrame(800, 400, geom);
	expect(sceneCenterX(wide, shake, time, false)).toBe(wide.cx + 15);
	const small = computeSceneFrame(192, 192, geom);
	expect(small.shakeRoom).toBeGreaterThan(0);
	expect(small.shakeRoom).toBeLessThan(12);
	expect(sceneCenterX(small, shake, time, false)).toBeCloseTo(small.cx + small.shakeRoom);
	expect(sceneCenterX(small, shake, time * 3, false)).toBeCloseTo(small.cx - small.shakeRoom);
	expect(sceneCenterX(small, { shake: 0.5 }, time, false)).toBeCloseTo(small.cx + 0.5);
	expect(sceneCenterX(small, shake, time, true)).toBe(small.cx);
	expect(computeSceneFrame(24, 24, geom).unit).toBeGreaterThan(8);
});
