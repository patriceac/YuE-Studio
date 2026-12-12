using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

sealed partial class Studio
{
    readonly Dictionary<string,bool> cancelling = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> pendingSubmitIds = new(StringComparer.Ordinal);
    readonly HashSet<string> cancelOnStart = new(StringComparer.Ordinal);

    async Task Command(JsonObject msg)
    {
        var cmd=S(msg,"cmd");
        switch(cmd) {
            case "artists":
                Post(new { @event="artists", entries=await ArtistCommand("studio_artists",msg), selected=S(msg,"selected") }); break;
            case "artist_command":
                try {
                    var action=S(msg,"action");
                    await ArtistCommand(action,msg);
                    Post(new { @event="artistSaved", dialog=S(msg,"dialog") });
                } catch (Exception ex) { Post(new { @event="artistError", message=ex.Message }); }
                break;
            case "artist_photo":
                using (var photo=new OpenFileDialog{Filter="Photos|*.jpg;*.jpeg;*.png;*.webp"})
                    if (photo.ShowDialog(this)==DialogResult.OK) ArtistChanged(Artists.SetPhoto(S(msg,"artist"),photo.FileName));
                break;
            case "artist_take": {
                var path=S(msg,"path");
                var tracks=TakeTracks(path,out _).Where(t=>t?["guide"]!=null)
                    .Select(t=>S(t!.AsObject(),"name")).ToArray();
                Post(new { @event="artistTake",path,tracks,entries=await ArtistCommand("studio_artists",msg) });
                break;
            }
            case "init": StartWorker(); State(); Scan(); break;
            case "refresh": Scan(); break;
            case "restart":
                RequireIdle(); connected=false; StopProcess(worker); worker=null; StartWorker(); State(); break;
            case "generate":
                if (installing || writing) throw new InvalidOperationException("Wait for the current setup or writing task to finish.");
                if (msg["batch"]!.GetValue<int>() is <1 or >8) throw new ArgumentException("Choose 1 to 8 variations.");
                if (S(msg,"voice_source") is {Length:>0} basis && msg["batch"]!.GetValue<int>()==1) {
                    var revision=await MixVoiceEdit(basis,S(msg,"title"),S(msg,"lyrics"),msg["voice_assignments"]!);
                    if (submissions.TryGetValue(S(msg,"control_id"),out var submitted))
                        submitted.TrySetResult(new JsonObject {["event"]="started",["songs"]=new JsonArray(
                            new JsonObject {["path"]=revision["path"]!.DeepClone(),["quality"]="mix"})});
                    break;
                }
                BindCompositionCast(msg);
                Submit(msg); break;
            case "render":
                var renderPath = Path.GetFullPath(S(msg,"path"));
                SongDir(renderPath);
                if (working.Contains(renderPath) || mixing.Contains(renderPath)) throw new InvalidOperationException("This song is already in the queue.");
                Submit(msg); break;
            case "cancel": {
                var path = Path.GetFullPath(S(msg,"path"));
                CancelStartedSong(path);
                break;
            }
            case "stop": {
                Send(msg);
                cancelOnStart.UnionWith(pendingSubmitIds);
                foreach (var path in working) CancelStartedSong(path,sendToWorker:false);
                break;
            }
            case "remote":
                var name=S(msg,"name");
                if (name.Length==0) Send(new JsonObject{["cmd"]="remote",["host"]=null});
                else if (phones.TryGetValue(name,out var phone)) {
                    var remote=phone.DeepClone().AsObject(); remote["cmd"]="remote"; Send(remote);
                }
                break;
            case "folder":
                var dir=string.IsNullOrEmpty(S(msg,"path"))?Library:SongDir(S(msg,"path"));
                Process.Start(new ProcessStartInfo(dir){UseShellExecute=true}); break;
            case "delete": DeleteSong(S(msg,"path")); break;
            case "models": await ChooseModels(); break;
            case "setup": Setup(S(msg,"component")); break;
            case "cancelSetup": if (installing) StopProcess(auxiliary); break;
            case "assist": Assist(msg); break;
            case "score": await ScoreCommand(msg); break;
            case "score_cancel": scoreWork?.Cancel(); break;
            case "abc":
                using (var d=new OpenFileDialog{Filter="ABC score|*.abc;*.txt|All files|*.*"})
                    if (d.ShowDialog(this)==DialogResult.OK) Post(new { @event="abc", text=File.ReadAllText(d.FileName) });
                break;
            case "audio":
                using (var d=new OpenFileDialog{Filter="Audio|*.wav;*.flac;*.mp3;*.m4a;*.ogg;*.opus;*.webm;*.aac;*.aiff;*.wma|All files|*.*"})
                    if(d.ShowDialog(this)==DialogResult.OK) Pick(d.FileName,false);
                break;
            case "hum":
                var bytes=Convert.FromBase64String(S(msg,"data"));
                if(bytes.Length is 0 or > 12000000) throw new ArgumentException("Record up to 30 seconds.");
                var humDir=Path.Combine(root,"recordings"); Directory.CreateDirectory(humDir);
                string recording=Path.Combine(humDir,Guid.NewGuid()+".webm");
                await File.WriteAllBytesAsync(recording,bytes); Pick(recording,true); break;
            case "transcribe":
                if(transcribing) throw new InvalidOperationException("A transcription is already running.");
                if(!picked.TryGetValue(S(msg,"id"),out var file)) throw new ArgumentException("Select the source audio again.");
                msg["audio"]=file; msg["offline"]=true; Send(msg); transcribing=true; break;
            case "transcribe_cancel": Send(msg); break;
        }
    }

