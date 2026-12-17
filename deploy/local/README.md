# 本機 Paperclip：四包可重現部署

整套環境分成四包，在新機器上依序執行就能重建到「LLM Wiki 可用」的狀態。

| 包 | 內容 | 主要指令 |
|---|---|---|
| [1-platform](1-platform/README.md) | 從 fork 原始碼建置映像檔：Paperclip、LLM Wiki 外掛、原生 LLM Wiki skill、Paperclip 內建 skill、文件轉檔工具；啟動容器；原始碼自動化測試 | `build-image`、`start-paperclip`、`run-tests`（`.ps1` 給 Windows、`.sh` 給 macOS／Linux） |
| [2-org](2-org/README.md) | 組織宣告與套用：管理員、組織「創新科」、LiteLLM 連線與模型、外掛、wiki 設定、Wiki Maintainer 的 adapter／模型／skill、組織自訂 skill | `org.toml`、`apply-org.py`（`--check` 只比對） |
| [3-tests](3-tests/README.md) | 測試文件與外圍驗證：wiki 建立流程、問答 agent、board API key 外部串接、Ask 頁瀏覽器測試；流程說明與實測報告 | `run-e2e`（`.ps1`／`.sh`） |
| [4-release](4-release/README-OFFLINE.md) | 離線交付：建置端把映像檔、組織宣告與校驗檔打成交付包；內網離線主機校驗、載入、啟動（IT），再由系統管理員執行 `apply-org.sh` 套用組織（只需 bash + podman） | `pack-release.sh`（建置端）、`deploy-release.sh`、`apply-org.sh`（離線主機） |

第一、二、四包是正式環境的一部分；第三包會建立自己的測試資料（測試 agent、board key、wiki 頁面），不屬於組織宣告。

## 從零重建

腳本分兩套：Windows 用 `.ps1`（PowerShell 7 `pwsh`），macOS／Linux 用 `.sh`（bash）。macOS 的 podman machine 不支援 `--cpuset-cpus`，`.sh` 在 macOS 預設不限制 CPU；`.ps1` 預設限制 2 顆 CPU，不要在 macOS 上用。

Windows：

```powershell
cd deploy/local
mkdir secrets
cp 1-platform/paperclip.env.example secrets/paperclip.env   # 填入兩個 secret：openssl rand -hex 32
cp 2-org/litellm.env.example secrets/litellm.env           # 填入 LiteLLM 金鑰

pwsh 1-platform/build-image.ps1          # 約 30～40 分鐘
pwsh 1-platform/start-paperclip.ps1      # http://localhost:3100
python 2-org/apply-org.py                # 建立組織、連線、外掛、wiki
python 2-org/apply-org.py --check        # 確認與宣告一致
pwsh 3-tests/run-e2e.ps1                 # 外圍測試（選擇性）
```

macOS／Linux：

```bash
cd deploy/local
mkdir secrets
cp 1-platform/paperclip.env.example secrets/paperclip.env   # 填入兩個 secret：openssl rand -hex 32
cp 2-org/litellm.env.example secrets/litellm.env           # 填入 LiteLLM 金鑰

./1-platform/build-image.sh              # 約 30～40 分鐘
./1-platform/start-paperclip.sh          # http://localhost:3100
./common/python.sh 2-org/apply-org.py    # 需要 Python 3.11+；會自動用 uv 或 python3.11+
./common/python.sh 2-org/apply-org.py --check
./3-tests/run-e2e.sh                     # 外圍測試（選擇性）
```

## 機密檔

全部集中在 `secrets/`（整個資料夾列入 `.gitignore`）。換機器時只要帶走這個資料夾。

| 檔案 | 用途 | 來源 |
|---|---|---|
| `paperclip.env` | 容器設定與兩個 secret；換掉 `BETTER_AUTH_SECRET` 會讓所有人登出 | 從 `1-platform/paperclip.env.example` 複製後填入 |
| `litellm.env` | LiteLLM 金鑰 | 從 `2-org/litellm.env.example` 複製後填入 |
| `admin-credentials.json` | 管理員帳密 | `apply-org.py` 第一次執行時產生；換到新實例時會用同一組帳密註冊 |
| `test-board-key.json` | 測試用 board API key | `3-tests/test-external-api.py` 產生，過期會自動重建 |

## 對其他實例操作

`apply-org.py` 和 3-tests 的腳本都看這三個環境變數（見 `common/paperclip_client.py`），例如驗證用的乾淨實例：

```powershell
$env:PAPERCLIP_SECRETS_DIR = "D:\some\other-secrets"   # 裡面放 PORT=3101 的 paperclip.env 和 litellm.env
pwsh 1-platform/start-paperclip.ps1 -Name paperclip-verify -Volume paperclip-verify-data
$env:PAPERCLIP_URL = "http://localhost:3101"; $env:PAPERCLIP_CONTAINER = "paperclip-verify"
python 2-org/apply-org.py
```

## 離線部署（內網主機）

部署環境無法連網時，在建置端打包、搬到離線主機執行。目標主機為 amd64（例如 RHEL 8）而建置端是 Apple Silicon 時，先加 `-p linux/amd64`（經模擬，建置很慢）：

```bash
./1-platform/build-image.sh -p linux/amd64
./4-release/pack-release.sh -o ~/out -s 2G      # 產生 paperclip-release-<tag>-<commit>.tar
# 搬到離線主機後：
tar -xf paperclip-release-*.tar && cd paperclip-release-*/
./deploy-release.sh                              # 第一段（IT）：校驗 → 載入 → 啟動
./apply-org.sh                                   # 第二段（系統管理員）：套用組織 → 比對
```

升級、回滾與參數見 [4-release/README-OFFLINE.md](4-release/README-OFFLINE.md)。正式的 systemd／Quadlet 與 Nginx 設定見 `doc/COMPANY-AIRGAP-DEVELOPMENT-AND-DEPLOYMENT-GUIDE.md`。

## 不在這幾包裡的東西

- **wiki 內容與 issue 紀錄**：執行時產生的資料，存在 podman volume `paperclip-data`（wiki 本身有外掛管理的 git，在 `/paperclip/wiki/<前綴>.git`）。需要保存時用 `podman volume export paperclip-data -o 檔名.tar` 備份。
