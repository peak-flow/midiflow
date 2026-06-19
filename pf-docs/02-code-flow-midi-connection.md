# MIDI Connection Code Flow

## Metadata
| Field | Value |
|-------|-------|
| Repository | `repo-rocksmith-piano` |
| Commit | `N/A (not a git repository)` |
| Documented | `2026-06-19` |
| Primary Language | JavaScript (browser, no build step) |
| Trigger | Click on "Connect MIDI" button (`#connectMidiButton`) |
| End State | `input.onmidimessage = handleMidiMessage` bound on the selected input; status pill shows "Listening: …" |

## Verification Summary
| Status | Count |
|--------|-------|
| VERIFIED | 38 |
| INFERRED | 6 |
| NOT_FOUND | 1 |
| ASSUMED | 1 |

_Counts confirmed by `verify.py`: 39/39 citations resolved (100%); 12/12 quoted blocks match source._

---

## Flow Overview

This is a **major debug flow** — "my keyboard isn't detected" / "MIDI permission blocked" is the most likely setup failure. It covers four concerns:

1. **Permission acquisition** — feature-detect + `requestMIDIAccess` (`connectMidi`).
2. **Input enumeration** — populate the `<select>`, pick a default (`refreshMidiInputs`).
3. **Listener binding** — attach `onmidimessage` to exactly one input (`attachSelectedMidiInput`).
4. **Hotplug** — `onstatechange` re-runs enumeration when devices are plugged/unplugged.

The flow **ends** at the handoff to `handleMidiMessage` (the entry point of the separate `note-scoring` flow). This document does **not** detail `handleMidiMessage` internals.

### Data shapes used by this flow

| State field | Type | Set where |
|-------------|------|-----------|
| `app.midiAccess` | `MIDIAccess` object \| `null` | [VERIFIED: app.js:41], [VERIFIED: app.js:464] |
| `app.midiAccess.inputs` | `Map<id, MIDIInput>` (read via `.values()`) | [VERIFIED: app.js:481] |
| `app.selectedInputId` | `string` (input id, `""` when none) | [VERIFIED: app.js:42], [VERIFIED: app.js:494] |

`sysex: false` is requested — the app asks for **non-system-exclusive** access only. [VERIFIED: app.js:464]

---

## Flow Diagram

```
[User clicks #connectMidiButton]
            │  (change listener on the input <select> is an alternate re-entry — see Step 6)
            ▼
   connectMidi()                                         app.js:457
            │
            ├──? navigator.requestMIDIAccess missing? ──► [FAIL: setMidiStatus "Web MIDI not available", return]   app.js:458-461
            │
            ├──→ await navigator.requestMIDIAccess({ sysex:false })   app.js:464   ~~> (async / Promise)
            │         │
            │         └──✗ rejected (permission / error) ──► catch: setMidiStatus "MIDI blocked: …"   app.js:468-470
            │
            ├──→ app.midiAccess.onstatechange = refreshMidiInputs   app.js:465   ⚡ (hotplug hook)
            │
            ├──→ refreshMidiInputs()  ────────────────────────────────────────────────┐   app.js:466
            │                                                                          │
            └──→ setMidiStatus("MIDI ready", "good")   app.js:467                      │
                                                                                       ▼
                                                                         refreshMidiInputs()           app.js:473
                                                                                       │
                                              clear <select> (innerHTML = "")   app.js:474
                                                                                       │
                                              ├──? app.midiAccess null? ──► add "Not connected", return   app.js:475-479
                                              │
                                              ├──→ inputs = [...inputs.values()]   app.js:481
                                              │
                                              ├──? inputs.length === 0? ──► [FAIL: add "No MIDI inputs found", setMidiStatus warn, return]   app.js:482-486
                                              │
                                              ├──→ per input: onmidimessage=null + add <option>   app.js:488-491
                                              │
                                              ├──→ pick default selectedInputId (first, if unset/stale)   app.js:493-495
                                              │
                                              ├──→ els.midiInputSelect.value = selectedInputId   app.js:496
                                              │
                                              └──→ attachSelectedMidiInput()  ──────────────────┐   app.js:497
                                                                                                ▼
                                                                                attachSelectedMidiInput()      app.js:500
                                                                                                │
                                                          ├──? app.midiAccess null? ──► return   app.js:501-503
                                                          │
                                                          ├──→ per input: onmidimessage =
                                                          │       (id === selectedInputId) ? handleMidiMessage : null   app.js:505-507
                                                          │
                                                          └──→ setMidiStatus("Listening: …" / "MIDI ready")   app.js:509-510
                                                                                                │
                                                                                                ▼
                                                                  [device key press] ⚡ onmidimessage ─► handleMidiMessage()   app.js:518
                                                                                                                  │
                                                                                                                  ▼
                                                                                                  === END (handoff to note-scoring flow) ===
```

