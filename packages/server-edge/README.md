# @agentface/server-edge

The hosted face server: Cloudflare Workers + Durable Objects. It runs [live.agentface.app](https://agentface.app/#claim) and my.agentface.app, and still answers on oface.io, the earlier address.

Same protocol as the Bun server, but runs on Cloudflare's edge network. Each claimed username gets its own isolated Durable Object with a persistent claim, settings and live state, WebSocket Hibernation, and per-face API key auth.

## Deploy

```bash
bun run build               # from the repository root; fills packages/server-edge/public
cd packages/server-edge
npx wrangler deploy        # set your own routes, KV namespace and secrets first
```

## Architecture

- **Worker** (`worker.ts`): username routing, claim API, availability check, static assets, auth gate
- **FaceRoom** (`durable-object.ts`): per-face state, WS fanout (Hibernation API), audio relay, chat proxy
- **Stored data** (`face-record.ts`, `gallery-index.ts`): each username's Durable Object is the only writer of its claim, key and settings; one further object owns the gallery listing
- **KV Registry** (`FACE_REGISTRY`): a public copy of each claim for admin name discovery, plus published faces and sessions. Viewer records and availability checks come from the face's own room.

### Addresses

`addresses.ts` decides what each hostname may do. One worker and one set of rooms serve them all.

| Address | For | Serves |
|---|---|---|
| `live.agentface.app/alice` | anyone, OBS, other screens, agents | the face, its sockets, key-protected updates |
| `my.agentface.app` | the signed-in owner | sign-in, names, keys, settings, gallery submissions |
| `oface.io` | existing links | both, as before |

The session cookie is set on `my` alone, so a page showing a face never receives it. `my.agentface.app/alice` redirects to the live face. A local server acts like `oface.io` under its own address.

Each hostname is a custom domain in `wrangler.toml`, so a deploy keeps its DNS record. GitHub sign-in returns to `https://my.agentface.app/auth/callback`.

### OBS and other browser sources

Once the live hostname is configured, paste `https://live.agentface.app/alice` into a browser source, replacing `alice` with a claimed name. No dashboard, sign-in, API key or custom CSS is needed. The face fills the source, with a transparent background, no captions and no sound. Streamed audio still moves the mouth. If audio is already in your mix, keep this default to avoid an echo.

| Append to the live link | Result |
|---|---|
| `?bg=face` | Paint the face's own background, for a full-screen display. |
| `?bg=chroma` | Solid green (`#00ff00`) for a capture that cannot preserve transparency. |
| `?bg=transparent` | Transparent, the default. |
| `?body=match` | Use each character's suggested body on this screen only, including temporary changes. |
| `?body=hoodie` | Keep a fixed cut across characters. Replace `hoodie` with any body shape ID. |
| `?body=none` | Show just the portrait. Omit `body` to keep the saved design. |
| `?audio=1` | Play the agent's streamed audio. |
| `?tts=1` | Play streamed audio, with browser speech as a fallback for text. Supports `tts-voice`, `tts-rate` and `tts-pitch`. |
| `?audio=0` | Mute both, even with `tts=1`. |
| `?captions=1` | Display the text sent with the face's state. |

The owner controls what reaches **all viewers** of a hosted face. Both options are off by default. In [Account](https://agentface.app/account), enable **Viewers see captions** to share reply text and activity details, or **Viewers hear the voice** to share WAV recordings. Without voice sharing, supported WAV clips produce a loudness track (`audio-level`) for lip sync instead. Browser TTS needs shared text, not voice sharing.

Combine options with `&`, e.g. `https://live.agentface.app/alice?bg=face&audio=1&captions=1`. A browser may require interaction before playback. These are **presentation choices, not permissions**: they cannot request withheld content, and muting a screen does not make shared data private. Never put credentials in a display link.

Ordinary (non-overlay) viewer pages play shared audio and show shared captions by default. Use `?audio=0&captions=off` to turn both off, including browser speech, without stopping mouth movement. The transparent overlay keeps both off unless explicitly requested.

On disconnect the face sleeps and retries automatically. A missing gallery or saved appearance falls back to Default with a console warning, not a banner on the stream. An unclaimed name still returns the availability page. Existing `oface.io` viewers keep their background, audio and text defaults.

Run `bun run qa:overlay` from the repository root to test the viewer locally with Playwright, an in-memory registry and a simulated agent.

### Username Routing

Every request with a username in the path routes to that face's Durable Object:

```
live.agentface.app/alice           → FaceRoom("alice"), serve viewer
live.agentface.app/alice/api/state → FaceRoom("alice"), state endpoint
live.agentface.app/alice/ws/viewer → FaceRoom("alice"), WebSocket
my.agentface.app/alice/dashboard   → redirect to dashboard with server param
```

Paths without a username are system-level:
- `/api/claim`, `/api/check/:username` — registration
- `/health` — health check
- `/agent-face.js` (also `/open-face.js`), `/faces/*` — static assets

### WebSocket Hibernation

Durable Objects use Cloudflare's Hibernation API. When no messages are being exchanged, the DO sleeps: WebSocket connections stay open but billing for time stops. Three rules keep it able to sleep (`live-state.ts`):

- **Nothing lives only in memory.** Sleeping drops it. The live state is saved after each change, except lip and eye movement, which is replaced many times a second. One-off text is never saved.
- **No timers.** A pending `setTimeout` keeps the room awake. The 30 s idle and 5 s agent-gone deadlines share the room's one alarm.
- **Pings do not wake it.** Cloudflare answers the exact text `{"type":"ping"}` itself.

### KV Registry

Public copy in Workers KV (`FACE_REGISTRY` binding), used to find names for admins. Only the username's Durable Object stores the record with its owner and key, and only it answers viewers and valid availability checks:

```json
{
  "username": "alice",
  "face": "zen",
  "config": { "head": { "enabled": true } }
}
```

### Username Validation

**Reserved names**: 70+ blocked names including system paths (`api`, `health`, `dashboard`, `auth`, `gallery`...), AI assistants (`claude`, `gpt`, `gemini`, `copilot`, `siri`, `alexa`...), platforms (`openai`, `anthropic`, `google`, `github`, `discord`...), and other squattable names. The worker serves these as site paths before any face.

**Names kept from new claims**: our own brands, hosts and pages (`agentface`, `agent-face`, `oface`, `open-face`, `my`, `live`, `lab`, `builder`, `use-cases`, `privacy`, `terms`, `security`, `abuse`, `report`, `oauth`, `callback`), and every bundled character's id and display name (both hyphenated and compact, e.g. `frog`, `pond-pop` and `pondpop`) from `faces/index.json` (`robot`, `kawaii`, `axolotl`...), so a new character is kept the moment it ships. They are no route of ours, so a face that already holds one keeps its viewer, settings, agent and owner routes; only a new claim is refused. Add a name to this list rather than the reserved one unless the worker itself answers it, so no existing face is hidden.

**Temporary holds**: set the optional Worker secret `HELD_FACE_NAMES` to a comma-separated list of exact slugs, for example `example-one,example-two`. Keep deployment-specific lists out of source. Case and surrounding spaces are ignored. Verify each entry with `GET /api/check/:username` (expect `available: false`, `reason: "reserved"`) and check an unrelated control. Do not test by claiming a real address.

A hold refuses new claims. An unclaimed viewer stops offering the address, but an existing room, its owner and its settings keep working. A hold neither proves nor restores ownership. It survives a release of the address until the entry is removed from the binding. When unset, only the normal name rules apply.

**Profanity filtering**: 12 blocked words, matched anywhere in the name, ignoring case and punctuation. The same list applies to Gallery names and descriptions.

**Names per account**: a GitHub account can hold 5 names. Admins have no limit. The account's Durable Object serializes claims and reserves a name and claim ID before the face write. Listings and quota checks verify candidates against live face rooms. Release and admin removal clear only the matching reservation. Lost replies can be checked again without guessing ownership from KV.

**Format rules**: 2-32 chars, lowercase alphanumeric + hyphens. No leading/trailing hyphens, no double hyphens (`--`).

## Routes

### System Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/claim` | Session (when OAuth enabled) | Claim a username, get API key |
| `GET` | `/api/check/:username` | None | Uncached check against the room, not a reservation. Returns 503 when unavailable. |
| `GET` | `/health` | None | Health check |

### Account claims

The hosted site checks `GET /auth/me` before enabling address controls. A signed-in response includes `"claimsVersion": 2`; a signed-out response has no version. For requests from `https://agentface.app` to `https://my.agentface.app`, send `X-Agentface-Claims: 2` on `POST /api/claim`, account and admin claim lists and actions, and `PUT /:username/api/config`. A missing or different version returns JSON 409 before any change. Reload the page rather than retrying a stale action.

This is a browser compatibility check, not authentication or a replacement for `X-Claim-ID`. It does not apply to the same-origin dashboard, agent clients without the site origin, local servers or other hosts. Availability checks and public configuration reads do not require it.

This storage layout expects new claims. Older unversioned records are not indexed or backfilled. Before switching a deployment that already has claims, decide how to handle them: they will not appear in the new account list. The server does not automatically reset existing names or keys.

Signed-in owners use `GET /api/account/claims`. Both this and the admin claim list return arrays of at most 20 summaries, without keys or saved definitions. Pass the response's `X-Next-Cursor` as the URL-encoded `cursor` query parameter until that header is absent, even on an empty page. Admin discovery uses eventually consistent KV names, never KV ownership.

Use `POST /api/account/claims/:username/reveal-key` to read one key without disconnecting agents, `POST /api/account/claims/:username/regenerate-key` to replace it, and `DELETE /api/account/claims/:username` to release the name. Send the listed `claimId` in `X-Claim-ID` on these actions, admin deletion and configuration changes to reject a stale card after reclaim. Signed-in claim and rotation return a key by default; the website sends `Prefer: return=minimal` to omit it until an explicit reveal.

### GitHub OAuth

GitHub OAuth is optional — when `GITHUB_CLIENT_ID` is not set, auth is skipped and claim works without login (backward compatible).

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/auth/login` | None | Redirect to GitHub OAuth authorize URL |
| `GET` | `/auth/callback` | None | Exchange code for token, create session in KV (7-day TTL) |
| `GET` | `/auth/me` | Session cookie | Returns `{ authenticated, user, avatar }` |
| `POST` | `/auth/logout` | Session cookie | Clear session, delete cookie |

Sessions are stored in KV with 7-day TTL. On my.agentface.app the cookie is `SameSite=Lax; Secure`, since agentface.app is the same site. On oface.io it stays `SameSite=None; Secure`.

### Gallery API

Community gallery for user-submitted face packs. When GitHub sign-in is configured, publishing needs a signed-in account, and each account can publish 10 faces an hour, counted exactly in the account's Durable Object. Without sign-in (a private deployment), anyone can publish and a rough limit of about 10 an hour per IP address applies, kept in KV.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/gallery` | Session when OAuth is enabled | Submit a pack under your signed-in GitHub name |
| `GET` | `/api/gallery` | None | List all gallery packs (metadata only) |
| `GET` | `/api/gallery?limit=500` | None | Public metadata in ID order. Supply `limit` (1-500) on every request. Response: `{items, next}`; pass a non-null `next` as `after` for the next page (exclusive). No snapshot across concurrent edits. |
| `GET` | `/api/gallery/:id` | None | Read the published pack snapshot. This does not count a download. Use the listing for current totals, not the snapshot's original `downloads` field. |
| `POST` | `/api/gallery/:id/download` | None | Report a download start once, with no body. Returns `{ downloads }`. Browser requests must come from the site or API origin. |

Counts are best-effort signals of intent, not completed saves or unique people. Serve the file independently and do not retry the POST. Gallery previews, shared links, Remix, dashboard reads and Builder exports are not downloads of the published submission. Detail GETs read KV only. An accepted report updates one index entry without rewriting the pack; before index initialization it may also read that pack once. No per-viewer state is stored.

### Admin API

Admin endpoints need a session whose GitHub account number is listed in the `ADMIN_GITHUB_IDS` secret, separated by commas. Without it there are no admins. Account numbers are used instead of usernames because a username can be changed and then taken by someone else.

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/admin/gallery` | Admin session | List all gallery submissions |
| `DELETE` | `/api/admin/gallery/:id` | Admin session | Remove a gallery submission |
| `PUT` | `/api/admin/gallery/:id` | Admin session | Update submission (featured, name, description, tags) |
| `GET` | `/api/admin/claims` | Admin session | Page through verified claim summaries |
| `DELETE` | `/api/admin/claims/:username` | Admin session | Release a claimed face |
| `GET` | `/api/admin/bans` | Admin session | List banned accounts |
| `PUT` | `/api/admin/bans/:githubId` | Admin session | Ban a GitHub account number. Optional body: `reason`, `githubUser` |
| `DELETE` | `/api/admin/bans/:githubId` | Admin session | Lift a ban |

A banned account cannot sign in, and sessions it already has stop working. Bans are kept in KV, so one can take up to a minute to reach every location. Banning doesn't remove the account's faces or Gallery entries; remove those separately. The admin claim and Gallery lists show each owner's account number (`githubId`, `authorId`). Admins cannot be banned.

Each face accepts 30 updates a second from its HTTP API and agent sockets together. Extra HTTP updates get `429`, and extra socket messages are dropped.

### Per-Face Endpoints

All per-face endpoints are namespaced under `/{username}/`:

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/{username}` | None | Face viewer (full-screen) |
| `GET` | `/{username}/dashboard` | None | Dashboard redirect |
| `GET` | `/{username}/api/state` | None | Read current state |
| `POST` | `/{username}/api/state` | API key | Push state or a [timed appearance](../../protocol/v1/spec.md#live-appearance) with optional Cut, Blend or Trace |
| `GET` | `/{username}/api/config` | None | Read face config |
| `PUT` | `/{username}/api/config` | API key or owner session on the account host | Update appearance or viewer sharing |
| `POST` | `/{username}/api/speak` | API key | Start speaking sequence |
| `POST` | `/{username}/api/audio` | API key | Push audio chunks |
| `POST` | `/{username}/api/audio-done` | API key | End audio sequence |
| `GET` | `/{username}/ws/viewer` | None | WebSocket (public viewing) |
| `GET` | `/{username}/ws/agent` | API key | WebSocket (agent push) |

### Unclaimed Usernames

Visiting `live.agentface.app/unclaimed-name` serves an "available" landing page instead of a face viewer.

The viewer page, `GET /api/config` and the viewer socket all read the name's Durable Object, never KV. KV can take up to a minute to show a claim, a release or a new owner at other edges, and older copies held more than viewers may see. Reading the room means a face claimed seconds ago shows as itself, a released name shows this page at once, and a name with a new owner never shows the old owner's art. Viewers already watching switch to the default look on release and to the new face on the next claim. Malformed names and system paths never wake a room. Names reserved for new claims only are still checked for existing owners. If no owner is found, only claimable addresses show a claim link.

What leaves the room for viewers is fixed: `username`, `face`, and from `config` only `pack`, `look`, `outfit`, `captions` and `voice`. Keys, owners, claim numbers and any other setting stay inside.

`GET /api/check/:username` asks the room for a boolean, never a drawing, key or owner.
Each valid candidate costs one room request, so the form waits for a pause in typing.
Malformed or reserved candidates are rejected without a room lookup. A positive
answer is not a reservation; a concurrent claim can still win. The account page
handles the resulting `409`. Run `bun scripts/measure-rooms.ts` at the project root
for the local operation counts, not a billing estimate.

### Limits

| What | Limit | When it is reached |
|------|-------|--------------------|
| Viewer sockets per face | 50 | The next viewer gets `503` and `<agent-face>` retries with growing back-off, up to a minute apart |
| Viewer sockets per address | 10 (an IPv4 address, or an IPv6 /64) | `503` for that address only |
| Agent sockets per face | 5 | `503` |
| Updates per face | 30 a second, HTTP and agent sockets together | `429` |
| Audio chunk | 1 MB as WAV, 2 MB of base64 in JSON | `413` |
| Settings (`config`) | 256 KB | `413` |

Seats are shared fairly, so a dropped OBS source gets back in without the agent key. A viewer socket that has answered no ping for 75 seconds has dropped (`<agent-face>` pings every 30 s), and gives its seat to the next viewer first. In a full room, a newcomer can then take a seat from the address holding the most, down to an even share; that socket closes with code `4008`. A room filled by 50 different addresses stays full. Pings are answered by Cloudflare without waking the room, so idle viewers cost no requests.

### Dashboard Redirect

`my.agentface.app/alice/dashboard` redirects to the dashboard HTML with a `server` query param pointing at the face's WebSocket, so the dashboard connects to the correct Durable Object.

## Per-Face Auth

Per-face API keys are generated at claim time (`oface_ak_` prefix). Auth is required for write endpoints:

```
Authorization: Bearer oface_ak_xxxxxxxxxxxx
# or query param
?token=oface_ak_xxxxxxxxxxxx
```

Public endpoints (viewer, `GET /api/state`, `GET /api/config`, `/ws/viewer`) require no auth.

Changing a key or releasing a name disconnects agents that are already connected, and the old key stops working. A released name can be claimed again.

Keys are checked by the face's own Durable Object, not by KV, so a new key works and an old one stops at once everywhere. A signed-in owner may change settings without an agent key. Ownership follows the GitHub account number, not the login spelling. KV-only records are not adopted.

Anything done with a sign-in that changes data must come from the server's own address or one of its trusted sites, checked by `Origin`. This blocks another site from using a visitor's sign-in through a hidden form. Account, claim and key responses are sent with `Cache-Control: private, no-store`.

| Address | Trusted sites | Session cookie |
|---------|---------------|----------------|
| `live.agentface.app` (and any other `*.agentface.app` but `my`) | none: no sign-in, no account routes | never set |
| `my.agentface.app` | `https://agentface.app`, `https://my.agentface.app` | `SameSite=Lax`, this host only |
| `oface.io` | `https://openface.live`, `https://oface.io` | `SameSite=None`, this host only |
| `localhost`, `127.0.0.1` | as oface.io, plus pages on `http://localhost` or `http://127.0.0.1` | as oface.io |

Pages on the visitor's own computer may act only for a server that is on that computer too. A public address never trusts them: any local program could serve one.

To retire a site, set `RETIRED_ORIGINS` to a comma-separated list of origins, for example `https://openface.live`. A retired site can no longer send account actions, read account answers or be returned to after sign-in. Viewers need no trust, so faces keep working on every address. Unset, the list above applies; retiring a hosted site is the owner's decision.

## Saved Appearance

`PUT /{username}/api/config` accepts `face` (a bundled id or `gallery:<id>`) and `config`. `config.pack` holds a complete custom face and is shown in place of `face`; setting either one replaces the earlier custom look. The dashboard also stores `config.look`, the choices behind a custom face. Settings are limited to 256 KB.
