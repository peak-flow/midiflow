# render-frame-loop Code Flow

> Per-frame transport advance + canvas redraw — the always-running `requestAnimationFrame` loop.

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `N/A (not a git repository)` |
| Documented | `2026-06-19` |
| Primary Language | JavaScript (browser, no build step — pure client-side `app.js`) |
| Trigger | Bootstrap `requestAnimationFrame(animationLoop)` [VERIFIED: app.js:1139], self-rescheduled each frame [VERIFIED: app.js:786] |
| End State | `app.currentTime` advanced by frame delta, canvas fully repainted, next frame queued |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 32 |
| INFERRED | 4 |
| NOT_FOUND | 1 |

_Counts confirmed by `verify.py`: 33/33 citations resolved (100%), 15/15 quoted blocks match._

---

## Flow Diagram

```
[bootstrap] requestAnimationFrame(animationLoop)   app.js:1139
                       │
                       ▼
        ┌──────────────────────────────────┐
        │  animationLoop(frameMs)           │  app.js:781-787
        │  deltaMs = min(100, frameMs -     │
        │            app.lastFrameMs)        │
        │  app.lastFrameMs = frameMs        │
        └──────────────────────────────────┘
            │                          │
   TIMING   │                          │  RENDER
            ▼                          ▼
 updateTransport(deltaMs)         draw()                       app.js:712 / 789
            │                          │
  ├──→ advance app.currentTime    ├──→ resizeCanvasForDisplay()    app.js:925
  │    += dt*speed  (app.js:718)  ├──→ pixelsPerSecond (app.js:795)
  ├──→ loop wrap @ loopEnd        ├──→ drawGrid()                  app.js:809
  │    (app.js:720-723)           ├──→ drawNotes()  ← pitchToX     app.js:835 / 936
  ├──⚡ scheduleGuideNotes()       ├──→ drawHitLine()               app.js:871
  │    (app.js:725)               ├──→ drawKeyboard() ← pitchToX   app.js:885
  └──→ markMisses()               ├──→ drawOverlay()               app.js:909
       (app.js:726)               └──→ updateClock()               app.js:955
            │                          │
            └────────────┬─────────────┘
                         ▼
        requestAnimationFrame(animationLoop)   app.js:786  (re-loop)
```

[INFERRED] The browser fires `animationLoop` at the display refresh rate, typically ~60fps (≈16.7ms/frame). The code never names a target FPS; cadence is supplied by `requestAnimationFrame`.

---

## Detailed Flow

### Step 0: Bootstrap (one-time)
[VERIFIED: app.js:1139]
```js
requestAnimationFrame(animationLoop);
```

The very last statement in `app.js` schedules the first frame. From then on the loop is self-sustaining (see Step 6).

**Data in:** none
**Data out:** one queued animation-frame callback

---

### Step 1: Entry — `animationLoop(frameMs)`
[VERIFIED: app.js:781-787]
```js
function animationLoop(frameMs) {
  const deltaMs = Math.min(100, frameMs - app.lastFrameMs);
  app.lastFrameMs = frameMs;
  updateTransport(deltaMs);
  draw();
  requestAnimationFrame(animationLoop);
}
```

`frameMs` is the high-resolution `DOMHighResTimeStamp` the browser passes to the rAF callback. The delta against the previous frame is computed and **clamped to 100ms** so a backgrounded/janky tab can't make the playhead jump (a long pause yields at most 100ms of advance). `app.lastFrameMs` is seeded at startup [VERIFIED: app.js:50] and re-seeded on `play()` [VERIFIED: app.js:662].

**Calls (in order):** `updateTransport(deltaMs)` → `draw()` → `requestAnimationFrame(animationLoop)`
**Data in:** `frameMs` (ms timestamp, float)
**Data out:** `deltaMs` (0–100ms), then forwarded to the two branches below

---

## TIMING BRANCH

### Step 2: `updateTransport(deltaMs)` — advance the playhead
[VERIFIED: app.js:712-727]
```js
function updateTransport(deltaMs) {
  if (!app.isPlaying || els.modeSelect.value === "wait") {
    return;
  }

  const previousTime = app.currentTime;
  app.currentTime += (deltaMs / 1000) * app.speed;

  if (app.currentTime >= app.loopEnd) {
    app.currentTime = app.loopStart;
    app.scheduledGuideIds.clear();
  }

  scheduleGuideNotes(previousTime, app.currentTime);
  markMisses();
}
```

