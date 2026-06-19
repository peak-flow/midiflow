# Local Piano Trainer — Architecture Overview

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `[NOT_FOUND: not a git repository — `git rev-parse` returns "fatal: not a git repository"]` |
| Documented | `2026-06-19` |
| Primary Language | JavaScript (browser, no build step) |
| Verification Status | `Verified` |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 83 |
| INFERRED | 2 |
| NOT_FOUND | 11 |
| ASSUMED | 1 |

_Counts confirmed by `verify.py`: 102/102 citations resolved (100%)._

## Example Reference
| Field | Value |
|-------|-------|
| Example Read | `.pf-agent-system-mapper/examples/packages/requests/good-architecture-doc-example.md` |
| Key Format Elements Noted | Tables not arrows in Section 3; explicit `[NOT_FOUND]` rows; "Boundaries & Non-Responsibilities" section; describe WHAT moves not HOW; Section 3 self-check |

---

## 0. System Classification

| Field | Value |
|-------|-------|
| Category | Traditional Code (no `.safetensors`/`.pt`/`.onnx`, no ML libraries) |
| Type | Frontend single-page app — plain client-side JavaScript, no framework |
| Evidence | Single `<script src="app.js">` [VERIFIED: index.html:114]; no `package.json` [NOT_FOUND]; no `import`/`require`/`export` statements in source |
| Overlay Loaded | No |
| Confidence | `[VERIFIED: index.html:114]` |

**Notes on classification:**
- No bundler, transpiler, or dependency manifest. `[NOT_FOUND: no package.json, no node_modules, no build config in repo root]`
- No framework imports (React/Vue/Angular). The app is one IIFE-free script in strict mode. [VERIFIED: app.js:1 `"use strict";`]
- The repo name contains "rocksmith", but the code and README describe a **piano / MIDI keyboard** trainer, not a guitar app. [VERIFIED: README.md:1-3]

---

## 1. System Purpose

A dependency-free, local-only web app for practicing piano against a MIDI file. It parses a `.mid` file in the browser, renders a falling-note "piano-roll" on a canvas, listens to a hardware MIDI keyboard via Web MIDI, and scores the player's notes against a moving playhead. [VERIFIED: README.md:1-3] [VERIFIED: index.html:6 `<title>Local Piano Trainer</title>`] It is explicitly local-only with no accounts, uploads, or network backend. [VERIFIED: README.md:31-32]

---

## 2. Component Map

All application logic lives in a single file, `app.js`. Components below are logical groupings of functions/objects within that file.

| Component | Location | Responsibility | Evidence |
|-----------|----------|----------------|----------|
| HTML shell / DOM layout | `index.html` | Static markup: controls, canvas, panels, status pills | [VERIFIED: index.html:10-112] |
| Stylesheet | `styles.css` | Dark-theme layout and component styling via CSS variables | [VERIFIED: styles.css:1-20] |
| DOM element registry (`els`) | `app.js:8-36` | Caches `getElementById` references for all interactive elements | [VERIFIED: app.js:8-36] |
| App state (`app`) | `app.js:40-63` | Single mutable state object: song, selected tracks, transport, stats, audio | [VERIFIED: app.js:40-63] |
| `MidiReader` class | `app.js:65-110` | Binary `DataView` cursor: read u8/u16/u32, bytes, strings, variable-length quantities | [VERIFIED: app.js:65-110] |
| MIDI file parser | `app.js:112-267` | `parseMidi()` — header/track chunk parsing into note objects | [VERIFIED: app.js:112-267] |
| Tempo / timing math | `app.js:277-322` | `buildTempoMap`, `ticksToSeconds`, `ticksToSecondsDelta` | [VERIFIED: app.js:277-322] |
| Song loading & track UI | `app.js:324-375` | `loadSong`, `renderTrackList` (per-track checkboxes) | [VERIFIED: app.js:324-375] |
| Practice-note builder | `app.js:377-428` | `rebuildPracticeNotes`, `buildChordGroups` (chord grouping for wait mode) | [VERIFIED: app.js:377-428] |
| Web MIDI integration | `app.js:457-530` | `connectMidi`, `refreshMidiInputs`, `attachSelectedMidiInput`, `handleMidiMessage` | [VERIFIED: app.js:457-530] |
| Scoring engine | `app.js:532-625` | `scorePlayedNote`, `scoreWaitMode`, `markMisses` (hit/miss/wrong tally) | [VERIFIED: app.js:532-625] |
| Transport controls | `app.js:654-727` | `play`, `stop`, `resetScore`, `updateTransport` (playhead advance, looping) | [VERIFIED: app.js:654-727] |
| Guide audio (Web Audio) | `app.js:729-779` | `scheduleGuideNotes`, `ensureAudioContext`, `pulseGuide` (oscillator tones) | [VERIFIED: app.js:729-779] |
| Render loop & canvas drawing | `app.js:781-953` | `animationLoop`, `draw`, grid/notes/hit-line/keyboard/overlay drawing | [VERIFIED: app.js:781-953] |
| Demo & sample loaders | `app.js:1009-1063` | `createDemoSong` (synthetic C-major), `loadBundledSample` (fetch Bach `.mid`) | [VERIFIED: app.js:1009-1063] |
| Event wiring & bootstrap | `app.js:1065-1139` | All `addEventListener` bindings + initial `requestAnimationFrame` | [VERIFIED: app.js:1065-1139] |
| Bundled MIDI samples | `samples/` | `bach-wtc1-prelude1.mid`, `raiders.mid` | [VERIFIED: ls returns 2 .mid files] |

