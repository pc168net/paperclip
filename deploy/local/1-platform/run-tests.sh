#!/usr/bin/env bash
# macOS / Linux 版的 run-tests.ps1（Windows 請用 run-tests.ps1）。
# 在 Paperclip 映像檔裡跑自動化測試，主機不用裝 Node 套件。
#
#   ./run-tests.sh                          # LLM Wiki 外掛測試＋型別檢查，伺服器外掛相關測試
#   ./run-tests.sh -o plugin                # 只跑外掛（plugin｜server｜all）
#   ./run-tests.sh -o server -s plugin-worker-manager,plugin-agent-sessions
#   ./run-tests.sh -t                       # 另外對整個伺服器做型別檢查（約數分鐘、吃記憶體）
#
# 選項：-o 範圍、-s 伺服器測試檔名前綴（逗號分隔）、-t 伺服器型別檢查、-i 映像檔、-c cpuset。
# macOS 的 podman machine 不支援 cpuset，預設不限制 CPU；其他系統預設 0-1（-c "" 不限制）。
# 工作目錄的原始碼以唯讀方式掛進容器；改了依賴後要先重建映像檔。
set -euo pipefail

ONLY=all SERVER_TESTS=plugin- TYPECHECK=0 IMAGE=localhost/paperclip:local
if [ "$(uname -s)" = Darwin ]; then CPUS=${CPUS:-}; else CPUS=${CPUS-0-1}; fi
while getopts "o:s:ti:c:" opt; do
  case $opt in
    o) ONLY=$OPTARG ;;
    s) SERVER_TESTS=$OPTARG ;;
    t) TYPECHECK=1 ;;
    i) IMAGE=$OPTARG ;;
    c) CPUS=$OPTARG ;;
    *) echo "用法：$0 [-o all|plugin|server] [-s 前綴,...] [-t] [-i image] [-c cpuset]" >&2; exit 2 ;;
  esac
done
case $ONLY in all|plugin|server) ;; *) echo "-o 只能是 all、plugin、server" >&2; exit 2 ;; esac

repo=$(cd "$(dirname "$0")/../../.." && pwd)
if command -v podman >/dev/null 2>&1; then runtime=podman; else runtime=docker; fi
cpu_args=()
if [ "$runtime" = podman ] && [ -n "$CPUS" ]; then cpu_args=(--cpuset-cpus "$CPUS"); fi
failed=()

run_in_image() { # name workdir script mount...
  local name=$1 workdir=$2 script=$3; shift 3
  local vols=() m
  for m in "$@"; do vols+=(-v "$m"); done
  echo "==> $name"
  if "$runtime" run --rm ${cpu_args[@]+"${cpu_args[@]}"} --entrypoint sh -e NODE_ENV=test \
      "${vols[@]}" -w "$workdir" "$IMAGE" -c "$script"; then
    echo "通過：$name"
  else
    failed+=("$name"); echo "失敗：$name"
  fi
}

if [ "$ONLY" = all ] || [ "$ONLY" = plugin ]; then
  plugin="$repo/packages/plugins/plugin-llm-wiki"
  # The plugin's UI tests resolve react from the UI package inside the image.
  run_in_image "LLM Wiki 外掛：vitest＋型別檢查" /app/packages/plugins/plugin-llm-wiki '
ln -sf /app/ui/node_modules/react node_modules/react 2>/dev/null
node /app/node_modules/vitest/vitest.mjs run || exit 1
node_modules/.bin/tsc --noEmit -p . && echo "tsc: 0 errors"
' "$plugin/src:/app/packages/plugins/plugin-llm-wiki/src:ro" \
  "$plugin/tests:/app/packages/plugins/plugin-llm-wiki/tests:ro"
fi

if [ "$ONLY" = all ] || [ "$ONLY" = server ]; then
  filters=
  IFS=, read -ra names <<<"$SERVER_TESTS"
  for n in "${names[@]}"; do n=$(echo "$n" | xargs); filters="$filters src/__tests__/$n"; done
  if [ "$TYPECHECK" = 1 ]; then
    typecheck='NODE_OPTIONS=--max-old-space-size=3000 /app/node_modules/.bin/tsc -p tsconfig.json --outDir /tmp/tsc-out && echo "tsc: 0 errors"'
    label="伺服器：vitest（${SERVER_TESTS}）＋型別檢查"
  else
    typecheck=true
    label="伺服器：vitest（${SERVER_TESTS}）"
  fi
  run_in_image "$label" /app/server "node /app/node_modules/vitest/vitest.mjs run $filters || exit 1
$typecheck" "$repo/server/src:/app/server/src:ro"
fi

if [ ${#failed[@]} -gt 0 ]; then
  echo; echo "未通過：${failed[*]}"; exit 1
fi
echo; echo "全部通過"
