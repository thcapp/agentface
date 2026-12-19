/**
 * What a face is doing now, kept so the room can sleep.
 *
 * Cloudflare bills a room for the time it is in memory, and drops everything in
 * memory when it sleeps. So the live state is saved, and the idle and sleep
 * deadlines share the room's one alarm. A setTimeout would keep the room awake.
 */

import type { Hold } from "@agentface/server/appearance";
import { PlaybackClock, type LineRelease } from "@agentface/server/audio";
import { createDefaultState } from "@agentface/server/state";
import type { FaceStateData } from "@agentface/server/state";

type RoomHold = Hold & { username: string };

interface Saved {
	hold?: RoomHold | null;
	state: FaceStateData;
	audioSeq: number;
	audioEndsAt: number;
	release?: LineRelease | null;
	idleAt: number | null;
	sleepAt: number | null;
	socketLed: boolean;
}

const KEY = "live";
/** How far the idle deadline may move before it is worth a write. */
const DEADLINE_SLACK_MS = 1000;

export class LiveState {
	current = createDefaultState();
	audioSeq = 0;
	hold: RoomHold | null = null;
	playback = new PlaybackClock();
	idleAt: number | null = null;
	sleepAt: number | null = null;
	/** The last agent in control used a socket, so losing the socket means losing the agent. */
	socketLed = false;

	private storage: DurableObjectStorage;
	private alarmAt: number | null = null;
	private savedPose = this.pose();
	private savedIdleAt: number | null = null;

	constructor(storage: DurableObjectStorage) {
		this.storage = storage;
	}

	async load(): Promise<void> {
		const saved = await this.storage.get<Saved>(KEY);
		this.alarmAt = await this.storage.getAlarm();
		if (!saved) return;
		this.current = { ...createDefaultState(), ...saved.state };
		this.audioSeq = saved.audioSeq;
		this.hold = saved.hold ?? null;
		this.playback = new PlaybackClock(saved.audioEndsAt, saved.release);
		this.idleAt = this.savedIdleAt = saved.idleAt;
		this.sleepAt = saved.sleepAt;
		this.socketLed = saved.socketLed;
		this.savedPose = this.pose();
	}

	/** Back to an unused face. */
	reset(): void {
		this.current = createDefaultState();
		this.playback.restart();
		this.hold = null;
		this.idleAt = null;
		this.ledBy("http");
	}

	/** An agent has taken control. A socket it left behind no longer matters. */
	ledBy(source: "socket" | "http"): void {
		this.socketLed = source === "socket";
		this.sleepAt = null;
	}

	/** The alarm has gone off and is no longer set. */
	alarmFired(): void {
		this.alarmAt = null;
	}

	/** Call after every change, once the one-off text has been sent and cleared. */
	async save(): Promise<void> {
		const writes: Promise<void>[] = [];
		const pose = this.pose();
		const moved = this.idleAt === null || this.savedIdleAt === null
			? this.idleAt !== this.savedIdleAt
			: Math.abs(this.idleAt - this.savedIdleAt) >= DEADLINE_SLACK_MS;
		if (pose !== this.savedPose || moved) {
			const saved: Saved = {
				hold: this.hold,
				release: this.playback.release,
				// Movement is saved at rest: a value caught mid-word would stick after waking.
				state: { ...this.current, amplitude: 0, lookAt: { x: 0, y: 0 } }, audioSeq: this.audioSeq, audioEndsAt: this.playback.endsAt,
				idleAt: this.idleAt, sleepAt: this.sleepAt, socketLed: this.socketLed,
			};
			this.savedPose = pose;
			this.savedIdleAt = this.idleAt;
			writes.push(this.storage.put(KEY, saved));
		}
		// An alarm that is early just rings and is set again. Moving it on every
		// update would cost a write each time.
		const next = Math.min(this.hold?.until ?? Infinity, this.idleAt ?? Infinity, this.sleepAt ?? Infinity);
		if (next < (this.alarmAt ?? Infinity)) {
			this.alarmAt = next;
			writes.push(this.storage.setAlarm(next));
		}
		await Promise.all(writes);
	}

	/** Everything worth a write. Lip and eye movement is replaced many times a second. */
	private pose(): string {
		const { amplitude, lookAt, _ts, ...pose } = this.current;
		// A line may be shorter than the ordinary deadline write slack.
		const line = this.playback.release && [this.playback.release, this.playback.endsAt];
		return JSON.stringify([pose, this.hold, this.audioSeq, line, this.sleepAt, this.socketLed]);
	}
}
