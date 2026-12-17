#!/usr/bin/env bash
# macOS / Linux 版的 build-image.ps1（Windows 請用 build-image.ps1）。
#
#   ./build-image.sh                # 建置並標成 paperclip:local
#   ./build-image.sh -t test        # 改標成 paperclip:test
#   ./build-image.sh -c 0-1         # 限制 CPU（podman --cpuset-cpus）
#   ./build-image.sh -p linux/amd64 # 指定目標平台（Apple Silicon 為離線 RHEL 主機建置時用；經模擬，會很慢）
#
# macOS 的 podman machine 不支援 cpuset 控制器，所以 macOS 預設不限制 CPU；
# 其他系統預設 0-1。改用環境變數 CPUS 或 -c 覆寫（-c "" 表示不限制）。
set -euo pipefail

TAG=local PLATFORM=
if [ "$(uname -s)" = Darwin ]; then CPUS=${CPUS:-}; else CPUS=${CPUS-0-1}; fi
while getopts "t:c:p:" opt; do
  case $opt in
    t) TAG=$OPTARG ;;
    c) CPUS=$OPTARG ;;
    p) PLATFORM=$OPTARG ;;
    *) echo "用法：$0 [-t tag] [-c cpuset] [-p platform]" >&2; exit 2 ;;
  esac
done

here=$(cd "$(dirname "$0")" && pwd)
# PAPERCLIP_REPO：腳本被複製到交接資料夾時，指向 Paperclip 原始碼 repo
repo=${PAPERCLIP_REPO:-$(cd "$here/../../.." && pwd)}
if command -v podman >/dev/null 2>&1; then runtime=podman; else runtime=docker; fi
cpu_args=()
plat_args=()
if [ -n "$PLATFORM" ]; then plat_args=(--platform "$PLATFORM"); fi
if [ "$runtime" = podman ] && [ -n "$CPUS" ]; then cpu_args=(--cpuset-cpus "$CPUS"); fi

cd "$repo"
crlf=$(git ls-files --eol | grep -E '^i/lf +w/crlf' | grep -vc 'eol=crlf' || true)
if [ "$crlf" -gt 0 ]; then
  echo "工作目錄有 $crlf 個 CRLF 檔案。請先執行：git config core.autocrlf false; git config core.eol lf; git rm -rq --cached .; git reset --hard（先保存未 commit 的修改）" >&2
  exit 1
fi
commit=$(git rev-parse --short HEAD)
full_commit=$(git rev-parse HEAD)
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "警告：工作目錄有未 commit 的修改，映像檔會包含它們，但標記的 commit 是 $commit" >&2
fi
base="localhost/paperclip:build-$commit"

echo "==> [1/2] Paperclip（commit ${commit}）→ $base"
"$runtime" build ${cpu_args[@]+"${cpu_args[@]}"} ${plat_args[@]+"${plat_args[@]}"} --target production \
  --build-arg PAPERCLIP_SKIP_PROVIDER_PACK=1 --build-arg PAPERCLIP_BUILD_COMMIT="$full_commit" \
  -t "$base" .

echo "==> [2/2] 文件轉檔工具 → paperclip:$TAG"
"$runtime" build ${cpu_args[@]+"${cpu_args[@]}"} ${plat_args[@]+"${plat_args[@]}"} -f "$here/Containerfile.document-tools" \
  --build-arg BASE_IMAGE="$base" -t "paperclip:$TAG" "$here"

echo "完成：localhost/paperclip:$TAG（commit ${commit}）"
