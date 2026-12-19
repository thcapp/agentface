import type { EyeStyle, FaceEmotion, FaceGeometry, FaceState, PupilShape } from "../types.js";

export function drawPupilShape(ctx: CanvasRenderingContext2D, shape: PupilShape, px: number, py: number, pr: number): void {
	ctx.beginPath();
	switch (shape) {
		case "slit": {
			// Vertical narrow ellipse
			ctx.ellipse(px, py, pr * 0.3, pr, 0, 0, Math.PI * 2);
			break;
		}
		case "star": {
			const points = 4;
			for (let i = 0; i <= points * 2; i++) {
				const angle = (i * Math.PI) / points - Math.PI / 2;
				const r = i % 2 === 0 ? pr : pr * 0.4;
				const x = px + Math.cos(angle) * r;
				const y = py + Math.sin(angle) * r;
				if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			break;
		}
		case "heart": {
			const s = pr;
			ctx.moveTo(px, py + s * 0.6);
			ctx.bezierCurveTo(px - s * 0.05, py + s * 0.2, px - s, py + s * 0.05, px - s, py - s * 0.2);
			ctx.bezierCurveTo(px - s, py - s * 0.7, px, py - s * 0.5, px, py - s * 0.1);
			ctx.bezierCurveTo(px, py - s * 0.5, px + s, py - s * 0.7, px + s, py - s * 0.2);
			ctx.bezierCurveTo(px + s, py + s * 0.05, px + s * 0.05, py + s * 0.2, px, py + s * 0.6);
			break;
		}
		case "diamond": {
			ctx.moveTo(px, py - pr);
			ctx.lineTo(px + pr * 0.7, py);
			ctx.lineTo(px, py + pr);
			ctx.lineTo(px - pr * 0.7, py);
			break;
		}
		case "cross": {
			const w = pr * 0.3;
			ctx.moveTo(px - w, py - pr);
			ctx.lineTo(px + w, py - pr);
			ctx.lineTo(px + w, py - w);
			ctx.lineTo(px + pr, py - w);
			ctx.lineTo(px + pr, py + w);
			ctx.lineTo(px + w, py + w);
			ctx.lineTo(px + w, py + pr);
			ctx.lineTo(px - w, py + pr);
			ctx.lineTo(px - w, py + w);
			ctx.lineTo(px - pr, py + w);
			ctx.lineTo(px - pr, py - w);
			ctx.lineTo(px - w, py - w);
			break;
		}
		case "ring": {
			// Donut — outer circle then inner circle (counterclockwise for cutout)
			ctx.arc(px, py, pr, 0, Math.PI * 2);
			ctx.moveTo(px + pr * 0.5, py);
			ctx.arc(px, py, pr * 0.5, 0, Math.PI * 2, true);
			break;
		}
		case "flower": {
			// 4-petal clover
			const petalR = pr * 0.55;
			const dist = pr * 0.35;
			for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
				ctx.moveTo(px + dx * dist + petalR, py + dy * dist);
				ctx.arc(px + dx * dist, py + dy * dist, petalR, 0, Math.PI * 2);
			}
			break;
		}
		case "spiral": {
			// Simple spiral approximation — stroked, not filled
			// The line stays inside pr and never thins below a pixel, so the spiral reads
			// at thumbnail size and the eye's clip does not shave its outer turn.
			const turns = 2.5;
			const steps = 60;
			const width = Math.max(1, pr * 0.22);
			const reach = Math.max(0, pr - width / 2);
			for (let i = 0; i <= steps; i++) {
				const t = i / steps;
				const angle = t * turns * Math.PI * 2;
				const r = reach * t;
				const x = px + Math.cos(angle) * r;
				const y = py + Math.sin(angle) * r;
				if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			ctx.lineWidth = width;
			ctx.lineCap = "round";
			ctx.stroke();
			ctx.beginPath(); // reset so fill doesn't happen
			return; // exit early since we stroked instead of filling
		}
		case "none":
			return; // no pupil drawn
		default: {
			shape satisfies "circle";
			ctx.arc(px, py, pr, 0, Math.PI * 2);
			break;
		}
	}
	ctx.closePath();
	ctx.fill();
}

/**
 * Whether an eye shows its pupil in this state and primary emotion. enabled is the master
 * switch; an explicit state entry wins over an emotion entry, and anything unlisted shows.
 */
export function pupilVisible(geom: FaceGeometry, state: FaceState, emotion: FaceEmotion): boolean {
	if (!geom.pupilEnabled) return false;
	return geom.pupilVisibleByState[state] ?? geom.pupilVisibleByEmotion[emotion] ?? true;
}

/** A pupil's centre and size, relative to the eye's centre. */
export interface PupilSpot {
	x: number;
	y: number;
	r: number;
}

/**
 * Where a pupil sits in eye styles whose middle is not a safe place for it: a dome with a
 * flat base, a thin crescent, a narrow cat slit, a heart with a notch, or a cross. Each has
 * an ellipse that fits inside the outline; the pupil is sized to it and travels only
 * within the room it leaves. Returns null for styles that use the original placement.
 */
export function fittedPupilSpot(
	style: EyeStyle,
	ew: number,
	openH: number,
	bottomH: number,
	size: number,
	shiftX: number,
	shiftY: number,
	lookX: number,
	lookY: number,
	follow: number,
): PupilSpot | null {
	let dy: number, rx: number, ry: number, fill: number;
	switch (style) {
		case "semicircle":
			// Half a disc of radius ew above the flat edge.
			dy = -ew * 0.45; rx = ew * 0.65; ry = ew * 0.4; fill = 0.8;
			break;
		case "crescent":
			// Thickest in the middle, from 0.4 openH above the centre to 0.15 below.
			dy = -openH * 0.125; rx = ew * 0.5; ry = openH * 0.2; fill = 0.7;
			break;
		case "cat":
			// A vertical lens 0.375 ew wide at its middle.
			dy = (bottomH - openH) * 0.3; rx = ew * 0.3; ry = (openH + bottomH) * 0.28; fill = 0.65;
			break;
		case "heart":
			// Below the notch between the lobes, above the narrowing tip.
			dy = openH * 0.17; rx = ew * 0.45; ry = openH * 0.26; fill = 0.8;
			break;
		case "cross": {
			// Arms 0.3 of the eye's half-size thick. The pupil sits in the centre square
			// and travels out along one arm at a time.
			const cw = ew * 0.3;
			const ch = Math.min(openH, bottomH) * 0.3;
			const r = Math.max(0, Math.min(ew * size, Math.min(cw, ch) * 0.85));
			const sideRoom = Math.max(0, (ew - r) * 0.9);
			const upRoom = Math.max(0, (openH - r) * 0.9);
			const downRoom = Math.max(0, (bottomH - r) * 0.9);
			let x = ((shiftX - 0.5) * 0.7 + lookX * follow) * sideRoom;
			let y = ((shiftY - 0.5) * 0.7 + lookY * follow) * (lookY < 0 ? upRoom : downRoom);
			x = Math.max(-sideRoom, Math.min(sideRoom, x));
			y = Math.max(-upRoom, Math.min(downRoom, y));
			const inX = Math.max(0, cw - r), inY = Math.max(0, ch - r);
			if (Math.abs(x) > inX && Math.abs(y) > inY) {
				// Out past the centre on both axes would put it between two arms.
				if (Math.abs(x) / Math.max(1e-6, sideRoom) >= Math.abs(y) / Math.max(1e-6, y < 0 ? upRoom : downRoom)) y = Math.sign(y) * inY;
				else x = Math.sign(x) * inX;
			}
			return { x, y, r };
		}
		default:
			return null;
	}
	const r = Math.max(0, Math.min(ew * size, Math.min(rx, ry) * fill));
	const roomX = Math.max(0, (rx - r) * 0.9);
	const roomY = Math.max(0, (ry - r) * 0.9);
	let u = (shiftX - 0.5) * 0.7 + lookX * follow;
	let v = (shiftY - 0.5) * 0.7 + lookY * follow;
	const reach = Math.hypot(u, v);
	if (reach > 1) {
		u /= reach;
		v /= reach;
	}
	return { x: u * roomX, y: dy + v * roomY, r };
}
