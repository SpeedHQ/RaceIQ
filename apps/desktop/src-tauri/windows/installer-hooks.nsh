; RaceIQ Desktop NSIS installer hooks (referenced by tauri.windows.conf.json `installerHooks`).
;
; Optional replacement of an installed standalone RaceIQ server (Inno Setup install, AppId
; {d023ef37-98d7-40de-94b3-58cea61b4d95}). Runs after the desktop app is installed (BE21), never
; deletes %APPDATA%\RaceIQ, and never hard-kills the standalone server (BE18).
;
; Silent installs (including desktop auto-updates) never prompt and never replace anything, so
; updating the desktop app leaves a standalone install untouched.

!include "LogicLib.nsh"

!define RIQ_STANDALONE_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1"
!define RIQ_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define RIQ_STARTUP_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

Var RiqStandaloneRoot
Var RiqStandaloneDir
Var RiqStandaloneUninstall
Var RiqStandaloneElevate
Var RiqLoginEnabled

; Finds the standalone install. Sets $RiqStandaloneDir (no trailing backslash) and
; $RiqStandaloneUninstall (unquoted), or leaves both empty when no usable install exists.
Function RiqFindStandalone
  StrCpy $RiqStandaloneDir ""
  StrCpy $RiqStandaloneUninstall ""
  StrCpy $RiqStandaloneRoot ""
  StrCpy $RiqStandaloneElevate "0"

  ; Per-user install (current installer, PrivilegesRequired=lowest).
  ReadRegStr $0 HKCU "${RIQ_STANDALONE_KEY}" "UninstallString"
  ${If} $0 != ""
    StrCpy $RiqStandaloneRoot "HKCU"
    ReadRegStr $1 HKCU "${RIQ_STANDALONE_KEY}" "Inno Setup: App Path"
  ${Else}
    ; Legacy admin install; its uninstaller needs elevation.
    SetRegView 64
    ReadRegStr $0 HKLM "${RIQ_STANDALONE_KEY}" "UninstallString"
    ${If} $0 != ""
      ReadRegStr $1 HKLM "${RIQ_STANDALONE_KEY}" "Inno Setup: App Path"
    ${Else}
      SetRegView 32
      ReadRegStr $0 HKLM "${RIQ_STANDALONE_KEY}" "UninstallString"
      ReadRegStr $1 HKLM "${RIQ_STANDALONE_KEY}" "Inno Setup: App Path"
    ${EndIf}
    SetRegView 64
    ${If} $0 != ""
      StrCpy $RiqStandaloneRoot "HKLM"
      StrCpy $RiqStandaloneElevate "1"
    ${EndIf}
  ${EndIf}

  ${If} $0 == ""
    Return
  ${EndIf}

  ; Inno stores the uninstaller quoted.
  StrCpy $2 $0 1
  ${If} $2 == '"'
    StrCpy $0 $0 "" 1
    StrLen $3 $0
    IntOp $3 $3 - 1
    StrCpy $2 $0 1 $3
    ${If} $2 == '"'
      StrCpy $0 $0 $3
    ${EndIf}
  ${EndIf}

  ; App path may end with a backslash.
  StrLen $3 $1
  ${If} $3 > 0
    IntOp $3 $3 - 1
    StrCpy $2 $1 1 $3
    ${If} $2 == "\"
      StrCpy $1 $1 $3
    ${EndIf}
  ${EndIf}

  ; Ignore stale registry entries whose files are gone.
  ${IfNot} ${FileExists} "$0"
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$1\raceiq.exe"
    Return
  ${EndIf}

  StrCpy $RiqStandaloneUninstall $0
  StrCpy $RiqStandaloneDir $1
FunctionEnd

