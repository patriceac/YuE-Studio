"use strict";

let editingVoiceLyrics=false;
const voiceCatalog=()=> (state.cast||[]).filter(artist=>artist.kind==="artist");
const currentVoiceSlices=()=>voiceSlices(lyricLines(voiceLyrics),voiceRanges);

function resetVoiceEditor(lyrics, ranges=null){
 voiceLyrics=lyricText(lyrics);
 voiceRanges=ranges??emptyVoiceRanges(lyricLines(voiceLyrics));
 voiceSelection=null;
 editingVoiceLyrics=false;
}

function updateVoiceLyrics(){
 const next=lyricText($("lyrics").value);
 if(next===voiceLyrics)return;
 voiceRanges=rebaseVoiceRanges(lyricLines(voiceLyrics),lyricLines(next),voiceRanges);
 voiceLyrics=next;
 voiceSelection=null;
}

function showVoiceEditor(){
 const enabled=$("assignVoices").checked;
 const open=enabled&&!editingVoiceLyrics;
 document.body.classList.toggle("assigning-voices",enabled);
 $("voiceEditor").hidden=!open;
 $("lyrics").hidden=open;
 $("lyricsLabel").hidden=enabled;
 $("writeBtn").hidden=open;
 $("editVoiceLyrics").hidden=!enabled;
 $("editVoiceLyrics").textContent=editingVoiceLyrics?"Done editing":"Lyrics";
 $("editVoiceLyrics").setAttribute("aria-label",editingVoiceLyrics?"Done editing lyrics":"Edit lyrics");
 if(open){
  renderVoiceEditor();
  revealVoiceSelection();
 }
}

function revealVoiceSelection(){
 const rows=$("voiceTable").querySelectorAll(".current");
 rows[0]?.scrollIntoView({block:rows.length>1?"center":"nearest",container:"nearest"});
}

function showVoiceRange(range, focus=false){
 voiceSelection={start:range.start,end:range.end};
 persist();
 renderVoiceEditor();
 if(focus)$("voiceTable").querySelector('[data-start="'+range.start+'"] .slice-words')?.focus({preventScroll:true});
}

function selectedSlices(){
 if(!voiceSelection)return [];
 const {start,end}=voiceSelection;
 return voiceSlices(lyricLines(voiceLyrics),[{start,end,artists:null}]);
}

function updateSelectedVoices(artists, apply){
 if(!voiceSelection)return;
 voiceRanges=changeVoiceRanges(voiceRanges,[{...voiceSelection,artists}],voiceRanges.at(-1)?.end||0,apply);
 persist();
 renderVoiceEditor();
}

function voiceColor(artist,catalog){
 return " voice-color-"+(Math.max(0,catalog.findIndex(a=>a.id===artist))%4);
}

function updateSingerOverflow(){
 const choices=$("singerChoices");
 $("moreSingers").hidden=choices.scrollWidth<=choices.clientWidth+1;
}

function renderVoiceEditor(){
 const slices=currentVoiceSlices(), catalog=voiceCatalog(), byId=new Map(catalog.map(a=>[a.id,a]));
 voiceSelection??=slices.length?{start:slices[0].start,end:slices[0].end}:null;
 const {start,end}=voiceSelection||{};
 const table=$("voiceTable"), content=document.createDocumentFragment(), scroll=table.scrollTop;
 let section=null;
 for(const slice of slices){
  if(section!==slice.section){
   section=slice.section;
   const head=el("div","voice-row voice-head");
   head.append(el("strong","",section||"Lyrics"),el("strong","","Voices"));
   content.append(head);
  }
  const active=slice.start<end&&slice.end>start;
  const row=el("div","voice-row"+(active?" current":"")+(slice.start>slice.line.start?" continuation":""));
  row.dataset.start=slice.start;row.dataset.end=slice.end;
  const words=el("div","slice-words"), chips=el("div","voice-chips");
  words.tabIndex=0;
  words.title="Select this slice or highlight individual words";
  words.onkeydown=e=>{
   if((e.key==="Enter"||e.key===" ")&&!e.shiftKey){e.preventDefault();showVoiceRange(slice,true)}
  };
  for(let i=slice.start;i<slice.end;i++){
   const {offsets,text}=slice.line, offset=i-slice.line.start;
   const chunk=text.slice(offsets[offset],offsets[offset+1]);
   const word=el("span","",chunk.trimEnd());word.dataset.word=i;
   if(i>=start&&i<end&&(start>slice.start||end<slice.end))word.classList.add("current-word");
   words.append(word,document.createTextNode(chunk.slice(chunk.trimEnd().length)));
  }
  if(slice.artists?.length)for(const id of slice.artists){
   const artist=byId.get(id);
   const chip=el("span","voice-chip"+voiceColor(id,catalog),artist?.name||"Missing artist");
   chip.title=artist?.voiceLabel||"Choose a saved voice in Artists";
   if(!artist?.hasVoice&&!songs.get(castBasis)?.request?.voice_versions?.some(v=>v.artist===id))
    chip.classList.add("voice-missing");
   chips.append(chip);
  }
  else chips.append(el("span",slice.artists?"voice-muted":"voice-unassigned",slice.artists?"No vocals":"Choose singers"));
  row.append(words,chips);
  content.append(row);
 }
 if(!slices.length)content.append(el("p","hint","Add lyrics to assign voices."));
 table.replaceChildren(content);
 table.scrollTop=scroll;
 const selected=selectedSlices();
 $("voicePicker").hidden=!selected.length;
 if(!selected.length)return;
 const current=voiceRanges.filter(range=>range.start<end&&range.end>start);
 const snippet=selected.map(s=>s.text).join(" ").replace(/[\p{P}\p{S}]+$/u,"");
 $("voiceSelection").title=snippet;
 $("voiceSelection").textContent="Singers for « "+snippet+" »";
 $("muteSlice").hidden=current.some(r=>r.artists?.length);
 const options=$("singerChoices"), focus=document.activeElement?.dataset.artist, left=options.scrollLeft;
 const singers=new Set(voiceRanges.flatMap(r=>r.artists||[]));
 const ordered=[...catalog.filter(a=>singers.has(a.id)),...catalog.filter(a=>!singers.has(a.id))];
 options.replaceChildren();
 for(const artist of ordered){
  const label=el("label","singer-choice"+voiceColor(artist.id,catalog));
  label.title=artist.voiceLabel||"Choose a saved voice in Artists";
  const input=document.createElement("input");input.type="checkbox";input.dataset.artist=artist.id;
  const uses=current.filter(r=>r.artists?.includes(artist.id)).length;
  input.checked=uses===current.length;input.indeterminate=uses>0&&!input.checked;
  input.onchange=()=>{
   const enabled=input.checked;
   updateSelectedVoices([artist.id],([id],previous)=>{
    const updated=enabled?[...new Set([...(previous||[]),id])]:previous?.filter(value=>value!==id);
    return updated?.length?updated:null;
   });
  };
  label.append(input,el("span","",artist.name));options.append(label);
 }
 if(!ordered.length)options.append(button("Open Artists",()=>$("artistsBtn").click()));
 options.scrollLeft=left;
 updateSingerOverflow();
 if(focus)[...options.querySelectorAll("input")].find(input=>input.dataset.artist===focus)?.focus({preventScroll:true});
}

