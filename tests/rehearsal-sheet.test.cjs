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

test("an explicit new artist reaches casting even before they have a saved profile", () => {
  const parsed = parseRehearsalSheet("#### MONA\nSing this.\nArtist: Zoé\nWith me.",cast);
  assert.deepEqual(Array.from(parsed.cast),["MONA","Zoé"]);
  assert.deepEqual(Array.from(parsed.cues,c=>c.at),["Sing this.","With me."]);
});

test("Reuse applies a moved entry to saved recordings and regenerates when the music changes", () => {
  const original="LÉNA: Find my way\n> JUN joins on « my ».\nTogether.";
  const revised=original.replace("« my »","« way »");
  const guidance=parseRehearsalSheet(revised,cast);
  const take={quality:"full",request:{authored_lyrics:original,sheet_style:"Pop",seed:3}};
  const req={authored_lyrics:revised,lyrics:guidance.lyrics,guidance,sheet_style:"Pop",seed:3,
             quality:"full",batch:1,abc:"",abc_open:false};
  assert.equal(context.isCueRevision(req,take,cast),true);
  assert.equal(context.isCueRevision({...req,sheet_style:"Rock"},take,cast),false);
  assert.equal(context.isCueRevision({...req,lyrics:"New verse"},take,cast),false);
});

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
  const aside=parseRehearsalSheet("(Li Jin, softly)\nSing (oh yeah)",cast);
  assert.equal(aside.lyrics,"Sing (oh yeah)");
  assert.ok(aside.cues[0].soft);
});

test("arrangement prose distinguishes both refrains, the pickup, and the quoted downbeat", () => {
  const sections = "#### Refrain · LÉNA\nWalk me home.\nOn rentrera à pied.\n" +
    "#### Dernier refrain · LÉNA\nWalk me home.\nOn rentrera à pied.\n";
  const note = "JUN et SEN entrent sur « les yeux fermés ». C’est la première fois qu’on entend les quatre voix ensemble. " +
    "Elles portent toute la phrase « Ce soir ». Sur la réponse des trois, « On rentrera à » part en levée et « pied » tombe sur le premier temps.";
  const coda = "« Walk me home » veut dire « Raccompagne-moi ». Au premier refrain, LÉNA le demande à mi-voix. " +
    "Au dernier, elle tient « home » pendant que les trois autres entrent.";
  const sheet = sections + "### L’arrangement\n#### Le refrain\n" + note + "\n#### Le chemin du retour\n" + coda;
  const result = parseRehearsalSheet(sheet.replace("#### Refrain · LÉNA","#### Refrain · LÉNA avec KAY"), [...cast,{name:"KAY",kind:"artist"}]);
  const find = (action, at) => result.cues.find(c=>c.action===action && c.at===at);
  assert.ok(find("ensemble","les yeux fermés"));
  assert.ok(find("ensemble","Ce soir").wholePhrase);
  assert.ok(find("pickup","On rentrera à"));
  assert.ok(find("direction","pied"));
  assert.equal(find("soft","Walk me home").occurrence.index,0);
  const last = find("join","home");
  assert.equal(last.occurrence.index,1);
  assert.deepEqual(Array.from(last.artists).sort(), ["JUN","KAY","SEN"]);
});
