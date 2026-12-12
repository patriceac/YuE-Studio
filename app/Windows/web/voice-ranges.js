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
 const signature=lines=>lines.map(l=>[...l.text.matchAll(lyricWord)].map(w=>w[0]).join(" ")).join("\n");
 if(signature(previous)===signature(next))return ranges;
 // Carry whole, uniquely matching lines over. Repeated lines and changed words need review.
 const find=(lines,text)=>lines.filter(l=>l.text===text);
 return next.flatMap(line=>{
  const old=find(previous,line.text);
  if(old.length!==1||find(next,line.text).length!==1)return [{start:line.start,end:line.end,artists:null}];
  const shift=line.start-old[0].start;
  return voiceSlices(old,ranges).map(({start,end,artists})=>({start:start+shift,end:end+shift,artists}));
 });
}

function missingTakeSinger(take, assignments){
 const versions=take?.request?.voice_versions;
 return versions&&assignments.flatMap(r=>r.artists||[]).find(id=>!versions.some(v=>v.artist===id));
}

function voiceRevision(take, request){
 const old=take.request;
 return Boolean(old?.voice_assignments&&request.voice_assignments&&request.batch===1&&
  request.lyrics===old.lyrics&&request.style===old.style&&request.abc===(old.abc||"")&&
  request.abc_open===!!old.abc_open&&request.cot===old.cot&&request.seed===old.seed&&!request.random_seed&&
  (take.quality==="mix"||request.quality===take.quality));
}
