#!/usr/bin/env bash
# 給 macOS / Linux 腳本 source 用：找出 Python 3.11 以上的執行方式，結果放在陣列 PYTHON_CMD。
# 順序：uv（PATH 或 pip --user 的 bin）→ python3.13/3.12/3.11 → python3（版本夠新才用）。
#   source common/python.sh; "${PYTHON_CMD[@]}" 2-org/apply-org.py
#
# 也可以直接執行：common/python.sh 2-org/apply-org.py --check

_find_python() {
  local uv=
  if command -v uv >/dev/null 2>&1; then uv=uv
  else
    local c
    for c in "$HOME"/Library/Python/*/bin/uv "$HOME"/.local/bin/uv "$HOME"/.cargo/bin/uv; do
      [ -x "$c" ] && { uv=$c; break; }
    done
  fi
  if [ -n "$uv" ]; then PYTHON_CMD=("$uv" run --python 3.12 python); return 0; fi

  local p
  for p in python3.13 python3.12 python3.11 python3; do
    if command -v "$p" >/dev/null 2>&1 && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null; then
      PYTHON_CMD=("$p"); return 0
    fi
  done
  echo "找不到 Python 3.11 以上（apply-org.py 需要 tomllib）。請安裝 uv（pip install --user uv）或 python 3.11+。" >&2
  return 1
}

_find_python || { return 1 2>/dev/null || exit 1; }

if [ "${BASH_SOURCE[0]}" = "$0" ]; then exec "${PYTHON_CMD[@]}" "$@"; fi
