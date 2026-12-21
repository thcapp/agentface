# @agentface/renderer

Canvas2D face rendering engine. Zero dependencies.

## Usage

```ts
import { FaceRenderer } from "@agentface/renderer";

const renderer = new FaceRenderer({ canvas: myCanvas });
renderer.resize(myCanvas.clientWidth, myCanvas.clientHeight); // repeat on layout changes
renderer.start();
renderer.setState({ state: "thinking", emotion: "happy" });
renderer.loadFace(faceDefinition); // from .face.json
```

## Character changes

`loadFace(definition)` cuts immediately. To animate a later change on a running, visible canvas:

```ts
renderer.loadFace(owl, { style: "trace", ms: 640 });
```

Use `"blend"` when switching from a full-screen face or changing bodies. Use `"trace"` to follow the outline between two heads. It samples each contour once on a small private canvas and falls back to Blend when the outline isn't available. Neither effect resets live speech. Going back during Trace retraces the displayed pose; an unrelated interruption fades from that frame rather than stacking more renderers.

For a direct renderer, call `renderer.setReducedMotion(true)` when the viewer prefers reduced motion. Animated requests then use a short fade. The web component tracks the preference automatically. See [timings and fallbacks](../../protocol/v1/spec.md#live-appearance).

From a repository checkout, run `bun run qa:transitions` for the browser checks or `bun --no-env-file scripts/qa-transition.ts /tmp/agentface-strips` to inspect Blend at three sizes.

## Optional bodies

`withBody` returns a copy. Apply each choice to the original definition, not the previous result:

```ts
import { parseBodyChoice, withBody } from "@agentface/renderer";

function chooseBody(value: string) {
  renderer.loadFace(withBody(faceDefinition, parseBodyChoice(value)));
}

chooseBody("match"); // or "cloak" for a named cut, "none" to hide, "pack" to restore
```

A named cut or a matching preset replaces the cut and colors. Without a preset, `match` keeps the pack unchanged. Adding the first body to a fullscreen portrait sets `geometry.body.head` to `"circle"`. It disappears when the body is hidden. Changing cuts keeps an existing body's head choice, including bare features. Use `withBody(faceDefinition, "cloak", { roundHead: false })` to suppress the temporary head, or `roundHead: true` to request a circle. Neither overrides an authored head.

- Build a picker with `BODY_SHAPES` and `BODY_LABELS`. `parseBodyChoice` maps `off` to `none` and unknown values to `pack`.
- `bodyPreset(face)` returns the validated suggestion or `undefined`. `hasBody(face)` checks visibility. `resolveBody(face)` reads the resulting dimensions, colors and motion defaults without writing them back.
- `isHeadless(face)` tests for a fullscreen portrait, ignoring body fallbacks. `effectiveHeadShape(face)` includes the active fallback. `withRoundHead(face)` instead gives a fullscreen portrait a plain round head on a copy, independent of any body.

For example, to recolor a cut and reduce its arm gestures before loading it:

```ts
const custom = withBody(faceDefinition, "hoodie");
custom.palette.body = { fill: "#217F72", stroke: "#112A34", accent: "#FFD358" };
if (custom.geometry.body) custom.geometry.body.motion = { gesture: 0.5 };
renderer.loadFace(custom);
```

See the [pack fields and illustrated head fit hints](../../protocol/v1/spec.md#body-module-v1) to offer a matching body without enabling it.

## Architecture

```
FaceRenderer
  ├── interpolation.ts  — state interpolation engine (the "feel")
  │     └── emotion blending, intensity scaling, state transitions
  ├── draw.ts           — Canvas2D rendering
  │     ├── drawEyeShape()       — per-style eye geometry
  │     ├── computeSpecularCenter() — bounded specular placement
  │     └── drawFace()           — main render (background, eyes, mouth, brows, effects)
  ├── blink.ts          — blink system + micro-expressions + anticipation
  │     ├── updateBlink()         — per-state intervals, asymmetric speeds
  │     ├── updateMicro()         — two-tier saccades (jitter + glance)
  │     ├── triggerAnticipation() — pre-movement on state transitions
  │     └── updateAnticipation()  — decay anticipation offsets per frame
  ├── face-loader.ts    — .face.json parsing
  │     ├── applyFaceDefinition() — geometry, colors, animation params
  │     └── personality wiring    — energy→speed, warmth→bias, etc.
  ├── math.ts           — dlerp, saccadeLerp, color conversion
  ├── face-generator.ts — procedural pack generation (archetypes, palettes, interpolation)
  └── types.ts          — all shared types and enums
```

## Rendering Design

### Outlines and layers

**Eyes**: The outline clips the pupil, glint and optional cover. Each eye can override its shape and marks. The `ink` style tilts the whole eye, including the lashes, and pulls its two contours together into a curved lid. A squint lifts the lower contour. Pupil and highlight placement use that same opening.

**Mouth**: Choose a style in `geometry.mouth.style` and a base renderer in `geometry.mouth.renderer`. For a simple curve, `line` draws the stroke and `fill` opens the shape. Use `rendererByState` and `rendererByEmotion` for exceptions. A matching fill overrides a matching line. Face uses a line at rest but opens for speech, reactions, listening, alert and selected emotions.

**Additional features**: Eyelashes, noses, layered face decorations and independent feature colors.

### Eye Styles (16)

Each face pack defines `geometry.eyes.style`:

| Style | Shape |
|-------|-------|
| `oval` | Bezier ellipse |
| `round` | Circular with squint |
| `rectangle` | Rounded-corner rectangle |
| `dot` | Perfect circle |
| `almond` | Tapered almond |
| `crescent` | Moon curve |
| `star` | Star |
| `heart` | Heart |
| `cat` | Vertical slit |
| `cross` | Plus sign |
| `diamond` | Rhombus |
| `semicircle` | Half-circle |
| `ink` | Expressive oval with a curved wink, as in [Face](../../faces/community/classic.face.json) |
| `pill` | Capsule with rounded ends. Pupils and glints tilt and close with the eye. |
| `happy` | A pair of raised chevrons (`^ ^`) |
| `squeeze` | A pair of inward chevrons (`> <`) |

Unsupported shared eye styles throw at load time. Happy and squeeze are closed marks: they flatten on a blink or wink. They hide pupils, glints, lid covers and lashes without discarding any settings. Each eye uses its own resolved style, so an open eye alongside a mark keeps its layers.

### Pupil Shapes (10)

Set via `geometry.eyes.pupil.shape`: circle, slit, star, heart, diamond, cross, ring, flower, spiral, none.

### Specular Shapes (8)

Set via `geometry.eyes.specular.shape`: circle, star, crescent, dual, line, cross, ring, none.

### Mouth Shapes (14)

Set via `geometry.mouth.style`: curve, cat, slit, zigzag, pixel, circle, fang, storybook, equalizer, smirk, wave, none, grill, readout.

The grill opens with speech and cuts slots through the active line or fill color. Narrow renders use three slots instead of five.

`readout` switches between an expressive line, three thinking lights, four working lights and a speech meter. Use `palette.mouthStroke` for the LEDs. `equalizer` keeps its bars in every pose. For a phosphor smile instead, set `storybook` with an explicit `palette.mouthFill`. Omit that color for painted teeth and tongue.

### Authoring an expressive face

- Set `geometry.eyes.style` to `ink` for an expressive, curved lid. Gaze never slides the ink eye itself. Enable a contrasting pupil for visible gaze. Mixed eye styles use their own contours.
- Set `geometry.mouth.opticalSizing` to `true` to strengthen thin line curves and fit fewer, heavier equalizer bars in small previews. Off by default. Below 160 px on the shorter side, the renderer uses the available mouth width and stroke thickness, not the character name. Live faces use CSS pixels; stills use output pixels after cropping. Eyes and scene framing do not change.
- Under `states.<state>`, set `mouth` (opening), `mouthWidth`, `mouthAsym`, `happiness`, `confusion`, `squint`, `slopeL` and `slopeR` to shape the resting expression. Under `emotionDeltas.<emotion>`, add adjustments, including `winkLeft` and `winkRight` (0 open, 1 closed). A direct wink can still close an eye.
- With `storybook`, `mouthRound` pulls the corners in for an O and `mouthTeeth` sets the visible bite. Use 0-1 in states, signed offsets in emotion deltas. The mouth blends completed resting poses, including the effects of `mouthMin`, `mouthMax` and `mouthMult`. Set `geometry.mouth.rendererByState.speaking` to `fill` for a talking mouth.
- To speak, drive `amplitude` in Speaking or call `renderer.setArticulation(true)` over another awake action. Listening and sleeping do not articulate. Storybook replaces the resting jaw with the speech gesture, not the emotion. Physical mouth constraints still apply. Supply optional local timing with `renderer.setViseme(shape)`; see the [element example](../element/README.md#timed-speech). No recording or phoneme model is bundled in the renderer.


### Head Shapes (24)

Set via `geometry.head.shape`: fullscreen, circle, rounded, oval, squircle, hexagon, diamond, egg, pill, shield, cloud, octagon, heart, star, flower, drop, ghost, cat, bear, bunny, bubble, toast, gem, sprout.

`fullscreen` leaves the face unbounded. A plain shape fits the features, glasses and expression range together without resizing on each blink. Its width and height set the box; oval and pill use 77% and 64% of its height respectively. Hats mount at the crown and neckwear and bodies follow the chin. Illustrated heads keep their own authored proportions and mounts. To replace an illustration with a shape, set `geometry.head.artwork` to `"none"`.

### Brow Styles (9)

Set via `geometry.brows.renderer`: line, flat, block, none, arch, angled, thick, dot, tapered. Tapered brows narrow toward the temples.

For generated faces, set `style.eyeStyle`, `style.browRenderer` and optionally `style.mouthStyle` on the archetype passed to `generateFromArchetype`. Omitting the mouth style keeps the original curve.

### Eyelash Styles (7)

Set via `geometry.eyes.eyelash.style`: none, simple, thick, wing, bottom, full, spider.

### Nose Styles (6)

Set via `geometry.nose.style`: none, dot, line, triangle, L, button.

### Face Decorations (10)

Set via `geometry.decorations[]`: freckles, tears, sweat, scar, stripes, sparkles, bandaid, hearts, stars, lines.

### Per-Eye Overrides

Set `geometry.eyes.leftOverride` and `geometry.eyes.rightOverride` to change each eye's style, pupil shape, pupil color, specular shape or specular size independently.

### Dual-Color System

Per-feature fill and stroke colors use `palette.eyeFill`/`palette.eyeStroke` and `palette.mouthFill`/`palette.mouthStroke`.

### Pupil + Specular Separation

Pupil and specular reflections are independent systems:
- pupil: anatomical, usually darker, higher gaze follow (`geometry.eyes.pupil.lookFollow`)
- specular: lighting cue, usually bright, lower gaze follow (`geometry.eyes.specular.lookFollow`)

The master switch is `geometry.eyes.pupil.enabled`. On an enabled pupil, `visibleByState` wins over `visibleByEmotion` (primary emotion); an unlisted combination shows the pupil. For example, `"visibleByEmotion": {"happy": false}` plus `"visibleByState": {"speaking": true}` hides a happy pupil except while speaking. Leave both maps out for ordinary eyes. Neither map changes the shine.

Specular position is driven by pack-configured base shift plus bounded gaze displacement:
- base: `specular.shiftX/shiftY` (normalized 0-1 within eye bounds)
- gaze offset: `lookX/lookY` scaled by `specular.lookFollow`
- final center is clamped to eye bounds

`ctx.clip()` on the eye path is kept as a hardware safety net. Specular shapes match eye style (rounded-rect for rectangles, ellipse for curved styles).

Deprecated keys are rejected at load time:
- `geometry.eyes.highlight` → use `geometry.eyes.specular`
- `palette.highlight` → use `palette.specular`
- `geometry.mouth.speakingFill` → use `geometry.mouth.rendererByState.speaking = "fill"`

### Animation Pipeline

Each frame:

```
1. triggerAnticipation()  — queue pre-movement if state just changed
2. updateAnticipation()   — decay anticipation offsets
3. interpolate()          — proportional feature system
   ├── state targets      — base mouth, brows, eyes per state
   │   └── eye base scales come from `geometry.eyes.stateScales`
   ├── emotion deltas     — additive, scaled by intensity, blended if compound
   ├── idle variations    — emotion-specific oscillations (tremble, bounce, droop)
   ├── proportional coupling:
   │   ├── brows respond to eye scale
   │   ├── slope responds to squint + brow direction
   │   ├── blush tracks happiness
   │   ├── confusion drives brow asymmetry
   │   ├── gaze parallax (eyes compress sideways)
   │   ├── per-eye gaze asymmetry
   │   └── squint reduces lid
   ├── micro-expressions  — jitter + glance offsets
   ├── anticipation offsets
   ├── feature locks     — preserve state baselines after all expression layers
   ├── pose constraints  — preserve authored values; clamp only outside bounds
   ├── interpolation     — smooth movement toward the constrained pose
   └── blink              — per-state intervals, asymmetric close/open
4. drawFace()             — render everything from interpolated values
```

### Unified Transitions

When the state or primary emotion changes, the main pose channels get a 1.5x speed boost for 300 ms. A speaking Storybook mouth uses separate lip and cheek speeds so a brief consonant does not pull the entire face out of pose.

### Pose Constraints

Expression targets retain their authored values inside the configured bounds, including zero and equal minimum/maximum constraints. Locks and constraints apply after expression layers and anticipation; frame-rate-independent interpolation then smooths movement toward the resulting pose. Transition and personality multipliers saturate interpolation speed at 1 to avoid non-finite results at high refresh rates.

These are hard safety bounds on targets, not a soft-knee expression compressor: inputs beyond a bound saturate. This intentionally replaces the earlier global tanh policy, which changed valid poses, including neutral zero. `softLimit()` remains for symmetric, zero-centered secondary body motion; it preserves only the range midpoint. Any future facial soft knee must be an explicit authored response curve, not hidden inside constraint validation.

Micro-expressions and automatic glances are temporary gaze offsets. They do not modify the persistent look direction returned by `getState()`.

### Character Frame And Transparency

An antenna with `followHead: true` uses the fitted crown (or the first enabled hat) as its origin. Its anchor X scales with the head width, and Y is an offset in scene units. Bloom uses this so that dressing and then changing the head gives the same placement as dressing last. Omit the flag for fixed scene coordinates.

Accessory physics and drawing use the same `computeSceneFrame()` scale and shake-adjusted origin. For antennas the frame includes the reach of all segments, strokes and tips across the authored angle, curve, curl and tip-size overrides. That envelope stays fixed through expression changes: an alert pose does not zoom the character out. The rendered base follows the current head even between physics ticks.

Framed characters limit alert shake to the available side clearance. The original unbounded fullscreen face keeps its full shake. Very small icons use a proportional inset instead of losing 12 pixels on each side. Custom artwork, unusually strong physics and body motion still need a transparent-background check; these estimates are not an arbitrary-path clipping guarantee.

Canvas contexts are created with alpha support so `setStyle("minimal")` works after an opaque style. Opaque styles still paint the full background.

For plain heads, the head offset moves the fitted facial features with the silhouette. Hats reserve raised-brow space and glasses reserve the lens stroke and full gaze travel. The renderer can float state cues beside a crowded outline. Custom artwork retains its own authored feature coordinates. Use `bun run qa:characters --full` to test all bundled features on all fitted shapes in every state/emotion pairing. The shorter default run checks a subset of poses and includes Studio/Magic rim contacts at 96 and 256 px.

From the repository root, `bun run qa:characters` builds current sources in a temporary directory and runs Chromium checks for every manifest pack across states/emotions, antenna attachment after resize, and transparency switching at device pixel ratios 1 and 2. For both Lobsters it also inspects the roots and tips painted by `<agent-face>` at 60 and 144 Hz, including the first alert frames after resize. It prints the artifact directory containing JSON results and contact sheets. These checks establish rendering contracts; the images still need art direction and visual review.

### Personality Parameters

Face packs define personality traits that modulate the animation:

| Trait | Maps to | Range |
|-------|---------|-------|
| `energy` | `animSpeed` — animation speed multiplier | 0.6x – 1.4x |
| `expressiveness` | `animRange` — parameter range multiplier | 0.4x – 1.6x |
| `warmth` | `warmthBias` — happiness baseline offset | -0.15 – +0.15 |
| `stability` | `microFreqMult` — micro-expression frequency | 0.5x – 2.0x |
| `playfulness` | `playMult` — asymmetry and sway amplitude | 0.5x – 1.5x |

### Color Blending

Emotion colors blend with state colors (not override):

```
finalColor = lerp(stateColor, emotionColor, emotionColorBlend * intensity)
```

A pack can set `palette.emotionColorBlend` from 0 (state only) to 1 (full emotion color at full intensity). Face uses 0.965. A missing emotion color uses a procedural shift of the state color. For a non-neutral secondary emotion, `emotionBlend` mixes the two resulting colors. An explicit `color` overrides both.

## Key Features

- 16 eye styles, 10 pupil shapes, 8 specular shapes with per-style containment math
- 14 mouth styles, including Readout, amplitude-driven Equalizer and timing-aware Storybook
- 23 fitted head silhouettes plus the original fullscreen face
- Saccade-aware gaze (large jumps snap, small adjustments drift)
- Anticipation (50-120ms pre-movement before state transitions)
- Two-tier micro-saccades (barely-visible jitter + deliberate glances)
- Per-state blink intervals with asymmetric close/open speeds
- Compound emotion blending with intensity scaling
- Personality-driven animation behavior
- Frame-rate independent (dlerp adjusted for delta time)
- 11 states, 13 emotions, continuous expression space

## Face Generator

`face-generator.ts` — procedural face pack generation from high-level inputs. Produces complete `.face.json` packs without manual authoring.

### Entry Points

| Function | Input | Output |
|----------|-------|--------|
| `generateFromArchetype(archetype, variation?)` | One of 7 archetype templates + optional variation (0-1) | Full `FaceDefinition` |
| `generateFromPersonality(personality, name?)` | 5 personality traits (energy, expressiveness, warmth, stability, playfulness) | Full `FaceDefinition` |
| `generateFromDescription(name, description)` | Natural language name + description string | Full `FaceDefinition` |
| `interpolatePacks(a, b, t)` | Two `FaceDefinition` packs + blend factor (0-1) | Blended `FaceDefinition` |

### Palette Generation

`generateFullPalette(seedHue)` produces 24 colors (11 state colors + 13 emotion colors) from a single hue. State colors use complementary/analogous relationships; emotion colors follow psychological associations (warm hues for happy/excited, cool for sad/concerned).

### Archetypes

7 built-in templates via the `ARCHETYPES` constant:

| Archetype | Style | Character |
|-----------|-------|-----------|
| Friendly | Round eyes, warm palette | Approachable, expressive |
| Serious | Oval eyes, muted tones | Professional, composed |
| Cute | Round eyes, pastels | High expressiveness, playful |
| Edgy | Rectangle eyes, high contrast | Fast, intense |
| Minimal | Dot eyes, monochrome | Calm, subtle |
| Retro | Oval eyes, CRT palette | Nostalgic, terminal |
| Organic | Oval eyes, earth tones | Natural, grounded |

### Quality Validation

`computeEnergy(pack)` scores a generated pack (0-1) by checking proportional relationships, contrast ratios, and parameter coherence. Higher energy = higher quality. Useful for filtering or ranking generated packs.

### Proportional System

25 "genes" (normalized 0-1 values) expand into 150+ parameters through the proportional system. Personality traits map to geometry: high energy → larger eyes, wider mouth; high warmth → rounder shapes, warmer hue shifts; high stability → tighter state scales.
