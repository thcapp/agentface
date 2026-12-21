/**
 * @agentface/client — Control an Agentface from any agent.
 *
 * Works with both self-hosted Bun server and Cloudflare edge server.
 *
 * Usage:
 * ```ts
 * import { AgentFaceClient } from "@agentface/client";
 * const face = new AgentFaceClient("https://face.example.com", { apiKey: "secret" });
 * await face.setState({ state: "thinking", emotion: "happy" });
 * await face.setState({ state: "speaking", amplitude: 0.7, text: "Hello!" });
 * await face.reset();
 * ```
 */

export interface StateUpdate {
	state?: string;
	emotion?: string;
	/** Second emotion to mix in, weighted by emotionBlend (0-1). */
	emotionSecondary?: string;
	emotionBlend?: number;
	/** Strength of the emotion, 0-1. */
	intensity?: number;
	/** Completion of working or loading, 0-1, or null for unknown. */
	progress?: number | null;
	amplitude?: number;
	lookAt?: { x: number; y: number };
	color?: string | null;
	winkLeft?: number;
	winkRight?: number;
	text?: string | null;
	textDuration?: number;
	detail?: string | null;
	type?: "state" | "reset";
}

export interface SpeakOptions extends Omit<StateUpdate, "type" | "text"> {
	/** Set true only if you will send audio for this line with sendAudio(). Default false. */
	expectAudio?: boolean;
}

/** How viewers switch for one timed appearance, including the return. */
export interface AppearanceTransition {
	style: "cut" | "blend" | "trace";
	/** Milliseconds, 0 to 2000. Omit for 560; zero always cuts. */
	ms?: number;
}

export interface StateResult {
	ok: boolean;
	/** Fields the face could not use, such as a misspelled name. Absent when all were fine. */
	ignored?: string[];
}

export interface SpeakResult extends StateResult {
	/** Identifies this line. Pass it to sendAudio() and audioDone(). */
	seq: number;
}

export interface ClientOptions {
	/** API key for authenticated endpoints. */
	apiKey?: string;
	/** Request timeout in ms (default 5000). */
	timeout?: number;
}

export class AgentFaceClient {
	private baseUrl: string;
	private apiKey: string | null;
	private timeout: number;

	constructor(baseUrl: string, options: ClientOptions = {}) {
		// Normalize: strip trailing slash
		this.baseUrl = baseUrl.replace(/\/+$/, "");
		this.apiKey = options.apiKey ?? null;
		this.timeout = options.timeout ?? 5000;
	}

	/** Push a partial state update. Fire-and-forget friendly. */
	async setState(update: StateUpdate): Promise<StateResult> {
		return await this.post("/api/state", update) as StateResult;
	}

	/** Borrow a catalog character for 1 to 3600 seconds without changing the saved look. */
	async holdFace(pack: string, holdSeconds: number, transition?: AppearanceTransition): Promise<{ ok: boolean }> {
		return await this.post("/api/state", { type: "appearance", pack, holdSeconds, transition }) as { ok: boolean };
	}

	/** Reset face to defaults. */
	async reset(): Promise<{ ok: boolean }> {
		return this.setState({ type: "reset" });
	}

	/** Get current face state. */
	async getState(): Promise<Record<string, unknown>> {
		return this.get("/api/state");
	}

	/** Get server health. */
	async health(): Promise<Record<string, unknown>> {
		return this.get("/health");
	}

	/** Start a new line of speech. Viewers drop any audio left from the previous one. */
	async speak(text: string, options: SpeakOptions = {}): Promise<SpeakResult> {
		return await this.post("/api/speak", { expectAudio: false, ...options, text }) as SpeakResult;
	}

	/** Send one base64 WAV chunk for the line started by speak(). */
	async sendAudio(base64Wav: string, seq: number): Promise<SpeakResult> {
		return await this.post("/api/audio", { data: base64Wav, seq }) as SpeakResult;
	}

	/** Tell viewers that no more audio follows for this line. */
	async audioDone(seq: number): Promise<SpeakResult> {
		return await this.post("/api/audio-done", { seq }) as SpeakResult;
	}

	// --- Convenience methods ---

	/** Set face to thinking state. */
	async thinking(emotion?: string): Promise<{ ok: boolean }> {
		return this.setState({ state: "thinking", emotion: emotion ?? undefined });
	}

	/** Set the speaking state directly. Use speak() for a new line. */
	async speaking(text?: string, amplitude = 0.6): Promise<{ ok: boolean }> {
		return this.setState({ state: "speaking", amplitude, text: text ?? undefined });
	}

	/** Set face to idle. */
	async idle(): Promise<{ ok: boolean }> {
		return this.setState({ state: "idle", amplitude: 0 });
	}

	/** Set face to listening. */
	async listening(): Promise<{ ok: boolean }> {
		return this.setState({ state: "listening" });
	}

	// --- HTTP helpers ---

	private async post(path: string, body: unknown): Promise<unknown> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeout);
		try {
			const res = await fetch(`${this.baseUrl}${path}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
				},
				body: JSON.stringify(body),
				signal: controller.signal,
			});
			if (!res.ok) {
				const { error, ignored } = await res.json().catch(() => ({})) as { error?: string; ignored?: string[] };
				const reason = error ? ` (${error}${ignored?.length ? `: ${ignored.join(", ")}` : ""})` : "";
				throw new Error(`Agentface API error: ${res.status} ${res.statusText}${reason}`);
			}
			return await res.json();
		} finally {
			clearTimeout(timer);
		}
	}

	private async get(path: string): Promise<Record<string, unknown>> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeout);
		try {
			const res = await fetch(`${this.baseUrl}${path}`, {
				signal: controller.signal,
			});
			if (!res.ok) {
				throw new Error(`Agentface API error: ${res.status} ${res.statusText}`);
			}
			return await res.json() as Record<string, unknown>;
		} finally {
			clearTimeout(timer);
		}
	}
}

/** The original name, kept so existing code keeps working. */
export const OpenFaceClient = AgentFaceClient;
export type OpenFaceClient = AgentFaceClient;
