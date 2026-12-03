const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const context = vm.createContext({});
vm.runInContext(readFileSync(require.resolve("../app/Windows/web/rehearsal.js"), "utf8"), context);
const {parseRehearsalSheet} = context;

test("only sung lines and structure reach Lyrics; quoted directions stay in Style", () => {
  const sheet = "# Song\r\n## Premier refrain\r\n> JUN entre sur « Ce soir ».\r\nCe soir.\r\n## Danse · 8 mesures\r\n> Guitare seule.\r\n## Outro\r\n천천히 가자.";
  const {lyrics, directions} = parseRehearsalSheet(sheet);
  assert.equal(lyrics, "[Chorus]\nCe soir.\n[Interlude]\n[Outro]\n천천히 가자.");
  assert.match(directions, /JUN entre sur « Ce soir »/);
});

const cast = ["LÉNA", "JUN", "SEN", "Li Jin"].map(name=>({name,kind:"artist"}));

test("the pasted French song keeps the arrangement, singer and cues out of sung words", () => {
  const sheet = "## Paroles et arrangement\n### Les paroles\n#### JUN\nJe chante.\\\nEncore.\n" +
    "#### Refrain · LÉNA\nCe soir.\n*Huit mesures de danse.*\n### L’arrangement\n#### Le refrain\n" +
    "JUN et SEN entrent sur « Ce soir ». La guitare s’ouvre.";
  const result = parseRehearsalSheet(sheet,cast);
  assert.equal(result.lyrics, "[Verse]\nJe chante.\nEncore.\n[Chorus]\nCe soir.\n[Interlude]");
  assert.deepEqual(Array.from(result.cast), ["JUN","LÉNA","SEN"]);
  const join = result.cues.find(c=>c.action==="join");
  assert.deepEqual(Array.from(join.artists),["JUN","SEN"]);
  assert.equal(join.at,"Ce soir");
  assert.match(result.directions,/Huit mesures de danse/);
  assert.match(result.directions,/La guitare s’ouvre/);
});

test("ordinary lyrics retain ad-libs and plain structure; inline cues have a word anchor", () => {
  const plain = "[Verse 1]\r\nSing (oh yeah)\r\n";
  assert.equal(parseRehearsalSheet(plain,cast).lyrics,plain);
  const parsed = parseRehearsalSheet("[Verse 1 - Li Jin]\nWalk [JUN joins] me home (oh yeah)",cast);
  assert.equal(parsed.lyrics,"[Verse]\nWalk me home (oh yeah)");
  assert.deepEqual(Array.from(parsed.cast),["Li Jin","JUN"]);
  assert.equal(parsed.cues.at(-1).at,"me home");
});
