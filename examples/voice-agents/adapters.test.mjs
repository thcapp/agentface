// Offline SDK-shaped events only. No provider clients, audio, or credentials.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { attachLiveKit, attachPipecat } from "./adapters.mjs";

function check(face, state, amplitude = 0) {
	assert.deepEqual(face, { state, amplitude });
}

function roomFixture(state = "listening") {
	const agent = {
		identity: "agent",
		isAgent: true,
		attributes: { "lk.agent.state": state },
		audioLevel: 0,
	};
	const room = Object.assign(new EventEmitter(), {
		remoteParticipants: new Map([[agent.identity, agent]]),
		activeSpeakers: [],
	});
	function update(value, participant = agent) {
		const changed = { "lk.agent.state": value };
		Object.assign(participant.attributes, changed);
		room.emit("participantAttributesChanged", changed, participant);
	}
	function speakers(...participants) {
		room.activeSpeakers = participants;
		room.emit("activeSpeakersChanged", participants);
	}
	return { room, agent, update, speakers };
}

test("only lifecycle, pose and bot meter events are observed", () => {
	const face = {};
	const { room, agent } = roomFixture();
	const guest = { ...agent, identity: "guest", isAgent: false };
	room.remoteParticipants.set(guest.identity, guest);
	assert.throws(() => attachLiveKit(face, room, guest), TypeError);
	attachLiveKit(face, room, agent);
	assert.deepEqual(room.eventNames().sort(), [
		"activeSpeakersChanged",
		"disconnected",
		"participantAttributesChanged",
		"participantDisconnected",
		"reconnecting",
		"signalReconnecting",
	]);
	const client = new EventEmitter();
	const stop = attachPipecat(face, client);
	assert.deepEqual(client.eventNames().sort(), [
		"botDisconnected",
		"botInterrupted",
		"botLlmStarted",
		"botLlmStopped",
		"botReady",
		"botStartedSpeaking",
		"botStoppedSpeaking",
		"clientBotAudioLevel",
		"disconnected",
		"userStartedSpeaking",
	]);
	stop();
});

test("LiveKit: current state, selected speaker, silence and interruption", () => {
	const face = {};
	const { room, agent, update, speakers } = roomFixture("initializing");
	const other = { identity: "guest", attributes: {}, audioLevel: 1 };
	const stop = attachLiveKit(face, room, agent);
	check(face, "loading");
	update("listening");
	update("speaking", other);
	speakers(other);
	check(face, "listening");
	update("thinking");
	check(face, "thinking");
	update("speaking");
	agent.audioLevel = 0.56;
	speakers(other, agent);
	room.emit("participantAttributesChanged", { unrelated: "value" }, agent);
	room.emit("participantDisconnected", other);
	check(face, "speaking", 0.56);
	speakers(other);
	check(face, "speaking");
	speakers(agent);
	update("listening"); // Agent cut off while its last level was nonzero.
	speakers(agent);
	room.emit("participantAttributesChanged", { "lk.agent.state": "speaking" }, agent);
	check(face, "listening"); // Current participant snapshot wins over a stale delta.
	update("speaking");
	check(face, "speaking"); // Don't reuse the previous turn's last level.
	speakers(agent);
	check(face, "speaking", 0.56);
	update("custom-state");
	check(face, "idle");
	stop();
	assert.equal(room.listenerCount("activeSpeakersChanged"), 0);
});

test("LiveKit: join mid-speech; old participant and same-identity replacement stay isolated", () => {
	const face = {};
	const { room, agent, update, speakers } = roomFixture("speaking");
	agent.audioLevel = 0.6;
	speakers(agent);
	attachLiveKit(face, room, agent);
	check(face, "speaking", 0.6);
	const old = { ...agent, attributes: { ...agent.attributes }, audioLevel: 0.9 };
	room.emit("participantDisconnected", old);
	update("thinking", old);
	speakers(old);
	check(face, "speaking");
	speakers(agent);
	room.remoteParticipants.delete(agent.identity);
	room.emit("participantDisconnected", agent);
	update("speaking");
	speakers(agent);
	check(face, "idle");
	assert.equal(room.eventNames().length, 0);
	assert.throws(() => attachLiveKit(face, room, agent));
});

test("LiveKit: room disconnect and reconnect boundaries retire the binding", () => {
	for (const event of ["reconnecting", "signalReconnecting", "disconnected"]) {
		const face = {};
		const { room, agent, speakers } = roomFixture("speaking");
		attachLiveKit(face, room, agent);
		agent.audioLevel = 0.4;
		speakers(agent);
		check(face, "speaking", 0.4);
		room.emit(event);
		speakers(agent);
		check(face, "idle");
		assert.equal(room.eventNames().length, 0);
	}
});

