import { dressFace, FaceRenderer, parseBodyChoice, STATES, EMOTIONS, withBody } from "@agentface/renderer";
import type { AppearanceTransition, FaceDefinition, FaceEmotion, FaceState, StateUpdate, StyleVariant, Viseme } from "@agentface/renderer";
import { parsePackRef } from "@agentface/renderer/pack-resolver";
import { BUILTIN_FACES } from "./builtin-faces.js";
import { observeLevels } from "./lip-sync.js";
import { TEXT_FRAME_MS, textLevels } from "./text-mouth.js";
import { ShapeOutline, isDisplayShape, shapeFit } from "./shapes.js";

/**
 * Build the shadow DOM template programmatically (no innerHTML).
 * This is static, known-safe content — no user input involved.
 */
function createShadowContent(): DocumentFragment {
	const frag = document.createDocumentFragment();
	const style = document.createElement("style");
	style.textContent = [
		":host { display: block; width: 100%; height: 100%; overflow: hidden; position: relative; }",
		"canvas { display: block; width: 100%; height: 100%; touch-action: none; }",
		".text-overlay {" +
			"position: absolute; bottom: 8%; left: 50%; transform: translateX(-50%);" +
			"max-width: 88%; padding: 6px 14px; border-radius: 10px;" +
			"background: rgba(0,0,0,0.55); color: #fff;" +
			"font: 500 clamp(12px, 2.5vw, 18px)/1.35 system-ui, sans-serif;" +
			"text-align: center; pointer-events: none;" +
			"opacity: 0; transition: opacity 0.25s ease;" +
			"word-break: break-word; z-index: 1;" +
		"}",
		".text-overlay.visible { opacity: 1; }",
		':host([captions="off"]) .text-overlay { display: none; }',
	].join("\n");
	const canvas = document.createElement("canvas");
	const textOverlay = document.createElement("div");
	textOverlay.className = "text-overlay";
	textOverlay.setAttribute("aria-hidden", "true");
	frag.appendChild(style);
	frag.appendChild(canvas);
	frag.appendChild(textOverlay);
	return frag;
}

/** Ten minutes of a loudness track, the longest clip a relay accepts. */
const MAX_LEVELS = 12_000;
const AUDIO_UNLOCK_MS = 1500;
type WavSlot = { buffer?: AudioBuffer; silent?: boolean };

// ResizeObserver watches CSS boxes, not the display they are on. Share one
// resolution query across faces and re-arm it for each new (even fractional) DPR.
const densityListeners = new Set<() => void>();
let density = 0;
let resolution: MediaQueryList | null = null;
let densityTimer: number;

function checkDensity(): void {
	const next = window.devicePixelRatio || 1;
	if (!densityListeners.size || next === density) return;
	density = next;
	resolution?.removeEventListener("change", checkDensity);
	resolution = window.matchMedia(`(resolution: ${density}dppx)`);
	resolution.addEventListener("change", checkDensity);
	for (const notify of densityListeners) notify();
}

function observeDensity(notify: () => void): () => void {
	densityListeners.add(notify);
	if (densityListeners.size === 1) {
		checkDensity();
		window.addEventListener("resize", checkDensity);
		document.addEventListener("visibilitychange", checkDensity);
		// Some display switches change DPR without either event. Probe once
		// per second per visible page, never per face or animation frame.
		densityTimer = window.setInterval(() => { if (!document.hidden) checkDensity(); }, 1000);
	}
	return () => {
		densityListeners.delete(notify);
		if (densityListeners.size) return;
		window.clearInterval(densityTimer);
		window.removeEventListener("resize", checkDensity);
		document.removeEventListener("visibilitychange", checkDensity);
		resolution?.removeEventListener("change", checkDensity);
		resolution = null;
		density = 0;
	};
}

export class OpenFaceElement extends HTMLElement {
	static get observedAttributes() {
		return ["state", "emotion", "amplitude", "look-x", "look-y", "color", "face", "outfit", "body", "round-head", "server", "style-variant", "shape", "audio-enabled", "volume", "debug-overlay", "tts", "tts-voice", "tts-rate", "tts-pitch"];
	}

	private renderer: FaceRenderer | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private outline: ShapeOutline | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private stopDensity: (() => void) | null = null;
	private canvasWidth = 0;
	private canvasHeight = 0;
	private visibilityObserver: IntersectionObserver | null = null;
	private serverUrl: string | null = null;
	private ws: WebSocket | null = null;
	private wsRetryDelay = 1000;
	private wsRetryTimer: ReturnType<typeof setTimeout> | null = null;
	private wsPingTimer: ReturnType<typeof setInterval> | null = null;
	private wsPong: { deadline: number; timer: ReturnType<typeof setTimeout> } | null = null;
	private reducedMotionMql: MediaQueryList | null = null;
	private faceLoadRequestId = 0;
	private baseDefinition: FaceDefinition | null = null;
	private usingInlineFace = false;
	private beforeHold: { pack: string | FaceDefinition; outfit: string | null } | null = null;
	private incomingAppearance?: AppearanceTransition;
	private faceDefCache = new Map<string, FaceDefinition>();
	private static sharedFaceCache = new Map<string, FaceDefinition>();
	private static manifests = new Map<string, Promise<Map<string, string>>>();
	private static faceRequests = new Map<string, Promise<FaceDefinition | null>>();

	// Text overlay
	private textOverlay: HTMLDivElement | null = null;
	private textHideTimer: ReturnType<typeof setTimeout> | null = null;

	// Built-in TTS (browser SpeechSynthesis)
	private ttsEnabled = false;
	private ttsActivated = false;
	private ttsSpeaking = false;
	private ttsUtterance: SpeechSynthesisUtterance | null = null;
	private ttsLastText = "";
	private ttsPendingText = "";
	/**
	 * Audio playback lifecycle. A sequence announcement is a claim that audio *may*
	 * follow — it is not proof any exists, so it must not permanently silence TTS.
	 *   idle    - nothing expected
	 *   pending - sequence announced, waiting for a first playable chunk (bounded)
	 *   active  - real audio arrived; external audio outranks TTS
	 *   failed  - the bounded wait elapsed with no audio; TTS fallback is allowed
	 */
	private audioPhase: "idle" | "pending" | "active" | "failed" = "idle";
	private audioPendingTimer: ReturnType<typeof setTimeout> | null = null;
	/** Bounded wait for a first chunk before falling back to TTS. */
	private audioPendingTimeoutMs = 1500;
	/** Text held while pending, spoken only if the audio never turns up. */
	private audioDeferredText: string | null = null;
	private audioAuthoritative = false;

