; STMCL 安装器自定义清理
; 只允许当前用户安装（package.json 里 allowElevation=false），不请求管理员权限。

!macro customInstallMode
  ; 强制仅当前用户安装，跳过“为所有用户/仅我”选择页，不请求管理员权限
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customInstall
  ; 清理旧品牌残留（SWUSTMCL 时代的 exe 与卸载器）
  Delete "$INSTDIR\SWUSTMCL.exe"
  Delete "$INSTDIR\Uninstall SWUSTMCL.exe"
  ; 安装包仅提供 icon.ico，清理历史更新累积的 icon-<version>.ico
  FindFirst $R0 $R1 "$INSTDIR\icon-*.ico"
  stmcl_icon_cleanup_loop:
    StrCmp $R1 "" stmcl_icon_cleanup_done
    Delete "$INSTDIR\$R1"
    FindNext $R0 $R1
    Goto stmcl_icon_cleanup_loop
  stmcl_icon_cleanup_done:
  FindClose $R0
!macroend

!macro customUnInstall
  ; 卸载/重装一律保留 userdata 与 .minecraft，避免最后一步误删账户、设置和存档。
  ; 需要彻底清理时，由用户自行删除安装目录下的 userdata 和 .minecraft。
!macroend
