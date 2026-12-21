import {
	computeAntennaRestPoint,
	resolveAccessoryPatch,
	resolveAntennaPhysicsConfig,
} from "../accessory-physics.js";
import type {
	AccessoryDefinition,
	AccessoryLayer,
	AccessoryPhysicsState,
	CurrentState,
	FaceGeometry,
	FaceState,
	TargetState,
} from "../types.js";
import { drawWearable } from "../wearables.js";
import { wearableFrame } from "../wearable-fit.js";
import { lensHeight } from "./frames.js";
import type { SceneFrame } from "./scene.js";
import { clamp } from "./shared.js";

export interface AccessoryDrawContext {
	ctx: CanvasRenderingContext2D;
	fit: SceneFrame["fit"];
	unit: number;
	featureUnit: number;
	cx: number;
	cy: number;
	breathY: number;
	eyeSpacing: number;
	eyeY: number;
	baseEyeW: number;
	baseEyeH: number;
	activeState: FaceState;
	target: TargetState;
	current: CurrentState;
	geom: FaceGeometry;
	stateTime: number;
	reducedMotion: boolean;
	accessoryPhysics: ReadonlyMap<string, AccessoryPhysicsState> | null;
}

function drawAntennaAccessory(accessory: Extract<AccessoryDefinition, { type: "antenna" }>, ac: AccessoryDrawContext): void {
	const { ctx, unit, cx, cy, breathY, activeState, target, current, stateTime, reducedMotion, geom } = ac;
	const patch = resolveAccessoryPatch(accessory, activeState, target);
	const color = patch.color || accessory.color || geom.featureColor;
	const tipColor = patch.tipColor || accessory.tipColor || color;
	const tipShape = accessory.tipShape || "circle";
	const thicknessBase = Math.max(0.001, unit * (accessory.thickness?.base ?? 0.012));
	const thicknessTip = Math.max(0.001, unit * (accessory.thickness?.tip ?? 0.006));
	const tipSize = Math.max(1, unit * (patch.tipSize ?? accessory.tipSize ?? 0.012));
	const physics = resolveAntennaPhysicsConfig(accessory, activeState, target);

	const segments = Math.max(2, accessory.segments);
	const anchorX = cx + unit * accessory.anchor.x;
	const anchorY = cy + unit * accessory.anchor.y + breathY;
	const side = accessory.anchor.x >= 0 ? 1 : -1;
	const motionMul = reducedMotion ? 0 : 1;
	const speechDrive = activeState === "speaking" ? current.amplitude : 0;
	const swayFreq = 1.6 + physics.stiffness * 2.4;
	const swayAmp = motionMul * unit * (0.004 + (1 - physics.damping) * 0.015 + speechDrive * 0.02);
	const sway = Math.sin(stateTime * swayFreq + side * 0.9) * swayAmp;
	const lookShift = current.lookX * unit * 0.01 * physics.headInfluence;
	const gravityOffset = unit * clamp(physics.gravity, -1, 1) * 0.03;
	const alertLift = activeState === "alert" ? -0.015 : 0;
	const sleepDroop = activeState === "sleeping" ? 0.04 : 0;

	// A paint may land between fixed physics steps. Keep the base attached
	// to this paint's head without feeding that correction into the solver.
	const points = [{ x: anchorX, y: anchorY }];
	const runtime = physics.enabled ? ac.accessoryPhysics?.get(accessory.id) : undefined;
	if (runtime && runtime.type === "antenna" && runtime.points.length >= 2) {
		for (let i = 1; i < runtime.points.length; i++) points.push(runtime.points[i]);
	} else {
		for (let i = 1; i <= segments; i++) {
			const t = i / segments;
			const rest = computeAntennaRestPoint(accessory, physics, ac, i);
			const curve = t * t;
			const x = rest.x + (sway + lookShift) * curve;
			const y = rest.y + gravityOffset * curve + unit * sleepDroop * curve + unit * alertLift * t;
			points.push({ x, y });
		}
	}

	ctx.save();
	ctx.strokeStyle = color;
	ctx.lineCap = "round";
	// Interpolate through segment midpoints, preserving the root and tip anchors.
	let from = points[0];
	for (let i = 1; i < points.length; i++) {
		const a = points[i - 1];
		const b = points[i];
		const to = i === points.length - 1 ? b : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
		const t = i / (points.length - 1);
		ctx.lineWidth = thicknessBase + (thicknessTip - thicknessBase) * t;
		ctx.beginPath();
		ctx.moveTo(from.x, from.y);
		ctx.quadraticCurveTo(a.x, a.y, to.x, to.y);
		ctx.stroke();
		from = to;
	}
	const tip = points[points.length - 1]!;
	ctx.fillStyle = tipColor;
	ctx.beginPath();
	if (tipShape === "diamond") {
		ctx.moveTo(tip.x, tip.y - tipSize);
		ctx.lineTo(tip.x + tipSize, tip.y);
		ctx.lineTo(tip.x, tip.y + tipSize);
		ctx.lineTo(tip.x - tipSize, tip.y);
		ctx.closePath();
	} else {
		ctx.arc(tip.x, tip.y, tipSize, 0, Math.PI * 2);
	}
	ctx.fill();
	ctx.restore();
}

