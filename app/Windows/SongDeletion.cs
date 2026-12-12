using System.Runtime.InteropServices;

namespace YuEStudio;

internal static class SongDeletion
{
    internal static string CompletedFolder(string library, string folder)
    {
        var fullPath = LibraryFolder(library, folder);
        if (!IsCompleted(fullPath))
            throw new InvalidOperationException("Choose a completed song from the library.");
        return fullPath;
    }

    internal static bool IsCompleted(string folder) =>
        File.Exists(Path.Combine(folder, "audio.flac")) && File.Exists(Path.Combine(folder, "result.json"));

    internal static bool HasSavedRender(string folder) =>
        IsCompleted(folder) || File.Exists(Path.Combine(folder, "draft.flac"));

    internal static string LibraryFolder(string library, string folder)
    {
        var fullPath = Path.GetFullPath(folder);
        var run = Path.GetDirectoryName(fullPath);
        if (run == null ||
            !string.Equals(Path.GetDirectoryName(run), library, StringComparison.OrdinalIgnoreCase) ||
            !Path.GetFileName(fullPath).StartsWith("song", StringComparison.OrdinalIgnoreCase) ||
            IsReparsePoint(library) || IsReparsePoint(run) || IsReparsePoint(fullPath))
            throw new InvalidOperationException("Choose a song from the library.");
        return fullPath;
    }

    static bool IsReparsePoint(string path) =>
        Path.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

    internal static void RecycleSong(nint owner, string folder)
    {
        if (!Directory.Exists(folder)) {
            RemoveEmptyRun(folder);
            return;
        }
        const uint delete = 3;
        var operation = new ShellFileOperation {
            Owner = owner,
            Function = delete,
            Source = folder + '\0', // Windows expects a double-null-terminated path list.
            Flags = FileOperationFlags.Silent | FileOperationFlags.NoConfirmation |
                    FileOperationFlags.AllowUndo | FileOperationFlags.NoConnectedElements |
                    FileOperationFlags.WarnBeforePermanentDelete
        };
        if (SHFileOperationW(ref operation) != 0 || operation.Aborted != 0 || Directory.Exists(folder))
            throw new IOException("Windows couldn't move the song to the Recycle Bin.");
        RemoveEmptyRun(folder);
    }

    internal static void RemoveEmptyRun(string songFolder)
    {
        var run = Path.GetDirectoryName(songFolder)!;
        try {
            if (!IsReparsePoint(run) && !Directory.EnumerateFileSystemEntries(run).Any())
                Directory.Delete(run, recursive: false);
        } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) {
            // The song is already recycled. The run may have changed or be in use.
        }
    }

    [Flags]
    enum FileOperationFlags : ushort
    {
        Silent = 0x0004,
        NoConfirmation = 0x0010,
        AllowUndo = 0x0040,
        NoConnectedElements = 0x2000,
        WarnBeforePermanentDelete = 0x4000
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct ShellFileOperation
    {
        public nint Owner;
        public uint Function;
        public string Source;
        public nint Destination;
        public FileOperationFlags Flags;
        public int Aborted;
        public nint NameMappings;
        public nint ProgressTitle;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int SHFileOperationW(ref ShellFileOperation operation);
}
