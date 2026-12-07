"use strict";
const $=id=>document.getElementById(id);
const send=(cmd,fields={})=>window.chrome?.webview?.postMessage({...fields,cmd});
const listen=(id,event,fn)=>$(id).addEventListener(event,fn);
const click=(id,fn)=>listen(id,"click",fn);
const show=id=>{if(!$(id).open) $(id).showModal()};
const close=id=>$(id).close();
const clock=t=>Math.floor((t||0)/60)+":"+String(Math.floor((t||0)%60)).padStart(2,"0");
const words=(s,n)=>s.trim().split(/\s+/).slice(0,n).join(" ");
let state={}, songs=new Map(), selection="", source=null, recorder=null, stream=null, recStart=0, recTimer, discard=false;
let visibleMenu="", logs=[], transcriptionRunning=false, speakerName="", lastPhone="", autoTitle="", pendingWriter=null;
const audio=$("audio"), activeStages=["queued","planning","tokens","synth","decode"];
const unfinishedStages=["failed","cancelled","stalled"];
function el(tag,cls,text){const node=document.createElement(tag);node.className=cls||"";if(text!=null)node.textContent=text;return node}
function button(label,fn,cls){const node=el("button",cls,label);node.type="button";node.onclick=fn;return node}
function notice(text){$("notice").textContent=text;$("notice").hidden=false;clearTimeout(notice.timer);notice.timer=setTimeout(()=>$("notice").hidden=true,6200)}
function log(line){logs.push(line);if(logs.length>350)logs.shift();$("log").textContent=logs.join("\n");$("log").scrollTop=$("log").scrollHeight}
function checked(group){return document.querySelector('input[name="'+group+'"]:checked').value}
function choose(group,value){const input=[...document.querySelectorAll('input[name="'+group+'"]')].find(x=>x.value===value);if(input)input.checked=true}
for(let n=1;n<=8;n++)$("batch").add(new Option(n,n));
const defaults={style:"English, warm piano pop, expressive female voice, acoustic piano, rounded bass and light drums, 88 BPM",
lyrics:"[Verse]\nCity fades, the night grows wide\nSilent hills in silver light\nA long road, a colder sky\nStill it pulls me on tonight\n\n[Chorus]\nNorthern lights, across the sky\nDancing colors, you and I\nFar from noise, the world feels right\nUnder the northern lights",batch:"1",cot:"full",length:"120",seed:"831001"};
let saved={};try{saved=JSON.parse(localStorage.getItem("compose")||"{}")}catch{}
let castBasis=saved.voiceBasis||"", legacySheet=saved.sheet||"";
const fields=["style","lyrics","batch","cot","length","seed","title","abc","theme"];
for(const key of fields)$(key).value=saved[key]??defaults[key]??"";
if(saved.inputMode==="sheet"&&legacySheet)$("lyrics").value=parseRehearsalSheet(legacySheet).lyrics;
$("instrumental").checked=!!saved.instrumental;$("abcOpen").checked=!!saved.abcOpen;
choose("quality",saved.quality||"draft");choose("seedMode",saved.seedMode||"random");autoTitle=saved.autoTitle||"";
$("assignVoices").checked=!!saved.assignVoices&&!$("instrumental").checked;
let voiceLyrics=lyricText($("lyrics").value), voiceRanges=saved.voiceRanges??emptyVoiceRanges(lyricLines(voiceLyrics)), voiceSelection=saved.voiceSelection||null;
const styleValue = () => $("style").value.trim();
let previousStyle = styleValue(), scoreStyle = saved.scoreStyle ?? previousStyle;
let scoreMode = restoreScoreMode(saved.scoreMode, $("abc").value, castBasis);

function hasCurrentScore() {
 return Boolean($("abc").value.trim() || (
  $("assignVoices").checked && songs.get(castBasis)?.stage === "ready" && styleValue() === scoreStyle
 ));
}

function activeScoreMode() {
 if ($("cot").value === "off") return "direct";
 return hasCurrentScore() ? scoreMode : "new";
}

