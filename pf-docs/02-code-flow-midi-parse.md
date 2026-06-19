# midi-parse Code Flow

> **What this documents:** the path from a raw `ArrayBuffer` (a `.mid` file's bytes)
> to a fully parsed **song object** — tracks, note objects with start/end seconds,
> a tempo map, and song-level duration/metadata. This is the most complex and
> error-prone path in the app; it owns every "this file won't load" failure.

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `N/A` (not a git repository — `git rev-parse HEAD` returns `fatal: not a git repository`) |
| Documented | `2026-06-19` |
| Trigger | File picker `change` on `#fileInput`, or "Load Bach sample" via `loadBundledSample` |
| End State | A song object: `{ fileName, format, ticksPerQuarter, tracks[], tempoMap[], duration, noteCount, timeSignature }`, handed to `loadSong` |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 32 |
| INFERRED | 3 |
| NOT_FOUND | 0 |
| ASSUMED | 0 |

_Counts confirmed by `verify.py`: 32/32 citations resolved (100%); 25/25 quoted blocks match (≥90%)._

---

## Flow Diagram

```
[#fileInput change]                 [Load Bach sample click]
 file.arrayBuffer()                  fetch(...).arrayBuffer()
        │                                    │
        └──────────────┬─────────────────────┘
                       ▼
              ArrayBuffer (raw .mid bytes)
                       │
                       ▼
        ┌──────────────────────────────────┐
        │ parseMidi(buffer, fileName)       │  app.js:112
        │                                   │
        │  ├─→ new MidiReader(buffer)       │  app.js:113  (DataView cursor)
        │  │                                │
        │  ├─→ readString(4) == "MThd"?     │  app.js:114  ⛔ throws if not
        │  ├─→ readU32 / readU16 x3         │  app.js:118-121 (len, format, tracks, division)
        │  ├─→ division & 0x8000?           │  app.js:126  ⛔ throws on SMPTE
        │  │                                │
        │  │  ┌── per-track loop ──────────┐│  app.js:135-240
        │  │  │ readString(4) chunk id     ││  app.js:136  ("MTrk" or skip)
        │  │  │                            ││
        │  │  │ ┌─ event loop ───────────┐ ││  app.js:155-236
        │  │  │ │ readVarLen() delta tick│ ││  app.js:156
        │  │  │ │ readU8() status        │ ││  app.js:157
        │  │  │ │  running status?       │ ││  app.js:159-167 ⛔ throws if bad
        │  │  │ │  0xFF meta:            │ ││  app.js:169-191
        │  │  │ │    0x03 name (bytesToText) app.js:174-175 ──→ bytesToText (app.js:269)
        │  │  │ │    0x51 tempo push     │ ││  app.js:176-180
        │  │  │ │    0x58 time-sig push  │ ││  app.js:181-186
        │  │  │ │    0x2F end-of-track   │ ││  app.js:187
        │  │  │ │  0x90 note-on  → push to activeNotes  app.js:205-215
        │  │  │ │  0x80/vel0     → pair & push note     app.js:216-235
        │  │  │ └────────────────────────┘ ││
        │  │  └────────────────────────────┘│
        │  │                                │
        │  ├─→ buildTempoMap(...)           │  app.js:242 ──→ app.js:277
        │  │       └─→ ticksToSecondsDelta  │  app.js:302 ──→ app.js:308
        │  │                                │
        │  └─ second pass: per note         │  app.js:246-255
        │        note.startSec = ticksToSeconds(...)  app.js:248 ──→ app.js:312
        │        note.endSec   = ticksToSeconds(...)  app.js:249
        │        note.durationSec, duration, sort     app.js:250-254
        │                                   │
        └──────────────┬────────────────────┘
                       ▼
              song object (returned)        app.js:257-266
                       │
                       ▼
                 loadSong(song)             app.js:324
```

Symbols: `│ ▼` synchronous flow · `├─→` call into another function · `⛔` throw / dead-end.

---

## Detailed Flow

### Step 1a: Trigger — local file picker

[VERIFIED: app.js:1065-1079]
```js
els.fileInput.addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) {
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    loadSong(parseMidi(buffer, file.name));
  } catch (error) {
    logEvent(error.message, "wrong");
    els.songStatus.textContent = "Could not load MIDI";
    els.songStatus.className = "status-pill is-warn";
  }
});
```

**Calls:** `file.arrayBuffer()` (browser File API) → `parseMidi(buffer, file.name)` → `loadSong(...)`
**Data in:** a `File` from the OS file picker.
**Data out:** an `ArrayBuffer` passed straight into `parseMidi`.
**Error boundary:** any `throw` inside `parseMidi` (see Steps 3–5) is caught here, logged via `logEvent`, and the status pill is set to "Could not load MIDI".

---

### Step 1b: Alternate trigger — bundled Bach sample

[VERIFIED: app.js:1052-1063]
```js
async function loadBundledSample() {
  try {
    const response = await fetch("samples/bach-wtc1-prelude1.mid");
    if (!response.ok) {
      throw new Error(`Sample failed to load: HTTP ${response.status}`);
    }
    const buffer = await response.arrayBuffer();
    loadSong(parseMidi(buffer, "Bach - WTC I Prelude in C major, BWV 846"));
  } catch (error) {
    logEvent(`${error.message}. Run from http://localhost, not a raw file URL.`, "wrong");
  }
}
```

**External call:** `GET samples/bach-wtc1-prelude1.mid` (same-origin static asset). Response body → `ArrayBuffer` via `response.arrayBuffer()`.
**Data in:** none (hard-coded path).
**Data out:** an `ArrayBuffer` passed into `parseMidi`, exactly as in Step 1a.
**Error boundary:** non-OK HTTP and any `parseMidi` throw are caught and logged.

> Both triggers converge on the same call: `parseMidi(buffer, fileName)`.

---

### Step 2: MidiReader — the binary cursor

`parseMidi` wraps the buffer in a `MidiReader`, a small stateful cursor over a `DataView`.

[VERIFIED: app.js:65-69]
```js
class MidiReader {
  constructor(buffer) {
    this.view = new DataView(buffer);
    this.pos = 0;
  }
```

The readers advance `this.pos` as they consume bytes. Big-endian fixed-width reads:

[VERIFIED: app.js:75-89]
```js
  readU8() {
    return this.view.getUint8(this.pos++);
  }

