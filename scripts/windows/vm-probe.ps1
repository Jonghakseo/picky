# Runs inside the disposable Windows 11 x64 VM (.github/workflows/windows-x64-vm.yml),
# started by C:\OEM\install.bat on the logged-on desktop. Windows PowerShell 5.1.
# Writes evidence to -OutDir and exits non-zero when a check fails.
# To test an app, stage its installer next to this file and add a Step for it.
param([Parameter(Mandatory = $true)][string]$OutDir)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # the progress bar makes 5.1 downloads very slow
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Work = Join-Path $env:SystemDrive 'picky-probe'
New-Item -ItemType Directory -Force $Work | Out-Null
$Failures = New-Object System.Collections.Generic.List[string]
$Report = [ordered]@{}

function Step([string]$Name, [scriptblock]$Body) {
    Write-Output "== $Name"
    try { . $Body }
    catch {
        $Failures.Add("${Name}: $($_.Exception.Message)")
        Write-Output "FAILED: $($_.Exception.Message)"
    }
}

function Save-Screenshot([string]$Name) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $Bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $Bitmap = New-Object System.Drawing.Bitmap $Bounds.Width, $Bounds.Height
    $Graphics = [System.Drawing.Graphics]::FromImage($Bitmap)
    try {
        $Graphics.CopyFromScreen($Bounds.Location, [System.Drawing.Point]::Empty, $Bounds.Size)
        $Local = Join-Path $Work $Name
        $Bitmap.Save($Local, [System.Drawing.Imaging.ImageFormat]::Png)
        Copy-Item $Local (Join-Path $OutDir $Name) -Force
    }
    finally { $Graphics.Dispose(); $Bitmap.Dispose() }
}

Step 'Windows version and architecture' {
    $Version = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $OS = Get-CimInstance Win32_OperatingSystem
    $Report.caption = $OS.Caption
    $Report.display_version = $Version.DisplayVersion
    $Report.build = "$($Version.CurrentBuild).$($Version.UBR)"
    $Report.ver = (cmd.exe /c ver | Out-String).Trim()
    $Report.architecture = $env:PROCESSOR_ARCHITECTURE
    $Report.product_type = $OS.ProductType # 1 = client, 3 = server
    $Report.memory_mb = [int]($OS.TotalVisibleMemorySize / 1024)
    $Report.free_memory_mb = [int]($OS.FreePhysicalMemory / 1024)
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw "Expected AMD64, got $env:PROCESSOR_ARCHITECTURE" }
    if ([int]$Version.CurrentBuild -lt 22000 -or $OS.ProductType -ne 1) { throw 'Expected a Windows 11 client' }
}

Step 'Display, session and UAC' {
    $Report.display = @(Get-CimInstance Win32_VideoController |
        Select-Object Name, DriverVersion, CurrentHorizontalResolution, CurrentVerticalResolution)
    $Report.session_id = (Get-Process -Id $PID).SessionId
    $Identity = New-Object Security.Principal.WindowsPrincipal ([Security.Principal.WindowsIdentity]::GetCurrent())
    $Report.elevated = $Identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $Report.uac_enabled = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System').EnableLUA
}

Step 'systeminfo' {
    systeminfo.exe | Out-File (Join-Path $OutDir 'systeminfo.txt') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw "systeminfo exited with $LASTEXITCODE" }
}

Step 'Portable Node' {
    $NodeVersion = (Get-Content 'C:\OEM\node-version.txt' -Raw).Trim()
    $Base = "https://nodejs.org/dist/v$NodeVersion"
    $File = "node-v$NodeVersion-win-x64.zip"
    $Zip = Join-Path $Work $File
    Invoke-WebRequest -UseBasicParsing "$Base/$File" -OutFile $Zip
    $Sums = Join-Path $Work 'SHASUMS256.txt'
    Invoke-WebRequest -UseBasicParsing "$Base/SHASUMS256.txt" -OutFile $Sums
    $Line = Get-Content $Sums | Where-Object { $_.EndsWith("  $File") }
    if (-not $Line) { throw "No checksum for $File" }
    if ((Get-FileHash $Zip -Algorithm SHA256).Hash -ne $Line.Split(' ')[0]) { throw "Checksum mismatch for $File" }
    Expand-Archive $Zip -DestinationPath $Work -Force
    $Node = Join-Path $Work "node-v$NodeVersion-win-x64\node.exe"
    $Report.node = (& $Node -p "[process.version, process.platform, process.arch].join(' ')" | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw "node exited with $LASTEXITCODE" }
    if ($Report.node -ne "v$NodeVersion win32 x64") { throw "Unexpected node output: $($Report.node)" }
}

Step 'Screenshot' { Save-Screenshot 'desktop.png' }

$Report.failures = @($Failures)
$Report.ok = $Failures.Count -eq 0
$Json = $Report | ConvertTo-Json -Depth 5
$Json | Out-File (Join-Path $OutDir 'probe.json') -Encoding utf8
Write-Output $Json
if ($Failures.Count) { exit 1 }
exit 0
