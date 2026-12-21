/**
 * Check a value against our own JSON schemas, and say in words what is wrong.
 *
 * It knows only the rules those schemas use and throws on any other, so a rule
 * added later can't be skipped without anyone noticing.
 */

// biome-ignore lint/suspicious/noExplicitAny: a JSON schema is free-form JSON
type Schema = any;

export interface Finding { path: string; message: string }
interface Result { findings: Finding[]; seen: Set<string> }

const NOTES = new Set(["$schema", "$id", "$defs", "title", "description", "default"]);
const RULES = new Set([
	"$ref", "type", "const", "enum", "pattern", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "uniqueItems", "items",
	"required", "properties", "propertyNames", "additionalProperties", "unevaluatedProperties", "dependentRequired", "allOf", "anyOf", "if", "then",
]);
const NOUNS: Record<string, string> = {
	string: "text", number: "a number", integer: "a whole number", boolean: "true or false", object: "an object", array: "a list", null: "null",
};

function isType(value: unknown, type: string): boolean {
	switch (type) {
		case "null": return value === null;
		case "array": return Array.isArray(value);
		case "object": return typeof value === "object" && value !== null && !Array.isArray(value);
		case "number": return typeof value === "number" && Number.isFinite(value);
		case "integer": return Number.isInteger(value);
		case "string": return typeof value === "string";
		case "boolean": return typeof value === "boolean";
		default: throw new Error(`The schema uses the type "${type}", which this check does not know`);
	}
}

const list = (names: unknown[]) => names.map(name => typeof name === "string" ? name : JSON.stringify(name)).join(", ");

export function checkSchema(root: Schema, value: unknown): Finding[] {
	const visit = (schema: Schema, value: unknown, path: string): Result => {
		const findings: Finding[] = [];
		const seen = new Set<string>();
		const add = (message: string, at = path) => { findings.push({ path: at, message }); };
		const include = (part: Result) => {
			findings.push(...part.findings);
			for (const name of part.seen) seen.add(name);
		};
		const at = (name: string | number) => path ? `${path}.${name}` : String(name);

		for (const rule of Object.keys(schema)) {
			if (!NOTES.has(rule) && !RULES.has(rule)) throw new Error(`The schema uses "${rule}", which this check does not know`);
		}
		if (schema.$ref) include(visit(schema.$ref.slice(2).split("/").reduce((node: Schema, key: string) => node[key], root), value, path));
		if (schema.type) {
			const types: string[] = [schema.type].flat();
			if (!types.some(type => isType(value, type))) {
				add(`must be ${types.map(type => NOUNS[type]).join(" or ")}`);
				return { findings, seen };
			}
		}
		if ("const" in schema && value !== schema.const) add(`must be ${JSON.stringify(schema.const)}`);
		if (schema.enum && !schema.enum.includes(value)) add(`must be one of ${list(schema.enum)}`);
		if (typeof value === "string") {
			if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
				add(schema.pattern.includes("#[0-9a-fA-F]{6}") ? "must be a color like #4FC3F7" : `must match ${schema.pattern}`);
			}
			if (value.length < (schema.minLength ?? 0)) add("is too short");
			if (value.length > (schema.maxLength ?? Number.POSITIVE_INFINITY)) add(`is longer than ${schema.maxLength} characters`);
		}
		if (typeof value === "number") {
			if (value < (schema.minimum ?? Number.NEGATIVE_INFINITY)) add(`must be at least ${schema.minimum}`);
			if (value > (schema.maximum ?? Number.POSITIVE_INFINITY)) add(`must be at most ${schema.maximum}`);
		}
		if (Array.isArray(value)) {
			if (value.length < (schema.minItems ?? 0)) add(`needs at least ${schema.minItems} values`);
			if (value.length > (schema.maxItems ?? Number.POSITIVE_INFINITY)) add(`takes at most ${schema.maxItems} values`);
			if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size < value.length) add("repeats a value");
			if (schema.items) value.forEach((item, i) => { findings.push(...visit(schema.items, item, at(i)).findings); });
		}
		if (isType(value, "object")) {
			const record = value as Record<string, unknown>;
			const known = schema.properties ?? {};
			for (const name of schema.required ?? []) if (!(name in record)) add("is required", at(name));
			for (const [name, needs] of Object.entries(schema.dependentRequired ?? {})) {
				if (name in record) for (const other of needs as string[]) if (!(other in record)) add(`is required with ${name}`, at(other));
			}
			for (const [name, item] of Object.entries(record)) {
				const names = schema.propertyNames?.enum;
				if (names && !names.includes(name)) {
					add(`is not used. It can be ${list(names)}`, at(name));
					seen.add(name);
				} else if (Object.hasOwn(known, name)) {
					findings.push(...visit(known[name], item, at(name)).findings);
					seen.add(name);
				} else if (schema.additionalProperties === false) {
					add(`is not used. This part reads ${list(Object.keys(known))}`, at(name));
				} else if (schema.additionalProperties) {
					findings.push(...visit(schema.additionalProperties, item, at(name)).findings);
					seen.add(name);
				}
			}
		}
		for (const part of schema.allOf ?? []) include(visit(part, value, path));
		if (schema.if && visit(schema.if, value, path).findings.length === 0) include(visit(schema.then ?? {}, value, path));
		if (schema.anyOf) {
			const tries: Result[] = schema.anyOf.map((part: Schema) => visit(part, value, path));
			// The deepest match is the shape the author meant.
			const depth = (r: Result) => Math.max(...r.findings.map(f => f.path ? f.path.split(".").length : 0));
			include(tries.find(r => !r.findings.length) ?? tries.sort((a, b) => depth(b) - depth(a) || a.findings.length - b.findings.length)[0]);
		}
		if (schema.unevaluatedProperties === false && isType(value, "object")) {
			for (const name of Object.keys(value as object)) if (!seen.has(name)) add("is not used by this type", at(name));
		}
		return { findings, seen };
	};
	return visit(root, value, "").findings;
}