function updateScoreControls() {
 const mode = activeScoreMode();
 const notation = $("abc").value;
 $("newScore").setAttribute("aria-pressed", mode === "new");
 $("currentScore").setAttribute("aria-pressed", mode === "current");
 $("currentScore").disabled = !hasCurrentScore();
 let status = "A new score will be generated for the next take.";
 if (mode === "direct") status = "Direct generation skips the score.";
 else if (mode === "current") {
  const tempo = notation.match(/^Q:\s*1\/4\s*=\s*(\d+(?:\.\d+)?)\s*$/m)?.[1];
  if (tempo) status = `The next take will use the current ${tempo} BPM score.`;
  else if (notation.trim()) status = "The next take will use the current score.";
  else status = "Matching settings reuse this take’s arrangement.";
 } else if (notation.trim() && styleValue() !== scoreStyle) status = "Style changed. " + status;
 if ($("scoreStatus").textContent !== status) $("scoreStatus").textContent = status;
}

function acceptScore() {
 scoreMode = restoreScoreMode(undefined, $("abc").value, castBasis);
 scoreStyle = previousStyle = styleValue();
}

function applyStyleChange() {
 const style = styleValue();
 scoreMode = scoreModeAfterStyleEdit(scoreMode, previousStyle, style);
 previousStyle = style;
}

function setScoreEditor(open) {
 $("scorebox").hidden = !open;
 $("scoreToggle").setAttribute("aria-expanded", open);
}

function persist(){
 const d=Object.fromEntries(fields.map(k=>[k,$(k).value]));
 Object.assign(d,{voiceBasis:castBasis,voiceRanges,voiceSelection,sheet:legacySheet,assignVoices:$("assignVoices").checked,
  instrumental:$("instrumental").checked,abcOpen:$("abcOpen").checked,scoreMode,scoreStyle,
  quality:checked("quality"),seedMode:checked("seedMode"),autoTitle});
 localStorage.setItem("compose",JSON.stringify(d));
 $("seed").disabled=d.seedMode==="random";
 $("batchtext").textContent="Generate "+d.batch+" variation"+(d.batch==="1"?"":"s");
 updateScoreControls();
}
listen("style", "input", applyStyleChange);
listen("abc", "input", acceptScore);
listen("abcOpen", "input", acceptScore);
for (const [id, mode] of [["newScore", "new"], ["currentScore", "current"]]) {
 click(id, () => {
  scoreMode = mode;
  if ($("cot").value === "off") $("cot").value = "full";
  persist();
 });
}
document.addEventListener("input",persist);persist();
document.querySelectorAll("[data-close]").forEach(b=>b.onclick=()=>b.closest("dialog").close());
click("settingsBtn",()=>show("settings"));click("scoreToggle",()=>setScoreEditor($("scorebox").hidden));

const stylePresets = [
 ["Piano ballad", 72, "Piano ballad", "intimate lead vocal, felt piano and soft strings"],
 ["French chanson", 90, "French chanson", "expressive close vocal, acoustic guitar and brushed drums"],
 ["Acoustic folk", 96, "Acoustic folk", "intimate lead vocal, fingerpicked guitar and light percussion"],
 ["Driving pop", 112, "French", "expressive female lead, driving drums and bass"],
 ["Synth-pop", 118, "Synth-pop", "bright synth arpeggios, electronic bass and drum machine"],
 ["Pop-rock", 126, "Pop-rock", "punchy live drums, electric guitars and a melodic chorus"],
 ["Dance-pop", 128, "Dance-pop", "four-on-the-floor kick, syncopated bass and bright synths"],
];

function setPresetMenu(open) {
 const menu = $("stylePresets");
 menu.hidden = !open;
 $("presetToggle").setAttribute("aria-expanded", open);
 if (!open) return;
 for (const option of menu.children) option.setAttribute("aria-pressed", option.dataset.style === styleValue());
 (menu.querySelector('[aria-pressed="true"]') || menu.firstElementChild).focus();
}

