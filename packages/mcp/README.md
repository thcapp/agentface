# @agentface/mcp

An MCP stdio server that gives Claude and other MCP clients eight tools to control Agentface. It sends HTTP requests to a running face server.

## Usage

Run `bun install` from the repository root. For a local display, start `bun run dev` in another terminal. The MCP bridge runs from the checkout, not npm:

```bash
FACE_URL=http://127.0.0.1:9999 bun packages/mcp/src/index.ts
```

Normally your MCP client launches this process and communicates over stdin/stdout. For clients that use `mcpServers`, replace the absolute path below with your checkout path. Use the full path to Bun if your client does not inherit your shell's `PATH`.

```json
{
  "mcpServers": {
    "agentface": {
      "command": "bun",
      "args": ["/absolute/path/to/agentface/packages/mcp/src/index.ts"],
      "env": { "FACE_URL": "http://127.0.0.1:9999" }
    }
  }
}
```

## Tools

| Tool | Description |
|------|-------------|
| `set_face_state` | Set state, emotion, intensity, compound blend, color |
| `set_face_look` | Control eye gaze direction (x, y) |
| `face_wink` | Wink one eye with auto-reset timer |
| `face_speak` | Replace the previous line via `/api/speak`, with `text` (up to 500 characters), an optional `duration` (500-30000 ms, default 3000) and the line's `emotion`, blend and intensity |
| `set_face_progress` | Set progress for working/loading states |
| `face_emote` | Set emotion, optional intensity and a secondary blend |
| `get_face_state` | Read current state |
| `face_reset` | Reset to defaults |

`face_speak` requests a new speech sequence with `expectAudio: false`. It sends no audio. The viewer moves the mouth while the line lasts. Enable browser TTS on the viewer to hear it. The relay returns that line to idle when the duration elapses, unless something newer has taken over. The feeling stays on the face until the next one.

When a client connects, the server also sends the model short instructions on when to use the face.

## Environment

- `FACE_URL`: base URL without a trailing slash, query string or `/api`. Defaults to `http://127.0.0.1:9999`. Use `https://live.agentface.app/<name>` for a hosted face.
- `FACE_API_KEY`: required for a claimed face or a protected local server. Supply it privately through your MCP client's environment. Never include it in a viewer link.

Hosted faces do not send words to viewers by default. To share reply text and any activity details with **all viewers**, enable **Viewers see captions** for that address in [Account](https://agentface.app/account). Then open `https://live.agentface.app/<name>?captions=1&tts=1` for captions and browser speech. A browser may require interaction before playback.
