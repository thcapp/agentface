import defaultFace from "../../../faces/default.face.json" with { type: "json" };
import type { FaceDefinition } from "@agentface/renderer";

export const BUILTIN_FACES: Record<string, FaceDefinition> = {
	default: defaultFace as unknown as FaceDefinition,
};
