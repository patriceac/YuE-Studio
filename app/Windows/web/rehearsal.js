"use strict";

function parseRehearsalSheet(text) {
  const lyrics = [], directions = [];
  let section = "";
  const forms = [
    [/pré.?refrain|avant le refrain|pre.?chorus/i, "Pre-Chorus"],
    [/refrain|chorus/i, "Chorus"], [/couplet|verse/i, "Verse"],
    [/pont|bridge/i, "Bridge"], [/danse|interlude/i, "Interlude"],
    [/outro|chemin du retour/i, "Outro"], [/intro/i, "Intro"]
  ];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#{1,6}\s/.test(line)) {
      section = line.replace(/^#+\s+/, "");
      if (!line.startsWith("# ")) {
        const tag = forms.find(([pattern]) => pattern.test(section));
        lyrics.push(tag ? "[" + tag[1] + "]" : "[Verse]");
        directions.push(section);
      }
    } else if (line.startsWith(">")) {
      directions.push(line.slice(1).trim());
    } else {
      lyrics.push(line);
    }
  }
  return {lyrics: lyrics.join("\n").trim(), directions: directions.join("\n")};
}
