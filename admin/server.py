#!/usr/bin/env python3
"""Local-only APK publishing admin server for GitHub Pages (docs/).

Security model:
- Binds exclusively to 127.0.0.1 (never exposed to LAN or internet).
- Rejects any non-loopback client address or unexpected Host header.
- Enforces a per-session random X-Local-Token header on all mutating API calls.
- Writes static public files exclusively under ../docs/ for read-only GitHub Pages hosting.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import mimetypes
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
ADMIN_DIR = Path(__file__).resolve().parent
DOCS_DIR = ROOT_DIR / "docs"
DATA_FILE = DOCS_DIR / "data" / "apps.json"
APKS_DIR = DOCS_DIR / "apks"

GITHUB_WARN_BYTES = 95 * 1024 * 1024   # 95 MB warning threshold
GITHUB_MAX_BYTES = 100 * 1024 * 1024   # 100 MB GitHub git file limit
MAX_UPLOAD_BYTES = 500 * 1024 * 1024   # 500 MB hard safety cap

SESSION_TOKEN = secrets.token_hex(32)
DATA_LOCK = threading.Lock()
SERVER_PORT = 8787

TR_MAP = str.maketrans({
    "ç": "c", "Ç": "c",
    "ğ": "g", "Ğ": "g",
    "ı": "i", "İ": "i",
    "ö": "o", "Ö": "o",
    "ş": "s", "Ş": "s",
    "ü": "u", "Ü": "u",
})

mimetypes.add_type("application/vnd.android.package-archive", ".apk")


def now_iso() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def slugify(text: str, fallback: str = "app") -> str:
    normalized = text.translate(TR_MAP).lower().strip()
    normalized = re.sub(r"[^a-z0-9]+", "-", normalized).strip("-")
    return normalized or fallback


def sanitize_version_for_filename(version: str) -> str:
    clean = version.strip()
    if clean.lower().startswith("v"):
        clean = clean[1:].strip()
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", clean).strip("-._")
    return safe or "release"


def ensure_data_file() -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    APKS_DIR.mkdir(parents=True, exist_ok=True)
    if not DATA_FILE.exists():
        initial = {
            "updatedAt": now_iso(),
            "apps": [
                {
                    "id": "valostore",
                    "name": "ValoStore",
                    "description": "",
                    "createdAt": now_iso(),
                    "releases": [],
                },
                {
                    "id": "canakkalenext",
                    "name": "ÇanakkaleNext",
                    "description": "",
                    "createdAt": now_iso(),
                    "releases": [],
                },
            ],
        }
        save_catalog(initial)


def load_catalog() -> dict:
    ensure_data_file()
    with DATA_FILE.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict) or not isinstance(data.get("apps"), list):
        raise ValueError("apps.json biçimi geçersiz.")
    return data


def save_catalog(data: dict) -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    data["updatedAt"] = now_iso()
    fd, tmp_name = tempfile.mkstemp(prefix="apps_", suffix=".tmp", dir=str(DATA_FILE.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp_name, DATA_FILE)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def build_unique_apk_path(app_id: str, build_type: str, version: str | None) -> tuple[Path, str]:
    app_dir = APKS_DIR / app_id
    app_dir.mkdir(parents=True, exist_ok=True)

    if build_type == "release" and version:
        ver_part = sanitize_version_for_filename(version)
        stem = f"{app_id}-v{ver_part}"
    else:
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M")
        stem = f"{app_id}-debug-{stamp}"

    candidate = app_dir / f"{stem}.apk"
    counter = 2
    while candidate.exists():
        candidate = app_dir / f"{stem}-{counter}.apk"
        counter += 1

    rel_path = f"apks/{app_id}/{candidate.name}"
    return candidate, rel_path


def run_git(args: list[str], timeout: int = 30) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def compute_github_pages_url(remote_url: str) -> str:
    if not remote_url:
        return ""
    url = remote_url.strip()
    match = re.match(
        r"^(?:https?://github\.com/|git@github\.com:)([^/]+)/([^/]+?)(?:\.git)?/?$",
        url,
        re.IGNORECASE,
    )
    if not match:
        return ""
    owner, repo = match.group(1), match.group(2)
    if repo.lower() == f"{owner.lower()}.github.io":
        return f"https://{owner.lower()}.github.io/"
    return f"https://{owner.lower()}.github.io/{repo}/"


def find_oversized_apks() -> list[dict]:
    oversized = []
    if not APKS_DIR.exists():
        return oversized
    for apk in APKS_DIR.rglob("*.apk"):
        try:
            size = apk.stat().st_size
        except OSError:
            continue
        if size > GITHUB_WARN_BYTES:
            oversized.append({
                "fileName": apk.name,
                "sizeBytes": size,
                "exceedsLimit": size > GITHUB_MAX_BYTES,
            })
    return oversized


def get_git_status() -> dict:
    status = {
        "gitAvailable": shutil.which("git") is not None,
        "isRepo": False,
        "branch": "main",
        "remoteUrl": "",
        "pagesUrl": "",
        "hasChanges": False,
        "changedFilesCount": 0,
        "aheadCount": 0,
        "oversizedFiles": find_oversized_apks(),
    }
    if not status["gitAvailable"]:
        return status

    try:
        res = run_git(["rev-parse", "--is-inside-work-tree"])
        if res.returncode != 0 or res.stdout.strip() != "true":
            return status
        status["isRepo"] = True

        br = run_git(["symbolic-ref", "--short", "HEAD"])
        if br.returncode == 0 and br.stdout.strip():
            status["branch"] = br.stdout.strip()

        rem = run_git(["remote", "get-url", "origin"])
        if rem.returncode == 0:
            status["remoteUrl"] = rem.stdout.strip()
            status["pagesUrl"] = compute_github_pages_url(status["remoteUrl"])

        porcelain = run_git(["status", "--porcelain"])
        if porcelain.returncode == 0:
            lines = [ln for ln in porcelain.stdout.splitlines() if ln.strip()]
            status["changedFilesCount"] = len(lines)
            status["hasChanges"] = len(lines) > 0

        ahead = run_git(["rev-list", "--count", "@{u}..HEAD"])
        if ahead.returncode == 0 and ahead.stdout.strip().isdigit():
            status["aheadCount"] = int(ahead.stdout.strip())
    except Exception:
        pass

    return status


def ensure_git_repo() -> None:
    res = run_git(["rev-parse", "--is-inside-work-tree"])
    if res.returncode == 0 and res.stdout.strip() == "true":
        return
    init_res = run_git(["init", "-b", "main"])
    if init_res.returncode != 0:
        fallback = run_git(["init"])
        if fallback.returncode != 0:
            raise RuntimeError(fallback.stderr.strip() or "git init başarısız oldu.")
        run_git(["branch", "-M", "main"])


class AdminHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep console output clean and concise.
        return

    def _is_local_request(self) -> bool:
        if self.client_address[0] not in ("127.0.0.1", "::1"):
            return False
        host = (self.headers.get("Host") or "").lower().strip()
        allowed_hosts = {
            f"127.0.0.1:{SERVER_PORT}",
            f"localhost:{SERVER_PORT}",
            f"[::1]:{SERVER_PORT}",
        }
        if host and host not in allowed_hosts:
            return False
        return True

    def _require_local(self) -> bool:
        if not self._is_local_request():
            self._send_json({"error": "Bu yönetim paneline yalnızca bu cihazdan erişilebilir."}, HTTPStatus.FORBIDDEN)
            return False
        return True

    def _require_token(self) -> bool:
        token = self.headers.get("X-Local-Token", "")
        if not secrets.compare_digest(token, SESSION_TOKEN):
            self._send_json({"error": "Geçersiz oturum anahtarı. Sayfayı yenileyin."}, HTTPStatus.FORBIDDEN)
            return False
        return True

    def _send_bytes(self, payload: bytes, content_type: str, status: int = HTTPStatus.OK, extra_headers: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def _send_json(self, obj: dict, status: int = HTTPStatus.OK) -> None:
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send_bytes(payload, "application/json; charset=utf-8", status=status)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        if length > 2 * 1024 * 1024:
            raise ValueError("İstek gövdesi çok büyük.")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_docs_file(self, rel_url_path: str) -> None:
        decoded = urllib.parse.unquote(rel_url_path).lstrip("/")
        if not decoded:
            decoded = "index.html"
        target = (DOCS_DIR / decoded).resolve()
        docs_root = DOCS_DIR.resolve()
        if not target.is_relative_to(docs_root) or not target.is_file():
            self._send_json({"error": "Dosya bulunamadı."}, HTTPStatus.NOT_FOUND)
            return

        mime, _ = mimetypes.guess_type(str(target))
        content_type = mime or "application/octet-stream"
        if content_type.startswith("text/") or content_type in ("application/javascript", "application/json"):
            content_type += "; charset=utf-8"

        size = target.stat().st_size
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        if target.suffix.lower() == ".apk":
            self.send_header("Content-Disposition", f'attachment; filename="{target.name}"')
        self.end_headers()

        with target.open("rb") as fh:
            shutil.copyfileobj(fh, self.wfile, length=1024 * 1024)

    def do_GET(self) -> None:
        if not self._require_local():
            return

        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path in ("/", "/index.html"):
            html_path = ADMIN_DIR / "index.html"
            html = html_path.read_text(encoding="utf-8").replace("{{LOCAL_TOKEN}}", SESSION_TOKEN)
            self._send_bytes(html.encode("utf-8"), "text/html; charset=utf-8")
            return

        if path == "/site":
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", "/site/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        if path.startswith("/site/"):
            self._serve_docs_file(path[len("/site/"):])
            return

        if path == "/api/apps":
            with DATA_LOCK:
                data = load_catalog()
            self._send_json(data)
            return

        if path == "/api/git/status":
            self._send_json(get_git_status())
            return

        self._send_json({"error": "Bulunamadı."}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        if not self._require_local() or not self._require_token():
            return

        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path == "/api/upload-apk":
            self._handle_upload_apk()
            return

        if path == "/api/git/remote":
            self._handle_git_remote()
            return

        if path == "/api/git/publish":
            self._handle_git_publish()
            return

        self._send_json({"error": "Bulunamadı."}, HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:
        if not self._require_local() or not self._require_token():
            return

        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        match = re.match(r"^/api/apps/([A-Za-z0-9_-]+)$", path)
        if match:
            self._handle_update_app(match.group(1))
            return

        self._send_json({"error": "Bulunamadı."}, HTTPStatus.NOT_FOUND)

    def do_DELETE(self) -> None:
        if not self._require_local() or not self._require_token():
            return

        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        rel_match = re.match(r"^/api/apps/([A-Za-z0-9_-]+)/releases/([A-Za-z0-9_-]+)$", path)
        if rel_match:
            self._handle_delete_release(rel_match.group(1), rel_match.group(2))
            return

        app_match = re.match(r"^/api/apps/([A-Za-z0-9_-]+)$", path)
        if app_match:
            self._handle_delete_app(app_match.group(1))
            return

        self._send_json({"error": "Bulunamadı."}, HTTPStatus.NOT_FOUND)

    def _handle_upload_apk(self) -> None:
        raw_meta = self.headers.get("X-Upload-Meta", "")
        if not raw_meta:
            self._send_json({"error": "Eksik yükleme bilgisi."}, HTTPStatus.BAD_REQUEST)
            return

        try:
            meta = json.loads(urllib.parse.unquote(raw_meta))
        except Exception:
            self._send_json({"error": "Yükleme bilgisi okunamadı."}, HTTPStatus.BAD_REQUEST)
            return

        try:
            content_length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            content_length = 0

        if content_length <= 0:
            self._send_json({"error": "Lütfen geçerli bir APK dosyası seçin."}, HTTPStatus.BAD_REQUEST)
            return
        if content_length > MAX_UPLOAD_BYTES:
            self._send_json({"error": "Dosya boyutu 500 MB sınırını aşıyor."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
            return

        original_name = str(meta.get("originalFileName") or "").strip()
        if not original_name.lower().endswith(".apk"):
            self._send_json({"error": "Yalnızca .apk uzantılı dosyalar eklenebilir."}, HTTPStatus.BAD_REQUEST)
            return

        mode = str(meta.get("mode") or "existing").strip()
        build_type = str(meta.get("buildType") or "").strip().lower()
        if build_type not in ("debug", "release"):
            self._send_json({"error": "Lütfen Debug veya Release seçin."}, HTTPStatus.BAD_REQUEST)
            return

        version = str(meta.get("version") or "").strip() if build_type == "release" else None
        if build_type == "release" and not version:
            self._send_json({"error": "Release seçildiğinde versiyon numarası zorunludur."}, HTTPStatus.BAD_REQUEST)
            return

        description = str(meta.get("description") or "").strip()

        # Stream APK directly to a temporary file before modifying catalog.
        APKS_DIR.mkdir(parents=True, exist_ok=True)
        tmp_fd, tmp_path = tempfile.mkstemp(prefix="upload_", suffix=".apk.tmp", dir=str(APKS_DIR))
        bytes_written = 0
        try:
            with os.fdopen(tmp_fd, "wb") as out_fh:
                remaining = content_length
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    out_fh.write(chunk)
                    bytes_written += len(chunk)
                    remaining -= len(chunk)

            if bytes_written != content_length:
                raise IOError("Dosya aktarımı yarım kaldı.")

            with DATA_LOCK:
                catalog = load_catalog()
                apps = catalog["apps"]

                if mode == "new":
                    app_name = str(meta.get("appName") or "").strip()
                    if not app_name:
                        raise ValueError("Yeni uygulama adı boş bırakılamaz.")
                    for existing in apps:
                        if existing["name"].strip().lower() == app_name.lower():
                            raise ValueError(f"'{app_name}' adında bir uygulama zaten var. Listeden seçebilirsiniz.")

                    base_slug = slugify(app_name)
                    existing_ids = {a["id"] for a in apps}
                    app_id = base_slug
                    suffix = 2
                    while app_id in existing_ids:
                        app_id = f"{base_slug}-{suffix}"
                        suffix += 1

                    target_app = {
                        "id": app_id,
                        "name": app_name,
                        "description": description,
                        "createdAt": now_iso(),
                        "releases": [],
                    }
                    apps.append(target_app)
                else:
                    app_id = str(meta.get("appId") or "").strip()
                    target_app = next((a for a in apps if a["id"] == app_id), None)
                    if target_app is None:
                        raise ValueError("Seçilen uygulama bulunamadı.")
                    target_app["description"] = description

                dest_path, rel_path = build_unique_apk_path(target_app["id"], build_type, version)
                os.replace(tmp_path, dest_path)
                tmp_path = ""

                release_entry = {
                    "id": f"rel_{dt.datetime.now().strftime('%Y%m%d%H%M%S')}_{secrets.token_hex(3)}",
                    "buildType": build_type,
                    "version": version if build_type == "release" else None,
                    "fileName": dest_path.name,
                    "originalFileName": os.path.basename(original_name),
                    "filePath": rel_path,
                    "sizeBytes": bytes_written,
                    "uploadedAt": now_iso(),
                }
                target_app.setdefault("releases", []).insert(0, release_entry)
                save_catalog(catalog)

            response = {
                "ok": True,
                "app": target_app,
                "release": release_entry,
                "githubSizeWarning": bytes_written > GITHUB_WARN_BYTES,
                "githubSizeExceeded": bytes_written > GITHUB_MAX_BYTES,
            }
            self._send_json(response, HTTPStatus.CREATED)
        except ValueError as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except Exception as exc:
            self._send_json({"error": f"APK kaydedilemedi: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def _handle_update_app(self, app_id: str) -> None:
        try:
            body = self._read_json_body()
        except Exception:
            self._send_json({"error": "Geçersiz veri."}, HTTPStatus.BAD_REQUEST)
            return

        with DATA_LOCK:
            catalog = load_catalog()
            target = next((a for a in catalog["apps"] if a["id"] == app_id), None)
            if target is None:
                self._send_json({"error": "Uygulama bulunamadı."}, HTTPStatus.NOT_FOUND)
                return

            if "description" in body:
                target["description"] = str(body["description"] or "").strip()
            if "name" in body:
                new_name = str(body["name"] or "").strip()
                if not new_name:
                    self._send_json({"error": "Uygulama adı boş olamaz."}, HTTPStatus.BAD_REQUEST)
                    return
                target["name"] = new_name

            save_catalog(catalog)
        self._send_json({"ok": True, "app": target})

    def _handle_delete_release(self, app_id: str, release_id: str) -> None:
        file_to_delete: Path | None = None
        with DATA_LOCK:
            catalog = load_catalog()
            target = next((a for a in catalog["apps"] if a["id"] == app_id), None)
            if target is None:
                self._send_json({"error": "Uygulama bulunamadı."}, HTTPStatus.NOT_FOUND)
                return

            releases = target.get("releases", [])
            rel = next((r for r in releases if r.get("id") == release_id), None)
            if rel is None:
                self._send_json({"error": "APK kaydı bulunamadı."}, HTTPStatus.NOT_FOUND)
                return

            target["releases"] = [r for r in releases if r.get("id") != release_id]
            rel_file_path = rel.get("filePath")
            if rel_file_path:
                candidate = (DOCS_DIR / rel_file_path).resolve()
                if candidate.is_relative_to(APKS_DIR.resolve()):
                    file_to_delete = candidate
            save_catalog(catalog)

        if file_to_delete and file_to_delete.is_file():
            try:
                file_to_delete.unlink()
            except OSError:
                pass

        self._send_json({"ok": True})

    def _handle_delete_app(self, app_id: str) -> None:
        dir_to_delete: Path | None = None
        with DATA_LOCK:
            catalog = load_catalog()
            apps = catalog["apps"]
            target = next((a for a in apps if a["id"] == app_id), None)
            if target is None:
                self._send_json({"error": "Uygulama bulunamadı."}, HTTPStatus.NOT_FOUND)
                return
            catalog["apps"] = [a for a in apps if a["id"] != app_id]
            candidate = (APKS_DIR / app_id).resolve()
            if candidate.is_relative_to(APKS_DIR.resolve()) and candidate != APKS_DIR.resolve():
                dir_to_delete = candidate
            save_catalog(catalog)

        if dir_to_delete and dir_to_delete.exists():
            shutil.rmtree(dir_to_delete, ignore_errors=True)

        self._send_json({"ok": True})

    def _handle_git_remote(self) -> None:
        try:
            body = self._read_json_body()
        except Exception:
            self._send_json({"error": "Geçersiz veri."}, HTTPStatus.BAD_REQUEST)
            return

        remote_url = str(body.get("remoteUrl") or "").strip()
        if not remote_url or not re.match(r"^(https?://|git@)", remote_url, re.IGNORECASE):
            self._send_json(
                {"error": "Geçerli bir GitHub repo adresi girin (ör. https://github.com/kullanici/repo.git)."},
                HTTPStatus.BAD_REQUEST,
            )
            return

        if shutil.which("git") is None:
            self._send_json({"error": "Bu bilgisayarda Git bulunamadı."}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        try:
            ensure_git_repo()
            existing = run_git(["remote", "get-url", "origin"])
            if existing.returncode == 0:
                res = run_git(["remote", "set-url", "origin", remote_url])
            else:
                res = run_git(["remote", "add", "origin", remote_url])
            if res.returncode != 0:
                raise RuntimeError(res.stderr.strip() or "Remote eklenemedi.")
        except Exception as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        self._send_json({"ok": True, "git": get_git_status()})

    def _handle_git_publish(self) -> None:
        if shutil.which("git") is None:
            self._send_json({"error": "Bu bilgisayarda Git bulunamadı."}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        oversized = [f for f in find_oversized_apks() if f["exceedsLimit"]]
        if oversized:
            names = ", ".join(f["fileName"] for f in oversized)
            self._send_json(
                {
                    "error": f"GitHub tek dosya için 100 MB sınırı uygular. Sınırı aşan dosya: {names}. "
                    "Lütfen bu APK'yı küçültün veya listeden kaldırın."
                },
                HTTPStatus.BAD_REQUEST,
            )
            return

        try:
            ensure_git_repo()
            rem = run_git(["remote", "get-url", "origin"])
            if rem.returncode != 0 or not rem.stdout.strip():
                self._send_json(
                    {"error": "Önce yukarıdan GitHub repo adresini bağlayın."},
                    HTTPStatus.BAD_REQUEST,
                )
                return

            remote_url = rem.stdout.strip()
            br = run_git(["symbolic-ref", "--short", "HEAD"])
            branch = br.stdout.strip() if br.returncode == 0 and br.stdout.strip() else "main"

            add_res = run_git(["add", "-A"])
            if add_res.returncode != 0:
                raise RuntimeError(add_res.stderr.strip() or "Dosyalar hazırlanamadı (git add).")

            diff_res = run_git(["diff", "--cached", "--quiet"])
            committed = False
            if diff_res.returncode != 0:
                msg = f"APK güncellemesi ({dt.datetime.now().strftime('%d.%m.%Y %H:%M')})"
                commit_res = run_git(["commit", "-m", msg])
                if commit_res.returncode != 0:
                    raise RuntimeError(commit_res.stderr.strip() or commit_res.stdout.strip() or "Commit başarısız.")
                committed = True

            push_res = run_git(["push", "-u", "origin", branch], timeout=120)
            if push_res.returncode != 0:
                err_msg = (push_res.stderr or push_res.stdout or "").strip()
                raise RuntimeError(
                    "GitHub'a gönderilemedi. Repo erişim izninizi veya GitHub girişinizi kontrol edin.\n" + err_msg
                )

            pages_url = compute_github_pages_url(remote_url)
            self._send_json({
                "ok": True,
                "committed": committed,
                "pagesUrl": pages_url,
                "git": get_git_status(),
                "message": "GitHub'a yayınlandı! GitHub Pages 1-2 dakika içinde güncellenir.",
            })
        except subprocess.TimeoutExpired:
            self._send_json(
                {"error": "GitHub bağlantısı zaman aşımına uğradı. Açılan GitHub giriş penceresi varsa tamamlayıp tekrar deneyin."},
                HTTPStatus.GATEWAY_TIMEOUT,
            )
        except Exception as exc:
            self._send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)


def pick_available_port(preferred: int) -> int:
    for port in range(preferred, preferred + 20):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("Uygun yerel port bulunamadı.")


def main() -> None:
    global SERVER_PORT

    parser = argparse.ArgumentParser(description="Yerel APK Yönetim Paneli (Sadece 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8787, help="Yerel port (varsayılan: 8787)")
    parser.add_argument("--no-browser", action="store_true", help="Tarayıcıyı otomatik açma")
    args = parser.parse_args()

    ensure_data_file()
    SERVER_PORT = pick_available_port(args.port)
    server = ThreadingHTTPServer(("127.0.0.1", SERVER_PORT), AdminHandler)
    url = f"http://127.0.0.1:{SERVER_PORT}/"

    print("=" * 56)
    print("  APK Yonetim Paneli (Sadece Bu Cihaz / localhost)")
    print(f"  Panel  : {url}")
    print(f"  Onizle : {url}site/")
    print("  Kapatmak icin bu pencereyi kapatin veya Ctrl+C basin.")
    print("=" * 56, flush=True)

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nSunucu kapatiliyor...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