function readVoiceSelection(e){
 const row=e.target.closest(".voice-row[data-start]");
 if(!row)return;
 const table=$("voiceTable"), selected=window.getSelection();
 if(selected?.rangeCount&&!selected.isCollapsed&&table.contains(selected.anchorNode)&&table.contains(selected.focusNode)){
  const range=selected.getRangeAt(0);
  const words=[...table.querySelectorAll("[data-word]")].filter(word=>range.intersectsNode(word));
  if(words.length){
   const start=Number(words[0].dataset.word),end=Number(words.at(-1).dataset.word)+1;
   selected.removeAllRanges();
   showVoiceRange({start,end},true);
   return;
  }
 }
 showVoiceRange({start:Number(row.dataset.start),end:Number(row.dataset.end)},true);
}

function voiceProblem(request){
 if(!request.voice_assignments)return "";
 const slices=voiceSlices(lyricLines(request.lyrics),request.voice_assignments);
 const missing=slices.find(slice=>slice.artists===null);
 if(missing)return "Choose singers or No vocals for « "+missing.text+" ».";
 if(request.voice_source){
  const missing=missingTakeSinger(songs.get(request.voice_source),request.voice_assignments);
  if(missing)return "This take has no recording for "+(voiceCatalog().find(a=>a.id===missing)?.name||"that singer")+". Choose Generate new to include them.";
 }else{
  const catalog=voiceCatalog(), missingVoice=slices.find(s=>s.artists?.some(id=>!catalog.some(a=>a.id===id&&a.hasVoice)));
  if(missingVoice){
   const id=missingVoice.artists.find(id=>!catalog.some(a=>a.id===id&&a.hasVoice));
   return "Save a voice for "+(catalog.find(a=>a.id===id)?.name||"this artist")+" in « "+missingVoice.text+" ».";
  }
 }
 if(!slices.some(slice=>slice.artists?.length))return "Choose a singer for at least one slice.";
 return "";
}

document.addEventListener("DOMContentLoaded",()=>{
 listen("lyrics","input",()=>{legacySheet="";updateVoiceLyrics()});
 listen("instrumental","change",()=>{
  if($("instrumental").checked)$("assignVoices").checked=false;
  showVoiceEditor();persist();
 });
 listen("assignVoices","change",()=>{
  if($("assignVoices").checked)$("instrumental").checked=false;
  editingVoiceLyrics=false;
  showVoiceEditor();persist();
 });
 click("editVoiceLyrics",()=>{editingVoiceLyrics=!editingVoiceLyrics;showVoiceEditor();if(editingVoiceLyrics)$("lyrics").focus()});
 click("muteSlice",()=>updateSelectedVoices([]));
 click("moreSingers",()=>{
  const choices=$("singerChoices"), end=choices.scrollWidth-choices.clientWidth;
  choices.scrollTo({left:choices.scrollLeft>=end-2?0:Math.min(end,choices.scrollLeft+choices.clientWidth),behavior:"smooth"});
 });
 new ResizeObserver(updateSingerOverflow).observe($("singerChoices"));
 new ResizeObserver(revealVoiceSelection).observe($("voiceTable"));
 listen("voiceTable","mouseup",readVoiceSelection);
 listen("voiceTable","keyup",e=>{if(e.shiftKey&&e.key.startsWith("Arrow"))readVoiceSelection(e)});
 showVoiceEditor();
});
