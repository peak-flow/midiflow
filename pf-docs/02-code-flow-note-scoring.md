# note-scoring Code Flow

Live judging of a hardware MIDI note-on against the moving playhead in **Practice in time** mode: classify each pressed key as a **hit**, **wrong**, or (later, from the frame loop) a **miss**.

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `N/A (not a git repository)` |
| Documented | `2026-06-19` |
| Primary Language | JavaScript (browser, no build step) |
| Trigger | Hardware MIDI key press → `onmidimessage` → `handleMidiMessage` |
| End State | `app.stats.{hits,wrong,misses}` incremented, note flagged `hit`/`missed`, event logged, stat pills + Next label refreshed |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 18 |
| INFERRED | 4 |
| NOT_FOUND | 1 |

---

## Data Shapes

**MIDI message in** (`event.data`, a `Uint8Array` of 3 bytes):
```
[status, data1, data2]   e.g. [0x90, 60, 100]
 status = command nibble (0xF0) | channel nibble
 data1  = pitch (0–127)
 data2  = velocity (0–127); 0 on a 0x90 means note-off
```

**A `practiceNotes` note object** (built by `parseMidi` at app.js:222-232 / app.js:248-250, flags reset by `rebuildPracticeNotes` at app.js:393-394):
```
{
  id: "trackIndex:n",   // string
  trackIndex: int,
  pitch: int,           // MIDI pitch, matched against the pressed key
  channel: int,
  velocity: int,
  startTick: int, endTick: int,
  startSec: float,      // when the note should be played — compared to app.currentTime
  endSec: float, durationSec: float,
  hit: bool,            // set true on a successful in-time match
  missed: bool          // set true by markMisses once the playhead passes it
}
```

**Scoring state read/written** (subset of the global `app`, app.js:40-63):
```
app.currentTime      float  // playhead seconds (advanced by updateTransport)
app.timingWindowMs   int    // hit window, default 120 ms
app.practiceNotes    note[] // notes for the selected tracks
app.stats            { hits:int, misses:int, wrong:int }
app.activeInputNotes Set<int> // pitches currently held down
```

---

## Flow Diagram

```
[Hardware MIDI key press]
          │ event.data = [status, data1, data2]
          ▼
input.onmidimessage  (bound at app.js:506)
          │
          ▼
handleMidiMessage(event)            app.js:518
    decode [status,data1,data2]; command = status & 0xF0
          │
          ├─ command 0x90 & velocity>0  ── note-ON ──┐
          │     activeInputNotes.add(pitch)          │
          │                                          ▼
          │                              scorePlayedNote(pitch, velocity)  app.js:532
          │                                   │
          │   ┌── no song / no notes ─────────┤ → logEvent(...) ; return
          │   │                               │
          │   ├── mode === "wait" ────────────┤ ⇒ scoreWaitMode(pitch); return
          │   │                               │   (DETAILED in 02-code-flow-wait-mode)
          │   │                               ▼  [IN-TIME PATH]
          │   │            best-distance match loop over practiceNotes  app.js:548-557
          │   │              (skip hit/missed/wrong-pitch; |startSec-now| ≤ window)
          │   │                               │
          │   │              ┌── match ───────┤── no match ──┐
          │   │              ▼                               ▼
          │   │   match.hit = true                  stats.wrong += 1
          │   │   stats.hits += 1                    logEvent("Wrong …")
          │   │   logEvent("Hit …")                          │
          │   │   pulseGuide(pitch,…)                        │
          │   │              └────────────┬──────────────────┘
          │   │                           ▼
          │   │                  updateStats(); updateNextLabel()
          │   │
          └─ command 0x80 / (0x90 & vel==0) ── note-OFF ──→ activeInputNotes.delete(pitch)


    ── separate async-ish boundary: the FRAME LOOP, not a key press ──
[requestAnimationFrame] → animationLoop()  app.js:781
          │  deltaMs
          ▼
updateTransport(deltaMs)              app.js:712
    advance app.currentTime; loop-wrap; scheduleGuideNotes(...)
          │
          ▼
markMisses()                          app.js:611
    any un-hit, un-missed note whose startSec < currentTime - window
        → note.missed = true ; stats.misses += 1 ; logEvent("Missed …")
          │
          ▼
   updateStats()
```

