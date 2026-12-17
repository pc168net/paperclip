# 1-platform：平台建置

從 fork 原始碼建置本機用的 Paperclip 映像檔並啟動容器。映像檔內含：

- Paperclip 伺服器與 UI
- LLM Wiki 外掛：`packages/plugins/plugin-llm-wiki`
- 原生 LLM Wiki skill：`packages/plugins/plugin-llm-wiki/skills/`（wiki-maintainer、wiki-ingest、wiki-query、wiki-lint、index-refresh、paperclip-distill），由 2-org 套用時同步到組織
- Paperclip 內建 skill：repo 的 `skills/`，建立組織時自動安裝
- 文件轉檔工具（`Containerfile.document-tools`）：pandoc、markitdown、pdfplumber 等，讓 wiki 能匯入 PDF／Word／Excel／PowerPoint，映像檔約多 600 MB

修改上面任何一項（包含 skill 內容），都要重建映像檔、重啟容器，再執行一次 `2-org/apply-org.py`。

## 建置

```powershell
pwsh ./build-image.ps1            # 建置並標成 paperclip:local
pwsh ./build-image.ps1 -Tag test  # 改標成 paperclip:test，不動目前使用中的映像檔
```

macOS／Linux：

```bash
./build-image.sh                  # 建置並標成 paperclip:local
./build-image.sh -t test          # 改標成 paperclip:test
./build-image.sh -c 0-1           # 限制 CPU；macOS 預設不限制（podman machine 不支援 cpuset）
```

腳本做兩步：

1. repo 根目錄 `podman build --target production --build-arg PAPERCLIP_SKIP_PROVIDER_PACK=1`，標成 `paperclip:build-<commit>`
2. 再加上 `Containerfile.document-tools` 這一層

`.ps1` 與 Linux 的 `.sh` 預設只用 2 顆 CPU 以免記憶體不足（macOS 的 `.sh` 不限制）；開始前會檢查 git 是否把檔案 checkout 成 CRLF（會讓建置失敗）。

## 啟動

```powershell
pwsh ./start-paperclip.ps1
```

```bash
./start-paperclip.sh                                   # macOS／Linux；選項 -n 名稱 -v volume -i 映像檔 -m 記憶體 -c CPU 數
```

- 設定檔讀 `../secrets/paperclip.env`（從 `paperclip.env.example` 複製，填入兩個 secret：`openssl rand -hex 32`）
- 資料存在 podman volume `paperclip-data`，重建容器不會遺失
- 網址 http://localhost:3100；主機 port 取自設定檔的 `PORT`
- `-Name`、`-Volume`（`.sh` 為 `-n`、`-v`）可以另開一個實例（例如驗證用），`PAPERCLIP_SECRETS_DIR` 可以換設定檔資料夾

## 原始碼自動化測試

```powershell
pwsh ./run-tests.ps1                    # LLM Wiki 外掛測試＋型別檢查，伺服器 plugin-* 測試（約 5 分鐘）
pwsh ./run-tests.ps1 -Only plugin       # 只跑外掛
pwsh ./run-tests.ps1 -ServerTypecheck   # 另外對整個伺服器做型別檢查
```

macOS／Linux：

```bash
./run-tests.sh                          # 全部
./run-tests.sh -o plugin                # 只跑外掛
./run-tests.sh -t                       # 另外對整個伺服器做型別檢查
./run-tests.sh -o server -s plugin-worker-manager,plugin-agent-sessions
```

在映像檔裡執行，主機不用裝 Node 套件。原始碼以唯讀掛進容器，測的是目前的程式碼；改了依賴套件要先重建映像檔。
