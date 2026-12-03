using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

sealed partial class Studio
{
    static readonly JsonSerializerOptions ArtistJson = new(JsonSerializerDefaults.Web);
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
            case "studio_delete_voice":
                return ArtistChanged(Artists.SetDeleted(S(args,"artist"),S(args,"version"),delete:true));
            case "studio_restore_voice":
                return ArtistChanged(Artists.SetDeleted(S(args,"artist"),S(args,"version"),delete:false));
            case "studio_save_voice": return await SaveArtistVoice(args);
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

    async Task<JsonNode> SaveArtistVoice(JsonObject args)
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
            var tracks=TakeTracks(S(args,"source"),out var folder);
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
                reference=Artists.VoiceReference(Artists.Voice(performer,S(cast,"version"),includeDeleted:true));
            }
            return ArtistChanged(Artists.SaveVoice(artist.Id,label,variantUsed,languageUsed,Path.Combine(folder,file),activate,
                S(args,"source"),S(args,"track"),reference));
        }

        string variant=S(args,"variant"), language=S(args,"language");
        if (!File.Exists(Python)) throw new InvalidOperationException("Install the Studio runtime first.");
        if (string.IsNullOrWhiteSpace(label) || variant.Length==0 || language.Length==0)
            throw new ArgumentException("Enter a label, voice variant and language.");
        var temp=Path.Combine(root,"tmp");
        Directory.CreateDirectory(temp);
        var sample=Path.Combine(temp,Guid.NewGuid().ToString("N")+".flac");
        var start=new ProcessStartInfo(Python) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true,
            StandardErrorEncoding=Encoding.UTF8};
        foreach (var arg in new[]{Tool("rehearsal_voice"),sample,variant,language}) start.ArgumentList.Add(arg);
        start.Environment["PYTHONUTF8"]="1";
        try {
            using var process=Process.Start(start)!;
            var stderr=process.StandardError.ReadToEndAsync();
            try { await process.WaitForExitAsync(controlClosed.Token); }
            catch(OperationCanceledException) { StopProcess(process); throw; }
            var error=await stderr;
            if (process.ExitCode!=0) throw new InvalidOperationException(error.Trim());
            return ArtistChanged(Artists.SaveVoice(artist.Id,label,variant,language,sample,activate));
        } finally { File.Delete(sample); }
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
            var voice=Artists.Voice(artist,S(track,"voice_version"));
            if (voice.Engine=="seed-vc-singing-v1") track["singing_reference"]=Artists.VoiceReference(voice);
            else if (voice.Engine!="espeak-praat-v1") throw new ArgumentException("This saved voice needs a different renderer.");
            track["voice"]=voice.Variant;
            track["language"]=voice.Language;
            if (string.IsNullOrWhiteSpace(S(track,"name"))) track["name"]=artist.Name;
            track["artist_voice"]=new JsonObject { ["artist"]=artist.Id, ["name"]=artist.Name,
                ["version"]=voice.Id, ["label"]=voice.Label, ["engine"]=voice.Engine };
        }
    }
}