test("Pipecat: wait for ready, distinguish overlap from interruption and inference from playback", () => {
	const face = {};
	const client = new EventEmitter();
	const stop = attachPipecat(face, client);
	client.emit("botStartedSpeaking");
	client.emit("clientBotAudioLevel", 0.9);
	check(face, "loading");
	client.emit("botReady", { version: "2.5.0" });
	client.emit("userStartedSpeaking");
	client.emit("clientBotAudioLevel", 0.9);
	check(face, "listening");
	client.emit("botLlmStarted");
	check(face, "thinking");
	client.emit("botStartedSpeaking");
	client.emit("clientBotAudioLevel", 0.65);
	client.emit("botLlmStopped");
	client.emit("userStartedSpeaking");
	client.emit("clientUserAudioLevel", 1);
	check(face, "speaking", 0.65);
	client.emit("botInterrupted");
	client.emit("clientBotAudioLevel", 1);
	check(face, "listening");
	client.emit("botLlmStarted");
	client.emit("botStoppedSpeaking"); // Previous turn trailing stop.
	check(face, "thinking");
	client.emit("botLlmStopped");
	check(face, "listening");
	client.emit("botStartedSpeaking");
	client.emit("clientBotAudioLevel", 0.9);
	client.emit("clientBotAudioLevel", 0);
	check(face, "speaking");
	client.emit("clientBotAudioLevel", 0.42);
	check(face, "speaking", 0.42);
	client.emit("botStoppedSpeaking");
	client.emit("clientBotAudioLevel", 0.8);
	check(face, "listening");
	stop();
	check(face, "idle");
	assert.equal(client.eventNames().length, 0);
});

test("Pipecat: client or bot disconnect detaches even mid-speech", () => {
	for (const event of ["botDisconnected", "disconnected"]) {
		const face = {};
		const client = Object.assign(new EventEmitter(), { state: "ready" });
		attachPipecat(face, client);
		check(face, "listening");
		client.emit("botStartedSpeaking");
		client.emit("clientBotAudioLevel", 1);
		check(face, "speaking", 1);
		if (event === "botDisconnected") {
			client.emit(event, { id: "bot", name: "demo", local: false });
		} else {
			client.emit(event);
		}
		client.emit("botReady", { version: "2.5.0" });
		client.emit("botStartedSpeaking");
		check(face, "idle");
		assert.equal(client.eventNames().length, 0);
	}
});

test("shared face: replacement rejects queued callbacks and stale detach; leaves host listeners", () => {
	const face = {};
	const { room, agent, speakers } = roomFixture("speaking");
	const host = () => {};
	room.on("disconnected", host);
	const stale = attachLiveKit(face, room, agent);
	const [queued] = room.listeners("activeSpeakersChanged");
	agent.audioLevel = 0.7;
	speakers(agent);
	const client = Object.assign(new EventEmitter(), { state: "ready" });
	const stop = attachPipecat(face, client);
	client.emit("botStartedSpeaking");
	client.emit("clientBotAudioLevel", 0.3);
	queued([agent]);
	stale();
	check(face, "speaking", 0.3);
	assert.deepEqual(room.listeners("disconnected"), [host]);
	assert.deepEqual(room.eventNames(), ["disconnected"]);
	const [lateStart] = client.listeners("botStartedSpeaking");
	stop();
	stop();
	lateStart();
	check(face, "idle");
});

test("levels are bounded; both mouths release even if final zero is lost", async () => {
	const a = {};
	const b = {};
	const { room, agent, speakers } = roomFixture("speaking");
	const client = Object.assign(new EventEmitter(), { state: "ready" });
	const stopA = attachLiveKit(a, room, agent);
	const stopB = attachPipecat(b, client);
	client.emit("botStartedSpeaking");
	for (const [input, expected] of [
		[4, 1],
		[-1, 0],
		[Number.NaN, 0],
		["1", 0],
		[0.7, 0.7],
	]) {
		agent.audioLevel = input;
		speakers(agent);
		client.emit("clientBotAudioLevel", input);
		check(a, "speaking", expected);
		check(b, "speaking", expected);
	}
	await new Promise((resolve) => setTimeout(resolve, 600));
	check(a, "speaking");
	check(b, "speaking");
	stopA();
	stopB();
});