Symbols: `→` synchronous call · `~~>` async/Promise · `⚡` event/callback binding · `✗`/`FAIL` failure branch.

---

## Detailed Flow

### Step 1: Trigger — "Connect MIDI" button click
[VERIFIED: app.js:1083]
```js
els.connectMidiButton.addEventListener("click", connectMidi);
```

`els.connectMidiButton` is the cached DOM reference for the `#connectMidiButton` element. [VERIFIED: app.js:12]
```js
  connectMidiButton: document.getElementById("connectMidiButton"),
```

**Data in:** DOM `click` event (unused by the handler).
**Calls:** `connectMidi()` (no arguments).

---

### Step 2: Entry point — `connectMidi()`
[VERIFIED: app.js:457-471]
```js
async function connectMidi() {
  if (!navigator.requestMIDIAccess) {
    setMidiStatus("Web MIDI is not available in this browser. Try Chrome or Edge on localhost.", "warn");
    return;
  }

  try {
    app.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
    app.midiAccess.onstatechange = refreshMidiInputs;
    refreshMidiInputs();
    setMidiStatus("MIDI ready", "good");
  } catch (error) {
    setMidiStatus(`MIDI blocked: ${error.message}`, "warn");
  }
}
```

**Data in:** none (reads global `navigator`, mutates global `app`).
**Data out (success path):** `app.midiAccess` set to a live `MIDIAccess` object; status pill `"MIDI ready"`.
**Async:** `~~>` `await navigator.requestMIDIAccess(...)` returns a `Promise<MIDIAccess>`.
**Calls (success path):** `refreshMidiInputs()` (Step 3); `setMidiStatus()` (Step 5).
**Callback bound:** `app.midiAccess.onstatechange = refreshMidiInputs` — the hotplug hook (Step 7).

> **🛑 FAILURE BRANCH A — No Web MIDI support** [VERIFIED: app.js:458-461]
> ```js
>   if (!navigator.requestMIDIAccess) {
>     setMidiStatus("Web MIDI is not available in this browser. Try Chrome or Edge on localhost.", "warn");
>     return;
>   }
> ```
> Feature-detect: if `navigator.requestMIDIAccess` is absent (e.g. Firefox/Safari, or a non-secure context), the function shows a warning pill and returns early. `app.midiAccess` stays `null`. No further steps run.

> **🛑 FAILURE BRANCH B — Permission denied / access error** [VERIFIED: app.js:468-470]
> ```js
>   } catch (error) {
>     setMidiStatus(`MIDI blocked: ${error.message}`, "warn");
>   }
> ```
> If the `await` rejects (user denies the MIDI permission, or the browser blocks it), the `catch` shows `"MIDI blocked: <message>"`. `app.midiAccess` is **not** assigned, so it remains `null` and no inputs are enumerated.

**Note — `sysex: false`** [VERIFIED: app.js:464]
```js
    app.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
```
The app requests access **without** system-exclusive privileges. [INFERRED: this reduces the permission scope shown to the user — only note/CC traffic is needed, not SysEx]

---

### Step 3: Enumerate inputs — `refreshMidiInputs()`
[VERIFIED: app.js:473-498]
```js
function refreshMidiInputs() {
  els.midiInputSelect.innerHTML = "";
  if (!app.midiAccess) {
    const option = new Option("Not connected", "");
    els.midiInputSelect.append(option);
    return;
  }

  const inputs = [...app.midiAccess.inputs.values()];
  if (!inputs.length) {
    els.midiInputSelect.append(new Option("No MIDI inputs found", ""));
    setMidiStatus("No MIDI inputs found", "warn");
    return;
  }

  for (const input of inputs) {
    input.onmidimessage = null;
    els.midiInputSelect.append(new Option(input.name || input.id, input.id));
  }

  if (!app.selectedInputId || !inputs.some((input) => input.id === app.selectedInputId)) {
    app.selectedInputId = inputs[0].id;
  }
  els.midiInputSelect.value = app.selectedInputId;
  attachSelectedMidiInput();
}
```

**Data in:** `app.midiAccess` (`MIDIAccess` or `null`), `app.selectedInputId` (string).
**Data out:** repopulated `#midiInputSelect` `<option>` list; `app.selectedInputId` possibly reassigned to the first input's id.
**Called from:** `connectMidi` (Step 2, app.js:466), the `onstatechange` hotplug hook (Step 7, app.js:465), and app bootstrap (app.js:1138). (The `<select>` change handler calls `attachSelectedMidiInput` directly, not this function — see Step 6.)

