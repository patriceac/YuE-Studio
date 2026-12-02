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
