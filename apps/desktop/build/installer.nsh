; ModelBridge NSIS hooks (design D8).
; - Optional, confirmed "add modelbridge to PATH" for the current user (HKCU), removed on uninstall.
; - Uninstall stops the background server gracefully (`--cli stop`) before files are removed.
; User data (%APPDATA%\ModelBridge, credentials, artifacts) is never deleted.

!macro customInstall
  ; Ask only on interactive installs; silent installs (/S) leave PATH alone.
  IfSilent mb_path_done
  MessageBox MB_YESNO|MB_ICONQUESTION "Thêm lệnh 'modelbridge' vào PATH của người dùng hiện tại?$\r$\n$\r$\nAdd the 'modelbridge' command to your user PATH?" /SD IDNO IDNO mb_path_done
    nsExec::ExecToLog `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d='$INSTDIR\resources\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if (-not $$p) { $$p='' }; if (($$p -split ';') -notcontains $$d) { [Environment]::SetEnvironmentVariable('Path', ($$p.TrimEnd(';') + ';' + $$d).TrimStart(';'), 'User') }"`
    Pop $0
    WriteRegStr HKCU "Software\ModelBridge" "AddedToPath" "1"
  mb_path_done:
!macroend

!macro customUnInit
  ; Graceful stop of a running ModelBridge server before the app-running check closes processes.
  IfFileExists "$INSTDIR\ModelBridge.exe" 0 mb_stop_done
    nsExec::ExecToLog `"$INSTDIR\ModelBridge.exe" --cli stop`
    Pop $0
  mb_stop_done:
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\ModelBridge" "AddedToPath"
  StrCmp $0 "1" 0 mb_unpath_done
    nsExec::ExecToLog `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d='$INSTDIR\resources\bin'; $$p=[Environment]::GetEnvironmentVariable('Path','User'); if ($$p) { [Environment]::SetEnvironmentVariable('Path', (($$p -split ';' | Where-Object { $$_ -and $$_ -ne $$d }) -join ';'), 'User') }"`
    Pop $0
    DeleteRegValue HKCU "Software\ModelBridge" "AddedToPath"
    DeleteRegKey /ifempty HKCU "Software\ModelBridge"
  mb_unpath_done:
!macroend