---

## Detailed Flow

### Step 1: Listener binding (entry surface)
[VERIFIED: app.js:506]
```js
    input.onmidimessage = input.id === app.selectedInputId ? handleMidiMessage : null;
```
The selected MIDI input's `onmidimessage` is wired to `handleMidiMessage` inside `attachSelectedMidiInput` (app.js:500-511). All other inputs get `null`, so only the chosen device drives scoring.

**Data in:** a `MIDIInput` device whose `id` matches `app.selectedInputId`
**Data out:** `handleMidiMessage` is now invoked by the browser on every MIDI event from that input

---

### Step 2: Decode bytes & route note-on
[VERIFIED: app.js:518-530]
```js
function handleMidiMessage(event) {
  const [status, data1, data2] = event.data;
  const command = status & 0xf0;
  const pitch = data1;
  const velocity = data2 || 0;

  if (command === 0x90 && velocity > 0) {
    app.activeInputNotes.add(pitch);
    scorePlayedNote(pitch, velocity);
  } else if (command === 0x80 || (command === 0x90 && velocity === 0)) {
    app.activeInputNotes.delete(pitch);
  }
}
```
Destructures the 3-byte MIDI message, masks off the channel to get the `command` nibble. A real note-on (`0x90` with velocity > 0) records the held pitch and calls the scorer. A note-off (`0x80`, or the running-status idiom `0x90` velocity 0) just removes the pitch from `activeInputNotes` — **note-off does not score.** [INFERRED: only note-on reaches `scorePlayedNote`; no scoring branch exists for `0x80`]

**Data in:** `event.data = [status, data1, data2]`
**Data out (note-on):** `scorePlayedNote(pitch, velocity)` called; `pitch` added to `app.activeInputNotes`
**Calls:** `scorePlayedNote()`

---

### Step 3: scorePlayedNote — guard clauses
[VERIFIED: app.js:532-541]
```js
function scorePlayedNote(pitch, velocity) {
  if (!app.song || !app.practiceNotes.length) {
    logEvent(`Input ${noteName(pitch)} velocity ${velocity}`, "");
    return;
  }

  if (els.modeSelect.value === "wait") {
    scoreWaitMode(pitch);
    return;
  }
```
Two early returns before any timing math:
1. **No song / empty practice list** → log the raw input (so you can confirm the keyboard works) and bail. [VERIFIED: app.js:533-536]
2. **Wait mode** → delegate to `scoreWaitMode(pitch)` and return. This is the *second scoring path*; it is detailed in the separate **wait-mode** flow doc (`02-code-flow-wait-mode.md`), not here. [VERIFIED: app.js:538-541]

Past these guards we are committed to the **in-time** path.

**Data in:** `(pitch:int, velocity:int)`, plus globals `app.song`, `app.practiceNotes`, and DOM `els.modeSelect.value`
**Data out:** either an early return, or fall-through into the match loop
**Calls:** `logEvent()` (no-song case) or `scoreWaitMode()` (wait case)

---

### Step 4: Timing-window best-distance match loop (in-time path)
[VERIFIED: app.js:543-557]
```js
  const now = app.currentTime;
  const windowSec = app.timingWindowMs / 1000;
  let match = null;
  let bestDistance = Infinity;

  for (const note of app.practiceNotes) {
    if (note.hit || note.missed || note.pitch !== pitch) {
      continue;
    }
    const distance = Math.abs(note.startSec - now);
    if (distance <= windowSec && distance < bestDistance) {
      match = note;
      bestDistance = distance;
    }
  }
```
`now` is the live playhead time. The loop scans every practice note and keeps the **closest** eligible note to the playhead:
- Skips notes already `hit` or `missed`, and notes of a different `pitch` (app.js:549).
- A candidate must be within the timing window (`distance <= windowSec`) and strictly closer than the current best (app.js:553).

