using System.Text.Json;
using System.Text.Json.Nodes;

namespace YuEStudio;

internal sealed record SavedVoice(string Id, string Label, string Variant, string Language, string Sample,
    string Engine = "espeak-praat-v1", string? SourceTake = null, string? SourceTrack = null, string? Reference = null, bool Deleted = false);

internal sealed record ArtistEntry(string Id, string Name, string Kind, string VoiceType, string Description,
    string? Photo, string[] Members, SavedVoice[] Voices, string? ActiveVoice);

internal sealed class ArtistLibrary
{
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    readonly string catalog;
    readonly List<ArtistEntry> entries;
    internal string Media { get; }
    internal IReadOnlyList<ArtistEntry> Entries => entries;

    internal static string DisplayVoiceLabel(SavedVoice voice) =>
        (voice.Engine=="espeak-praat-v1" ? "Guide voice · " : "")+voice.Label;

    internal static void ValidateSingingConverter(string root)
    {
        var config=Path.Combine(root,"singing-converter.json");
        if (!File.Exists(config))
            throw new InvalidOperationException("Set up the local singing converter to use these artist recordings.");

        string[]? command;
        try { command=JsonSerializer.Deserialize<string[]>(File.ReadAllText(config)); }
        catch (JsonException ex) {
            throw new InvalidOperationException("The singing converter configuration is invalid. Update singing-converter.json and try again.",ex);
        }
        if (command is not {Length:>0} || command.Any(string.IsNullOrWhiteSpace) || !Path.IsPathFullyQualified(command[0]))
            throw new InvalidOperationException("The singing converter configuration must start with an absolute executable path.");
        if (!File.Exists(command[0]))
            throw new InvalidOperationException("The singing converter executable is missing. Update its path in singing-converter.json.");
        foreach (var part in command.Skip(1))
            if (part.EndsWith(".py",StringComparison.OrdinalIgnoreCase) && Path.IsPathFullyQualified(part) && !File.Exists(part))
                throw new InvalidOperationException("The singing converter script is missing. Update its path in singing-converter.json.");
    }

    internal static IEnumerable<string> VoiceArtistIds(JsonArray ranges) =>
        ranges.SelectMany(n=>n?["artists"] is JsonArray singers ? singers : throw new ArgumentException("Choose singers for every lyric slice."))
              .Select(n=>n?.GetValue<string>() ?? throw new ArgumentException("Choose a saved artist.")).Distinct();

    internal static string? MissingSourceSinger(JsonArray ranges, JsonArray tracks)
    {
        var available=tracks.OfType<JsonObject>()
            .Select(track=>track["artist_voice"] is JsonObject voice ? voice["artist"]?.GetValue<string>() : null)
            .Where(id=>!string.IsNullOrWhiteSpace(id)).ToHashSet(StringComparer.Ordinal);
        return VoiceArtistIds(ranges).FirstOrDefault(id=>!available.Contains(id));
    }

    internal ArtistLibrary(string root)
    {
        var folder = Path.Combine(root, "artists");
        Media = Directory.CreateDirectory(Path.Combine(folder, "media")).FullName;
        catalog = Path.Combine(folder, "library.json");
        entries = File.Exists(catalog)
            ? JsonSerializer.Deserialize<List<ArtistEntry>>(File.ReadAllText(catalog), Json) ?? throw new IOException("Invalid artist library.")
            : [];
        foreach (var artist in entries.ToArray())
        foreach (var voice in artist.Voices.Where(v => v.Deleted)) {
            try { DeleteVoice(artist.Id, voice.Id); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) {
                // Retry pending file removal the next time the library opens.
            }
        }
    }

    internal ArtistEntry Find(string key) =>
        entries.FirstOrDefault(e => e.Id == key || string.Equals(e.Name, key, StringComparison.OrdinalIgnoreCase))
        ?? throw new ArgumentException($"Artist or group '{key}' was not found.");

