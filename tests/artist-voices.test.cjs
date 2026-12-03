const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const el = (tag, className, textContent) => ({tag, className, textContent, children:[],
  append(...children) { this.children.push(...children); }});
const button = (label, onclick, className) => Object.assign(el("button", className, label), {onclick});
const context = vm.createContext({el, button, click() {}, listen() {}, audio:{addEventListener() {}}});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../app/Windows/web/artists.js"),"utf8"), context);

test("saved voices have individual rows and mark the active version", () => {
  const calls = [];
  context.send = (command, {action, artist, version}) => calls.push({command, action, artist, version});
  context.entry = {id:"lena", activeVoice:"v2", voices:[
    {id:"v1", label:"Mezzo féminine 1", engine:"seed-vc-singing-v1"},
    {id:"v2", label:"Mezzo féminine 2", engine:"seed-vc-singing-v1"},
    {id:"old", label:"Deleted", deleted:true},
  ]};
  const list = vm.runInContext("savedVoiceList(entry)", context);
  const [heading, first, second] = list.children;
  assert.equal(list.children.length, 3);
  assert.equal(heading.textContent, "Voices");
  assert.equal(first.className, second.className);
  assert.equal(first.children[0].textContent, "Mezzo féminine 1");
  assert.deepEqual(first.children[1].children.map(control => control.textContent), ["▶ Play", "Use", "Delete"]);
  const active = second.children[1].children[1];
  assert.equal(active.textContent, "Active");
  assert.equal(active.disabled, true);
  first.children[1].children[1].onclick();
  assert.deepEqual(calls, [{command:"artist_command", action:"studio_set_active_voice", artist:"lena", version:"v1"}]);
});
