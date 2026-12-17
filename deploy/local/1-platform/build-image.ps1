# 從 fork 原始碼完整建置本機用的 Paperclip 映像檔（含 LLM Wiki 文件轉檔工具）。
#
#   pwsh ./build-image.ps1            # 建置並標成 paperclip:local
#   pwsh ./build-image.ps1 -Tag test  # 改標成 paperclip:test，不動目前使用中的 paperclip:local
#
# 1) repo 根目錄的 Dockerfile（production target，跳過 provider pack；commit 寫進 /api/health）
# 2) 再加一層 Containerfile.document-tools（pandoc、markitdown、pdfplumber…）
#
# 建置吃記憶體：預設只用 2 顆 CPU（cargo / node 會跟著降低平行度）。
# git 若設 core.autocrlf=true，檔案會變成 CRLF 導致建置失敗，先檢查。
param(
  [string]$Tag = "local",
  [string]$Cpus = "0-1"
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$runtime = if (Get-Command podman -ErrorAction SilentlyContinue) { "podman" } else { "docker" }

Push-Location $repo
try {
  # Only files stored as LF that were checked out as CRLF; files that are CRLF in the repo or
  # marked eol=crlf in .gitattributes (e.g. start-paperclip.ps1) are expected.
  $crlf = git ls-files --eol | Select-String "^i/lf\s+w/crlf" | Where-Object { $_ -notmatch "eol=crlf" } | Measure-Object | Select-Object -ExpandProperty Count
  if ($crlf -gt 0) {
    throw "工作目錄有 $crlf 個 CRLF 檔案。請先執行：git config core.autocrlf false; git config core.eol lf; git rm -rq --cached .; git reset --hard（先保存未 commit 的修改）"
  }
  $commit = git rev-parse --short HEAD
  $fullCommit = git rev-parse HEAD
  if (git status --porcelain --untracked-files=no) {
    Write-Warning "工作目錄有未 commit 的修改，映像檔會包含它們，但標記的 commit 是 $commit"
  }
  $base = "localhost/paperclip:build-$commit"
  $cpuArgs = if ($runtime -eq "podman" -and $Cpus) { @("--cpuset-cpus", $Cpus) } else { @() }

  Write-Host "==> [1/2] Paperclip（commit $commit）→ $base"
  & $runtime build @cpuArgs --target production --build-arg PAPERCLIP_SKIP_PROVIDER_PACK=1 --build-arg PAPERCLIP_BUILD_COMMIT=$fullCommit -t $base .
  if ($LASTEXITCODE -ne 0) { throw "Paperclip 映像檔建置失敗" }

  Write-Host "==> [2/2] 文件轉檔工具 → paperclip:$Tag"
  & $runtime build @cpuArgs -f deploy/local/1-platform/Containerfile.document-tools --build-arg BASE_IMAGE=$base -t "paperclip:$Tag" deploy/local/1-platform
  if ($LASTEXITCODE -ne 0) { throw "文件轉檔工具層建置失敗" }

  Write-Host "完成：localhost/paperclip:$Tag（commit $commit）"
} finally {
  Pop-Location
}