[NOT_FOUND: no separate modules/files — searched for additional `.js`/`.ts`; only `app.js` exists]
[NOT_FOUND: no server-side code — no `.py`/`.php`/`.go`, no routes, no backend]

---

## 3. Execution Surfaces & High-Level Data Movement (Discovery Only)

### 3.1 Primary Execution Surfaces

| Entry Surface | Type | Primary Components Involved | Evidence |
|--------------|------|-----------------------------|----------|
| File picker (`#fileInput` change) | Web / DOM event | `parseMidi`, `loadSong` | [VERIFIED: app.js:1065-1079] |
| "Load Bach sample" button | Web / DOM event | `loadBundledSample` → fetch → `parseMidi` | [VERIFIED: app.js:1081] |
| "Load demo" button | Web / DOM event | `createDemoSong`, `loadSong` | [VERIFIED: app.js:1082] |
| "Connect MIDI" button | Web / DOM event | `connectMidi` (Web MIDI access) | [VERIFIED: app.js:1083] |
| Hardware MIDI key press | Device event (`onmidimessage`) | `handleMidiMessage` → scoring engine | [VERIFIED: app.js:506, app.js:518-530] |
| Play / Stop / Reset buttons | Web / DOM event | `play`, `stop`, `resetScore` | [VERIFIED: app.js:1088-1096] |
| Mode / Speed / Timing / Loop controls | Web / DOM input | transport + state mutation | [VERIFIED: app.js:1097-1117] |
| Keyboard shortcuts (Space / ← / →) | Web / DOM keydown | `play`/`stop`, playhead seek | [VERIFIED: app.js:1119-1136] |
| Animation frame tick | Browser callback | `animationLoop` → `updateTransport` + `draw` | [VERIFIED: app.js:781-787, app.js:1139] |

### 3.2 High-Level Data Movement (Non-Procedural)

Describes **what moves**, not **how**.

| Stage | Input Type | Output Type | Participating Components |
|------|------------|-------------|--------------------------|
| File acquisition | File / HTTP response | `ArrayBuffer` | `#fileInput` handler, `loadBundledSample` |
| MIDI parsing | `ArrayBuffer` | Song object (tracks, notes, tempo map) | `MidiReader`, `parseMidi` |
| Track selection | Song object | Flat practice-note list + chord groups | `rebuildPracticeNotes`, `buildChordGroups` |
| Live input | Web MIDI message bytes | Pitch/velocity events | `handleMidiMessage` |
| Scoring | Pitch event + playhead time | Updated hit/miss/wrong stats | scoring engine (`scorePlayedNote`, `scoreWaitMode`) |
| Rendering | App state | Canvas pixels | `draw` and sub-draw functions |
| Guide audio | Note pitch/duration | Oscillator tone | `pulseGuide`, Web Audio API |

No assumptions are made here about control flow, loops, or algorithms.

### 3.3 Pointers to Code Flow Documentation

Candidate operations for detailed tracing in `02-code-flows.md`:

- **MIDI file parse → song object** (`parseMidi`, entry `app.js:112`)
- **Live note scoring in "Practice in time" mode** (`scorePlayedNote`, entry `app.js:532`)
- **Wait-mode chord advancement** (`scoreWaitMode`, entry `app.js:574`)
- **Render/transport frame loop** (`animationLoop` → `updateTransport`/`draw`, entry `app.js:781`)

### Section 3 Self-Check
- [x] No method bodies longer than 3 lines quoted
- [x] No loops (`for`/`while`) described
- [x] No conditionals explained
- [x] No algorithm names explained
- [x] All movements described as conceptual stages
- [x] Defers to `02-code-flows.md`

---

## 3b. Frontend → Backend Interaction Map

**Not applicable.** This is a pure client-side app with no backend. The only network call is a same-origin static fetch of a bundled MIDI asset; there is no server logic.

