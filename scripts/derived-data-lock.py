#!/usr/bin/env python3
"""Run a command while holding the Mac-wide lock of one DerivedData path.

  scripts/derived-data-lock.py --derived-data PATH -- command [args...]

Every worktree builds into the same DerivedData, and two Xcode jobs on one path
corrupt or rebuild each other's products (docs/build-and-test.md). The lock is a
kernel file lock on `PATH.lock`, so no crash can leave it behind:

- The command and what it starts inherit the lock. When this process alone is
  killed, the path stays locked until the build that still uses it has ended.
- When the caller dies (a killed push), this process stops the command first
  and releases the lock after that, so the next run never overlaps the old one.
- When the command ends, the lock is released explicitly. A stray child that
  inherited it cannot keep the next run waiting.

While waiting it prints who holds the path, since when, and how to stop a stuck
holder. Exit status: the command's, or 128 + signal number.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

POLL_SECONDS = 0.5
REPORT_SECONDS = 60
STOP_GRACE_SECONDS = 10


class Interruption:
    """Set when this run has to end early: a signal, or the caller is gone."""

    def __init__(self) -> None:
        self.caller = os.getppid()
        self.signal_number: int | None = None
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(number, self._record)

    def _record(self, number: int, _frame: object) -> None:
        self.signal_number = number

    @property
    def requested(self) -> bool:
        return self.signal_number is not None or os.getppid() != self.caller

    @property
    def status(self) -> int:
        return 128 + (self.signal_number or signal.SIGTERM)


def say(message: str) -> None:
    print(message, flush=True)


def duration(seconds: float) -> str:
    minutes, rest = divmod(max(0, int(seconds)), 60)
    return f"{minutes}m {rest}s" if minutes else f"{rest}s"


def is_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


def describe_holder(lock_path: Path) -> tuple[object, str]:
    """An identity that changes with the holder, and the lines to print about it."""
    try:
        holder = json.loads(lock_path.read_text())
        since = float(holder["since"])
        clock = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(since))
        lines = [f"   Holder: {holder['worktree']} (PID {holder['pid']}), since {clock} ({duration(time.time() - since)} ago)"]
        if is_alive(holder["pid"]):
            lines.append(f"   If it is stuck (for example on a macOS permission dialog), stop it with: kill {holder['pid']}")
        else:
            lines.append(f"   That run was killed, but the build it started (PID {holder['command_pid']}) is still using the path.")
        return (holder["pid"], since), "\n".join(lines)
    except (OSError, ValueError, KeyError, TypeError):
        # Between taking the lock and writing the record, or a hand-made file.
        return None, "   Holder: not recorded yet"


def try_lock(lock_path: Path) -> int | None:
    descriptor = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Someone may have deleted the file in between; a lock on it protects nothing.
        if os.path.samestat(os.fstat(descriptor), os.stat(lock_path)):
            return descriptor
    except (BlockingIOError, FileNotFoundError):
        pass
    os.close(descriptor)
    return None


def acquire(lock_path: Path, derived_data: Path, interruption: Interruption) -> int | None:
    started = time.monotonic()
    reported_at: float | None = None
    reported_holder: object = None
    while not interruption.requested:
        descriptor = try_lock(lock_path)
        if descriptor is not None:
            if reported_at is not None:
                say(f"▶ {derived_data} is free after {duration(time.monotonic() - started)}; continuing.")
            return descriptor
        holder, description = describe_holder(lock_path)
        now = time.monotonic()
        if reported_at is None or now - reported_at >= REPORT_SECONDS or (holder and holder != reported_holder):
            say(f"⏳ Waiting for another Xcode run on {derived_data}\n{description}")
            reported_at, reported_holder = now, holder
        time.sleep(POLL_SECONDS)
    return None


def descendants(root: int) -> set[int]:
    listing = subprocess.run(["ps", "-axo", "pid=,ppid="], check=True, capture_output=True, text=True).stdout
    children: dict[int, list[int]] = {}
    for line in listing.splitlines():
        pid, parent = map(int, line.split())
        children.setdefault(parent, []).append(pid)
    found: set[int] = set()
    pending = [root]
    while pending:
        pid = pending.pop()
        if pid not in found:
            found.add(pid)
            pending.extend(children.get(pid, []))
    return found


def stop(command: subprocess.Popen) -> None:
    """End the command and everything below it. It shares the caller's process
    group, which may hold the user's shell job, so the group is never signalled."""
    running = descendants(command.pid)
    for number, patience in ((signal.SIGTERM, STOP_GRACE_SECONDS), (signal.SIGKILL, STOP_GRACE_SECONDS)):
        for pid in list(running):
            if is_alive(pid):
                running |= descendants(pid)
        for pid in running:
            try:
                os.kill(pid, number)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + patience
        while time.monotonic() < deadline:
            command.poll()  # Reap it, or it would look alive forever.
            running = {pid for pid in running if is_alive(pid)}
            if not running:
                return
            time.sleep(0.1)


def run(arguments: list[str], descriptor: int, derived_data: Path, interruption: Interruption) -> int:
    command = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, pass_fds=(descriptor,),
                               env={**os.environ, "PICKY_DERIVED_DATA_LOCK_HELD": str(derived_data)})
    record = {"pid": interruption.caller, "command_pid": command.pid, "worktree": os.getcwd(), "since": time.time()}
    os.ftruncate(descriptor, 0)
    os.pwrite(descriptor, json.dumps(record).encode(), 0)
    while True:
        try:
            status = command.wait(timeout=POLL_SECONDS)
            return status if status >= 0 else 128 - status
        except subprocess.TimeoutExpired:
            if interruption.requested:
                stop(command)
                return interruption.status


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--derived-data", type=Path, required=True)
    parser.add_argument("command", nargs="+")
    options = parser.parse_args()

    interruption = Interruption()
    # Two spellings of one folder must share one lock.
    derived_data = Path(os.path.realpath(options.derived_data))
    derived_data.parent.mkdir(parents=True, exist_ok=True)
    lock_path = derived_data.with_name(derived_data.name + ".lock")
    descriptor = acquire(lock_path, derived_data, interruption)
    if descriptor is None:
        return interruption.status
    try:
        return run(options.command, descriptor, derived_data, interruption)
    finally:
        os.ftruncate(descriptor, 0)
        fcntl.flock(descriptor, fcntl.LOCK_UN)
        os.close(descriptor)


if __name__ == "__main__":
    sys.exit(main())
