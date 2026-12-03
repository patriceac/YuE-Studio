using System.Text.Json.Nodes;

namespace YuEStudio;

internal static class ArtistAudition
{
    internal const int FullSteps = 32;

    const string Melody = """
        X:1
        T:
        M:4/4
        L:1/8
        Q:1/4=94
        V: Vocal clef=treble name="Vocal Melody" snm="Vocal"
        V: Ins clef=treble name="Ins Melody" snm="Inst."
        K:C
        % verse
        V: Vocal
        zB,CD2E2D|B,6z2|zB,CD2E2D|B,6z2|
        V: Ins
        Z4|
        """;

    internal static JsonObject Request(ArtistEntry artist,string label,string direction)
    {
        if (artist.Kind!="artist") throw new ArgumentException("Choose an individual artist.");
        if (string.IsNullOrWhiteSpace(label)) throw new ArgumentException("Enter a name for the audition.");
        string voice=artist.VoiceType switch { "male" => "male voice", "female" => "female voice", _ => "solo voice" };
        return new JsonObject {
            ["cmd"]="generate", ["batch"]=1, ["quality"]="full", ["cot"]="melody", ["abc"]=Melody,
            ["max_tokens"]=600, ["seed"]=Random.Shared.Next(1,10_000_000), ["engines"]="gpu",
            ["style"]=string.Join(". ",new[]{"French, natural dry unaccompanied close-miked a cappella solo, "+voice,
                artist.Description,direction}.Where(value=>!string.IsNullOrWhiteSpace(value))),
            ["lyrics"]="[Verse]\nReste avec moi ce soir.\nReste avec moi ce soir.",
            ["title"]=$"Audition · {artist.Name} · {label}",
            ["artist_audition"]=new JsonObject {["artist"]=artist.Id,["label"]=label}
        };
    }

    internal static void RequireFull(JsonObject result)
    {
        if (result["quality"]?.GetValue<string>()!="full" || (result["ode_steps"]?.GetValue<int>() ?? 0)<FullSteps)
            throw new InvalidOperationException("Finish the 32-step High quality audition before saving the voice.");
    }
}