Result: `match` is the nearest same-pitch, un-resolved note inside the window, or `null`.

**Data in:** `app.currentTime` (playhead), `app.timingWindowMs`, `app.practiceNotes`, the pressed `pitch`
**Data out:** `match` (a note object or `null`), `bestDistance`

---

### Step 5a: Hit branch
[VERIFIED: app.js:559-565]
```js
  if (match) {
    match.hit = true;
    app.stats.hits += 1;
    const offsetMs = Math.round((now - match.startSec) * 1000);
    const offsetText = offsetMs === 0 ? "on time" : `${Math.abs(offsetMs)} ms ${offsetMs > 0 ? "late" : "early"}`;
    logEvent(`Hit ${noteName(pitch)} ${offsetText}`, "hit");
    pulseGuide(pitch, 0.08, 0.04);
```
The matched note is flagged `hit` (so it can never be re-matched or later flipped to missed), the hit counter increments, and a signed timing offset is computed: positive `offsetMs` = **late**, negative = **early**, exactly 0 = **on time**. A `"hit"`-classed log line is appended and a short guide tone is pulsed as audible feedback.

**Data in:** `match`, `now`, `pitch`
**Data out:** `match.hit = true`; `app.stats.hits += 1`; log entry; guide tone
**Calls:** `noteName()`, `logEvent()`, `pulseGuide()`

---

### Step 5b: Wrong branch
[VERIFIED: app.js:566-569]
```js
  } else {
    app.stats.wrong += 1;
    logEvent(`Wrong ${noteName(pitch)}`, "wrong");
  }
```
No eligible note inside the window for that pitch ⇒ the press is **wrong**: increment `wrong`, log a `"wrong"`-classed entry. No note object is mutated (the press matched nothing). [INFERRED: a same-pitch note slightly outside the window also lands here, because the loop never set `match`]

**Data in:** `pitch`
**Data out:** `app.stats.wrong += 1`; log entry
**Calls:** `noteName()`, `logEvent()`

---

### Step 6: Refresh UI after scoring
[VERIFIED: app.js:570-571]
```js
  updateStats();
  updateNextLabel();
```
Both hit and wrong branches converge here.

`updateStats` writes the three counters straight into the stat pills:
[VERIFIED: app.js:690-694]
```js
function updateStats() {
  els.hitCount.textContent = app.stats.hits;
  els.missCount.textContent = app.stats.misses;
  els.wrongCount.textContent = app.stats.wrong;
}
```
`updateNextLabel` (app.js:696-710) recomputes the "Next:" hint for the upcoming un-resolved note.

**Data in:** `app.stats`, `app.practiceNotes`
**Data out:** DOM text content of the stat pills + Next label updated
**Calls:** `updateStats()`, `updateNextLabel()`

---

## The miss path (frame-driven, NOT key-press-driven)

Misses are **not** decided when a key is pressed. They are decided on the render/transport frame loop once the playhead passes a note that was never hit. This is the async-ish boundary: `markMisses` runs ~60×/s independent of any input event.

### Step M1: Frame loop drives the transport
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
`requestAnimationFrame` self-reschedules each frame and hands `deltaMs` to `updateTransport`. [INFERRED: at ~60 fps this fires roughly every 16 ms, so misses are detected within a frame of the playhead crossing the window — not on a key event]

**Data in:** `frameMs` timestamp from the browser
**Data out:** `updateTransport(deltaMs)` then `draw()` invoked; loop re-armed
**Calls:** `updateTransport()`, `draw()`

---

### Step M2: updateTransport advances the playhead and calls markMisses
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
When playing (and **not** in wait mode), `app.currentTime` advances by `deltaMs * speed`, wrapping at the loop end. The same playhead value used by the in-time scorer is what `markMisses` reads — so scoring and miss-detection share one clock. Note wait mode returns early here, which is why wait mode advances the playhead by chord completion instead (see wait-mode doc).