for (const [name, bpm, prefix, description] of stylePresets) {
 const prompt = `${prefix}, ${bpm} BPM, ${description}`;
 const option = button(null, () => {
  $("style").value = prompt;
  applyStyleChange();
  persist();
  setPresetMenu(false);
  $("presetToggle").focus();
 }, "preset-option");
 option.dataset.style = prompt;
 option.append(el("span", "", name), el("span", "preset-tempo", `${bpm} BPM`));
 $("stylePresets").append(option);
}
click("presetToggle", () => setPresetMenu($("stylePresets").hidden));
listen("presets", "focusout", event => {
 if (!$("presets").contains(event.relatedTarget)) setPresetMenu(false);
});
document.addEventListener("pointerdown", event => {
 if (!$("stylePresets").hidden && !$("presets").contains(event.target)) setPresetMenu(false);
});
listen("presets", "keydown", event => {
 if (event.key !== "Escape" || $("stylePresets").hidden) return;
 event.preventDefault();
 setPresetMenu(false);
 $("presetToggle").focus();
});

function updateState(m){
 state=m;$("hardware").textContent=m.gpu+" · BF16 · Local";$("modelPath").textContent=m.models;
 $("installRuntime").textContent=m.runtime?"Verify / repair runtime":"Install runtime & models";
 $("installSheet").textContent=m.sheetsage?"Verify transcription":"Install transcription";
 $("installWriter").textContent=m.writer?"Verify local writer":"Install local writer";
 ["installRuntime","installSheet","installWriter","chooseModels","restart"].forEach(id=>$(id).disabled=m.installing||m.writing);
 $("generate").disabled=m.installing||m.writing;$("cancelSetup").hidden=!m.installing;
 $("writeBtn").textContent=m.writing?"Writing…":"✎  Write lyrics";$("writeBtn").disabled=m.writing||m.installing;
 const p=$("phone");p.replaceChildren(new Option("Off · local CUDA",""));
 (m.phones||[]).forEach(ph=>p.add(new Option(ph.name,ph.name)));
 p.value=(m.phones||[]).some(ph=>ph.name===speakerName)?speakerName:"";
 if(m.connected && p.value!==lastPhone){lastPhone=p.value;send("remote",{name:lastPhone})}
 if(!m.runtime && !m.installing)show("settings");
 if(!$("voiceEditor").hidden)renderVoiceEditor();
}
listen("phone","change",()=>{speakerName=$("phone").value;localStorage.setItem("phone",speakerName);lastPhone=speakerName;send("remote",{name:speakerName})});speakerName=localStorage.getItem("phone")||"";
click("chooseModels",()=>send("models"));click("openLib",()=>send("folder"));click("restart",()=>send("restart"));
for(const [id,component] of [["installRuntime","runtime"],["installSheet","sheetsage"],["installWriter","writer"]])click(id,()=>{send("setup",{component});$("setupStatus").textContent="Setting up "+component+"…"});
click("cancelSetup",()=>send("cancelSetup"));click("clearLog",()=>{logs=[];$("log").textContent=""});click("copyLog",()=>navigator.clipboard.writeText(logs.join("\n")));
function formRequest(){
 updateVoiceLyrics();
 const request={title:$("title").value.trim(),style:$("style").value.trim(),lyrics:voiceLyrics,
 ...($("assignVoices").checked?{voice_assignments:voiceRanges}:{}),
 cot:$("cot").value,seed:Number($("seed").value),
 random_seed:checked("seedMode")==="random",batch:Number($("batch").value),max_tokens:Number($("length").value)*25,
 ...scoreRequestFields(scoreMode, $("abc").value, $("abcOpen").checked),
 quality:checked("quality"),engines:$("phone").value?"gpu+ane":"gpu",instrumental:$("instrumental").checked};
 const take=songs.get(castBasis);
 if(scoreMode==="current"&&take?.stage==="ready"&&voiceRevision(take,request))request.voice_source=take.path;
 return request;
}

