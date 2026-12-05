Set WshShell = CreateObject("WScript.Shell")

' 1. Dispara o Keep-Alive Watcher 24/7 (garante que proxy e daemon nunca caiam)
WshShell.Run "wscript.exe ""C:\Users\Administrador\.config\opencode\opencodegenkey\keep_alive.vbs""", 0, False

WScript.Sleep 600

' 2. Inicia o OpenCode Desktop
WshShell.Run """C:\Users\Administrador\AppData\Local\Programs\@opencode-aidesktop\OpenCode.exe""", 1, False