	// Audio playback system
	private detachLevels: (() => void) | null = null;
	private audioEnabled = false;
	private audioCtx: AudioContext | null = null;
	private cancelAudioUnlock: (() => void) | null = null;
	private gainNode: GainNode | null = null;
	private analyserNode: AnalyserNode | null = null;
	// Reserve a slot on arrival: a later decode may be ready before the first one.
	private audioQueue: WavSlot[] = [];
	private audioSource: AudioBufferSourceNode | null = null;
	private get audioPlaying(): boolean { return this.audioSource !== null; }
	private audioSeq = 0;
	private audioStreamEnded = false;
	private audioRafId: number | null = null;
	// A face that keeps its voice private sends a loudness track instead: one level
	// every levelFrameMs, enough to move the mouth without the recording.
	private levelTrack: number[] = [];
	private levelFrameMs = 50;
	private levelStartedAt = 0;
	private levelRafId: number | null = null;
	/** The relay said no audio follows for this line, so its mouth may move from the text. */
	private textLine = false;
	/** The track now playing is that text rhythm. Anything real replaces it. */
	private textMouth = false;
	/** The browser refused sound for this line, so all of it plays silently. */
	private lineMuted = false;
	/** At least one WAV or level track belongs to the current line. */
	private audioLineReceived = false;
	private volumeValue = 0.8;
	private readonly maxAudioQueue = 120;

	constructor() {
		super();
		this.attachShadow({ mode: "open" });
		const content = createShadowContent();
		this.canvas = content.querySelector("canvas");
		this.textOverlay = content.querySelector(".text-overlay");
		this.shadowRoot!.appendChild(content);
	}

	// --- Lifecycle ---

	connectedCallback() {
		if (!this.canvas) return;

		// Screen reader support
		this.setAttribute("role", "img");
		this.setAttribute("aria-live", "polite");
		this.updateAriaLabel();

		// Reactive reduced-motion: listen for changes instead of checking once
		this.reducedMotionMql = window.matchMedia("(prefers-reduced-motion: reduce)");
		const reducedMotion = this.reducedMotionMql.matches;
		this.reducedMotionMql.addEventListener("change", this.onReducedMotionChange);

		this.renderer = new FaceRenderer({
			canvas: this.canvas,
			style: this.paintStyle(),
			reducedMotion,
			debugOverlay: this.hasAttribute("debug-overlay"),
			saveFrames: true,
		});

		this.renderer.onStateChanged((state, prev) => {
			this.updateAriaLabel();
			this.dispatchEvent(new CustomEvent("face-state-change", {
				bubbles: true, composed: true,
				detail: { state, previousState: prev },
			}));
		});

		this.outline = new ShapeOutline(this, this.canvas, () => ({
			level: this.renderer?.getState().amplitude ?? 0,
			// "minimal" asks for a transparent background, so only the clipping applies.
			color: this.getAttribute("style-variant") === "minimal" ? "" : this.renderer?.backgroundColor ?? "",
		}));
		this.outline.setReducedMotion(reducedMotion);
		this.applyShape();
		this.resizeObserver = new ResizeObserver(() => this.resize());
		this.resizeObserver.observe(this);
		this.stopDensity = observeDensity(() => this.resizeBacking());
		// Painting is the expensive part, so skip it while the face is scrolled out of view.
		// The margin gets a face painted just before it scrolls in.
		if (typeof IntersectionObserver !== "undefined") {
			this.visibilityObserver = new IntersectionObserver(
				(entries) => {
					const visible = entries[entries.length - 1].isIntersecting;
					this.renderer?.setVisible(visible);
					this.outline?.setVisible(visible);
				},
				{ rootMargin: "200px" },
			);
			this.visibilityObserver.observe(this);
		}

		this.renderer.start();

		window.addEventListener("message", this.onMessage);
		document.addEventListener("visibilitychange", this.onVisibilityChange);

		if (this.serverUrl) this.wsConnect();

		// Apply initial attributes that were set before renderer existed
		const initState = this.getAttribute("state");
		const initEmotion = this.getAttribute("emotion");
		const initAmplitude = this.getAttribute("amplitude");
		if (initState || initEmotion || initAmplitude) {
			const update: Record<string, unknown> = {};
			if (initState) update.state = initState;
			if (initEmotion) update.emotion = initEmotion;
			if (initAmplitude) update.amplitude = parseFloat(initAmplitude);
			this.renderer.setState(update as any);
		}

		const face = this.selectedFace;
		if (typeof face === "string") this.loadFace(face);
		else if (face) this.applyDefinition(face);
		else if (this.getAttribute("outfit") || this.getAttribute("body")) this.loadFace("default");
	}

	disconnectedCallback() {
		this.detachLevels?.();
		this.renderer?.stop();
		this.renderer = null;
		this.outline?.set(null);
		this.outline = null;

		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.stopDensity?.();
		this.stopDensity = null;
		this.visibilityObserver?.disconnect();
		this.visibilityObserver = null;

		this.reducedMotionMql?.removeEventListener("change", this.onReducedMotionChange);
		this.reducedMotionMql = null;

		document.removeEventListener("click", this.ttsActivate);
		document.removeEventListener("touchstart", this.ttsActivate);
		document.removeEventListener("keydown", this.ttsActivate);

		window.removeEventListener("message", this.onMessage);
		document.removeEventListener("visibilitychange", this.onVisibilityChange);

		this.wsDisconnect();
		this.audioCtx?.close().catch(() => {});
		this.audioCtx = null;
		this.gainNode = null;
		this.analyserNode = null;
	}

