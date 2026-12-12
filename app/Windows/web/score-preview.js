"use strict";

globalThis.ScorePreview = class ScorePreview {
  constructor(onTime, onEnded) {
    this.onTime = onTime || (() => {}); this.onEnded = onEnded || (() => {});
    this.context = null; this.buses = null; this.timer = null; this.playback = null;
    this.muted = {Vocal: false, Ins: false};
    this.voices = new Set();
    this.position = 0; this.generation = 0; this.disposed = false;
  }

  get playing() { return Boolean(this.playback || this.starting); }
  get time() { return this.playback ? this._at(this.context.currentTime) : this.position; }

  async play(score, from = 0, until = score.duration, loop = false, position = from) {
    if (this.disposed) throw new Error("ScorePreview is disposed");
    const generation = ++this.generation, duration = score.duration;
    this._halt(0.008);
    from = Math.max(0, Math.min(duration, from)); until = Math.max(from, Math.min(duration, until));
    this.position = position >= from && position < until ? position : from;
    if (until <= from) { this.position = until; return; }

    const notes = [];
    for (const track of ["Ins", "Vocal"]) {
      for (const note of score.tracks[track] || []) {
        const start = Math.max(from, note.start), end = Math.min(until, note.start + note.duration);
        if (end > start) notes.push({track, start: start - from, end: end - from, midi: note.midi});
      }
    }
    notes.sort((a, b) => a.start - b.start || a.end - b.end);

    const context = this._audio();
    if (context.state === "suspended") {
      this.starting = true;
      try { await context.resume(); }
      finally { if (generation === this.generation) this.starting = false; }
    }
    if (generation !== this.generation || this.disposed) return;
    this.playback = {from, until, length: until - from, notes, loop: Boolean(loop),
      started: context.currentTime - (this.position - from), cycle: 0, index: 0};
    this._tick();
    this.timer = globalThis.setInterval(() => this._tick(), 25);
  }

  pause() {
    if (!this.playback) { this.starting = false; ++this.generation; return this.position; }
    this.position = this._at(this.context.currentTime);
    ++this.generation;
    this._halt(0.008);
    return this.position;
  }

  stop() { ++this.generation; this._halt(0.008); this.position = 0; }

  mute(track, muted) {
    if (!Object.prototype.hasOwnProperty.call(this.muted, track)) return;
    this.muted[track] = Boolean(muted);
    const param = this.buses?.[track].gain;
    if (!param) return;
    const now = this.context.currentTime;
    param.cancelScheduledValues(now);
    param.setTargetAtTime(this.muted[track] ? 0 : 1, now, 0.008);
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    ++this.generation;
    this._halt(0);
    const context = this.context;
    this.context = null;
    this.buses = null;
    if (context) try { await context.close(); } catch (_) {}
  }

  _audio() {
    if (this.context) return this.context;
    const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContext) throw new Error("Web Audio is unavailable");
    const c = this.context = new AudioContext();
    const compressor = c.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.ratio.value = 12;
    const master = c.createGain();
    master.gain.value = 0.72;
    compressor.connect(master);
    master.connect(c.destination);
    this.buses = {};
    for (const track of ["Ins", "Vocal"]) {
      const bus = c.createGain();
      bus.gain.value = this.muted[track] ? 0 : 1;
      bus.connect(compressor);
      this.buses[track] = bus;
    }
    return c;
  }

  _at(now) {
    const p = this.playback, elapsed = Math.max(0, now - p.started);
    return p.loop ? p.from + elapsed % p.length : Math.min(p.until, p.from + elapsed);
  }

  _tick() {
    const p = this.playback;
    if (!p) return;
    const now = this.context.currentTime, elapsed = now - p.started;
    if (!p.loop && elapsed >= p.length) {
      this.position = p.until;
      this._halt(0.008);
      try { this.onEnded(); } catch (_) {}
      return;
    }
    this._schedule(now + 0.18);
    try { this.onTime(this._at(now)); } catch (_) {}
  }

  _schedule(horizon) {
    const p = this.playback, now = this.context.currentTime;
    for (let guard = 0; guard < 4096; guard++) {
      const cycleStart = p.started + p.cycle * p.length, note = p.notes[p.index];
      if (!p.loop && p.cycle) return;
      if (note) {
        const start = cycleStart + note.start;
        if (start > horizon) return;
        p.index++;
        const end = cycleStart + note.end, actual = Math.max(start, now);
        if (end > actual) this._note(note, actual, end);
      } else {
        if (!p.loop || cycleStart + p.length > horizon) return;
        p.cycle++;
        p.index = 0;
      }
    }
  }

  _note(note, start, end) {
    const c = this.context, ins = note.track === "Ins";
    const profile = ins
      ? {peak: 0.105, sustain: 0.0001, attack: 0.012, decay: 0.11, release: 0.16, cutoff: 4200}
      : {peak: 0.072, sustain: 0.05, attack: 0.038, decay: 0.12, release: 0.13, cutoff: 3000};
    const duration = end - start, attack = Math.min(profile.attack, duration * 0.32);
    const releaseAt = end - Math.min(profile.release, duration * 0.48);
    const decayAt = Math.min(releaseAt, start + attack + profile.decay);
    const frequency = 440 * 2 ** ((note.midi - 69) / 12);
    const oscillator = c.createOscillator(), filter = c.createBiquadFilter();
    oscillator.type = ins ? "triangle" : "sine";
    oscillator.frequency.value = frequency;
    filter.type = "lowpass";
    filter.frequency.value = profile.cutoff;
    filter.Q.value = 0.55;
    const envelope = c.createGain(), gain = envelope.gain;
    gain.setValueAtTime(0.0001, start);
    gain.linearRampToValueAtTime(profile.peak, start + attack);
    if (decayAt > start + attack) gain.exponentialRampToValueAtTime(profile.sustain, decayAt);
    gain.setValueAtTime(profile.sustain, releaseAt);
    gain.exponentialRampToValueAtTime(0.0001, end);
    filter.connect(envelope);
    envelope.connect(this.buses[note.track]);
    oscillator.connect(filter);
    const voice = {source: oscillator, nodes: [filter, envelope], stopped: false};
    oscillator.onended = () => this._disconnect(voice);
    this.voices.add(voice);
    oscillator.start(start);
    oscillator.stop(end);
  }

  _halt(fade) {
    this.starting = false;
    if (this.timer !== null) globalThis.clearInterval(this.timer);
    this.timer = null;
    this.playback = null;
    for (const voice of [...this.voices]) this._stop(voice, fade);
  }

  _stop(voice, fade) {
    if (voice.stopped) return;
    voice.stopped = true;
    const now = this.context?.currentTime || 0, at = now + fade;
    if (fade) {
      const gain = voice.nodes[1].gain;
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(0, now, Math.min(0.006, fade / 2));
    }
    try { voice.source.stop(at); } catch (_) {}
    if (!fade) this._disconnect(voice);
  }

  _disconnect(voice) {
    if (!this.voices.delete(voice)) return;
    for (const node of [voice.source, ...voice.nodes]) try { node.disconnect(); } catch (_) {}
  }
};
