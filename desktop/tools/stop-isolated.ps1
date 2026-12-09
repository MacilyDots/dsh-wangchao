param([string]$Exe)

# Stop only the isolated instance whose executable path matches the given dist artifact.
$procs = @(Get-CimInstance Win32_Process -Filter "Name='YuShuFang.exe'" | Where-Object { $_.ExecutablePath -eq $Exe })

if ($procs.Count -gt 0) {
    foreach ($p in $procs) {
        try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch { }
    }
    Write-Output "[YuShuFang] stopped $($procs.Count) isolated instance(s): $Exe"
} else {
    Write-Output "[YuShuFang] no isolated instance running at $Exe"
}