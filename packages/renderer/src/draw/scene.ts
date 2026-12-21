import { computeAntennaRestPoint } from "../accessory-physics.js";
import { featureFit, headHeight } from "../head-fit.js";
import type { AntennaAccessoryDefinition, CurrentState, FaceGeometry } from "../types.js";
import { wearableFrame } from "../wearable-fit.js";
import { computeAutoBodyOffsetY, featureBottomY } from "./body.js";
import { lensHeight, maxRimStroke } from "./frames.js";
import { clamp } from "./shared.js";

interface SceneBounds {
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
}

export interface SceneFrame {
	unit: number;
	fit: ReturnType<typeof featureFit>;
	featureUnit: number;
	featureY: number;
	cx: number;
	cy: number;
	scale: number;
	shakeRoom: number;
	bounds: SceneBounds;
}

export function sceneCenterX(scene: SceneFrame, current: Pick<CurrentState, "shake">, stateTime: number, reducedMotion: boolean): number {
	if (reducedMotion) return scene.cx;
	const amplitude = Math.min(current.shake, scene.shakeRoom);
	return scene.cx + amplitude * Math.sin(stateTime * 40 * Math.PI * 2);
}

function createSceneBounds(): SceneBounds {
	return { minX: Number.POSITIVE_INFINITY, maxX: Number.NEGATIVE_INFINITY, minY: Number.POSITIVE_INFINITY, maxY: Number.NEGATIVE_INFINITY };
}

function includeSceneBounds(bounds: SceneBounds, minX: number, maxX: number, minY: number, maxY: number): void {
	bounds.minX = Math.min(bounds.minX, minX);
	bounds.maxX = Math.max(bounds.maxX, maxX);
	bounds.minY = Math.min(bounds.minY, minY);
	bounds.maxY = Math.max(bounds.maxY, maxY);
}

function normalizeSceneBounds(bounds: SceneBounds): SceneBounds {
	if (!Number.isFinite(bounds.minX) || !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.minY) || !Number.isFinite(bounds.maxY)) {
		return { minX: -0.5, maxX: 0.5, minY: -0.5, maxY: 0.5 };
	}
	return bounds;
}

const unitFrame = { unit: 1, cx: 0, cy: 0, breathY: 0 };

function includeAntennaReach(bounds: SceneBounds, a: AntennaAccessoryDefinition): void {
	// State and emotion patches can change different fields at the same time.
	// Bound their ranges once per layout, never the moving simulation points.
	let minAngle = a.restAngle ?? 0, maxAngle = minAngle;
	let minCurve = a.restCurve ?? 0, maxCurve = minCurve;
	let minCurl = a.tipCurl ?? 0, maxCurl = minCurl;
	let tip = a.tipSize ?? 0.012;
	for (const patch of [...Object.values(a.stateOverrides ?? {}), ...Object.values(a.emotionOverrides ?? {})]) {
		if (patch.restAngle !== undefined) {
			minAngle = Math.min(minAngle, patch.restAngle);
			maxAngle = Math.max(maxAngle, patch.restAngle);
		}
		if (patch.restCurve !== undefined) {
			minCurve = Math.min(minCurve, clamp(patch.restCurve, -1, 1));
			maxCurve = Math.max(maxCurve, clamp(patch.restCurve, -1, 1));
		}
		if (patch.tipCurl !== undefined) {
			minCurl = Math.min(minCurl, clamp(patch.tipCurl, -1, 1));
			maxCurl = Math.max(maxCurl, clamp(patch.tipCurl, -1, 1));
		}
		tip = Math.max(tip, patch.tipSize ?? 0);
	}
	// X is monotone in angle and curve, and decreases with curl (mirrored on
	// the left). Y is smallest nearest vertical and increases with curve and curl.
	const inner = { restAngle: minAngle, restCurve: minCurve, tipCurl: maxCurl };
	const outer = { restAngle: maxAngle, restCurve: maxCurve, tipCurl: minCurl };
	const top = { restAngle: clamp(0, minAngle, maxAngle), restCurve: minCurve, tipCurl: minCurl };
	const bottom = { restAngle: Math.max(Math.abs(minAngle), Math.abs(maxAngle)), restCurve: maxCurve, tipCurl: maxCurl };
	const stroke = Math.max(a.thickness?.base ?? 0.012, a.thickness?.tip ?? 0.006) / 2;
	// Quadratic spans stay inside their control hull. A curl can put a middle
	// control point farther from the face than the final tip.
	for (let i = 0; i <= a.segments; i++) {
		const x1 = computeAntennaRestPoint(a, inner, unitFrame, i).x;
		const x2 = computeAntennaRestPoint(a, outer, unitFrame, i).x;
		const y1 = computeAntennaRestPoint(a, top, unitFrame, i).y;
		const y2 = computeAntennaRestPoint(a, bottom, unitFrame, i).y;
		const r = i === a.segments ? Math.max(stroke, tip) : stroke;
		includeSceneBounds(bounds, Math.min(x1, x2) - r, Math.max(x1, x2) + r, y1 - r, y2 + r);
	}
}

