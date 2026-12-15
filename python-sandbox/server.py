"""
python-sandbox/server.py — the isolated analysis sandbox's HTTP surface.

Mirrors doc-sandbox's shape on purpose: a tiny stdlib HTTP server, internal-only, no auth, no
public port. It accepts one JSON request, writes the code and any named CSV datasets into a fresh
per-run temp directory, executes the code with runner.py, then returns stdout/stderr and the
files the program produced.

Security boundaries, in order of importance:
  1. No database. The orchestrator runs the read-only query and passes CSV text; this process
     never holds a connection string or a credential.
  2. No outbound network. The compose service is on `default` only, and runner.py's audit hook
     rejects socket creation as a second layer.
  3. No secrets. Nothing from the orchestrator's environment is mounted or forwarded.
  4. Bounded resources. The compose service caps memory and pids; this server caps request bytes,
     dataset bytes, per-file bytes, total output bytes, and wall-clock time. A runaway program is
     killed, not merely timed out politely.

Python's in-process audit hook is defense in depth, not a claim of perfect isolation. The
container is the real boundary.
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_REQUEST_BYTES = 4 * 1024 * 1024
MAX_DATASET_BYTES = 2 * 1024 * 1024
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_TOTAL_OUTPUT_BYTES = 4 * 1024 * 1024
MAX_FILES = 12
MAX_STDOUT_CHARS = 40_000
MAX_STDERR_CHARS = 20_000
DEFAULT_TIMEOUT_MS = 30_000
HARD_TIMEOUT_MS = 60_000

OUTPUT_EXTENSIONS = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".csv": "text/csv",
    ".json": "application/json",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".pdf": "application/pdf",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}

# `.html` is deliberately absent. The artifact route serves from this app's own origin, so a
# model-authored HTML file served as `text/html` would be same-origin script execution — the one
# thing a sandbox must not be able to hand back. An unrecognized extension becomes
# `application/octet-stream`, which the browser downloads rather than renders.


def mime_for(path: str) -> str:
    _, ext = os.path.splitext(path.lower())
    return OUTPUT_EXTENSIONS.get(ext, "application/octet-stream")


def collect_outputs(run_dir: str, output_dir: str) -> list[dict[str, str]]:
    files: list[dict[str, str]] = []
    total = 0
    if not os.path.isdir(output_dir):
        return files

    for name in sorted(os.listdir(output_dir)):
        if len(files) >= MAX_FILES:
            break
        path = os.path.join(output_dir, name)
        if not os.path.isfile(path):
            continue
        size = os.path.getsize(path)
        if size == 0 or size > MAX_FILE_BYTES or total + size > MAX_TOTAL_OUTPUT_BYTES:
            continue
        with open(path, "rb") as handle:
            payload = handle.read()
        total += len(payload)
        files.append({
            "name": os.path.basename(name),
            "mimeType": mime_for(name),
            "base64": base64.b64encode(payload).decode("ascii"),
        })
    # run_dir is deliberately unused in the body; keeping it in the signature documents that
    # outputs are only read from output_dir, never from the code/data directories.
    del run_dir
    return files


def run_request(payload: dict[str, object]) -> tuple[int, dict[str, object]]:
    code = payload.get("code")
    datasets = payload.get("datasets", {})
    timeout_ms = payload.get("timeoutMs", DEFAULT_TIMEOUT_MS)

    if not isinstance(code, str) or not code.strip():
        return 400, {"error": "code must be a non-empty string"}
    if len(code.encode("utf-8")) > 200_000:
        return 413, {"error": "code exceeds 200000 bytes"}
    if not isinstance(datasets, dict):
        return 400, {"error": "datasets must be an object of name -> CSV text"}
    if not isinstance(timeout_ms, int) or timeout_ms <= 0:
        timeout_ms = DEFAULT_TIMEOUT_MS
    timeout_ms = min(timeout_ms, HARD_TIMEOUT_MS)

    dataset_bytes = 0
    for name, content in datasets.items():
        if not isinstance(name, str) or not isinstance(content, str):
            return 400, {"error": "each dataset must be a name -> CSV text pair"}
        if not name.replace("_", "").replace("-", "").replace(".", "").isalnum():
            return 400, {"error": f"dataset name is not safe: {name!r}"}
        dataset_bytes += len(content.encode("utf-8"))
    if dataset_bytes > MAX_DATASET_BYTES:
        return 413, {"error": f"datasets total {dataset_bytes} bytes; the limit is {MAX_DATASET_BYTES}"}

    run_dir = tempfile.mkdtemp(prefix="analysis-", dir="/tmp")
    data_dir = os.path.join(run_dir, "data")
    output_dir = os.path.join(run_dir, "output")
    os.makedirs(data_dir, exist_ok=True)
    os.makedirs(output_dir, exist_ok=True)
    code_path = os.path.join(run_dir, "main.py")

    try:
        with open(code_path, "w", encoding="utf-8") as handle:
            handle.write(code)
        for name, content in datasets.items():
            with open(os.path.join(data_dir, name), "w", encoding="utf-8", newline="") as handle:
                handle.write(content)

        env = {
            "PATH": "/usr/local/bin:/usr/bin:/bin",
            "HOME": run_dir,
            "MPLBACKEND": "Agg",
            "MPLCONFIGDIR": os.path.join(run_dir, ".mpl"),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUNBUFFERED": "1",
            "TZ": "UTC",
            "LANG": "C.UTF-8",
        }
        started = time.monotonic()
        process = subprocess.Popen(
            [sys.executable, "-I", os.path.join(os.path.dirname(__file__), "runner.py"), code_path],
            cwd=run_dir,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        timed_out = False
        try:
            stdout_bytes, stderr_bytes = process.communicate(timeout=timeout_ms / 1000)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            stdout_bytes, stderr_bytes = process.communicate()
        duration_ms = int((time.monotonic() - started) * 1000)

        stdout = (stdout_bytes or b"").decode("utf-8", errors="replace")[:MAX_STDOUT_CHARS]
        stderr = (stderr_bytes or b"").decode("utf-8", errors="replace")[:MAX_STDERR_CHARS]
        files = collect_outputs(run_dir, output_dir)

        return 200, {
            "stdout": stdout,
            "stderr": stderr,
            "files": files,
            "durationMs": duration_ms,
            "timedOut": timed_out,
            "exitCode": process.returncode,
        }
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write("[python-sandbox] " + (fmt % args) + "\n")

    def _send_json(self, status: int, body: dict[str, object]) -> None:
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def do_GET(self) -> None:  # noqa: N802 — stdlib naming
        if self.path == "/healthz":
            self._send_json(200, {"status": "ok"})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802 — stdlib naming
        if self.path != "/run":
            self._send_json(404, {"error": "not found"})
            return

        length = int(self.headers.get("content-length", "0") or "0")
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self._send_json(413, {"error": "request body is empty or too large"})
            return
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            self._send_json(400, {"error": "body is not valid JSON"})
            return
        if not isinstance(payload, dict):
            self._send_json(400, {"error": "body must be a JSON object"})
            return

        try:
            status, body = run_request(payload)
        except Exception as err:  # noqa: BLE001 — the HTTP layer must answer, not crash
            status, body = 500, {"error": f"sandbox failure: {type(err).__name__}: {err}"}
        self._send_json(status, body)


def main() -> None:
    port = int(os.environ.get("DIBBLER_PYTHON_SANDBOX_PORT", "8789"))
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    sys.stderr.write(f"[python-sandbox] listening on :{port}\n")
    server.serve_forever()


if __name__ == "__main__":
    main()
