# Wait-Mode Code Flow

> Chord-group construction + playhead advancement in "Wait for correct notes" mode.

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `N/A (not a git repository)` |
| Documented | `2026-06-19` |
| Primary Language | JavaScript (browser, no build step) |
| Trigger | Switching `#modeSelect` to `wait`, then a hardware MIDI note-on |
| End State | When the full current chord is played, `app.waitGroupIndex` advances and `app.currentTime` snaps to the next group's start time |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 30 |
| INFERRED | 9 |
| NOT_FOUND | 1 |

_Counts confirmed by `verify.py`: 34/34 citations resolved (100%); 12/12 quoted blocks match source._

---

## Flow Overview

Wait mode differs fundamentally from "Practice in time" scoring: the playhead does **not** advance on its own. `updateTransport` (the per-frame transport driver) immediately returns whenever the mode is `wait`, so `app.currentTime` is frozen until the player completes the current chord. Advancement is driven entirely by correct input inside `scoreWaitMode`. [VERIFIED: app.js:712-715]

There are two phases:

1. **Group construction (once per track-selection / song load)** — `rebuildPracticeNotes` → `buildChordGroups` clusters all selected notes into chord groups using a 0.08-second window. [VERIFIED: app.js:400, app.js:407-428]
2. **Scoring + advancement (per MIDI note-on, live)** — `scorePlayedNote` delegates to `scoreWaitMode`, which accumulates hit pitches and, once a group is complete, advances the group cursor and snaps the playhead. [VERIFIED: app.js:538-541, app.js:574-609]

---

## Flow Diagram

```
                 [Track selection / song load]
                              │
                              ▼
                  rebuildPracticeNotes()                       app.js:377
                              │
                              ├──→ sort practiceNotes by startSec, pitch   app.js:399
                              │
                              ├──→ buildChordGroups(notes) ───────┐        app.js:407
                              │      cluster within 0.08s window  │
                              │      → app.groups = [{time,       │
                              │         notes[], pitches:Set,     │
                              │         hitPitches:Set}, ...]     │
                              │                                   │
                              ├──→ setWaitGroupForTime(currentTime)        app.js:401
                              │      → app.waitGroupIndex (via nextGroupIndex)
                              ▼
                     [groups ready, cursor set]


    [User switches #modeSelect → "wait"]                        app.js:1097
                   │
                   ├──→ stop()                  (isPlaying = false)        app.js:1099
                   ├──→ setWaitGroupForTime(currentTime)                  app.js:1100
                   ├──→ app.currentTime = group.time   (snap playhead)    app.js:1103
                   └──→ updateNextLabel()                                  app.js:1106


    [Hardware MIDI note-on]  ⚡ onmidimessage
                   │
                   ▼
        handleMidiMessage(event)                                app.js:518
                   │  command 0x90, velocity>0
                   ▼
        scorePlayedNote(pitch, velocity)                        app.js:532
                   │  els.modeSelect.value === "wait"
                   ▼
        scoreWaitMode(pitch)  ──────────────────────────────┐  app.js:574
                   │                                         │
   group = app.groups[app.waitGroupIndex]                    │
                   │                                         │
        ┌──────────┴───────────┐                             │
        │ pitch NOT in group   │ pitch IN group              │
        ▼                      ▼                             │
   stats.wrong++         add to hitPitches,                  │
   log "Wrong;           mark note.hit, stats.hits++         │
    wanted ..."          log "Found ..."                     │
        │                      │                             │
        │            hitPitches.size >= pitches.size ?       │
        │                      │ yes                         │
        │                      ▼                             │
        │      app.waitGroupIndex = nextGroupIndex(idx+1) ───┤  app.js:600
        │      app.currentTime = max(loopStart,              │
        │                        nextGroup.time)  (advance!) │  app.js:603
        ▼                      ▼                             │
   updateStats()        updateStats() + updateNextLabel()    │
                                                             │
   meanwhile, per frame:  updateTransport(deltaMs)  ─────────┘  app.js:712
        if mode === "wait"  →  return  (NO auto-advance)
```