| Frontend Source | Trigger Type | Backend Target | Handler / Method | Evidence |
|-----------------|--------------|----------------|------------------|----------|
| `app.js` (sample button) | request (`fetch`) | static file `samples/bach-wtc1-prelude1.mid` | `loadBundledSample` | [VERIFIED: app.js:1054] |

[NOT_FOUND: no application backend — searched for `fetch`/`XMLHttpRequest`/`axios`/`POST`; only the single static `fetch` at app.js:1054 exists]

---

## 4. File/Folder Conventions

| Path | Convention | Evidence |
|------|-----------|----------|
| `index.html` | Single static entry document; loads one stylesheet + one script | [VERIFIED: index.html:7, index.html:114] |
| `app.js` | All logic, flat top-level functions + one `MidiReader` class + two singletons (`els`, `app`) | [VERIFIED: app.js:8, app.js:40, app.js:65] |
| `styles.css` | CSS custom properties under `:root` for theming | [VERIFIED: styles.css:1-15] |
| `samples/` | Bundled `.mid` assets fetched at runtime | [VERIFIED: app.js:1054, ls samples/] |
| `README.md` | Human run instructions + feature list | [VERIFIED: README.md:5-29] |

DOM is wired by `id`: every interactive element has an `id` consumed by the `els` registry. [VERIFIED: app.js:8-36 maps `getElementById` for each `id` declared in index.html:17-109] [INFERRED: this id-coupling is the app's only "binding" mechanism — no templating or reactive framework]

---

## 5. External Dependencies

No third-party packages. All dependencies are **browser-native Web APIs**.

| Dependency | Purpose | Evidence |
|------------|---------|----------|
| Web MIDI API | Read hardware MIDI keyboard input | [VERIFIED: app.js:464 `navigator.requestMIDIAccess({ sysex: false })`] |
| Web Audio API | Synthesize guide tones | [VERIFIED: app.js:744 `window.AudioContext || window.webkitAudioContext`; app.js:765 `createOscillator()`] |
| Canvas 2D API | Render the piano roll | [VERIFIED: app.js:38 `els.canvas.getContext("2d")`] |
| `fetch` | Load bundled sample `.mid` | [VERIFIED: app.js:1054] |
| `requestAnimationFrame` | Drive the render/transport loop | [VERIFIED: app.js:786, app.js:1139] |
| `TextDecoder` | Decode MIDI meta text (track names) | [VERIFIED: app.js:271] |
| `performance.now()` | Frame delta timing | [VERIFIED: app.js:50, app.js:662, app.js:783] |
| `DataView` / `Uint8Array` | Binary MIDI parsing | [VERIFIED: app.js:67, app.js:92] |

[NOT_FOUND: no npm/CDN dependencies — searched for `import`, `require`, `<script src=` to external URLs; only local `app.js` is loaded (index.html:114)]
[NOT_FOUND: SMPTE-timed MIDI not supported — explicitly thrown (app.js:126-128)]

---

## 6. Known Issues & Risks

| # | Issue | Evidence | Severity |
|---|-------|----------|----------|
| 1 | `samples/raiders.mid` is bundled but never referenced in code or README — only `bach-wtc1-prelude1.mid` is fetched and documented | [VERIFIED: app.js:1054 fetches only bach; README.md:34-36 documents only bach; ls shows both files] | Low (dead asset) |
| 2 | Repo name "rocksmith" (a guitar game) mismatches the actual piano/MIDI-keyboard app | [VERIFIED: README.md:1 "Local Piano Trainer"; index.html:6 title] | Low (naming) |
| 3 | `updateClock` gates `updateNextLabel` on `performance.now() % 250 < 16`, which is frame-rate dependent and can skip or double-fire updates | [VERIFIED: app.js:957] | Low (cosmetic) |
| 4 | `loadSong` sets `app.loopEnd = song.duration` when capped value `<= 0`, but `clampLoopValues` is the only guard against `start >= end`; demo/edge songs rely on later clamping | [VERIFIED: app.js:329-332, app.js:995-1007] | Low |
| 5 | No automated tests present | [NOT_FOUND: searched for test files — no `*.test.js`, `*.spec.js`, or test runner config] | Medium (no regression safety) |
| 6 | `parseMidi` running-status / chunk handling throws on malformed input rather than degrading; a bad file aborts the load (caught only at call sites) | [VERIFIED: app.js:160-162 throws; caught at app.js:1074-1078 and app.js:1060-1062] | Low (handled at boundary) |
| 7 | Single global mutable `app` object shared across parser, scorer, renderer, and audio — no encapsulation boundary | [VERIFIED: app.js:40-63 declares one shared object mutated throughout] | Low (maintainability) |

---

## 7. Entry Points Summary

| Entry / Trigger | Mechanism | Handler | Evidence |
|-----------------|-----------|---------|----------|
| Load local `.mid` | `change` on `#fileInput` | inline async handler → `loadSong(parseMidi(...))` | [VERIFIED: app.js:1065-1079] |
| Load Bach sample | `click` on `#sampleButton` | `loadBundledSample` | [VERIFIED: app.js:1081] |
| Load demo | `click` on `#demoButton` | `createDemoSong` → `loadSong` | [VERIFIED: app.js:1082] |
| Connect MIDI | `click` on `#connectMidiButton` | `connectMidi` | [VERIFIED: app.js:1083] |
| Change MIDI input | `change` on `#midiInputSelect` | `attachSelectedMidiInput` | [VERIFIED: app.js:1084-1087] |
| Play/pause toggle | `click` on `#playButton` | `play` / `stop` | [VERIFIED: app.js:1088-1094] |
| Stop | `click` on `#stopButton` | `stop` | [VERIFIED: app.js:1095] |
| Reset score | `click` on `#resetButton` | `resetScore` | [VERIFIED: app.js:1096] |
| Switch mode | `change` on `#modeSelect` | inline handler + `setWaitGroupForTime` | [VERIFIED: app.js:1097-1107] |
| Speed / timing window | `input` on `#speedInput` / `#windowInput` | inline state setters | [VERIFIED: app.js:1108-1115] |
| Loop start/end | `change` on `#loopStartInput` / `#loopEndInput` | `clampLoopValues` | [VERIFIED: app.js:1116-1117] |
| Keyboard shortcuts | `keydown` on `window` | inline: Space=play/stop, ←/→=seek | [VERIFIED: app.js:1119-1136] |
| Hardware MIDI note | `onmidimessage` | `handleMidiMessage` | [VERIFIED: app.js:506, app.js:518] |
| MIDI device hotplug | `onstatechange` | `refreshMidiInputs` | [VERIFIED: app.js:465] |
| App bootstrap | top-level | `refreshMidiInputs()` + `requestAnimationFrame(animationLoop)` | [VERIFIED: app.js:1138-1139] |

| Entry Type | Count |
|------------|-------|
| DOM event bindings | 13 [VERIFIED: app.js:1065-1136] |
| Device / browser callbacks | 3 (`onmidimessage`, `onstatechange`, `requestAnimationFrame`) [VERIFIED: app.js:465, app.js:506, app.js:1139] |
| Web routes | 0 [NOT_FOUND] |
| CLI commands | 0 [NOT_FOUND] |

---

## 8. Technology Stack Summary

| Layer | Technology | Evidence |
|-------|------------|----------|
| Language | JavaScript (strict mode, ES2015+ classes/`Set`/`Map`) | [VERIFIED: app.js:1, app.js:65, app.js:46] |
| UI framework | None — vanilla DOM | [VERIFIED: index.html:114; NOT_FOUND: no framework manifest] |
| Markup | Static HTML5 | [VERIFIED: index.html:1 `<!doctype html>`] |
| Styling | Plain CSS with custom properties | [VERIFIED: styles.css:1-15] |
| Rendering | HTML Canvas 2D | [VERIFIED: app.js:38] |
| MIDI input | Web MIDI API | [VERIFIED: app.js:464] |
| Audio | Web Audio API (oscillator synthesis) | [VERIFIED: app.js:765-774] |
| Build / bundler | None (served as static files) | [VERIFIED: README.md:7 `python3 -m http.server 5173`; NOT_FOUND: no build config] |
| Backend / database | None | [NOT_FOUND: no server code, no DB] |

---

## Boundaries & Non-Responsibilities

Explicitly **NOT** part of this system:

- No backend, accounts, uploads, or persistence [VERIFIED: README.md:31-32]
- No network API beyond a single static asset fetch [VERIFIED: app.js:1054; NOT_FOUND: no other network calls]
- No MIDI **output** to devices — input only; the only sound is Web Audio guide tones [VERIFIED: app.js:506 attaches `onmidimessage`; NOT_FOUND: no `send(`/MIDI output usage]
- No SMPTE-timed MIDI support [VERIFIED: app.js:126-128 throws]
- No sustain-pedal / control-change handling — CC bytes are read past but unused in scoring [INFERRED: app.js:198-202 reads control bytes generically; only note-on/note-off (0x90/0x80) drive `activeNotes`/scoring at app.js:205-235]
- No automated test suite [NOT_FOUND: no test files or runner]

---

## Appendix: Verification Method

- Every `app.js` and `index.html` claim was checked against the files read in full (`app.js` 1139 lines, `index.html` 116 lines, `README.md`).
- `styles.css` (353 lines) was read at the head for theming structure; deeper styling claims are out of scope for an architecture overview. [ASSUMED: remainder of styles.css is presentational only, consistent with the `:root` variable pattern at styles.css:1-15]
- Git commit hash unavailable: directory is not a git repository. [VERIFIED: `git rev-parse` returns fatal error]
