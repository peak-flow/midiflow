# Code Flow Recommendations: Local Piano Trainer

> Generated: 2026-06-19
> Based on: `pf-docs/01-architecture-overview.md`
> System type: Frontend SPA, vanilla JS, single `app.js` (no backend)

## Summary

| # | Flow | Priority | Score | Components | Effort |
|---|------|----------|-------|------------|--------|
| 1 | `midi-parse` | **High** | 12 | 4 | Medium |
| 2 | `note-scoring` | **High** | 10 | 3 | Low |
| 3 | `render-frame-loop` | Medium | 9 | 5+ | Medium |
| 4 | `midi-connection` | Medium | 9 | 3 | Low |
| 5 | `wait-mode` | Medium | 8 | 3 | Low |

**Scoring** (each 1–3): Frequency · Complexity · Mystery · Debug value. Priority = sum (10–12 High, 7–9 Medium, 4–6 Low).

| Flow | Freq | Complex | Mystery | Debug | Total |
|------|------|---------|---------|-------|-------|
| `midi-parse` | 3 | 3 | 3 | 3 | **12** |
| `note-scoring` | 3 | 2 | 2 | 3 | **10** |
| `render-frame-loop` | 3 | 3 | 1 | 2 | **9** |
| `midi-connection` | 2 | 2 | 2 | 3 | **9** |
| `wait-mode` | 2 | 2 | 2 | 2 | **8** |

---

## Recommended Flows

### 1. `midi-parse` (Priority: High — 12)

**Why document this?**
Every song load — file picker, Bach sample, and (partially) the demo — funnels through binary MIDI parsing. It is the single most complex and opaque path in the app, and it owns every "this file won't load" error.

**Trigger**: `#fileInput` change [VERIFIED: app.js:1065-1079] or "Load Bach sample" → `loadBundledSample` [VERIFIED: app.js:1052-1063].

**Key components**:
- `MidiReader` (app.js:65-110) — binary `DataView` cursor (u8/u16/u32, var-length quantities)
- `parseMidi` (app.js:112-267) — header + track-chunk decode into note objects
- `buildTempoMap` (app.js:277-306) — tempo-event accumulation
- `ticksToSeconds` / `ticksToSecondsDelta` (app.js:308-322) — tick→second conversion

**Key files to start tracing**:
- `app.js:112` — `parseMidi()` entry, header magic check
- `app.js:155-236` — track event loop (running status, note-on/off pairing)
- `app.js:242-255` — second pass: tempo map + per-note seconds

**Prompt to use**:
```
Create code flow documentation for Local Piano Trainer covering:
midi-parse — ArrayBuffer → parsed song object (tracks, notes, tempo map)

Reference the architecture overview at pf-docs/01-architecture-overview.md
Start tracing from app.js:112 (parseMidi), through MidiReader (app.js:65),
buildTempoMap (app.js:277), and ticksToSeconds (app.js:312).
```

---

### 2. `note-scoring` (Priority: High — 10)

**Why document this?**
This is the core practice interaction: every key the player presses in "Practice in time" mode is judged here. It answers the most common user question — "why was my note a hit / miss / wrong?"

**Trigger**: Hardware MIDI note-on via `onmidimessage` → `handleMidiMessage` [VERIFIED: app.js:506, app.js:518-530].

**Key components**:
- `handleMidiMessage` (app.js:518-530) — decodes MIDI bytes, routes note-on
- `scorePlayedNote` (app.js:532-572) — timing-window match, hit/wrong tally
- `markMisses` (app.js:611-625) — playhead-driven miss detection (runs from the frame loop)

**Key files to start tracing**:
- `app.js:518` — `handleMidiMessage()` entry
- `app.js:543-557` — timing-window best-distance match
- `app.js:611` — `markMisses()` (note expiry past the window)

**Prompt to use**:
```
Create code flow documentation for Local Piano Trainer covering:
note-scoring — MIDI note-on → hit/miss/wrong classification (Practice-in-time mode)

Reference the architecture overview at pf-docs/01-architecture-overview.md
Start tracing from app.js:518 (handleMidiMessage) into scorePlayedNote (app.js:532),
and note that markMisses (app.js:611) is driven by updateTransport.
```

---

### 3. `render-frame-loop` (Priority: Medium — 9)

**Why document this?**
The `requestAnimationFrame` loop is always running and couples two concerns each frame: advancing the transport/playhead (timing, looping, guide-note scheduling) and redrawing the canvas. Understanding it explains both playback timing and the piano-roll visuals.

**Trigger**: Bootstrap `requestAnimationFrame(animationLoop)` [VERIFIED: app.js:1139], then self-rescheduling [VERIFIED: app.js:786].

