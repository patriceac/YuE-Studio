const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const context=vm.createContext({});
vm.runInContext(readFileSync(require.resolve("../app/Windows/web/voice-ranges.js"),"utf8"),context);
const {lyricLines,emptyVoiceRanges,changeVoiceRanges,voiceSlices,rebaseVoiceRanges,voiceRevision}=context;

test("exact word ranges split a lyric line and repeated text stays addressable",()=>{
  const lines=lyricLines("[First chorus]\nJe connais la route les yeux ferme\u0301s.\n[Outro]\nles yeux fermés.");
  const cast=changeVoiceRanges(emptyVoiceRanges(lines),[
    {start:0,end:4,artists:["lena","kay"]},{start:4,end:7,artists:["lena","kay","jun","sen"]},
    {start:7,end:10,artists:["lena"]}
  ],10);
  const changed=changeVoiceRanges(cast,[{start:4,end:7,artists:["lena","kay"]}],10);
  const rows=voiceSlices(lines,changed);
  assert.deepEqual(Array.from(rows,r=>r.text),["Je connais la route","les yeux fermés.","les yeux fermés."]);
  assert.deepEqual(rows[1].artists,["lena","kay"]);
  assert.deepEqual(rows[2].artists,["lena"]);
  assert.throws(()=>changeVoiceRanges(changed,[{start:2,end:6,artists:[]},{start:5,end:7,artists:[]}],10),/non-overlapping/);
});

test("changed words need an assignment and a singer edit can reuse saved music",()=>{
  const lyrics="Find my way\nWait for me", next="Now find my way\nWait for me";
  const lines=lyricLines(lyrics);
  const ranges=changeVoiceRanges(emptyVoiceRanges(lines),[{start:0,end:6,artists:["lena"]}],6);
  const rebased=rebaseVoiceRanges(lines,lyricLines(next),ranges);
  assert.equal(rebased[0].artists,null);
  assert.deepEqual(rebased[1].artists,["lena"]);
  const req={lyrics,quality:"full",voice_assignments:ranges,style:"Pop",seed:3,batch:1,abc:"",abc_open:false,cot:"full"};
  const take={quality:"full",request:req};
  assert.equal(voiceRevision(take,{...req,voice_assignments:[{start:0,end:6,artists:["jun"]}]}),true);
  assert.equal(voiceRevision(take,{...req,lyrics:next}),false);
  const recorded={...take,request:{...req,voice_versions:[{artist:"lena"}]}};
  assert.equal(context.missingTakeSinger(recorded,ranges),undefined);
  assert.equal(context.missingTakeSinger(recorded,[{start:0,end:6,artists:["jun"]}]),"jun");
});