function reuseSong(s){
 const v=s.request;
 $("title").value=s.title||"";$("style").value=v.sheet_style??v.style??"";
 legacySheet=v.rehearsal_sheet||"";
 $("lyrics").value=(legacySheet?parseRehearsalSheet(legacySheet,state.cast).lyrics:v.lyrics)||"";
 $("assignVoices").checked=Array.isArray(v.voice_assignments);
 resetVoiceEditor($("lyrics").value,v.voice_assignments);
 castBasis=$("assignVoices").checked&&s.stage==="ready"?s.path:"";
 $("instrumental").checked=false;
 $("abc").value=castBasis?(v.abc||""):(s.score||v.abc||"");$("abcOpen").checked=!!v.abc_open;
 acceptScore();
 if(v.cot)$("cot").value=v.cot;
 if(v.seed!=null){$("seed").value=v.seed;choose("seedMode","fixed")}
 if(castBasis){
  $("batch").value="1";if(s.quality!=="mix")choose("quality",s.quality);
  notice("Change who sings a slice and add to queue to reuse this performance.");
 }
 showVoiceEditor();persist();visibleMenu="";draw();
}
function submitRequest(r){if(!r.title || r.title===autoTitle){const first=r.lyrics.split("\n").find(x=>x.trim()&&!x.trim().startsWith("["));autoTitle=words((r.instrumental?"":first)||r.style,5);r.title=autoTitle;$("title").value=autoTitle}persist();send("generate",r)}
listen("form","submit",e=>{e.preventDefault();if(!state.runtime){show("settings");return}if(!state.connected){notice("Connecting to the worker");send("restart");return}const r=formRequest();if(!r.lyrics.split("\n").some(line=>line.trim()&&!/^\[.*\]$/.test(line.trim()))&&!r.instrumental){notice("Enter lyrics or choose Instrumental");return}
 const problem=voiceProblem(r);if(problem){notice(problem);return}
 if(state.writer && (!r.title||r.title===autoTitle) && ![...songs.values()].some(s=>activeStages.includes(s.stage))&&!pendingWriter){pendingWriter=r;send("assist",{action:"title",style:r.style,lyrics:r.instrumental?"":r.lyrics});return}submitRequest(r)});