    void Submit(JsonObject msg)
    {
        if (string.IsNullOrWhiteSpace(S(msg,"control_id"))) msg["control_id"]=Guid.NewGuid().ToString("N");
        var id=S(msg,"control_id");
        Send(msg);
        pendingSubmitIds.Add(id);
    }

    void CancelStartedSong(string path, bool sendToWorker=true)
    {
        if (!working.Contains(path) || cancelling.ContainsKey(path)) return;
        try {
            var folder=SongDeletion.LibraryFolder(Library,SongDir(path));
            cancelling.Add(path,SongDeletion.HasSavedRender(folder));
            if (sendToWorker) Send(new JsonObject { ["cmd"]="cancel", ["path"]=path });
        } catch (Exception ex) { Post(new { @event="error", message=ex.Message }); }
    }

    void DeleteSong(string path)
    {
        var fullPath = Path.GetFullPath(path);
        if (pendingSubmitIds.Count > 0 || working.Contains(fullPath) || mixing.Contains(fullPath))
            throw new InvalidOperationException("Wait for the current queue update or render to finish, then try again.");
        RemoveSong(fullPath);
    }

    void RemoveSong(string path, bool keepSavedRender = false)
    {
        if (!keepSavedRender)
            SongDeletion.RecycleSong(Handle, SongDeletion.LibraryFolder(Library, SongDir(path)));
        Post(new { @event="songRemoved", path });
    }

    bool FinishCancellation(string path, string stage = "")
    {
        if (!cancelling.Remove(path,out var keepSavedRender) || stage=="ready") return false;
        try {
            var folder=SongDeletion.LibraryFolder(Library,SongDir(path));
            RemoveSong(path,keepSavedRender || SongDeletion.HasSavedRender(folder)); return true;
        }
        catch (Exception ex) { Post(new { @event="error", message=ex.Message }); return false; }
    }

