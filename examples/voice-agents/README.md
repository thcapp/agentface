# LiveKit and Pipecat with Agentface

[adapters.mjs](./adapters.mjs) is a standalone browser module, not part of the
element bundle. It observes an SDK object **your app already owns** and sets only
`face.state` and `face.amplitude`. It doesn't connect, fetch, log, read transcripts,
request devices, play audio, or require credentials. These examples don't change
what your app or provider sends.

## Run offline

From the repository root, with Node 22:

```sh
node --test examples/voice-agents/adapters.test.mjs
```

These are **synthetic events**, not recordings or real calls. The tests use local
emitters and plain face targets. They cover turns, overlapping speech, silence,
interruptions, late events, replacement and disconnect. They do not verify a
provider connection, permissions, transport timing or audio playback.

## In an existing app

Load the [element](../../packages/element/README.md) locally and mount
`<agent-face id="avatar"></agent-face>` without a relay. After
`await customElements.whenDefined("agent-face")`, use **one** of the following.
The imports are relative to this directory. The host app supplies the SDK objects;
neither example starts a call.

### LiveKit

```js
import { attachLiveKit } from "./adapters.mjs";

// room: connected livekit-client Room. agentIdentity: chosen by your app.
const face = document.querySelector("#avatar");
const agent = room.remoteParticipants.get(agentIdentity);
const detach = attachLiveKit(face, room, agent); // after the agent has joined
// Call detach() on teardown.
```

Pass a current remote agent (`isAgent`), not just the loudest speaker.
The binding reads [`lk.agent.state`](https://docs.livekit.io/frontends/build/agent-state/)
at attachment and on `participantAttributesChanged(changedAttributes, participant)`.
Initializing maps to loading; listening, thinking and speaking map directly;
anything else maps to idle. Leaving speaking cuts the level immediately, including
on interruption. `activeSpeakersChanged(speakers)` reads only the selected
participant's level, or zero when absent. This is a coarse speaker meter, not
phoneme timing. Your app needs to receive speaker updates for that agent.

On participant departure, room disconnect, or reconnect **start**, this binding
ends. Bind the current agent again after reconnect, even for the same identity.
See LiveKit JS [room callbacks](https://docs.livekit.io/reference/client-sdk-js/types/RoomEventCallbacks.html),
[speaker updates](https://docs.livekit.io/reference/client-sdk-js/enums/RoomEvent.html#activespeakerschanged)
and [RemoteParticipant](https://docs.livekit.io/reference/client-sdk-js/classes/RemoteParticipant.html).

### Pipecat

```js
import { attachPipecat } from "./adapters.mjs";

// client: your PipecatClient. Bind before botReady to catch the first turn.
const face = document.querySelector("#avatar");
const detach = attachPipecat(face, client);
// Call detach() on teardown, including a failed connection.
```

Use one bot as the only remote audio source. Target:
`@pipecat-ai/client-js` [1.20.0](https://github.com/pipecat-ai/pipecat-client-web/blob/client-js-v1.20.0/client-js/CHANGELOG.md)
with [RTVI speaking and interruption notifications](https://docs.pipecat.ai/api-reference/standards/rtvi/2.5.0#bot-interrupted)
enabled. These are [client events](https://docs.pipecat.ai/api-reference/client/js/callbacks),
not raw wire messages; see the [typed event names and payloads](https://github.com/pipecat-ai/pipecat-client-web/blob/client-js-v1.20.0/client-js/rtvi/events.ts).

- `botReady` (or already ready) starts listening. Binding mid-turn cannot reconstruct speech.
- `botLlmStarted` / `botLlmStopped` show thinking only outside speech.
- `botStartedSpeaking` opens the gate for `clientBotAudioLevel(level)`. That's a
  number measured at the client, not a server `{value}`, microphone level, or the
  deprecated `remoteAudioLevel(level, participant)`. The transport must supply it.
- `botStoppedSpeaking` or `botInterrupted` returns to listening. User speech alone
  can overlap playback. Bot or client disconnect ends the binding.

## Ownership and limits

Keep the returned `detach` function. Call it before removing the face; it is safe
to call twice. Rebinding the same face releases the old listeners and timer.
Don't simultaneously drive it with relay audio, TTS or `attachLipSync`.

Levels are clamped to 0-1. Zero clears amplitude, not the speaking pose. If a
meter goes quiet without a final zero, amplitude resets after 500 ms; only state
events change the pose. Without meter updates you get poses only. Old callbacks
and levels outside speaking are ignored. Use one ordered session per binding:
a late same-session sample arriving during a new speaking turn has no turn ID
and cannot be distinguished from new audio.