  readU16() {
    const value = this.view.getUint16(this.pos);
    this.pos += 2;
    return value;
  }

  readU32() {
    const value = this.view.getUint32(this.pos);
    this.pos += 4;
    return value;
  }
```

Byte/string reads share a `Uint8Array` view onto the same buffer (no copy):

[VERIFIED: app.js:91-99]
```js
  readBytes(length) {
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.pos, length);
    this.pos += length;
    return bytes;
  }

  readString(length) {
    return String.fromCharCode(...this.readBytes(length));
  }
```

The MIDI variable-length quantity decoder (7 bits per byte, high bit = "more follows"):

[VERIFIED: app.js:101-109]
```js
  readVarLen() {
    let value = 0;
    let byte = 0;
    do {
      byte = this.readU8();
      value = (value << 7) | (byte & 0x7f);
    } while (byte & 0x80);
    return value;
  }
```

**Data in:** `ArrayBuffer`.
**Data out:** a positioned cursor exposing `readU8/U16/U32`, `readBytes`, `readString`, `readVarLen`, and a `remaining` getter.

---

### Step 3: Header chunk (`MThd`) — magic + division

[VERIFIED: app.js:112-116]
```js
function parseMidi(buffer, fileName = "Untitled MIDI") {
  const reader = new MidiReader(buffer);
  if (reader.readString(4) !== "MThd") {
    throw new Error("This does not look like a standard MIDI file.");
  }
```

The first 4 bytes must spell `MThd`. **Edge case (dead-end):** anything else throws `"This does not look like a standard MIDI file."`, caught at the trigger (Step 1a/1b).

The 14-byte header continues with length, format, track count, and the division word:

[VERIFIED: app.js:118-128]
```js
  const headerLength = reader.readU32();
  const format = reader.readU16();
  const trackCount = reader.readU16();
  const division = reader.readU16();
  if (headerLength > 6) {
    reader.pos += headerLength - 6;
  }

  if (division & 0x8000) {
    throw new Error("SMPTE-time MIDI files are not supported yet.");
  }
```

**Edge case (dead-end):** if the division's high bit (`0x8000`) is set, the file uses SMPTE frame timing, which is unsupported → throws `"SMPTE-time MIDI files are not supported yet."`. Otherwise `division` is treated as **ticks-per-quarter-note**.

State initialized before the track loop — a default 120 BPM tempo (500000 µs/quarter) seeds the tempo list:

[VERIFIED: app.js:130-133]
```js
  const ticksPerQuarter = division;
  const tempoEvents = [{ tick: 0, microsecondsPerQuarter: 500000 }];
  const timeSignatures = [];
  const tracks = [];
```

**Data in:** `ArrayBuffer` (via cursor at byte 0).
**Data out:** `ticksPerQuarter` (int), `format` (int), `trackCount` (int), seeded `tempoEvents`, empty `timeSignatures`/`tracks`.

---

### Step 4: Per-track chunk framing (`MTrk`)

For each declared track, read its 4-byte chunk id and length, compute the byte offset where the chunk ends, and skip anything that is not an `MTrk`:

[VERIFIED: app.js:135-142]
```js
  for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
    const chunkId = reader.readString(4);
    const chunkLength = reader.readU32();
    const trackEnd = reader.pos + chunkLength;
    if (chunkId !== "MTrk") {
      reader.pos = trackEnd;
      continue;
    }
```

A per-track accumulator and event-loop bookkeeping:

[VERIFIED: app.js:144-153]
```js
    const track = {
      index: trackIndex,
      name: `Track ${trackIndex + 1}`,
      notes: [],
      events: 0
    };

    const activeNotes = new Map();
    let absoluteTick = 0;
    let runningStatus = null;
```

`activeNotes` maps a `"channel:pitch"` key to a stack of pending note-on events (so overlapping same-pitch notes pair correctly). `absoluteTick` accumulates delta times; `runningStatus` holds the last channel-voice status byte for MIDI running-status compression.

**Data in:** cursor at start of a chunk.
**Data out:** a `track` object being filled, plus loop-local `activeNotes`, `absoluteTick`, `runningStatus`.

---

### Step 5: Event loop — delta time, status, running status

Each iteration consumes a delta time then a status byte:

[VERIFIED: app.js:155-167]
```js
    while (reader.pos < trackEnd) {
      absoluteTick += reader.readVarLen();
      let status = reader.readU8();

      if (status < 0x80) {
        if (runningStatus === null) {
          throw new Error(`Bad running status in track ${trackIndex + 1}.`);
        }
        reader.pos -= 1;
        status = runningStatus;
      } else if (status < 0xf0) {
        runningStatus = status;
      }
```

If the "status" byte is `< 0x80` it is actually a data byte under **running status**: the previous channel status is reused and the cursor is rewound one byte so the data byte is re-read below. **Edge case (dead-end):** running status with no prior status byte throws `` `Bad running status in track ${trackIndex + 1}.` ``. Status bytes `0x80`–`0xEF` are remembered as the new running status; `0xF0`+ (system/meta) do not update it.

---

### Step 6: Meta events (`0xFF`) — name, tempo, time-sig, end-of-track

[VERIFIED: app.js:169-191]
```js
      if (status === 0xff) {
        const metaType = reader.readU8();
        const length = reader.readVarLen();
        const data = reader.readBytes(length);

        if (metaType === 0x03 && length > 0) {
          track.name = bytesToText(data) || track.name;
        } else if (metaType === 0x51 && length === 3) {
          tempoEvents.push({
            tick: absoluteTick,
            microsecondsPerQuarter: (data[0] << 16) | (data[1] << 8) | data[2]
          });
        } else if (metaType === 0x58 && length >= 2) {
          timeSignatures.push({
            tick: absoluteTick,
            numerator: data[0],
            denominator: 2 ** data[1]
          });
        } else if (metaType === 0x2f) {
          break;
        }
        continue;
      }
```

- `0x03` Track Name → decoded via `bytesToText` (Step 6a) and stored on `track.name`.
- `0x51` Set Tempo → a 3-byte big-endian µs/quarter value is pushed onto `tempoEvents` with its `absoluteTick`.
- `0x58` Time Signature → `{ tick, numerator, denominator: 2**data[1] }` pushed onto `timeSignatures`.
- `0x2F` End of Track → `break` out of the event loop.

SysEx events (`0xF0` / `0xF7`) are skipped wholesale by jumping past their declared length:

[VERIFIED: app.js:193-196]
```js
      if (status === 0xf0 || status === 0xf7) {
        reader.pos += reader.readVarLen();
        continue;
      }
```

#### Step 6a: bytesToText (meta-string decode)

[VERIFIED: app.js:269-275]
```js
function bytesToText(bytes) {
  try {
    return new TextDecoder("utf-8").decode(bytes).replace(/\0/g, "").trim();
  } catch {
    return String.fromCharCode(...bytes).replace(/\0/g, "").trim();
  }
}
```

**Data in:** a `Uint8Array` slice of the track-name bytes.
**Data out:** a UTF-8 string (NUL-stripped, trimmed); falls back to char-code decoding if `TextDecoder` throws.

---

### Step 7: Channel-voice events — note-on / note-off pairing

For non-meta, non-SysEx events the type/channel nibbles split out and 1–2 data bytes are read (program-change `0xC0` and channel-pressure `0xD0` carry only one data byte):

[VERIFIED: app.js:198-203]
```js
      const eventType = status & 0xf0;
      const channel = status & 0x0f;
      const data1 = reader.readU8();
      const needsSecondByte = eventType !== 0xc0 && eventType !== 0xd0;
      const data2 = needsSecondByte ? reader.readU8() : 0;
      track.events += 1;
```

A note-on with non-zero velocity (`0x90`, `data2 > 0`) pushes a pending start onto the `"channel:pitch"` stack:

[VERIFIED: app.js:205-215]
```js
      if (eventType === 0x90 && data2 > 0) {
        const key = `${channel}:${data1}`;
        if (!activeNotes.has(key)) {
          activeNotes.set(key, []);
        }
        activeNotes.get(key).push({
          pitch: data1,
          channel,
          velocity: data2,
          startTick: absoluteTick
        });
      } else if (eventType === 0x80 || (eventType === 0x90 && data2 === 0)) {
```

A note-off (`0x80`, or `0x90` with velocity 0) pops the oldest matching start and, if the note has positive duration, emits a **note object**:

[VERIFIED: app.js:216-235]
```js
      } else if (eventType === 0x80 || (eventType === 0x90 && data2 === 0)) {
        const key = `${channel}:${data1}`;
        const starts = activeNotes.get(key);
        if (starts && starts.length) {
          const start = starts.shift();
          if (absoluteTick > start.startTick) {
            track.notes.push({
              id: `${trackIndex}:${track.notes.length}`,
              trackIndex,
              pitch: start.pitch,
              channel: start.channel,
              velocity: start.velocity,
              startTick: start.startTick,
              endTick: absoluteTick,
              hit: false,
              missed: false
            });
          }
        }
      }
```

**Note object shape (tick-domain, pre second-pass):**
```
{
  id: "<trackIndex>:<n>",   // e.g. "0:14"
  trackIndex: int,
  pitch: int,               // MIDI note number
  channel: int,             // 0-15
  velocity: int,            // 1-127 (the note-ON velocity)
  startTick: int,
  endTick: int,             // > startTick
  hit: false,               // scoring flags, filled later by the scorer
  missed: false
  // startSec / endSec / durationSec added in Step 9
}
```

[INFERRED] Control-change and other channel-voice messages (e.g. `0xB0` CC, sustain pedal) are read past — `data1`/`data2` consumed — but only `0x90`/`0x80` affect `activeNotes`; everything else falls through with no effect.

After the event loop ends (or `break`s on end-of-track), the cursor is snapped to the chunk boundary and the track is collected:

[VERIFIED: app.js:238-239]
```js
    reader.pos = trackEnd;
    tracks.push(track);
```

**Data in:** cursor mid-chunk.
**Data out:** `track.notes` populated with tick-domain note objects; `tracks` array grown by one.

---

### Step 8: Build the tempo map

After all tracks parse, the accumulated tempo events become a cumulative tick→seconds map:

[VERIFIED: app.js:242]
```js
  const tempoMap = buildTempoMap(tempoEvents, ticksPerQuarter);
```

`buildTempoMap` sorts/dedupes tempo events, guarantees a tick-0 entry, then walks them accumulating the elapsed seconds at each tempo boundary:

[VERIFIED: app.js:277-306]
```js
function buildTempoMap(tempoEvents, ticksPerQuarter) {
  const sorted = tempoEvents
    .filter((event) => Number.isFinite(event.tick) && Number.isFinite(event.microsecondsPerQuarter))
    .sort((a, b) => a.tick - b.tick);

  const unique = [];
  for (const event of sorted) {
    const last = unique[unique.length - 1];
    if (last && last.tick === event.tick) {
      last.microsecondsPerQuarter = event.microsecondsPerQuarter;
    } else {
      unique.push({ ...event });
    }
  }

  if (!unique.length || unique[0].tick !== 0) {
    unique.unshift({ tick: 0, microsecondsPerQuarter: 500000 });
  }

  let seconds = 0;
  for (let index = 0; index < unique.length; index += 1) {
    const event = unique[index];
    event.seconds = seconds;
    const next = unique[index + 1];
    if (next) {
      seconds += ticksToSecondsDelta(next.tick - event.tick, event.microsecondsPerQuarter, ticksPerQuarter);
    }
  }
  return unique;
}
```

The per-segment delta uses `ticksToSecondsDelta`:

[VERIFIED: app.js:308-310]
```js
function ticksToSecondsDelta(ticks, microsecondsPerQuarter, ticksPerQuarter) {
  return (ticks / ticksPerQuarter) * (microsecondsPerQuarter / 1000000);
}
```

**Data in:** `tempoEvents` = `[{ tick, microsecondsPerQuarter }, ...]`, `ticksPerQuarter`.
**Data out:** `tempoMap` = sorted, de-duplicated `[{ tick, microsecondsPerQuarter, seconds }, ...]` where `seconds` is the wall-clock offset at that tick. Always starts at `tick: 0`.

---

### Step 9: Second pass — per-note seconds + song aggregates

With the tempo map ready, every note gets converted from ticks to seconds, and song-level duration / note count accumulate:

[VERIFIED: app.js:243-255]
```js
  let duration = 0;
  let noteCount = 0;

  for (const track of tracks) {
    for (const note of track.notes) {
      note.startSec = ticksToSeconds(note.startTick, tempoMap, ticksPerQuarter);
      note.endSec = ticksToSeconds(note.endTick, tempoMap, ticksPerQuarter);
      note.durationSec = Math.max(0.05, note.endSec - note.startSec);
      duration = Math.max(duration, note.endSec);
      noteCount += 1;
    }
    track.notes.sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
  }
```

`ticksToSeconds` finds the last tempo segment whose `tick <= the note's tick`, then adds the within-segment delta:

[VERIFIED: app.js:312-322]
```js
function ticksToSeconds(tick, tempoMap, ticksPerQuarter) {
  let segment = tempoMap[0];
  for (const candidate of tempoMap) {
    if (candidate.tick <= tick) {
      segment = candidate;
    } else {
      break;
    }
  }
  return segment.seconds + ticksToSecondsDelta(tick - segment.tick, segment.microsecondsPerQuarter, ticksPerQuarter);
}
```

[INFERRED] `durationSec` is floored at `0.05` so zero/near-zero-length notes still render and remain hittable; notes are sorted by start time then pitch for deterministic draw/scoring order.

**Data in:** `tracks[].notes` (tick-domain), `tempoMap`, `ticksPerQuarter`.
**Data out:** each note gains `startSec`, `endSec`, `durationSec`; `duration` = max `endSec`; `noteCount` = total notes; each track's notes sorted.

---

### Step 10: Return the song object

[VERIFIED: app.js:257-266]
```js
  return {
    fileName,
    format,
    ticksPerQuarter,
    tracks,
    tempoMap,
    duration,
    noteCount,
    timeSignature: timeSignatures[0] || { numerator: 4, denominator: 4 }
  };
}
```

**Song object shape (the End State):**
```
{
  fileName: string,             // file.name or the Bach label
  format: int,                  // SMF format (0/1/2)
  ticksPerQuarter: int,         // header division
  tracks: [
    {
      index: int,
      name: string,             // from 0x03 meta or "Track N"
      events: int,              // channel-voice event count
      notes: [ {note object, see Step 7 + Step 9 fields} ]   // sorted by startSec, pitch
    }, ...
  ],
  tempoMap: [ { tick, microsecondsPerQuarter, seconds }, ... ],
  duration: number,             // seconds, max endSec across all notes
  noteCount: int,               // total notes across all tracks
  timeSignature: { numerator, denominator }   // first time-sig, or 4/4 default
}
```

This object is passed directly to `loadSong(song)` by both triggers (Step 1a line 1073, Step 1b line 1059), which is where the flow ends and the song-loading / track-selection flow begins.

---

## External Calls

| Call | Where | Endpoint / Source | Sent | Received |
|------|-------|-------------------|------|----------|
| `fetch` | [VERIFIED: app.js:1054] | `samples/bach-wtc1-prelude1.mid` (same-origin static asset) | none (GET) | MIDI file body → `ArrayBuffer` |
| `file.arrayBuffer()` | [VERIFIED: app.js:1072] | local `File` from OS picker | none | `ArrayBuffer` |

No application backend, no other network I/O in this flow.

---

## Events Fired

None. This flow is purely synchronous data transformation; no custom events or listeners are dispatched between trigger and `loadSong`. (The only async boundaries are the `await`s on `file.arrayBuffer()` / `fetch`, which resolve before `parseMidi` is called.)

---

## Known Issues

1. [VERIFIED: app.js:114-116] Header magic mismatch throws a generic `"This does not look like a standard MIDI file."` — no distinction between a truncated file and a non-MIDI file. Aborts the whole load (caught only at the trigger boundary).

2. [VERIFIED: app.js:126-128] SMPTE-timed MIDI (`division & 0x8000`) is rejected with a throw rather than supported. The architecture overview lists this as an explicit non-responsibility.

3. [VERIFIED: app.js:159-162] A data byte appearing as the first event with no prior running status throws `` `Bad running status in track ${trackIndex + 1}.` `` — any malformed/garbled track aborts the entire parse instead of degrading gracefully.

4. [VERIFIED: app.js:221] Notes with `endTick <= startTick` are silently dropped (the `absoluteTick > start.startTick` guard). A note-off arriving at the same tick as its note-on produces no note object.

5. [VERIFIED: app.js:218-220] A note-off with no matching pending note-on is silently ignored (`starts` empty/undefined). Hanging note-ons that never receive an off are also never emitted (they stay parked in `activeNotes` and are discarded when the track ends).

6. [INFERRED] Control-change / sustain-pedal / program-change bytes are consumed but unused (app.js:198-203 reads them generically; only `0x90`/`0x80` at app.js:205-235 mutate `activeNotes`). Pedal-sustained articulation is not reflected in note durations.
