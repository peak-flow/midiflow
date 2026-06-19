"use strict";

const NOTE_MIN = 21;
const NOTE_MAX = 108;
const NOTE_COUNT = NOTE_MAX - NOTE_MIN + 1;
const TRACK_COLORS = ["#2a9d8f", "#e9c46a", "#f78c6b", "#b8f2e6", "#ef476f", "#a78bfa"];

// Spicy "ember" theme tokens used by the canvas renderer.
const NOTE_GRADIENT_TOP = "#ffd166";
const NOTE_GRADIENT_BOTTOM = "#ff2200";
const HIT_LINE_COLOR = "#ff6a00";
const FLASH_LEAD_SECONDS = 0.4; // how early the Flash Pop cue begins before a note lands
const BOKEH = Array.from({ length: 26 }, (_, i) => ({
  x: ((i * 53) % 100) / 100,
  y: (((i * 37) + 11) % 100) / 100,
  r: 0.03 + ((i * 7) % 9) / 100,
  alpha: 0.06 + ((i * 13) % 12) / 100,
  color: ["#5a1a04", "#ff6a00", "#ff9e2c", "#ffd166"][i % 4]
}));

const els = {
  fileInput: document.getElementById("fileInput"),
  sampleButton: document.getElementById("sampleButton"),
  demoButton: document.getElementById("demoButton"),
  connectMidiButton: document.getElementById("connectMidiButton"),
  midiInputSelect: document.getElementById("midiInputSelect"),
  playButton: document.getElementById("playButton"),
  stopButton: document.getElementById("stopButton"),
  resetButton: document.getElementById("resetButton"),
  modeSelect: document.getElementById("modeSelect"),
  speedInput: document.getElementById("speedInput"),
  speedOutput: document.getElementById("speedOutput"),
  windowInput: document.getElementById("windowInput"),
  windowOutput: document.getElementById("windowOutput"),
  loopStartInput: document.getElementById("loopStartInput"),
  loopEndInput: document.getElementById("loopEndInput"),
  guideAudioInput: document.getElementById("guideAudioInput"),
  trackList: document.getElementById("trackList"),
  canvas: document.getElementById("rollCanvas"),
  midiStatus: document.getElementById("midiStatus"),
  songStatus: document.getElementById("songStatus"),
  clockLabel: document.getElementById("clockLabel"),
  nextLabel: document.getElementById("nextLabel"),
  hitCount: document.getElementById("hitCount"),
  missCount: document.getElementById("missCount"),
  wrongCount: document.getElementById("wrongCount"),
  songMeta: document.getElementById("songMeta"),
  eventLog: document.getElementById("eventLog")
};

const ctx = els.canvas.getContext("2d");

const app = {
  midiAccess: null,
  selectedInputId: "",
  song: null,
  selectedTracks: new Set(),
  practiceNotes: [],
  groups: [],
  waitGroupIndex: 0,
  currentTime: 0,
  isPlaying: false,
  lastFrameMs: performance.now(),
  speed: 0.7,
  timingWindowMs: 120,
  loopStart: 0,
  loopEnd: 0,
  activeInputNotes: new Set(),
  scheduledGuideIds: new Set(),
  audioContext: null,
  stats: {
    hits: 0,
    misses: 0,
    wrong: 0
  }
};

class MidiReader {
  constructor(buffer) {
    this.view = new DataView(buffer);
    this.pos = 0;
  }

  get remaining() {
    return this.view.byteLength - this.pos;
  }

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

  readBytes(length) {
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.pos, length);
    this.pos += length;
    return bytes;
  }

  readString(length) {
    return String.fromCharCode(...this.readBytes(length));
  }

  readVarLen() {
    let value = 0;
    let byte = 0;
    do {
      byte = this.readU8();
      value = (value << 7) | (byte & 0x7f);
    } while (byte & 0x80);
    return value;
  }
}

