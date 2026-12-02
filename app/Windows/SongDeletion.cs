using System.Runtime.InteropServices;

namespace YuEStudio;

internal static class SongDeletion
{
    internal static string CompletedFolder(string library, string folder)
    {
        var fullPath = Path.GetFullPath(folder);
        var run = Path.GetDirectoryName(fullPath);
        if (run == null ||
            !string.Equals(Path.GetDirectoryName(run), library, StringComparison.OrdinalIgnoreCase) ||
            !Path.GetFileName(fullPath).StartsWith("song", StringComparison.OrdinalIgnoreCase) ||
            !File.Exists(Path.Combine(fullPath, "audio.flac")) ||
            !File.Exists(Path.Combine(fullPath, "result.json")) ||
            IsReparsePoint(fullPath) || IsReparsePoint(run) || IsReparsePoint(library))
            throw new InvalidOperationException("Choose a completed song from the library.");
        return fullPath;
    }

    static bool IsReparsePoint(string path) => (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;

    internal static void RecycleSong(nint owner, string folder)
    {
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
