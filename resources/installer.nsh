; GEVEN: tarjeta de bienvenida/licencia -> progreso -> abrir aplicación.
; Se integra en electron-builder: conserva actualización y datos del usuario.
!include nsDialogs.nsh
!include LogicLib.nsh

!macro customInit
  StrCpy $LANGUAGE 3082
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall 1
  StrCpy $isForceMachineInstall 0
!macroend

!macro customWelcomePage
  Var GevenDialog
  Var GevenLogo
  Var GevenTitle
  Var GevenIntro
  Var GevenLicenseButton
  Var GevenLicenseText
  Var GevenTerms
  Var GevenLicenseOpen
  Var GevenFont
  Var GevenIcon
  Page custom GevenWelcome GevenAccept

  Function GevenWelcome
    ; Las actualizaciones silenciosas no requieren una nueva aceptación.
    ${If} ${Silent}
      Abort
    ${EndIf}
    InitPluginsDir
    File /oname=$PLUGINSDIR\geven.ico "${BUILD_RESOURCES_DIR}\icon.ico"
    !tempfile GEVEN_LICENSE_UTF16
    !system 'node "${BUILD_RESOURCES_DIR}/../scripts/prepare-installer-license.cjs" "${BUILD_RESOURCES_DIR}/license.txt" "${GEVEN_LICENSE_UTF16}"' = 0
    File /oname=$PLUGINSDIR\license.txt "${GEVEN_LICENSE_UTF16}"
    !delfile "${GEVEN_LICENSE_UTF16}"
    !undef GEVEN_LICENSE_UTF16
    !insertmacro MUI_HEADER_TEXT "Bienvenido a GEVEN" "Gestión de Ventas · Instalación personal"
    nsDialogs::Create 1018
    Pop $GevenDialog
    ${If} $GevenDialog == error
      Abort
    ${EndIf}
    SetCtlColors $GevenDialog 202124 FFFFFF
    CreateFont $GevenFont "Segoe UI" 17 600
    ${NSD_CreateIcon} 12u 12u 40u 40u ""
    Pop $GevenLogo
    ${NSD_SetIcon} $GevenLogo "$PLUGINSDIR\geven.ico" $GevenIcon
    ${NSD_CreateLabel} 62u 12u -74u 22u "GEVEN"
    Pop $GevenTitle
    SendMessage $GevenTitle ${WM_SETFONT} $GevenFont 1
    SetCtlColors $GevenTitle 202124 FFFFFF
    ${NSD_CreateLabel} 62u 37u -74u 20u "Gestión de Ventas"
    Pop $GevenIntro
    SetCtlColors $GevenIntro 60646C FFFFFF
    ${NSD_CreateLabel} 12u 68u -24u 30u "Todo listo para instalar GEVEN en este equipo.$\r$\nTus datos existentes se conservarán al actualizar."
    Pop $GevenIntro
    SetCtlColors $GevenIntro 202124 FFFFFF
    ${NSD_CreateButton} 12u 148u 160u 22u "Leer acuerdo de licencia"
    Pop $GevenLicenseButton
    ${NSD_OnClick} $GevenLicenseButton GevenToggleLicense
    ${NSD_CreateLabel} 12u 104u -24u 34u "Al pulsar Aceptar e Instalar aceptas el acuerdo de licencia.$\r$\nSe crearán accesos directos y se abrirá GEVEN al terminar."
    Pop $GevenTerms
    SetCtlColors $GevenTerms 60646C FFFFFF
    ; Vista de licencia dentro de la misma tarjeta, texto íntegro y desplazable.
    nsDialogs::CreateControl EDIT ${DEFAULT_STYLES}|${ES_MULTILINE}|${ES_READONLY}|${ES_AUTOVSCROLL}|${WS_VSCROLL} ${WS_EX_CLIENTEDGE} 12u 12u -24u 126u ""
    Pop $GevenLicenseText
    ShowWindow $GevenLicenseText ${SW_HIDE}
    StrCpy $GevenLicenseOpen 0
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:Aceptar e Instalar"
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
    nsDialogs::Show
  FunctionEnd

  Function GevenToggleLicense
    Pop $0
    ${If} $GevenLicenseOpen == 0
      StrCpy $GevenLicenseOpen 1
      ; El compilador convierte la licencia original a UTF-16 sin modificarla.
      FileOpen $1 "$PLUGINSDIR\license.txt" r
      SendMessage $GevenLicenseText ${WM_SETTEXT} 0 "STR:"
      ${Do}
        ClearErrors
        FileReadUTF16LE $1 $3
        ${If} ${Errors}
          ${ExitDo}
        ${EndIf}
        ; Append al EDIT evita truncar documentos mayores que NSIS_MAX_STRLEN.
        SendMessage $GevenLicenseText ${EM_SETSEL} -1 -1
        SendMessage $GevenLicenseText ${EM_REPLACESEL} 0 "STR:$3"
      ${Loop}
      FileClose $1
      SendMessage $GevenLicenseText ${EM_SETSEL} 0 0
      ShowWindow $GevenLogo ${SW_HIDE}
      ShowWindow $GevenTitle ${SW_HIDE}
      ShowWindow $GevenIntro ${SW_HIDE}
      ShowWindow $GevenTerms ${SW_HIDE}
      ShowWindow $GevenLicenseText ${SW_SHOW}
      ; Botón de retorno bajo la licencia.
      SendMessage $GevenLicenseButton ${WM_SETTEXT} 0 "STR:Volver a la bienvenida"
    ${Else}
      StrCpy $GevenLicenseOpen 0
      ShowWindow $GevenLicenseText ${SW_HIDE}
      ShowWindow $GevenLogo ${SW_SHOW}
      ShowWindow $GevenTitle ${SW_SHOW}
      ShowWindow $GevenIntro ${SW_SHOW}
      ShowWindow $GevenTerms ${SW_SHOW}
      SendMessage $GevenLicenseButton ${WM_SETTEXT} 0 "STR:Leer acuerdo de licencia"
    ${EndIf}
  FunctionEnd

  Function GevenAccept
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:Instalando…"
    ; Desactivar regreso: la siguiente pantalla es el progreso real de instalación.
    GetDlgItem $0 $HWNDPARENT 3
    EnableWindow $0 0
    ${NSD_FreeIcon} $GevenIcon
    System::Call 'gdi32::DeleteObject(p $GevenFont)'
  FunctionEnd
!macroend

; No hay una pantalla adicional de Finalizar: abrir tras la instalación exitosa.
!macro customFinishPage
  Page custom GevenFinish
  Function GevenFinish
    ${IfNot} ${Silent}
      HideWindow
      ExecShell "open" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${EndIf}
    Quit
  FunctionEnd
!macroend
