"use strict";

const artistMedia = name => "https://artists.yue.local/" + encodeURIComponent(name);
let artistEntries = [], artistSelection = "", voiceSelection = "", editingArtist = "", voiceSource = "";

function portrait(entry) {
  if (!entry.photo) return el("span", "artist-initial", entry.name.slice(0, 1));
  const img = el("img", "artist-portrait");
  img.alt = "";
  img.src = artistMedia(entry.photo);
  img.onerror = () => img.replaceWith(el("span", "artist-initial", entry.name.slice(0, 1)));
  return img;
}

function selectArtist(id) {
  $("voiceSample").pause();
  artistSelection = id;
  voiceSelection = "";
  renderArtists();
  $("artistList").querySelector('[aria-pressed="true"]')?.focus();
}

function playVoiceSample(sample) {
  audio.pause();
  $("voiceSample").src = artistMedia(sample);
  $("voiceSample").play().catch(error => notice(error.message));
}

function renderArtists() {
  const list = $("artistList");
  const detail = $("artistDetail");
  list.replaceChildren();
  detail.replaceChildren();
  const entry = artistEntries.find(item => item.id === artistSelection);
  const sorted = [...artistEntries].sort((a,b) => Number(b.kind === "group") - Number(a.kind === "group"));
  for (const artist of sorted) {
    const row = button("", () => selectArtist(artist.id), "artist-row");
    row.setAttribute("aria-pressed", artist.id === artistSelection);
    row.append(portrait(artist), el("span", "", artist.name));
    list.append(row);
  }
  if (!entry) {
    detail.append(el("p", "hint artist-empty", "Add an artist or group to start your library."));
    return;
  }
  const header = el("div", "artist-hero");
  const info = el("div", "artist-info");
  info.append(el("h3", "", entry.name));
  const groups = artistEntries.filter(group => group.members.includes(entry.id)).map(group => group.name);
  if (groups.length) info.append(el("p", "artist-group", groups.join(" · ")));
  info.append(button(entry.photo ? "Change photo" : "Choose photo", () => send("artist_photo", {artist:entry.id})));
  header.append(portrait(entry), info);
  const fields = el("dl", "artist-metadata");
  const addField = (label, text) => fields.append(el("dt", "", label), el("dd", "", text));
  const actions = el("div", "artist-actions");
  actions.append(button(entry.kind === "group" ? "Edit group" : "Edit artist", () => openArtistEditor(entry)));
  detail.append(header);
  if (entry.kind === "group") {
    if (entry.description) addField("Description", entry.description);
    detail.append(fields);
    const members = el("div", "artist-member-list");
    members.append(el("h4", "", "Members"));
    for (const member of artistEntries.filter(item => entry.members.includes(item.id))) {
      const row = button("", () => selectArtist(member.id), "artist-row");
      row.append(portrait(member), el("span", "", member.name));
      members.append(row);
    }
    if (!entry.members.length) members.append(el("p", "hint", "No members yet."));
    detail.append(members);
  } else {
    addField("Voice type", {female:"Female", male:"Male"}[entry.voiceType] || "Unspecified");
    addField("Voice description", entry.description || "—");
    detail.append(fields);
    const voices = el("div", "artist-voices");
    const ordered = entry.voices.filter(voice => !voice.deleted).sort((a,b) => Number(b.engine === "seed-vc-singing-v1") - Number(a.engine === "seed-vc-singing-v1"));
    const voice = ordered.find(item => item.id === (voiceSelection || entry.activeVoice)) || ordered[0];
    if (voice) {
      if (ordered.length > 1) {
        const picker = el("select");
        picker.setAttribute("aria-label", "Voice version");
        for (const item of ordered)
          picker.add(new Option(item.label + (item.id === entry.activeVoice ? " · Active" : ""), item.id));
        picker.value = voice.id;
        picker.onchange = () => { voiceSelection = picker.value; renderArtists(); $("artistDetail").querySelector("select")?.focus(); };
        voices.append(picker);
      } else voices.append(el("span", "", (voice.engine === "seed-vc-singing-v1" ? "Singing voice · " : "Guide voice · ") + voice.label + (voice.id === entry.activeVoice ? " · Active" : "")));
      voices.append(button("▶ Play sample", () => playVoiceSample(voice.sample), "accent"));
      if (voice.id !== entry.activeVoice)
        voices.append(button("Use this voice", () => send("artist_command", {action:"studio_set_active_voice",artist:entry.id,version:voice.id})));
      voices.append(button("Delete voice", () => askDeleteVoice(entry,voice), "artist-delete"));
    } else voices.append(el("span", "hint", "No saved voice yet."));
    detail.append(voices);
    const deleted = entry.voices.filter(voice => voice.deleted);
    if (deleted.length) {
      const trash = el("details","artist-trash");
      trash.append(el("summary","","Deleted voices"));
      for (const voice of deleted) {
        const row = el("div","artist-trash-row");
        row.append(el("span","",voice.label),button("Restore", () => send("artist_command",
          {action:"studio_restore_voice",artist:entry.id,version:voice.id})));
        trash.append(row);
      }
      detail.append(trash);
    }
    actions.append(button("Add voice version", () => openVoiceEditor(entry)));
  }
  detail.append(actions);
}

