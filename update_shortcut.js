const { execSync } = require("child_process");

const vbsScript = `
Set sh = CreateObject("WScript.Shell")
shortcutPath = "C:\\Users\\Administrador\\OneDrive\\Área de Trabalho\\OpenCode.lnk"
Set sc = sh.CreateShortcut(shortcutPath)
sc.TargetPath = "wscript.exe"
sc.Arguments = """C:\\Users\\Administrador\\.config\\opencode\\opencodegenkey\\launch_opencode_with_farm.vbs"""
sc.WorkingDirectory = "C:\\Users\\Administrador\\.config\\opencode\\opencodegenkey"
sc.IconLocation = "C:\\Users\\Administrador\\AppData\\Local\\Programs\\@opencode-aidesktop\\OpenCode.exe,0"
sc.Description = "OpenCode com HarborTokens Farm Integrado"
sc.Save
`;

require("fs").writeFileSync("C:\\Users\\Administrador\\.config\\opencode\\opencodegenkey\\set_shortcut.vbs", vbsScript, "utf8");
execSync('cscript.exe //nologo "C:\\Users\\Administrador\\.config\\opencode\\opencodegenkey\\set_shortcut.vbs"');
console.log("Desktop shortcut updated successfully!");
