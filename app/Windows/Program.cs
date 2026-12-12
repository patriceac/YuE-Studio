using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace YuEStudio;

static class Program
{
    [STAThread]
    static void Main()
    {
        using var single = new Mutex(true, @"Local\YuEStudioWindows", out bool first);
        if (!first) { MessageBox.Show("YuE Studio is already open.", "YuE Studio"); return; }
        ApplicationConfiguration.Initialize();
        Application.Run(new Studio());
    }
}

sealed partial class Studio : Form
{
    readonly WebView2 web = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(19,20,22) };
    static string DataRoot()
    {
        if (Environment.GetEnvironmentVariable("YUE_STUDIO_HOME") is string configured && !string.IsNullOrWhiteSpace(configured))
            return Path.GetFullPath(configured);
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "tools", "yue2_worker.py")) && File.Exists(Path.Combine(dir.FullName, "pyproject.toml")))
                return Path.Combine(dir.FullName, ".studio-local");
        return Path.Combine(AppContext.BaseDirectory, "data");
    }
    readonly string root = DataRoot();
    readonly string app = AppContext.BaseDirectory;
    readonly HashSet<string> working = new(StringComparer.OrdinalIgnoreCase);
    readonly HashSet<string> mixing = new(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string,string> picked = new();
    readonly Dictionary<string,JsonObject> phones = new();
    Process? worker, discovery, auxiliary;
    StudioWorkerJob? workerJob, discoveryJob;
    bool installing, writing, transcribing, connected, closing;
    string models, gpu = "NVIDIA CUDA";
    string Library => Path.Combine(root,"songs");
    string Python => Path.Combine(root,"runtime","Scripts","python.exe");
    string Tool(string name) => Path.Combine(app,"engine","tools",name + ".py");
    bool Installed(string component) => File.Exists(Python) && File.Exists(Path.Combine(models,".studio-" + component + "-v1"))
        && (component != "sheetsage" || File.Exists(Path.Combine(root,"sheetsage-runtime","Scripts","python.exe")));
    bool Busy => installing || writing || transcribing || composingScore || pendingSubmitIds.Count != 0 || working.Count != 0 || mixing.Count != 0;
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr handle,int attribute,ref int value,int size);

    public Studio()
    {
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Text = "YuE Studio"; MinimumSize = new Size(960,680); Size = new Size(1400,900);
        StartPosition = FormStartPosition.CenterScreen;
        Directory.CreateDirectory(Library);
        var placementPath = Path.Combine(root, "window-placement.json");
        if (StudioWindowPlacement.Load(placementPath) is { } placement) {
            StartPosition = FormStartPosition.Manual;
            Bounds = placement.VisibleBounds(Screen.AllScreens.Select(s => s.WorkingArea),
                Screen.FromRectangle(placement.Bounds).WorkingArea);
            if (placement.Maximized) WindowState = FormWindowState.Maximized;
        }
        var lastMaximized = WindowState == FormWindowState.Maximized;
        Resize += (_,_) => {
            if (WindowState != FormWindowState.Minimized) lastMaximized = WindowState == FormWindowState.Maximized;
        };
        var preference = Path.Combine(root,"models-folder.txt");
        models = File.Exists(preference) ? File.ReadAllText(preference) : Path.Combine(root,"models");
        Controls.Add(web);
        Shown += async (_,_) => {
            try {
                int dark = 1; DwmSetWindowAttribute(Handle,20,ref dark,sizeof(int));
                var environment = await CoreWebView2Environment.CreateAsync(userDataFolder:Path.Combine(root,"WebView2"));
                await web.EnsureCoreWebView2Async(environment);
                var core = web.CoreWebView2;
                core.SetVirtualHostNameToFolderMapping("studio.yue.local",Path.Combine(app,"web"),CoreWebView2HostResourceAccessKind.DenyCors);
                core.SetVirtualHostNameToFolderMapping("songs.yue.local",Library,CoreWebView2HostResourceAccessKind.Allow);
                var artistMedia=Directory.CreateDirectory(Path.Combine(root,"artists","media")).FullName;
                core.SetVirtualHostNameToFolderMapping("artists.yue.local",artistMedia,CoreWebView2HostResourceAccessKind.DenyCors);
                core.NavigationStarting += (_,e) => e.Cancel = e.Uri != "https://studio.yue.local/index.html";
                core.NewWindowRequested += (_,e) => e.Handled = true;
                core.WebMessageReceived += async (_,e) => {
                    if (e.Source != "https://studio.yue.local/index.html") return;
                    JsonObject? message=null;
                    try {
                        message=JsonNode.Parse(e.WebMessageAsJson)!.AsObject();
                        await Command(message);
                    } catch (Exception ex) {
                        var cmd=message is null ? "" : S(message,"cmd");
                        var action=cmd=="assist" ? S(message!,"action") : cmd;
                        Post(new { @event="error", action, message=ex.Message });
                    }
                };
                core.Navigate("https://studio.yue.local/index.html");
                _ = ListenForControl();
            } catch (Exception ex) { MessageBox.Show(ex.Message, "YuE Studio startup"); Close(); }
        };
        Activated += (_,_) => { if (connected) Scan(); };
        FormClosing += (_,e) => {
            if (Busy && MessageBox.Show("Stop the active work and close YuE Studio?",Text,MessageBoxButtons.YesNo) != DialogResult.Yes) { e.Cancel = true; return; }
            var state = WindowState;
            StudioWindowPlacement.Save(placementPath, state == FormWindowState.Normal ? Bounds : RestoreBounds,
                state == FormWindowState.Maximized || (state == FormWindowState.Minimized && lastMaximized));
            closing = true; controlClosed.Cancel();
            workerJob?.Dispose();
            discoveryJob?.Dispose();
            foreach (var proc in new[] { auxiliary, discovery, worker }) StopProcess(proc);
        };
    }

    static void StopProcess(Process? p)
    {
        try { if (p is { HasExited:false }) p.Kill(entireProcessTree:true); } catch (InvalidOperationException) { }
    }
    void Ui(Action action)
    {
        if (closing || IsDisposed) return;
        try { BeginInvoke(() => { if (!closing) action(); }); } catch (InvalidOperationException) { }
    }
    void Post(object message) => web.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(message));
    void Log(string? line) { if (!string.IsNullOrWhiteSpace(line)) Post(new { @event="log", message=line }); }
    void State() => Post(new { @event="state", runtime=Installed("runtime"), sheetsage=Installed("sheetsage"),
        writer=Installed("writer"), models, library=Library, gpu, installing, writing, connected,
        workerRunning=worker is {HasExited:false}, phones=phones.Values,
        cast=GuidanceCatalog() });

    object GuidanceCatalog() => Artists.Entries.Select(a=>new {
        id=a.Id,name=a.Name,kind=a.Kind,voiceType=a.VoiceType,description=a.Description,members=a.Members,
        hasVoice=a.Voices.Any(v=>!v.Deleted),
        voiceLabel=a.Kind=="artist" && a.Voices.Any(v=>!v.Deleted) ? ArtistLibrary.DisplayVoiceLabel(Artists.CompositionVoice(a)) : null });

    Process Launch(string exe,IEnumerable<string> args,Action<string> stdout,Action<string>? stderr=null,Action<int>? exited=null)
    {
        var info = new ProcessStartInfo(exe) { UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true,
            RedirectStandardOutput=true, RedirectStandardError=true, StandardInputEncoding=new UTF8Encoding(false),
            StandardOutputEncoding=Encoding.UTF8, StandardErrorEncoding=Encoding.UTF8 };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        info.Environment.Remove("OPENAI_API_KEY");
        // The separately installed singing converter uses the same caches in Studio and when run directly.
        info.Environment["YUE_STUDIO_CONVERTER_ENV"]=JsonSerializer.Serialize(
            new[]{"HF_HOME","XDG_CACHE_HOME","TORCH_HOME","PYTHONPATH"}.ToDictionary(k=>k,k=>Environment.GetEnvironmentVariable(k)));
        info.Environment["PYTHONUTF8"]="1"; info.Environment["PYTHONIOENCODING"]="utf-8";
        info.Environment["PYTHONPATH"]=Path.Combine(app,"engine","src");
        info.Environment["YUE_STUDIO_HOME"]=root;
        info.Environment["UV_CACHE_DIR"]=Path.Combine(root,"uv-cache");
        info.Environment["UV_PYTHON_INSTALL_DIR"]=Path.Combine(root,"python");
        var temp=Directory.CreateDirectory(Path.Combine(root,"tmp")).FullName;
        info.Environment["TEMP"]=info.Environment["TMP"]=temp;
        info.Environment["XDG_CACHE_HOME"]=Path.Combine(root,"cache");
        info.Environment["TORCH_HOME"]=Path.Combine(root,"cache","torch");
        info.Environment["TORCHINDUCTOR_CACHE_DIR"]=Path.Combine(root,"cache","inductor");
        info.Environment["CUDA_CACHE_PATH"]=Path.Combine(root,"cache","cuda");
        info.Environment["YUE2_ANE_CACHE"]=Path.Combine(root,"cache","ane");
        info.Environment["HF_HOME"]=models; info.Environment["YUE2_OUTPUT_DIR"]=Library;
        info.Environment["YUE2_SHEETSAGE_PYTHON"]=Path.Combine(root,"sheetsage-runtime","Scripts","python.exe");
        info.Environment["YUE2_PHONE_PROGRAMS"]=Path.Combine(app,"phone-programs");
        var p = new Process { StartInfo=info, EnableRaisingEvents=true };
        p.OutputDataReceived += (_,e) => { if (e.Data is string line) Ui(() => stdout(line)); };
        p.ErrorDataReceived += (_,e) => { if (e.Data is string line) Ui(() => (stderr ?? Log)(line)); };
        if (exited != null) p.Exited += (_,_) => { p.WaitForExit(); Ui(() => exited(p.ExitCode)); };
        p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
        return p;
    }

    Process LaunchWorker(string name, ref StudioWorkerJob? lifetime, Action<string> stdout, Action<int>? exited=null)
    {
        // Each Python virtualenv launcher can put its interpreter in a different Windows job.
        lifetime?.Dispose();
        lifetime = null;
        var job = new StudioWorkerJob();
        try {
            var process = Launch(Python, ["-u",Tool("studio_worker_job"),job.Name,Tool(name)], stdout, exited:exited);
            lifetime = job;
            return process;
        } catch { job.Dispose(); throw; }
    }

    void StartWorker()
    {
        if (closing || worker is { HasExited:false } || !Installed("runtime")) return;
        worker = LaunchWorker("yue2_worker", ref workerJob, WorkerEvent, code => {
            if (worker is { HasExited:false }) return;
            connected=false;
            foreach (var id in pendingSubmitIds)
                if (submissions.TryGetValue(id,out var submission))
                    submission.TrySetException(new InvalidOperationException("The worker stopped before queuing the song."));
            working.Clear(); pendingSubmitIds.Clear(); cancelOnStart.Clear(); transcribing=false;
            Post(new { @event="disconnected", code });
            foreach (var path in cancelling.Keys.ToArray()) FinishCancellation(path);
            State(); Scan();
        });
        if (discovery is not {HasExited:false})
            discovery = LaunchWorker("discover_phone", ref discoveryJob, line => {
                if (ParseObject(line) is not JsonObject node) { Log(line); return; }
                var name=S(node,"name");
                if (node["host"] == null) phones.Remove(name); else phones[name]=node;
                State();
            });
    }
    void WorkerEvent(string line)
    {
        var msg=ParseObject(line);
        if (msg == null) { Log(line); return; }
        if (msg["control_id"] != null && submissions.TryGetValue(S(msg,"control_id"),out var submission)) {
            if (S(msg,"event")=="failed") submission.TrySetException(new InvalidOperationException(S(msg,"message")));
            else if (S(msg,"event")=="started") submission.TrySetResult(msg.DeepClone());
        }
        switch (S(msg,"event")) {
            case "ready":
                connected=true;
                if (msg["gpu"] != null) gpu=S(msg,"gpu");
                State(); Scan(); break;
            case "started":
                var cancelStarted = cancelOnStart.Remove(S(msg,"control_id"));
                pendingSubmitIds.Remove(S(msg,"control_id"));
                foreach(var song in msg["songs"]!.AsArray()) {
                    var path=song!["path"]!.GetValue<string>();
                    working.Add(path);
                    if (cancelStarted) CancelStartedSong(path);
                }
                break;
            case "stage" when S(msg,"stage") is "failed" or "cancelled" or "ready": {
                var path = S(msg,"path");
                working.Remove(path);
                if (FinishCancellation(path,S(msg,"stage"))) return;
                break;
            }
            case "failed":
                pendingSubmitIds.Remove(S(msg,"control_id"));
                cancelOnStart.Remove(S(msg,"control_id"));
                break;
            case "transcribe" when S(msg,"stage") is "done" or "cancelled" or "failed": transcribing=false; break;
            case "log" when S(msg,"message").Contains(" · BF16 original weights"):
                gpu=S(msg,"message").Split(" · ")[0]; State(); break;
        }
        Post(msg);
    }
    static string S(JsonObject obj,string key) => obj[key]?.GetValue<string>() ?? "";
    static JsonObject? ParseObject(string line)
    {
        try { return JsonNode.Parse(line) as JsonObject; }
        catch (JsonException) { return null; }
    }
    void Send(JsonObject msg)
    {
        if (worker is not {HasExited:false}) throw new InvalidOperationException("The worker is offline. Open Settings to restart it.");
        worker.StandardInput.WriteLine(msg.ToJsonString()); worker.StandardInput.Flush();
    }
    static JsonObject ReadJson(string directory,string name)
    {
        try { return JsonNode.Parse(File.ReadAllText(Path.Combine(directory,name)))?.AsObject() ?? new(); }
        catch (Exception ex) when (ex is IOException or JsonException) { return new(); }
    }
    string SongDir(string path)
    {
        string full=Path.GetFullPath(path);
        if (!Path.GetFileName(full).Equals("audio.flac",StringComparison.OrdinalIgnoreCase) ||
            !full.StartsWith(Library+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Choose a song from the library.");
        return Path.GetDirectoryName(full)!;
    }
    void Scan()
    {
        var items=new List<object>();
        try {
            foreach(var run in Directory.EnumerateDirectories(Library)
                        .OrderByDescending(Directory.GetCreationTimeUtc)
                        .ThenBy(Path.GetFileName,StringComparer.OrdinalIgnoreCase)) {
                foreach(var dir in Directory.EnumerateDirectories(run,"song*").Order()) {
                    string path=Path.Combine(dir,"audio.flac");
                    var ready=SongDeletion.IsCompleted(dir);
                    if (!ready && !(File.Exists(Path.Combine(dir,"semantic.npy")) && File.Exists(Path.Combine(dir,"plan_manifest.json")))) continue;
                    var req=ReadJson(dir,"request.json");
                    if (req["artist_audition"] is not null) continue;
                    var result=ReadJson(dir,ready?"result.json":"tokens.json");
                    items.Add(new {path,run=Path.GetFileName(run),title=S(result,"title"),stage=ready?"ready":"stalled",
                        seed=req["seed"],quality=result["quality"],truncated=result["truncated"],seconds=result["audio_seconds"]?.GetValue<double>() ?? (result["frames"]?.GetValue<int>() ?? 0)/25.0,
                        request=req, score=File.Exists(Path.Combine(dir,"score.abc"))?File.ReadAllText(Path.Combine(dir,"score.abc")):"",
                        url="https://songs.yue.local/"+string.Join("/",Path.GetRelativePath(Library,path).Split(Path.DirectorySeparatorChar).Select(Uri.EscapeDataString))});
                }
            }
        } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or FormatException or ArgumentException) {
            Post(new { @event="error", message=$"Couldn't refresh the song library: {ex.Message}" });
            return;
        }
        Post(new { @event="library",items });
    }
}