click("stopAll",()=>send("stop"));
function requireComponent(component){if(state[component])return true;show("settings");$("setupStatus").textContent=component==="writer"?"Install the optional local BF16 writing model to write lyrics.":"Install transcription to use SheetSage2.";return false}
click("writeBtn",()=>{if(requireComponent("writer"))show("writer")});
click("doWrite",()=>{close("writer");send("assist",{action:"lyrics",theme:$("theme").value,title:$("title").value===autoTitle?"":$("title").value,style:$("style").value})});
click("import",()=>send("abc"));click("transcribe",()=>{if(requireComponent("sheetsage"))send("audio")});
click("hum",()=>{if(requireComponent("sheetsage")){$("recStatus").textContent="";show("recorder")}});
click("record",async()=>{
 try{stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1}});recorder=new MediaRecorder(stream);const chunks=[];discard=false;
 recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
 recorder.onstop=async()=>{clearInterval(recTimer);stream.getTracks().forEach(t=>t.stop());$("record").disabled=false;$("finishRecording").disabled=true;
 if(discard)return;const reader=new FileReader();reader.onload=()=>send("hum",{data:reader.result.split(",")[1]});reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}));close("recorder")};
 recorder.start();recStart=Date.now();$("record").disabled=true;recTimer=setInterval(()=>{const sec=(Date.now()-recStart)/1000;$("recStatus").textContent="Recording · "+clock(sec);$("finishRecording").disabled=sec<2;if(sec>=30)recorder.stop()},250)
 }catch(e){if(stream)stream.getTracks().forEach(t=>t.stop());$("recStatus").textContent=e.message}
});
click("finishRecording",()=>{if(recorder?.state==="recording")recorder.stop()});
$("recorder").addEventListener("close",()=>{if(recorder?.state==="recording"){discard=true;recorder.stop()}});
click("cancelRecording",()=>close("recorder"));
click("startTrans",()=>{if(!source)return;transcriptionRunning=true;$("startTrans").disabled=true;send("transcribe",{id:source.id,task:$("task").value});$("transStatus").textContent="Starting transcription…"});
click("applyTrans",()=>{if(!$("transScore").value.trim())return;$("abc").value=$("transScore").value;$("abcOpen").checked=$("continueHum").checked;$("cot").value="melody";acceptScore();setScoreEditor(true);persist();close("transcription")});
$("transcription").addEventListener("close",()=>{if(transcriptionRunning)send("transcribe_cancel",{id:source.id})});click("closeTrans",()=>close("transcription"));
function merge(path,update){const s={...(songs.get(path)||{}),...update,path};songs.set(path,s);return s}
let playOnce=false;
function playSong(s,once=false){if(!s?.url)return;playOnce=once;if(selection!==s.path){selection=s.path;audio.src=s.url;$("trackTitle").textContent=s.title||"Song";draw()}audio.play().catch(e=>notice(e.message))}
function ready(){return [...songs.values()].filter(s=>s.stage==="ready"&&s.url)}
function step(d){const list=ready();if(!list.length)return;const i=list.findIndex(s=>s.path===selection);const n=$("shuffle").classList.contains("on")&&list.length>1?(Math.max(0,i)+1+Math.floor(Math.random()*(list.length-1)))%list.length:(i+d+list.length)%list.length;playSong(list[n])}
click("play",()=>{if(!selection){playSong(ready()[0]);return}if(audio.paused)audio.play().catch(e=>notice(e.message));else audio.pause()});
click("next",()=>step(1));click("prev",()=>{if(audio.currentTime>3)audio.currentTime=0;else step(-1)});
click("shuffle",()=>$("shuffle").classList.toggle("on"));click("repeat",()=>{audio.loop=$("repeat").classList.toggle("on")});
click("mute",()=>{audio.muted=!audio.muted;$("mute").classList.toggle("on",audio.muted)});
audio.volume=Number($("volume").value);listen("volume","input",()=>audio.volume=Number($("volume").value));
listen("seek","input",()=>{if(Number.isFinite(audio.duration))audio.currentTime=audio.duration*Number($("seek").value)/1000});
audio.ontimeupdate=()=>{$("elapsed").textContent=clock(audio.currentTime);$("duration").textContent=clock(audio.duration);$("seek").value=Number.isFinite(audio.duration)?audio.currentTime/audio.duration*1000:0};
audio.onplay=()=>$("play").textContent="\uE769";audio.onpause=()=>$("play").textContent="\uE768";audio.onended=()=>{if(!playOnce)step(1);playOnce=false};
function releasePlayback(path){
 if(selection!==path)return;
 audio.pause();audio.removeAttribute("src");audio.load();selection="";
 $("trackTitle").textContent="Select a song";
 $("elapsed").textContent=$("duration").textContent="0:00";$("seek").value=0;
}
function rerender(s,quality="full"){releasePlayback(s.path);send("render",{path:s.path,quality,engines:$("phone").value?"gpu+ane":"gpu"})}
function askToDelete(s){
 const title=s.title||s.run||"Song";
 $("deleteSongPrompt").textContent=`Move ‘${title}’ and its generation files to the Recycle Bin?`;
 $("confirmDelete").onclick=()=>{
  close("deleteSong");
  releasePlayback(s.path);
  if(visibleMenu===s.path)visibleMenu="";
  send("delete",{path:s.path});
 };
 show("deleteSong");
}
function deleteButton(s,cls="song-secondary"){
 const remove=button("Delete",()=>askToDelete(s),"song-delete "+cls);
 remove.setAttribute("aria-label","Delete "+(s.title||s.run||"Song"));
 return remove;
}
function caption(s){const c=el("div","caption");c.append(el("strong","",s.title||s.run||"Song"),el("small","",[(s.quality==="mix"?"Mix":s.quality==="draft"?"Draft":"Full"),s.seconds?clock(s.seconds):s.detail].filter(Boolean).join(" · ")));return c}
function row(s){
 const wrap=el("div"),r=el("div","songrow"+(selection===s.path?" selected":""));r.append(el("div","tile",s.stage==="queued"?"☷":"♫"),caption(s));wrap.append(r);
 const more=button("⋯",()=>{visibleMenu=visibleMenu===s.path?"":s.path;draw()},"song-more");
 more.setAttribute("aria-label","More actions for "+s.title);
 if(s.stage==="mixing")r.append(el("small","","Mixing recordings…"));
 if(s.stage==="ready"){
  const actions=el("div","song-actions");
  const play=button("▶",()=>playSong(s),"song-play");play.setAttribute("aria-label","Play "+s.title);
  actions.append(play,button("Open folder",()=>send("folder",{path:s.path}),"song-secondary"),deleteButton(s));
  if(s.quality==="draft"){
   const renderActions=el("div","song-render-actions");
   renderActions.append(button("Render full quality",()=>rerender(s),"song-secondary"),more);
   actions.append(renderActions);
  }else actions.append(more);
  r.append(actions);
 }else{
  if(s.stage==="queued"&&s.quality!=="mix")r.append(button("Cancel",()=>send("cancel",{path:s.path})));
  if(s.stage==="stalled"){const quality=checked("quality");r.append(button("Synthesize "+quality,()=>rerender(s,quality)))}
  if(unfinishedStages.includes(s.stage))r.append(deleteButton(s));
  r.append(more);
 }
 if(visibleMenu===s.path){const m=el("div","menu");if(s.request)m.append(button("Reuse",()=>reuseSong(s)));
 if(s.stage==="ready"&&(s.quality==="mix"||s.request?.voice_assignments||s.request?.guidance?.mode==="layered"))m.append(button("Keep this voice",()=>send("artist_take",{path:s.path})));
 if(s.stage==="ready")m.append(button("Open folder",()=>send("folder",{path:s.path}),"voice-menu-action"),deleteButton(s,"voice-menu-action"));
 if(s.stage==="ready"&&s.quality==="draft")m.append(button("Render full quality",()=>rerender(s),"voice-menu-action"));
 if(s.score)m.append(button("View score",()=>{$("shownScore").value=s.score;show("scoreView")}));
 if(s.stage==="ready"&&s.quality!=="mix")m.append(button("Render again",()=>rerender(s)));wrap.append(m)}return wrap
}
click("copyScore",()=>navigator.clipboard.writeText($("shownScore").value));
function active(s){const a=el("article","active"),top=el("div","activeTop");top.append(el("div","tile","♬"),caption(s),button("×  Cancel",()=>send("cancel",{path:s.path})));a.append(top);
 const names=["planning","tokens","synth","decode"],step=names.indexOf(s.stage),bar=el("div","steps");
 ["Planning","Tokens","Synthesis","Render"].forEach((label,i)=>bar.append(el("div","stage "+(i<step?"past":i===step?"current":""),label)));
 const p=el("progress");p.max=1;if(s.fraction!=null)p.value=s.fraction;a.append(bar,el("small","",s.detail||s.stage),p);return a}