function parseMidi(buffer, fileName = "Untitled MIDI") {
  const reader = new MidiReader(buffer);
  if (reader.readString(4) !== "MThd") {
    throw new Error("This does not look like a standard MIDI file.");
  }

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

  const ticksPerQuarter = division;
  const tempoEvents = [{ tick: 0, microsecondsPerQuarter: 500000 }];
  const timeSignatures = [];
  const tracks = [];

  for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
    const chunkId = reader.readString(4);
    const chunkLength = reader.readU32();
    const trackEnd = reader.pos + chunkLength;
    if (chunkId !== "MTrk") {
      reader.pos = trackEnd;
      continue;
    }

    const track = {
      index: trackIndex,
      name: `Track ${trackIndex + 1}`,
      notes: [],
      events: 0
    };

    const activeNotes = new Map();
    let absoluteTick = 0;
    let runningStatus = null;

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

      if (status === 0xf0 || status === 0xf7) {
        reader.pos += reader.readVarLen();
        continue;
      }

      const eventType = status & 0xf0;
      const channel = status & 0x0f;
      const data1 = reader.readU8();
      const needsSecondByte = eventType !== 0xc0 && eventType !== 0xd0;
      const data2 = needsSecondByte ? reader.readU8() : 0;
      track.events += 1;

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
    }

    reader.pos = trackEnd;
    tracks.push(track);
  }

  const tempoMap = buildTempoMap(tempoEvents, ticksPerQuarter);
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

function bytesToText(bytes) {
  try {
    return new TextDecoder("utf-8").decode(bytes).replace(/\0/g, "").trim();
  } catch {
    return String.fromCharCode(...bytes).replace(/\0/g, "").trim();
  }
}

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

function ticksToSecondsDelta(ticks, microsecondsPerQuarter, ticksPerQuarter) {
  return (ticks / ticksPerQuarter) * (microsecondsPerQuarter / 1000000);
}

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

function loadSong(song) {
  app.song = song;
  app.selectedTracks = new Set(song.tracks.filter((track) => track.notes.length).map((track) => track.index));
  app.currentTime = 0;
  app.loopStart = 0;
  app.loopEnd = Math.min(song.duration || 30, 30);
  if (app.loopEnd <= 0) {
    app.loopEnd = song.duration;
  }
  els.loopStartInput.value = app.loopStart.toFixed(1);
  els.loopEndInput.value = app.loopEnd.toFixed(1);
  updateSongStatus();
  renderTrackList();
  rebuildPracticeNotes();
  resetScore();
  logEvent(`Loaded ${song.fileName}`, "hit");
}

function renderTrackList() {
  els.trackList.innerHTML = "";
  if (!app.song) {
    els.trackList.textContent = "No tracks yet.";
    return;
  }

  for (const track of app.song.tracks) {
    const row = document.createElement("label");
    row.className = "track-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = app.selectedTracks.has(track.index);
    checkbox.disabled = track.notes.length === 0;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        app.selectedTracks.add(track.index);
      } else {
        app.selectedTracks.delete(track.index);
      }
      rebuildPracticeNotes();
    });

    const name = document.createElement("span");
    name.textContent = track.name;

    const count = document.createElement("small");
    count.textContent = `${track.notes.length} notes`;

    row.append(checkbox, name, count);
    els.trackList.append(row);
  }
}

function rebuildPracticeNotes() {
  app.practiceNotes = [];
  app.groups = [];
  app.waitGroupIndex = 0;
  app.scheduledGuideIds.clear();

  if (!app.song) {
    updateStats();
    return;
  }

  for (const track of app.song.tracks) {
    if (!app.selectedTracks.has(track.index)) {
      continue;
    }
    for (const note of track.notes) {
      note.hit = false;
      note.missed = false;
      app.practiceNotes.push(note);
    }
  }

  app.practiceNotes.sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
  app.groups = buildChordGroups(app.practiceNotes);
  setWaitGroupForTime(app.currentTime);
  updateSongStatus();
  updateNextLabel();
  updateStats();
}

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

function updateSongStatus() {
  if (!app.song) {
    els.songStatus.textContent = "No song loaded";
    els.songStatus.className = "status-pill";
    els.songMeta.innerHTML = "<span>Load a MIDI file or the demo scale.</span>";
    return;
  }

  const selectedCount = app.practiceNotes.length;
  els.songStatus.textContent = `${selectedCount} practice notes`;
  els.songStatus.className = selectedCount ? "status-pill is-good" : "status-pill is-warn";

  const bpm = Math.round(60000000 / app.song.tempoMap[0].microsecondsPerQuarter);
  els.songMeta.innerHTML = "";
  const lines = [
    app.song.fileName,
    `Format ${app.song.format}, ${app.song.tracks.length} tracks`,
    `${app.song.noteCount} total notes, ${formatTime(app.song.duration)} long`,
    `${app.song.timeSignature.numerator}/${app.song.timeSignature.denominator}, starts near ${bpm} bpm`
  ];
  for (const line of lines) {
    const span = document.createElement("span");
    span.textContent = line;
    els.songMeta.append(span);
  }
}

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

