; ModelBridge installer hooks.
; - Same folder as the earlier Electron version, so shortcuts and the bridge command
;   stored in AI clients stay valid. That version is uninstalled first.
; - Optional "add modelbridge to PATH" for the current user, removed on uninstall.
; User data (%APPDATA%\ModelBridge, credentials, artifacts) is never deleted.

!macro MB_POWERSHELL SCRIPT
  nsExec::ExecToLog `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "${SCRIPT}"`
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\ModelBridge"
  ReadRegStr $R8 HKCU "Software\ModelBridge" "AddedToPath"
  ${If} ${FileExists} "$INSTDIR\Uninstall ModelBridge.exe"
    DetailPrint "Removing the previous version"
    ; _?= keeps the uninstaller in place, so ExecWait really waits for it.
    ExecWait '"$INSTDIR\Uninstall ModelBridge.exe" /S /currentuser _?=$INSTDIR'
    Delete "$INSTDIR\Uninstall ModelBridge.exe"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.modelbridge.desktop"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.ModelBridge"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\ModelBridge.exe"
    nsExec::ExecToLog `"$INSTDIR\ModelBridge.exe" --cli stop`
    Pop $0
  ${EndIf}
  SetOutPath $INSTDIR
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $R8 != "1"
    ${IfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION "Thêm lệnh 'modelbridge' vào PATH của người dùng hiện tại?$\r$\n$\r$\nAdd the 'modelbridge' command to your user PATH?" /SD IDNO IDNO +2
      StrCpy $R8 "1"
    ${EndIf}
  ${EndIf}
  ${If} $R8 == "1"
    !insertmacro MB_POWERSHELL "$$d='$INSTDIR\resources\bin'; $$p=[string][Environment]::GetEnvironmentVariable('Path','User'); if (($$p -split ';') -notcontains $$d) { [Environment]::SetEnvironmentVariable('Path', ($$p.TrimEnd(';') + ';' + $$d).TrimStart(';'), 'User') }"
    WriteRegStr HKCU "Software\ModelBridge" "AddedToPath" "1"
  ${EndIf}
  ; The Electron version updates itself by running this installer with --force-run.
  ${GetParameters} $R9
  ClearErrors
  ${GetOptions} $R9 "--force-run" $R7
  ${IfNot} ${Errors}
    Exec '"$INSTDIR\ModelBridge.exe"'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Graceful stop of a server started from a terminal before files are removed.
  nsExec::ExecToLog `"$INSTDIR\ModelBridge.exe" --cli stop`
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Copies that updates moved aside.
  Delete "$INSTDIR\ModelBridge.exe.*.replaced"
  ReadRegStr $0 HKCU "Software\ModelBridge" "AddedToPath"
  ${If} $0 == "1"
    !insertmacro MB_POWERSHELL "$$d='$INSTDIR\resources\bin'; $$p=[string][Environment]::GetEnvironmentVariable('Path','User'); [Environment]::SetEnvironmentVariable('Path', (($$p -split ';' | Where-Object { $$_ -and $$_ -ne $$d }) -join ';'), 'User')"
    DeleteRegValue HKCU "Software\ModelBridge" "AddedToPath"
  ${EndIf}
!macroend
