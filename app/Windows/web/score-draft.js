"use strict";

// Only validated versions enter history. A preview never changes Compose.
globalThis.ScoreDraft = class ScoreDraft {
 constructor(score = null) {
  this.score = score;
  this.range = null;
  this.position = 0;
  this.past = [];
  this.future = [];
 }

 get abc() { return this.score?.abc || ""; }
 at(i) { return this.score?.bars[i]?.start ?? this.score?.duration ?? 0; }
 get from() { return this.range ? this.at(this.range.start) : 0; }
 get until() { return this.range ? this.at(this.range.end) : this.score?.duration || 0; }

 select(start, end) {
  const count = this.score?.bars.length || 0;
  this.range = start >= 0 && start < end && end <= count ? {start,end} : null;
  this.position = this.from;
 }

 snapshot() {
  const {score,range,position} = this;
  return {score,range,position};
 }

 apply(score, action) {
  if ((score?.abc || "") === this.abc) return;
  this.past.push(this.snapshot());
  if (this.past.length > 32) this.past.shift();
  this.future.length = 0;
  const previous = this.range;
  this.score = score;
  if (!score) this.select();
  else if (action === "duplicate" && previous) this.select(previous.end, 2*previous.end - previous.start);
  else if (action === "delete" && previous) {
   this.select();
   this.position = this.at(Math.min(previous.start, score.bars.length - 1));
  } else if (["meter","import","notation","sketch"].includes(action)) this.select();
  else this.select(previous?.start, previous?.end);
 }

 travel(redo = false) {
  const [from,to] = redo ? [this.future,this.past] : [this.past,this.future];
  if (!from.length) return;
  to.push(this.snapshot());
  Object.assign(this,from.pop());
 }
};
