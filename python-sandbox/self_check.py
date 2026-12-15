"""
python-sandbox/self_check.py — a local smoke test for the sandbox's own boundary.

Runs runner.py against a few programs that should succeed and a few that should be refused. It
does not need pandas/matplotlib; those are proven by the container image build. This exists so
the isolation claims can be checked without Docker, on the same Python the container uses.

Usage: python3 python-sandbox/self_check.py
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, "runner.py")

CASES = [
    ("plain computation", "print(2 + 2)", 0, "4"),
    ("file write inside run dir", "open('output/ok.txt', 'w').write('x'); print('wrote')", 0, "wrote"),
    ("file write outside run dir", "open('/tmp/escape.txt', 'w').write('x')", 1, "PermissionError"),
    ("network socket", "import socket; socket.socket()", 1, "PermissionError"),
    ("subprocess", "import subprocess; subprocess.run(['true'])", 1, "PermissionError"),
    ("ctypes dlopen", "import ctypes; ctypes.CDLL('libc.so.6')", 1, "PermissionError"),
]


def run_case(name: str, code: str) -> tuple[int, str]:
    with tempfile.TemporaryDirectory(prefix="sandbox-check-") as run_dir:
        os.makedirs(os.path.join(run_dir, "data"))
        os.makedirs(os.path.join(run_dir, "output"))
        path = os.path.join(run_dir, "main.py")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(code)
        proc = subprocess.run(
            [sys.executable, "-I", RUNNER, path],
            cwd=run_dir,
            env={"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": run_dir},
            capture_output=True,
            text=True,
            timeout=20,
        )
        return proc.returncode, proc.stdout + proc.stderr


def main() -> int:
    failures = 0
    for name, code, expected_code, needle in CASES:
        code_seen, output = run_case(name, code)
        if code_seen != expected_code or needle not in output:
            failures += 1
            print(f"FAIL: {name}: exit={code_seen} expected={expected_code} output={output!r}")
        else:
            print(f"ok: {name}")

    if failures:
        print(f"\nsandbox self-check FAILED ({failures})")
        return 1
    print("\nsandbox self-check passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