function estimateSceneBounds(geom: FaceGeometry, reach: SceneBounds, fit: ReturnType<typeof featureFit>): SceneBounds {
	const bounds = createSceneBounds();

	const eyeScale = clamp(geom.eyeScaleMax, 0.5, 2.2);
	const eyeHalfW = geom.eyeW * eyeScale;
	const eyeHalfH = geom.eyeH * eyeScale;
	const eyeOuterX = geom.eyeSpacing + eyeHalfW * 1.1;
	const browLift = eyeHalfH * geom.browVert + Math.max(0, geom.browMax) * geom.browRange + geom.eyeW * geom.browThick;
	const featureTop = geom.eyeY - browLift - eyeHalfH * 0.45;
	const mouthHalfW = geom.mouthW * (1 + Math.max(0, geom.mouthWidthMax) * 0.4) * 1.02;
	const featureBottom = featureBottomY(geom);
	const half = Math.max(eyeOuterX, mouthHalfW) * fit.scale;
	includeSceneBounds(bounds, -half, half, fit.y + featureTop * fit.scale, fit.y + featureBottom * fit.scale);

	if (geom.headShape !== "fullscreen") {
		const hw = Math.max(0.05, geom.headW) * 0.5;
		const hh = headHeight(geom.headShape, geom.headH, !!geom.headArt) * 0.5;
		const sw = Math.max(0, geom.headStrokeW) * 0.5;
		includeSceneBounds(bounds, -hw - sw, hw + sw, geom.headY - hh - sw, geom.headY + hh + sw);
	}

	if (geom.bodyEnabled) {
		const bodyOffsetY = computeAutoBodyOffsetY(geom);
		const bx = geom.bodyAnchorX;
		const by = geom.bodyAnchorY + bodyOffsetY;
		const bw = Math.max(0.05, geom.bodyW);
		const bh = Math.max(0.05, geom.bodyH);

		includeSceneBounds(bounds, bx - bw * 0.5, bx + bw * 0.5, by - bh * 0.5, by + bh * 0.5);

		if (geom.bodyShouldersEnabled) {
			const sw = Math.max(0, geom.bodyShouldersW);
			const st = Math.max(0, geom.bodyShouldersThick);
			const ss = Math.abs(geom.bodyShouldersSlope);
			const sy = by - bh * 0.5 + st * 0.2;
			includeSceneBounds(bounds, bx - sw * 0.5, bx + sw * 0.5, sy - ss, sy + ss + st);
		}
		if (geom.bodyNeckEnabled) {
			const nw = Math.max(0, geom.bodyNeckW);
			const nh = Math.max(0, geom.bodyNeckH);
			const ny = by + geom.bodyNeckOffsetY;
			includeSceneBounds(bounds, bx - nw * 0.5, bx + nw * 0.5, ny - nh * 0.5, ny + nh * 0.5);
		}
		if (geom.bodyArmsEnabled && geom.bodyArmsStyle !== "none") {
			const spread = Math.max(0, geom.bodyArmsSpread);
			const bend = Math.abs(geom.bodyArmsBend);
			const drop = geom.bodyArmsDrop;
			const tipX = bw * 0.42 + spread + bend * 0.25 + geom.bodyArmsThick;
			const tipY = -bh * 0.24 + drop + bend * 0.2 + geom.bodyArmsThick;
			includeSceneBounds(
				bounds,
				bx - tipX,
				bx + tipX,
				by + Math.min(-bh * 0.24, tipY) - geom.bodyArmsThick,
				by + Math.max(-bh * 0.24, tipY) + geom.bodyArmsThick,
			);
		}

		const motionPadX = Math.max(geom.bodyMaxShiftX, Math.abs(geom.bodyMotionWeightShift) * 0.08 + Math.abs(geom.bodyMotionIdleSway) * 0.02);
		const motionPadY = Math.max(
			geom.bodyMaxShiftY,
			Math.abs(geom.breathY) * Math.max(1, geom.bodyMotionBreathFollow) + Math.abs(geom.bodyMotionSpeakingBob) * 0.03 + Math.abs(geom.bodyMotionIdleSway) * 0.02,
		);
		includeSceneBounds(bounds, bounds.minX - motionPadX, bounds.maxX + motionPadX, bounds.minY - motionPadY, bounds.maxY + motionPadY);
	}

	for (const accessory of geom.accessories) {
		if (accessory.enabled === false) continue;
		if (accessory.type === "antenna") {
			includeAntennaReach(reach, accessory);
			// Keep the resting composition separate from the full motion envelope.
			const len = Math.max(0.01, accessory.segments * accessory.segmentLength);
			const effectiveLen = Math.min(len, 0.42);
			const sx = accessory.anchor.x;
			const sy = accessory.anchor.y;
			const curve = Math.abs(accessory.restCurve ?? 0);
			const curl = Math.abs(accessory.tipCurl ?? 0);
			const tip = Math.max(0.004, accessory.tipSize ?? 0.012);
			const horizontal = effectiveLen * (0.42 + curve * 0.22 + curl * 0.16);
			const up = effectiveLen * (0.74 + curve * 0.12);
			const down = effectiveLen * (0.2 + curl * 0.14);
			const swayPad = accessory.physics?.enabled ? Math.min(0.08, effectiveLen * 0.1) : 0;
			includeSceneBounds(
				bounds,
				sx - horizontal - tip - swayPad,
				sx + horizontal + tip + swayPad,
				sy - up - tip - swayPad,
				sy + down + tip + swayPad,
			);
		} else if (accessory.type === "wearable") {
			const f = wearableFrame(geom, accessory, fit);
			includeSceneBounds(bounds, f.x - f.size, f.x + f.size, f.y - f.up, f.y + f.down);
		} else if (accessory.type === "glasses") {
			const fw = accessory.frameWidth ?? geom.eyeW * 2.15;
			const fh = lensHeight(geom, accessory);
			const bridge = accessory.bridgeWidth ?? 0.03;
			const follow = clamp(accessory.followEyes ?? 0.5, 0, 1) * 0.2;
			const stroke = maxRimStroke(accessory) / 2;
			const lookPad = geom.eyeW * follow;
			const x = accessory.anchor.x;
			const y = geom.eyeY + accessory.anchor.y;
			const halfW = geom.eyeSpacing + fw + bridge + stroke;
			const halfH = fh + geom.eyeH * follow * (1 + Math.abs(geom.breathAmt)) + stroke;
			includeSceneBounds(bounds, (x - halfW - lookPad) * fit.scale, (x + halfW + lookPad) * fit.scale,
				fit.y + (y - halfH) * fit.scale, fit.y + (y + halfH) * fit.scale);
		}
	}

	return normalizeSceneBounds(bounds);
}