function setMidiStatus(message, tone = "") {
  els.midiStatus.textContent = message;
  els.midiStatus.className = `status-pill${tone ? ` is-${tone}` : ""}`;
}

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

function scorePlayedNote(pitch, velocity) {
  if (!app.song || !app.practiceNotes.length) {
    logEvent(`Input ${noteName(pitch)} velocity ${velocity}`, "");
    return;
  }

  if (els.modeSelect.value === "wait") {
    scoreWaitMode(pitch);
    return;
  }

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

  if (match) {
    match.hit = true;
    app.stats.hits += 1;
    const offsetMs = Math.round((now - match.startSec) * 1000);
    const offsetText = offsetMs === 0 ? "on time" : `${Math.abs(offsetMs)} ms ${offsetMs > 0 ? "late" : "early"}`;
    logEvent(`Hit ${noteName(pitch)} ${offsetText}`, "hit");
    pulseGuide(pitch, 0.08, 0.04);
  } else {
    app.stats.wrong += 1;
    logEvent(`Wrong ${noteName(pitch)}`, "wrong");
  }
  updateStats();
  updateNextLabel();
}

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

function setWaitGroupForTime(time) {
  app.waitGroupIndex = nextGroupIndex(app.groups.findIndex((group) => group.time >= time && group.time >= app.loopStart));
}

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

function play() {
  if (!app.song || !app.practiceNotes.length) {
    logEvent("Load a MIDI file first.", "wrong");
    return;
  }

  ensureAudioContext();
  app.isPlaying = true;
  app.lastFrameMs = performance.now();
  if (app.currentTime < app.loopStart || app.currentTime >= app.loopEnd) {
    app.currentTime = app.loopStart;
  }
  els.playButton.textContent = "Playing";
}

function stop() {
  app.isPlaying = false;
  els.playButton.textContent = "Play";
}

function resetScore() {
  app.stats = { hits: 0, misses: 0, wrong: 0 };
  app.scheduledGuideIds.clear();
  for (const note of app.practiceNotes) {
    note.hit = false;
    note.missed = false;
  }
  for (const group of app.groups) {
    group.hitPitches.clear();
  }
  setWaitGroupForTime(app.currentTime);
  updateStats();
  updateNextLabel();
  logEvent("Score reset", "");
}

function updateStats() {
  els.hitCount.textContent = app.stats.hits;
  els.missCount.textContent = app.stats.misses;
  els.wrongCount.textContent = app.stats.wrong;
}

function updateNextLabel() {
  if (!app.practiceNotes.length) {
    els.nextLabel.textContent = "Next: --";
    return;
  }

  if (els.modeSelect.value === "wait") {
    const group = app.groups[app.waitGroupIndex];
    els.nextLabel.textContent = group ? `Next: ${formatPitches([...group.pitches])}` : "Next: --";
    return;
  }

  const next = app.practiceNotes.find((note) => !note.hit && !note.missed && note.startSec >= app.currentTime - 0.02);
  els.nextLabel.textContent = next ? `Next: ${noteName(next.pitch)} at ${formatTime(next.startSec)}` : "Next: --";
}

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

function ensureAudioContext() {
  if (!app.audioContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      app.audioContext = new AudioContextClass();
    }
  }

  if (app.audioContext && app.audioContext.state === "suspended") {
    app.audioContext.resume();
  }
}

function pulseGuide(pitch, duration, gainValue) {
  if (!els.guideAudioInput.checked) {
    return;
  }
  ensureAudioContext();
  if (!app.audioContext) {
    return;
  }

  const now = app.audioContext.currentTime;
  const oscillator = app.audioContext.createOscillator();
  const gain = app.audioContext.createGain();
  oscillator.type = "triangle";
  oscillator.frequency.value = midiToFrequency(pitch);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainValue), now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.05, duration));
  oscillator.connect(gain).connect(app.audioContext.destination);
  oscillator.start(now);
  oscillator.stop(now + Math.max(0.06, duration + 0.02));
}

function midiToFrequency(pitch) {
  return 440 * 2 ** ((pitch - 69) / 12);
}

