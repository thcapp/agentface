# Agentface Protocol v1

## Overview

The Agentface Protocol defines how AI agents express visual state through animated faces. It consists of two schemas:

1. [State messages](https://agentface.app/protocol/v1/state.schema.json): JSON updates and WebSocket frames.
2. [Face definitions](https://agentface.app/protocol/v1/face.schema.json): `.face.json` files that define a face's visual identity.

Use the [local state](state.schema.json) and [face](face.schema.json) schemas to match a specific checkout.

## State Message

All state fields are optional. Partial updates merge into the current pose.
`text` and `detail` are one-shot events, cleared after the broadcast.
Appearance is a separate message, not a pose field.

```json
{
  "state": "speaking",
  "emotion": "happy",
  "emotionSecondary": "surprised",
  "emotionBlend": 0.3,
  "intensity": 0.8,
  "amplitude": 0.6,
  "lookAt": { "x": 0.3, "y": -0.1 },
  "color": "#FF1493",
  "winkLeft": 0.0,
  "winkRight": 0.0,
  "progress": null,
  "text": "Hello!",
  "detail": "Greeting",
  "textDuration": 3000
}
```

### Fields

| Field | Type | Range | Default | Description |
|-------|------|-------|---------|-------------|
| `state` | string | enum | — | Current face state (activity) |
| `emotion` | string | enum | — | Primary emotion overlay (mood) |
| `emotionSecondary` | string | enum | `"neutral"` | Secondary emotion for compound expressions |
| `emotionBlend` | number | 0.0–1.0 | 0.0 | Blend between primary (0) and secondary (1) emotion |
| `intensity` | number | 0.0–1.0 | 1.0 | Emotion intensity multiplier (scales all emotion deltas) |
| `amplitude` | number | 0.0–1.0 | — | Mouth openness (for speaking/lip-sync) |
| `lookAt` | object | x,y: -1.0–1.0 | — | Eye gaze target |
| `color` | string/null | hex or null | — | Override face color (`null` = auto from state/emotion) |
| `winkLeft` | number | 0.0–1.0 | — | Left eye closure (0=open, 1=closed) |
| `winkRight` | number | 0.0–1.0 | — | Right eye closure (0=open, 1=closed) |
| `progress` | number/null | 0.0–1.0 | — | Task progress for working/loading states (`null` = indeterminate) |
| `text` | string/null | free-form | — | Speech bubble overlay text |
| `textDuration` | number | 500–30000 ms | 3000 | Auto-clear text timeout |
| `detail` | string/null | free-form | — | Extended text content |

### States (11)

| Value | Default Color | Visual Description |
|-------|---------------|-------------------|
| `idle` | `#4FC3F7` | Neutral mouth, relaxed brows, subtle head sway |
| `thinking` | `#CE93D8` | Eyes drift up-right, one brow raised |
| `speaking` | `#4FC3F7` | Mouth opens/closes driven by `amplitude` |
| `listening` | `#81C784` | Wide eyes, raised attentive brows, head tilted |
| `reacting` | `#FFB74D` | Big eyes, open mouth, raised brows |
| `puzzled` | `#FF8A65` | Asymmetric brows + eye sizes, wavy mouth |
| `alert` | `#E57373` | Huge eyes, high brows, frown mouth, shake |
| `working` | `#90CAF9` | Focused smaller eyes, furrowed brows |
| `sleeping` | `#7986CB` | Closed eyes, relaxed brows, Zzz |
| `waiting` | `#B0BEC5` | Still (no head sway), eyes open, occasional glance, subtle pulse |
| `loading` | `#78909C` | Eyes gradually opening, sequential dot animation, breathing normalizing |

### Emotions (13)

| Value | Default Color | Effect |
|-------|---------------|--------|
| `neutral` | (none) | Use state color, no modification |
| `happy` | `#FFD54F` | Smile, brows up, cheek blush |
| `sad` | `#7986CB` | Frown, brows droop |
| `confused` | `#FF8A65` | Asymmetric brows |
| `excited` | `#FF7043` | Big smile, brows raised high, blush |
| `concerned` | `#B0BEC5` | Slight frown, brows dropped |
| `surprised` | `#FFF176` | Wide eyes, high brows, O-mouth |
| `playful` | `#F48FB1` | Asymmetric brows, head tilt, smile, blush |
| `frustrated` | `#EF5350` | Furrowed brows, narrowed eyes, tight compressed mouth |
| `skeptical` | `#BCAAA4` | Strong asymmetric brow (one up, one down), flat mouth |
| `determined` | `#66BB6A` | Slightly narrowed eyes, level lowered brows, tight mouth |
| `embarrassed` | `#F48FB1` | Heavy blush, averted gaze, asymmetric smile, tilted head |
| `proud` | `#FFB300` | Satisfied smile, slightly narrowed confident eyes, chin-up tilt |

### Compound Emotions

Use `emotionSecondary` and `emotionBlend` to create compound expressions. The renderer interpolates between the primary and secondary emotion deltas:

```json
{ "emotion": "happy", "emotionSecondary": "surprised", "emotionBlend": 0.4 }
```

The effective delta for each parameter is: `primary * (1 - blend) + secondary * blend`, then scaled by `intensity`.

### Intensity

The `intensity` field (default 1.0) scales all emotion deltas, enabling a continuous expression space:

| Intensity | Example with `happy` |
|-----------|---------------------|
| 0.2 | Content — slight smile |
| 0.5 | Pleased — moderate smile |
| 1.0 | Happy — full expression |

### Progress

The `progress` field (0.0–1.0) provides visual momentum for long-running `working` and `loading` states. When `null` or omitted, the animation is indeterminate (looping). When set, it drives deterministic animation (e.g., gear dots speeding up, boot sequence advancing).

### Visual Parameters

The renderer maintains these interpolated parameters in `CurrentState`:

| Parameter | Range | Description |
|-----------|-------|-------------|
| `squint` | 0.0–1.0 | Bottom eye bezier compressed — Duchenne eye smile (^_^) |
| `mouthWidth` | -1.0–1.0 | Mouth horizontal stretch (-1=compressed, 0=normal, 1=wide) |
| `mouthAsymmetry` | -1.0–1.0 | One mouth corner up, other down (-1=left up, 1=right up) |

These are driven by emotion deltas in face definitions, not set directly via the protocol.

### Eye Styles

Face packs define `geometry.eyes.style` to control eye shape:

| Style | Shape | Specular Containment |
|-------|-------|----------------------|
| `oval` | Bezier ellipse | Elliptical (asymmetric Y for squint) |
| `round` | Circular with squint | Elliptical |
| `rectangle` | Rounded-corner rectangle | Rectangular box |
| `dot` | Perfect circle | Circular |

The specular reflection (lighting cue) is contained within the rendered eye shape in real-time. Each style uses its own containment geometry — elliptical for ovals, rectangular for rectangles, circular for dots. Pupil motion and specular motion are configured independently per face pack.

These are the four basic styles. For the full list, including illustrated styles such as `ink` and `crescent`, see `geometry.eyes.style` in the [face schema](face.schema.json). Use the exact names, not aliases.

### Rendering Principles

1. **Layered rendering**: The renderer composes the body, head artwork, facial features, indicators and accessories. A pack can leave the character unframed.
2. **Stable specular positioning**: Specular reflections use a fixed unit reference for placement, then clamp inside the live eye contour to prevent drift during scale transitions.
3. **Mouth renderer modes**: Mouth can be `fill` or `line`, with per-state/per-emotion overrides from the face pack.
4. **Strict schema contract**: Deprecated keys like `geometry.eyes.highlight`, `palette.highlight`, and `geometry.mouth.speakingFill` are rejected.

### Personality

Face packs define personality traits in `personality` that modulate animation behavior:

| Trait | Effect |
|-------|--------|
| `energy` (0-1) | Animation speed (0.6x slow → 1.4x snappy) |
| `expressiveness` (0-1) | Parameter range (0.4x subtle → 1.6x dramatic) |
| `warmth` (0-1) | Happiness baseline offset (-0.15 → +0.15) |
| `stability` (0-1) | Micro-expression frequency (high = calmer) |
| `playfulness` (0-1) | Asymmetry and sway amplitude |

### Color Blending

Emotion colors blend with (not replace) state colors. Controlled by `palette.emotionColorBlend` (0-1):

```
finalColor = lerp(stateColor, emotionColor, emotionColorBlend * intensity)
```

### lookAt Coordinate System

```
(-1, -1) ─────── (1, -1)
    │    top-left     │
    │                 │
    │    (0, 0)       │
    │    center       │
    │                 │
(-1, 1) ──────── (1, 1)
         bottom-right
```

## Transport

### HTTP API

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/state` | Yes | Push state update (JSON body) |
| `GET` | `/api/state` | No | Get current state |
| `GET` | `/api/config` | No | Read the saved local character choice |
| `PUT` | `/api/config` | Yes | Save a character by manifest ID |
| `POST` | `/api/audio` | Yes | Relay audio chunk to viewers (binary WAV or JSON base64) |
| `POST` | `/api/audio-done` | Yes | Signal end of audio stream |
| `POST` | `/api/speak` | Yes | Atomic: set speaking state + increment audio seq |
| `POST` | `/api/chat` | Yes | Proxy message to OpenClaw gateway |
| `GET` | `/api/history` | Yes | Read the local relay's recent event buffer |
| `GET` | `/health` | No | Health check |

Auth: `Authorization: Bearer <key>` header when `FACE_API_KEY` is set.

#### Fields the face cannot use

`/api/state` and `/api/speak` apply every field they understand and name the rest, so a typo does not pass silently:

```json
{ "ok": true, "ignored": ["mood"], "state": { "state": "thinking" } }
```

`ignored` lists up to ten names, never values, and is absent when everything was used. Numbers out of range are clamped, not ignored. An `/api/state` update in which nothing is usable changes nothing and returns 400 with `{"error": "Nothing the face can use", "ignored": ["state"]}`. An empty object is still accepted and keeps the face awake. Over the agent socket, the same names arrive as an `error` message.

#### Audio Endpoints

**POST /api/audio** accepts two formats:
- **Raw binary WAV** — `Content-Type: audio/wav` (or `audio/*`, `application/octet-stream`). Server base64-encodes and broadcasts.
- **JSON base64** — `Content-Type: application/json` with body `{"data": "<base64>", "seq": <int>}`. The `seq` field is optional (defaults to current server sequence).

Returns `{"ok": true, "seq": <int>}`.

**POST /api/audio-done** signals end of an audio stream. The optional body `{"seq": <int>}` names the line that finished and defaults to the current one; viewers ignore a sequence that is no longer current. Returns `{"ok": true, "seq": <int>}`.

**POST /api/speak** is an atomic operation that:
1. Raises the server's audio sequence number. Sequences always rise, also across server restarts, but are not consecutive
2. Sets state to `"speaking"` (or the `state` value in the body)
3. Merges any additional state fields from the JSON body
4. Broadcasts an `audio-seq` message so viewers flush stale audio

Set `"expectAudio": false` when no audio will follow, so viewers with built-in speech start at once instead of waiting. A viewer with no voice moves the mouth in a simple rhythm while the line lasts. It is not lip sync: audio, a loudness track, a browser voice or an `amplitude` you send replaces it, and viewers that ask for reduced motion skip it.

A new line starts with `amplitude` 0 unless the body sets one.

Optional `releaseAfterMs` (1–30000 ms, rounded up) asks the relay to return **this line only** to idle. For example, `{"text":"Hello","expectAudio":false,"releaseAfterMs":500}` releases after half a second. The relay starts the deadline when it accepts the line, not when a client timer fires. `textDuration` controls the caption separately.

Only a speaking line started by `/api/speak` can arm a release. Another `/api/speak`, a reset, a valid explicit `state` (even another `"speaking"`) or a new text string over HTTP or the agent socket cancels it. Gaze and amplitude alone do not. Omitted or out-of-range durations keep the ordinary idle timeout. No follow-up idle write is needed.

For an opted-in voice line (`expectAudio` true or omitted), send `{"seq":N}` to `/api/audio-done` after the last WAV. Only an explicit matching sequence with timed audio can shorten the deadline. The relay waits for the queued WAV durations, or releases immediately if they already elapsed. Without audio the original deadline applies; without a matching completion the relay waits `releaseAfterMs` after the queued playback ends. Playback timing is estimated from WAV headers, not acknowledgements from viewers.

Returns `{"ok": true, "seq": <int>, "state": {...}}`.

**POST /api/chat** proxies a user message to the OpenClaw gateway. Body: `{"message": "<string>"}`. Requires `OPENCLAW_GATEWAY_URL` env var. Returns the gateway response, or an `error` with status 502 when the gateway fails and 504 when it does not answer in time (`FACE_CHAT_TIMEOUT`, 60000 ms by default).

### WebSocket

| Path | Role | Direction |
|------|------|-----------|
| `/ws/viewer` | Face display | Server → Client (state broadcasts) |
| `/ws/agent` | Agent | Client → Server (state pushes) |

Agent auth: `?token=<key>` query parameter.

#### WebSocket Message Types

**Server → Viewer:**

| Type | Fields | Description |
|------|--------|-------------|
| `state` | All state fields, `_ts` (Unix milliseconds) | Full state broadcast |
| `appearance` | `pack`, optionally `holdSeconds`, `transition` or `outfit` | Temporary character, saved appearance or return to the screen's own look |
| `history` | `entries` (array of `{type, ts, data}`) | Local server only, sent on connect if there is recent history |
| `audio` | `data` (base64), `format` ("wav"), `seq` (int) | Audio chunk for playback, when the owner shares the voice |
| `audio-level` | `levels` (numbers 0–1), `frameMs` (int), `seq` (int) | How loud a clip is, sent instead of `audio` when the voice is private. Drives the mouth only |
| `audio-done` | `seq` (int) | End of audio stream — viewer should play remaining buffer then stop |
| `audio-seq` | `seq` (int), `expectAudio` (bool) | New speech started — viewer should flush old audio queue |
| `pong` | — | Keepalive response |
| `error` | `message` (string), optionally `ignored` (names) | Error notification (e.g., rate limited, or fields the face cannot use) |

One message per line (state excerpt and a private-voice sequence):

```jsonl
{"type": "state", "state": "thinking", "emotion": "neutral", "_ts": 1700000000000}
{"type": "audio-seq", "seq": 3, "expectAudio": true}
{"type": "audio-level", "levels": [0, 0.42, 0.61, 0.3], "frameMs": 50, "seq": 3}
{"type": "audio-done", "seq": 3}
{"type": "pong"}
{"type": "error", "message": "Rate limited"}
```

**Agent → Server:**

| Type | Fields | Description |
|------|--------|-------------|
| (none) | (state fields) | State update — `type` field is optional |
| `appearance` | `pack`, `holdSeconds`, optionally `transition` | Borrow a catalog character for 1 to 3600 seconds |
| `ping` | — | Keepalive request |
| `reset` | — | Reset to default state |

```jsonl
{"state": "speaking", "amplitude": 0.5}
{"type": "ping"}
{"type": "reset"}
```

## Audio Pipeline — Single Authority Model

Audio delivery follows a strict ownership model to prevent race conditions:

| Authority | Owns | Mechanism |
|-----------|------|-----------|
| **Plugin / Agent** | State transitions (thinking → working → speaking → idle) | `POST /api/speak`, `POST /api/state`, or WebSocket state messages |
| **TTS Server** | Audio delivery (raw WAV chunks) | `POST /api/audio` → server base64-encodes → broadcasts to viewers |
| **Viewer** | Amplitude (mouth movement) | Extracts amplitude from waveform via Web Audio API, drives `amplitude` locally |

### Sequence

```
Agent                    Server                   Viewer
  │                        │                        │
  ├─ POST /api/speak ─────►│                        │
  │  {releaseAfterMs:5000} │── audio-seq {seq:N} ──►│ flush old queue
  │                        │── state {speaking} ───►│
  │                        │                        │
TTS ─ POST /api/audio ───►│                        │
  │  (raw WAV chunk)       │── audio {b64,seq:N} ──►│ decode + play
TTS ─ POST /api/audio ───►│                        │
  │  (raw WAV chunk)       │── audio {b64,seq:N} ──►│ decode + play
  │                        │                        │
TTS ─ POST /api/audio-done►│ {"seq":N}             │
  │                        │── audio-done {seq:N} ─►│ play remaining buffer
  │                        │                        │
  │                        │ queue drains, N still owns speech
  │                        │── state {idle} ───────►│
```

The `seq` field allows viewers to discard audio from a previous utterance when a new one starts. When the viewer receives `audio-seq` with a new sequence number, it flushes any buffered audio from the old sequence.

### What viewers receive

A viewer link needs no key, so anyone who has it, or sees it in a stream, can watch. The owner decides what viewers get beyond the pose:

| Setting | Off (default) | On |
|---------|---------------|----|
| Captions | `text` and `detail` are `null` in every viewer message, snapshot (`GET /api/state`) and replayed history | Viewers get the reply text and activity details |
| Voice | Viewers get `audio-level` instead of `audio`: one loudness value per 50 ms, enough to move the mouth | Viewers get the recording as `audio` |

Agents and key holders always get the full state back from their own requests. A change applies at once, including to viewers already watching.

- **Hosted faces:** `PUT /:username/api/config` with `{"config": {"captions": true, "voice": true}}`, or the switches on the account page. Only `true` or `false` are accepted.
- **Self-hosted relay:** `FACE_SHARE_CAPTIONS=1` and `FACE_SHARE_VOICE=1`. Both default to on while the relay listens only on this computer, and to off once `FACE_HOST` opens it.

A loudness track uses the same scale as the viewer's own analyser (RMS × 3, capped at 1), so the mouth moves the same either way. A clip that cannot be read as 8-bit, 16-bit or float PCM WAV is not forwarded while the voice is private.

### Built-in TTS Fallback

The `<agent-face>` element supports browser-native text-to-speech via the `tts` attribute. When enabled and no audio chunks are being received, the element uses `window.speechSynthesis` to speak any `text` field from state messages.

- External audio pipeline always takes priority over built-in TTS
- Face auto-transitions to `speaking` on utterance start, `idle` on end
- Amplitude is simulated from word boundary events
- Optional tuning: `tts-voice`, `tts-rate`, `tts-pitch` attributes

This provides a zero-config speech path for agents that don't have a TTS server.

## Live appearance

To borrow a bundled character, send an agent WebSocket message or POST to
`/api/state` (prefix the hosted API path with `/<username>`). Use the same
authentication as a state update. Viewer sockets cannot request changes.

```json
{"type":"appearance","pack":"axolotl","holdSeconds":10}
```

Use a manifest ID and an integer duration from 1 to 3600 seconds. Unknown IDs
or invalid durations return HTTP 400 or a socket error. This is a separate
message, not a state patch: it leaves speech, activity and emotions alone.
Another hold replaces the first. The relay owns the deadline. Joining viewers
receive the remaining seconds rounded up, not a restarted countdown.

Choose the effect for **this hold and its return** by adding `transition`:

```json
{"type":"appearance","pack":"owl","holdSeconds":8,"transition":{"style":"trace","ms":640}}
```

| `style` | When to use it | What viewers see |
| --- | --- | --- |
| `cut` (default) | A crisp speaker change or an exact cue | Switch as soon as the character is ready. |
| `blend` | The full-screen Face, a costume or a body | Trade drawings during a blink, keeping each head with its body. |
| `trace` | A visible transformation between two bounded heads | Follow a single changing outline, with the mouth still moving. |

The object requires `style`. Its only other field is `ms`, a whole number
from 0 to 2000 for **one direction** (default 560). Zero always cuts.
Requests below 240 ms use a fade of at least 80 ms instead of a blink.
Reduced motion limits animated requests to a fade of at most 120 ms.
Invalid options fail the request without interrupting an existing hold.

Each viewer decides what it can draw. Trace falls back to Blend for a
full-screen face, a body, a gradient backdrop, a very small canvas or
an unavailable outline. A transparent OBS view with a matching body may
therefore Blend while a head-only view Traces. The hold starts when the
relay accepts it, not after downloads or animation. Only the latest hold
supplies the return effect. Neither the effect nor the temporary character
is saved to the account.

For a permanent change, PUT `{"face":"classic"}` to `/api/config`. Viewers
receive `{"type":"appearance","pack":"classic"}` immediately, or when the
current hold ends. A Bun relay with no saved choice sends
`{"type":"appearance","pack":null}` on connection and on return. This
viewer-only signal restores the character and outfit the screen had before
the first hold (normally `default`, or the viewer's own `?face=` choice).
Ignore it if no hold is active. An explicitly saved `"default"` still wins.
The hosted service also resolves a saved gallery or custom look to an inline
face definition in `pack` and may include an `outfit` ID. Never send a hold
to the config endpoint. Holds do not change saved settings. Edge rooms keep
an expiry in their sleep state; restarting Bun ends its in-memory hold.
Bun stores the saved character ID in `~/.agentface.sqlite`; set
`FACE_SETTINGS_DB` to a writable persistent path in containers.

## Server Behaviors

### Idle Timeout
If no state update for 30s, auto-transitions to `idle` + `neutral`. The wait is extended by the playing time of WAV audio already sent. The `sleeping` and `waiting` states are exempt.

### Auto-Sleep
When the last agent socket disconnects, a socket-controlled face sleeps after
5s. HTTP state or speech takes over and cancels that deadline, even if the
old socket closes later. Connecting an agent wakes a sleeping face to `idle`.

### Rate Limiting
The Bun default is 60 messages/second per agent socket, per IP for HTTP
(`FACE_RATE_LIMIT`). The hosted relay shares a 30 updates/second budget
across the room's agent socket and HTTP state, speech and audio calls.

## Face Definition Format

Face definitions (`.face.json`) describe the visual identity of a face pack. See `face.schema.json` for the full schema.

Required sections:
- **meta** — `name` is required. Include author, license and description when known.
- **geometry** — `eyes` and `mouth`; other features are optional
- **palette** — `states`; optional emotion and feature colors

Optional sections:
- **animation** — breathing, blink intervals, lerp speeds, micro-expressions
- **personality** — energy, expressiveness, warmth, stability, playfulness
- **states** — per-state visual parameters (mouth shape, brow position, lid openness)
- **emotionDeltas** — additive overlays for each emotion
- **accessories** — layered props (for example `antenna` and `glasses`)

### Head Layer

`geometry.head.shape` takes precedence over the legacy `geometry.shape`. The default, `fullscreen`, leaves the features unframed. Choose a [fitted shape](../../packages/renderer/README.md#head-shapes-24) for a visible head, including when supplying `geometry.head.artwork`. Set `width`, `height` and `verticalPosition` on `geometry.head` in scene units. Plain heads use `palette.head.fill` and `palette.head.stroke`.

### Body Module (v1)

**Suggest a body without enabling it.** Omit `geometry.body` and add a `bodyPreset` to `meta`. For example, this `meta` block offers a body only when the viewer selects `match`:

```json
{
  "name": "Seedling",
  "bodyPreset": {
    "shape": "bud", "fill": "#FF6284", "stroke": "#531B41", "accent": "#9ADF58",
    "arms": "leaf", "spread": 0.14, "gesture": 0.75
  }
}
```

The preset requires `shape` and three `#RRGGBB` colors: `fill`, `stroke` and `accent`. Optional `arms` sets `geometry.body.arms.style`, `spread` sets `arms.spread` (0 to 1), and `gesture` sets `motion.gesture` (0 to 2). Omitted settings use the cut's defaults.

**Define a body in the pack.** A `geometry.body` object enables the body unless `enabled` is `false`. Neither `palette.body` nor `meta.bodyPreset` enables one. The renderer draws the body behind the head.

- `geometry.body.shape`: `capsule` (default), `trapezoid`, `roundedRect`, `blob`, `rover`, `rocket`, `hoodie`, `overalls`, `cub`, `dino`, `cloak` or `bud`. Leave `width` and `height` unset to size the cut from the head width.
- `geometry.body.head`: fallback shape for a `fullscreen` portrait while this body is visible. It never overrides a fitted shape or activates hidden artwork.
- `geometry.body.arms.style`: `none`, `line`, `arc`, `joint`, `sleeve`, `paw` or `leaf`. `spread` sets the resting reach from the shoulder.
- `geometry.body.motion.gesture` scales arm movement driven by state, emotion and speech. `1` is normal; `0` stops the gestures without disabling torso motion.
- `palette.body`: optional `#RRGGBB` overrides for `fill`, `stroke`, `accent`, `neck`, `arms` and `shadow`. `shadowAlpha` ranges from 0 to 1.

See the [schema](face.schema.json) for `anchor`, `neck`, `shoulders`, other motion controls and `constraints`.

**Fit an illustration.** Set `geometry.head.bodyFit` to, for example, `{"chin": 70, "portraitOnly": [0, 1]}`. `chin` is the required Y coordinate at the center of the underside of the head in artwork units (-100 to 110). The optional `portraitOnly` list hides those zero-based, top-level artwork layers only while a body is visible. Use distinct indices and leave at least one layer. [Robot](../../faces/community/robot.face.json) uses this to omit portrait details.

### Accessories

Face packs may define an `accessories` array of layered props. Each accessory has:
- `id` — unique identifier
- `type` (`antenna | glasses | custom`)
- `layer` (`back | mid | front | overlay`) — draw order relative to face features
- `mirrorX` — if true, loader auto-generates a mirrored copy

Antenna-specific physics fields:
- `segments`, `segmentLength` — chain length
- `restAngle`, `restCurve`, `tipCurl` — rest-shape controls (tipCurl ramps in late, t > 0.55)
- `physics.stiffness`, `physics.damping`, `physics.gravity`, `physics.headInfluence`
- `stateOverrides` — per-state physics parameter overrides

Physics runs at a fixed 120Hz timestep with substep cap and long-frame reset for deterministic simulation.

### Eye Submodules

- `geometry.eyes.pupil`: `enabled`, `shape`, `color`, `size`, `shiftX`, `shiftY`, `lookFollow`. Position starts at (0.5, 0.5); 0 disables gaze travel and 1 gives full travel.
- `pupil.visibleByState` and `pupil.visibleByEmotion`: optional boolean maps keyed by state and primary emotion. For an enabled pupil the first defined value wins, in that order. Otherwise the pupil is visible. A disabled pupil is always hidden.
- `geometry.eyes.specular`: independent reflection with its own shape, size, shift, alpha and gaze settings. The shared color is `palette.specular`.
- `geometry.eyes.eyelid`: `renderer`, `strength`, `color` (lid overlay).
- `geometry.eyes.style`: one of the [supported eye styles](../../packages/renderer/src/options.ts).

### Brow Configuration

- `geometry.brows.renderer` — brow draw style override
- `geometry.brows.configs` — per-brow configuration objects

### Mouth Renderers

- `geometry.mouth.renderer` — base mouth mode (`fill | line`)
- `geometry.mouth.rendererByState` — per-state overrides (e.g., `{ speaking: "fill" }`)
- `geometry.mouth.rendererByEmotion` — per-emotion overrides (e.g., `{ excited: "fill" }`)

Resolution order: base → state override → emotion override (fill wins over line).

### Feature Locks and Constraints

- `geometry.locks` — pin specific animation parameters to fixed values (e.g., Robot locks brow height to 0)
- `geometry.constraints` — bound parameter ranges (e.g., limit eye scale range)

Locks prevent the interpolation engine from animating the locked parameter. Constraints clamp values to defined min/max.

### Emotion Color Blending

- `emotionColorBlend` (0-1) — controls how much emotion colors override state colors. 0 = state only, 1 = full emotion override. Preserves pack theme identity.

### Strict Contract

- Use the exact `geometry.eyes.style` values in the [face schema](face.schema.json), including illustrated styles such as `ink`.
- Deprecated keys are **rejected** at load time: `geometry.eyes.highlight`, `palette.highlight`, `geometry.mouth.speakingFill`
- Legacy eye style aliases (`narrow`, `square`, `pixel`) are no longer accepted

## Versioning

- This is protocol **v1**
- Additive changes (new optional fields, new states/emotions) = minor version
- Breaking changes = major version
- State messages should ignore unknown fields for forward compatibility where safe.
- Face definitions should follow `face.schema.json` strictly.
