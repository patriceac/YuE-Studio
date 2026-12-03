using System.Drawing;
using System.Text.Json;

namespace YuEStudio;

internal sealed record StudioWindowPlacement(int X, int Y, int Width, int Height, bool Maximized)
{
    internal Rectangle Bounds => new(X, Y, Width, Height);

    internal static StudioWindowPlacement? Load(string path)
    {
        try {
            var placement = JsonSerializer.Deserialize<StudioWindowPlacement>(File.ReadAllText(path));
            return placement is { Width: > 0, Height: > 0 } ? placement : null;
        } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) {
            return null;
        }
    }

    internal static void Save(string path, Rectangle bounds, bool maximized)
    {
        if (bounds.Width <= 0 || bounds.Height <= 0) return;
        var placement = new StudioWindowPlacement(bounds.X, bounds.Y, bounds.Width, bounds.Height, maximized);
        var temporary = path + "." + Path.GetRandomFileName();
        try {
            File.WriteAllText(temporary, JsonSerializer.Serialize(placement));
            File.Move(temporary, path, overwrite: true);
        } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) {
            try { File.Delete(temporary); }
            catch (Exception cleanup) when (cleanup is IOException or UnauthorizedAccessException) { }
        }
    }

    internal Rectangle VisibleBounds(IEnumerable<Rectangle> workingAreas, Rectangle nearest)
    {
        // Keep the saved position when its title bar is still reachable.
        var title = new Point(X + Width / 2, Y + Math.Min(Height / 2, 20));
        if (workingAreas.Any(area => area.Contains(title))) return Bounds;
        var width = Math.Min(Width, nearest.Width);
        var height = Math.Min(Height, nearest.Height);
        return new Rectangle(Math.Clamp(X, nearest.Left, nearest.Right - width),
            Math.Clamp(Y, nearest.Top, nearest.Bottom - height), width, height);
    }
}
