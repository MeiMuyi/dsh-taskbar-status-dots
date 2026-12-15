# Rebuild bin/TaskbarDots.exe from helper/Program.cs.
#
# The helper is a tiny WPF window, so the .NET Framework C# compiler that ships
# with Windows is enough; no SDK, no package restore, no network access.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "csc.exe not found at $csc (a .NET Framework 4.x install is required)."
}

$frameworkDir = Split-Path $csc
$wpfDir = Join-Path $frameworkDir 'WPF'
$references = @(
    (Join-Path $wpfDir 'PresentationFramework.dll'),
    (Join-Path $wpfDir 'PresentationCore.dll'),
    (Join-Path $wpfDir 'WindowsBase.dll'),
    (Join-Path $frameworkDir 'System.Xaml.dll'),
    (Join-Path $frameworkDir 'System.dll')
) | Where-Object { Test-Path $_ } | ForEach-Object { "/r:$_" }

$output = Join-Path $root 'bin\TaskbarDots.exe'
New-Item -ItemType Directory -Force (Split-Path $output) | Out-Null

& $csc /nologo /target:winexe /platform:x64 "/out:$output" $references (Join-Path $root 'helper\Program.cs')
if ($LASTEXITCODE -ne 0) {
    throw "csc failed with exit code $LASTEXITCODE"
}

Write-Host "Built $output"