Symbols: `│ ▼` synchronous flow · `├──→` call · `⚡` device event dispatch.

---

## Detailed Flow

### Phase 1 — Group Construction

### Step 1: Rebuild trigger
[VERIFIED: app.js:399-401]
`rebuildPracticeNotes` sorts the flat note list, then hands it to `buildChordGroups` and positions the wait cursor. It runs whenever the selected tracks change or a song loads.

```js
  app.practiceNotes.sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
  app.groups = buildChordGroups(app.practiceNotes);
  setWaitGroupForTime(app.currentTime);
```

**Calls:** `buildChordGroups()`, `setWaitGroupForTime()`
**Data in:** `app.practiceNotes` = array of note objects, each `{pitch:int, startSec:float, hit:bool, missed:bool, ...}` [INFERRED: shape from `rebuildPracticeNotes` reads at app.js:392-395 and `scorePlayedNote` field use at app.js:549-552]
**Data out:** `app.groups` (array of chord-group objects), `app.waitGroupIndex` (int cursor)

---

### Step 2: Cluster notes into chord groups
[VERIFIED: app.js:407-428]
`buildChordGroups` walks the (already sorted) notes and clusters any note whose `startSec` is within `0.08`s of the current group's `time` into that group; otherwise it opens a new group.

```js
function buildChordGroups(notes) {
  const groups = [];
  const groupWindow = 0.08;

  for (const note of notes) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(note.startSec - last.time) <= groupWindow) {
      last.notes.push(note);
      last.pitches.add(note.pitch);
      last.time = Math.min(last.time, note.startSec);
    } else {
      groups.push({
        time: note.startSec,
        notes: [note],
        pitches: new Set([note.pitch]),
        hitPitches: new Set()
      });
    }
  }

  return groups;
}
```

**Data in:** `notes` — sorted array of note objects
**Data out:** array of **chord-group objects**, each shaped:

```
{
  time:       float        // group start time in seconds (the min startSec of its notes)
  notes:      Note[]       // every note clustered into this group
  pitches:    Set<int>     // distinct MIDI pitches required to "complete" the group
  hitPitches: Set<int>     // distinct pitches the player has already hit (starts empty)
}
```

**Notes:**
- `0.08`s is the chord window — notes within 80ms of the group's start collapse into one chord. [VERIFIED: app.js:409]
- `pitches` is a `Set`, so a chord requesting the *same* pitch twice still needs only one correct press to satisfy that pitch. [INFERRED: `Set.add` dedupes at app.js:415/421; completion test compares `.size` at app.js:599]
- `last.time = Math.min(...)` keeps the group anchored to the earliest note even as later notes join. [VERIFIED: app.js:416]

---

### Step 3: Position the wait cursor
[VERIFIED: app.js:627-629]
`setWaitGroupForTime` finds the first group at/after the given time (and at/after `loopStart`), then normalizes it through `nextGroupIndex`.

```js
function setWaitGroupForTime(time) {
  app.waitGroupIndex = nextGroupIndex(app.groups.findIndex((group) => group.time >= time && group.time >= app.loopStart));
}
```

**Data in:** `time` (float, usually `app.currentTime`)
**Data out:** `app.waitGroupIndex` (int; `-1` when no group qualifies)
**Calls:** `nextGroupIndex()`

---

### Step 4: Group-index resolution + loop wrap
[VERIFIED: app.js:631-652]
`nextGroupIndex` clamps a negative start to 0, then scans forward for the first group inside the loop bounds `[loopStart, loopEnd]`. If none is found from `normalizedStart` onward, it **wraps** and scans from index 0. Returns `-1` only when no group lies in the loop bounds at all.

