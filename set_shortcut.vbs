Set sh = CreateObject("WScript.Shell")
desktop = sh.SpecialFolders("Desktop")
shortcutPath = desktop & "\OpenCode.lnk"
Set sc = sh.CreateShortcut(shortcutPath)
sc.TargetPath = "wscript.exe"
sc.Arguments = """C:\Users\Administrador\.config\opencode\opencodegenkey\launch_opencode_with_farm.vbs"""
sc.WorkingDirectory = "C:\Users\Administrador\.config\opencode\opencodegenkey"
sc.IconLocation = "C:\Users\Administrador\AppData\Local\Programs\@opencode-aidesktop\OpenCode.exe,0"
sc.Description = "OpenCode com HarborTokens Farm Integrado"
sc.Save
WScript.Echo "Shortcut saved: " & shortcutPath
