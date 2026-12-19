// Local, standalone <agent-face>. One binding owns pose and amplitude at a time.
const bindings = new WeakMap();

function bind(face, source) {
	bindings.get(face)?.();
	const listeners = [];
	let silence;

	function on(event, handle) {
		// Removing listeners alone doesn't cancel callbacks already queued by an emitter.
		const receive = (...args) => {
			if (bindings.get(face) === detach) handle(...args);
		};
		source.on(event, receive);
		listeners.push([event, receive]);
	}

	function show(state) {
		clearTimeout(silence);
		face.amplitude = 0;
		face.state = state;
	}

	function level(value) {
		if (face.state !== "speaking") return;
		clearTimeout(silence);
		face.amplitude = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
		// A missing final zero must not hold the jaw open. Only the SDK changes the pose.
		if (face.amplitude > 0) {
			silence = setTimeout(() => {
				face.amplitude = 0;
			}, 500);
		}
	}

	function detach() {
		if (bindings.get(face) !== detach) return;
		bindings.delete(face);
		for (const [event, receive] of listeners) source.off(event, receive);
		show("idle");
	}

	bindings.set(face, detach);
	on("disconnected", detach);
	return { on, show, level, detach };
}

function agentState(agent) {
	const state = agent.attributes["lk.agent.state"];
	if (state === "initializing") return "loading";
	return ["listening", "thinking", "speaking"].includes(state) ? state : "idle";
}

// livekit-client RoomEvent values. Pass the exact RemoteParticipant, not a display name.
export function attachLiveKit(face, room, agent) {
	if (!agent?.isAgent || room.remoteParticipants.get(agent.identity) !== agent) {
		throw new TypeError("Select a current remote LiveKit agent");
	}
	const { on, show, level, detach } = bind(face, room);
	const speakers = (participants) => level(participants.includes(agent) ? agent.audioLevel : 0);
	on("participantAttributesChanged", (changed, participant) => {
		if (participant !== agent || !Object.hasOwn(changed, "lk.agent.state")) return;
		const state = agentState(agent);
		if (state !== face.state) show(state);
	});
	on("activeSpeakersChanged", speakers);
	on("participantDisconnected", (participant) => {
		if (participant === agent) detach();
	});
	on("reconnecting", detach);
	on("signalReconnecting", detach);

	show(agentState(agent));
	speakers(room.activeSpeakers);
	return detach;
}

// @pipecat-ai/client-js RTVIEvent values. One bot per client.
export function attachPipecat(face, client) {
	const { on, show, level, detach } = bind(face, client);
	show(client.state === "ready" ? "listening" : "loading");
	on("botReady", () => {
		if (face.state === "loading") show("listening");
	});
	on("botLlmStarted", () => {
		if (face.state === "listening") show("thinking");
	});
	const endThinking = () => {
		if (face.state === "thinking") show("listening");
	};
	on("botLlmStopped", endThinking);
	on("userStartedSpeaking", endThinking);

	// User speech can overlap playback. Only bot events end a speaking turn.
	on("botStartedSpeaking", () => {
		if (face.state === "listening" || face.state === "thinking") show("speaking");
	});
	const endSpeech = () => {
		if (face.state === "speaking") show("listening");
	};
	on("botStoppedSpeaking", endSpeech);
	on("botInterrupted", endSpeech);
	on("clientBotAudioLevel", level);
	on("botDisconnected", detach);
	return detach;
}
