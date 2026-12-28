[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_.@-]*$')][string]$Server,
    [Parameter(Mandatory)][ValidatePattern('^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$')][string]$PublicOrigin
)

$ErrorActionPreference = 'Stop'
$sshConfig = Join-Path $env:USERPROFILE '.ssh/config'
if (-not (Test-Path -LiteralPath $sshConfig)) { throw 'The configured SSH config file is missing.' }
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$sourceVersion = [string](Get-Content -Raw -LiteralPath (Join-Path $root 'apps/desktop/package.json') | ConvertFrom-Json).version
$build = Get-Content -Raw -LiteralPath (Join-Path $root 'artifacts/windows/manifest.json') | ConvertFrom-Json
if ($build.version -ne $sourceVersion) { throw 'Windows build manifest differs from source version; rebuild before publishing.' }
$artifact = $build.installer
$artifactPath = Join-Path $root "artifacts/windows/$($artifact.file)"
if (-not (Test-Path -LiteralPath $artifactPath)) { throw "Windows installer not found: $artifactPath" }
if ((Get-Item -LiteralPath $artifactPath).Length -ne $artifact.sizeBytes -or (Get-FileHash -LiteralPath $artifactPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $artifact.sha256) {
    throw 'Windows installer hash or size differs from its build manifest.'
}

$publicManifest = Invoke-RestMethod -Uri "$PublicOrigin/codex-assistant/downloads/manifest.json" -TimeoutSec 30
if (-not $publicManifest.downloads.android) { throw 'Current public manifest has no Android entry to preserve.' }
$file = "CodexAssistant-$sourceVersion.exe"
$baseUrl = "$PublicOrigin/codex-assistant/downloads"
$manifest = [ordered]@{
    product = 'CodexAssistant'
    protocolVersion = 'codex-assistant.v4'
    version = $sourceVersion
    releasedAt = (Get-Date).ToUniversalTime().ToString('o')
    downloads = [ordered]@{
        windows = [ordered]@{
            versionName = $sourceVersion
            file = $file
            url = "$baseUrl/$file"
            sha256 = $artifact.sha256
            sizeBytes = $artifact.sizeBytes
            signatureStatus = $build.signatureStatus
        }
        android = $publicManifest.downloads.android
    }
}
$manifestPath = Join-Path $root 'artifacts/windows/joint-manifest.json'
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 12) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
$remoteStage = '/tmp/codex-assistant-windows-' + [guid]::NewGuid().ToString('N')
ssh -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes $Server "mkdir -m 700 '$remoteStage'"
if ($LASTEXITCODE) { throw 'Unable to create upload directory.' }
try {
    scp -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes -- $artifactPath "${Server}:$remoteStage/$file"
    if ($LASTEXITCODE) { throw 'Unable to upload Windows installer.' }
    scp -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes -- $manifestPath "${Server}:$remoteStage/manifest.json"
    if ($LASTEXITCODE) { throw 'Unable to upload Windows joint manifest.' }
    $remote = @'
import hashlib, json, os, shutil, sys, urllib.request
from pathlib import Path

stage = Path(sys.argv[1])
destination = Path('/srv/www/codex-assistant/downloads')
manifest_path = destination / 'manifest.json'
raw = (stage / 'manifest.json').read_bytes()
manifest = json.loads(raw)
previous = json.loads(manifest_path.read_bytes()) if manifest_path.exists() else None

def digest(source):
    result = hashlib.sha256()
    size = 0
    while chunk := source.read(1024 * 1024):
        result.update(chunk)
        size += len(chunk)
    return result.hexdigest(), size

entry = manifest['downloads']['windows']
assert Path(entry['file']).name == entry['file']
if previous:
    old = previous['downloads']['windows']
    assert tuple(map(int, entry['versionName'].split('.'))) >= tuple(map(int, old['versionName'].split('.'))), 'Windows version downgrade refused'
expected = (entry['sha256'], entry['sizeBytes'])
with (stage / entry['file']).open('rb') as source:
    assert digest(source) == expected, 'Windows upload verification failed'
target = destination / entry['file']
if target.exists():
    with target.open('rb') as source:
        assert digest(source) == expected, 'Immutable Windows artifact already exists with different bytes'
else:
    temporary = destination / ('.' + stage.name + '-' + entry['file'])
    shutil.copyfile(stage / entry['file'], temporary)
    os.chmod(temporary, 0o644)
    try:
        os.link(temporary, target)
    finally:
        temporary.unlink()
with urllib.request.urlopen(entry['url'], timeout=180) as response:
    assert 'immutable' in response.headers.get('Cache-Control', '')
    assert digest(response) == expected, 'Public Windows download verification failed'
temporary_manifest = destination / ('.' + stage.name + '-manifest.json')
temporary_manifest.write_bytes(raw)
os.chmod(temporary_manifest, 0o644)
os.replace(temporary_manifest, manifest_path)
with urllib.request.urlopen(sys.argv[2] + '/manifest.json', timeout=30) as response:
    assert 'no-store' in response.headers.get('Cache-Control', '')
    assert response.read() == raw, 'Public joint manifest verification failed'
(stage / entry['file']).unlink()
(stage / 'manifest.json').unlink()
stage.rmdir()
print('Windows client published and verified')
'@
    $remote | ssh -F $sshConfig -o BatchMode=yes -o StrictHostKeyChecking=yes $Server "sudo -n python3 - '$remoteStage' '$baseUrl'"
    if ($LASTEXITCODE) { throw 'Windows client publication failed; inspect the upload directory and current manifest.' }
    $published = Invoke-WebRequest -Uri "$baseUrl/manifest.json" -TimeoutSec 30
    if ([string]$published.Content -cne [IO.File]::ReadAllText($manifestPath)) { throw 'External joint manifest verification failed.' }
    Write-Output "Published Windows $sourceVersion; Android entry preserved from current manifest."
} finally {
    Remove-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue
}