function drawGlassesAccessory(accessory: Extract<AccessoryDefinition, { type: "glasses" }>, ac: AccessoryDrawContext): void {
	const { ctx, featureUnit: unit, eyeSpacing, eyeY, baseEyeW, baseEyeH, current, target, activeState, geom } = ac;
	const patch = resolveAccessoryPatch(accessory, activeState, target);
	const color = patch.color || accessory.color || geom.featureColor;
	const follow = clamp(accessory.followEyes ?? 0.5, 0, 1);
	const lensAlpha = clamp(patch.lensAlpha ?? accessory.lensAlpha ?? 0, 0, 1);
	const frameW = unit * (accessory.frameWidth ?? geom.eyeW * 2.15);
	const frameH = unit * lensHeight(geom, accessory);
	const bridgeW = unit * (accessory.bridgeWidth ?? 0.03);
	const lineW = Math.max(Math.min(1, frameW * 0.22, frameH * 0.22), unit * (patch.lineWidth ?? accessory.lineWidth ?? 0.01));
	const eyeFollowX = current.lookX * baseEyeW * 0.2 * follow;
	const eyeFollowY = current.lookY * baseEyeH * 0.2 * follow;
	const center = ac.cx + unit * accessory.anchor.x + eyeFollowX;
	const leftX = center - eyeSpacing;
	const rightX = center + eyeSpacing;
	const y = eyeY + eyeFollowY + unit * accessory.anchor.y;

	ctx.save();
	ctx.strokeStyle = color;
	ctx.lineWidth = lineW;
	if (lensAlpha > 0) ctx.fillStyle = color;

	const drawFrame = (x: number) => {
		ctx.beginPath();
		if (accessory.shape === "rect") {
			const r = Math.min(frameW, frameH) * 0.18;
			ctx.moveTo(x - frameW + r, y - frameH);
			ctx.lineTo(x + frameW - r, y - frameH);
			ctx.arcTo(x + frameW, y - frameH, x + frameW, y - frameH + r, r);
			ctx.lineTo(x + frameW, y + frameH - r);
			ctx.arcTo(x + frameW, y + frameH, x + frameW - r, y + frameH, r);
			ctx.lineTo(x - frameW + r, y + frameH);
			ctx.arcTo(x - frameW, y + frameH, x - frameW, y + frameH - r, r);
			ctx.lineTo(x - frameW, y - frameH + r);
			ctx.arcTo(x - frameW, y - frameH, x - frameW + r, y - frameH, r);
			ctx.closePath();
		} else {
			ctx.ellipse(x, y, frameW, frameH, 0, 0, Math.PI * 2);
		}
		if (lensAlpha > 0) {
			ctx.globalAlpha = lensAlpha;
			ctx.fill();
			ctx.globalAlpha = 1;
		}
		ctx.stroke();
	};

	drawFrame(leftX);
	drawFrame(rightX);
	ctx.beginPath();
	ctx.moveTo(leftX + frameW, y);
	ctx.lineTo(rightX - frameW, y);
	ctx.moveTo(leftX - frameW, y);
	ctx.lineTo(leftX - frameW - bridgeW, y);
	ctx.moveTo(rightX + frameW, y);
	ctx.lineTo(rightX + frameW + bridgeW, y);
	ctx.stroke();
	ctx.restore();
}

export function drawAccessoriesLayer(layer: AccessoryLayer, ac: AccessoryDrawContext): void {
	if (!ac.geom.accessories.length) return;
	for (const accessory of ac.geom.accessories) {
		if (accessory.enabled === false) continue;
		const accessoryLayer = accessory.layer ?? "front";
		if (accessoryLayer !== layer) continue;
		if (accessory.type === "antenna") drawAntennaAccessory(accessory, ac);
		else if (accessory.type === "glasses") drawGlassesAccessory(accessory, ac);
		else if (accessory.type === "wearable") {
			const patch = resolveAccessoryPatch(accessory, ac.activeState, ac.target);
			drawWearable(ac.ctx, wearableFrame(ac.geom, accessory, ac.fit), accessory, ac.current,
				ac.cx, ac.cy + ac.breathY, ac.unit, patch.color);
		}
	}
}