```js
function nextGroupIndex(startIndex) {
  if (!app.groups.length) {
    return -1;
  }

  const normalizedStart = startIndex < 0 ? 0 : startIndex;
  for (let index = normalizedStart; index < app.groups.length; index += 1) {
    const group = app.groups[index];
    if (group.time >= app.loopStart && group.time <= app.loopEnd) {
      return index;
    }
  }

  for (let index = 0; index < app.groups.length; index += 1) {
    const group = app.groups[index];
    if (group.time >= app.loopStart && group.time <= app.loopEnd) {
      return index;
    }
  }

  return -1;
}
```

**Data in:** `startIndex` (int, may be `-1`)
**Data out:** int index of an in-bounds group, or `-1`
**Wrap behavior:** [INFERRED] The second loop makes the cursor loop back to the first in-bounds group after the last group is completed — this is what produces continuous looping practice in wait mode rather than stopping at song end. [VERIFIED: app.js:644-649 second scan from index 0]

---

### Phase 2 — Entering Wait Mode (UI)

### Step 5: Mode-select change listener
[VERIFIED: app.js:1097-1107]
Switching the dropdown to `wait` stops playback, re-positions the cursor for the current time, and **snaps the playhead** to the selected group's start time.

```js
els.modeSelect.addEventListener("change", () => {
  if (els.modeSelect.value === "wait") {
    stop();
    setWaitGroupForTime(app.currentTime);
    const group = app.groups[app.waitGroupIndex];
    if (group) {
      app.currentTime = group.time;
    }
  }
  updateNextLabel();
});
```

**Calls:** `stop()` (sets `app.isPlaying = false`, app.js:669-672), `setWaitGroupForTime()`, `updateNextLabel()`
**Data in:** `app.currentTime`
**Data out:** `app.isPlaying = false`, `app.waitGroupIndex` set, `app.currentTime` snapped to `group.time`

---

### Phase 3 — Live Scoring + Advancement

### Step 6: MIDI note-on decode
[VERIFIED: app.js:518-530]
`handleMidiMessage` (bound as `onmidimessage` on the selected input) decodes the 3-byte MIDI message and, for a note-on (`0x90` with velocity > 0), calls `scorePlayedNote`.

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

**Data in:** `event.data` = `[status, data1, data2]` (Uint8 MIDI bytes)
**Data out (this step):** call to `scorePlayedNote(pitch, velocity)`
**Events fired:** ⚡ `onmidimessage` (Web MIDI device callback) — this is the live trigger.

---

### Step 7: Mode dispatch
[VERIFIED: app.js:538-541]
`scorePlayedNote` short-circuits to `scoreWaitMode` whenever the mode is `wait`; the in-time timing-window logic below it is skipped entirely.

```js
  if (els.modeSelect.value === "wait") {
    scoreWaitMode(pitch);
    return;
  }
```

**Data in:** `pitch` (int), and the guard at app.js:533 requires `app.song` and a non-empty `app.practiceNotes`. [VERIFIED: app.js:533-536]
**Data out:** delegates fully to `scoreWaitMode`; velocity is dropped at the boundary (wait mode ignores velocity). [INFERRED: `scoreWaitMode(pitch)` takes pitch only, app.js:539/574]

---

### Step 8: Wait-mode scoring + advancement
[VERIFIED: app.js:574-609]
The core. It reads the current group, classifies the pitch (wrong vs. wanted), accumulates per-pitch hits, and — once every required pitch is in — advances the cursor and snaps the playhead.

