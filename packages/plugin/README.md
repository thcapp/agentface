# @openface/plugin

OpenClaw plugin that drives an Open Face server from agent lifecycle events.

## Install

From the repository root, build a self-contained folder and copy it:

```bash
bun install
bun run build:plugin
cp -r packages/plugin/dist ~/.openclaw/plugins/openface
```

Copy `dist`, not the package folder. The source imports another package from this repository and does not load on its own.

## Configure

In `~/.openclaw/openclaw.json`:

```json
{
  "plugins": {
    "entries": {
      "openface": {
        "enabled": true,
        "config": {
          "face_url": "http://localhost:9999",
          "face_api_key": "",
          "tts_enabled": false,
          "tts_url": "http://localhost:9200"
        }
      }
    }
  }
}
```

## How It Works

| Agent Event | Face State |
|-------------|-----------|
| `message_received` | listening |
| `before_agent_start` | thinking |
| `before_tool_call` | working (with tool description) |
| `after_tool_call` | thinking |
| `agent_end` | speaking + text + emotion |
| `session_start` | idle + happy |
| `session_end` | sleeping |

### Single Authority Model

- **This plugin** owns state transitions — it's the only thing that pushes `speaking`
- **TTS server** owns audio delivery — just streams WAV chunks
- **Viewer** owns amplitude — extracts RMS from the waveform client-side

The `message_sending` hook is intentionally not used — it caused duplicate speaking pushes. `agent_end` is the single authority for the speaking transition.

### Delivery

- Updates are sent one at a time and in order. Only the newest waiting state is kept, so a retry never overwrites a later state.
- A request is retried once, and only if the server cannot have handled it (connection failure, 429 or 503). A reply is never spoken twice.
- Each turn cancels timers left by the previous one. During long work the state is refreshed every 20 seconds so the server does not return the face to idle.
- `agent_end` awaits `/api/speak` and uses the returned `seq`. If it fails, the face returns to idle.
- With TTS on, the plugin sends `{text, seq, faceUrl, faceApiKey?}` to `/tts/speak`. Audio is only promised when the reply contains words outside code blocks. If the TTS server refuses, the face returns to idle.
- `faceApiKey` is sent only to a TTS server on this machine or over HTTPS.

### What Gets Filtered

- Replies from turns OpenClaw marks as `cron`, `heartbeat` or `memory`
- The silent markers `HEARTBEAT_OK` and `NO_REPLY`, and raw JSON tool output
- Short operational text such as "token synced" or "done", but only when no person is known to be waiting. After `message_received`, short replies like "Yes." are spoken.
- Internal tools (memory, Discord sync, message polling)

## Troubleshooting

- Face never speaks: confirm `face_url` is reachable and `/api/speak` auth matches `face_api_key`.
- TTS audio plays but lip sync desyncs: ensure TTS echoes plugin-provided `seq` to `/api/audio` and `/api/audio-done`.
- Frequent idle fallbacks: indicates `/api/speak` failures/timeouts; check server logs and network path.
