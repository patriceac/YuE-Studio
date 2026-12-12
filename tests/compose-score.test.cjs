const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({});
const script = require.resolve("../app/Windows/web/compose-score.js");
vm.runInContext(readFileSync(script, "utf8"), context);
const {restoreScoreMode, scoreModeAfterStyleEdit, scoreRequestFields} = context;
const abc = "X:1\nQ:1/4=70\nK:C\nC D E F|";

test("older drafts keep their supplied score or voice arrangement", () => {
  assert.equal(restoreScoreMode(undefined, abc, ""), "current");
  assert.equal(restoreScoreMode(undefined, "", "saved take"), "current");
  assert.equal(restoreScoreMode(undefined, " ", ""), "new");
  assert.equal(restoreScoreMode("new", abc, "saved take"), "new");
});

test("changing style omits the retained score and its opening flag on submission", () => {
  const mode = scoreModeAfterStyleEdit("current", "Piano", "Driving pop");
  assert.equal(mode, "new");
  assert.deepEqual({...scoreRequestFields(mode, abc, true)}, {abc: "", abc_open: false});
  assert.equal(scoreModeAfterStyleEdit("current", "Piano", "Piano "), "current");
  assert.deepEqual({...scoreRequestFields("current", abc, true)}, {abc, abc_open: true});
  assert.deepEqual({...scoreRequestFields("current", "", true)}, {abc: "", abc_open: false});
  assert.deepEqual({...scoreRequestFields("direct", abc, true)}, {abc: "", abc_open: false});
});

test("reuse restores the saved cap and avoids shortening older recordings", () => {
  const options = [30, 60, 120, 180, 240, 300, 360];
  assert.equal(context.takeLength({request:{max_tokens:1500}, seconds:48}, 120, options), 60);
  assert.equal(context.takeLength({request:{}, seconds:334.88}, 120, options), 360);
  assert.equal(context.takeWarning({abc:false, semantic:false}), "");
  assert.match(context.takeWarning({abc:true, semantic:true}), /Score and audio/);
});
