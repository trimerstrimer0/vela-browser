!include WordFunc.nsh

; Keep the standard interactive installer for a fresh install. For an existing
; current-user installation, reuse its directory and ask once before updating.
!macro customInit
  ${If} $hasPerUserInstallation == "1"
  ${AndIf} $hasPerMachineInstallation == "0"
  ${AndIf} $perUserInstallationFolder != ""
    ${If} $INSTDIR != $perUserInstallationFolder
      MessageBox MB_OK|MB_ICONSTOP "$(VelaPath)" /SD IDOK
      SetErrorLevel 1603
      Quit
    ${EndIf}
    ReadRegStr $R3 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
    ${If} $R3 != ""
      ${VersionCompare} "$R3" "${VERSION}" $R4
      ${If} $R4 == "1"
        MessageBox MB_OK|MB_ICONSTOP "Vela $R3 • $(VelaNewer)" /SD IDOK
        SetErrorLevel 1638
        Quit
      ${EndIf}
      ${If} $R4 == "0"
      ${AndIf} ${FileExists} "$perUserInstallationFolder\${APP_EXECUTABLE_FILENAME}"
        MessageBox MB_OK|MB_ICONINFORMATION "Vela $R3 • $(VelaCurrent)" /SD IDOK
        SetErrorLevel 0
        Quit
      ${EndIf}
    ${EndIf}
    StrCpy $INSTDIR $perUserInstallationFolder
    MessageBox MB_OKCANCEL|MB_DEFBUTTON2|MB_ICONQUESTION "$(VelaUpgrade)$\r$\n$perUserInstallationFolder$\r$\n$\r$\n$(VelaKeep)" /SD IDCANCEL IDOK velaConfirmed
    SetErrorLevel 1602
    Quit
    velaConfirmed:
  ${EndIf}
!macroend

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${If} $hasPerUserInstallation == "1"
    ${AndIf} $hasPerMachineInstallation == "0"
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  !endif
!macroend

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    LangString VelaPath ${LANG_RUSSIAN} "Для обновления Vela запустите установщик без изменения пути."
    LangString VelaPath ${LANG_ENGLISH} "To update Vela, run the installer without overriding its location."
    LangString VelaUpgrade ${LANG_RUSSIAN} "Обновить Vela до ${VERSION} в прежней папке?"
    LangString VelaUpgrade ${LANG_ENGLISH} "Update Vela to ${VERSION} in the existing folder?"
    LangString VelaKeep ${LANG_RUSSIAN} "Закройте окна Vela перед продолжением. Профили и настройки сохранятся."
    LangString VelaKeep ${LANG_ENGLISH} "Close Vela before continuing. Profiles and settings will be kept."
    LangString VelaNewer ${LANG_RUSSIAN} "Установлена более новая версия."
    LangString VelaNewer ${LANG_ENGLISH} "A newer version is already installed."
    LangString VelaCurrent ${LANG_RUSSIAN} "Эта версия уже установлена."
    LangString VelaCurrent ${LANG_ENGLISH} "This version is already installed."
  !endif
!macroend