	attributeChangedCallback(name: string, _oldVal: string | null, newVal: string | null) {
		switch (name) {
			case "state":
				if (newVal && STATES.includes(newVal as FaceState)) {
					this.yieldMouth({ state: newVal as FaceState });
					this.renderer?.setState({ state: newVal as FaceState });
				}
				break;
			case "emotion":
				if (newVal && EMOTIONS.includes(newVal as FaceEmotion)) {
					this.renderer?.setState({ emotion: newVal as StateUpdate["emotion"] });
					this.updateAriaLabel();
				}
				break;
			case "amplitude":
				this.amplitude = Number.parseFloat(newVal || "0");
				break;
			case "look-x":
				this.renderer?.setState({ lookAt: { x: parseFloat(newVal || "0"), y: this.renderer?.getState().lookY ?? 0 } });
				break;
			case "look-y":
				this.renderer?.setState({ lookAt: { x: this.renderer?.getState().lookX ?? 0, y: parseFloat(newVal || "0") } });
				break;
			case "color":
				this.renderer?.setState({ color: newVal || null });
				break;
			case "outfit":
			case "body":
			case "round-head":
				if (this.incomingAppearance) break; // Apply the new outfit and pack together.
				if (this.renderer && this.baseDefinition) this.applyDefinition(this.baseDefinition);
				else if (this.renderer && !this.getAttribute("face")) this.loadFace("default");
				break;
			case "face":
				// Attributes written in the page arrive before connectedCallback, which loads them.
				this.usingInlineFace = false;
				this.beforeHold = null;
				if (newVal && this.renderer) this.loadFace(newVal, this.incomingAppearance);
				break;
			case "server":
				this.serverUrl = newVal || null;
				if (this.isConnected) {
					this.wsDisconnect();
					if (this.serverUrl) this.wsConnect();
				}
				break;
			case "style-variant":
				this.renderer?.setStyle(this.paintStyle());
				break;
			case "shape":
				if (this.renderer) this.applyShape();
				break;
			case "audio-enabled":
				this.audioEnabled = newVal !== null && newVal !== "false";
				if (!this.audioEnabled) this.cancelAudioUnlock?.();
				break;
			case "volume":
				this.volumeValue = Math.max(0, Math.min(1, parseFloat(newVal || "0.8")));
				if (!this.volumeValue) this.cancelAudioUnlock?.();
				if (this.gainNode) this.gainNode.gain.value = this.volumeValue;
				break;
			case "debug-overlay":
				this.renderer?.setDebugOverlay(newVal !== null && newVal !== "false");
				break;
			case "tts":
				this.ttsEnabled = newVal !== null && newVal !== "false";
				break;
			case "tts-voice":
			case "tts-rate":
			case "tts-pitch":
				// Read on demand when speaking
				break;
		}
	}

	// --- Public JS API ---

	get state(): string { return this.renderer?.getState().state ?? "idle"; }
	set state(v: string) {
		if (STATES.includes(v as FaceState)) {
			this.yieldMouth({ state: v as FaceState });
			this.renderer?.setState({ state: v as FaceState });
			this.setAttribute("state", v);
		}
	}

	get emotion(): string { return this.renderer?.getState().emotion ?? "neutral"; }
	set emotion(v: string) {
		if (EMOTIONS.includes(v as FaceEmotion)) {
			this.renderer?.setState({ emotion: v as StateUpdate["emotion"] });
			this.setAttribute("emotion", v);
		}
	}

	/** Live playback only: set after connection. Uses amplitude without replacing the expression. */
	set articulating(value: boolean) {
		this.renderer?.setArticulation(value);
	}
	get articulating(): boolean { return !!this.renderer?.getState().articulating; }

	/** Local Storybook lip sync. Set after entering Speaking or enabling articulation. */
	get viseme(): Viseme | null { return this.renderer?.getState().viseme ?? null; }
	set viseme(value: Viseme | null) {
		this.renderer?.setViseme(value);
		// The renderer skips a shape this face cannot draw.
		if (this.viseme) this.stopTextMouth();
	}

	/** The live wink controls use the same 0-1 range as a state update. */
	get winkLeft(): number { return this.renderer?.getState().winkLeft ?? 0; }
	set winkLeft(v: number) { this.renderer?.setState({ winkLeft: v }); }
	get winkRight(): number { return this.renderer?.getState().winkRight ?? 0; }
	set winkRight(v: number) { this.renderer?.setState({ winkRight: v }); }

	get amplitude(): number { return this.renderer?.getState().amplitude ?? 0; }
	set amplitude(v: number) {
		this.stopTextMouth();
		this.renderer?.setState({ amplitude: v });
	}

	/** Follow an existing local source. Playback, activation and speech pose stay with the caller. */
	attachLipSync(source: AudioNode): () => void;
	attachLipSync(source: MediaStream, context: AudioContext): () => void;
	attachLipSync(source: AudioNode | MediaStream, context?: AudioContext): () => void {
		if (!this.isConnected || !this.renderer) throw new Error("Connect the face before attaching audio");
		let last: number | null = null;
		const detach = observeLevels(source, context, level => {
			if (this.audioPhase === "active" || this.ttsUtterance) {
				last = null;
				return;
			}
			// Release only our own sample while awaiting a relay line or an explicit shape.
			if (level === null || this.audioAuthoritative || this.viseme || (this.state !== "speaking" && !this.articulating)) {
				if (last !== null && this.amplitude === last) this.amplitude = 0;
				last = null;
			} else {
				last = level;
				this.amplitude = level;
			}
		}, () => { this.detachLevels = null; });
		this.detachLevels?.();
		this.detachLevels = detach;
		this.stopTextMouth();
		return detach;
	}

	get lookAt(): { x: number; y: number } {
		const s = this.renderer?.getState();
		return { x: s?.lookX ?? 0, y: s?.lookY ?? 0 };
	}
	set lookAt(v: { x: number; y: number }) {
		this.renderer?.setState({ lookAt: v });
	}

	/** Show text overlay. Pass null to hide. */
	setText(text: string | null, duration?: number): void {
		this.showText(text, duration);
	}

	get connected(): boolean {
		return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
	}

	/** Load a face definition object directly. */
	loadFaceDefinition(def: FaceDefinition, transition?: AppearanceTransition): void {
		this.faceLoadRequestId++;
		this.applyDefinition(def, transition);
		this.usingInlineFace = true;
		this.beforeHold = null;
		this.setAttribute("loaded-face", "custom");
	}

	// A direct load supersedes the page's face attribute without rewriting it.
	private get selectedFace(): string | FaceDefinition | null {
		if (this.usingInlineFace) return this.baseDefinition;
		return this.getAttribute("face") || this.baseDefinition;
	}

	private applyDefinition(def: FaceDefinition, transition?: AppearanceTransition): void {
		// Choices apply to a copy, so removing an attribute restores the pack exactly.
		const choice = parseBodyChoice(this.getAttribute("body"));
		const flag = this.getAttribute("round-head");
		const roundHead = flag === null ? undefined : flag !== "false";
		const dressed = choice === "pack" && flag === null ? def : withBody(def, choice, { roundHead });
		const outfit = this.getAttribute("outfit");
		this.renderer?.loadFace(outfit ? dressFace(dressed, outfit) : dressed, transition);
		this.baseDefinition = def;
	}

	private applyAppearance(data: Record<string, unknown>): void {
		const transition = data.transition as AppearanceTransition | undefined;
		// An unconfigured local relay has no way of knowing this screen's URL,
		// outfit or inline character. A second hold must not replace the first origin.
		if (data.pack === null) {
			if (!this.beforeHold) return;
			data = this.beforeHold;
		}
		const ref = parsePackRef(data.pack);
		if (!ref || ref.kind === "gallery") return;
		// Both selection paths clear a pending return. Keep it only for temporary changes.
		const origin = typeof data.holdSeconds === "number" ? this.beforeHold ?? {
			pack: this.selectedFace ?? "default",
			outfit: this.getAttribute("outfit"),
		} : null;
		// Attribute callbacks run synchronously. Capture the choice in the load
		// request itself so a late network result cannot borrow another swap's style.
		this.incomingAppearance = transition ?? { style: "cut" };
		try {
			if (typeof data.outfit === "string") this.setAttribute("outfit", data.outfit);
			else this.removeAttribute("outfit");
			if (ref.kind === "builtin") {
				this.setAttribute("face", ref.id);
			} else {
				this.removeAttribute("face");
				this.loadFaceDefinition(ref.pack, transition);
			}
		} finally {
			this.incomingAppearance = undefined;
		}
		this.beforeHold = origin;
	}

