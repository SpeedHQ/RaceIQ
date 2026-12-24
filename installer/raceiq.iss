; installer/raceiq.iss
; Compile with: iscc /DMyAppVersion=1.0.0 installer\raceiq.iss

#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif

#define MyAppName "RaceIQ"
#define MyAppPublisher "SpeedHQ"
#define MyAppURL "https://github.com/SpeedHQ/RaceIQ"
#define MyAppExeName "raceiq.exe"

[Setup]
AppId={{d023ef37-98d7-40de-94b3-58cea61b4d95}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..
OutputBaseFilename=RaceIQ-Setup-v{#MyAppVersion}
Compression=lzma
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
SetupIconFile=..\assets\raceiq.ico
UninstallFilesDir={app}\uninstall
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Code]
const
  OldAppId = '{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1';

function GetOldUninstallString(): String;
var
  UninstallKey: String;
begin
  Result := '';
  // Check both 64-bit and 32-bit registry for the old admin install
  UninstallKey := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\' + OldAppId;
  if not RegQueryStringValue(HKLM, UninstallKey, 'UninstallString', Result) then
    RegQueryStringValue(HKLM32, UninstallKey, 'UninstallString', Result);
end;

procedure RemoveOldAdminInstall();
var
  UninstallString: String;
  ResultCode: Integer;
begin
  UninstallString := GetOldUninstallString();
  if UninstallString <> '' then
  begin
    Log('Found old admin install, running uninstaller: ' + UninstallString);
    // Run the old uninstaller silently
    Exec('powershell.exe',
      '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command "Start-Process -FilePath ''' +
      RemoveQuotes(UninstallString) + ''' -ArgumentList ''/VERYSILENT'',''/NORESTART'' -Verb RunAs -Wait"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Log('Old uninstaller finished with code: ' + IntToStr(ResultCode));
  end;
end;

procedure UpdatePrepareStatus(const Msg: String);
begin
  if not WizardSilent then
    WizardForm.PreparingLabel.Caption := Msg;
  Log(Msg);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  UpdatePrepareStatus('Closing RaceIQ...');
  Exec('taskkill', '/F /IM raceiq.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('powershell.exe', '-NoProfile -Command "Get-NetTCPConnection -LocalPort 3117 -State Listen -EA 0 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -EA 0 }"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  if GetOldUninstallString() <> '' then
  begin
    UpdatePrepareStatus('Removing old install...');
    RemoveOldAdminInstall();
  end;

  Result := '';
end;

[Files]
Source: "..\dist\raceiq.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\public\*"; DestDir: "{app}\public"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\dist\data\*"; DestDir: "{app}\data"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\dist\node_modules\@libsql\win32-x64-msvc\*"; DestDir: "{app}\node_modules\@libsql\win32-x64-msvc"; Flags: ignoreversion
Source: "..\dist\node_modules\@duckdb\node-bindings-win32-x64\*"; DestDir: "{app}\node_modules\@duckdb\node-bindings-win32-x64"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\dist\credstore.ps1"; DestDir: "{app}"; Flags: ignoreversion
Source: "raceiq-launcher.vbs"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
; public, data and node_modules hold only packaged software files; replace them completely on every
; install/upgrade so files removed from a release don't linger. User data lives in %APPDATA%\RaceIQ
; (database, settings, logs, userdata) and is never touched by the installer.
Type: filesandordirs; Name: "{app}\public\*"
Type: filesandordirs; Name: "{app}\data\*"
Type: filesandordirs; Name: "{app}\node_modules\*"

[Registry]
; Create startup entry on install (enabled by default). StartupApproved 02 = enabled, 03 = disabled
; (Task Manager format, see packages/runtime-config/platform/launch-on-login.ts). Only create it when absent
; so an upgrade keeps a choice the user made in RaceIQ or Task Manager.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "RaceIQ"; ValueData: """{app}\raceiq.exe"""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"; ValueType: binary; ValueName: "RaceIQ"; ValueData: 02 00 00 00 00 00 00 00 00 00 00 00; Flags: uninsdeletevalue createvalueifdoesntexist
; Register per-user URL activation; Windows quotes executable and URL as separate arguments.
Root: HKCU; Subkey: "Software\Classes\raceiq"; ValueType: string; ValueData: "URL:RaceIQ Protocol"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\raceiq"; ValueName: "URL Protocol"; ValueType: string; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\raceiq\DefaultIcon"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"",0"
Root: HKCU; Subkey: "Software\Classes\raceiq\shell\open\command"; ValueType: string; ValueData: """{app}\{#MyAppExeName}"" ""%1"""

[Icons]
Name: "{userprograms}\{#MyAppName}"; Filename: "wscript.exe"; Parameters: """{app}\raceiq-launcher.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"
Name: "{userprograms}\{cm:UninstallProgram,{#MyAppName}}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#MyAppName}"; Filename: "wscript.exe"; Parameters: """{app}\raceiq-launcher.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "wscript.exe"; Parameters: """{app}\raceiq-launcher.vbs"""; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#MyAppName}}"; Flags: nowait postinstall runasoriginaluser
Filename: "wscript.exe"; Parameters: """{app}\raceiq-launcher.vbs"""; WorkingDir: "{app}"; Flags: nowait skipifnotsilent runasoriginaluser

[UninstallRun]
Filename: "taskkill"; Parameters: "/F /IM raceiq.exe"; Flags: runhidden; RunOnceId: "KillRaceIQ"
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Get-NetTCPConnection -LocalPort 3117 -State Listen -EA 0 | ForEach-Object {{ Stop-Process -Id $_.OwningProcess -Force -EA 0 }}"""; Flags: runhidden; RunOnceId: "KillPort3117"
Filename: "cmdkey"; Parameters: "/delete:RaceIQ:gemini-api-key"; Flags: runhidden; RunOnceId: "DeleteApiKey"
Filename: "powershell.exe"; Parameters: "-NoProfile -Command ""Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'RaceIQ' -ErrorAction SilentlyContinue; Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' -Name 'RaceIQ' -ErrorAction SilentlyContinue"""; Flags: runhidden; RunOnceId: "RemoveStartup"