```js
function scoreWaitMode(pitch) {
  const group = app.groups[app.waitGroupIndex];
  if (!group) {
    return;
  }

  if (!group.pitches.has(pitch)) {
    app.stats.wrong += 1;
    logEvent(`Wrong ${noteName(pitch)}; wanted ${formatPitches([...group.pitches])}`, "wrong");
    updateStats();
    return;
  }

  if (!group.hitPitches.has(pitch)) {
    group.hitPitches.add(pitch);
    for (const note of group.notes) {
      if (note.pitch === pitch && !note.hit) {
        note.hit = true;
        app.stats.hits += 1;
      }
    }
    logEvent(`Found ${noteName(pitch)}`, "hit");
    pulseGuide(pitch, 0.08, 0.04);
  }

  if (group.hitPitches.size >= group.pitches.size) {
    app.waitGroupIndex = nextGroupIndex(app.waitGroupIndex + 1);
    const nextGroup = app.groups[app.waitGroupIndex];
    if (nextGroup) {
      app.currentTime = Math.max(app.loopStart, nextGroup.time);
    }
  }

  updateStats();
  updateNextLabel();
}
```

Three branches:

1. **Wrong note** — pitch is not in `group.pitches`: increment `stats.wrong`, log it (showing the wanted pitches via `formatPitches`), and return early. The cursor and playhead do not move. [VERIFIED: app.js:580-585]
2. **Newly-hit required pitch** — pitch is wanted and not yet recorded: add it to `hitPitches`, mark each matching un-hit note `note.hit = true`, increment `stats.hits` once per matching note, log "Found", and pulse a guide tone. A duplicate press of an already-hit pitch falls through this `if` silently (no double-count). [VERIFIED: app.js:587-597] [INFERRED: re-press skips the block because `hitPitches.has(pitch)` is true]
3. **Group complete** — when `hitPitches.size >= pitches.size`, advance: `nextGroupIndex(idx+1)` moves the cursor (with loop wrap), and `app.currentTime` snaps to `max(loopStart, nextGroup.time)`. This `currentTime` write is the *only* thing that moves the playhead in wait mode. [VERIFIED: app.js:599-605]

**Data in:** `pitch` (int), `app.groups[app.waitGroupIndex]`
**Data out:** mutated `group.hitPitches` (Set grows), mutated `note.hit` flags, `app.stats` (`hits`/`wrong`), and on completion `app.waitGroupIndex` + `app.currentTime`.
**Calls:** `noteName`, `formatPitches`, `logEvent`, `updateStats`, `pulseGuide`, `nextGroupIndex`, `updateNextLabel`

---

### Step 9: Why the playhead does NOT auto-advance
[VERIFIED: app.js:712-715]
`updateTransport` is called every animation frame, but it returns immediately when the mode is `wait`, so it never increments `app.currentTime` for time-based playback.

```js
function updateTransport(deltaMs) {
  if (!app.isPlaying || els.modeSelect.value === "wait") {
    return;
  }
```

**Behavioral contrast (key difference vs in-time scoring):** [INFERRED]
- In **time** mode, `updateTransport` advances `app.currentTime += (deltaMs/1000) * app.speed` every frame (app.js:718), and `markMisses` expires un-hit notes past the window (app.js:726, app.js:611-625). The playhead is the master clock.
- In **wait** mode, `updateTransport` no-ops at app.js:713, so `markMisses` never runs and notes can never be "missed". The playhead is a slave to input: it only jumps via the `app.currentTime` write in `scoreWaitMode` (app.js:603) and the mode-switch snap (app.js:1103). There is no concept of "late" or "early" — only "wrong" vs. "found".

---

### Step 10: Supporting — next-chord label
[VERIFIED: app.js:702-705]
`updateNextLabel`, in wait mode, displays the current group's required pitches (not a single upcoming note as in time mode).

```js
  if (els.modeSelect.value === "wait") {
    const group = app.groups[app.waitGroupIndex];
    els.nextLabel.textContent = group ? `Next: ${formatPitches([...group.pitches])}` : "Next: --";
    return;
```

**Calls:** `formatPitches([...group.pitches])`

---

### Step 11: Supporting — formatPitches
[VERIFIED: app.js:975-981]
Converts a pitch array into a space-joined, ascending list of note names for the log and the "Next:" label.

```js
function formatPitches(pitches) {
  return pitches
    .slice()
    .sort((a, b) => a - b)
    .map(noteName)
    .join(" ");
}
```