	// --- Face Loading ---

	private async loadFace(name: string, transition?: AppearanceTransition): Promise<void> {
		const requestId = ++this.faceLoadRequestId;
		const embedded = BUILTIN_FACES[name];
		if (embedded) {
			if (requestId !== this.faceLoadRequestId) return;
			this.faceDefCache.set(name, embedded);
			OpenFaceElement.sharedFaceCache.set(name, embedded);
			this.applyDefinition(embedded, transition);
			this.setAttribute("loaded-face", name);
			return;
		}
		const cached = this.faceDefCache.get(name);
		if (cached) {
			if (requestId !== this.faceLoadRequestId) return;
			this.applyDefinition(cached, transition);
			this.setAttribute("loaded-face", name);
			return;
		}
		const sharedCached = OpenFaceElement.sharedFaceCache.get(name);
		if (sharedCached) {
			if (requestId !== this.faceLoadRequestId) return;
			this.faceDefCache.set(name, sharedCached);
			this.applyDefinition(sharedCached, transition);
			this.setAttribute("loaded-face", name);
			return;
		}

		const def = await OpenFaceElement.fetchFace(name);
		// Ignore stale async responses from older face selections.
		if (requestId !== this.faceLoadRequestId) return;
		if (def) {
			this.faceDefCache.set(name, def);
			this.applyDefinition(def, transition);
			this.setAttribute("loaded-face", name);
			return;
		}

		// Never leave stale previous-pack geometry active after a failed fetch.
		if (name !== "default") {
			await this.loadFace("default", transition);
			return;
		}
		console.warn(`[agentface] Failed to load face "${name}"`);
		this.renderer?.resetFace();
		this.setAttribute("loaded-face", "default");
	}

	/** Faces asking for the same definition at the same time share one download. */
	private static fetchFace(name: string): Promise<FaceDefinition | null> {
		let request = OpenFaceElement.faceRequests.get(name);
		if (!request) {
			request = OpenFaceElement.findFace(name).finally(() => OpenFaceElement.faceRequests.delete(name));
			OpenFaceElement.faceRequests.set(name, request);
		}
		return request;
	}

	private static async findFace(name: string): Promise<FaceDefinition | null> {
		// Prefer the collection shipped beside this module. Only consult the
		// embedding page for a missing face, using that folder's own manifest.
		const folders = new Set<string>();
		for (const base of [import.meta.url, document.baseURI]) {
			try {
				folders.add(new URL("faces/", base).href);
			} catch { /* Inline data and blob modules may have no relative URLs. */ }
		}

		for (const folder of folders) {
			let manifest = OpenFaceElement.manifests.get(folder);
			if (!manifest) {
				manifest = OpenFaceElement.readManifest(folder);
				OpenFaceElement.manifests.set(folder, manifest);
			}
			const mapped = (await manifest).get(name);
			const files = mapped ? [mapped] : [`${name}.face.json`, `community/${name}.face.json`];
			for (const file of files) {
				try {
					const res = await fetch(folder + file, { cache: "no-store" });
					if (!res.ok) continue;
					const def = await res.json() as FaceDefinition;
					OpenFaceElement.sharedFaceCache.set(name, def);
					return def;
				} catch { /* Try the next location. */ }
			}
		}
		return null;
	}

	private static async readManifest(folder: string): Promise<Map<string, string>> {
		const files = new Map<string, string>();
		try {
			const res = await fetch(folder + "index.json", { cache: "no-store" });
			if (!res.ok) return files;
			const manifest = await res.json() as { official?: unknown; community?: unknown };
			for (const entries of [manifest.official, manifest.community]) {
				if (!Array.isArray(entries)) continue;
				for (const entry of entries) {
					const id = entry?.id;
					const file = entry?.file;
					if (typeof id === "string" && id && typeof file === "string" && file && !files.has(id)) {
						files.set(id, file);
					}
				}
			}
		} catch { /* An unpublished collection may only have loose files. */ }
		return files;
	}

	// --- Resize ---

	private resizeBacking(): void {
		// The display shape may be mid-morph. Its transform is presentation
		// only; use the last logical size without rewriting the inline styles.
		this.renderer?.resize(this.canvasWidth, this.canvasHeight);
	}

