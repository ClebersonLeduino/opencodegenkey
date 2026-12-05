Set WshShell = CreateObject("WScript.Shell")
Set objWMIService = GetObject("winmgmts:\\.\root\cimv2")

' 1. Trava de processo unico via WMI (sem depender de arquivos temporarios)
Set colProcesses = objWMIService.ExecQuery("Select * from Win32_Process Where (Name = 'wscript.exe' Or Name = 'cscript.exe') And CommandLine Like '%keep_alive.vbs%'")
If colProcesses.Count > 1 Then
  WScript.Quit 0
End If

Do
  ' 2. Verifica se o OAI-Proxy (porta 8097) esta respondendo
  Dim http, port8097Up
  port8097Up = False
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 2000, 2000, 2000, 2000
  http.open "GET", "http://127.0.0.1:8097/health", False
  http.send
  If Err.Number = 0 Then
    If http.status = 200 Then port8097Up = True
  End If
  On Error GoTo 0

  If Not port8097Up Then
    ' Libera qualquer processo travado/zumbi antes de subir nova instancia
    WshShell.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Administrador\.config\opencode\opencodegenkey\free_ports.mjs""", 0, True
    WshShell.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Administrador\.config\opencode\oai-proxy\proxy.js""", 0, False
  End If

  ' 3. Mantem o daemon do HarborTokens ativo na porta 8098
  Dim http8098, port8098Up
  port8098Up = False
  On Error Resume Next
  Set http8098 = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http8098.setTimeouts 2000, 2000, 2000, 2000
  http8098.open "GET", "http://127.0.0.1:8098/health", False
  http8098.send
  If Err.Number = 0 Then
    If http8098.status = 200 Then port8098Up = True
  End If
  On Error GoTo 0

  If Not port8098Up Then
    WshShell.Run """C:\Program Files\nodejs\node.exe"" ""C:\Users\Administrador\.config\opencode\opencodegenkey\daemon.mjs""", 0, False
  End If

  WScript.Sleep 5000
Loop
