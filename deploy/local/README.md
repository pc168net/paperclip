# 本機 Paperclip：平台建置

此目錄提供可重現的本機部署平台：從原始碼建置映像檔（Paperclip、LLM Wiki 外掛、原生 LLM Wiki skill、Paperclip 內建 skill、文件轉檔工具）、啟動容器，並執行原始碼自動化測試。

| 包 | 內容 | 主要指令 |
|---|---|---|
| [1-platform](1-platform/README.md) | 建置映像檔、啟動容器、原始碼自動化測試 | `build-image`、`start-paperclip`、`run-tests`（`.ps1` 給 Windows、`.sh` 給 macOS／Linux） |

組織宣告、外圍測試與離線交付不在此分支內。

## 從零重建

腳本分兩套：Windows 用 `.ps1`（PowerShell 7 `pwsh`），macOS／Linux 用 `.sh`（bash）。macOS 的 podman machine 不支援 `--cpuset-cpus`，`.sh` 在 macOS 預設不限制 CPU；`.ps1` 預設限制 2 顆 CPU，不要在 macOS 上用。

Windows：

```powershell
cd deploy/local
mkdir secrets
cp 1-platform/paperclip.env.example secrets/paperclip.env   # 填入兩個 secret：openssl rand -hex 32

pwsh 1-platform/build-image.ps1          # 約 30～40 分鐘
pwsh 1-platform/start-paperclip.ps1      # http://localhost:3100
```

macOS／Linux：

```bash
cd deploy/local
mkdir secrets
cp 1-platform/paperclip.env.example secrets/paperclip.env   # 填入兩個 secret：openssl rand -hex 32

./1-platform/build-image.sh              # 約 30～40 分鐘
./1-platform/start-paperclip.sh          # http://localhost:3100
```

## 機密檔

放在 `secrets/`（整個資料夾列入 `.gitignore`）。換機器時只要帶走這個資料夾。

| 檔案 | 用途 | 來源 |
|---|---|---|
| `paperclip.env` | 容器設定與兩個 secret；換掉 `BETTER_AUTH_SECRET` 會讓所有人登出 | 從 `1-platform/paperclip.env.example` 複製後填入 |

## 對其他實例操作

啟動腳本讀 `PAPERCLIP_SECRETS_DIR`，例如驗證用的乾淨實例：

```powershell
$env:PAPERCLIP_SECRETS_DIR = "D:\some\other-secrets"   # 裡面放 PORT=3101 的 paperclip.env
pwsh 1-platform/start-paperclip.ps1 -Name paperclip-verify -Volume paperclip-verify-data
```

## 不在版本控制裡的東西

- **wiki 內容與 issue 紀錄**：執行時產生的資料，存在 podman volume `paperclip-data`（wiki 本身有外掛管理的 git，在 `/paperclip/wiki/<前綴>.git`）。需要保存時用 `podman volume export paperclip-data -o 檔名.tar` 備份。