; Asks a running standalone server to shut down over its control pipe, then waits up to 120 s
; for the pipe to disappear. The pipe name is read from <DATA_DIR>\.raceiq-server-pipe, where
; DATA_DIR is the user-level environment variable or %APPDATA%\RaceIQ.
; Result in $0: "0" server shut down, "10" server not running (no pipe file or pipe will not
; open), "11" refused or no reply, "12" timeout, anything else is a script failure.
; The script goes to a file because nsExec truncates command lines at NSIS_MAX_STRLEN (1024).
Function RiqStopStandalone
  InitPluginsDir
  StrCpy $2 "$PLUGINSDIR\riq-stop-standalone.ps1"
  FileOpen $3 $2 w
  FileWrite $3 `$$ErrorActionPreference = 'Stop'$\r$\n`
  FileWrite $3 `$$dir = [Environment]::GetEnvironmentVariable('DATA_DIR', 'User')$\r$\n`
  FileWrite $3 `if (-not $$dir) { $$dir = Join-Path $$env:APPDATA 'RaceIQ' }$\r$\n`
  FileWrite $3 `$$file = Join-Path $$dir '.raceiq-server-pipe'$\r$\n`
  FileWrite $3 `if (-not (Test-Path -LiteralPath $$file)) { exit 10 }$\r$\n`
  FileWrite $3 `$$name = (Get-Content -LiteralPath $$file -Raw).Trim() -replace '^\\\\[.]\\pipe\\', ''$\r$\n`
  FileWrite $3 `function Open-Pipe {$\r$\n`
  FileWrite $3 `  $$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', $$name, [System.IO.Pipes.PipeDirection]::InOut)$\r$\n`
  FileWrite $3 `  try { $$p.Connect(500); return $$p } catch { $$p.Dispose(); return $$null }$\r$\n`
  FileWrite $3 `}$\r$\n`
  FileWrite $3 `$$pipe = Open-Pipe$\r$\n`
  FileWrite $3 `if (-not $$pipe) { exit 10 }$\r$\n`
  FileWrite $3 `$$writer = New-Object System.IO.StreamWriter($$pipe)$\r$\n`
  FileWrite $3 `$$writer.Write('shutdown' + [char]10)$\r$\n`
  FileWrite $3 `$$writer.Flush()$\r$\n`
  FileWrite $3 `$$reader = New-Object System.IO.StreamReader($$pipe)$\r$\n`
  FileWrite $3 `$$task = $$reader.ReadLineAsync()$\r$\n`
  FileWrite $3 `if (-not $$task.Wait(10000) -or $$task.Result -ne 'ok') { exit 11 }$\r$\n`
  FileWrite $3 `$$pipe.Dispose()$\r$\n`
  FileWrite $3 `$$deadline = (Get-Date).AddSeconds(120)$\r$\n`
  FileWrite $3 `while ((Get-Date) -lt $$deadline) {$\r$\n`
  FileWrite $3 `  Start-Sleep -Milliseconds 500$\r$\n`
  FileWrite $3 `  $$probe = Open-Pipe$\r$\n`
  FileWrite $3 `  if (-not $$probe) { exit 0 }$\r$\n`
  FileWrite $3 `  $$probe.Dispose()$\r$\n`
  FileWrite $3 `}$\r$\n`
  FileWrite $3 `exit 12$\r$\n`
  FileClose $3
  nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$2"`
  Pop $0
  Pop $1
  Delete $2
FunctionEnd

; Sets $RiqLoginEnabled to "1" when the standalone server starts at login: a HKCU Run value
; `RaceIQ` exists and StartupApproved is absent or not marked disabled (low bit of the first
; byte clear: 0x02 and 0x06 are enabled, 0x03 and 0x07 are disabled in Task Manager).
Function RiqReadStandaloneLogin
  StrCpy $RiqLoginEnabled "0"
  nsExec::ExecToStack `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$run = (Get-ItemProperty -Path 'HKCU:\${RIQ_RUN_KEY}' -Name 'RaceIQ' -ErrorAction SilentlyContinue).RaceIQ; if (-not $$run) { exit 1 }; $$approved = (Get-ItemProperty -Path 'HKCU:\${RIQ_STARTUP_APPROVED_KEY}' -Name 'RaceIQ' -ErrorAction SilentlyContinue).RaceIQ; if ($$approved -and ($$approved[0] -band 1) -ne 0) { exit 1 }; exit 0"`
  Pop $0
  Pop $1
  ${If} $0 == "0"
    StrCpy $RiqLoginEnabled "1"
  ${EndIf}
