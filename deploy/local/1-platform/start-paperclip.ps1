# 啟動（或重建）本機 Paperclip 容器。資料保存在 podman volume，重建容器不會遺失組織、帳號、
# 外掛、AI 連線與 wiki 內容。
#
#   pwsh ./start-paperclip.ps1
#   pwsh ./start-paperclip.ps1 -Name paperclip-verify -Volume paperclip-verify-data   # 另開一個乾淨實例
#
# 設定檔讀 <機密檔資料夾>/paperclip.env（預設 deploy/local/secrets，可用環境變數 PAPERCLIP_SECRETS_DIR 改）。
# 主機 port 取自設定檔的 PORT，必須與容器內相同（server 會把 localhost 網址改寫成自己的監聽 port）。
param(
  [string]$Image = 'localhost/paperclip:local',
  [string]$Name = 'paperclip',
  [string]$Volume = 'paperclip-data',
  [string]$Memory = '3g',
  [string]$Cpus = '2'
)
$ErrorActionPreference = 'Stop'
$secrets = if ($env:PAPERCLIP_SECRETS_DIR) { $env:PAPERCLIP_SECRETS_DIR } else { Join-Path $PSScriptRoot '../secrets' }
$envFile = Join-Path $secrets 'paperclip.env'
if (-not (Test-Path $envFile)) { throw "找不到 $envFile（從 paperclip.env.example 複製並填入 secret）" }
$portLine = Get-Content $envFile | Where-Object { $_ -match '^\s*PORT\s*=' } | Select-Object -First 1
$port = if ($portLine) { ($portLine -split '=', 2)[1].Trim() } else { '3100' }

podman rm -f $Name 2>$null | Out-Null
podman volume exists $Volume; if ($LASTEXITCODE -ne 0) { podman volume create $Volume | Out-Null }

podman run -d --name $Name `
  -p "${port}:${port}" `
  -v "${Volume}:/paperclip" `
  --env-file $envFile `
  --cpus $Cpus --memory $Memory --pids-limit 2048 `
  --stop-timeout 90 `
  $Image | Out-Null

Write-Host "等待 Paperclip 啟動（$Name）..."
# curl.exe -m 有硬性逾時；Invoke-RestMethod 在連線已建立但尚未回應時可能卡住。
$h = $null
$deadline = (Get-Date).AddSeconds(300)
while ((Get-Date) -lt $deadline) {
  $raw = curl.exe -s -m 3 "http://localhost:${port}/api/health" 2>$null
  if ($LASTEXITCODE -eq 0 -and $raw) { $h = $raw | ConvertFrom-Json; break }
  Start-Sleep 2
}
if (-not $h) { podman logs --tail 40 $Name; throw 'Paperclip 未在 300 秒內啟動' }
Write-Host ("已啟動：http://localhost:{0}  容器={1}  volume={2}  commit={3}  bootstrap={4}" -f $port, $Name, $Volume, $h.commit, $h.bootstrapStatus) -ForegroundColor Green
