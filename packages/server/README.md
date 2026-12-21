# @agentface/server

Agentface server. Bun runtime. Port 9999.

Serves the face viewer, dashboard, state relay, audio relay, and chat proxy.

## Usage

Run `bun install` at the repository root first. From `packages/server`:

```bash
bun run dev   # build the viewer and face packs, then watch the relay on :9999
```

Restart this command after editing the element or face packs to rebuild the public files.
The root `bun run dev` builds the same files and starts the relay without watch mode.

For a silent, caption-free OBS browser source on the same machine, use
`http://127.0.0.1:9999/?face=classic&bg=transparent&audio=0&captions=0`.
Streamed speech still moves the mouth. Use `bg=chroma` for green or `bg=face` to
restore the face's background. The normal viewer keeps its sound and captions;
`audio=0` also overrides browser speech (`tts=1`) and any saved speech preference.

Append `&body=match` to show the character's suggested body, `&body=hoodie`
for a fixed cut or `&body=none` for a portrait. This only affects that viewer.
Match follows temporary character changes and the return to your original face.
Omit `body` to use the pack as drawn.

## Routes

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Face viewer (auto-connects WS) |
| GET | `/dashboard` | 4-panel dashboard (chat, face, activity) |
| POST | `/api/state` | Push state or a [timed appearance](../../protocol/v1/spec.md#live-appearance) with optional Cut, Blend or Trace (auth + rate limited) |
| PUT | `/api/config` | Save a catalog character for use outside holds (auth + rate limited) |
| GET | `/api/state` | Read current state |
| POST | `/api/chat` | Proxy message to OpenClaw gateway (auth + rate limited) |
| POST | `/api/speak` | Set speaking state + start audio stream seq (auth + rate limited) |
| POST | `/api/audio` | Relay WAV chunk to viewers (binary or JSON; auth + rate limited) |
| POST | `/api/audio-done` | Signal end of audio stream (optional `{seq}`; auth + rate limited) |
| GET | `/api/history` | Read recent state history ring buffer |
| GET | `/health` | Server health |

### WebSocket

| Path | Role | Messages |
|------|------|----------|
| `/ws/viewer` | Face display | `state`, `appearance`, `audio`, `audio-seq`, `audio-done`, `pong` |
| `/ws/agent` | Agent | Accepts state JSON, `appearance`, `ping` |

## Behaviors

- **Idle timeout**: auto-returns to idle after 30s of no updates
- **Auto-sleep**: transitions to sleeping 5s after last agent disconnects
- **Rate limiting**: token bucket by client IP on write APIs (`/api/state`, `/api/speak`, `/api/audio`, `/api/audio-done`, `/api/chat`)
- **Local by default**: listens on `127.0.0.1` only. `FACE_HOST=0.0.0.0` opens it to the network, and the server then refuses to start without `FACE_API_KEY`
- **Auth**: `FACE_API_KEY` enables Bearer auth (and `?token=` fallback) on every write, the agent socket and `/api/history`
- **Web pages**: a browser page on another site cannot write or open the agent socket. The server's own pages and scripts without an `Origin` header are judged by the key alone; list other sites in `FACE_ALLOWED_ORIGINS`
- **Caller address**: rate limits use the connecting address. Set `FACE_TRUST_PROXY=1` only behind a reverse proxy that sets `X-Forwarded-For`
- **Body limits**: every write is refused from its declared size before it is read
- **What viewers get**: viewer links need no key. While the server listens only on this computer, viewers get captions and the voice. Once `FACE_HOST` opens it, they get the pose and a loudness track that moves the mouth, but no reply text, activity details or recording. `FACE_SHARE_CAPTIONS=1` and `FACE_SHARE_VOICE=1` share them; `0` keeps them private on this computer too
- **Audio seq**: monotonic counter for speech interruption handling
- **Audio safety**: `/api/audio` rejects oversized payloads (binary + base64 caps)
- **Chat safety**: `/api/chat` rejects oversized messages
- **Chat proxy**: forwards to OpenClaw gateway, response comes through state pipeline

## Environment

```
FACE_PORT=9999
FACE_HOST=127.0.0.1           # 0.0.0.0 to accept other machines (requires FACE_API_KEY)
FACE_API_KEY=
FACE_ALLOWED_ORIGINS=         # comma-separated sites whose pages may write, e.g. https://studio.example
FACE_TRUST_PROXY=             # 1 behind a reverse proxy that sets X-Forwarded-For
FACE_SHARE_CAPTIONS=          # 1 or 0: viewers see reply text and activity (default: 1 on this computer, 0 when opened)
FACE_SHARE_VOICE=             # 1 or 0: viewers hear the recording, not just a loudness track (same default)
FACE_IDLE_TIMEOUT=30000
FACE_MAX_VIEWERS=50
FACE_MAX_AGENTS=5
FACE_RATE_LIMIT=60
FACE_CHAT_MAX_CHARS=4000
FACE_AUDIO_MAX_BYTES=1048576
FACE_AUDIO_MAX_B64_CHARS=2097152
OPENCLAW_GATEWAY_URL=         # e.g. http://localhost:18789
OPENCLAW_GATEWAY_TOKEN=       # gateway auth token
OPENCLAW_SESSION_KEY=agent:main
```

## Troubleshooting

- Refuses to start with `FACE_HOST`: set `FACE_API_KEY` first.
- `403` from a browser page: add that page's site to `FACE_ALLOWED_ORIGINS`.
- Viewers on other machines see no captions or hear no voice: set `FACE_SHARE_CAPTIONS=1` or `FACE_SHARE_VOICE=1`.
- `401 Unauthorized` on write APIs: set matching Bearer token (or `?token=`) when `FACE_API_KEY` is configured.
- `429 Rate limited`: reduce burst volume or increase `FACE_RATE_LIMIT`.
- `413` on audio/chat: increase `FACE_AUDIO_MAX_BYTES`/`FACE_AUDIO_MAX_B64_CHARS`/`FACE_CHAT_MAX_CHARS` if intentionally sending larger payloads.
- Stuck speaking or clipped playback: verify plugin/TTS forward the same `seq` across `/api/speak`, `/api/audio`, and `/api/audio-done`.
