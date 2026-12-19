import { expect, test } from "bun:test";
import ts from "typescript";
import { types } from "../package.json";

const consumer = `
	import type { AgentFaceElement } from "@agentface/element";
	import type { AgentFaceElement as Named } from "@agentface/element/agent-face.js";
	import type { OpenFaceElement } from "@agentface/element/open-face.js";
	declare const face: Named;
	declare const node: AudioNode;
	const current: AgentFaceElement = face;
	const original: OpenFaceElement = current;
	const detach: () => void = original.attachLipSync(node);
`;

test("workspace imports use current element types, not a previous build", () => {
	// A package self-reference exercises exports without installing or importing the browser JS.
	const entry = ts.sys.resolvePath(`${import.meta.dir}/consumer.mts`);
	const options: ts.CompilerOptions = {
		module: ts.ModuleKind.NodeNext,
		target: ts.ScriptTarget.ES2022,
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		types: [],
	};
	const host = ts.createCompilerHost(options);
	const read = host.readFile;
	host.readFile = (file) => (file === entry ? consumer : read(file));
	const program = ts.createProgram([entry], options, host);
	const errors = ts.getPreEmitDiagnostics(program);
	expect(errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, "\n"))).toEqual([]);
	expect(program.getSourceFile(ts.sys.resolvePath(`${import.meta.dir}/../${types}`))).toBeDefined();
});
