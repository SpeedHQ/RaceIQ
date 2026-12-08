!macro NSIS_HOOK_PREINSTALL
  ; Stop any running backend so its files can be replaced.
  nsExec::Exec 'taskkill /F /IM raceiq.exe'
  Pop $0
  nsExec::Exec 'powershell.exe -NoProfile -WindowStyle Hidden -Command "Get-NetTCPConnection -LocalPort 3117 -State Listen -EA 0 | ForEach-Object { Stop-Process -Id $$_.OwningProcess -Force -EA 0 }"'
  Pop $0

  ; Migrate from the Inno Setup install. Its uninstaller is never run: it deletes the stored AI key.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1" "InstallLocation"
  ReadRegStr $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1" "UninstallString"
  StrCmp "$0$1" "" raceiq_inno_done

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "RaceIQ"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "RaceIQ"

  SetShellVarContext current
  Delete "$SMPROGRAMS\RaceIQ.lnk"
  Delete "$SMPROGRAMS\Uninstall RaceIQ.lnk"
  RMDir /r "$SMPROGRAMS\RaceIQ"
  Delete "$DESKTOP\RaceIQ.lnk"

  StrCpy $2 "$LOCALAPPDATA\RaceIQ"
  StrCmp $0 "" +2
  StrCpy $2 $0
  Delete "$2\raceiq-launcher.vbs"
  Delete "$2\unins000.*"
  Delete "$2\credstore.ps1"
  Delete "$2\raceiq.exe"
  RMDir /r "$2\uninstall"
  RMDir /r "$2\public"
  RMDir /r "$2\data"
  RMDir /r "$2\node_modules"
  raceiq_inno_done:
!macroend