	private resize(): void {
		const rect = this.getBoundingClientRect();
		const shape = this.getAttribute("shape");
		if (isDisplayShape(shape) && this.canvas) {
			// Draw the face at its final size inside the outline, so its lines stay sharp.
			const side = Math.max(1, Math.round(Math.min(rect.width, rect.height) * shapeFit(shape)));
			const left = (rect.width - side) / 2;
			const top = (rect.height - side) / 2;
			this.canvas.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${side}px;height:${side}px`;
			this.canvasWidth = side;
			this.canvasHeight = side;
		} else {
			if (this.canvas) this.canvas.style.cssText = "";
			this.canvasWidth = rect.width;
			this.canvasHeight = rect.height;
		}
		this.resizeBacking();
		this.outline?.resize(rect.width, rect.height);
		// Flag small sizes so face packs can simplify rendering
		if (rect.width < 128 || rect.height < 128) {
			this.setAttribute("data-small", "");
		} else {
			this.removeAttribute("data-small");
		}
	}

	/** Inside a shape the host paints the background, so the canvas holds only the face. */
	private paintStyle(): StyleVariant {
		if (isDisplayShape(this.getAttribute("shape"))) return "minimal";
		return (this.getAttribute("style-variant") || "classic") as StyleVariant;
	}

	private applyShape(): void {
		const shape = this.getAttribute("shape");
		this.renderer?.setStyle(this.paintStyle());
		this.resize();
		this.outline?.set(isDisplayShape(shape) ? shape : null);
	}

	// --- Accessibility ---

	private updateAriaLabel(): void {
		const state = this.renderer?.activeState ?? this.getAttribute("state") ?? "idle";
		const emotion = this.renderer?.getState().emotion ?? this.getAttribute("emotion") ?? "neutral";
		this.setAttribute("aria-label", `Face: ${state}, feeling ${emotion}`);
	}

	private onReducedMotionChange = (e: MediaQueryListEvent): void => {
		this.renderer?.setReducedMotion(e.matches);
		this.outline?.setReducedMotion(e.matches);
		if (e.matches) this.stopTextMouth();
	};

	// --- postMessage support ---

	/**
	 * Any page that can reach this window can post to it, including ads and other
	 * frames. So messages are ignored unless the page lists the sender's origin in
	 * `message-origin` (space-separated, exact origins).
	 */
	private onMessage = (e: MessageEvent): void => {
		const trusted = (this.getAttribute("message-origin") ?? "").split(/\s+/).filter(Boolean);
		if (!trusted.includes(e.origin)) return;
		try {
			const data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
			if (data?.type === "face-state") this.applyPageState(data);
		} catch { /* ignore */ }
	};

	private applyPageState(data: StateUpdate): void {
		this.yieldMouth(data);
		this.renderer?.setState(data);
		if (data.state || data.emotion) this.updateAriaLabel();
		if ("text" in data) {
			const text = typeof data.text === "string" ? data.text : null;
			this.showText(text, data.textDuration);
			if (text) this.ttsSpeak(text);
		}
	}

	// --- WebSocket ---

	private wsConnect(): void {
		if (!this.serverUrl || !this.isConnected || this.ws) return;
		if (this.wsRetryTimer) clearTimeout(this.wsRetryTimer);
		this.wsRetryTimer = null;

		let socket: WebSocket;
		try {
			socket = new WebSocket(this.serverUrl);
		} catch {
			this.wsScheduleRetry();
			return;
		}
		this.ws = socket;

		socket.onopen = () => {
			if (socket !== this.ws) return;
			this.wsRetryDelay = 1000;
			this.renderer?.setDisconnected(false);
			this.wsPingTimer = setInterval(() => this.wsPing(socket), 30_000);
			this.dispatchEvent(new CustomEvent("face-connected", { bubbles: true, composed: true }));
		};

		socket.onmessage = (event) => {
			if (socket !== this.ws) return;
			try {
				const data = JSON.parse(event.data as string);
				if (data.type === "pong") {
					if (this.wsPong) clearTimeout(this.wsPong.timer);
					this.wsPong = null;
					return;
				}
				if (data.type === "appearance") return this.applyAppearance(data);
				if (data.type === "state") {
					this.renderer?.setState(data as StateUpdate);
					if (data.state || data.emotion) this.updateAriaLabel();
					if ("text" in data) {
						const text = typeof data.text === "string" ? data.text : null;
						this.showText(text, data.textDuration);
						if (text) this.ttsSpeak(text);
					}
					this.dispatchEvent(new CustomEvent("face-state-data", {
						bubbles: true,
						composed: true,
						detail: data,
					}));
				}
				// Audio messages
				this.handleAudioMessage(data);
			} catch { /* ignore */ }
		};

		socket.onclose = () => this.wsLost(socket);
	}

	private wsPing(socket: WebSocket): void {
		if (socket !== this.ws || socket.readyState === WebSocket.CONNECTING) return;
		// Timers may have been frozen during sleep. Never extend a pending probe on wake.
		if (socket.readyState !== WebSocket.OPEN || (this.wsPong && Date.now() >= this.wsPong.deadline)) {
			this.wsLost(socket);
			return;
		}
		if (this.wsPong) return;
		const wait = 15_000;
		this.wsPong = {
			deadline: Date.now() + wait,
			timer: setTimeout(() => this.wsLost(socket), wait),
		};
		// The hosted relay matches these exact bytes without waking the room.
		socket.send('{"type":"ping"}');
	}

	private wsLost(socket: WebSocket): void {
		if (socket !== this.ws) return;
		this.wsDisconnect();
		this.renderer?.setState({ state: "sleeping", emotion: "neutral" });
		this.renderer?.setDisconnected(true);
		this.updateAriaLabel();
		this.wsScheduleRetry();
		this.dispatchEvent(new CustomEvent("face-disconnected", { bubbles: true, composed: true }));
	}

	private wsScheduleRetry(): void {
		// `isConnected` is the DOM attachment property, not the socket state. Only an
		// attached element with a configured server should be reconnecting — the guard
		// was inverted, so visible components never retried and detached ones did.
		if (!this.serverUrl || !this.isConnected) return;
		if (this.wsRetryTimer) clearTimeout(this.wsRetryTimer);
		this.wsRetryTimer = setTimeout(
			() => this.wsConnect(),
			this.wsRetryDelay + this.wsRetryDelay * 0.3 * Math.random(),
		);
		this.wsRetryDelay = Math.min(this.wsRetryDelay * 1.5, 60000);
	}

	private wsDisconnect(): void {
		if (this.wsRetryTimer) clearTimeout(this.wsRetryTimer);
		if (this.wsPingTimer) clearInterval(this.wsPingTimer);
		if (this.wsPong) clearTimeout(this.wsPong.timer);
		this.wsRetryTimer = null;
		this.wsPingTimer = null;
		this.wsPong = null;
		if (this.ws) {
			this.ws.onclose = null;
			this.ws.onerror = null;
			this.ws.onmessage = null;
			this.ws.onopen = null;
			if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
				this.ws.close();
			}
			this.ws = null;
		}
		// A dropped socket may never send audio-done. Don't take its voice, captions
		// or sequence numbers into the next connection.
		this.showText(null);
		this.resetSpeech(0);
	}

	/** Interrupt, don't complete, a superseded line. Old decodes check this sequence. */
	private resetSpeech(seq: number): void {
		this.cancelAudioUnlock?.();
		this.audioSeq = seq;
		const moving = this.audioSource || this.levelTrack.length || this.ttsSpeaking;
		this.stopTts();
		this.stopAmplitudeLoop();
		if (this.audioSource) {
			this.audioSource.onended = null;
			this.audioSource.stop();
			this.audioSource = null;
		}
		this.audioQueue = [];
		this.audioStreamEnded = false;
		this.levelTrack = [];
		this.textLine = this.textMouth = this.lineMuted = false;
		this.audioLineReceived = false;
		this.stopLevelLoop();
		this.audioReleaseAuthority();
		if (moving || seq === 0) this.renderer?.setState({ amplitude: 0 });
	}

	private onVisibilityChange = (): void => {
		if (document.hidden || !this.serverUrl) return;
		if (this.ws) this.wsPing(this.ws);
		else this.wsConnect();
	};

	// --- Audio Playback ---

	private ensureAudioCtx(): void {
		if (this.audioCtx) return;
		this.audioCtx = new AudioContext();
		this.gainNode = this.audioCtx.createGain();
		this.gainNode.gain.value = this.volumeValue;
		this.analyserNode = this.audioCtx.createAnalyser();
		this.analyserNode.fftSize = 256;
		// Read the voice before the volume control: a silent overlay still lip-syncs.
		this.analyserNode.connect(this.gainNode);
		this.gainNode.connect(this.audioCtx.destination);
	}

	// Autoplay can leave resume() pending indefinitely. Give the whole blocked queue
	// one short window, not a new deadline for every chunk or gesture. If nobody taps,
	// the line plays on silently: a still mouth beside moving captions looks broken.
	private waitForAudioUnlock(ctx: AudioContext): void {
		if (this.cancelAudioUnlock) return;
		const deadline = performance.now() + AUDIO_UNLOCK_MS;
		const controller = new AbortController();
		const { signal } = controller;
		const clear = () => {
			controller.abort();
			clearTimeout(timer);
			this.cancelAudioUnlock = null;
		};
		const cancel = () => {
			clear();
			if (!this.audioQueue.length) return; // Failed decodes still drain normally.
			this.audioQueue = [];
			if (!this.levelTrack.length && !this.audioPlaying) {
				this.audioLineReceived = false;
				this.audioStreamEnded = false;
				this.audioReleaseAuthority();
			}
		};
		const playSilently = () => {
			clear();
			this.lineMuted = true;
			for (const slot of this.audioQueue) slot.silent = true;
			if (!this.audioPlaying) this.playNextChunk();
		};
		const resume = () => {
			// Policy may reject an attempt. Keep listening only until the original deadline.
			void ctx.resume().catch(() => {});
		};
		const activate = (event: Event) => {
			if (!event.isTrusted || event.defaultPrevented || this.ownerDocument.hidden) return;
			if (event instanceof KeyboardEvent && (event.repeat || !["Enter", " "].includes(event.key))) return;
			if (performance.now() >= deadline) return playSilently();
			resume();
		};
		const timer = setTimeout(playSilently, AUDIO_UNLOCK_MS);
		this.cancelAudioUnlock = cancel;
		this.addEventListener("click", activate, { signal });
		this.addEventListener("keydown", activate, { signal });
		this.ownerDocument.addEventListener("visibilitychange", () => {
			if (this.ownerDocument.hidden) cancel();
		}, { signal });
		ctx.addEventListener("statechange", () => {
			if (ctx.state === "closed") return cancel();
			if (performance.now() >= deadline) return playSilently();
			if (ctx.state !== "running") return;
			clear();
			if (!this.audioPlaying) this.playNextChunk();
		}, { signal });
		resume();
	}

	private async handleAudioChunk(base64: string): Promise<void> {
		const socket = this.ws;
		const queue = this.audioQueue;
		if (queue.length >= this.maxAudioQueue) return;
		const slot: WavSlot = {};
		queue.push(slot);
		this.audioLineReceived = true;
		try {
			this.ensureAudioCtx();
			const ctx = this.audioCtx!;
			const blocked = ctx.state === "suspended" || ctx.state === "interrupted";
			if (this.lineMuted || (blocked && !this.volumeValue)) slot.silent = true;
			else if (blocked) this.waitForAudioUnlock(ctx);

			const binary = atob(base64);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

			slot.buffer = await ctx.decodeAudioData(bytes.buffer);
		} catch {
			// Remove this slot below; later clips can still play.
		}
		// Interrupting a line replaces its whole queue, even if a socket reuses a sequence.
		if (queue !== this.audioQueue) return;
		if (!slot.buffer || socket !== this.ws) queue.splice(queue.indexOf(slot), 1);
		if (!queue.length) this.cancelAudioUnlock?.();
		if (!this.audioPlaying) this.playNextChunk();
	}

	private playNextChunk(): void {
		if (this.cancelAudioUnlock) return;
		// A source scheduled on a blocked context could sound much later on unmute.
		// Consume muted clips in arrival order using the silent viewer's clock instead.
		while (this.audioQueue[0]?.silent && this.audioQueue[0].buffer) {
			this.queueSilentWav(this.audioQueue[0].buffer);
			this.audioQueue.shift();
		}
		const buffer = this.audioQueue[0]?.buffer;
		if (!buffer) {
			if (!this.levelTrack.length) this.renderer?.setState({ amplitude: 0 });
			this.stopAmplitudeLoop();
			this.finishAudioIfDrained();
			return;
		}

		this.audioQueue.shift();
		const source = this.audioCtx!.createBufferSource();
		this.audioSource = source;
		source.buffer = buffer;
		source.connect(this.analyserNode!);
		source.onended = () => {
			if (this.audioSource !== source) return;
			this.audioSource = null;
			this.playNextChunk();
		};
		source.start();

		if (!this.audioRafId) this.startAmplitudeLoop();
	}

	private queueSilentWav(buffer: AudioBuffer): void {
		const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
		const frame = Math.max(1, Math.round(buffer.sampleRate / 20));
		const levels: number[] = [];
		for (let i = 0; i < buffer.length && levels.length < MAX_LEVELS; i += frame) {
			const end = Math.min(i + frame, buffer.length);
			let sum = 0;
			for (const channel of channels) {
				for (const sample of channel.subarray(i, end)) sum += sample * sample;
			}
			levels.push(Math.sqrt(sum / ((end - i) * channels.length)) * 3);
		}
		this.queueLevels(levels, 50);
	}

	private startAmplitudeLoop(): void {
		if (!this.analyserNode) return;
		const data = new Uint8Array(this.analyserNode.fftSize);

		const tick = () => {
			if (!this.audioPlaying && this.audioQueue.length === 0) {
				this.audioRafId = null;
				return;
			}
			this.analyserNode!.getByteTimeDomainData(data);
			// Compute RMS amplitude (0-1)
			let sum = 0;
			for (let i = 0; i < data.length; i++) {
				const v = (data[i] - 128) / 128;
				sum += v * v;
			}
			const rms = Math.sqrt(sum / data.length);
			const amplitude = Math.min(1, rms * 3); // scale up for visual impact
			this.renderer?.setState({ amplitude });

			this.audioRafId = requestAnimationFrame(tick);
		};
		this.audioRafId = requestAnimationFrame(tick);
	}

	// --- Built-in TTS ---

	// Ranked voice name patterns by quality (from readium/speech voice database)
	// veryHigh: Edge Natural voices > high: Google/Android/Apple > normal: everything else
	private static readonly TTS_VOICE_RANK: Array<[RegExp, number]> = [
		[/Natural\)/, 4],           // Edge Neural/Natural voices (veryHigh)
		[/Google.*English/, 3],     // Chrome desktop Google voices (high)
		[/\ben-/, 2],               // Any English-tagged voice (normal)
	];

	private ttsPickVoice(): SpeechSynthesisVoice | null {
		const voices = speechSynthesis.getVoices();
		if (!voices.length) return null;

		const lang = this.getAttribute("tts-voice") || navigator.language || "en";
		const langPrefix = lang.slice(0, 2).toLowerCase();

		let best: SpeechSynthesisVoice | null = null;
		let bestScore = -1;

		for (const v of voices) {
			const vLang = v.lang.toLowerCase();
			if (!vLang.startsWith(langPrefix)) continue;

			let score = 0;
			if (v.localService) score += 1; // prefer local (no network latency)
			for (const [pattern, bonus] of OpenFaceElement.TTS_VOICE_RANK) {
				if (pattern.test(v.name)) { score += bonus; break; }
			}
			if (score > bestScore) { bestScore = score; best = v; }
		}

		return best;
	}

	private ttsActivate = (): void => {
		// Warm up speechSynthesis with a silent utterance during user gesture
		const silent = new SpeechSynthesisUtterance("");
		speechSynthesis.speak(silent);
		this.ttsActivated = true;
		document.removeEventListener("click", this.ttsActivate);
		document.removeEventListener("touchstart", this.ttsActivate);
		document.removeEventListener("keydown", this.ttsActivate);
		// Speak any pending text
		if (this.ttsPendingText) {
			const text = this.ttsPendingText;
			const socket = this.ws;
			const seq = this.audioSeq;
			this.ttsPendingText = "";
			setTimeout(() => {
				if (this.isConnected && this.ws === socket && this.audioSeq === seq) this.ttsSpeak(text);
			}, 100);
		}
	};

	private ttsEnsureActivation(): void {
		if (this.ttsActivated) return;
		document.addEventListener("click", this.ttsActivate, { once: false });
		document.addEventListener("touchstart", this.ttsActivate, { once: false });
		document.addEventListener("keydown", this.ttsActivate, { once: false });
	}

	/**
	 * Route an audio protocol message through the playback lifecycle.
	 * Split out of the socket handler so the lifecycle is directly testable.
	 */
	private handleAudioMessage(data: {
		type?: string; state?: string; seq?: number; data?: string; expectAudio?: boolean;
		levels?: unknown; frameMs?: unknown; amplitude?: number; text?: string | null; textDuration?: number;
	}): void {
		if (data.type === "state" && data.state && STATES.includes(data.state as FaceState)) {
			if (data.state !== "speaking") this.cancelAudioUnlock?.();
			// This update is already applied, so keep an opening it set.
			if (data.state !== "speaking" || data.amplitude) this.stopTextMouth(data.amplitude === undefined);
			else if (this.textLine) this.startTextMouth(data.text ?? null, data.textDuration ?? 3000);
			this.textLine = false;
		}
		if (data.type === "audio-seq") {
			if (typeof data.seq === "number" && data.seq > this.audioSeq) {
				// Older senders without expectAudio could send unsequenced text first.
				const firstText = data.expectAudio === undefined && this.audioSeq === 0 ? this.ttsUtterance?.text : null;
				this.resetSpeech(data.seq);
				this.textLine = data.expectAudio === false;
				if (this.audioEnabled && data.expectAudio !== false) {
					this.audioDeferredText = firstText ?? null;
					this.audioEnterPending();
				}
			}
			return;
		}

		if (data.type === "audio" && this.audioEnabled && data.data) {
			if (typeof data.seq === "number") {
				if (data.seq < this.audioSeq) return;
				if (data.seq > this.audioSeq) this.resetSpeech(data.seq);
			}
			this.stopTextMouth();
			this.audioEnterActive();
			this.handleAudioChunk(data.data);
			return;
		}

		// Silent: a muted viewer still moves the mouth from it.
		if (data.type === "audio-level") {
			if (typeof data.seq === "number") {
				if (data.seq < this.audioSeq) return;
				if (data.seq > this.audioSeq) this.resetSpeech(data.seq);
			}
			this.stopTextMouth();
			if (this.queueLevels(data.levels, data.frameMs)) this.audioEnterActive();
			return;
		}

		if (data.type === "audio-done" && (typeof data.seq !== "number" || data.seq === this.audioSeq)) {
			this.audioStreamEnded = true;
			this.finishAudioIfDrained();
		}
	}

	/** Done and playback can finish in either order. Pending decodes still own queue slots. */
	private finishAudioIfDrained(): void {
		if (!this.audioStreamEnded || this.audioPlaying || this.audioQueue.length || this.levelTrack.length) return;
		this.audioStreamEnded = false;
		this.audioReleaseAuthority();
		if (!this.audioLineReceived) return;
		this.audioLineReceived = false;
		this.dispatchEvent(new CustomEvent("face-audio-ended", { bubbles: true, composed: true }));
	}

	private levelNow(): number {
		return performance.now();
	}

	/** Add a clip's loudness after what is still to play. Returns false for a malformed track. */
	private queueLevels(levels: unknown, frameMs: unknown): boolean {
		if (!Array.isArray(levels) || typeof frameMs !== "number" || !(frameMs >= 10 && frameMs <= 1000)) return false;
		const now = this.levelNow();
		const played = Math.floor((now - this.levelStartedAt) / this.levelFrameMs);
		if (this.levelTrack.length === 0 || played >= this.levelTrack.length) {
			this.levelTrack = [];
			this.levelStartedAt = now;
			this.levelFrameMs = frameMs;
		}
		for (const level of levels) {
			if (this.levelTrack.length >= MAX_LEVELS) break;
			this.levelTrack.push(typeof level === "number" && Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0);
		}
		this.audioLineReceived = true;
		this.startLevelLoop();
		return true;
	}

	/** Move the mouth for a line nobody voices, unless something real already moves it. */
	private startTextMouth(text: string | null, durationMs: number): void {
		if (this.detachLevels || this.ttsUtterance || this.viseme || this.articulating || this.reducedMotionMql?.matches) return;
		this.levelTrack = textLevels(text, durationMs);
		if (!this.levelTrack.length) return;
		this.textMouth = true;
		this.levelFrameMs = TEXT_FRAME_MS;
		this.levelStartedAt = this.levelNow();
		this.startLevelLoop();
	}

	/** End the rhythm and close the mouth, ready for whatever moves it next. */
	private stopTextMouth(close = true): void {
		if (!this.textMouth) return;
		this.textMouth = false;
		this.levelTrack = [];
		this.stopLevelLoop();
		if (close) this.renderer?.setState({ amplitude: 0 });
	}

	/** The page is about to leave speech or set the opening itself. Emotion or gaze alone does neither. */
	private yieldMouth({ state, amplitude }: StateUpdate): void {
		if (Number.isFinite(amplitude) || (state && state !== "speaking" && STATES.includes(state))) this.stopTextMouth();
	}

	/** Show the level due now. When the track runs out, close the mouth; if the line is over, finish it. */
	private tickLevels(now: number): void {
		const index = Math.max(0, Math.floor((now - this.levelStartedAt) / this.levelFrameMs));
		if (index < this.levelTrack.length) {
			this.renderer?.setState({ amplitude: this.levelTrack[index]! });
			return;
		}
		this.levelTrack = [];
		this.textMouth = false;
		if (!this.audioPlaying) this.renderer?.setState({ amplitude: 0 });
		this.stopLevelLoop();
		this.finishAudioIfDrained();
	}

	private startLevelLoop(): void {
		if (this.levelRafId !== null) return;
		const step = () => {
			this.levelRafId = null;
			this.tickLevels(this.levelNow());
			if (this.levelTrack.length > 0) this.levelRafId = requestAnimationFrame(step);
		};
		this.levelRafId = requestAnimationFrame(step);
	}

	private stopLevelLoop(): void {
		if (this.levelRafId != null) cancelAnimationFrame(this.levelRafId);
		this.levelRafId = null;
	}

	/** A sequence was announced. Hold its text only for a bounded time. */
	private audioEnterPending(): void {
		this.audioPhase = "pending";
		this.audioAuthoritative = true;
		this.audioPendingTimer = setTimeout(() => this.audioPendingExpired(), this.audioPendingTimeoutMs);
	}

	/** Real, playable audio arrived — external audio outranks TTS. */
	private audioEnterActive(): void {
		this.audioPhase = "active";
		this.audioAuthoritative = true;
		this.audioDeferredText = null;
		this.audioClearPendingTimer();
		this.stopTts();
	}

	/** The bounded wait elapsed with no audio. Release authority and fall back. */
	private audioPendingExpired(): void {
		if (this.audioPhase !== "pending") return;
		this.audioClearPendingTimer();
		this.audioPhase = "failed";
		this.audioAuthoritative = false;
		const deferred = this.audioDeferredText;
		this.audioDeferredText = null;
		if (deferred) this.ttsSpeak(deferred);
	}

	private audioReleaseAuthority(): void {
		this.audioClearPendingTimer();
		this.audioPhase = "idle";
		this.audioAuthoritative = false;
		this.audioDeferredText = null;
	}

	private audioClearPendingTimer(): void {
		if (this.audioPendingTimer) {
			clearTimeout(this.audioPendingTimer);
			this.audioPendingTimer = null;
		}
	}

	private stopTts(): void {
		const utterance = this.ttsUtterance;
		if (utterance) {
			// A late cancellation must not put a sleeping or reconnected face back in idle.
			utterance.onstart = utterance.onboundary = utterance.onend = utterance.onerror = null;
			this.ttsUtterance = null;
			window.speechSynthesis?.cancel();
		}
		this.ttsSpeaking = false;
		this.ttsPendingText = "";
		// Clear the repeat guard's memory too, otherwise resuming a cancelled
		// utterance is silently treated as a duplicate and dropped.
		this.ttsLastText = "";
	}

	private ttsSpeak(text: string): void {
		if (!this.ttsEnabled || !text || !window.speechSynthesis) return;
		// Hold the text while audio is merely promised — if it never arrives the
		// bounded timeout speaks this instead of dropping it silently.
		if (this.audioPhase === "pending") {
			this.audioDeferredText = text;
			return;
		}
		if (this.audioAuthoritative || this.audioPlaying || this.audioQueue.length > 0) return;
		if (text === this.ttsLastText && this.ttsSpeaking) return;

		// Chrome requires user activation for speechSynthesis
		if (!this.ttsActivated) {
			this.ttsPendingText = text;
			this.ttsEnsureActivation();
			return;
		}

		// Ensure voices are loaded (Chrome loads them async)
		if (!speechSynthesis.getVoices().length) {
			const socket = this.ws;
			const seq = this.audioSeq;
			speechSynthesis.addEventListener("voiceschanged", () => {
				if (this.isConnected && this.ws === socket && this.audioSeq === seq) this.ttsSpeak(text);
			}, { once: true });
			return;
		}

		this.stopTts();
		this.ttsLastText = text;

		const utterance = new SpeechSynthesisUtterance(text);
		this.ttsUtterance = utterance;

		const rate = this.getAttribute("tts-rate");
		const pitch = this.getAttribute("tts-pitch");
		if (rate) utterance.rate = Math.max(0.1, Math.min(10, parseFloat(rate)));
		if (pitch) utterance.pitch = Math.max(0, Math.min(2, parseFloat(pitch)));

		// Smart voice selection: explicit tts-voice overrides auto-pick
		const voiceAttr = this.getAttribute("tts-voice");
		const explicit = voiceAttr ? speechSynthesis.getVoices().find(v => v.name === voiceAttr) : null;
		utterance.voice = explicit || this.ttsPickVoice() || null;

		let boundaryToggle = false;
		utterance.onstart = () => {
			this.ttsSpeaking = true;
			this.renderer?.setState({ state: "speaking" as any, amplitude: 0.5 });
		};
		utterance.onboundary = () => {
			boundaryToggle = !boundaryToggle;
			this.renderer?.setState({ amplitude: boundaryToggle ? 0.7 : 0.3 });
		};
		utterance.onend = () => {
			this.ttsUtterance = null;
			this.ttsSpeaking = false;
			this.renderer?.setState({ state: "idle" as any, amplitude: 0 });
		};
		utterance.onerror = () => {
			this.ttsUtterance = null;
			this.ttsSpeaking = false;
			this.renderer?.setState({ amplitude: 0 });
		};

		this.stopTextMouth();
		window.speechSynthesis.speak(utterance);
	}


	// --- Text Overlay ---

	private showText(text: string | null | undefined, duration?: number): void {
		if (!this.textOverlay) return;

		if (this.textHideTimer) {
			clearTimeout(this.textHideTimer);
			this.textHideTimer = null;
		}

		if (!text) {
			// Explicit clears include ownership changes. Do not let a former
			// caption linger in the DOM or fade over the replacement face.
			this.textOverlay.textContent = "";
			this.textOverlay.classList.remove("visible");
			return;
		}

		this.textOverlay.textContent = text;
		this.textOverlay.classList.add("visible");

		// setTimeout treats Infinity and huge values as 0, which would hide the text at once.
		const ms = typeof duration === "number" && duration > 0 && duration <= 60_000 ? duration : 4000;
		this.textHideTimer = setTimeout(() => {
			this.textOverlay?.classList.remove("visible");
			this.textHideTimer = null;
		}, ms);
	}

	private stopAmplitudeLoop(): void {
		if (this.audioRafId) {
			cancelAnimationFrame(this.audioRafId);
			this.audioRafId = null;
		}
	}
}
