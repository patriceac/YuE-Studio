using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

sealed partial class Studio
{
    static readonly JsonSerializerOptions ArtistJson = new(JsonSerializerDefaults.Web);
    const string RetiredAudition = "audition-retired";
    ArtistLibrary? artistLibrary;
    ArtistLibrary Artists => artistLibrary ??= new ArtistLibrary(root);

    async Task<JsonNode> ArtistCommand(string action, JsonObject args)
    {
        switch (action) {
            case "studio_artists": return JsonSerializer.SerializeToNode(Artists.Entries, ArtistJson)!;
            case "studio_save_artist":
                return ArtistChanged(Artists.Save(S(args,"id"),S(args,"name"),S(args,"kind"),
                    S(args,"voice_type"),S(args,"description"),
                    args["members"]?.AsArray().Select(n=>n!.GetValue<string>()).ToArray() ?? []));
            case "studio_artist_photo": return ArtistChanged(Artists.SetPhoto(S(args,"artist"),S(args,"path")));
            case "studio_set_active_voice": return ArtistChanged(Artists.SetActive(S(args,"artist"),S(args,"version")));
            case "studio_delete_voice": {
                var owner=Artists.Find(S(args,"artist"));
                var version=S(args,"version");
                if (string.IsNullOrWhiteSpace(version)) throw new ArgumentException("Select a voice version.");
                var voiceToDelete=Artists.Voice(owner,version,includeDeleted:true);
                await PageControl("release_voice",new JsonObject { ["sample"]=voiceToDelete.Sample });
                if (voiceToDelete.Reference is not null) RequireIdle();
                try {
                    if (voiceToDelete.SourceTake is string source && File.Exists(source) &&
                        source.StartsWith(Library+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase)) {
                        var folder=SongDeletion.LibraryFolder(Library,SongDir(source));
                        if (ReadJson(folder,"request.json")["artist_audition"] is JsonObject)
                            File.WriteAllText(Path.Combine(folder,RetiredAudition),"");
                    }
                    return ArtistChanged(Artists.DeleteVoice(owner.Id,version));
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) {
                    ArtistChanged(Artists.Find(owner.Id));
                    throw;
                }
            }
            case "studio_discard_artist_audition": {
                var path=Path.GetFullPath(S(args,"path"));
                var folder=SongDeletion.LibraryFolder(Library,SongDir(path));
                if (pendingSubmits > 0 || working.Contains(path))
                    throw new InvalidOperationException("Wait for the queue update or cancel this audition before deleting it.");
                if (ReadJson(folder,"request.json")["artist_audition"] is not JsonObject audition ||
                    S(audition,"artist")!=S(args,"artist"))
                    throw new ArgumentException("Choose an audition from this artist.");
                if (Artists.Entries.SelectMany(entry=>entry.Voices).Any(v=>
                    string.Equals(v.SourceTake,path,StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("Delete the saved voice from its version list.");
                Directory.Delete(folder,recursive:true);
                SongDeletion.RemoveEmptyRun(folder);
                Post(new { @event="songRemoved", path });
                return new JsonObject { ["path"]=path };
            }
            case "studio_generate_artist_audition":
                return await SubmitControl(ArtistAudition.Request(Artists.Find(S(args,"artist")),S(args,"label").Trim(),S(args,"direction")));
            case "studio_save_voice": return SaveArtistVoice(args);
            case "studio_open_artists":
                var selected=S(args,"artist");
                return await PageControl("open_artists",new JsonObject { ["selected"]=selected.Length==0 ? "" : Artists.Find(selected).Id });
            case "studio_play_voice":
                var artist=Artists.Find(S(args,"artist"));
                var voice=Artists.Voice(artist,S(args,"version"));
                return await PageControl("play_voice",new JsonObject { ["sample"]=voice.Sample });
            default: throw new ArgumentException("Unknown artist library operation.");
        }
    }

    JsonNode ArtistChanged(ArtistEntry entry)
    {
        State();
        Post(new { @event="artists", entries=JsonSerializer.SerializeToNode(Artists.Entries,ArtistJson), selected=entry.Id });
        return JsonSerializer.SerializeToNode(entry,ArtistJson)!;
    }

    JsonArray TakeTracks(string path, out string folder)
    {
        folder=SongDeletion.CompletedFolder(Library,SongDir(path));
        return ReadJson(folder,"layers.json")["tracks"]?.AsArray()
            ?? throw new ArgumentException("Choose a layered rehearsal take.");
    }

    JsonNode SaveArtistVoice(JsonObject args)
    {
        var artist=Artists.Find(S(args,"artist"));
        if (artist.Kind != "artist") throw new ArgumentException("Choose an individual artist.");
        var label=S(args,"label");
        var activate=args["activate"]?.GetValue<bool>() ?? false;
        var importedSample=S(args,"sample");
        var importedReference=S(args,"reference");
        if (importedSample.Length>0 || importedReference.Length>0) {
            if (importedSample.Length==0 || importedReference.Length==0 || S(args,"source").Length>0)
                throw new ArgumentException("Supply both a singing sample and its voice reference, or choose a saved take.");
            return ArtistChanged(Artists.SaveVoice(artist.Id,label,S(args,"variant"),S(args,"language"),
                importedSample,activate,reference:importedReference));
        }
        if (S(args,"source").Length>0) {
            var source=S(args,"source");
            var songFolder=SongDeletion.CompletedFolder(Library,SongDir(source));
            if (ReadJson(songFolder,"request.json")["artist_audition"] is JsonObject audition) {
                if (S(audition,"artist")!=artist.Id) throw new ArgumentException("Save this audition to the artist it was rendered for.");
                ArtistAudition.RequireFull(ReadJson(songFolder,"result.json"));
                if (File.Exists(Path.Combine(songFolder,RetiredAudition)) ||
                    artist.Voices.Any(v=>string.Equals(v.SourceTake,source,StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("This audition is no longer available to keep.");
                // A dry solo audition can serve as both the listening sample and conditioning reference.
                var saved=Artists.SaveVoice(artist.Id,label,artist.VoiceType=="male" ? "m3" : "f3","fr",
                    source,activate,sourceTake:source,reference:source);
                Scan();
                return ArtistChanged(saved);
            }
            var tracks=TakeTracks(source,out var folder);
            var track=tracks.FirstOrDefault(n=>S(n!.AsObject(),"name")==S(args,"track"))?.AsObject()
                ?? throw new ArgumentException("Choose a vocal track.");
            var guide=track["guide"]?.AsObject() ?? throw new ArgumentException("Choose a track with a reusable guide voice.");
            var file=S(track,"path");
            if (Path.GetFileName(file)!=file) throw new ArgumentException("Invalid track filename.");
            var variantUsed=guide["voice"]?.GetValue<string>() ?? "f3";
            var languageUsed=guide["language"]?.GetValue<string>() ?? "fr";
            string? reference=null;
            if (track["artist_voice"] is JsonObject cast && S(cast,"engine")=="seed-vc-singing-v1") {
                var performer=Artists.Find(S(cast,"artist"));
                reference=Artists.VoiceReference(Artists.Voice(performer,S(cast,"version")));
            }
            return ArtistChanged(Artists.SaveVoice(artist.Id,label,variantUsed,languageUsed,Path.Combine(folder,file),activate,
                S(args,"source"),S(args,"track"),reference));
        }

        throw new ArgumentException("Generate a High quality audition or import an existing recording with its reference.");
    }

    void BindArtistVoices(JsonObject args)
    {
        if (args["tracks"] is not JsonArray tracks) return;
        foreach (var track in tracks.OfType<JsonObject>()) {
            var key=S(track,"artist");
            track.Remove("artist_voice");
            track.Remove("singing_reference");
            if (key.Length==0 && track["notes"] is JsonArray && track["voice"]==null)
                key=Artists.Entries.FirstOrDefault(e=>e.Kind=="artist" &&
                    e.Name.Equals(S(track,"name"),StringComparison.OrdinalIgnoreCase))?.Id ?? "";
            if (key.Length==0) continue;
            if (track["notes"] is not JsonArray || track["path"]!=null || track["voice"]!=null)
                throw new ArgumentException("Use notes with a saved artist voice. Replace any manual voice override.");
            var artist=Artists.Find(key);
            BindVoice(track,artist,Artists.Voice(artist,S(track,"voice_version")));
        }
    }

    void BindVoice(JsonObject track, ArtistEntry artist, SavedVoice voice)
    {
        if (voice.Engine=="seed-vc-singing-v1") track["singing_reference"]=Artists.VoiceReference(voice);
        else if (voice.Engine!="espeak-praat-v1") throw new ArgumentException("This saved voice needs a different renderer.");
        track["voice"]=voice.Variant;
        track["language"]=voice.Language;
        if (string.IsNullOrWhiteSpace(S(track,"name"))) track["name"]=artist.Name;
        track["artist_voice"]=new JsonObject { ["artist"]=artist.Id, ["name"]=artist.Name,
            ["version"]=voice.Id, ["label"]=voice.Label, ["engine"]=voice.Engine };
    }

    void BindCompositionCast(JsonObject request)
    {
        request.Remove("cast_voices");
        if (request["voice_assignments"] is not JsonArray ranges) return;
        if (request["instrumental"]?.GetValue<bool>()==true)
            throw new ArgumentException("Turn off Assign voices to queue an instrumental take.");
        var cast=new JsonArray();
        var labels=new List<string>();
        foreach (var id in VoiceArtistIds(ranges)) {
            var artist=Artists.Find(id);
            if (artist.Kind!="artist") throw new ArgumentException($"Choose individual singers for {artist.Name}.");
            var voice=Artists.CompositionVoice(artist);
            var track=new JsonObject();
            BindVoice(track,artist,voice);
            track["voice_type"]=artist.VoiceType;
            track["artist_voice"]!["selection"]=artist.ActiveVoice==voice.Id ? "active" : "take";
            cast.Add(track);
            labels.Add(artist.Name+" · "+voice.Label);
        }
        if (cast.Count==0) throw new ArgumentException("Choose a singer for at least one slice.");
        if (cast.Any(t=>t!["singing_reference"]!=null) && !File.Exists(Path.Combine(root,"singing-converter.json")))
            throw new InvalidOperationException("Set up the local singing converter to use these artist recordings.");
        request["cast_voices"]=cast;
        Post(new { @event="guidanceNotice", message="Singing this take: "+string.Join(", ",labels) });
    }

    static IEnumerable<string> VoiceArtistIds(JsonArray ranges) =>
        ranges.SelectMany(n=>n?["artists"] is JsonArray singers ? singers : throw new ArgumentException("Choose singers for every lyric slice."))
              .Select(n=>n?.GetValue<string>() ?? throw new ArgumentException("Choose a saved artist.")).Distinct();
}
