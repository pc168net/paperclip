#!/usr/bin/env bash
# macOS / Linux 版的 start-paperclip.ps1（Windows 請用 start-paperclip.ps1）。
#
#   ./start-paperclip.sh
#   ./start-paperclip.sh -n paperclip-verify -v paperclip-verify-data   # 另開一個乾淨實例
#
# 選項：-i 映像檔、-n 容器名、-v volume、-m 記憶體、-c CPU 數。
# 設定檔讀 <機密檔資料夾>/paperclip.env（預設 deploy/local/secrets，可用 PAPERCLIP_SECRETS_DIR 改）。
set -euo pipefail

IMAGE=localhost/paperclip:local NAME=paperclip VOLUME=paperclip-data MEMORY=3g CPUS=2
while getopts "i:n:v:m:c:" opt; do
  case $opt in
    i) IMAGE=$OPTARG ;;
    n) NAME=$OPTARG ;;
    v) VOLUME=$OPTARG ;;
    m) MEMORY=$OPTARG ;;
    c) CPUS=$OPTARG ;;
    *) echo "用法：$0 [-i image] [-n name] [-v volume] [-m memory] [-c cpus]" >&2; exit 2 ;;
  esac
done

secrets=${PAPERCLIP_SECRETS_DIR:-$(cd "$(dirname "$0")/../secrets" 2>/dev/null && pwd || echo "$(dirname "$0")/../secrets")}
env_file="$secrets/paperclip.env"
[ -f "$env_file" ] || { echo "找不到 ${env_file}（從 paperclip.env.example 複製並填入 secret）" >&2; exit 1; }
port=$(grep -E '^[[:space:]]*PORT[[:space:]]*=' "$env_file" | head -n1 | cut -d= -f2- | tr -d '[:space:]"'"'" || true)
port=${port:-3100}

podman rm -f "$NAME" >/dev/null 2>&1 || true
podman volume exists "$VOLUME" || podman volume create "$VOLUME" >/dev/null

podman run -d --name "$NAME" \
  -p "${port}:${port}" \
  -v "${VOLUME}:/paperclip" \
  --env-file "$env_file" \
  --cpus "$CPUS" --memory "$MEMORY" --pids-limit 2048 \
  --stop-timeout 90 \
  "$IMAGE" >/dev/null

echo "等待 Paperclip 啟動（${NAME}）..."
deadline=$((SECONDS + 300))
health=
while [ $SECONDS -lt $deadline ]; do
  if health=$(curl -s -m 3 "http://localhost:${port}/api/health") && [ -n "$health" ]; then break; fi
  health=
  sleep 2
done
if [ -z "$health" ]; then
  podman logs --tail 40 "$NAME" || true
  echo "Paperclip 未在 300 秒內啟動" >&2
  exit 1
fi
echo "已啟動：http://localhost:${port}  容器=${NAME}  volume=${VOLUME}"
echo "$health"
