"""
python-sandbox/runner.py — the guarded entry point for one analysis run.

The sandbox's container boundary (no database, internal-only network) is the primary defense.
This module is the second: an audit hook installed before the model's code is exec'd, so the
program cannot open a socket, spawn a process, load a shared object, or write outside its
per-run directory. It is deliberately not a claim of perfect Python sandboxing — a determined
escape may still find a gap — which is why the container also has no secrets and no network.

Run as: python3 -I runner.py <path-to-main.py>
"""

from __future__ import annotations

import os
import resource
import sys
import traceback

RUN_DIR = os.path.realpath(os.getcwd())

MAX_CPU_SECONDS = 45
MAX_MEMORY_BYTES = 2 * 1024 * 1024 * 1024
MAX_FILE_BYTES = 2 * 1024 * 1024

_ALLOWED_WRITE_PREFIXES = (RUN_DIR + os.sep,)


def apply_limits() -> None:
    """Set in the child rather than via preexec_fn: the HTTP server is threaded, and preexec_fn is
    documented as unsafe in a multithreaded process. This runs before the audit hook is installed,
    so the program itself cannot adjust the limits afterward."""
    for limit, value in (
        (resource.RLIMIT_CPU, MAX_CPU_SECONDS),
        (resource.RLIMIT_AS, MAX_MEMORY_BYTES),
        (resource.RLIMIT_FSIZE, MAX_FILE_BYTES),
        (resource.RLIMIT_NOFILE, 64),
        (resource.RLIMIT_NPROC, 64),
    ):
        try:
            resource.setrlimit(limit, (value, value))
        except (ValueError, OSError):
            # A limit the platform cannot set is not a reason to refuse the run; the container
            # cgroup and the audit hook still bound the program.
            pass


def _inside_run_dir(path: object) -> bool:
    if not isinstance(path, (str, bytes, os.PathLike)):
        return False
    try:
        resolved = os.path.realpath(os.fspath(path))
    except (OSError, TypeError, ValueError):
        return False
    return any(resolved == prefix.rstrip(os.sep) or resolved.startswith(prefix) for prefix in _ALLOWED_WRITE_PREFIXES)


def _blocked(event: str, _args: tuple[object, ...]) -> None:
    raise PermissionError(f"the analysis sandbox does not allow {event}")


def _audit(event: str, args: tuple[object, ...]) -> None:
    if event in {
        "socket.__new__",
        "socket.connect",
        "socket.bind",
        "socket.getaddrinfo",
        "socket.gethostbyname",
        "subprocess.Popen",
        "os.system",
        "os.exec",
        "os.posix_spawn",
        "os.fork",
        "os.forkpty",
        "ctypes.dlopen",
        "ctypes.dlsym",
        "ctypes.dlsym/handle",
        "resource.setrlimit",
        "resource.prlimit",
    }:
        _blocked(event, args)
        return

    if event == "open":
        path, mode, flags = args
        writes = isinstance(mode, str) and any(flag in mode for flag in ("w", "a", "x", "+"))
        if not writes and isinstance(flags, int):
            writes = bool(flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC))
        if writes and not _inside_run_dir(path):
            raise PermissionError("the analysis sandbox only allows writes inside its run directory")
        return

    if event in {"os.remove", "os.unlink", "os.rename", "os.mkdir", "os.chdir"}:
        for path in args:
            if isinstance(path, (str, bytes, os.PathLike)) and not _inside_run_dir(path):
                raise PermissionError(f"the analysis sandbox does not allow {event} outside its run directory")


def preload() -> None:
    """Import the scientific stack before the audit hook is installed.

    Libraries legitimately load shared objects, probe fonts with subprocesses, and touch the
    filesystem while importing. Those are not the program's actions, and blocking them would make
    the sandbox useless for the exact work it exists for. Importing first moves that setup outside
    the hook; the program then runs against already-loaded modules, and any *new* import it attempts
    is still subject to the hook. Failures are swallowed: a missing optional library is not a reason
    to refuse a run.
    """
    for module in (
        "pandas",
        "numpy",
        "scipy",
        "scipy.stats",
        "matplotlib",
        "matplotlib.pyplot",
        "PIL",
        "PIL.Image",
        "altair",
        "openpyxl",
        "pyarrow",
    ):
        try:
            __import__(module)
        except Exception:
            pass


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: runner.py <main.py>", file=sys.stderr)
        return 2

    apply_limits()
    preload()

    code_path = sys.argv[1]
    with open(code_path, "r", encoding="utf-8") as handle:
        source = handle.read()

    # Redirect the program's working directory and output convention into the run dir. The audit
    # hook is installed *after* the source is read, so opening the program itself is not subject
    # to the write-path rule.
    sys.addaudithook(_audit)
    sys.argv = [code_path]
    globals_dict = {"__name__": "__main__", "__file__": code_path}
    os.makedirs(os.path.join(RUN_DIR, "output"), exist_ok=True)
    os.makedirs(os.path.join(RUN_DIR, "data"), exist_ok=True)

    try:
        exec(compile(source, code_path, "exec"), globals_dict, globals_dict)
    except SystemExit:
        raise
    except BaseException:
        traceback.print_exc()
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
