"use strict";

const scoreEditor = (() => {
 const dialog=$("scoreEditor"), notation=$("scoreABC"), generate=$("scoreGenerate");
 const helper=$("scoreMessage").textContent, playIcon=$("scorePlay").querySelector("path");
 let draft, song, take, original, player, pending=null, nextId=0, loop=false;
 const grid=new ScoreGrid($("scoreGrid"),{
  select,seek,
  mute(track){player.mute(track,!player.muted[track]);renderGrid()},
  note:(track,index,midi)=>edit("note",{track,index,midi}),
  chord:(bar,name)=>edit("chord",{bar,name})
 });
 const isText=()=>!$("scoreText").hidden;
 const dirty=()=>notation.value!==draft.abc.replace(/\r\n?/g,"\n");
 const message=(text=helper,warning=false)=>{
  $("scoreMessage").textContent=text;
  $("scoreMessage").classList.toggle("se-warning",warning);
 };
 function receive({id,result}){
  if(pending?.id!==id)return;
  const {resolve,cancelled}=pending;
  pending=null;
  resolve(cancelled?{cancelled:true}:result);
 }
 async function request(action,fields={}){
  if(pending||!dialog.open)return;
  if(!window.chrome?.webview){message("Open the editor in YuE Studio to work with scores.",true);return}
  pause();
  const id=String(++nextId), focus=document.activeElement;
  const response=new Promise(resolve=>{pending={id,action,resolve}});
  controls();
  if(action==="generate")message("Composing with Astra… You can cancel and keep your current score.");
  send("score",{action,id,...fields});
  const result=await response;
  if(!dialog.open)return;
  controls();
  if(!dialog.contains(document.activeElement)&&dialog.contains(focus))focus.focus({preventScroll:true});
  if(result.cancelled){message();return}
  if(result.error){message(result.error,true);return}
  message();
  return result;
 }
 function cancel(){
  if(!pending||pending.cancelled)return;
  pending.cancelled=true;
  send("score_cancel");
  message("Cancelling…");
 }
 const meters="2/4 3/4 4/4 5/4 6/4 3/8 6/8 7/8 9/8 12/8".split(" ");
 const major="C C# Db D Eb E F F# Gb G Ab A Bb B Cb".split(" ");
 const minor="Cm C#m Dm D#m Ebm Em Fm F#m Gm G#m Abm Am A#m Bbm Bm".split(" ");
 for(let bpm=30;bpm<=300;bpm++)$("scoreTempo").add(new Option(bpm+" BPM",bpm));
 for(const m of meters)$("scoreMeter").add(new Option(m,m));
 function pick(id,value,label=value){
  const field=$(id);
  if(![...field.options].some(o=>o.value===String(value)))field.add(new Option(label,value));
  field.value=value;
 }
 function settings(){
  const {bpm=100,meter="4/4",key="C"}=draft.score||{};
  pick("scoreTempo",bpm,bpm+" BPM");pick("scoreMeter",meter);
  const isMinor=key.endsWith("m"), keys=isMinor?minor:major;
  $("scoreKey").replaceChildren(...keys.map(k=>new Option(isMinor?k.slice(0,-1)+" minor":k+" major",k)));
  $("scoreKey").value=key;
 }
 function controls(){
  const busy=!!pending, composing=pending?.action==="generate", empty=!draft.score, raw=dirty();
  dialog.setAttribute("aria-busy",busy);
  for(const node of dialog.querySelectorAll(".se-stage,.se-toolbar,.se-transport"))node.inert=busy;
  for(const id of ["scoreTempo","scoreMeter","scoreKey","scoreDown","scoreUp"])$(id).disabled=empty||raw;
  $("scoreUndo").disabled=busy||(!raw&&!draft.past.length);
  $("scoreRedo").disabled=busy||raw||!draft.future.length;
  $("scoreImport").disabled=busy;
  $("scoreExport").disabled=$("scoreUse").disabled=busy||!notation.value.trim();
  $("scoreRevert").disabled=!raw;
  $("copyScore").disabled=!notation.value;
  $("scorePrompt").disabled=busy;
  generate.disabled=busy&&!composing;
  generate.querySelector("span").textContent=composing?"Cancel":"Generate";
  generate.querySelector("svg").toggleAttribute("hidden",composing);
  $("scorePlay").disabled=!notation.value.trim();
  $("scoreRewind").disabled=$("scoreLoop").disabled=empty;
  const range=raw?null:draft.range;
  $("scoreRange").disabled=$("scoreDuplicate").disabled=!range;
  $("scoreDelete").disabled=!range||range.end-range.start===draft.score.bars.length;
  $("scoreRange").textContent=!range?"All bars":range.end===range.start+1?"Bar "+range.end:"Bars "+(range.start+1)+"–"+range.end;
  $("scorePrompt").placeholder=range?"Describe a change to the selected bars.":draft.score?"Describe a change to this score.":"Describe the music you want.";
  $("scoreLoop").setAttribute("aria-pressed",loop);
 }
 function time(seconds){
  draft.position=seconds;
  $("scoreClock").textContent=clock(seconds)+" / "+clock(Math.round(draft.score?.duration||0));
  if(draft.score&&!isText())grid.time(seconds,player.playing);
 }
 function renderGrid(){
  const empty=!draft.score;
  $("scoreGrid").hidden=empty;
  $("scoreStart").hidden=!empty;
  if(!empty&&!isText())grid.render(draft.score,draft.range,player.muted);
  time(draft.position);
 }
 function render(){
  if(dirty())notation.value=draft.abc;
  settings();controls();renderGrid();
 }
 function tab(text){
  $("scoreText").hidden=!text;
  $("scoreTimeline").hidden=text;
  $("scoreArrangement").setAttribute("aria-selected",!text);
  $("scoreNotation").setAttribute("aria-selected",text);
  if(!text)renderGrid();
 }
 function playButton(){
  const playing=player.playing;
  playIcon.setAttribute("d",playing?"M8 6h6v20H8zM19 6h6v20h-6z":"M10 5v22l18-11z");
  $("scorePlay").setAttribute("aria-label",playing?"Pause":"Play");
  $("scorePlay").title=(playing?"Pause":"Play")+" (Space)";
 }
 function pause(){
  if(player?.playing)time(player.pause());
  if(player)playButton();
 }
 async function play(){
  if(player.playing){pause();return}
  if(!await validate()||!draft.score)return;
  try{
   const started=player.play(draft.score,draft.from,draft.until,loop,draft.position);
   playButton();await started;
  }catch(error){message(error.message,true)}
  finally{if(dialog.open)playButton()}
 }
 function seek(seconds){
  const resume=player.playing;
  pause();
  if(seconds<draft.from||seconds>=draft.until)select();
  time(seconds);
  if(resume)play();
 }
 function select(start,end){
  pause();draft.select(start,end);
  controls();grid.highlight(draft.range);time(draft.position);
 }
 async function validate(){
  if(!dirty())return true;
  if(!notation.value.trim()){
   draft.apply(null,"clear");render();return true;
  }
  const result=await request("inspect",{abc:notation.value});
  if(!result){if(dialog.open)tab(true);return false}
  draft.apply(result,"notation");render();return true;
 }
 async function edit(action,args){
  if(pending||!draft.score||dirty())return;
  const result=await request(action,{abc:draft.abc,...args});
  if(result)draft.apply(result,action);
  if(dialog.open)render();
 }
 function travel(redo=false){
  if(pending)return;
  pause();
  if(!dirty())draft.travel(redo);
  message();render();
 }
 async function loadText(text,opening=false){
  if(!text.trim())return message("The imported score is empty.",true);
  notation.value=text;
  if(!await validate())return;
  $("scoreContinue").checked=opening;
  tab(false);
 }

 function limits(){return Array.from($("length").options,o=>Number(o.value))}
 async function open(savedTake=null){
  if(dialog.open||pending)return;
  audio.pause();
  take=savedTake;
  const req=take?.request||formRequest(), instrumental=!!req.instrumental;
  song={style:req.sheet_style??req.style??"",lyrics:instrumental?"":(req.authored_lyrics??req.lyrics??""),
   instrumental,maxSeconds:take?.request?takeLength(take,Number($("length").value),limits()):Number($("length").value)};
  $("scoreTitle").textContent=take?.title||$("title").value.trim()||"Untitled song";
  $("scorePrompt").value="";
  $("scoreContinue").checked=!take&&$("abcOpen").checked;
  $("scoreSketch").hidden=!instrumental&&!lyricLines(song.lyrics).length;
  $("scoreSketch").textContent=instrumental?"Sketch backing":"Sketch from lyrics";
  draft=new ScoreDraft();
  player=new ScorePreview(time,()=>{time(draft.until);playButton()});
  original="";loop=false;
  message();playButton();show("scoreEditor");tab(false);render();
  const abc=take?.score||$("abc").value;
  const recover=!take&&!abc.trim()&&$("assignVoices").checked&&songs.get(castBasis)?.stage==="ready";
  const source=take?.stage==="ready"?take.path:recover?castBasis:"";
  if(!abc.trim()&&!source)return;
  const result=source?await request("take",{source}):await request("inspect",{abc});
  if(!dialog.open)return;
  if(!result){
   notation.value=abc;tab(true);controls();return;
  }
  draft=new ScoreDraft(result);original=draft.abc;
  render();
 }
 async function use(){
  if(!await validate()||!draft.score)return;
  const opening=$("scoreContinue").checked;
  const cap=limits().find(n=>n+.001>=draft.score.duration);
  if(!cap)return message("Shorten the score to six minutes or less to use it in a song.",true);
  const fromTake=take?.request&&take.stage==="ready";
  if((fromTake?take.request.voice_assignments:$("assignVoices").checked)&&!draft.score.tracks.Vocal.length)
   return message("Write a melody for the assigned singers before using this score.",true);
  if(fromTake)reuseSong(take,false);
  // An untouched recovered melody can still reuse the singer recordings.
  const reuse=castBasis&&draft.abc===original&&opening===$("abcOpen").checked&&formRequest().voice_source;
  if(!reuse){
   castBasis="";
   $("abc").value=draft.abc;
   $("abcOpen").checked=opening;
   $("cot").value=draft.score.chords.length?"full":"melody";
  }
  if(Number($("length").value)<cap)$("length").value=cap;
  acceptScore();persist();showVoiceEditor();
  dismiss();
 }
 async function compose(){
  if(pending){if(pending.action==="generate")cancel();return}
  const prompt=$("scorePrompt").value.trim();
  if(!prompt){message("Describe what you’d like Astra to write.",true);$("scorePrompt").focus();return}
  if(!await validate())return;
  const maxSeconds=draft.range?limits().find(n=>n>=song.maxSeconds&&n+.001>=draft.score.duration):song.maxSeconds;
  if(!maxSeconds)return message("Shorten the score to six minutes before revising a passage.",true);
  const result=await request("generate",{...song,maxSeconds,abc:draft.abc,...draft.range,prompt});
  if(!result)return;
  draft.apply(result,"generate");$("scoreContinue").checked=false;
  render();tab(false);
 }
 function dismiss(){
  cancel();player.dispose();
  if(dialog.contains($("notice")))document.body.append($("notice"));
  dialog.close();
 }
 click("openScoreEditor",()=>open());
 click("scoreBack",dismiss);
 listen("scoreEditor","cancel",e=>{e.preventDefault();if(pending)cancel();else dismiss()});
 click("scoreNotation",()=>tab(true));
 click("scoreArrangement",async()=>{if(await validate())tab(false)});
 click("scoreSketch",async()=>{
  const result=await request("sketch",{...song,seed:Number($("seed").value)});
  if(result){draft.apply(result,"sketch");render()}
 });
 click("scoreImport",async()=>{
  const file=await request("import");
  if(file)await loadText(file.text);
 });
 click("scoreExport",async()=>{
  const result=await request("export",{abc:notation.value});
  if(result)message("Saved "+result.saved);
 });
 click("scoreUse",use);
 click("scoreGenerate",compose);
 listen("scorePrompt","keydown",e=>{if(e.key==="Enter"&&!e.isComposing&&!e.repeat){e.preventDefault();compose()}});
 listen("scoreABC","input",()=>{pause();message();controls()});
 click("scoreRevert",()=>{message();render()});
 click("copyScore",async()=>{
  try{await navigator.clipboard.writeText(notation.value);message("ABC copied.")}
  catch{notation.select();message("Press Ctrl+C to copy the score.")}
 });
 listen("scoreTempo","change",e=>edit("tempo",{bpm:Number(e.target.value)}));
 listen("scoreMeter","change",e=>edit("meter",{meter:e.target.value}));
 listen("scoreKey","change",e=>edit("key",{key:e.target.value}));
 click("scoreDown",()=>edit("transpose",{semitones:-1}));
 click("scoreUp",()=>edit("transpose",{semitones:1}));
 click("scoreUndo",()=>travel());click("scoreRedo",()=>travel(true));
 click("scorePlay",play);
 click("scoreRewind",()=>seek(draft.from));
 click("scoreLoop",()=>{loop=!loop;controls();if(player.playing){pause();play()}});
 click("scoreRange",()=>select());
 click("scoreDuplicate",()=>edit("duplicate",draft.range));
 click("scoreDelete",()=>edit("delete",draft.range));
 listen("scoreEditor","keydown",e=>{
  if(e.defaultPrevented||e.isComposing||e.target.matches("input,textarea,select,[contenteditable]"))return;
  const mod=e.ctrlKey||e.metaKey,key=e.key.toLowerCase();
  const action=mod?({z:e.shiftKey?"scoreRedo":"scoreUndo",y:"scoreRedo",d:"scoreDuplicate"})[key]:
   ({" ":"scorePlay",delete:"scoreDelete",home:"scoreRewind"})[key];
  if(action&&!pending){e.preventDefault();if(!e.repeat)$(action).click()}
 });
 return {open,receive,pause,async transcription(abc,opening){
  if(!dialog.open)await open();
  await loadText(abc,opening);
 }};
})();