FunctionEnd

; BE20: the standalone server takes a custom data directory only from a DATA_DIR environment
; variable. The desktop host ignores DATA_DIR and reads RACEIQ_DESKTOP_DATA_DIR, so carry a
; user-level DATA_DIR over unless the user already set the desktop variable.
Function RiqCarryDataDir
  ReadRegStr $0 HKCU "Environment" "DATA_DIR"
  ${If} $0 == ""
    Return
  ${EndIf}
  ReadRegStr $1 HKCU "Environment" "RACEIQ_DESKTOP_DATA_DIR"
  ${If} $1 != ""
    Return
  ${EndIf}
  WriteRegExpandStr HKCU "Environment" "RACEIQ_DESKTOP_DATA_DIR" "$0"
  ; Tell running shells and Explorer about the change.
  System::Call 'user32::SendMessageTimeout(p 0xffff, i 0x1A, p 0, t "Environment", i 2, i 5000, *p .r2)'
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ${IfNot} ${Silent}
    Call RiqFindStandalone
    ${If} $RiqStandaloneUninstall != ""
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 "A standalone RaceIQ server is installed on this PC.$\r$\n$\r$\nOnly one RaceIQ server can run at a time. Replace the standalone RaceIQ server with RaceIQ Desktop?$\r$\n$\r$\nYour laps and settings are kept. If you choose No, both stay installed." IDNO riq_replace_done

      ; Capture login state before the standalone uninstaller removes its entries.
      Call RiqReadStandaloneLogin

      ; Graceful stop only: ask the running server to shut down over its control pipe and wait for
      ; it to drain the recording and database. Never hard-kill (BE18).
      Call RiqStopStandalone
      ${If} $0 != "0"
      ${AndIf} $0 != "10"
        ${If} $0 == "12"
          MessageBox MB_OK|MB_ICONEXCLAMATION "The standalone RaceIQ server did not finish shutting down in time, so it was not replaced. RaceIQ Desktop is installed and the standalone server is unchanged. Only one can run at a time."
        ${Else}
          MessageBox MB_OK|MB_ICONEXCLAMATION "The standalone RaceIQ server could not be shut down safely, so it was not replaced. RaceIQ Desktop is installed and the standalone server is unchanged. Only one can run at a time."
        ${EndIf}
        Goto riq_replace_done
      ${EndIf}

      ; Silent uninstall. ExecShellWait does not return the exit code, so success is verified
      ; through the uninstall registry entry the uninstaller removes.
      ${If} $RiqStandaloneElevate == "1"
        ExecShellWait "runas" "$RiqStandaloneUninstall" "/VERYSILENT /NORESTART" SW_HIDE
      ${Else}
        ExecShellWait "open" "$RiqStandaloneUninstall" "/VERYSILENT /NORESTART" SW_HIDE
      ${EndIf}

      ; The standalone uninstaller deletes every Start menu shortcut it recorded, including a
      ; "RaceIQ.lnk" with the same path as the one this installer just created; even a failed
      ; uninstall may have removed it.
      !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
        Call CreateOrUpdateStartMenuShortcut
      !insertmacro MUI_STARTMENU_WRITE_END

      Call RiqFindStandalone
      ${If} $RiqStandaloneUninstall != ""
        MessageBox MB_OK|MB_ICONEXCLAMATION "The standalone RaceIQ server could not be removed, so it was not replaced. RaceIQ Desktop is installed and the standalone server still works. Remove it later from Windows Settings > Apps."
        Goto riq_replace_done
      ${EndIf}

      ; Move start-at-login to the desktop app's own entry. The data directory is never touched.
      ${If} $RiqLoginEnabled == "1"
        WriteRegStr HKCU "${RIQ_RUN_KEY}" "RaceIQ Desktop" '"$INSTDIR\${MAINBINARYNAME}.exe"'
      ${EndIf}
      Call RiqCarryDataDir
    ${EndIf}
    riq_replace_done:
  ${EndIf}
!macroend
