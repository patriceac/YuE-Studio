const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

class FakeParam {
  constructor(value = 0) { this.value = value; this.events = []; }
  setValueAtTime(value, time) { this.events.push(["set", value, time]); this.value = value; }
  linearRampToValueAtTime(value, time) { this.events.push(["linear", value, time]); this.value = value; }
  exponentialRampToValueAtTime(value, time) { this.events.push(["exponential", value, time]); this.value = value; }
  setTargetAtTime(value, time, constant) { this.events.push(["target", value, time, constant]); this.value = value; }
  cancelScheduledValues(time) { this.events.push(["cancel", time]); }
}

class FakeNode {
  constructor() { this.connections = []; this.disconnected = false; }
  connect(node) { this.connections.push(node); return node; }
  disconnect() { this.disconnected = true; }
}

class FakeOscillator extends FakeNode {
  constructor() {
    super();
    this.frequency = new FakeParam();
    this.type = "sine";
    this.starts = [];
    this.stops = [];
    this.ended = false;
    this.onended = null;
  }
  start(time) { this.starts.push(time); }
  stop(time) { this.stops.push(time); }
  finish() {
    if (this.ended) return;
    this.ended = true;
    this.onended?.();
  }
}

class FakeAudioContext {
  constructor() {
    this.currentTime = 0;
    this.state = "suspended";
    this.destination = new FakeNode();
    this.sources = [];
    this.closed = false;
  }
  createGain() { const node = new FakeNode(); node.gain = new FakeParam(); return node; }
  createBiquadFilter() {
    const node = new FakeNode();
    node.frequency = new FakeParam();
    node.Q = new FakeParam();
    return node;
  }
  createDynamicsCompressor() {
    const node = new FakeNode();
    for (const name of ["threshold", "knee", "ratio", "attack", "release"]) node[name] = new FakeParam();
    return node;
  }
  createOscillator() { const node = new FakeOscillator(); this.sources.push(node); return node; }
  async resume() { this.state = "running"; }
  async close() { this.state = "closed"; this.closed = true; }
}

function makePreviewContext() {
  const intervals = new Map();
  const audio = new FakeAudioContext();
  class SharedAudioContext extends FakeAudioContext {
    constructor() { super(); Object.assign(this, audio); }
  }
  const context = vm.createContext({
    AudioContext: SharedAudioContext,
    setInterval(callback) { const id = intervals.size + 1; intervals.set(id, callback); return id; },
    clearInterval(id) { intervals.delete(id); },
  });
  vm.runInContext(readFileSync(require.resolve("../app/Windows/web/score-preview.js"), "utf8"), context);
  return {ScorePreview: context.ScorePreview, intervals, audio};
}

test("clips notes to the selection, mutes live, and pauses without leaving voices", async () => {
  const {ScorePreview, intervals, audio} = makePreviewContext();
  const reportedTimes = [];
  const preview = new ScorePreview(time => reportedTimes.push(time));
  const score = {
    duration: 2,
    tracks: {
      Ins: [{start: 0, duration: 0.5, midi: 60}, {start: 0.9, duration: 0.4, midi: 64}],
      Vocal: [{start: 0.3, duration: 0.3, midi: 72}],
    },
  };
  preview.mute("Vocal", true);
  await preview.play(score, 0.25, 1, false);

  assert.equal(preview.playing, true);
  assert.equal(preview.buses.Vocal.gain.value, 0);
  assert.equal(audio.sources[0].starts[0], 0);
  assert.equal(audio.sources[0].stops[0], 0.25);

  preview.mute("Vocal", false);
  assert.equal(preview.buses.Vocal.gain.events.at(-1)[1], 1);
  preview.context.currentTime = 0.5;
  [...intervals.values()][0]();
  assert.equal(audio.sources[2].starts[0], 0.65);
  assert.equal(audio.sources[2].stops[0], 0.75);
  assert.deepEqual(reportedTimes, [0.25, 0.75]);
  assert.equal(preview.pause(), 0.75);
  assert.equal(preview.playing, false);
  assert.equal(intervals.size, 0);

  for (const source of audio.sources) source.finish();
  assert.equal(preview.voices.size, 0);
  preview.stop();
  assert.equal(preview.time, 0);
  const disposedContext = preview.context;
  await preview.dispose();
  assert.equal(disposedContext.closed, true);
});

test("pausing while the audio device wakes prevents a late start", async () => {
  const {ScorePreview, intervals} = makePreviewContext();
  const preview = new ScorePreview(), context = preview._audio();
  let wake;
  context.state = "suspended";
  context.resume = () => new Promise(resolve => {wake = resolve});
  const start = preview.play({duration:3, tracks:{Ins:[]}});
  assert.equal(preview.playing, true);
  preview.pause();
  wake();
  await start;
  assert.equal(preview.playing, false);
  assert.equal(intervals.size, 0);
  await preview.dispose();
});

test("loops clipped notes on the selected range and ends naturally", async () => {
  const {ScorePreview, intervals} = makePreviewContext();
  const preview = new ScorePreview();
  await preview.play({duration: 3, tracks: {Ins: [{start: 1, duration: 2, midi: 60}]}}, 1.5, 2, true);
  const audio = preview.context;
  assert.equal(audio.sources[0].stops[0], 0.5);
  audio.currentTime = 0.4;
  [...intervals.values()][0]();
  assert.equal(audio.sources[1].starts[0], 0.5);
  assert.equal(audio.sources[1].stops[0], 1);
  preview.stop();

  await preview.play({duration:3, tracks:{Ins:[]}}, 1.5, 2, true, 1.75);
  assert.equal(preview.time, 1.75);
  audio.currentTime += 0.375;
  assert.equal(preview.time, 1.625);
  preview.stop();

  let ended = 0;
  const endingPreview = new ScorePreview(undefined, () => ended++);
  await endingPreview.play({duration: 0.4, tracks: {Ins: []}}, 0, 0.4, false);
  endingPreview.context.currentTime = 0.4;
  [...intervals.values()][0]();
  assert.equal(endingPreview.playing, false);
  assert.equal(endingPreview.time, 0.4);
  assert.equal(ended, 1);
  await endingPreview.dispose();
  await preview.dispose();
});
