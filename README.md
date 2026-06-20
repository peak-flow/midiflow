# MIDIFlow

A dependency-free, local MIDI practice app. It loads a `.mid` file, draws a piano-roll view, listens to a MIDI keyboard through Web MIDI, and scores notes against the current playhead.

![MIDIFlow loaded with the bundled Bach sample](docs/midiflow-screenshot.jpg)

## Run

```sh
python3 -m http.server 5173
```

Then open:

```text
http://localhost:5173
```

Use Chrome or Edge for Web MIDI support. Safari is still a tiny haunted filing cabinet here.

## Current Features

- Load a local `.mid`, the bundled Bach sample, or the built-in synthetic demo.
- Select which MIDI tracks to practice.
- Connect a MIDI keyboard input.
- Practice in time with hit, miss, and wrong-note counters.
- Use wait mode to advance only after the correct note or chord is played.
- Loop a section by seconds.
- Slow down playback.
- Optional simple guide audio.

## Notes

This is intentionally local-only. No accounts, no uploads, no subscription-shaped nonsense.

## Bundled Sample

The sample MIDI is `samples/bach-wtc1-prelude1.mid`: J. S. Bach, *Das Wohltemperierte Clavier I, Praeludium I*, BWV 846.

Source: Mutopia Project. The Mutopia piece page lists this edition as Public Domain.