Behaviour, step by step:
- **Clear the select.** `els.midiInputSelect.innerHTML = "";` empties it before repopulating. [VERIFIED: app.js:474]
- **Guard: not connected.** If `app.midiAccess` is falsy, add a single `"Not connected"` placeholder option and return — this is the state before "Connect MIDI" has succeeded (and how bootstrap renders, Step 8). [VERIFIED: app.js:475-479]
- **Snapshot inputs.** `const inputs = [...app.midiAccess.inputs.values()];` materialises the live `Map<id, MIDIInput>` into an array. [VERIFIED: app.js:481]
- **Populate options + clear stale listeners.** For each input, null its `onmidimessage` (so a previously-selected device stops firing) and append an `<option>` whose label is `input.name || input.id` and whose value is `input.id`. [VERIFIED: app.js:488-491]
- **Default selection.** If `app.selectedInputId` is empty *or* no longer matches any present input, default to the first input's id. [VERIFIED: app.js:493-495]
- **Sync the `<select>` UI** to `app.selectedInputId`, then bind the listener. [VERIFIED: app.js:496-497]

**Calls:** `attachSelectedMidiInput()` (Step 4, app.js:497); `setMidiStatus()` only on the no-inputs branch (app.js:484).

> **🛑 FAILURE BRANCH C — No inputs found** [VERIFIED: app.js:482-486]
> ```js
>   if (!inputs.length) {
>     els.midiInputSelect.append(new Option("No MIDI inputs found", ""));
>     setMidiStatus("No MIDI inputs found", "warn");
>     return;
>   }
> ```
> Access was granted (`app.midiAccess` is set) but the `inputs` `Map` is empty — no MIDI keyboard is plugged in, or the OS exposes none. The select shows a disabled-looking `"No MIDI inputs found"` option, the status pill warns, and the function returns **before** any listener is bound. [INFERRED: plugging a device in afterward fires `onstatechange`, re-running this function — see Step 7]

---

### Step 4: Bind listener — `attachSelectedMidiInput()`
[VERIFIED: app.js:500-511]
```js
function attachSelectedMidiInput() {
  if (!app.midiAccess) {
    return;
  }

  for (const input of app.midiAccess.inputs.values()) {
    input.onmidimessage = input.id === app.selectedInputId ? handleMidiMessage : null;
  }

  const selected = app.midiAccess.inputs.get(app.selectedInputId);
  setMidiStatus(selected ? `Listening: ${selected.name || selected.id}` : "MIDI ready", selected ? "good" : "warn");
}
```

**Data in:** `app.midiAccess` (`MIDIAccess`), `app.selectedInputId` (string).
**Data out:** exactly one input has `onmidimessage = handleMidiMessage`; **all others are nulled**; status pill updated.
**Key line** [VERIFIED: app.js:506]:
```js
    input.onmidimessage = input.id === app.selectedInputId ? handleMidiMessage : null;
```
This is the binding that arms scoring: only the input whose `id` equals `app.selectedInputId` receives `handleMidiMessage`; every other input is explicitly set to `null` so it cannot fire. [INFERRED: this prevents double-counting note-ons when multiple MIDI devices are connected]

**Guard:** returns early if `app.midiAccess` is `null` (e.g. called from the `<select>` change handler before any successful connect). [VERIFIED: app.js:501-503]
**Status resolution:** looks up the selected `MIDIInput` via `inputs.get(app.selectedInputId)`; shows `"Listening: <name|id>"` (tone `good`) when found, else `"MIDI ready"` (tone `warn`). [VERIFIED: app.js:509-510]
**Calls:** `setMidiStatus()` (Step 5). Binds (does not call) `handleMidiMessage` (Step 7 / END).

---

### Step 5: Status helper — `setMidiStatus()`
[VERIFIED: app.js:513-516]
```js
function setMidiStatus(message, tone = "") {
  els.midiStatus.textContent = message;
  els.midiStatus.className = `status-pill${tone ? ` is-${tone}` : ""}`;
}
```

**Data in:** `message` (string), `tone` (`""` | `"good"` | `"warn"`).
**Data out:** the `#midiStatus` pill's text and CSS class (`status-pill is-good` / `status-pill is-warn`).
Pure DOM side-effect; called from every branch above. `els.midiStatus` is the cached `#midiStatus` reference. [VERIFIED: app.js:27]

---

### Step 6: Alternate re-entry — input `<select>` change
[VERIFIED: app.js:1084-1087]
```js
els.midiInputSelect.addEventListener("change", () => {
  app.selectedInputId = els.midiInputSelect.value;
  attachSelectedMidiInput();
});
```

