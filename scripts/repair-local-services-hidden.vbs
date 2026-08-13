Option Explicit

Dim fileSystem, shell, scriptPath, command

Set fileSystem = CreateObject("Scripting.FileSystemObject")
scriptPath = fileSystem.BuildPath( _
    fileSystem.GetParentFolderName(WScript.ScriptFullName), _
    "repair-local-services.ps1" _
)

command = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass " & _
          "-WindowStyle Hidden -File """ & scriptPath & """"

Set shell = CreateObject("WScript.Shell")
shell.Run command, 0, True