**Data in:** `deltaMs`; globals `app.isPlaying`, `app.speed`, `app.loopEnd`, `app.loopStart`
**Data out:** `app.currentTime` advanced/wrapped; guide notes scheduled
**Calls:** `scheduleGuideNotes()`, `markMisses()`

---

### Step M3: markMisses — flip un-hit notes the playhead has passed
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
Any note that is not yet `hit`, not yet `missed`, and whose `startSec` is now **earlier than `currentTime - windowSec`** (i.e. the playhead has moved fully past its hit window) is flagged `missed`, the miss counter increments, and a `"miss"`-classed line is logged. Setting `note.missed = true` is what makes the same note ineligible in the Step 4 match loop afterwards (it `continue`s on `note.missed`). `updateStats` refreshes the pills.

**Data in:** `app.practiceNotes`, `app.currentTime`, `app.timingWindowMs`
**Data out:** un-hit passed notes get `missed = true`; `app.stats.misses` incremented; log entries; pills refreshed
**Calls:** `noteName()`, `logEvent()`, `updateStats()`

---

## Supporting Functions

### noteName — pitch number → note label
[VERIFIED: app.js:969-973]
```js
function noteName(pitch) {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const octave = Math.floor(pitch / 12) - 1;
  return `${names[pitch % 12]}${octave}`;
}
```
Converts a MIDI pitch (e.g. 60) into a human label (e.g. `C4`) for every log message. Used by every branch above.

**Data in:** `pitch:int`
**Data out:** `string` like `"C4"`

---

### logEvent — append a capped event-log line
[VERIFIED: app.js:983-993]
```js
function logEvent(message, className) {
  const item = document.createElement("li");
  item.textContent = message;
  if (className) {
    item.className = className;
  }
  els.eventLog.append(item);
  while (els.eventLog.children.length > 80) {
    els.eventLog.removeChild(els.eventLog.firstChild);
  }
}
```
Creates an `<li>`, optionally classed (`"hit"` / `"wrong"` / `"miss"` drive CSS color), appends it to the on-screen event log, and trims the oldest entries beyond 80 so the list stays bounded.

**Data in:** `message:string`, `className:string` (may be `""`)
**Data out:** one `<li>` appended to `els.eventLog`; list capped at 80 children

---

## External Calls

None. This flow performs no HTTP requests, no database access, and no MIDI output. The only side effects are: mutating the in-memory global `app` state, writing DOM text/list nodes, and emitting a Web Audio guide tone via `pulseGuide` (app.js:755-775, on a hit).

[NOT_FOUND: no `fetch`/`XMLHttpRequest`/network and no MIDI `send(` in the scoring path — searched app.js:518-625; the only network call in the app is the static sample fetch at app.js:1054, unrelated to scoring]

---

## Events Fired

No custom JS event objects are dispatched in this flow. The only "events" are:

| Mechanism | Bound / Fired At | Handler |
|-----------|------------------|---------|
| `onmidimessage` (Web MIDI device callback) | bound app.js:506 | `handleMidiMessage` (app.js:518) |
| `requestAnimationFrame` (browser callback) | re-armed app.js:786; bootstrap app.js:1139 | `animationLoop` → `updateTransport` → `markMisses` |

---

## Known Issues

1. [VERIFIED: app.js:566-569] A correct pitch pressed just **outside** the timing window scores `wrong`, not `missed`. There is no "early/late but right note" feedback — `match` stays `null` and the press falls into the wrong branch, while the note itself may still later be flipped to `missed` by `markMisses` (so one off-time press of a note can register both a `wrong` and, later, a `miss`).

2. [VERIFIED: app.js:524-529] Velocity / note-off is ignored for scoring: only note-on judges anything, and `velocity` is passed to `scorePlayedNote` but used only in the no-song log string (app.js:534) — it never affects hit/wrong classification. [INFERRED: app.js:559-569 never reads `velocity`]

3. [VERIFIED: app.js:713-715] Because `updateTransport` early-returns in wait mode and when paused, `markMisses` never runs then — so notes the playhead has "passed" while paused are not marked missed until playback resumes. This is the async-ish boundary in practice: miss state lags input until the frame loop next runs the transport.
