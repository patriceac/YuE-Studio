const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const running = {path:"queued.flac", stage:"queued", artist_audition:{artist:"lena", label:"Option B"}};
const completed = {path:"completed.flac", stage:"ready", quality:"full", url:"completed.flac",
  request:{artist_audition:{artist:"lena", label:"Option A"}}};
const other = {path:"other.flac", stage:"ready", request:{artist_audition:{artist:"kay", label:"Option A"}}};
const song = {path:"song.flac", stage:"ready", request:{lyrics:"A song."}};
const songs = new Map([running, completed, other, song].map(take => [take.path, take]));
const el = (tag, className, textContent) => ({tag, className, textContent, children:[],
  append(...children) { this.children.push(...children); }});
const button = (label, onclick, className) => Object.assign(el("button", className, label), {onclick});
const context = vm.createContext({songs, el, button, click() {}, listen() {}, audio:{addEventListener() {}}});
vm.runInContext(fs.readFileSync(path.join(__dirname, "../app/Windows/web/artists.js"),"utf8"), context);

test("the song queue excludes active auditions and auditions found on disk", () => {
  const takes = vm.runInContext("songTakes()", context);
  assert.deepEqual(Array.from(takes, take => take.path), ["song.flac"]);
});

test("an artist's card receives only their own active and completed auditions", () => {
  const auditions = vm.runInContext('artistAuditions("lena")', context);
  assert.deepEqual(Array.from(auditions, take => take.path), ["queued.flac", "completed.flac"]);
});

test("audition rows have a shared heading and compact grouped controls", () => {
  const holder = {dataset:{}, replaceChildren(...children) { this.children = children; }};
  Object.assign(context, {
    $:id => id === "artistAuditions" ? holder : {open:true},
    activeStages:["queued"], unfinishedStages:[],
  });
  vm.runInContext('artistSelection = "lena"; renderAuditions()', context);
  const [heading, queued, ready] = holder.children;
  assert.equal(heading.textContent, "Auditions");
  assert.equal(queued.children[0].textContent, "Option B · queued");
  assert.equal(queued.children[1].children[0].textContent, "Cancel");
  const [caption, actions] = ready.children;
  assert.equal(caption.textContent, "Option A");
  assert.equal(actions.className, "artist-voice-actions");
  assert.deepEqual(actions.children.map(control => control.textContent), ["▶ Play", "Keep", "Delete"]);
});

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
