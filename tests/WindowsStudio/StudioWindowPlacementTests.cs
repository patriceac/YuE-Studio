using System.Drawing;
using Xunit;

namespace YuEStudio;

public sealed class StudioWindowPlacementTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ReopensAtTheSavedBoundsAndMaximizedState(bool maximized)
    {
        var path = Path.GetTempFileName();
        try {
            var bounds = new Rectangle(-1100, 130, 1024, 750);
            StudioWindowPlacement.Save(path, bounds, maximized);
            var saved = StudioWindowPlacement.Load(path);
            Assert.NotNull(saved);
            Assert.Equal(bounds, saved.Bounds);
            Assert.Equal(maximized, saved.Maximized);
            var secondary = new Rectangle(-1600, 0, 1600, 900);
            Assert.Equal(bounds, saved.VisibleBounds([secondary], secondary));
        } finally {
            File.Delete(path);
        }
    }

    [Fact]
    public void RestoresOnAnAvailableScreenAfterTheSavedDisplayIsRemoved()
    {
        var saved = new StudioWindowPlacement(-1700, 90, 1100, 750, true);
        var primary = new Rectangle(0, 0, 1920, 1040);

        Assert.Equal(new Rectangle(0, 90, 1100, 750), saved.VisibleBounds([primary], primary));
    }
}
