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

    public void Dispose() => Directory.Delete(fixture, recursive: true);
}
