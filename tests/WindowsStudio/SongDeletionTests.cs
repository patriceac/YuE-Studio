using Xunit;
using YuEStudio;

public sealed class SongDeletionTests : IDisposable
{
    readonly string fixture = Directory.CreateTempSubdirectory("yue-delete-test-").FullName;

    [Theory]
    [InlineData("songs/run/song1", true, true)]
    [InlineData("songs/run/song1", false, false)]
    [InlineData("songs/song-run", true, false)]
    [InlineData("songs/run/other/song1", true, false)]
    [InlineData("elsewhere/run/song1", true, false)]
    public void RequiresCompletedVariationDirectlyInsideLibraryRun(
        string relativePath, bool completed, bool allowed)
    {
        var library = Directory.CreateDirectory(Path.Combine(fixture, "songs")).FullName;
        var folder = Directory.CreateDirectory(Path.Combine(fixture, relativePath)).FullName;
        File.WriteAllText(Path.Combine(folder, "audio.flac"), "");
        if (completed) File.WriteAllText(Path.Combine(folder, "result.json"), "{}");

        if (allowed)
            Assert.Equal(folder, SongDeletion.CompletedFolder(library, folder));
        else
            Assert.Throws<InvalidOperationException>(() => SongDeletion.CompletedFolder(library, folder));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void AcceptsUnfinishedVariationWithOrWithoutSavedFiles(bool hasTokens)
    {
        var library = Directory.CreateDirectory(Path.Combine(fixture, "songs")).FullName;
        var folder = Path.Combine(library, "run", "song1");
        if (hasTokens) {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "semantic.npy"), "");
        }

        Assert.Equal(folder, SongDeletion.LibraryFolder(library, folder));
        Assert.False(SongDeletion.IsCompleted(folder));
        if (!hasTokens) SongDeletion.RecycleSong(0, folder);
    }

    [Fact]
    public void CancellationPreservesSavedDraftsAndCompletedSongs()
    {
        var folder = Directory.CreateDirectory(Path.Combine(fixture, "songs", "run", "song1")).FullName;

        Assert.False(SongDeletion.HasSavedRender(folder));

        File.WriteAllText(Path.Combine(folder, "draft.flac"), "draft");
        Assert.True(SongDeletion.HasSavedRender(folder));

        File.Delete(Path.Combine(folder, "draft.flac"));
        File.WriteAllText(Path.Combine(folder, "audio.flac"), "audio");
        File.WriteAllText(Path.Combine(folder, "result.json"), "{}");
        Assert.True(SongDeletion.HasSavedRender(folder));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void RemovesOnlyAnEmptyRun(bool hasOtherSong, bool hasOtherFile)
    {
        var library = Path.Combine(fixture, "songs");
        var run = Directory.CreateDirectory(Path.Combine(library, "run")).FullName;
        var otherSong = Path.Combine(run, "song2");
        var otherFile = Path.Combine(run, "notes.txt");
        if (hasOtherSong) Directory.CreateDirectory(otherSong);
        if (hasOtherFile) File.WriteAllText(otherFile, "Keep");

        SongDeletion.RemoveEmptyRun(Path.Combine(run, "song1"));

        Assert.True(Directory.Exists(library));
        Assert.Equal(hasOtherSong || hasOtherFile, Directory.Exists(run));
        Assert.Equal(hasOtherSong, Directory.Exists(otherSong));
        Assert.Equal(hasOtherFile, File.Exists(otherFile));
    }

    public void Dispose() => Directory.Delete(fixture, recursive: true);
}