function askDeleteVoice(artist,voice) {
  $("deleteVoicePrompt").textContent = "Move ‘"+voice.label+"’ by "+artist.name+" to Deleted voices?";
  $("confirmDeleteVoice").onclick = () => {
    $("voiceSample").pause();
    send("artist_command", {action:"studio_delete_voice",dialog:"deleteVoice",artist:artist.id,version:voice.id});
  };
  show("deleteVoice");
}

function artistEditorType() {
  const group = $("entryKind").value === "group";
  $("voiceTypeField").hidden = group;
  $("memberFields").hidden = !group;
  $("artistDescText").textContent = group ? "Description" : "Voice description";
}

function openArtistEditor(entry) {
  editingArtist = entry?.id || "";
  $("editArtistTitle").textContent = entry ? "Edit " + entry.name : "Add artist or group";
  $("entryKind").value = entry?.kind || "artist";
  $("entryKind").disabled = !!entry;
  $("artistName").value = entry?.name || "";
  $("artistDescription").value = entry?.description || "";
  $("artistVoiceType").value = entry?.voiceType || "";
  $("artistMembers").replaceChildren(...artistEntries.filter(item => item.kind === "artist").map(item => {
    const label = el("label"), box = el("input");
    box.type = "checkbox"; box.value = item.id; box.checked = entry?.members.includes(item.id) || false;
    label.append(box, item.name);
    return label;
  }));
  artistEditorType();
  show("editArtist");
  $("artistName").focus();
}

function openVoiceEditor(entry, source = "", tracks = [], audition = null) {
  const options = artistEntries.filter(item => item.kind === "artist");
  if (!options.length || (source && !audition && !tracks.length)) {
    notice(options.length ? "This take has no reusable guide voices." : "Add an artist first.");
    return;
  }
  voiceSource = source;
  $("editVoiceTitle").textContent = source ? "Keep this voice" : "Add voice version";
  $("voiceArtistField").hidden = !source || !!audition;
  $("voiceTrackField").hidden = !source || !!audition;
  $("voiceDirectionField").hidden = !!source;
  $("voiceQuality").hidden = !!source;
  $("voiceDirection").value = "";
  $("voiceTrack").replaceChildren(...tracks.map(name => new Option(name, name)));
  $("voiceArtist").replaceChildren(...options.map(item => new Option(item.name, item.id)));
  const target = entry || options.find(item => tracks.includes(item.name)) || options[0];
  $("voiceArtist").value = target.id;
  if (tracks.includes(target.name)) $("voiceTrack").value = target.name;
  $("voiceLabel").value = audition?.label || "Version " + (target.voices.length + 1);
  $("saveVoice").textContent = source ? "Save version" : "Generate audition";
  $("saveVoice").disabled = false;
  show("editVoice");
}

function receiveArtists(msg) {
  artistEntries = msg.entries;
  if (msg.event === "artistTake") {
    openVoiceEditor(artistEntries.find(entry => entry.id === msg.audition?.artist), msg.path, msg.tracks, msg.audition);
    return;
  }
  artistSelection = msg.selected || artistSelection || artistEntries[0]?.id || "";
  voiceSelection = "";
  renderArtists();
}

function artistError(message) {
  $("saveVoice").disabled = false;
  notice(message);
}

click("artistsBtn", () => { show("artists"); send("artists"); });
click("closeArtists", () => close("artists"));
listen("artists", "close", () => $("voiceSample").pause());
audio.addEventListener("play", () => $("voiceSample").pause());
click("addArtist", () => openArtistEditor(null));
listen("entryKind", "change", artistEditorType);
listen("artistForm", "submit", event => {
  event.preventDefault();
  const kind = $("entryKind").value;
  send("artist_command", {action:"studio_save_artist",dialog:"editArtist",id:editingArtist,name:$("artistName").value,kind,
    voice_type:kind === "artist" ? $("artistVoiceType").value : "",description:$("artistDescription").value,
    members:kind === "group" ? [...$("artistMembers").querySelectorAll(":checked")].map(box => box.value) : []});
});
listen("artistVoiceForm", "submit", event => {
  event.preventDefault();
  $("saveVoice").disabled = true;
  send("artist_command", {action:voiceSource ? "studio_save_voice" : "studio_generate_artist_audition",dialog:"editVoice",
    artist:$("voiceArtist").value,label:$("voiceLabel").value,
    ...(voiceSource ? {source:voiceSource,track:$("voiceTrack").value} : {direction:$("voiceDirection").value})});
});
