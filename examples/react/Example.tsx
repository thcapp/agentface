"use client";

import type { FaceEmotion, FaceState, AgentFaceElement } from "@agentface/element";
import { type HTMLAttributes, type RefAttributes, useEffect, useRef, useState } from "react";

declare module "react" {
	namespace JSX {
		interface IntrinsicElements {
			"agent-face": HTMLAttributes<AgentFaceElement> &
				RefAttributes<AgentFaceElement> & {
					face?: string;
					state?: FaceState;
					emotion?: FaceEmotion;
				};
		}
	}
}

export default function Example() {
	const ref = useRef<AgentFaceElement>(null);
	const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
	const [thinking, setThinking] = useState(false);
	const [active, setActive] = useState<FaceState>("idle");

	useEffect(() => {
		let current = true;
		// This module registers the tag and needs a browser, even in a client component.
		import("@agentface/element").then(
			() => {
				if (current) setStatus("ready");
			},
			() => {
				if (current) setStatus("failed");
			},
		);
		return () => {
			current = false;
		};
	}, []);

	useEffect(() => {
		if (status !== "ready") return;
		const face = ref.current;
		if (!face) return;
		function onState(event: Event) {
			setActive((event as CustomEvent<{ state: FaceState }>).detail.state);
		}
		face.addEventListener("face-state-change", onState);
		return () => face.removeEventListener("face-state-change", onState);
	}, [status]);

	return (
		<section aria-label="Agentface" style={{ maxWidth: 320 }}>
			<div style={{ aspectRatio: "1", overflow: "hidden", borderRadius: 16 }}>
				{status === "ready" && (
					<agent-face
						ref={ref}
						face="default"
						state={thinking ? "thinking" : "idle"}
						emotion={thinking ? "determined" : "neutral"}
					/>
				)}
			</div>
			<div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 12 }}>
				<button type="button" disabled={status !== "ready"} onClick={() => setThinking(!thinking)}>
					{thinking ? "Rest" : "Think"}
				</button>
				<button
					type="button"
					disabled={status !== "ready"}
					onClick={() => ref.current?.setText("Hello!")}
				>
					Greet
				</button>
				<output style={{ marginLeft: "auto" }}>{status === "ready" ? active : status}</output>
			</div>
		</section>
	);
}
