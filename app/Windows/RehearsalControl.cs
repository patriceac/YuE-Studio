using System.Diagnostics;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

sealed partial class Studio
{
    const string ControlPipe = "YuEStudio.Rehearsal.v1";
    readonly CancellationTokenSource controlClosed = new();

    // Only the signed-in Windows user can connect. All Studio state belongs to the UI thread.
    async Task ListenForControl()
    {
        var token = controlClosed.Token;
        while (!token.IsCancellationRequested) {
            try {
                var pipe = new NamedPipeServerStream(ControlPipe, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                try { await pipe.WaitForConnectionAsync(token); }
                catch { pipe.Dispose(); throw; }
                _ = HandleConnection(pipe,token);
            } catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
        }
    }

    async Task HandleConnection(NamedPipeServerStream pipe, CancellationToken token)
    {
        using (pipe) {
            try {
                using var reader = new StreamReader(pipe, Encoding.UTF8, leaveOpen:true);
                using var writer = new StreamWriter(pipe, new UTF8Encoding(false), leaveOpen:true) { AutoFlush=true };
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(TimeSpan.FromSeconds(15));
                var line = await reader.ReadLineAsync(timeout.Token);
                if (line == null) return;
                JsonObject reply;
                try {
                    var call = JsonNode.Parse(line)!.AsObject();
                    var result = await Control(S(call,"tool"), call["arguments"]?.AsObject() ?? new());
                    reply = new JsonObject { ["result"]=result };
                } catch (Exception ex) { reply = new JsonObject { ["error"]=ex.Message }; }
                await writer.WriteLineAsync(reply.ToJsonString());
            } catch (Exception ex) when (ex is IOException or OperationCanceledException or ObjectDisposedException) {
                return;
            }
        }
    }

    async Task<JsonObject> PageControl(string operation, JsonObject? args = null)
    {
        var result = await web.ExecuteScriptAsync("controlStudio(" + JsonSerializer.Serialize(operation) + "," +
            (args?.ToJsonString() ?? "{}") + ")");
        var value = JsonNode.Parse(result)?.AsObject() ?? throw new InvalidOperationException("Studio is opening. Retry in a moment.");
        if (value["error"] != null) throw new InvalidOperationException(S(value,"error"));
        return value;
    }

    readonly Dictionary<string,TaskCompletionSource<JsonNode>> submissions = new();

    async Task<JsonNode> SubmitControl(JsonObject request)
    {
        var id=Guid.NewGuid().ToString("N");
        request["control_id"]=id;
        var submitted=new TaskCompletionSource<JsonNode>(TaskCreationOptions.RunContinuationsAsynchronously);
        submissions.Add(id,submitted);
        try {
            await Command(request);
            return await submitted.Task.WaitAsync(TimeSpan.FromSeconds(25),controlClosed.Token);
        } finally { submissions.Remove(id); }
    }

    async Task<JsonNode> Control(string tool, JsonObject args)
    {
        switch (tool) {
            case "studio_status": return await PageControl("status");
            case "studio_score":
                if (S(args,"action") is not ("generate" or "inspect" or "take" or "sketch" or "transpose" or "tempo"
                    or "key" or "meter" or "note" or "chord" or "duplicate" or "delete" or "replace"))
                    throw new ArgumentException("Choose a score operation.");
                return await ScoreOperation(args);
            case "studio_set_song":
                foreach (var key in new[]{"lyrics","title","style"})
                    if (string.IsNullOrWhiteSpace(S(args,key)) &&
                        !(key=="lyrics" && args["instrumental"]?.GetValue<bool>()==true))
                        throw new ArgumentException($"Supply {key}.");
                return await PageControl("set_song",args);
            case "studio_open_take":
                SongDeletion.CompletedFolder(Library,SongDir(S(args,"path")));
                return await PageControl("reuse_take",args);
            case "studio_voice_slices": {
                var source=S(args,"source");
                if (source.Length==0) return await PageControl("voice_slices");
                var saved=VoiceTake(source);
                return await PageControl("voice_slices",new JsonObject { ["lyrics"]=saved["lyrics"]!.DeepClone(),
                    ["ranges"]=saved["voice_assignments"]!.DeepClone() });
            }
            case "studio_assign_voices": return await AssignVoices(args);
            case "studio_guidance": return await PageControl("guidance",args);
            case "studio_set_sheet":
                foreach (var key in new[]{"sheet","title","style"})
                    if (string.IsNullOrWhiteSpace(S(args,key))) throw new ArgumentException($"Supply {key}.");
                return await PageControl("set_sheet",args);
            case "studio_generate":
                if (!connected) throw new InvalidOperationException("Wait for the local generator to connect.");
                var request = await PageControl("request",new JsonObject { ["validate"]=true });
                if (string.IsNullOrWhiteSpace(S(request,"style")) ||
                    (!(request["instrumental"]?.GetValue<bool>() ?? false) &&
                     !S(request,"lyrics").Split('\n').Any(line=>line.Trim().Length>0 && !line.TrimStart().StartsWith('['))))
                    throw new ArgumentException("Enter a style and lyrics or choose Instrumental.");
                request["cmd"]="generate";
                if (args["quality"] != null) {
                    var quality=S(args,"quality");
                    if(quality is not ("draft" or "full")) throw new ArgumentException("Choose draft or full.");
                    if (quality!=S(request,"quality")) request.Remove("voice_source");
                    request["quality"]=quality;
                }
                return await SubmitControl(request);
            case "studio_render":
                var renderFolder=SongDeletion.CompletedFolder(Library,SongDir(S(args,"path")));
                if (!File.Exists(Path.Combine(renderFolder,"semantic.npy"))) throw new ArgumentException("Select a saved YuE generation.");
                return await SubmitControl(new JsonObject { ["cmd"]="render", ["path"]=S(args,"path"), ["quality"]="full", ["engines"]="gpu" });
            case "studio_play": return await PageControl("play",args);
            case "studio_pause": return await PageControl("pause");
            case "studio_take":
                var folder=SongDeletion.CompletedFolder(Library,SongDir(S(args,"path")));
                return new JsonObject { ["request"]=ReadJson(folder,"request.json"), ["result"]=ReadJson(folder,"result.json"),
                    ["layers"]=ReadJson(folder,"layers.json") };
            case "studio_mix":
            case "studio_move_entrance":
            case "studio_apply_sheet":
                if (tool!="studio_mix") {
                    var sourceFolder=SongDeletion.CompletedFolder(Library,SongDir(S(args,"source")));
                    if (!File.Exists(Path.Combine(sourceFolder,"layers.json"))) throw new ArgumentException("Choose a layered take.");
                    if (ReadJson(sourceFolder,"request.json")["voice_assignments"] is JsonArray)
                        throw new ArgumentException("Use studio_assign_voices to select the lyric range and the singers for this take.");
                    if (tool=="studio_apply_sheet") {
                        var open=await PageControl("request");
                        if (!args.ContainsKey("sheet")) args["sheet"]=S(await PageControl("status"),"sheet") is {Length:>0} sheet ? sheet : S(open,"lyrics");
                        if (!args.ContainsKey("title")) args["title"]=S(open,"title");
                        args["apply_sheet"]=true;
                        var prior=ReadJson(sourceFolder,"request.json");
                        var authored=prior["rehearsal_sheet"] ?? prior["authored_lyrics"] ?? prior["lyrics"];
                        args["source_lyrics"]=(await PageControl("guidance",new JsonObject {["sheet"]=authored?.DeepClone()}))["lyrics"]?.DeepClone();
                    }
                }
                else {
                    if (args.ContainsKey("source")) throw new ArgumentException("Use studio_move_entrance for a revision.");
                    BindArtistVoices(args);
                }
                var catalog=JsonSerializer.SerializeToNode(GuidanceCatalog())!.AsArray();
                var parts=tool=="studio_mix" ? args["tracks"]?.AsArray() :
                    ReadJson(SongDir(S(args,"source")),"layers.json")["tracks"]?.AsArray();
                if (parts==null) throw new ArgumentException("Supply aligned rehearsal tracks.");
                foreach (var part in parts.OfType<JsonObject>()) {
                    var label=S(part,"name");
                    if (label.Length>0 && !catalog.Any(a=>S(a!.AsObject(),"name").Equals(label,StringComparison.OrdinalIgnoreCase)))
                        catalog.Add(new JsonObject {["name"]=label,["kind"]="track"});
                }
                var compiled=await PageControl("guidance",new JsonObject {["sheet"]=S(args,"sheet"), ["catalog"]=catalog});
                args["guidance"]=compiled;
                return await MixRehearsal(args);
            case "studio_artists": case "studio_save_artist": case "studio_artist_photo":
            case "studio_save_voice": case "studio_set_active_voice": case "studio_play_voice": case "studio_open_artists":
            case "studio_delete_voice":
                return await ArtistCommand(tool,args);
            default: throw new ArgumentException("Unknown Studio tool.");
        }
    }

    JsonObject VoiceTake(string source)
        => VoiceTake(source,out _);

    JsonObject VoiceTake(string source, out string folder)
    {
        folder=SongDeletion.CompletedFolder(Library,SongDir(source));
        var take=ReadJson(folder,"request.json");
        if (take["voice_assignments"] is not JsonArray || !File.Exists(Path.Combine(folder,"layers.json")))
            throw new ArgumentException("Choose a take rendered with Assign voices.");
        return take;
    }

    async Task<JsonNode> AssignVoices(JsonObject args)
    {
        if (args["lyrics"] is not JsonValue || args["assignments"] is not JsonArray changes || changes.Count==0)
            throw new ArgumentException("Read the lyric ranges and supply the lyrics and ranges to change.");
        foreach (var change in changes.OfType<JsonObject>()) {
            if (change["artists"] is not JsonArray names) throw new ArgumentException("Choose a singer list for every selected range.");
            var ids=names.SelectMany(n=>Artists.SingerIds(n!.GetValue<string>())).Distinct();
            change["artists"]=new JsonArray(ids.Select(id=>(JsonNode?)JsonValue.Create(id)).ToArray());
        }
        var source=S(args,"source");
        if (source.Length==0) return await PageControl("assign_voices",args);
        var take=VoiceTake(source);
        args["sourceLyrics"]=take["lyrics"]!.DeepClone();
        args["ranges"]=take["voice_assignments"]!.DeepClone();
        var updated=await PageControl("assign_voices",args);
        return await MixVoiceEdit(source,S(args,"title"),S(take,"lyrics"),updated["ranges"]!);
    }

    Task<JsonNode> MixVoiceEdit(string source, string title, string lyrics, JsonNode ranges)
    {
        var take=VoiceTake(source,out var folder);
        if (S(take,"lyrics")!=lyrics) throw new ArgumentException("The scored lyrics changed. Queue a new performance.");
        if (ranges is not JsonArray assignments) throw new ArgumentException("Choose singers for every lyric slice.");
        var tracks=ReadJson(folder,"layers.json")["tracks"]?.AsArray()
            ?? throw new ArgumentException("This take has no saved vocal tracks. Choose Generate new to include them.");
        var missing=ArtistLibrary.MissingSourceSinger(assignments,tracks);
        if (missing is not null) {
            var name=Artists.Entries.FirstOrDefault(entry=>entry.Id==missing)?.Name ?? missing;
            throw new ArgumentException($"This take has no recording for {name}. Choose Generate new to include them.");
        }
        if (string.IsNullOrWhiteSpace(title))
            title=S(ReadJson(SongDir(source),"result.json"),"title")+" · Voice edit";
        return MixRehearsal(new JsonObject { ["source"]=source, ["title"]=title,
            ["lyrics"]=lyrics, ["voice_assignments"]=ranges.DeepClone() });
    }

    async Task<JsonNode> MixRehearsal(JsonObject args)
    {
        if (!File.Exists(Python)) throw new InvalidOperationException("Install the Studio runtime first.");
        var run = (args.ContainsKey("voice_assignments") ? "voices-" : "rehearsal-") + Guid.NewGuid().ToString("N");
        var path = Path.Combine(Library,run,"song1","audio.flac");
        var title = S(args,"title");
        mixing.Add(path);
        Post(new { @event="started",job=run,title,songs=new[]{new { path,quality="mix" }} });
        var start=new ProcessStartInfo(Python) { UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
            StandardInputEncoding=new UTF8Encoding(false),StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8 };
        foreach(var arg in new[]{Tool("rehearsal_mix"),Library,run}) start.ArgumentList.Add(arg);
        start.Environment["YUE_STUDIO_HOME"]=root;
        start.Environment["PYTHONUTF8"]="1";
        try {
            Post(new { @event="stage",path,stage="mixing",detail="Mixing recordings" });
            using var process=Process.Start(start)!;
            var stdout=process.StandardOutput.ReadToEndAsync();
            var stderr=process.StandardError.ReadToEndAsync();
            await process.StandardInput.WriteLineAsync(args.ToJsonString());
            process.StandardInput.Close();
            try { await process.WaitForExitAsync(controlClosed.Token); }
            catch(OperationCanceledException) { StopProcess(process); throw; }
            var output=await stdout; var error=await stderr;
            if (process.ExitCode!=0) throw new InvalidOperationException(error.Trim());
            var result=JsonNode.Parse(output)!;
            Post(new { @event="stage",path,stage="ready" }); Scan();
            return result;
        } catch(Exception ex) {
            Post(new { @event="failed",path,message=ex.Message }); throw;
        } finally {mixing.Remove(path);}
    }
}