**No-op guard:** returns immediately when not playing **or when mode is `wait`** (`app.js:713`). In wait mode the playhead is driven by chord advancement (`scoreWaitMode`), not by wall-clock delta — so this whole timing branch is skipped. [INFERRED: confirmed by the early `return`; wait-mode advancement lives in a separate flow]

**Playhead advance:** the core formula — seconds = `deltaMs/1000 * app.speed` (default `speed = 0.7`, `app.js:51`). [VERIFIED: app.js:718]
```js
  app.currentTime += (deltaMs / 1000) * app.speed;
```

**Loop wrap:** when the playhead reaches `loopEnd`, it snaps back to `loopStart` and clears the set of already-played guide-note ids so they can re-trigger on the next pass. [VERIFIED: app.js:720-723]
```js
  if (app.currentTime >= app.loopEnd) {
    app.currentTime = app.loopStart;
    app.scheduledGuideIds.clear();
  }
```

**Calls:** `scheduleGuideNotes(previousTime, app.currentTime)` then `markMisses()`
**Data in:** `deltaMs` (0–100ms); reads `app.speed`, `app.loopStart`, `app.loopEnd`, `els.modeSelect.value`
**Data out:** mutated `app.currentTime` (seconds); side effects via the two callees below

---

### Step 2a: `scheduleGuideNotes(previousTime, currentTime)` ⚡
[VERIFIED: app.js:729-740]
```js
function scheduleGuideNotes(previousTime, currentTime) {
  if (!els.guideAudioInput.checked || !app.audioContext || currentTime < previousTime) {
    return;
  }

  for (const note of app.practiceNotes) {
    if (note.startSec >= previousTime && note.startSec < currentTime && !app.scheduledGuideIds.has(note.id)) {
      app.scheduledGuideIds.add(note.id);
      pulseGuide(note.pitch, Math.min(note.durationSec, 1.4), 0.025 + note.velocity / 6000);
    }
  }
}
```

Any practice note whose `startSec` falls inside the `(previousTime, currentTime]` window it just crossed gets a Web Audio guide tone via `pulseGuide`, once. The `currentTime < previousTime` check skips the frame on which a loop wrap ran (so wrapping never floods tones). Gated on the "guide audio" checkbox and an existing `audioContext`.

**Calls:** `pulseGuide(pitch, duration, gain)` ⚡ (oscillator — separate guide-audio concern)
**Data in:** `previousTime`, `currentTime` (seconds); reads `app.practiceNotes`, `app.scheduledGuideIds`
**Data out:** scheduled oscillator tones; `app.scheduledGuideIds` grows

---

### Step 2b: `markMisses()` — playhead-driven miss detection
[VERIFIED: app.js:611-625]
```js
function markMisses() {
  if (!app.practiceNotes.length) {
    return;
  }

  const windowSec = app.timingWindowMs / 1000;
  for (const note of app.practiceNotes) {
    if (!note.hit && !note.missed && note.startSec < app.currentTime - windowSec) {
      note.missed = true;
      app.stats.misses += 1;
      logEvent(`Missed ${noteName(note.pitch)}`, "miss");
    }
  }
  updateStats();
}
```

Each frame, any un-hit / un-missed note whose `startSec` has fallen further behind the playhead than the timing window (`timingWindowMs`, default 120ms [VERIFIED: app.js:52]) is flagged `missed`, the miss tally is incremented, and the event log + stats DOM are updated. This is the render-loop side of scoring — the input side lives in `scorePlayedNote` (note-scoring flow).

**Calls:** `logEvent(...)`, `updateStats()`
**Data in:** reads `app.currentTime`, `app.timingWindowMs`, `app.practiceNotes`
**Data out:** notes mutated to `missed: true`; `app.stats.misses` incremented; stats DOM refreshed

---

## RENDER BRANCH

### Step 3: `draw()` — orchestrate the canvas repaint
[VERIFIED: app.js:789-807]
```js
function draw() {
  resizeCanvasForDisplay();
  const width = els.canvas.width;
  const height = els.canvas.height;
  const keyboardHeight = 54;
  const hitLineY = Math.round(height - keyboardHeight - 34);
  const pixelsPerSecond = Math.max(85, height * 0.18);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#0d1014";
  ctx.fillRect(0, 0, width, height);

  drawGrid(width, height, keyboardHeight, hitLineY, pixelsPerSecond);
  drawNotes(width, hitLineY, pixelsPerSecond);
  drawHitLine(width, hitLineY);
  drawKeyboard(width, height, keyboardHeight);
  drawOverlay(width, height);
  updateClock();
}
```

