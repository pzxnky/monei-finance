' Starts Monei Finance in the background (no window). Used by the "Start with Windows" shortcut.
' The server writes its own log to data\logs\server.log. Optional argument: full path to node.exe.
Option Explicit
Dim sh, fso, root, node
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
node = "node.exe"
If WScript.Arguments.Count > 0 Then node = WScript.Arguments(0)
sh.CurrentDirectory = root
' 0 = hidden window, False = do not wait
sh.Run """" & node & """ """ & root & "\src\server.js""", 0, False