    void Pick(string file,bool hum)
    {
        string id=Guid.NewGuid().ToString();
        picked[id]=file;
        Post(new { @event="picked", id, name=Path.GetFileName(file), hum });
    }
    void RequireIdle()
    {
        if(Busy) throw new InvalidOperationException("Wait for the active job to finish or cancel it first.");
    }
    void Setup(string component)
    {
        RequireIdle();
        if(component is not ("runtime" or "sheetsage" or "writer")) throw new ArgumentException("Unknown setup component.");
        if(component=="runtime") { connected=false; StopProcess(worker); worker=null; }
        installing=true; State();
        try {
            auxiliary=Launch("powershell.exe",["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",
                Path.Combine(app,"setup.ps1"),"-Component",component,"-Models",models],line=>{
                    if (ParseObject(line) is JsonObject progress && progress["bytes"]!=null)
                        Post(new { @event="download", done=progress["bytes"], total=progress["total"] });
                    else Log(line);
                },exited:code=>{
                    installing=false;
                    Post(new { @event="setupDone", component, success=code==0 });
                    StartWorker(); State();
                });
        } catch { installing=false; State(); throw; }
    }

    void Assist(JsonObject msg)
    {
        RequireIdle();
        if(!Installed("writer")) throw new InvalidOperationException("Install the local writing model in Settings.");
        writing=true; State();
        try {
            var action=S(msg,"action"); string? reply=null;
            auxiliary=Launch(Python,["-u",Tool("studio_assist")],line=>{
                if(ParseObject(line) is JsonObject answer) reply=S(answer,"text");
                else Log(line);
            },exited:code=>{
                writing=false; State();
                if (code==0 && !string.IsNullOrWhiteSpace(reply)) Post(new { @event="written", action, text=reply });
                else Post(new { @event="error", action, message="Writing failed. See the activity log." });
            });
            auxiliary.StandardInput.WriteLine(msg.ToJsonString()); auxiliary.StandardInput.Close();
        } catch { writing=false; State(); throw; }
    }

    async Task ChooseModels()
    {
        RequireIdle();
        using var picker=new FolderBrowserDialog{Description="Choose the folder for YuE Studio models",InitialDirectory=models};
        if(picker.ShowDialog(this)!=DialogResult.OK) return;
        var target=Path.TrimEndingDirectorySeparator(Path.GetFullPath(picker.SelectedPath));
        if(target.Equals(models,StringComparison.OrdinalIgnoreCase)) return;
        var oldHub=Path.Combine(models,"hub"); var newHub=Path.Combine(target,"hub");
        if(target.StartsWith(oldHub+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase) || target.Equals(oldHub,StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Choose a folder outside the current model cache.");
        var copy=Directory.Exists(oldHub) && !Directory.Exists(newHub) && MessageBox.Show(this,
            "Copy your existing model cache to the selected folder? Choose No to use the folder as it is.",
            Text,MessageBoxButtons.YesNo)==DialogResult.Yes;
        installing=true; State();
        try {
            if(copy) {
                var stage=Path.Combine(target,".studio-copy-"+Guid.NewGuid());
                var info=new ProcessStartInfo("robocopy.exe"){UseShellExecute=false,CreateNoWindow=true};
                foreach(var arg in new[]{oldHub,stage,"/E","/R:1","/W:1","/NFL","/NDL","/NJH","/NJS"}) info.ArgumentList.Add(arg);
                auxiliary=Process.Start(info) ?? throw new IOException("Could not start the model copy.");
                await auxiliary.WaitForExitAsync();
                if(auxiliary.ExitCode is <0 or >7) throw new IOException("Model copy failed. The original folder is active.");
                Directory.Move(stage,newHub);
                foreach(var marker in Directory.EnumerateFiles(models,".studio-*-v1")) File.Copy(marker,Path.Combine(target,Path.GetFileName(marker)),true);
            }
            StopProcess(worker); worker=null; StopProcess(discovery); discovery=null; connected=false;
            File.WriteAllText(Path.Combine(root,"models-folder.txt"),target);
            models=target;
        } finally { installing=false; StartWorker(); State(); }
    }
}
