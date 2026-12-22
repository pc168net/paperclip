# 在 Paperclip 映像檔裡跑自動化測試，主機不用裝 Node 套件。
#
#   pwsh ./run-tests.ps1                 # LLM Wiki 外掛測試＋型別檢查，伺服器外掛相關測試
#   pwsh ./run-tests.ps1 -Only plugin    # 只跑外掛
#   pwsh ./run-tests.ps1 -Only server -ServerTests plugin-worker-manager,plugin-agent-sessions
#   pwsh ./run-tests.ps1 -ServerTypecheck  # 另外對整個伺服器做型別檢查（約數分鐘、吃記憶體）
#
# 工作目錄的原始碼以唯讀方式掛進容器，測的是目前的程式碼；依賴套件用映像檔裡的，
# 所以改了 package.json 或依賴之後，要先用 build-image.ps1 重建映像檔。
param(
  [ValidateSet("all", "plugin", "server")]
  [string]$Only = "all",
  # 伺服器測試檔名前綴，逗號分隔；預設 plugin- 表示 server/src/__tests__/plugin-*.test.ts
  [string]$ServerTests = "plugin-",
  [switch]$ServerTypecheck,
  [string]$Image = "localhost/paperclip:local",
  [string]$Cpus = "0-1"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$runtime = if (Get-Command podman -ErrorAction SilentlyContinue) { "podman" } else { "docker" }
$cpuArgs = if ($runtime -eq "podman" -and $Cpus) { @("--cpuset-cpus", $Cpus) } else { @() }
$failed = @()

function Invoke-InImage([string]$Name, [string[]]$Mounts, [string]$Workdir, [string]$Script) {
  Write-Host "==> $Name" -ForegroundColor Cyan
  $volumeArgs = foreach ($m in $Mounts) { "-v"; $m }
  # .ps1 files are checked out with CRLF; sh must not see the carriage returns.
  & $runtime run --rm @cpuArgs --entrypoint sh -e NODE_ENV=test @volumeArgs -w $Workdir $Image -c ($Script -replace "`r", "")
  if ($LASTEXITCODE -ne 0) { $script:failed += $Name; Write-Host "失敗：$Name" -ForegroundColor Red }
  else { Write-Host "通過：$Name" -ForegroundColor Green }
}

if ($Only -in "all", "plugin") {
  $plugin = Join-Path $repo "packages/plugins/plugin-llm-wiki"
  # The plugin's UI tests resolve react from the UI package inside the image.
  Invoke-InImage "LLM Wiki 外掛：vitest＋型別檢查" @(
    "$plugin/src:/app/packages/plugins/plugin-llm-wiki/src:ro",
    "$plugin/tests:/app/packages/plugins/plugin-llm-wiki/tests:ro"
  ) "/app/packages/plugins/plugin-llm-wiki" @'
ln -sf /app/ui/node_modules/react node_modules/react 2>/dev/null
node /app/node_modules/vitest/vitest.mjs run || exit 1
node_modules/.bin/tsc --noEmit -p . && echo "tsc: 0 errors"
'@
}

if ($Only -in "all", "server") {
  $filters = ($ServerTests -split "," | ForEach-Object { "src/__tests__/$($_.Trim())" }) -join " "
  $typecheck = if ($ServerTypecheck) {
    'NODE_OPTIONS=--max-old-space-size=3000 /app/node_modules/.bin/tsc -p tsconfig.json --outDir /tmp/tsc-out && echo "tsc: 0 errors"'
  } else { 'true' }
  Invoke-InImage "伺服器：vitest（$ServerTests）$(if ($ServerTypecheck) { '＋型別檢查' })" @(
    "$repo/server/src:/app/server/src:ro"
  ) "/app/server" @"
node /app/node_modules/vitest/vitest.mjs run $filters || exit 1
$typecheck
"@
}

if ($failed.Count) {
  Write-Host "`n未通過：$($failed -join '、')" -ForegroundColor Red
  exit 1
}
Write-Host "`n全部通過" -ForegroundColor Green