`draw()` runs **every frame regardless of play state** (it sits outside the `isPlaying` guard). It computes the layout (canvas size, where the gold hit-line sits, and the vertical scale), clears + fills the background, then calls six sub-draws in painter's order. The key vertical-scale constant is the seconds→pixels factor. [VERIFIED: app.js:795]
```js
  const pixelsPerSecond = Math.max(85, height * 0.18);
```

**Calls (painter order):** `resizeCanvasForDisplay` → `drawGrid` → `drawNotes` → `drawHitLine` → `drawKeyboard` → `drawOverlay` → `updateClock`
**Data in:** reads `els.canvas` dims and (transitively) `app.currentTime`, `app.practiceNotes`
**Data out:** fully repainted canvas

---

### Step 3a: `resizeCanvasForDisplay()` — HiDPI backing store
[VERIFIED: app.js:925-934]
```js
function resizeCanvasForDisplay() {
  const rect = els.canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const width = Math.max(320, Math.floor(rect.width * scale));
  const height = Math.max(320, Math.floor(rect.height * scale));
  if (els.canvas.width !== width || els.canvas.height !== height) {
    els.canvas.width = width;
    els.canvas.height = height;
  }
}
```

Sizes the canvas backing store to the CSS box times `devicePixelRatio` (min 320×320), only writing when the size actually changed. Writing `canvas.width`/`height` also clears it — harmless here since `draw()` repaints from scratch immediately after.

**Data in:** CSS layout rect, `devicePixelRatio`
**Data out:** `els.canvas.width` / `.height` in device pixels

---

### Step 3b: `drawGrid(...)` — lanes + per-second rows
`drawGrid` spans `app.js:809-833`. The grid shades black-key lanes and draws horizontal lines for each whole second. The per-second line's Y is the screen-projection formula used throughout rendering — note `app.currentTime` (advanced in Step 2) is what scrolls the grid. [VERIFIED: app.js:826]
```js
    const y = hitLineY - (second - app.currentTime) * pixelsPerSecond;
```

**Calls:** `pitchToX` (lane shading), `isBlackKey`
**Data in:** `width, height, keyboardHeight, hitLineY, pixelsPerSecond`; reads `app.currentTime`
**Data out:** grid strokes/fills on canvas

---

