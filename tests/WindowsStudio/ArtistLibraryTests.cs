using Xunit;

namespace YuEStudio;

public sealed class ArtistLibraryTests
{
    [Fact]
    public void ReopenKeepsPortraitMembershipAndExplicitVoiceVersion()
    {
        using var root = new TestDataRoot();
        var library = new ArtistLibrary(root.Path);
        var artist = library.Save("", "LÉNA", "artist", "female", "Warm midrange", []);
        var firstGroup = library.Save("", "UPEND", "group", "", "", [artist.Id]);
        var secondGroup = library.Save("", "Guests", "group", "", "", [artist.Id]);
        var seeded = library.SaveVoice(artist.Id, "One", "f3", "fr", root.Sample, false);
        Assert.Throws<ArgumentException>(() => library.Voice(seeded, null));
        library.SetActive(artist.Id, seeded.Voices[0].Id);
        var changed = library.SaveVoice(artist.Id, "Two", "f1", "fr", root.Sample, true);
        library.SetPhoto(artist.Id, root.Photo);

        var reopened = new ArtistLibrary(root.Path);
        var saved = reopened.Find("LÉNA");
        Assert.Equal(artist.Id, saved.Id);
        Assert.Equal(artist.Id, Assert.Single(reopened.Find(firstGroup.Id).Members));
        Assert.Equal(artist.Id, Assert.Single(reopened.Find(secondGroup.Id).Members));
        Assert.Equal(changed.Voices[1].Id, reopened.Voice(saved, null).Id);
        Assert.Equal("f3", reopened.Voice(saved, seeded.Voices[0].Id).Variant);
        Assert.Equal("f1", reopened.Voice(saved, null).Variant);
        Assert.Equal(File.ReadAllBytes(root.Photo), File.ReadAllBytes(System.IO.Path.Combine(reopened.Media,saved.Photo!)));
    }

    [Fact]
    public void ImportedSingingVoiceKeepsItsOwnAuditionAndReference()
    {
        using var root = new TestDataRoot();
        var library = new ArtistLibrary(root.Path);
        var artist = library.Save("", "Li Jin", "artist", "female", "", []);
        var sample = new byte[44];
        "fLaC"u8.CopyTo(sample);
        File.WriteAllBytes(root.Sample,sample);
        var reference = System.IO.Path.Combine(root.Path,"source.wav");
        var wav = new byte[44];
        "RIFF"u8.CopyTo(wav);
        "WAVE"u8.CopyTo(wav.AsSpan(8));
        File.WriteAllBytes(reference,wav);
        var updated = library.SaveVoice(artist.Id,"A","f3","fr",root.Sample,false,reference:reference);
        var saved = Assert.Single(updated.Voices);
        Assert.Null(updated.ActiveVoice);

        File.Delete(reference);
        File.Delete(root.Sample);
        var reopened = new ArtistLibrary(root.Path);
        var profile = reopened.Voice(reopened.Find(artist.Id),saved.Id);
        Assert.Equal("seed-vc-singing-v1",profile.Engine);
        Assert.Equal(wav,File.ReadAllBytes(reopened.VoiceReference(profile)));
        Assert.Equal(sample,File.ReadAllBytes(System.IO.Path.Combine(reopened.Media,profile.Sample)));
    }

    [Fact]
    public void DeleteRemovesTheSelectedVoiceAndBothManagedAudioFiles()
    {
        using var root = new TestDataRoot();
        var library = new ArtistLibrary(root.Path);
        var artist = library.Save("", "Li Jin", "artist", "female", "", []);
        File.WriteAllBytes(root.Sample, [.. "fLaC"u8.ToArray(), .. new byte[40]]);
        var guide = library.SaveVoice(artist.Id,"Guide","f3","fr",root.Sample,false).Voices.Single();
        var saved = library.SaveVoice(artist.Id,"A","f3","fr",root.Sample,true,reference:root.Sample).Voices.Last();
        var reference = library.VoiceReference(saved);

        var deleted = library.DeleteVoice(artist.Id,saved.Id);
        Assert.Null(deleted.ActiveVoice);
        Assert.False(File.Exists(System.IO.Path.Combine(library.Media,saved.Sample)));
        Assert.False(File.Exists(reference));
        Assert.True(File.Exists(root.Sample));
        Assert.True(File.Exists(System.IO.Path.Combine(library.Media,guide.Sample)));

        var reopened = new ArtistLibrary(root.Path);
        var profile = reopened.Find(artist.Id);
        Assert.Equal(guide,Assert.Single(profile.Voices));
        Assert.Null(profile.ActiveVoice);
    }

    [Fact]
    public void OpeningLibraryPurgesPreviouslyDeletedVoices()
    {
        using var root = new TestDataRoot();
        var library = new ArtistLibrary(root.Path);
        var artist = library.Save("", "Li Jin", "artist", "female", "", []);
        var saved = library.SaveVoice(artist.Id,"A","f3","fr",root.Sample,false).Voices.Single();
        var catalog = System.IO.Path.Combine(root.Path,"artists","library.json");
        File.WriteAllText(catalog,File.ReadAllText(catalog).Replace("\"deleted\": false","\"deleted\": true"));

        var reopened = new ArtistLibrary(root.Path);

        Assert.Empty(reopened.Find(artist.Id).Voices);
        Assert.False(File.Exists(System.IO.Path.Combine(library.Media,saved.Sample)));
    }

    sealed class TestDataRoot : IDisposable
    {
        internal string Path { get; } = Directory.CreateTempSubdirectory("yue-artist-tests-").FullName;
        internal string Photo => System.IO.Path.Combine(Path,"test.png");
        internal string Sample => System.IO.Path.Combine(Path,"sample.flac");
        internal TestDataRoot()
        {
            File.WriteAllBytes(Photo, Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a41cAAAAASUVORK5CYII="));
            File.WriteAllBytes(Sample, "fLaC"u8.ToArray());
        }
        public void Dispose()
        {
            Directory.Delete(Path,recursive:true);
        }
    }

    [Fact]
    public void CompositionUsesActiveVoiceFirstAndPinsAnAvailableAuditionWithoutChangingTheArtist()
    {
        using var root = new TestDataRoot();
        var library = new ArtistLibrary(root.Path);
        var artist = library.Save("", "JUN", "artist", "male", "", []);
        Assert.Throws<ArgumentException>(()=>library.CompositionVoice(artist));
        File.WriteAllBytes(root.Sample, [.. "fLaC"u8.ToArray(), .. new byte[40]]);
        var guide = library.SaveVoice(artist.Id,"Guide","m3","fr",root.Sample,false).Voices.Single();
        artist = library.SaveVoice(artist.Id,"Ténor","m3","fr",root.Sample,false,reference:root.Sample);
        Assert.Equal("Ténor",library.CompositionVoice(artist).Label);
        Assert.Null(library.Find(artist.Id).ActiveVoice);
        Assert.Equal(guide.Id,library.CompositionVoice(library.SetActive(artist.Id,guide.Id)).Id);
        artist = library.DeleteVoice(artist.Id,guide.Id);
        Assert.Equal("Ténor",library.CompositionVoice(artist).Label);
    }
}
