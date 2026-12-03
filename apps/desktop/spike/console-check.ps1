# Launches shimtest.cmd in a NEW real console (cmd.exe), then attaches to that
# console and reads its screen buffer, proving GUI-subsystem output reaches it.
param([string]$Script)
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class Con {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool ReadConsoleOutputCharacterW(IntPtr h, StringBuilder sb, uint len, uint coord, out uint read);
  public static string Read(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return "ATTACH_FAILED " + Marshal.GetLastWin32Error();
    IntPtr h = CreateFileW("CONOUT$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    var sb = new StringBuilder(120 * 30);
    uint read; ReadConsoleOutputCharacterW(h, sb, 120 * 30, 0, out read);
    FreeConsole();
    return sb.ToString();
  }
}
"@
$p = Start-Process -FilePath cmd.exe -ArgumentList "/c `"$Script`" & ping -n 8 127.0.0.1 > nul" -WindowStyle Minimized -PassThru
Start-Sleep -Seconds 5
$text = [Con]::Read([uint32]$p.Id)
$text -split '(.{120})' | Where-Object { $_.Trim() } | ForEach-Object { $_.TrimEnd() } | Set-Content -Path "$env:TEMP\mb-console.txt"
