# @agentface/element

`<agent-face>` web component. Drop-in animated AI face. The original tag, `<open-face>`, and file name, `open-face.js`, still work.

## Local TypeScript development

After installing workspace dependencies, link the private workspace **in place**.
The package root, `@agentface/element/agent-face.js` and `@agentface/element/open-face.js`
resolve types from the same source, even before a build. Old declarations in
`dist/` are ignored. Use TypeScript 5.9 with DOM types and either `module: "NodeNext"`
or `module: "ESNext"` with `moduleResolution: "bundler"` for the JSON import.

Run `bun run build:element` from the repository root for the browser JS.
`bun run typecheck` writes only to `.typecheck/`. For a separate app, use the
[release archive](../../scripts/RELEASE.md) with its own declarations and packs,
not a copy of this directory.

## Usage

```html
<script type="module" src="https://agentface.app/agent-face.js"></script>
<agent-face state="thinking" emotion="happy" face="cyberpunk"></agent-face>
```

Load the module once before using any of the examples below. Default is built in. Named packs resolve from the `faces/` folder beside the module first, then from the page's `faces/` folder. Each folder can map IDs to files in its own `index.json`. Unlisted names use `{name}.face.json` or `community/{name}.face.json`.

A page file with the same name no longer overrides a working module pack. Give a custom pack its own ID or use `loadFaceDefinition(def)` to supply the drawing directly.

To check which code the browser loaded, inspect `window.__AGENT_FACE_BUILD__` or
import `AGENT_FACE_BUILD` from the module. The value is a 16-character identifier
derived from the bundled JavaScript, not a release number or a hash of the
separate character files. Direct source imports report `development`. The
original `__OPEN_FACE_BUILD__` and `OPEN_FACE_BUILD` names still work.

### Connected Mode (WebSocket)

```html
<agent-face server="ws://localhost:9999/ws/viewer" face="default"></agent-face>
```

### Standalone Mode (Attributes)

```html
<agent-face id="face" state="idle" emotion="neutral"></agent-face>
<script type="module">
  await customElements.whenDefined("agent-face");
  const face = document.getElementById("face");
  face.state = "speaking";
  face.emotion = "excited";
  face.amplitude = 0.6;
  face.lookAt = { x: 0.3, y: -0.1 };
</script>
```

### Optional bodies

```html
<agent-face face="robot" body="match"></agent-face>
<agent-face face="default" body="rocket"></agent-face>
<agent-face face="default" body="rocket" round-head="false"></agent-face>
```