function draw(){
 const all=[...songs.values()],ongoing=all.filter(s=>["planning","tokens","synth","decode"].includes(s.stage)),queued=all.filter(s=>s.stage==="queued"||s.stage==="mixing"),done=ready(),other=all.filter(s=>unfinishedStages.includes(s.stage));
 $("activity").replaceChildren(...ongoing.map(active));$("queued").replaceChildren(...queued.map(row));$("completed").replaceChildren(...done.map(row));$("unfinished").replaceChildren(...other.map(row));
 $("otherGroup").hidden=!other.length;$("stopAll").hidden=!ongoing.length&&!queued.some(s=>s.quality!=="mix");
 $("queuedCount").textContent="("+queued.length+")";$("doneCount").textContent="("+done.length+")";if(!done.length)$("completed").append(el("p","hint","Finished songs appear here."));
}
function receive(m){
 switch(m.event){
 case "artists":case "artistTake":receiveArtists(m);break;
 case "artistError":artistError(m.message);break;
 case "artistSaved":if(m.dialog)close(m.dialog);break;
 case "state":updateState(m);break;
 case "library":{const seen=new Set(m.items.map(s=>s.path));for(const [p,s] of songs)if(["ready","stalled"].includes(s.stage)&&!seen.has(p))songs.delete(p);for(const s of m.items)if(!activeStages.includes(songs.get(s.path)?.stage))merge(s.path,s);updateScoreControls();draw();break}
 case "started":for(const s of m.songs)merge(s.path,{...s,title:m.title||songs.get(s.path)?.title,run:m.job,stage:"queued"});draw();break;
 case "stage":merge(m.path,{stage:m.stage,detail:m.detail,fraction:null});draw();if(m.stage==="ready")send("refresh");break;
 case "progress":merge(m.path,{fraction:m.fraction,detail:m.detail});draw();break;
 case "song":merge(m.path,m);break;
 case "songRemoved":songs.delete(m.path);releasePlayback(m.path);if(visibleMenu===m.path)visibleMenu="";updateScoreControls();draw();send("refresh");break;
 case "failed":if(m.path)merge(m.path,{stage:"failed",detail:m.message});draw();log(m.message);break;
 case "disconnected":for(const s of songs.values())if(activeStages.includes(s.stage)){s.stage="failed";s.detail="Worker stopped"}draw();lastPhone="";break;
 case "error":if(pendingWriter){const r=pendingWriter;pendingWriter=null;submitRequest(r)}notice(m.message);log(m.message);break;
 case "log":log(m.message);break;
 case "guidanceNotice":notice(m.message);log(m.message);break;
 case "download":$("setupStatus").textContent="Downloading models · "+(m.done/1e9).toFixed(2)+" / "+(m.total/1e9).toFixed(2)+" GB";break;
 case "setupDone":$("setupStatus").textContent=m.success?"Setup complete":"Setup stopped. See the activity log.";break;
 case "remote":$("phoneStatus").textContent=[m.name,m.detail||m.state].filter(Boolean).join(" · ");break;
 case "written":if(m.action==="title"&&pendingWriter){const r=pendingWriter;pendingWriter=null;r.title=words(m.text.split("\n")[0],8).slice(0,60);$("title").value=r.title;submitRequest(r);autoTitle=r.title;persist()}else if(m.action==="lyrics"){$("lyrics").value=m.text;updateVoiceLyrics();showVoiceEditor();persist()}break;
 case "abc":$("abc").value=m.text;$("abcOpen").checked=false;if($("cot").value==="off")$("cot").value="melody";acceptScore();setScoreEditor(true);persist();break;
 case "picked":source=m;$("sourceAudio").textContent=m.name;$("transStatus").textContent="";$("transScore").value="";$("continueHum").checked=m.hum;$("task").value=m.hum?"melody-vocal":"melody-full";$("startTrans").disabled=false;show("transcription");break;
 case "transcribe":if(source?.id!==m.id)break;$("transStatus").textContent=m.message||m.detail||m.stage;if(["failed","done","cancelled"].includes(m.stage)){transcriptionRunning=false;$("startTrans").disabled=false}if(m.abc)$("transScore").value=m.abc;break;
 }
}
// The native bridge calls only these fixed operations on Studio's own page.
function controlStudio(action, args) {
 if(action==="status"){
  const describe=({path,title,stage,detail,quality})=>({path,title,stage,detail,quality});
  return {connected:!!state.connected,title:$("title").value,style:$("style").value,
  input:"lyrics",sheet:legacySheet,lyrics:$("lyrics").value,abc:$("abc").value,scoreMode:activeScoreMode(),selection,playing:!audio.paused,
  assignVoices:$("assignVoices").checked,
  takes:[...songs.values()].map(describe)};
 }
 if(action==="set_song"||action==="set_sheet"){
  const titleChanged=args.title!==$("title").value;
  const sameSong=action==="set_song"&&!titleChanged;
  if(titleChanged){$("abc").value="";$("abcOpen").checked=false;$("instrumental").checked=false;$("cot").value="full"}
  if(args.abc!==undefined){$("abc").value=args.abc;$("abcOpen").checked=false;if(args.abc&&$("cot").value==="off")$("cot").value="full"}
  if(args.instrumental!==undefined)$("instrumental").checked=args.instrumental;
  $("title").value=args.title;$("style").value=args.style;
  legacySheet=action==="set_sheet"?args.sheet:"";
  $("lyrics").value=legacySheet?parseRehearsalSheet(legacySheet,state.cast).lyrics:args.lyrics;
  if(sameSong)updateVoiceLyrics();
  else{castBasis="";$("assignVoices").checked=false;resetVoiceEditor($("lyrics").value);}
  if(titleChanged||args.abc!==undefined)acceptScore();
  else applyStyleChange();
  showVoiceEditor();autoTitle="";persist();return {title:args.title};
 }
 if(action==="request")return formRequest();
 if(action==="voice_slices"){
  updateVoiceLyrics();
  const lyrics=lyricText(args.lyrics??voiceLyrics);
  const lines=lyricLines(lyrics), ranges=args.ranges??(args.lyrics===undefined?voiceRanges:emptyVoiceRanges(lines));
  return {lyrics,slices:voiceSlices(lines,ranges).map(({line,...slice})=>slice),
   words:lines.flatMap(line=>[...line.text.matchAll(lyricWord)].map(word=>word[0])),
   artists:voiceCatalog().map(({id,name,hasVoice,voiceLabel})=>({id,name,hasVoice,voiceLabel}))};
 }
 if(action==="assign_voices"){
  updateVoiceLyrics();
  const lyrics=lyricText(args.lyrics);
  if(lyrics!==(args.sourceLyrics??voiceLyrics))
   return {error:"The lyrics changed. Read the current lyric ranges again."};
  const lines=lyricLines(lyrics), count=lines.at(-1)?.end||0;
  try{
   const ranges=changeVoiceRanges(args.ranges??voiceRanges,args.assignments,count);
   if(args.sourceLyrics!==undefined)return {ranges};
   voiceRanges=ranges;$("assignVoices").checked=true;$("instrumental").checked=false;
   voiceSelection=args.assignments.at(-1)||voiceSelection;
   editingVoiceLyrics=false;showVoiceEditor();persist();return {ranges};
  }catch(error){return {error:error.message}}
 }
 if(action==="reuse_take"){
  const take=songs.get(args.path);
  if(!take?.request||take.stage!=="ready")return {error:"Choose a completed take."};
  reuseSong(take);return {title:take.title};
 }
 if(action==="guidance"){
  return parseRehearsalSheet(args.sheet??(legacySheet||$("lyrics").value),args.catalog??state.cast);
 }
 if(action==="open_artists"){
  show("artists");send("artists",args);return {selected:args.selected};
 }
 if(action==="play_voice"){playVoiceSample(args.sample);return {sample:args.sample}}
 if(action==="release_voice"){releaseArtistAudio(artistMedia(args.sample));return {}}
 if(action==="pause"){audio.pause();$("voiceSample").pause();return {playing:false}}
 if(action==="play"){
  const song=songs.get(args.path);
  if(!song?.url||song.stage!=="ready")return {error:"Choose a completed take."};
  if(selection===song.path)audio.currentTime=0;
  audio.loop=false;$("repeat").classList.remove("on");playSong(song,true);return {path:song.path};
 }
}
window.chrome?.webview?.addEventListener("message",e=>receive(e.data));
document.addEventListener("DOMContentLoaded",()=>{draw();send("init")});
