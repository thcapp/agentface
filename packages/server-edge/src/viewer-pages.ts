function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#039;");
}

export interface ViewerOptions {
	outfit?: string;
	/** A resolved definition to load directly, for gallery or snapshot appearances. */
	pack?: unknown;
	/** Shown on a live address, where the page is laid over something else. */
	overlay?: boolean;
	/** Shown on a normal viewer, logged only on a broadcast overlay. */
	notice?: string;
}

/**
 * Embed JSON in a script block. `<` is escaped so a definition containing the
 * string "</script>" cannot break out of the block.
 */
function embedJson(value: unknown): string {
	return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function renderViewerHtml(username: string, facePack: string, socketUrl: string, opts: ViewerOptions = {}): string {
	const safeUsername = escapeHtml(username);
	const safeFacePack = escapeHtml(facePack);
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeUsername} — Agentface</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { height: 100%; overflow: hidden; background: ${opts.overlay ? "transparent" : "#0a0a0f"}; }
  ${opts.overlay ? "agent-face:not([loaded-face]) { visibility: hidden; }" : ""}
  #face-notice { position: fixed; top: 0; left: 0; right: 0; z-index: 10; padding: 8px 14px;
    background: #4a2020; color: #ffd7d7; font: 500 13px/1.4 system-ui, sans-serif; text-align: center; }
  agent-face { width: 100%; height: 100%; display: block; }
</style>
</head>
<body>
<agent-face
  id="face"
  server="${escapeHtml(socketUrl)}"
  face="${safeFacePack}"${opts.outfit ? ` outfit="${escapeHtml(opts.outfit)}"` : ""}
  state="idle"
  emotion="neutral"
  audio-enabled${opts.overlay ? ' style-variant="minimal" volume="0" captions="off"' : ""}
></agent-face>
${opts.pack ? `<script type="application/json" id="face-pack-data">${embedJson(opts.pack)}</script>` : ""}
${opts.notice && !opts.overlay ? `<div id="face-notice" role="status">${escapeHtml(opts.notice)}</div>` : ""}
<script type="module" src="/agent-face.js"></script>
<script>
  (function () {
    const params = new URLSearchParams(location.search);
    const face = document.getElementById("face");
    ${opts.overlay && opts.notice ? `console.warn("[agentface]", ${embedJson(opts.notice)});` : ""}

    // Configure the source before the deferred module upgrades the element.
    const body = params.get("body");
    if (body) face.setAttribute("body", body);
    const off = key => ["0", "false", "off", "no"].includes(params.get(key)?.toLowerCase());
    let enabled = params.has("tts") && !off("tts") && !off("audio");
    if (${!!opts.overlay}) {
      const on = key => ["1", "true", "on", "yes"].includes(params.get(key)?.toLowerCase());
      const audio = params.has("audio") ? on("audio") : on("tts");
      enabled = audio && on("tts");
      if (audio) face.removeAttribute("volume");
      if (on("captions")) face.removeAttribute("captions");
      const bg = params.get("bg");
      if (bg === "face") face.setAttribute("style-variant", "classic");
      if (bg === "chroma") document.documentElement.style.backgroundColor = "#00ff00";
    } else {
      if (off("audio")) face.setAttribute("volume", "0");
      if (off("captions")) face.setAttribute("captions", "off");
    }

    // A gallery or custom appearance is delivered inline — the face attribute can
    // only name a bundled pack, which is why published designs used to render as
    // Default. Wait for the element to upgrade before handing it the definition.
    const packEl = document.getElementById("face-pack-data");
    if (packEl) {
      try {
        const def = JSON.parse(packEl.textContent);
        customElements.whenDefined("agent-face").then(function () {
          if (typeof face.loadFaceDefinition === "function") face.loadFaceDefinition(def);
        });
      } catch (err) {
        console.error("[agentface] could not parse the configured appearance", err);
      }
    }

    if (!enabled) return;
    face.setAttribute("tts", "");
    const voice = params.get("tts-voice");
    const rate = params.get("tts-rate");
    const pitch = params.get("tts-pitch");
    if (voice) face.setAttribute("tts-voice", voice);
    if (rate) face.setAttribute("tts-rate", rate);
    if (pitch) face.setAttribute("tts-pitch", pitch);
  })();
</script>
</body>
</html>`;
}

export function renderUnclaimedHtml(username: string, where: { address: string; claimUrl: string }): string {
	const safeUsername = escapeHtml(username);
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${safeUsername} — Available on Agentface</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: system-ui, sans-serif; background: #0a0a0f; color: #e8e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
  .card { text-align: center; max-width: 400px; padding: 2rem; }
  h1 { font-size: 1.5rem; margin-bottom: 0.5rem; }
  h1 span { color: #4FC3F7; }
  p { color: #9999b0; margin-bottom: 1.5rem; font-size: 0.95rem; }
  .face-preview { width: 160px; height: 160px; margin: 0 auto 1.5rem; border-radius: 16px; overflow: hidden; border: 1px solid #2a2a3f; }
  .face-preview agent-face { width: 100%; height: 100%; }
  .btn { display: inline-block; background: #4FC3F7; color: #0a0a0f; font-weight: 700; padding: 0.6rem 1.5rem; border-radius: 6px; text-decoration: none; font-size: 0.9rem; }
  .btn:hover { opacity: 0.85; }
  .url { font-family: 'SF Mono', monospace; color: #4FC3F7; font-size: 0.85rem; margin-top: 1rem; }
</style>
</head>
<body>
<div class="card">
  <div class="face-preview">
    <agent-face state="waiting" emotion="neutral" face="default"></agent-face>
  </div>
  <h1><span>${safeUsername}</span> is available</h1>
  <p>This face hasn't been claimed yet. Make it yours.</p>
  <a class="btn" href="${escapeHtml(where.claimUrl)}">Claim this face</a>
  <div class="url">${escapeHtml(where.address)}</div>
</div>
<script type="module" src="/agent-face.js"></script>
</body>
</html>`;
}