**Data in:** `pitches` (array of int MIDI numbers — callers spread a `Set` first, e.g. `[...group.pitches]`)
**Data out:** string like `"C4 E4 G4"`
**Note:** `.slice()` copies before sorting so the caller's array/spread isn't mutated. [VERIFIED: app.js:977]

---

## Data Shapes (Reference)

**Chord-group object** (built in Step 2, consumed in Steps 3–10):
```
{
  time:       float,        // group start, seconds
  notes:      Note[],       // clustered notes (note: {pitch, startSec, hit, missed, ...})
  pitches:    Set<int>,     // required distinct MIDI pitches
  hitPitches: Set<int>      // distinct pitches already played correctly
}
```

**Relevant `app` state fields**, declared verbatim at [VERIFIED: app.js:46-54]:
```js
  groups: [],
  waitGroupIndex: 0,
  currentTime: 0,
  isPlaying: false,
  lastFrameMs: performance.now(),
  speed: 0.7,
  timingWindowMs: 120,
  loopStart: 0,
  loopEnd: 0,
```
- `groups` — array of chord-group objects (built in Step 2).
- `waitGroupIndex` — cursor into `groups` (`-1` when no group lies in loop bounds).
- `currentTime` — playhead seconds; frozen in wait mode except on advance.
- `loopStart` / `loopEnd` — loop bounds in seconds.

---

## External Calls

None. Wait mode is pure in-memory state mutation plus DOM text updates. The only "external" interaction in the path is the inbound Web MIDI `onmidimessage` device callback (Step 6) and an optional guide-tone pulse via Web Audio (`pulseGuide`, app.js:596). [VERIFIED: app.js:518, app.js:596]

[NOT_FOUND: no network/HTTP/database calls in the wait-mode path — searched `fetch`/`XMLHttpRequest` within app.js scoring functions; none present]

---

## Events Fired

| Event | Fired At | Handler |
|-------|----------|---------|
| `onmidimessage` (Web MIDI device note-on) | bound at app.js:506 | `handleMidiMessage` [VERIFIED: app.js:518] |
| `change` on `#modeSelect` | bound at app.js:1097 | inline listener → `stop`/`setWaitGroupForTime`/snap [VERIFIED: app.js:1097-1107] |

No custom application events are dispatched; advancement is direct function-call control flow, not an event bus. [INFERRED: `scoreWaitMode` calls `nextGroupIndex` directly, app.js:600 — no dispatch/emit]

---

## Known Issues / Observations

1. [VERIFIED: app.js:599] Completion uses `hitPitches.size >= pitches.size`. Because both are `Set`s of the same source pitches and a wrong pitch is rejected before reaching `hitPitches` (app.js:580-585), `hitPitches` can never exceed `pitches`; the `>=` therefore behaves as `==`. Harmless but slightly misleading.

2. [VERIFIED: app.js:603] On advance, the playhead snaps to `Math.max(app.loopStart, nextGroup.time)`. If `nextGroup.time < loopStart` (only reachable via the wrap path that can return an in-bounds index whose `time >= loopStart` anyway), the clamp is defensive. [INFERRED: `nextGroupIndex` already filters `group.time >= app.loopStart` at app.js:639/646, so the `loopStart` clamp is effectively redundant for any group it returns.]

3. [VERIFIED: app.js:587-597] Re-pressing an already-hit pitch within an incomplete chord is silently ignored (not counted as wrong and not re-counted as a hit), because the guard `!group.hitPitches.has(pitch)` is false. This is reasonable UX but means holding/retriggering a correct key produces no log feedback.

4. [VERIFIED: app.js:713, app.js:726] Because `updateTransport` returns before `markMisses()` in wait mode, `app.stats.misses` is never incremented while in wait mode — the miss counter is effectively frozen. [INFERRED] Switching back to time mode mid-song resumes miss accrual from the current (possibly snapped-forward) playhead position.
