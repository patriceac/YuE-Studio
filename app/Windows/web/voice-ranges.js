"use strict";

const lyricText = text => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").normalize("NFC");
const lyricWord = /[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/gu;

function lyricLines(text) {
 const lines=[];
 let index=0, section="";
 for(const line of lyricText(text).split("\n").map(line=>line.trim())){
  if(/^\[.*\]$/.test(line)){section=line.slice(1,-1);continue}
  const words=[...line.matchAll(lyricWord)];
  if(!words.length)continue;
  const offsets=[0,...words.slice(1).map(word=>word.index),line.length];
  lines.push({text:line,start:index,end:index+words.length,offsets,section});
  index+=words.length;
 }
 return lines;
}

function emptyVoiceRanges(lines) {
 const end=lines.at(-1)?.end;
 return end ? [{start:0,end,artists:null}] : [];
}

// Turn explicit artist headings, speaker labels and entrances into the same editable
// word ranges as the checkboxes. Never guess which repetition an ambiguous cue means.
function sheetVoiceRanges(sheet,catalog){
 const ids=new Map(catalog.filter(a=>a.kind==="artist").map(a=>[a.name,a.id]));
 if(!sheet.cast.some(name=>ids.has(name)))return null;
 const lines=lyricLines(sheet.lyrics), count=lines.at(-1)?.end||0;
 const tokens=text=>[...text.matchAll(lyricWord)].map(m=>m[0].toLocaleLowerCase());
 const words=lines.flatMap(line=>tokens(line.text));
 const changes=[];
 for(const cue of sheet.cues){
  if(!["set","join","ensemble"].includes(cue.action))continue;
  const phrase=tokens(cue.at);
  const hits=words.flatMap((word,i)=>word===phrase[0]&&phrase.every((w,j)=>words[i+j]===w)?[i]:[]);
  const start=hits.length===1?hits[0]:hits.length===cue.occurrence?.count?hits[cue.occurrence.index]:undefined;
  if(start===undefined)return emptyVoiceRanges(lines);
  const artists=(cue.action==="ensemble"?sheet.cast:cue.artists).map(name=>ids.get(name));
  changes.push({start,artists,join:cue.action==="join"});
 }
 const ranges=[];
 let start=0, artists=null;
 for(const change of changes.sort((a,b)=>a.start-b.start)){
  if(change.start>start)ranges.push({start,end:change.start,artists});
  start=change.start;
  artists=change.artists.every(Boolean)?[...new Set([...(change.join&&artists||[]),...change.artists])]:null;
 }
 if(start<count)ranges.push({start,end:count,artists});
 return ranges;
}

function changeVoiceRanges(ranges, updates, count, apply=(artists)=>artists) {
 let after=0;
 for(const {start,end,artists} of updates){
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<after||end<=start||end>count)
   throw new Error("Choose non-overlapping ranges inside these lyrics.");
  if(!Array.isArray(artists)||artists.some(id=>typeof id!=="string"||!id)||new Set(artists).size!==artists.length)
   throw new Error("Choose a list of distinct singers for each range.");
  after=end;
 }
 let result=ranges;
 for(const {start,end,artists} of updates){
  result=result.flatMap(range=>{
   if(range.end<=start||range.start>=end)return [range];
   return [
    ...(range.start<start?[{...range,end:start}]:[]),
    {start:Math.max(range.start,start),end:Math.min(range.end,end),artists:apply(artists,range.artists)},
    ...(range.end>end?[{...range,start:end}]:[])
   ];
  });
 }
 return result;
}

function voiceSlices(lines, ranges){
 return lines.flatMap(line=>ranges.filter(range=>range.start<line.end&&range.end>line.start).map(range=>{
  const start=Math.max(line.start,range.start),end=Math.min(line.end,range.end);
  return {start,end,artists:range.artists,section:line.section,line,
          text:line.text.slice(line.offsets[start-line.start],line.offsets[end-line.start]).trim()};
 }));
}

function rebaseVoiceRanges(previous,next,ranges){
 const words=l=>[...l.text.matchAll(lyricWord)].map(w=>w[0]).join(" ");
 const before=previous.map(words), after=next.map(words);
 if(before.join(" ")===after.join(" "))return ranges;
 // Match both sides of the edit by position. Identical choruses may have different singers.
 let head=0, tail=0;
 const common=Math.min(before.length,after.length);
 while(head<common&&before[head]===after[head])head++;
 while(head+tail<common&&before.at(-1-tail)===after.at(-1-tail))tail++;
 return next.flatMap((line,i)=>{
  const key=after[i];
  let j=i;
  if(i>=after.length-tail)j+=before.length-after.length;
  else if(i>=head){
   j=before.indexOf(key);
   if(j<0||j!==before.lastIndexOf(key)||after.indexOf(key)!==after.lastIndexOf(key))
    return [{start:line.start,end:line.end,artists:null}];
  }
  const shift=line.start-previous[j].start;
  return voiceSlices([previous[j]],ranges).map(({start,end,artists})=>({start:start+shift,end:end+shift,artists}));
 });
}

function missingTakeSinger(take, assignments){
 const versions=take?.request?.voice_versions;
 return versions&&assignments.flatMap(r=>r.artists||[]).find(id=>!versions.some(v=>v.artist===id));
}

function singerLabel(artist,take){
 const versions=take?.request?.voice_versions;
 if(!versions)return artist?.voiceLabel||"Choose a saved voice in Artists";
 const voice=versions.find(v=>v.artist===artist?.id);
 if(!voice)return "No recording in this take. Choose Generate new to include this singer.";
 return "Recorded in this take · "+(voice.engine==="espeak-praat-v1"?"Guide voice · ":"")+voice.label;
}

function voiceRevision(take, request){
 const old=take.request;
 return Boolean(old?.voice_assignments&&request.voice_assignments&&request.batch===1&&
  request.lyrics===old.lyrics&&request.style===old.style&&request.abc===(old.abc||"")&&
  request.abc_open===!!old.abc_open&&request.cot===old.cot&&request.seed===old.seed&&!request.random_seed&&
  (take.quality==="mix"||request.quality===take.quality));
}