### Step 3c: `drawNotes(...)` — falling note rectangles
`drawNotes` spans `app.js:835-869`. Each practice note is projected to a vertical bar; off-screen notes are skipped. The vertical projection is the same `currentTime`-relative formula (here for a note's top and bottom edges), and the horizontal position comes from `pitchToX`. [VERIFIED: app.js:845-846]
```js
    const bottom = hitLineY - (note.startSec - app.currentTime) * pixelsPerSecond;
    const top = hitLineY - (note.endSec - app.currentTime) * pixelsPerSecond;
```

Color encodes state: green if `hit`, red if `missed`, else the track color. [VERIFIED: app.js:854] This is where the `hit`/`missed` flags set by `markMisses` (Step 2b) and the scorer become visible.

**Calls:** `pitchToX`, `roundRect`, `noteName`
**Data in:** `width, hitLineY, pixelsPerSecond`; reads `app.practiceNotes`, `app.currentTime`
**Data out:** rounded-rect notes painted on canvas

---

### Step 3d–3f: `drawHitLine` / `drawKeyboard` / `drawOverlay`
[VERIFIED: app.js:871-923]
- `drawHitLine` (app.js:871-883) — gold target line + translucent band at `hitLineY`.
- `drawKeyboard` (app.js:885-907) — 88-key strip along the bottom; keys currently held (`app.activeInputNotes`) highlight teal. Uses `pitchToX` for key X.
- `drawOverlay` (app.js:909-923) — centered "Load a MIDI file…" prompt, but **early-returns when a song with notes is loaded** [VERIFIED: app.js:910-911], so during practice it draws nothing.

**Data in:** layout dims; reads `app.activeInputNotes`, `app.song`, `app.practiceNotes`
**Data out:** hit-line, keyboard, and (conditionally) overlay text on canvas

---

### Step 3g: `updateClock()` — DOM clock + throttled "Next" label
[VERIFIED: app.js:955-960]
```js
function updateClock() {
  els.clockLabel.textContent = formatTime(app.currentTime);
  if (performance.now() % 250 < 16) {
    updateNextLabel();
  }
}
```

Writes the formatted playhead time to the clock label every frame, and refreshes the upcoming-note label only when the current millisecond lands in a 16ms slice of each 250ms window. [INFERRED: this `% 250 < 16` throttle is frame-rate dependent and can occasionally skip or double-fire — flagged as Known Issue #3 in the architecture overview]

**Calls:** `formatTime`, `updateNextLabel` (throttled)
**Data in:** reads `app.currentTime`, `performance.now()`
**Data out:** `#clockLabel` text every frame; `#nextLabel` text intermittently

---

### Step 4: Coordinate math reference

**Horizontal — pitch → X:** [VERIFIED: app.js:936-938]
```js
function pitchToX(pitch, width) {
  return ((pitch - NOTE_MIN) / NOTE_COUNT) * width;
}
```
MIDI pitch is mapped linearly across the canvas width: `NOTE_MIN = 21`, `NOTE_MAX = 108`, `NOTE_COUNT = 88` [VERIFIED: app.js:3-5]. Used by `drawGrid`, `drawNotes`, and `drawKeyboard`.

**Vertical — time → Y:** `y = hitLineY - (timeSec - app.currentTime) * pixelsPerSecond` (Steps 3b/3c). A note exactly at the playhead lands on `hitLineY`; future notes are above, past notes below — producing the downward "falling note" scroll as `currentTime` grows.

---

### Step 5: Data in → Data out (one frame)

```
frameMs (DOMHighResTimeStamp, ms)
   │  deltaMs = min(100, frameMs - lastFrameMs)
   ▼
TIMING:  app.currentTime += (deltaMs/1000) * app.speed   (seconds)
         └─ loop-wrap, guide-note scheduling, miss flags
   ▼
RENDER:  app.currentTime ──(time→Y)──┐
         note.pitch ──(pitchToX→X)───┴──► canvas pixels (note bars, grid, keys)
   ▼
DOM:     #clockLabel / #nextLabel text updated
```

**Net per-frame transformation:** a millisecond timestamp becomes an updated `app.currentTime` (seconds), which becomes canvas pixel coordinates and DOM text.

---

### Step 6: Re-loop
[VERIFIED: app.js:786-787]
```js
  requestAnimationFrame(animationLoop);
}
```

The final statement of `animationLoop` re-queues itself — the loop never stops once bootstrapped. Pausing playback flips `app.isPlaying` (so `updateTransport` no-ops), but `draw()` keeps running, so the canvas stays live and responsive (e.g., key highlights, resize) even while paused. [INFERRED: `draw()` is outside the `isPlaying` guard, so rendering continues regardless of transport state]

---

## External Calls

| Call | Where | Notes |
|------|-------|-------|
| `requestAnimationFrame` | [VERIFIED: app.js:786, app.js:1139] | Browser-native frame scheduler; supplies the loop cadence |
| `performance.now()` | [VERIFIED: app.js:957] | Used for the throttle gate in `updateClock` |
| Web Audio (`pulseGuide`) | [VERIFIED: app.js:737] | Reached via `scheduleGuideNotes`; oscillator tones (separate flow) |

No HTTP, database, or backend calls occur in this flow. [NOT_FOUND: searched for `fetch`/`XMLHttpRequest` within the loop functions — none; the only `fetch` in the app loads a sample at app.js:1054, outside this flow]

---

## Events Fired

| Event | Fired At | Listeners |
|-------|----------|-----------|
| Guide tone scheduled | [VERIFIED: app.js:737] | `pulseGuide` (Web Audio oscillator) |
| Miss logged | [VERIFIED: app.js:621] | `logEvent` → event-log DOM |

No DOM `CustomEvent`/`dispatchEvent` is used; "events" here are direct function calls.

---

## Known Issues (observed while tracing)

1. [VERIFIED: app.js:957] `updateClock` gates `updateNextLabel` on `performance.now() % 250 < 16` — frame-rate dependent; may skip or double-fire the "Next" label (matches architecture-overview Known Issue #3).
2. [VERIFIED: app.js:782] `deltaMs` is clamped to 100ms but has **no lower bound** beyond the browser's frame pacing; this is intentional (caps catch-up after a stall) but means a stall is silently swallowed rather than compensated.
3. [VERIFIED: app.js:930-931] `resizeCanvasForDisplay` writes `canvas.width`/`height` (which clears the canvas) inside `draw()` before painting — correct here, but coupling resize to the draw path means any future early-return in `draw` before the fills would leave a blank frame.
