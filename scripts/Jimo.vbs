' Starts Jimo without a console window: the desktop shortcut runs this through wscript.exe.
' It runs scripts/start.mjs (the same as "npm start") from the project folder and writes the
' log to %LOCALAPPDATA%\jimo-copilot\launcher.log (appended; rolled over past 5 MB). A second launch only brings the running
' Jimo forward (the app keeps a single instance).
Option Explicit
Dim sh, fso, root, logDir, node, cmd
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
logDir = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\jimo-copilot"
If Not fso.FolderExists(logDir) Then fso.CreateFolder logDir
node = "node"
If fso.FileExists(sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe") Then node = """" & sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"""
sh.CurrentDirectory = root
' the VS Code terminal sets ELECTRON_RUN_AS_NODE; a desktop launch must not inherit it
On Error Resume Next
sh.Environment("Process").Remove "ELECTRON_RUN_AS_NODE"
On Error GoTo 0
' the log is kept across launches (a crash or a rug is read afterwards); past 5 MB it rolls over
Dim logFile: logFile = logDir & "\launcher.log"
If fso.FileExists(logFile) Then
  If fso.GetFile(logFile).Size > 5000000 Then fso.CopyFile logFile, logDir & "\launcher.old.log", True: fso.DeleteFile logFile
End If
cmd = "cmd /c """ & node & " scripts\start.mjs >> """ & logFile & """ 2>&1"""
sh.Run cmd, 0, False
