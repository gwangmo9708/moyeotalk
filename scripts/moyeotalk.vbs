Option Explicit
Dim shell, fs, root, node, entry, command, quote
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
root = fs.GetParentFolderName(WScript.ScriptFullName)
If LCase(fs.GetFileName(root)) = "scripts" Then root = fs.GetParentFolderName(root)
shell.CurrentDirectory = root
node = "node.exe"
If WScript.Arguments.Count > 0 Then node = WScript.Arguments(0)
entry = fs.BuildPath(root, "server\index.js")
If Not fs.FileExists(entry) Then
    MsgBox "Moyeotalk server not found. Please reinstall.", 16, "Moyeotalk"
    WScript.Quit 1
End If
quote = Chr(34)
command = quote & node & quote & " --experimental-sqlite --disable-warning=ExperimentalWarning " & quote & entry & quote
On Error Resume Next
shell.Run command, 0, False
If Err.Number <> 0 Then
    MsgBox "Unable to start Moyeotalk. Check Node.js. " & Err.Description, 16, "Moyeotalk"
    WScript.Quit 1
End If
