import { BODY_ARM_STYLES, BODY_SHAPES, HEAD_SHAPES, isOption } from "./options.js";
import type { FaceDefinition } from "./types.js";

type Check = (value: unknown) => string | undefined;
type Fields<T> = {
	[K in keyof T]-?: NonNullable<T[K]> extends object ? Fields<NonNullable<T[K]>> : Check;
};
type Rules = { [key: string]: Check | Rules };

const enabled: Check = (v) => typeof v === "boolean" ? undefined : "must be true or false";
const color: Check = (v) =>
	typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? undefined : "must be a color like #4FC3F7";

function range(min: number, max: number): Check {
	return (v) => {
		if (typeof v !== "number" || !Number.isFinite(v)) return "must be a finite number";
		if (v < min || v > max) return `must be between ${min} and ${max}`;
	};
}

function choice(options: readonly string[]): Check {
	return (v) => isOption(options, v) ? undefined : `must be one of ${options.join(", ")}`;
}

const half = range(0, 0.5);
const follow = range(0, 2);
const geometryRules = {
	enabled,
	anchor: { x: range(-1, 1), y: range(-1, 1) },
	shape: choice(BODY_SHAPES),
	head: choice(HEAD_SHAPES),
	width: range(0.05, 1),
	height: range(0.05, 1),
	radius: half,
	neck: { enabled, width: half, height: half, offsetY: range(-0.8, 0.8) },
	shoulders: { enabled, width: range(0, 1.2), slope: range(-0.5, 0.5), thickness: half },
	arms: {
		enabled,
		style: choice(BODY_ARM_STYLES),
		spread: range(0, 1),
		drop: range(-0.5, 1),
		bend: range(-0.5, 0.5),
		thickness: half,
	},
	motion: {
		breathFollow: follow, tiltFollow: follow, weightShift: follow, idleSway: follow,
		idleSwayRate: range(0, 8), speakingBob: follow, gesture: follow,
	},
	constraints: { maxTilt: half, maxShiftX: half, maxShiftY: half },
} satisfies Fields<NonNullable<FaceDefinition["geometry"]["body"]>>;

const paletteRules = {
	fill: color, stroke: color, neck: color, arms: color, accent: color, shadow: color,
	shadowAlpha: range(0, 1),
} satisfies Fields<NonNullable<FaceDefinition["palette"]["body"]>>;

function checkFields(value: unknown, path: string, rules: Rules, errors: string[]) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		errors.push(`${path} must be an object`);
		return;
	}
	for (const [key, field] of Object.entries(value)) {
		const at = `${path}.${key}`;
		if (!Object.hasOwn(rules, key)) {
			errors.push(`${at} is not allowed`);
			continue;
		}
		const rule = rules[key];
		if (typeof rule === "function") {
			const issue = rule(field);
			if (issue) errors.push(`${at} ${issue}`);
		} else {
			checkFields(field, at, rule, errors);
		}
	}
}

/** Validate geometry.body and palette.body independently at pack intake, without applying defaults. */
export function bodyErrors(body: unknown, palette: unknown): string[] {
	const errors: string[] = [];
	if (body !== undefined) checkFields(body, "geometry.body", geometryRules, errors);
	if (palette !== undefined) checkFields(palette, "palette.body", paletteRules, errors);
	return errors;
}
