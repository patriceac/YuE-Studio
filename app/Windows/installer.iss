[Setup]
AppId={{ABF7E559-E8BF-4BED-8EE8-72705105D730}
AppName=YuE Studio
AppVersion=0.10.0
AppPublisher=YuE Studio contributors
AppPublisherURL=https://github.com/patriceac/YuE-Studio
DefaultDirName={localappdata}\Programs\YuE Studio
DefaultGroupName=YuE Studio
DisableProgramGroupPage=yes
DisableDirPage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
UninstallDisplayIcon={app}\YuEStudio.exe
OutputBaseFilename=YuE-Studio-Windows-0.10.0-x64
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\YuE Studio"; Filename: "{app}\YuEStudio.exe"
[Run]
Filename: "{app}\YuEStudio.exe"; Description: "Open YuE Studio"; Flags: postinstall nowait skipifsilent