**Trigger:** user picks a different device from the `#midiInputSelect` dropdown.
**Data in:** the `<select>`'s current `value` (an input id).
**Data out:** `app.selectedInputId` updated to the chosen id.
**Calls:** `attachSelectedMidiInput()` (Step 4) — re-runs the bind step **only**, moving the `handleMidiMessage` listener to the newly chosen input and nulling the rest. It does **not** re-enumerate (no `refreshMidiInputs`).

---

### Step 7: Hotplug path — `onstatechange`
[VERIFIED: app.js:465]
```js
    app.midiAccess.onstatechange = refreshMidiInputs;
```

**Trigger:** a MIDI device is connected/disconnected while access is held; the browser fires `statechange` on the `MIDIAccess` object.
**Handler:** `refreshMidiInputs` (Step 3) runs again — re-snapshots `inputs`, rebuilds the `<select>`, re-defaults `app.selectedInputId` if the previously selected device vanished, and re-binds via `attachSelectedMidiInput`. This is how plugging a keyboard in *after* a "No inputs found" result recovers automatically. [INFERRED: recovery behaviour follows from re-running the full enumeration]

---

### Step 8: Bootstrap (pre-connect render)
[VERIFIED: app.js:1138]
```js
refreshMidiInputs();
```

At top-level load, `refreshMidiInputs()` runs once **before** any connection. Because `app.midiAccess` is still `null` [VERIFIED: app.js:41], it takes the "Not connected" guard branch (Step 3, app.js:475-479) and renders a single placeholder option. No permission is requested at startup — the user must click "Connect MIDI" (Step 1) for that. [INFERRED]

---

### END: Handoff to `handleMidiMessage`
[VERIFIED: app.js:518]
```js
function handleMidiMessage(event) {
```

Once Step 4 binds `input.onmidimessage = handleMidiMessage`, a hardware key press fires this callback with a `MIDIMessageEvent`. **This is the boundary of the `midi-connection` flow.** The decoding of `event.data` bytes and the hit/miss/wrong scoring belong to the separate **`note-scoring`** flow (see `pf-docs/CODE-FLOW-RECOMMENDATIONS.md` §2) and are intentionally not detailed here.

---

## External Calls

| Call | Where | Kind | Notes |
|------|-------|------|-------|
| `navigator.requestMIDIAccess({ sysex: false })` | [VERIFIED: app.js:464] | Browser Web MIDI API (async, permission-gated) | Returns `Promise<MIDIAccess>`; `sysex:false` = no system-exclusive access |

[NOT_FOUND: no network/HTTP calls in this flow — searched `connectMidi`/`refreshMidiInputs`/`attachSelectedMidiInput` for `fetch`/`XMLHttpRequest`; none present. The only `fetch` in the app is the unrelated sample loader at app.js:1054.]

---

## Events / Callbacks Bound

| Event / Callback | Bound at | Handler | Purpose |
|------------------|----------|---------|---------|
| `#connectMidiButton` `click` | [VERIFIED: app.js:1083] | `connectMidi` | Start the flow |
| `#midiInputSelect` `change` | [VERIFIED: app.js:1084-1087] | inline → `attachSelectedMidiInput` | Switch active input |
| `MIDIAccess.onstatechange` | [VERIFIED: app.js:465] | `refreshMidiInputs` | Device hotplug re-enumeration |
| `MIDIInput.onmidimessage` (selected only) | [VERIFIED: app.js:506] | `handleMidiMessage` | Deliver note events to scoring (flow END) |

[ASSUMED: `statechange` and `midimessage` semantics follow the W3C Web MIDI API specification — these are browser-provided events, not defined in this codebase.]

---

## Known Issues / Debug Notes

1. **Silent if blocked:** Failure branches A and B (app.js:458-461, 468-470) only update the status pill — there is no console log or thrown error. A user who misses the small pill may not realise why no notes register. [VERIFIED: app.js:459, app.js:469]
2. **Default-input assumption:** When `app.selectedInputId` is unset/stale, the flow auto-selects `inputs[0]` (app.js:493-495). With multiple keyboards, the "wrong" device may be auto-listened until the user changes the dropdown (Step 6). [VERIFIED: app.js:493-495]
3. **No re-prompt:** Once `app.midiAccess` is set, this flow never calls `requestMIDIAccess` again; re-enumeration relies entirely on `onstatechange`. If the permission is later revoked at the OS/browser level, there is no in-code recovery path. [INFERRED: behaviour follows from the one-shot `requestMIDIAccess`/`onstatechange` wiring at app.js:464-466]
