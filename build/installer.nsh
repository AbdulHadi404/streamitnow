; Included by the Windows installer (electron-builder nsis.include).
; Uninstalling removes the pinned tabs and anything a crash left in the temp folder.
; An update runs the old uninstaller too, so that case keeps them.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\StreamItNow"
    RMDir /r "$TEMP\streamitnow.noindex"
  ${endIf}
!macroend
