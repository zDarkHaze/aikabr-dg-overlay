$ErrorActionPreference = 'Stop'
$runtime = Join-Path $PSScriptRoot 'runtime'
[void](New-Item -ItemType Directory -Path $runtime -Force)
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$helper = Join-Path $runtime 'AIKABR-Capture-Helper.exe'
$sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'native') -Filter '*.cs' -File | ForEach-Object FullName)
& $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$helper" @sources
if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar o coletor Windows.' }