    internal string[] SingerIds(string key)
    {
        var entry=Find(key);
        if (entry.Kind=="artist") return [entry.Id];
        return entry.Members.Length>0 ? entry.Members : throw new ArgumentException($"Add members to {entry.Name} first.");
    }

    internal ArtistEntry Save(string id, string name, string kind, string voiceType, string description, string[] members)
    {
        name = name.Trim();
        if (name.Length is < 1 or > 100) throw new ArgumentException("Enter an artist or group name.");
        if (entries.Any(e => e.Id != id && string.Equals(e.Name, name, StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("Choose a different name.");
        if (kind is not ("artist" or "group") || voiceType is not ("" or "female" or "male"))
            throw new ArgumentException("Choose a valid entry and voice type.");
        var previous = id == "" ? null : Find(id);
        if (previous != null && previous.Kind != kind) throw new ArgumentException("The entry type is fixed.");
        if (kind == "artist" && members.Length > 0) throw new ArgumentException("Add members to a group.");
        var memberIds = members.Select(Find).Select(e => e.Kind == "artist" ? e.Id
            : throw new ArgumentException("Group members must be individual artists.")).Distinct().ToArray();
        return Put(new ArtistEntry(previous?.Id ?? Guid.NewGuid().ToString("N"), name, kind, voiceType,
            description.Trim(), previous?.Photo, memberIds, previous?.Voices ?? [], previous?.ActiveVoice));
    }

    ArtistEntry Put(ArtistEntry updated)
    {
        var next = entries.ToList();
        var index = next.FindIndex(e => e.Id == updated.Id);
        if (index >= 0) next[index] = updated; else next.Add(updated);
        var temporary = catalog + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(next, Json));
        File.Move(temporary, catalog, overwrite:true);
        entries.Clear();
        entries.AddRange(next);
        return updated;
    }

    internal ArtistEntry SetPhoto(string key, string path)
    {
        var entry = Find(key);
        if (path.Length == 0) return Put(entry with { Photo = null });
        using var source = File.OpenRead(path);
        if (source.Length is < 12 or > 20_000_000) throw new ArgumentException("Choose a JPG, PNG or WebP under 20 MB.");
        Span<byte> header = stackalloc byte[12];
        source.ReadExactly(header);
        var extension = header[..8].SequenceEqual(new byte[] {137,80,78,71,13,10,26,10}) ? ".png"
            : header[..3].SequenceEqual(new byte[] {255,216,255}) ? ".jpg"
            : header[..4].SequenceEqual("RIFF"u8) && header[8..].SequenceEqual("WEBP"u8) ? ".webp"
            : throw new ArgumentException("Choose a JPG, PNG or WebP photo.");
        var photo = Guid.NewGuid().ToString("N") + extension;
        var target = Path.Combine(Media, photo);
        try {
            using (var output = File.Create(target)) { source.Position = 0; source.CopyTo(output); }
            return Put(entry with { Photo = photo });
        } catch { File.Delete(target); throw; }
    }

    internal ArtistEntry SaveVoice(string key, string label, string variant, string language, string sample, bool activate,
        string? sourceTake = null, string? sourceTrack = null, string? reference = null)
    {
        var artist = Find(key);
        if (artist.Kind != "artist") throw new ArgumentException("Save a voice to an individual artist.");
        if (string.IsNullOrWhiteSpace(label) || string.IsNullOrWhiteSpace(variant) || string.IsNullOrWhiteSpace(language))
            throw new ArgumentException("Enter a label, voice variant and language.");
        var id = Guid.NewGuid().ToString("N");
        var sampleType = reference == null ? Path.GetExtension(sample) : VoiceAudioType(sample);
        var referenceFile = reference == null ? null : id + "-reference" + VoiceAudioType(reference);
        var voice = new SavedVoice(id, label.Trim(), variant, language, id + sampleType,
            Engine:reference == null ? "espeak-praat-v1" : "seed-vc-singing-v1", SourceTake:sourceTake,
            SourceTrack:sourceTrack, Reference:referenceFile);
        var target = Path.Combine(Media, voice.Sample);
        var referenceTarget = referenceFile == null ? null : Path.Combine(Media,referenceFile);
        try {
            File.Copy(sample, target);
            if (referenceTarget != null) File.Copy(reference!,referenceTarget);
            return Put(artist with { Voices = [.. artist.Voices, voice], ActiveVoice = activate ? id : artist.ActiveVoice });
        } catch {
            File.Delete(target);
            if (referenceTarget != null) File.Delete(referenceTarget);
            throw;
        }
    }

    static string VoiceAudioType(string path)
    {
        using var source = File.OpenRead(path);
        if (source.Length is < 44 or > 100_000_000) throw new ArgumentException("Choose a WAV or FLAC audio file.");
        Span<byte> header = stackalloc byte[12];
        source.ReadExactly(header);
        if (header[..4].SequenceEqual("fLaC"u8)) return ".flac";
        if (header[..4].SequenceEqual("RIFF"u8) && header[8..].SequenceEqual("WAVE"u8)) return ".wav";
        throw new ArgumentException("Choose a WAV or FLAC audio file.");
    }

    internal string VoiceReference(SavedVoice voice)
    {
        if (string.IsNullOrEmpty(voice.Reference) || Path.GetFileName(voice.Reference) != voice.Reference)
            throw new InvalidOperationException("The selected voice has no stored reference.");
        var path = Path.Combine(Media,voice.Reference);
        if (!File.Exists(path)) throw new FileNotFoundException("The selected voice reference could not be found.");
        return path;
    }

    internal SavedVoice Voice(ArtistEntry artist, string? id, bool includeDeleted = false)
    {
        id = string.IsNullOrWhiteSpace(id) ? artist.ActiveVoice : id;
        return artist.Voices.FirstOrDefault(v => v.Id == id && (includeDeleted || !v.Deleted))
            ?? throw new ArgumentException($"Choose a saved voice version for {artist.Name}.");
    }

    internal SavedVoice CompositionVoice(ArtistEntry artist)
    {
        if (!string.IsNullOrEmpty(artist.ActiveVoice)) return Voice(artist,artist.ActiveVoice);
        var available=artist.Voices.Where(v=>!v.Deleted);
        return available.FirstOrDefault(v=>v.Engine=="seed-vc-singing-v1") ?? available.FirstOrDefault()
              ?? throw new ArgumentException($"Save a voice for {artist.Name} in Artists.");
    }

    internal ArtistEntry DeleteVoice(string key, string id)
    {
        var entry = Find(key);
        if (string.IsNullOrWhiteSpace(id)) throw new ArgumentException("Select a voice version.");
        var version = Voice(entry,id,includeDeleted:true);
        if (!Guid.TryParseExact(id, "N", out _) || !IsVoiceFile(version.Sample, id) ||
            (version.Reference is string file && !IsVoiceFile(file, id + "-reference")))
            throw new IOException("The saved voice has invalid audio paths.");

        // Keep a pending deletion recorded if a file is still in use.
        if (!version.Deleted || entry.ActiveVoice == id)
            entry = Put(entry with {
                Voices = entry.Voices.Select(v => v.Id == id ? v with { Deleted = true } : v).ToArray(),
                ActiveVoice = entry.ActiveVoice == id ? null : entry.ActiveVoice
            });
        File.Delete(Path.Combine(Media, version.Sample));
        if (version.Reference is string reference) File.Delete(Path.Combine(Media, reference));
        return Put(entry with {
            Voices = entry.Voices.Where(v => v.Id != id).ToArray()
        });
    }

    static bool IsVoiceFile(string file, string stem) =>
        Path.GetFileName(file) == file && Path.GetFileNameWithoutExtension(file) == stem;

    internal ArtistEntry SetActive(string key, string id)
    {
        var entry = Find(key);
        if (id.Length == 0) throw new ArgumentException("Select a voice version.");
        return Put(entry with { ActiveVoice = Voice(entry, id).Id });
    }
}
