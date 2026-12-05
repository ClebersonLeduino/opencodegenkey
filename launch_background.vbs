Set WshShell = CreateObject("WScript.Shell")

' Inicia OAI-Proxy oculto
WshShell.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Administrador\.config\opencode\oai-proxy\proxy.js""", 0, False

' Aguarda 1 segundo
WScript.Sleep 1000

' Inicia HarborTokens Daemon oculto
WshShell.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Administrador\.config\opencode\opencodegenkey\daemon.mjs""", 0, False
