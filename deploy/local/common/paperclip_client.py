"""2-org 與 3-tests 共用：Paperclip API 呼叫、機密檔位置、管理員登入。

機密檔集中在 deploy/local/secrets/（不進 git）。要對另一個實例操作（例如驗證用的乾淨實例），
用環境變數換位置：
  PAPERCLIP_URL          實例網址，預設 http://localhost:3100
  PAPERCLIP_SECRETS_DIR  機密檔資料夾，預設 deploy/local/secrets
  PAPERCLIP_CONTAINER    容器名稱（需要 podman exec 時用），預設 paperclip
  PAPERCLIP_ORG_CONFIG   組織宣告檔，預設 2-org/org.toml（例如 2-org/org-wiki-practice.toml）
"""
import http.cookiejar
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request
import uuid

DEPLOY_DIR = pathlib.Path(__file__).resolve().parent.parent
REPO_DIR = DEPLOY_DIR.parent.parent
SECRETS_DIR = pathlib.Path(os.environ.get("PAPERCLIP_SECRETS_DIR") or DEPLOY_DIR / "secrets")
BASE = os.environ.get("PAPERCLIP_URL", "http://localhost:3100").rstrip("/")
CONTAINER = os.environ.get("PAPERCLIP_CONTAINER", "paperclip")
ORG_CONFIG = pathlib.Path(os.environ.get("PAPERCLIP_ORG_CONFIG") or DEPLOY_DIR / "2-org" / "org.toml")
ADMIN_CREDS = SECRETS_DIR / "admin-credentials.json"

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def load_env_file(path):
    """讀 KEY=VALUE 檔；檔案不存在回傳空 dict。"""
    path = pathlib.Path(path)
    values = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                values[k.strip()] = v.strip().strip('"').strip("'")
    return values


def write_secret(path, data):
    """把機密 JSON 寫成只有擁有者能讀寫的檔案（資料夾 0700、檔案 0600；Windows 上只作用於唯讀旗標）。"""
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.chmod(path, 0o600)  # 檔案已存在時 os.open 不會改權限


class Client:
    """帶 cookie 的 JSON 客戶端；token 給了就改用 Bearer（board API key）。"""

    def __init__(self, base=BASE, token=None):
        self.base = base.rstrip("/")
        self.token = token
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def raw(self, method, path, data=None, ctype="application/json", token=None, timeout=300):
        headers = {"Accept": "application/json", "Origin": self.base}
        token = self.token if token is None else token
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if data is not None:
            headers["Content-Type"] = ctype
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=timeout) as res:
                body = res.read().decode("utf-8")
                return res.status, (json.loads(body) if body else None)
        except urllib.error.HTTPError as err:
            body = err.read().decode("utf-8", "replace")
            try:
                return err.code, json.loads(body)
            except ValueError:
                return err.code, body[:500]

    def call(self, method, path, body=None, **kw):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        return self.raw(method, path, data, "application/json; charset=utf-8", **kw)

    def must(self, method, path, body=None, ok=(200, 201), what=None):
        status, out = self.call(method, path, body)
        if status not in ok:
            sys.exit(f"{what or method + ' ' + path} 失敗：HTTP {status} {out}")
        return out

    def upload(self, path, file_path, content_type):
        """multipart/form-data 上傳單一檔案（欄位名 file）。"""
        boundary = uuid.uuid4().hex
        name = os.path.basename(file_path)
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
                f"Content-Type: {content_type}\r\n\r\n").encode() + pathlib.Path(file_path).read_bytes() + f"\r\n--{boundary}--\r\n".encode()
        return self.raw("POST", path, body, f"multipart/form-data; boundary={boundary}")


def admin_client():
    """用 secrets/admin-credentials.json 登入（由 2-org/apply-org.py 建立）。"""
    if not ADMIN_CREDS.is_file():
        sys.exit(f"找不到 {ADMIN_CREDS}，請先執行 2-org/apply-org.py")
    creds = json.loads(ADMIN_CREDS.read_text(encoding="utf-8"))
    client = Client()
    status, out = client.call("POST", "/api/auth/sign-in/email", {"email": creds["email"], "password": creds["password"]})
    if status != 200:
        sys.exit(f"管理員登入失敗：HTTP {status} {out}")
    return client


def company_id(client, name):
    _, companies = client.call("GET", "/api/companies")
    company = next((c for c in companies or [] if c.get("name") == name), None)
    if not company:
        sys.exit(f"找不到組織「{name}」，請先執行 2-org/apply-org.py")
    return company
