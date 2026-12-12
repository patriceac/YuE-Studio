const test = require("node:test");
const assert = require("node:assert/strict");
require("../app/Windows/web/score-draft.js");

test("bar edits and undo restore the selected phrase and its playback position", () => {
 const score = (abc, starts, duration) => ({abc,bars:starts.map(start=>({start})),duration});
 const original = score("original",[0,2,3.5,5],7);
 const draft = new ScoreDraft(original);
 draft.select(1,3);
 assert.deepEqual([draft.from,draft.until],[2,5]);
 draft.position = 3.2;
 draft.apply(score("copy",[0,2,3.5,5,6.5,8],10),"duplicate");
 assert.deepEqual([draft.from,draft.until],[5,8]);
 draft.travel();
 assert.equal(draft.score, original);
 assert.deepEqual([draft.from,draft.position,draft.until],[2,3.2,5]);
 draft.travel(true);
 assert.equal(draft.abc,"copy");
 draft.travel();
 draft.apply(score("shorter",[0,2],4),"delete");
 assert.deepEqual([draft.position,draft.range,draft.future.length],[2,null,0]);
});

test("clearing the notation starts fresh and undo restores the previous passage", () => {
 const score = {abc:"original",bars:[{start:0},{start:2}],duration:4};
 const draft = new ScoreDraft(score);
 draft.select(1,2);
 draft.apply(null,"clear");
 assert.deepEqual([draft.abc,draft.range,draft.position],["",null,0]);
 draft.travel();
 assert.deepEqual([draft.score,draft.from,draft.until],[score,2,4]);
});