export function computeSceneFrame(w: number, h: number, geom: FaceGeometry): SceneFrame {
	const baseUnit = Math.min(w, h);
	const fit = featureFit(geom);
	if (!baseUnit || !w || !h) {
		return {
			unit: baseUnit || 0,
			fit,
			featureUnit: baseUnit || 0,
			featureY: h / 2,
			cx: w / 2,
			cy: h / 2,
			scale: 1,
			shakeRoom: 0,
			bounds: { minX: -0.5, maxX: 0.5, minY: -0.5, maxY: 0.5 },
		};
	}

	const needsFrame = geom.headShape !== "fullscreen" || geom.bodyEnabled || geom.accessories.some(a => a.enabled !== false);
	if (!needsFrame) {
		return {
			unit: baseUnit,
			fit,
			featureUnit: baseUnit,
			featureY: h / 2,
			cx: w / 2,
			cy: h / 2,
			scale: 1,
			shakeRoom: Number.POSITIVE_INFINITY,
			bounds: { minX: -0.5, maxX: 0.5, minY: -0.5, maxY: 0.5 },
		};
	}

	const reach = createSceneBounds();
	const bounds = estimateSceneBounds(geom, reach, fit);
	const padPx = Math.min(baseUnit * 0.2, Math.max(12, baseUnit * 0.06));
	const availW = Math.max(1, w - padPx * 2);
	const availH = Math.max(1, h - padPx * 2);
	const guardScale = 1.18;
	const centerX = (bounds.minX + bounds.maxX) * 0.5;
	const centerY = (bounds.minY + bounds.maxY) * 0.5;
	// The authored pose envelope can use the existing motion guard, but never
	// the outside padding reserved for bounce and tilt.
	const reachW = 2 * Math.max(centerX - reach.minX, reach.maxX - centerX);
	const reachH = 2 * Math.max(centerY - reach.minY, reach.maxY - centerY);
	const boundW = Math.max(1e-6, (bounds.maxX - bounds.minX) * baseUnit * guardScale, reachW * baseUnit);
	const boundH = Math.max(1e-6, (bounds.maxY - bounds.minY) * baseUnit * guardScale, reachH * baseUnit);
	const scale = Math.min(1, availW / boundW, availH / boundH);
	const unit = baseUnit * scale;
	// Reserve the alert bounce, gaze follow (up to .02 units), and one
	// CSS pixel for the minimum tip radius before spending space on shake.
	const extentX = Math.max(bounds.maxX - bounds.minX, reachW) * 0.5;
	const shakeRoom = Math.max(0, w * 0.5 - (extentX * 1.06 + 0.02) * unit - 1);
	const cy = h * 0.5 - centerY * unit;
	return {
		unit,
		fit,
		featureUnit: unit * fit.scale,
		featureY: cy + fit.y * unit,
		shakeRoom,
		cx: w * 0.5 - centerX * unit,
		cy,
		scale,
		bounds,
	};
}
