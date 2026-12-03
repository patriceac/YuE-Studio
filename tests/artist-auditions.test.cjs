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
const context = vm.createContext({songs, click() {}, listen() {}, audio:{addEventListener() {}}});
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
  const el = (tag, className, textContent) => ({tag, className, textContent, children:[],
    append(...children) { this.children.push(...children); }});
  Object.assign(context, {
    $:id => id === "artistAuditions" ? holder : {open:true},
    activeStages:["queued"], unfinishedStages:[], el,
    button:(label, _, className) => el("button", className, label),
  });
  vm.runInContext('artistSelection = "lena"; renderAuditions()', context);
  const [heading, queued, ready] = holder.children;
  assert.equal(heading.textContent, "Auditions");
  assert.equal(queued.children[0].textContent, "Option B · queued");
  assert.equal(queued.children[1].children[0].textContent, "Cancel");
  const [caption, actions] = ready.children;
  assert.equal(caption.textContent, "Option A");
  assert.equal(actions.className, "artist-audition-actions");
  assert.deepEqual(actions.children.map(control => control.textContent), ["▶ Play", "Keep", "Delete"]);
});
