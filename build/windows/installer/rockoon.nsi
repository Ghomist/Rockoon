; Rockoon Windows NSIS Installer
; Compatible with:
;   1. Fresh interactive installs (per-user, no UAC)
;   2. Seamless upgrades from Tauri 2.x NSIS installs via `/P /UPDATE /R`
;      (preserves existing InstallLocation from HKCU Uninstall\rockoon, updates
;       Uninstall metadata & shortcuts in-place without duplicate entries, and
;       relaunches rockoon.exe automatically).

Unicode True
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef VERSION
  !define VERSION "3.0.0"
!endif
!ifndef EXE_PATH
  !define EXE_PATH "..\..\bin\rockoon.exe"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\..\..\dist-release\rockoon_${VERSION}_x64-setup.exe"
!endif
!ifndef ICON_PATH
  !define ICON_PATH "..\icon.ico"
!endif

!define APP_NAME "Rockoon"
!define APP_EXE "rockoon.exe"
!define PUBLISHER "Ghomist"
; Must match Tauri 2.x's exact registry key so upgrading replaces the 2.x entry cleanly.
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\rockoon"

Name "${APP_NAME} ${VERSION}"
OutFile "${OUT_FILE}"
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUnInstDetails nevershow

; UI Configuration
!define MUI_ICON "${ICON_PATH}"
!define MUI_UNICON "${ICON_PATH}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"

Var PassiveMode
Var UpdateMode
Var RelaunchAfterInstall

; Pages (skipped automatically in /P or /UPDATE mode so passive updates show only progress)
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_WELCOME

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_DIRECTORY

!insertmacro MUI_PAGE_INSTFILES

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!insertmacro MUI_PAGE_FINISH

; Uninstaller Pages
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; Languages (NSIS auto-selects based on system locale)
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

; Strip leading and trailing double quotes from a string in $R0.
Function StripQuotes
  Exch $R0
  Push $R1
  StrCpy $R1 $R0 1
  ${If} $R1 == '"'
    StrCpy $R0 $R0 "" 1
  ${EndIf}
  StrCpy $R1 $R0 1 -1
  ${If} $R1 == '"'
    StrCpy $R0 $R0 -1
  ${EndIf}
  Pop $R1
  Exch $R0
FunctionEnd

Function .onInit
  SetShellVarContext current

  StrCpy $PassiveMode 0
  StrCpy $UpdateMode 0
  StrCpy $RelaunchAfterInstall 0

  ${GetParameters} $0

  ClearErrors
  ${GetOptions} $0 "/P" $1
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
    StrCpy $PassiveMode 1
  ${EndIf}

  ClearErrors
  ${GetOptions} $0 "/R" $1
  ${IfNot} ${Errors}
    StrCpy $RelaunchAfterInstall 1
  ${EndIf}

  ; Preserve /D=<dir> if explicitly supplied; otherwise reuse existing 2.x/3.x InstallLocation.
  ${If} $INSTDIR == ""
    ReadRegStr $2 HKCU "${UNINST_KEY}" "InstallLocation"
    ${If} $2 != ""
      Push $2
      Call StripQuotes
      Pop $2
    ${EndIf}
    ${If} $2 != ""
      StrCpy $INSTDIR $2
    ${Else}
      StrCpy $INSTDIR "$LOCALAPPDATA\rockoon"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function SkipIfPassive
  ${If} $PassiveMode == 1
    Abort
  ${EndIf}
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"

  ${If} $PassiveMode == 1
    SetAutoClose true
  ${EndIf}

  ; Wait briefly for an exiting 2.x/3.x rockoon.exe process to release its lock.
  ; If still locked, rename it to .old (Windows permits renaming a running exe,
  ; and Rockoon cleans up .old on next launch).
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
    StrCpy $1 0
    ${DoWhile} $1 < 35
      ClearErrors
      Delete "$INSTDIR\${APP_EXE}"
      ${IfNot} ${Errors}
        ${Break}
      ${EndIf}
      ClearErrors
      Delete "$INSTDIR\${APP_EXE}.old"
      Rename "$INSTDIR\${APP_EXE}" "$INSTDIR\${APP_EXE}.old"
      ${IfNot} ${Errors}
        ${Break}
      ${EndIf}
      Sleep 300
      IntOp $1 $1 + 1
    ${Loop}
  ${EndIf}

  File "/oname=${APP_EXE}" "${EXE_PATH}"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Start Menu shortcut
  CreateShortCut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0

  ; Desktop shortcut: create on fresh install, or refresh if already present during /UPDATE
  ${If} $UpdateMode != 1
  ${OrIf} ${FileExists} "$DESKTOP\${APP_NAME}.lnk"
    CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  ${EndIf}

  ; Register / update Windows Apps & Features entry (same key as Tauri 2.x)
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "MainBinaryName" "${APP_EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" '"$INSTDIR\${APP_EXE}"'
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/M=${APP_EXE} /S=0K /G=0" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Function .onInstSuccess
  ${If} $RelaunchAfterInstall == 1
  ${OrIf} $UpdateMode == 1
    Exec '"$INSTDIR\${APP_EXE}"'
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current

  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\${APP_EXE}.old"
  Delete "$INSTDIR\${APP_EXE}.new"
  Delete "$INSTDIR\${APP_EXE}.new.part"
  Delete "$INSTDIR\uninstall.exe"

  Delete "$SMPROGRAMS\${APP_NAME}.lnk"
  Delete "$DESKTOP\${APP_NAME}.lnk"

  DeleteRegKey HKCU "${UNINST_KEY}"

  ; Non-recursive RMDir: only removes $INSTDIR if empty, never touches WebView2/game files.
  RMDir "$INSTDIR"
SectionEnd