- Omit `body` or use `pack` to keep the pack's own settings. `none` hides the body.
- `match` uses [`meta.bodyPreset`](../../protocol/v1/spec.md#body-module-v1). Without a preset the pack stays as it is.
- Choose a cut by name for its standard proportions and colors: `rover`, `rocket`, `hoodie`, `overalls`, `cub`, `dino`, `cloak`, `bud`, `capsule`, `trapezoid`, `roundedRect` or `blob`.

On a fullscreen portrait, the first body adds a temporary circle. The last example keeps the features unframed instead. If a pack already has a body, changing cuts keeps its head choice unless you specify `round-head`. Neither choice replaces a fitted head. Remove `body` and `round-head` to restore the pack's body and head settings.

## Attributes

| Attribute | Description |
|-----------|-------------|
| `state` | Face state (idle, thinking, speaking, etc.) |
| `emotion` | Emotion (neutral, happy, sad, etc.) |
| `amplitude` | Mouth openness (0-1) |
| `look-x` / `look-y` | Gaze direction (-1 to 1) |
| `color` | Override face color (hex) |
| `face` | Face pack ID (module first, page fallback) |
| `body` | [Body choice](#optional-bodies): `pack` (default), `match`, a cut name, or `none` (`off` also works) |
| `round-head` | With a visible body and no authored head, request a circle even in `pack` mode. Set to `"false"` to suppress the fallback |
| `outfit` | Dress the face: `court`, `snow`, `magic`, `studio`, `sea` or `bloom`. Remove the attribute to undress |
| `server` | WebSocket URL for live connection |
| `style-variant` | classic, gradient, or minimal |
| `shape` | Display outline: `circle`, `square`, or the moving `blob`, `bloom`, `pulse` (ripples with `amplitude`), `spark`, `cloud` and `prism`. Leave out for a rectangle |
| `audio-enabled` | Enable audio playback + lip sync from WS |
| `volume` | Streamed audio volume (0-1, default 0.8). With `audio-enabled`, zero silences output without disabling lip sync. Browser TTS is separate. |
| `captions` | Set to `off` to hide the text overlay. Does not change what the server sends or what browser TTS can read. |
| `tts` | Enable built-in browser text-to-speech (fallback when no audio chunks) |
| `tts-voice` | TTS voice name or language code (e.g. "en-US") |
| `tts-rate` | TTS speech rate (0.1-10, default 1) |
| `tts-pitch` | TTS pitch (0-2, default 1) |
| `debug-overlay` | Enable renderer debug guides (eye bounds/reference lines) |
| `message-origin` | Origins allowed to drive the face with `window.postMessage`, space-separated and exact, e.g. `https://studio.example`. Without it, window messages are ignored |

Numbers that are not finite (`NaN`, `Infinity`, `"loud"`) are ignored field by field, from attributes, setters, sockets and messages alike. The rest of the update still applies, and the next valid value works.

## Events

| Event | When |
|-------|------|
| `face-state-change` | State transitions |
| `face-state-data` | Raw `type:"state"` payload received from server |
| `face-connected` | WebSocket connected |
| `face-disconnected` | WebSocket disconnected |
| `face-audio-ended` | All audio chunks finished playing |

## Public Methods

- `loadFaceDefinition(def, transition?)` loads a definition object directly, cutting by default.
- `setText(text, duration?)` — show/hide text overlay imperatively
- `attachLipSync(node)` or `attachLipSync(stream, context)` — follow existing local audio; returns a detach function

To change a running face, pass the effect with that call. Changing the `face` attribute still cuts.

```js
const face = document.querySelector("agent-face");
face.loadFaceDefinition(nextDefinition, { style: "blend", ms: 500 });
```

Use `"trace"` for an outline transformation between heads. Bodies and full-screen faces use Blend instead. The element respects the viewer's reduced-motion setting. [Live appearance messages](../../protocol/v1/spec.md#live-appearance) use the same options and can also set a return time.

## Local audio

Use a connected face and a Web Audio graph your app already controls. Tap the
voice **before** the volume or mute gain. This adds an analyser branch, not
another route to the speakers. No relay, microphone request, recording, or
`audio-enabled` attribute is needed.

```js
// voiceNode is already connected to your app's output gain.
// Call from your Play button. Your app still starts playback.
async function followVoice(face, context, voiceNode) {
  await context.resume();
  face.state = "speaking";
  const detach = face.attachLipSync(voiceNode);
  return () => { // Call on stop or teardown.
    detach();
    face.state = "idle";
  };
}
```

For an existing `MediaStream`, use `face.attachLipSync(stream, context)` instead.
Pass one live audio track and a caller-owned `AudioContext`; reattach after
replacing the track. For an HTML audio or video player, use its existing
`MediaElementAudioSourceNode` or its `srcObject` stream. Passing a player
directly is not supported: creating a media-element source would reroute
playback and cannot be undone by disconnecting the analyser.

- The caller owns activation, playback, output volume, tracks, and context. A suspended context waits for the caller to resume it. A disabled or muted input track has no signal to measure.
- Only amplitude is sampled, once per animation frame, without buffering. Use Speaking or set `face.articulating = true` over another expression. The helper never sets a pose, guesses visemes, or emits `face-audio-ended`.
- An explicit `face.viseme`, pending or active relay audio (including silent levels), and browser speech take priority. Clear the viseme with `null` to resume. Detach before manually driving amplitude alone.
- The next successful attachment replaces the old one. Detach is idempotent; the old handle cannot stop a replacement. Element removal, context closure, or track end also detach. Reattach after reinserting the face.

## Timed speech

The connected element already drives the jaw from audio. If your app owns the audio clock, it can also supply lip shapes for a `storybook` mouth such as Face. These are **JavaScript properties** on a connected element, not attributes or new network fields. Load the pack first. No timing track is needed for ordinary amplitude-driven speech.

```js
// The app has already fetched and parsed the Face character definition.
face.loadFaceDefinition(definition);
face.state = "puzzled";
face.articulating = true; // speak without switching away from Puzzled

// Call from the playback clock, with a normalized level and optional shape.
function onFrame(level, shape) {
  face.amplitude = level;
  face.viseme = shape; // e.g. "closed" during a loud M
}

function onStop() { // also use on error or interruption
  face.viseme = null;
  face.articulating = false;
  face.amplitude = 0;
  face.winkLeft = face.winkRight = 0;
}
```

Use `closed`, `teeth`, `wide`, `round`, `open`, `purse`, or `tongue` (exported as `VISEMES`). Choose by audio position rather than frame count, taking any lead-in silence into account. `null` returns to amplitude. Speaking already articulates; Listening and Sleeping do not. Changing action, loading a pack, or setting `articulating = false` clears the shape. A direct `winkLeft` or `winkRight` is a separate 0-1 closure. For reduced motion, skip timed lip and gaze changes and use one low, constant speaking level.

## Still pictures

`renderFaceStill(canvas, definition, options?)` draws one settled frame, for thumbnails and previews. It fills the canvas at its current pixel size, starts no animation and throws if the definition is invalid.

```js
import { dressFace, renderFaceStill } from "https://agentface.app/agent-face.js";
renderFaceStill(canvas, dressFace(definition, "snow"), { focus: "eyes", emotion: "happy" });
```

Options: `focus` (`face`, `icon`, `eyes` or `mouth`), `state`, `emotion`, and `style` (`classic` for a full background, `minimal` for a transparent one).

With `focus: "icon"` a fullscreen Storybook face uses a narrower smile, larger eyes and a stronger pen at small sizes. Other packs use the normal full-face framing. Storybook Speaking stills use a representative 0.55 amplitude.

## Audio

When `audio-enabled` is set, the element handles audio natively:
- Decodes base64 WAV chunks from `type:"audio"` WebSocket messages
- Queues and plays sequentially through Web Audio API
- Extracts RMS amplitude from the waveform every frame → drives mouth
- Tracks `seq` to drop stale chunks and flush on newer speech streams
- Caps queue length to prevent unbounded growth during long streams
- Honors `audio-done.seq` so stream completion matches the active sequence
- Dispatches `face-audio-ended` when active stream chunks finish
- On disconnect, stops the current voice and clears the queue, captions and sequence number before reconnecting. An interrupted stream does not emit a completion event.

When the face's owner keeps the voice private, the relay sends `type:"audio-level"` instead: one loudness value (0-1) every `frameMs`. The element moves the mouth from it in time, plays no sound, and ends the line with `face-audio-ended` as it does for recorded audio. This works whether or not `audio-enabled` is set.

## Window messages

A page that embeds the face in a frame can drive it with `postMessage`, but only from an origin the face lists:

```html
<agent-face message-origin="https://studio.example"></agent-face>
```

```js
frame.contentWindow.postMessage({ type: "face-state", state: "thinking", emotion: "happy" }, "https://viewer.example");
```

Messages from any other origin, including ads and other frames on the page, are ignored.

## Built-in TTS

When the `tts` attribute is set, the element speaks text aloud using the browser's SpeechSynthesis API — no external TTS server needed:

```html
<agent-face server="ws://localhost:9999/ws/viewer" tts></agent-face>
```

- Text received via WebSocket, or via `postMessage` from an origin listed in `message-origin`, is spoken automatically
- Face transitions to `speaking` with simulated amplitude from word boundaries
- Returns to `idle` when speech ends
- **External audio takes priority** — if WAV chunks are flowing via the audio pipeline, TTS stays silent
- Customize with `tts-voice`, `tts-rate`, `tts-pitch` attributes

This is a zero-config fallback. For production quality, use the audio pipeline with your own TTS model.

## Accessibility

- `role="img"` with dynamic `aria-label`
- `aria-live="polite"` announces state changes
- Reactive `prefers-reduced-motion` support
- `data-small` attribute below 128px for style adaptation

## Troubleshooting

- No audio playback: ensure `audio-enabled` is set. Browsers block sound until someone clicks or taps the face. Each blocked line waits 1.5 seconds for that, then plays silently with the mouth still moving.
- Missing chat/activity overlays: listen for `face-state-data` events (contains raw state payload including `text`/`detail`).
- Old audio leaking into new speech: verify upstream sends increasing `audio-seq` and matching `audio-done.seq`.
