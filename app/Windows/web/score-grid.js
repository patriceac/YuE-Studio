"use strict";

globalThis.ScoreGrid = class ScoreGrid {
  constructor(container, {select = () => {}, seek = () => {}, mute = () => {}, note = () => {}, chord = () => {}} = {}) {
    this.container = container;
    this.actions = {select, seek, mute, note, chord};
    this.range = null;
    this.seconds = 0;
    this.playing = false;
    this.midis = new Map();
    this.gesture = null;
    container.innerHTML = `<div class="sg-frame">
      <div class="sg-labels">
        <div></div><div></div><div class="sg-chord-label">Chord</div>
        <div class="sg-lane-label" data-track="Vocal"><svg class="sg-track-icon sg-melody-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/></svg><strong>Melody</strong><button class="sg-mute" type="button" data-track="Vocal" aria-label="Mute melody"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 7v6h4l5 4V3L6 7H2z"/><path class="sg-wave" d="M14 7a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/><path class="sg-x" d="m14 7 4 6m0-6-4 6"/></svg></button></div>
        <div class="sg-lane-label" data-track="Ins"><svg class="sg-track-icon sg-backing-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M5 5v8m4-8v8m4-8v8m4-8v8m4-8v8M2 13h20"/><path d="M6 14v4m4-4v4m4-4v4m4-4v4"/></svg><strong>Backing</strong><button class="sg-mute" type="button" data-track="Ins" aria-label="Mute backing"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 7v6h4l5 4V3L6 7H2z"/><path class="sg-wave" d="M14 7a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10"/><path class="sg-x" d="m14 7 4 6m0-6-4 6"/></svg></button></div>
      </div>
      <div class="sg-chart" role="grid" aria-label="Score timeline">
        <div class="sg-sheet"><div class="sg-bar-row" role="row"></div><div class="sg-section-row" role="row"></div><div class="sg-chord-row" role="row"></div>
          <div class="sg-lane" data-track="Vocal" aria-label="Melody notes"></div><div class="sg-lane" data-track="Ins" aria-label="Backing notes"></div>
          <div class="sg-playhead" aria-hidden="true"></div>
        </div>
      </div>
    </div>`;
    this.frame = container.querySelector(".sg-frame");
    this.chart = container.querySelector(".sg-chart");
    this.sheet = container.querySelector(".sg-sheet");
    this.barRow = container.querySelector(".sg-bar-row");
    this.sectionRow = container.querySelector(".sg-section-row");
    this.chordRow = container.querySelector(".sg-chord-row");
    container.addEventListener("pointerdown", event => this._down(event));
    container.addEventListener("pointermove", event => this._move(event));
    container.addEventListener("pointerup", event => this._up(event));
    container.addEventListener("pointercancel", () => this._cancel());
    container.addEventListener("click", event => this._click(event));
    container.addEventListener("keydown", event => this._key(event));
    this.playhead = container.querySelector(".sg-playhead");
  }

  render(score, range, muted = {}) {
    const focused = document.activeElement?.closest?.(".sg-note");
    const focus = focused && this.container.contains(focused)
      ? {track: focused.dataset.track, index: focused.dataset.index} : null;
    this.score = score;
    this.bars = score.bars || [];
    this.duration = score.duration || this.bars.reduce((sum, bar) => sum + bar.duration, 0) || 1;
    this.muted = muted || {};
    this.midis.clear();
    this.range = range;
    this._columns();
    this._barNumbers();
    this._sections();
    this._chords();
    this._lanes();
    for (const button of this.container.querySelectorAll(".sg-mute")) {
      const muted = Boolean(this.muted[button.dataset.track]);
      button.setAttribute("aria-pressed", String(muted));
      button.setAttribute("aria-label", `${muted ? "Unmute" : "Mute"} ${button.dataset.track === "Vocal" ? "melody" : "backing"}`);
      button.classList.toggle("is-muted", muted);
    }
    this._applyRange(range);
    this._positionPlayhead();
    if (focus) this.container.querySelector(`.sg-note[data-track="${focus.track}"][data-index="${focus.index}"]`)?.focus({preventScroll: true});
  }

  time(seconds, playing) {
    this.seconds = Math.max(0, Math.min(this.duration || 0, seconds || 0));
    this.playing = Boolean(playing);
    this.playhead?.classList.toggle("is-playing", this.playing);
    this._positionPlayhead();
  }

  highlight(range) { this.range = range; this._applyRange(range); }

  _columns() {
    const columns = this.bars.map(bar => `${Math.max(0.001, bar.duration)}fr`).join(" ") || "1fr";
    this.sheet.style.minWidth = `calc(${this.bars.length * 80} * var(--su))`;
    for (const row of [this.barRow, this.sectionRow, this.chordRow]) row.style.gridTemplateColumns = columns;
  }

  _barNumbers() {
    this.barRow.replaceChildren(...this.bars.map((bar, index) => {
      const cell = document.createElement("button");
      cell.className = "sg-bar-number"; cell.type = "button"; cell.textContent = String(index + 1);
      cell.dataset.bar = index; cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-label", `Select bar ${index + 1}`);
      return cell;
    }));
  }

  _sections() {
    const groups = [];
    for (let i = 0; i < this.bars.length; i++) {
      const name = this.bars[i].section || "";
      const last = groups.at(-1);
      if (last && last.name === name) last.end++;
      else groups.push({name, start: i, end: i + 1});
    }
    this.sectionRow.replaceChildren(...groups.map(group => {
      const section = document.createElement("button");
      section.className = "sg-section"; section.type = "button";
      section.style.gridColumn = `${group.start + 1} / span ${group.end - group.start}`;
      section.dataset.start = group.start; section.dataset.end = group.end;
      section.textContent = group.name ? group.name[0].toUpperCase() + group.name.slice(1) : "";
      if (group.name) section.setAttribute("aria-label", `Select ${section.textContent}, bars ${group.start + 1} to ${group.end}`);
      return section;
    }));
  }

  _chords() {
    const at = new Map((this.score.chords || []).map(chord => [chord.start, chord.name]));
    this.chordRow.replaceChildren(...this.bars.map((bar, index) => {
      const cell = document.createElement("div");
      cell.className = "sg-chord-cell"; cell.dataset.bar = index;
      const input = document.createElement("input");
      input.className = "sg-chord"; input.type = "text"; input.value = at.get(bar.start) || "";
      input.setAttribute("aria-label", `Chord for bar ${index + 1}`);
      let original = input.value, committed = false;
      const commit = () => {
        if (committed) return;
        committed = true;
        if (input.value.trim() !== original) this.actions.chord(index, input.value.trim());
      };
      input.addEventListener("focus", () => { original = input.value; committed = false; });
      input.addEventListener("blur", commit);
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") { event.preventDefault(); commit(); input.blur(); }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); input.value = original; committed = true; input.blur(); }
      });
      cell.append(input);
      return cell;
    }));
  }

  _lanes() {
    const meter = Math.max(1, Math.min(32, Math.floor(Number(String(this.score.meter || "4/4").split("/")[0]) || 4)));
    for (const track of ["Vocal", "Ins"]) {
      const lane = this.container.querySelector(`.sg-lane[data-track="${track}"]`);
      lane.replaceChildren();
      const notes = this.score.tracks[track] || [];
      const pitches = notes.map(note => note.midi);
      const low = pitches.length ? Math.max(0, Math.min(...pitches) - 4) : 48;
      const high = pitches.length ? Math.min(127, Math.max(low + 16, Math.max(...pitches) + 4)) : 72;
      lane.dataset.low = low; lane.dataset.high = high;
      const selection = document.createElement("span");
      selection.className = "sg-lane-selection"; lane.append(selection);
      for (let i = 0; i < this.bars.length; i++) {
        const bar = this.bars[i];
        for (let beat = 0; beat < meter; beat++) {
          if (i === 0 && beat === 0) continue;
          const line = document.createElement("i");
          line.className = beat === 0 ? "sg-bar-line" : "sg-beat-line";
          line.style.left = `${100 * (bar.start + bar.duration * beat / meter) / this.duration}%`;
          lane.append(line);
        }
      }
      notes.forEach((note, index) => {
        const block = document.createElement("button");
        block.className = `sg-note sg-note-${track.toLowerCase()}`; block.type = "button";
        block.dataset.track = track; block.dataset.index = index; block.dataset.midi = note.midi;
        block.setAttribute("role", "gridcell"); block.setAttribute("aria-label", `${track} note ${index + 1}, MIDI ${note.midi}`);
        block.style.left = `${100 * note.start / this.duration}%`;
        block.style.width = `calc(${100 * note.duration / this.duration}% - 1.5 * var(--su))`;
        lane.append(block);
        this._placeNote(block, track, index, this.midis.get(`${track}:${index}`) ?? note.midi);
      });
    }
  }

  _placeNote(block, track, index, midi) {
    const lane = block.parentElement, low = Number(lane.dataset.low), high = Number(lane.dataset.high);
    const position = Math.max(0, Math.min(100, 100 * (midi - low) / (high - low)));
    block.style.bottom = `calc(${position}% - calc(4 * var(--su)))`;
    block.dataset.midi = midi;
    block.setAttribute("aria-label", `${track} note ${index + 1}, MIDI ${midi}`);
  }

  _applyRange(range) {
    const active = range && range.start < range.end ? range : null;
    for (const section of this.sectionRow?.children || []) {
      section.classList.toggle("is-selected", Boolean(active && active.start < Number(section.dataset.end) && active.end > Number(section.dataset.start)));
    }
    for (const cell of this.chordRow?.children || []) {
      const index = Number(cell.dataset.bar);
      cell.classList.toggle("is-selected", Boolean(active && index >= active.start && index < active.end));
    }
    for (const lane of this.container.querySelectorAll(".sg-lane")) {
      const overlay = lane.querySelector(".sg-lane-selection");
      if (!active || !this.bars?.[active.start]) { overlay.hidden = true; continue; }
      const start = this.bars[active.start].start;
      const end = active.end >= this.bars.length ? this.duration : this.bars[active.end].start;
      overlay.hidden = false;
      overlay.style.left = `${100 * start / this.duration}%`;
      overlay.style.width = `${100 * (end - start) / this.duration}%`;
    }
  }

  _positionPlayhead() {
    if (!this.playhead) return;
    const ratio = Math.max(0, Math.min(1, (this.seconds || 0) / (this.duration || 1)));
    this.playhead.style.left = `${100 * ratio}%`;
    if (this.sheet.clientWidth > this.chart.clientWidth) {
      const x = ratio * this.sheet.clientWidth, margin = this.chart.clientWidth * 0.12;
      const max = this.sheet.clientWidth - this.chart.clientWidth;
      if (x < this.chart.scrollLeft || x > this.chart.scrollLeft + this.chart.clientWidth) this.chart.scrollLeft = Math.max(0, Math.min(max, x - this.chart.clientWidth * 0.2));
      else if (this.playing && x > this.chart.scrollLeft + this.chart.clientWidth - margin) this.chart.scrollLeft = Math.min(max, x - this.chart.clientWidth * 0.8);
      else if (this.playing && x < this.chart.scrollLeft + margin) this.chart.scrollLeft = Math.max(0, x - this.chart.clientWidth * 0.2);
    }
  }
  _timeAt(x) { const rect = this.sheet.getBoundingClientRect(); return Math.max(0, Math.min(this.duration, (x - rect.left) / rect.width * this.duration)); }
  _barAt(x) {
    const time = this._timeAt(x);
    return Math.max(0, this.bars.findIndex((bar, i) => time < bar.start + bar.duration || i === this.bars.length - 1));
  }

  _down(event) {
    if (event.button !== 0) return;
    const note = event.target.closest(".sg-note");
    if (note) {
      const lane = note.parentElement, track = note.dataset.track, index = Number(note.dataset.index);
      const midi = Number(this.midis.get(`${track}:${index}`) ?? note.dataset.midi);
      this.gesture = {type: "note", note, track, index, midi, startY: event.clientY,
        low: Number(lane.dataset.low), high: Number(lane.dataset.high), height: lane.getBoundingClientRect().height};
      note.focus({preventScroll: true});
    } else if (event.target.closest(".sg-bar-number")) {
      const start = Number(event.target.closest(".sg-bar-number").dataset.bar);
      this.gesture = {type: "select", start};
      this._dragRange(start, start);
    } else if (event.target.closest(".sg-lane")) {
      this.gesture = {type: "seek"};
      this.playhead.style.left = `${100 * this._timeAt(event.clientX) / this.duration}%`;
    }
    if (this.gesture) { event.preventDefault(); try { this.frame.setPointerCapture(event.pointerId); } catch (_) {} }
  }

  _move(event) {
    const g = this.gesture;
    if (!g) return;
    if (g.type === "select") this._dragRange(g.start, this._barAt(event.clientX));
    if (g.type === "note") {
      const step = g.height / (g.high - g.low), delta = Math.round((g.startY - event.clientY) / step);
      const midi = Math.max(g.low, Math.min(g.high, g.midi + delta));
      this.midis.set(`${g.track}:${g.index}`, midi);
      this._placeNote(g.note, g.track, g.index, midi);
    }
    if (g.type === "seek") this.playhead.style.left = `${100 * this._timeAt(event.clientX) / this.duration}%`;
  }

  _up(event) {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    if (g.type === "select") {
      this.range = this.dragRange;
      this.actions.select(this.dragRange.start, this.dragRange.end);
    }
    if (g.type === "note") {
      const midi = this.midis.get(`${g.track}:${g.index}`) ?? g.midi;
      if (midi !== g.midi) this.actions.note(g.track, g.index, midi);
    }
    if (g.type === "seek") this.actions.seek(this._timeAt(event.clientX));
  }

  _cancel() {
    const g = this.gesture;
    if (g?.type === "note") {
      this.midis.delete(`${g.track}:${g.index}`);
      this._placeNote(g.note, g.track, g.index, g.midi);
    }
    this.gesture = null; this._applyRange(this.range); this._positionPlayhead();
  }
  _dragRange(a, b) { this.dragRange = {start: Math.min(a, b), end: Math.max(a, b) + 1}; this._applyRange(this.dragRange); }

  _click(event) {
    const mute = event.target.closest(".sg-mute");
    if (mute) { this.actions.mute(mute.dataset.track); return; }
    const section = event.target.closest(".sg-section");
    if (section) {
      this.range = {start: Number(section.dataset.start), end: Number(section.dataset.end)};
      this._applyRange(this.range); this.actions.select(this.range.start, this.range.end); return;
    }
    const bar = event.target.closest(".sg-bar-number");
    if (bar && event.detail === 0) {
      const index = Number(bar.dataset.bar);
      this.range = {start: index, end: index + 1};
      this._applyRange(this.range); this.actions.select(index, index + 1);
    }
  }

  _key(event) {
    const note = event.target.closest(".sg-note");
    if (!note || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const track = note.dataset.track, index = Number(note.dataset.index), key = `${track}:${index}`;
    const midi = Number(this.midis.get(key) ?? note.dataset.midi) + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 12 : 1);
    const next = Math.max(0, Math.min(127, midi));
    this.midis.set(key, next); this._placeNote(note, track, index, next); this.actions.note(track, index, next);
  }
};
