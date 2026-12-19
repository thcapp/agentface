/** Tap an existing graph. Never route to a destination or activate an AudioContext. */
export function observeLevels(
	source: AudioNode | MediaStream,
	context: AudioContext | undefined,
	write: (level: number | null) => void,
	onDetach: () => void,
): () => void {
	let node: AudioNode;
	let track: MediaStreamTrack | undefined;
	if ("getAudioTracks" in source) {
		const tracks = source.getAudioTracks();
		track = tracks[0];
		if (!context || tracks.length !== 1 || track?.readyState !== "live") {
			throw new TypeError("Supply one live audio track and its playback context");
		}
		node = context.createMediaStreamSource(source);
	} else {
		node = source;
	}
	const ctx = node.context;
	if (!ctx || ctx.state === "closed") throw new TypeError("Expected an AudioNode in an open context");
	const meter = ctx.createAnalyser();
	meter.fftSize = 256;
	const samples = new Float32Array(meter.fftSize);
	node.connect(meter);

	let frame: number | null = null;
	let detached = false;
	function detach() {
		if (detached) return;
		detached = true;
		if (frame !== null) cancelAnimationFrame(frame);
		ctx.removeEventListener("statechange", sync);
		track?.removeEventListener("ended", detach);
		try { node.disconnect(meter); } catch { /* Caller already disconnected this node. */ }
		write(null);
		onDetach();
	}

	function tick() {
		if (detached) return;
		frame = null;
		// MediaStreamTrack.stop() need not fire an ended event.
		if (track?.readyState === "ended" || ctx.state !== "running") return sync();
		if (track && (!track.enabled || track.muted)) {
			write(0);
		} else {
			meter.getFloatTimeDomainData(samples);
			let sum = 0;
			for (const value of samples) sum += value * value;
			write(Math.min(1, 3 * Math.sqrt(sum / samples.length)) || 0);
		}
		frame = requestAnimationFrame(tick);
	}

	function sync() {
		if (ctx.state === "closed" || track?.readyState === "ended") return detach();
		if (ctx.state === "running") {
			if (frame === null) frame = requestAnimationFrame(tick);
		} else {
			if (frame !== null) cancelAnimationFrame(frame);
			frame = null;
			write(null);
		}
	}
	ctx.addEventListener("statechange", sync);
	track?.addEventListener("ended", detach);
	sync();
	return detach;
}