**Key components**:
- `animationLoop` (app.js:781-787) — frame delta, self-reschedule
- `updateTransport` (app.js:712-727) — playhead advance, loop wrap → `scheduleGuideNotes` + `markMisses`
- `draw` (app.js:789-807) — orchestrates 5 sub-draws (grid, notes, hit-line, keyboard, overlay)
- coordinate math: `pitchToX` (app.js:936), `pixelsPerSecond` (app.js:795)

**Key files to start tracing**:
- `app.js:781` — `animationLoop()` entry
- `app.js:712` — `updateTransport()` (timing side)
- `app.js:789` — `draw()` (rendering side)

**Prompt to use**:
```
Create code flow documentation for Local Piano Trainer covering:
render-frame-loop — per-frame transport advance + canvas redraw

Reference the architecture overview at pf-docs/01-architecture-overview.md
Start tracing from app.js:781 (animationLoop), splitting into updateTransport
(app.js:712) and draw (app.js:789).
```

---

### 4. `midi-connection` (Priority: Medium — 9)

**Why document this?**
High debug value: "my keyboard isn't detected" / "MIDI permission blocked" is the most likely setup failure. This flow covers Web MIDI permission acquisition, input enumeration, hotplug handling, and which input gets the message listener.

**Trigger**: "Connect MIDI" button → `connectMidi` [VERIFIED: app.js:1083, app.js:457-471]; also device hotplug via `onstatechange` → `refreshMidiInputs` [VERIFIED: app.js:465].

**Key components**:
- `connectMidi` (app.js:457-471) — `requestMIDIAccess`, permission/error handling
- `refreshMidiInputs` (app.js:473-498) — enumerate inputs, populate select
- `attachSelectedMidiInput` (app.js:500-511) — bind `onmidimessage` to the chosen input

**Key files to start tracing**:
- `app.js:457` — `connectMidi()` entry
- `app.js:473` — `refreshMidiInputs()` (enumeration + status)
- `app.js:500` — `attachSelectedMidiInput()` (listener binding)

**Prompt to use**:
```
Create code flow documentation for Local Piano Trainer covering:
midi-connection — Connect MIDI button → Web MIDI access → input listener bound

Reference the architecture overview at pf-docs/01-architecture-overview.md
Start tracing from app.js:457 (connectMidi) through refreshMidiInputs (app.js:473)
and attachSelectedMidiInput (app.js:500).
```

---

### 5. `wait-mode` (Priority: Medium — 8)

**Why document this?**
"Wait for correct notes" mode pauses the playhead and only advances after the full chord at the current group is played. The chord-grouping + advancement logic is subtle and distinct from the in-time scorer.

**Trigger**: Mode select → `wait`, then MIDI note-on routed to `scoreWaitMode` [VERIFIED: app.js:538-541, app.js:574-609].

**Key components**:
- `buildChordGroups` (app.js:407-428) — clusters near-simultaneous notes into groups
- `scoreWaitMode` (app.js:574-609) — per-group pitch matching + advancement
- `nextGroupIndex` / `setWaitGroupForTime` (app.js:627-652) — group cursor within loop bounds

**Key files to start tracing**:
- `app.js:574` — `scoreWaitMode()` entry
- `app.js:407` — `buildChordGroups()` (group construction)
- `app.js:631` — `nextGroupIndex()` (advancement + loop wrap)

**Prompt to use**:
```
Create code flow documentation for Local Piano Trainer covering:
wait-mode — chord-group construction and playhead advancement in wait mode

Reference the architecture overview at pf-docs/01-architecture-overview.md
Start tracing from app.js:574 (scoreWaitMode), with buildChordGroups (app.js:407)
and nextGroupIndex (app.js:631).
```

---

## Skip These (Low Value)

| Flow | Why Skip |
|------|----------|
| Guide audio synthesis (`pulseGuide`, app.js:755-775) | Single self-contained Web Audio oscillator; observable by ear, low complexity (score ~5) |
| Demo song creation (`createDemoSong`, app.js:1009-1050) | Static hardcoded note array; no parsing or branching to trace |
| Loop-bound clamping (`clampLoopValues`, app.js:995-1007) | Pure numeric guard; better covered in Data Models than as a flow |
| Track-list rendering (`renderTrackList`, app.js:342-375) | Straightforward DOM construction; minimal logic |

---

## Notes

- **Suggested order**: Document `midi-parse` first — `note-scoring`, `render-frame-loop`, and `wait-mode` all consume the song/note objects it produces, so its data shapes anchor the others.
- **Shared dependency**: `note-scoring`, `wait-mode`, and `render-frame-loop` all read the same global `app.practiceNotes` / `app.groups` state (app.js:40-63). Document `midi-parse` → `note-scoring` as a pair if time-boxed.
- **All file:line references above were verified during architecture documentation** and resolve against `app.js` (1139 lines).
