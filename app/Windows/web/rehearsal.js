"use strict";

const songForms = [
  [/\b(?:pre[- ]?chorus|avant le refrain)|pré[- ]?refrain/i, "Pre-Chorus"],
  [/\b(?:chorus|refrain)\b/i, "Chorus"], [/\b(?:verse|couplet)\b/i, "Verse"],
  [/\b(?:bridge|pont)\b/i, "Bridge"], [/\b(?:interlude|danse|dance break)\b/i, "Interlude"],
  [/\b(?:outro|chemin du retour|sur le chemin)\b/i, "Outro"], [/\bintro\b/i, "Intro"]
];
const lyricInstruction = /^(?:whisper(?:ed|ing)?|spoken(?:[- ]word)?|softly|quietly|instrumental|solo|à mi-voix|murmur[ée]e?|parlé[- ]chanté|en harmonie)(?:\s|$)/i;
const formOf = text => songForms.find(([pattern]) => pattern.test(text))?.[1];
const foldCue = text => text.normalize("NFC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function namedArtists(text, catalog) {
  const words = " " + foldCue(text) + " ";
  return catalog.filter(a => words.includes(" " + foldCue(a.name) + " "));
}

function parseRehearsalSheet(text, catalog = []) {
  const words = [], items = [], sectionStarts = [];
  let section = "", arrangement = false, annotated = false;
  function direction(value, type = "direction") {
    if (value) items.push({text:value, type, section, offset:words.length, arrangement});
    annotated = true;
  }
  function heading(value, markdownLevel = 0) {
    const label = foldCue(value);
    if (/^(?:paroles et arrangement|lyrics and arrangement|les paroles|paroles|lyrics)$/.test(label)) {
      arrangement = false; annotated = true; return;
    }
    if (/^(?:l arrangement|arrangement|the arrangement)$/.test(label)) {
      arrangement = true; annotated = true; return;
    }
    const form = formOf(value);
    if (arrangement) { section = value; return; }
    if (markdownLevel === 1 && !form && !namedArtists(value,catalog).length) { annotated = true; return; }
    if (form || (!section && markdownLevel)) {
      section = value;
      words.push("[" + (form || "Verse") + "]");
      sectionStarts.push({form:form || "Verse", label:section, offset:words.length});
    }
    const artistHeading = markdownLevel >= 2 && !form && /^[\p{Lu}][\p{Lu}\d .’'-]*$/u.test(value);
    direction(value, artistHeading ? "artist" : "heading");
  }
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/\\$/, "").trimEnd();
    const md = /^(#{1,6})\s+(.+)$/.exec(line);
    if (md) { heading(md[2], md[1].length); continue; }
    if (!line) { words.push(""); continue; }
    if (arrangement || line.startsWith(">")) { direction(line.replace(/^>\s*/, "")); continue; }
    const emphasis = /^([*_])(.+)\1$/.exec(line);
    if (emphasis) {
      if (formOf(emphasis[2])==="Interlude") { section="Interlude"; words.push("[Interlude]"); }
      direction(emphasis[2]); continue;
    }
    if (catalog.some(a=>a.name.toLocaleLowerCase()===line.toLocaleLowerCase())) {
      direction(line,"heading"); continue;
    }
    const metadata = /^(artist(?:s)?|artiste(?:s)?|vocals?|instructions?|direction(?:s)?)\s*[:：]\s*(.+)$/i.exec(line);
    if (metadata) { direction(metadata[2], /^(?:artist|vocal)/i.test(metadata[1])?"artist":"direction"); continue; }
    const speaker = /^([^[\]():：]{1,100})[:：]\s*(.*)$/.exec(line);
    if (speaker && (namedArtists(speaker[1],catalog).length || /^[\p{Lu}][\p{Lu}\d .’'-]*$/u.test(speaker[1]))) {
      direction(speaker[1], "artist"); line = speaker[2];
    }
    // Brackets carry production notes. Parenthesised backing lyrics remain singable.
    line = line.replace(/\[([^\]\n]+)\]|\(([^()\n]+)\)/g, (original, bracket, paren, index) => {
      if (paren && !lyricInstruction.test(paren)) {
        const [who,how=""] = paren.split(/\s*[,·:–—]\s*/,2);
        if (!catalog.some(a=>foldCue(a.name)===foldCue(who)) || (how && !lyricInstruction.test(how))) return original;
      }
      const label = (bracket ?? paren).trim();
      if (!label) return original;
      if (bracket && /^\s*$/.test(line.slice(0,index)) && formOf(label)) {
        const plain = /^\s*(?:verse|chorus|pre[- ]?chorus|bridge|interlude|outro|intro)(?:\s+\d+)?\s*$/i.test(label);
        if (plain) {
          section=label; words.push(original);
          sectionStarts.push({form:formOf(label),label,offset:words.length});
        }
        else heading(label);
      } else {
        direction(label, "inline");
        const following = line.slice(index + original.length).split(/[[\]()]/)[0].trim();
        if (following) items[items.length-1].inlineAt = following;
      }
      return "";
    }).trim();
    if (line) words.push(line.replace(/ {2,}/g," "));
  }
  const lyrics = annotated ? words.join("\n").trim() : text;
  const cues = [], performers = new Set(), directionText = [];
  const firstWordLine = index => words.slice(index).find(line => line && !line.startsWith("["));
  function add(item, sentence, at, names, action, soft, low) {
    const cue={section:item.section, instruction:sentence, at:at || "",artists:names, action, soft, low};
    const phrase=foldCue(cue.at);
    if (phrase) {
      const hits=words.flatMap((line,i)=>!line.startsWith("[") && (" "+foldCue(line)+" ").includes(" "+phrase+" ") ? [i] : []);
      if (hits.length>1) {
        const formSections=sectionStarts.filter(s=>s.form===formOf(item.section));
        const last=/dernier|final|last/i.test(item.section);
        const scope=item.arrangement ? (last?formSections.at(-1):formSections[0]) :
          sectionStarts.filter(s=>s.offset<=item.offset).at(-1);
        if (scope) {
          const end=sectionStarts.find(s=>s.offset>scope.offset)?.offset??words.length;
          const matches=hits.filter(i=>i>=scope.offset && i<end);
          if (matches.length===1) cue.occurrence={index:hits.indexOf(matches[0]),count:hits.length};
        }
      }
    }
    cues.push(cue);
    return cue;
  }
  for (const item of items) {
    const next = item.inlineAt || (!item.arrangement && firstWordLine(item.offset)) || "";
    const scope = [item.section, next && "“" + next + "”"].filter(Boolean).join(" / ");
    directionText.push((scope ? scope + " — " : "") + item.text);
    const sentences = item.text.match(/(?:«[^»]*»|“[^”]*”|"[^"]*"|[^.!?])+[.!?]*/g) || [item.text];
    let lyricReference="", lastSinger=[], lastEntrance="", ensemble=false;
    for (const sentence of sentences.map(s=>s.trim()).filter(Boolean)) {
      const unquoted = sentence.replace(/«[^»]*»|“[^”]*”|"[^"]*"/g," ");
      const target = /\b(?:au premier refrain|first chorus)\b/i.test(unquoted) ? {...item,section:"Premier refrain"} :
        /\b(?:au dernier\b|final chorus|last chorus)/i.test(unquoted) ? {...item,section:"Dernier refrain"} : item;
      const references = namedArtists(unquoted, catalog);
      const names = [...new Set(references.flatMap(a=>a.kind==="group"
        ? (a.members||[]).map(id=>catalog.find(m=>m.id===id)?.name).filter(Boolean) : [a.name]))];
      if (!names.length && item.type==="artist" && !formOf(unquoted) && !lyricInstruction.test(unquoted))
        names.push(unquoted.trim());
      for (const name of names) performers.add(name);
      const quotes = [...sentence.matchAll(/[«“"]\s*(.+?)\s*[»”"]/g)].map(m=>m[1]);
      const quote = quotes[0];
      const soft = /à mi-voix|doucement|softly|quietly|murmure|whisper/i.test(unquoted);
      const low = /dans le grave|low harmony|low register/i.test(unquoted);
      const joins = /\b(?:entrent?|rejoi(?:nt|gnent)|joins?|enters?|come in)\b/i.test(unquoted);
      const sings = /chant(?:e|ent)\b|commenc|seul|solo|starts?|sings?|répond|answers?|en lead/i.test(unquoted);
      const artistLabel = (item.type==="artist" || item.type==="heading" || item.type==="inline") && names.length;
      let at = quote && (joins || sings || soft) ? quote : next;
      if (!at && /\b(?:le|la)\s+demande\b/i.test(unquoted)) at=lyricReference;
      const sungQuote=quotes.find(q=>words.some(w=>!w.startsWith("[") && foldCue(w).includes(foldCue(q))));
      if (sungQuote) lyricReference=sungQuote;
      if (names.length===1) lastSinger=names;
      if (!at && item.arrangement && /commence|starts?|opens?|dès la première mesure/i.test(unquoted)) {
        const starts = sectionStarts.filter(s=>s.form===formOf(item.section));
        if (starts.length === 1 || /premier|first/i.test(item.section)) at=firstWordLine(starts[0]?.offset??words.length);
      }
      // "LÉNA, puis les trois" casts successive sung lines. Membership is resolved from the song's cast below.
      const sequence = /\b(?:puis|then)\b/i.exec(unquoted);
      const rest = /(?:un|1) temps de silence complet|one beat of (?:complete )?silence/i.test(unquoted);
      if (rest && /dernier refrain|final chorus|last chorus/i.test(unquoted)) {
        const start = sectionStarts.filter(s=>s.form==="Chorus").at(-1);
        if (start) add({...item,section:start.label},sentence,firstWordLine(start.offset),[],"restBefore",false,false);
        else add(item,sentence,"",[],"direction",false,false);
      } else if (quotes.length>=2 && /levée|pickup/i.test(unquoted) && /premier temps|downbeat/i.test(unquoted)) {
        add(target,sentence,quotes[0],[],"pickup",false,false);
        add(target,sentence,quotes.at(-1),[],"direction",false,false);
      } else if (!names.length && /(?:les quatre|all four).*(?:chant|sing|ensemble|together)/i.test(unquoted) && (quote || lastEntrance)) {
        add(target,sentence,quote||lastEntrance,[],"ensemble",false,false);
        ensemble=true;
      } else if (ensemble && quote && /toute la phrase|whole (?:line|phrase)/i.test(unquoted)) {
        add(target,sentence,quote,[],"ensemble",false,false).wholePhrase=true;
      } else if (joins && quote && /les trois autres|the other three/i.test(unquoted) && lastSinger.length) {
        add(target,sentence,quote,lastSinger,"joinOthers",false,false);
      } else if (sequence && artistLabel) {
        const lead = namedArtists(unquoted.slice(0,sequence.index),catalog).map(a=>a.name);
        const after = unquoted.slice(sequence.index+sequence[0].length);
        const rest = namedArtists(after,catalog).map(a=>a.name);
        const lines = words.slice(item.offset).filter(l=>l && !l.startsWith("["));
        add(item,sentence,lines[0],lead,"set",false,false);
        add(item,sentence,lines[1],rest.length?rest:lead,rest.length?"set":"others",false,false);
      } else if (names.length && (artistLabel || joins || sings || soft)) {
        add(target,sentence,at,names,joins?"join":(soft&&!sings&&!artistLabel?"soft":"set"),soft,low);
        if (joins) lastEntrance=at;
      } else if (soft && !item.arrangement && next) {
        add(item,sentence,next,[],"soft",true,false);
      } else {
        add(item,sentence,quote || next,[], "direction",false,false);
      }
    }
  }
  const cast = [...performers];
  for (const cue of cues.filter(c=>c.action==="others" || c.action==="joinOthers")) {
    const others = cast.filter(n=>!cue.artists.includes(n));
    if (others.length===3 && /les trois|the (?:other )?three/i.test(cue.instruction)) {
      cue.artists=others; cue.action=cue.action==="others"?"set":"join";
    } else cue.action="direction";
  }
  const profiles = catalog.filter(a=>cast.includes(a.name)).map(a=>
    [a.name, a.voiceType, a.description].filter(Boolean).join(" · "));
  return {lyrics, annotated, directions:[...directionText,...profiles].join("\n"), cast, cues,
          libraryArtists:catalog.filter(a=>a.kind==="artist").map(a=>a.name)};
}

function isCueRevision(request,take,catalog){
  const old=take.request, original=old?.authored_lyrics??old?.rehearsal_sheet;
  if(!original || !request.authored_lyrics || original===request.authored_lyrics || request.instrumental ||
     request.batch!==1 || request.sheet_style!==old.sheet_style || request.abc!==(old.abc||"") ||
     request.abc_open!==!!old.abc_open || (old.cot && request.cot!==old.cot))return false;
  if(take.quality!=="mix" && (request.quality!==take.quality || request.random_seed || request.seed!==old.seed))return false;
  const previous=parseRehearsalSheet(original,catalog);
  const scoreDirections=cues=>cues.filter(c=>c.action==="direction").map(c=>c.instruction).join("\n");
  return request.lyrics===previous.lyrics && request.guidance?.cast.length>0 &&
         scoreDirections(request.guidance.cues)===scoreDirections(previous.cues) &&
         request.guidance.cast.every(name=>previous.cast.includes(name));
}
