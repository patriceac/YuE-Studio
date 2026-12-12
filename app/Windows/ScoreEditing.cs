using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;

namespace YuEStudio;

sealed partial class Studio
{
    static readonly HttpClient scoreClient = new(new HttpClientHandler { AllowAutoRedirect=false }) {
        Timeout = TimeSpan.FromMinutes(10)
    };
    CancellationTokenSource? scoreWork;
    bool composingScore;

    string ScoreKey()
    {
        var file = Path.Combine(root,".env.local");
        if (File.Exists(file)) {
            foreach (var line in File.ReadLines(file)) {
                var parts=line.Split('=',2);
                if (parts.Length==2 && parts[0].Trim()=="OPENAI_API_KEY")
                    return parts[1].Trim().Trim('"','\'');
            }
        }
        return Environment.GetEnvironmentVariable("OPENAI_API_KEY") ?? "";
    }

    async Task<JsonObject> EditScore(JsonObject msg, CancellationToken token)
    {
        if (!File.Exists(Python)) throw new InvalidOperationException("Install the Studio runtime in Settings to edit scores.");
        var info = new ProcessStartInfo(Python) {
            UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true,
            RedirectStandardOutput=true, RedirectStandardError=true,
            StandardInputEncoding=new UTF8Encoding(false), StandardOutputEncoding=Encoding.UTF8
        };
        info.Environment.Remove("OPENAI_API_KEY");
        foreach (var arg in new[]{"-E","-S","-X","utf8",Tool("score_editor")}) info.ArgumentList.Add(arg);
        using var proc = Process.Start(info) ?? throw new InvalidOperationException("The score reader could not start.");
        using var stop = token.Register(() => StopProcess(proc));
        var output = proc.StandardOutput.ReadToEndAsync(token);
        var errors = proc.StandardError.ReadToEndAsync(token);
        await proc.StandardInput.WriteAsync(msg.ToJsonString().AsMemory(),token);
        proc.StandardInput.Close();
        await proc.WaitForExitAsync(token);
        await errors;
        var result = ParseObject(await output) ?? throw new InvalidOperationException("The score reader stopped unexpectedly.");
        if (result["error"]!=null) throw new ArgumentException(S(result,"error"));
        return result;
    }

    async Task<JsonObject> CreateScore(JsonObject msg, CancellationToken token)
    {
        var key=ScoreKey();
        if (string.IsNullOrWhiteSpace(key))
            throw new InvalidOperationException("Connect an OpenAI API key to use Astra. Local editing and playback are available.");
        if (string.IsNullOrWhiteSpace(S(msg,"prompt"))) throw new ArgumentException("Describe the music you want.");
        bool region=msg["start"]!=null || msg["end"]!=null;
        if (region)
            await EditScore(new JsonObject {
                ["action"]="inspect", ["abc"]=S(msg,"abc"),
                ["start"]=msg["start"]?.DeepClone(), ["end"]=msg["end"]?.DeepClone()
            },token);
        var abc=await AstraScore.ComposeAsync(scoreClient,key,msg,token);
        var operation = region ? new JsonObject {
            ["action"]="replace", ["abc"]=S(msg,"abc"), ["replacement"]=abc,
            ["start"]=msg["start"]!.DeepClone(), ["end"]=msg["end"]!.DeepClone()
        } : new JsonObject { ["action"]="inspect", ["abc"]=abc };
        try {
            var result=await EditScore(operation,token);
            if (msg["maxSeconds"] is JsonValue cap && result["duration"]!.GetValue<double>()>cap.GetValue<int>()+.01)
                throw new ArgumentException("The generated music exceeds the selected song length.");
            if (result["tracks"]?["Vocal"]?.AsArray().Count==0 && !string.IsNullOrWhiteSpace(S(msg,"lyrics"))
                && msg["instrumental"]?.GetValue<bool>()!=true)
                throw new ArgumentException("The vocals have no written melody.");
            return result;
        }
        catch (ArgumentException ex) { throw new ArgumentException($"Astra returned an invalid score. {ex.Message} Your original is unchanged."); }
    }

    async Task<JsonObject> ScoreOperation(JsonObject msg)
    {
        if (scoreWork!=null) throw new InvalidOperationException("Wait for the current edit or cancel it first.");
        using var work=CancellationTokenSource.CreateLinkedTokenSource(controlClosed.Token);
        scoreWork=work;
        try {
            var action=S(msg,"action");
            if (action=="generate") {
                composingScore=true;
                return await CreateScore(msg,work.Token);
            }
            if (action=="import") {
                using var dialog = new OpenFileDialog { Filter="ABC score|*.abc;*.txt|All files|*.*" };
                if (dialog.ShowDialog(this)!=DialogResult.OK) return new() { ["cancelled"]=true };
                if (new FileInfo(dialog.FileName).Length>1024*1024) throw new ArgumentException("Choose a score smaller than 1 MB.");
                return new() { ["text"]=await File.ReadAllTextAsync(dialog.FileName,work.Token) };
            }
            if (action=="export") {
                using var dialog = new SaveFileDialog { Filter="ABC score|*.abc", DefaultExt="abc", FileName="score.abc" };
                if (dialog.ShowDialog(this)!=DialogResult.OK) return new() { ["cancelled"]=true };
                await File.WriteAllTextAsync(dialog.FileName,S(msg,"abc"),work.Token);
                return new() { ["saved"]=Path.GetFileName(dialog.FileName) };
            }
            if (action=="take") {
                var folder=SongDeletion.CompletedFolder(Library,SongDir(S(msg,"source")));
                var take=ReadJson(folder,"request.json");
                var original=S(take,"abc");
                if (original.Length!=0 && take["abc_open"]?.GetValue<bool>()!=true)
                    msg=new() { ["action"]="inspect",["abc"]=original };
                else {
                    msg=new() { ["action"]="inspect",["abc"]=File.ReadAllText(Path.Combine(folder,"score.abc")) };
                    if (File.Exists(Path.Combine(folder,"cast-score.json"))) msg["cast"]=ReadJson(folder,"cast-score.json");
                }
            }
            return await EditScore(msg,work.Token);
        } finally { scoreWork=null; composingScore=false; }
    }

    async Task ScoreCommand(JsonObject msg)
    {
        var id=S(msg,"id");
        JsonObject result;
        try { result=await ScoreOperation(msg); }
        catch (OperationCanceledException) { result=new() { ["cancelled"]=true }; }
        catch (Exception ex) { result=new() { ["error"]=ex.Message }; }
        if (!closing) Post(new { @event="score", id, result });
    }
}