function animationLoop(frameMs) {
  const deltaMs = Math.min(100, frameMs - app.lastFrameMs);
  app.lastFrameMs = frameMs;
  updateTransport(deltaMs);
  draw();
  requestAnimationFrame(animationLoop);
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

function hexToRgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function mixHex(from, to, amount) {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const mixed = a.map((value, index) => Math.round(value + (b[index] - value) * amount));
  return `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`;
}

function drawBackground(width, height, keyboardHeight) {
  ctx.fillStyle = "#120603";
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const field = height - keyboardHeight;
  for (const dot of BOKEH) {
    const cx = dot.x * width;
    const cy = dot.y * field;
    const r = dot.r * width;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    glow.addColorStop(0, hexToRgba(dot.color, dot.alpha));
    glow.addColorStop(1, hexToRgba(dot.color, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  ctx.restore();
}

function draw() {
  resizeCanvasForDisplay();
  const width = els.canvas.width;
  const height = els.canvas.height;
  const keyboardHeight = 54;
  const hitLineY = Math.round(height - keyboardHeight - 34);
  const pixelsPerSecond = Math.max(85, height * 0.18);

  ctx.clearRect(0, 0, width, height);
  drawBackground(width, height, keyboardHeight);

  drawGrid(width, height, keyboardHeight, hitLineY, pixelsPerSecond);
  drawNotes(width, hitLineY, pixelsPerSecond);
  drawHitLine(width, hitLineY);
  drawKeyboard(width, height, keyboardHeight);
  drawOverlay(width, height);
  updateClock();
}

function drawGrid(width, height, keyboardHeight, hitLineY, pixelsPerSecond) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.045)";
  ctx.lineWidth = 1;

  for (let pitch = NOTE_MIN; pitch <= NOTE_MAX; pitch += 1) {
    if (isBlackKey(pitch)) {
      const x = pitchToX(pitch, width);
      const laneWidth = width / NOTE_COUNT;
      ctx.fillStyle = "rgba(255,255,255,0.025)";
      ctx.fillRect(x, 0, laneWidth, height - keyboardHeight);
    }
  }

  const secondsStart = Math.floor(app.currentTime - hitLineY / pixelsPerSecond);
  const secondsEnd = Math.ceil(app.currentTime + (height - hitLineY) / pixelsPerSecond);
  for (let second = secondsStart; second <= secondsEnd; second += 1) {
    const y = hitLineY - (second - app.currentTime) * pixelsPerSecond;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawNotes(width, hitLineY, pixelsPerSecond) {
  if (!app.practiceNotes.length) {
    return;
  }

  const laneWidth = Math.max(4, width / NOTE_COUNT);
  const noteWidth = Math.max(3, laneWidth - 2);
  const visibleTop = -40;
  const visibleBottom = els.canvas.height + 40;

  for (const note of app.practiceNotes) {
    const bottom = hitLineY - (note.startSec - app.currentTime) * pixelsPerSecond;
    const top = hitLineY - (note.endSec - app.currentTime) * pixelsPerSecond;
    if (bottom < visibleTop || top > visibleBottom) {
      continue;
    }

    const x = pitchToX(note.pitch, width) + 1;
    const y = Math.min(top, bottom);
    const h = Math.max(5, Math.abs(bottom - top));
    const radius = noteWidth / 2; // capsule / pill ends

    // Already-judged notes keep their plain hit/miss colour so feedback stays obvious.
    if (note.hit || note.missed) {
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = note.hit ? "#7bd88f" : "#ef476f";
      roundRect(ctx, x, y, noteWidth, h, radius);
      ctx.fill();
      ctx.globalAlpha = 1;
      continue;
    }

    // Focus mode: notes far from the line recede so the imminent one stands out
    // (kept readable with a high floor — upcoming notes still need to be legible).
    const distance = Math.abs(bottom - hitLineY);
    const proximity = 1 - Math.min(1, distance / (pixelsPerSecond * 2.6));
    const focusAlpha = 0.5 + 0.5 * proximity;

    // Heat-up: cool gold up top, warming toward molten red as the note nears the line.
    const heat = Math.max(0, 1 - distance / (pixelsPerSecond * 1.5));
    const topColor = mixHex(NOTE_GRADIENT_TOP, NOTE_GRADIENT_BOTTOM, heat * 0.6);
    const bottomColor = mixHex(NOTE_GRADIENT_TOP, NOTE_GRADIENT_BOTTOM, Math.min(1, 0.4 + heat * 0.6));

    ctx.save();
    ctx.globalAlpha = 0.95 * focusAlpha;
    ctx.shadowColor = bottomColor;
    ctx.shadowBlur = 18;
    const body = ctx.createLinearGradient(x, y, x, y + h);
    body.addColorStop(0, topColor);
    body.addColorStop(1, bottomColor);
    ctx.fillStyle = body;
    roundRect(ctx, x, y, noteWidth, h, radius);
    ctx.fill();

    // Glossy highlight stripe down the left edge (kept narrow/soft so thin notes
    // don't wash out to pink).
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.22 * focusAlpha;
    const gloss = ctx.createLinearGradient(x, y, x + noteWidth, y);
    gloss.addColorStop(0, "rgba(255, 255, 255, 0.6)");
    gloss.addColorStop(0.5, "rgba(255, 255, 255, 0.04)");
    gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = gloss;
    roundRect(ctx, x + 1, y + 1, noteWidth * 0.38, Math.max(1, h - 2), radius);
    ctx.fill();
    ctx.restore();

    // Flash Pop: flare overbright and pop the scale as the note crosses the line.
    const timeToHit = note.startSec - app.currentTime;
    if (timeToHit < FLASH_LEAD_SECONDS && timeToHit > -0.18) {
      const flash = 1 - Math.min(1, Math.abs(timeToHit) / FLASH_LEAD_SECONDS);
      const grow = flash * noteWidth * 0.25;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.shadowColor = "#ffffff";
      ctx.shadowBlur = flash * 24;
      ctx.globalAlpha = 0.85 * flash;
      ctx.fillStyle = "#ffffff";
      roundRect(ctx, x - grow, y - grow, noteWidth + grow * 2, h + grow * 2, radius + grow);
      ctx.fill();
      ctx.restore();
    }
  }
}

function drawHitLine(width, hitLineY) {
  ctx.save();
  ctx.shadowColor = HIT_LINE_COLOR;
  ctx.shadowBlur = 25;
  ctx.strokeStyle = HIT_LINE_COLOR;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, hitLineY);
  ctx.lineTo(width, hitLineY);
  ctx.stroke();
  ctx.restore();

  const band = ctx.createLinearGradient(0, hitLineY - 10, 0, hitLineY + 10);
  band.addColorStop(0, "rgba(255, 106, 0, 0)");
  band.addColorStop(0.5, "rgba(255, 106, 0, 0.22)");
  band.addColorStop(1, "rgba(255, 106, 0, 0)");
  ctx.fillStyle = band;
  ctx.fillRect(0, hitLineY - 10, width, 20);
}

function drawKeyboard(width, height, keyboardHeight) {
  const top = height - keyboardHeight;
  const laneWidth = width / NOTE_COUNT;
  ctx.save();
  ctx.fillStyle = "#f3f0e8";
  ctx.fillRect(0, top, width, keyboardHeight);

  for (let pitch = NOTE_MIN; pitch <= NOTE_MAX; pitch += 1) {
    const x = pitchToX(pitch, width);
    const active = app.activeInputNotes.has(pitch);

    if (active && !isBlackKey(pitch)) {
      ctx.save();
      ctx.shadowColor = "#ff9e2c";
      ctx.shadowBlur = 16;
      ctx.fillStyle = "rgba(255, 158, 44, 0.55)";
      ctx.fillRect(x, top, laneWidth, keyboardHeight);
      ctx.restore();
    }

    if (isBlackKey(pitch)) {
      ctx.fillStyle = active ? "#ff9e2c" : "#14171d";
      ctx.fillRect(x, top, laneWidth * 0.88, keyboardHeight * 0.62);
    } else {
      ctx.strokeStyle = "rgba(0, 0, 0, 0.24)";
      ctx.strokeRect(x, top, laneWidth, keyboardHeight);
    }
  }
  ctx.restore();
}

function drawOverlay(width, height) {
  if (app.song && app.practiceNotes.length) {
    return;
  }

  ctx.save();
  ctx.fillStyle = "rgba(243,240,232,0.88)";
  ctx.font = "18px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.fillText("Load a MIDI file, connect a keyboard, and start practicing.", width / 2, height / 2);
  ctx.fillStyle = "rgba(167,173,186,0.9)";
  ctx.font = "13px ui-monospace, monospace";
  ctx.fillText("Chrome or Edge on localhost is the least annoying Web MIDI path.", width / 2, height / 2 + 28);
  ctx.restore();
}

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

function pitchToX(pitch, width) {
  return ((pitch - NOTE_MIN) / NOTE_COUNT) * width;
}

function isBlackKey(pitch) {
  return [1, 3, 6, 8, 10].includes(pitch % 12);
}

function roundRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function updateClock() {
  els.clockLabel.textContent = formatTime(app.currentTime);
  if (performance.now() % 250 < 16) {
    updateNextLabel();
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) {
    return "0.0s";
  }
  return `${seconds.toFixed(1)}s`;
}

function noteName(pitch) {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const octave = Math.floor(pitch / 12) - 1;
  return `${names[pitch % 12]}${octave}`;
}

function formatPitches(pitches) {
  return pitches
    .slice()
    .sort((a, b) => a - b)
    .map(noteName)
    .join(" ");
}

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

function clampLoopValues() {
  const duration = app.song ? app.song.duration : 0;
  const start = Math.max(0, Number.parseFloat(els.loopStartInput.value) || 0);
  const end = Math.max(start + 0.1, Number.parseFloat(els.loopEndInput.value) || duration || start + 30);
  app.loopStart = Math.min(start, Math.max(0, duration - 0.1));
  app.loopEnd = Math.min(end, duration || end);
  els.loopStartInput.value = app.loopStart.toFixed(1);
  els.loopEndInput.value = app.loopEnd.toFixed(1);
  if (app.currentTime < app.loopStart || app.currentTime > app.loopEnd) {
    app.currentTime = app.loopStart;
  }
  setWaitGroupForTime(app.currentTime);
}

function createDemoSong() {
  const track = {
    index: 0,
    name: "C major hands demo",
    events: 0,
    notes: []
  };

  const right = [60, 62, 64, 65, 67, 69, 71, 72];
  const left = [48, 52, 55, 52, 48, 52, 55, 52];
  let id = 0;
  for (let step = 0; step < right.length; step += 1) {
    const start = step * 0.7;
    for (const pitch of [left[step], right[step]]) {
      track.notes.push({
        id: `demo:${id++}`,
        trackIndex: 0,
        pitch,
        channel: 0,
        velocity: 90,
        startTick: 0,
        endTick: 0,
        startSec: start,
        endSec: start + 0.45,
        durationSec: 0.45,
        hit: false,
        missed: false
      });
    }
  }

  return {
    fileName: "Demo scale",
    format: 1,
    ticksPerQuarter: 480,
    tracks: [track],
    tempoMap: [{ tick: 0, seconds: 0, microsecondsPerQuarter: 500000 }],
    duration: 6.2,
    noteCount: track.notes.length,
    timeSignature: { numerator: 4, denominator: 4 }
  };
}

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

els.sampleButton.addEventListener("click", loadBundledSample);
els.demoButton.addEventListener("click", () => loadSong(createDemoSong()));
els.connectMidiButton.addEventListener("click", connectMidi);
els.midiInputSelect.addEventListener("change", () => {
  app.selectedInputId = els.midiInputSelect.value;
  attachSelectedMidiInput();
});
els.playButton.addEventListener("click", () => {
  if (app.isPlaying) {
    stop();
  } else {
    play();
  }
});
els.stopButton.addEventListener("click", stop);
els.resetButton.addEventListener("click", resetScore);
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
els.speedInput.addEventListener("input", () => {
  app.speed = Number(els.speedInput.value) / 100;
  els.speedOutput.textContent = `${els.speedInput.value}%`;
});
els.windowInput.addEventListener("input", () => {
  app.timingWindowMs = Number(els.windowInput.value);
  els.windowOutput.textContent = `${app.timingWindowMs} ms`;
});
els.loopStartInput.addEventListener("change", clampLoopValues);
els.loopEndInput.addEventListener("change", clampLoopValues);

window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
    return;
  }

  if (event.code === "Space") {
    event.preventDefault();
    app.isPlaying ? stop() : play();
  } else if (event.key === "ArrowLeft") {
    app.currentTime = Math.max(app.loopStart, app.currentTime - 2);
    app.scheduledGuideIds.clear();
    setWaitGroupForTime(app.currentTime);
  } else if (event.key === "ArrowRight") {
    app.currentTime = Math.min(app.loopEnd, app.currentTime + 2);
    app.scheduledGuideIds.clear();
    setWaitGroupForTime(app.currentTime);
  }
});

refreshMidiInputs();
requestAnimationFrame(animationLoop);
