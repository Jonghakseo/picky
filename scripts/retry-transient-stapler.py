#!/usr/bin/env python3
"""Run an Apple ``stapler`` command, retrying only confirmed transient network loss.

Stapling fetches the notarization ticket from Apple's CloudKit endpoint. After an
accepted notarization the fetch can still fail with ``NSURLErrorDomain`` -1005
("The network connection was lost") and stapler exits 68. That says nothing
about the artifact, so a short bounded retry is safe. Any other failure, and the
last transient failure once attempts run out, exits with stapler's own status:
no check is skipped or downgraded.

Usage: retry-transient-stapler.py [--attempts N] [--delay SECONDS] -- xcrun stapler staple <path>
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
from typing import Callable, Sequence

# stapler's exit status when the ticket lookup/validation itself fails.
STAPLER_TICKET_FAILURE_EXIT = 68
# NSURLError codes that mean "the network went away", never "the ticket is bad":
# -1001 timed out, -1004 cannot connect, -1005 connection lost, -1009 offline.
TRANSIENT_URL_ERROR_CODES = ("-1001", "-1004", "-1005", "-1009")
TICKET_HOST = "api.apple-cloudkit.com"

DEFAULT_ATTEMPTS = 4
DEFAULT_DELAY_SECONDS = 20.0
MAX_ATTEMPTS = 10


def is_transient_failure(returncode: int, output: str) -> bool:
    if returncode != STAPLER_TICKET_FAILURE_EXIT:
        return False
    if "NSURLErrorDomain" not in output or TICKET_HOST not in output:
        return False
    return any(f"Code={code} " in output or f"Code={code}\n" in output for code in TRANSIENT_URL_ERROR_CODES)


def run_with_retry(
    command: Sequence[str],
    attempts: int = DEFAULT_ATTEMPTS,
    delay: float = DEFAULT_DELAY_SECONDS,
    sleep: Callable[[float], None] = time.sleep,
) -> int:
    attempts = max(1, min(attempts, MAX_ATTEMPTS))
    returncode = 0
    for attempt in range(1, attempts + 1):
        completed = subprocess.run(
            list(command), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace"
        )
        output = completed.stdout or ""
        sys.stdout.write(output)
        sys.stdout.flush()
        returncode = completed.returncode
        if returncode == 0:
            return 0
        if not is_transient_failure(returncode, output):
            return returncode
        if attempt < attempts:
            print(
                f"::warning title=Transient stapler network failure::attempt {attempt}/{attempts} "
                f"exited {returncode}; retrying in {delay:g}s",
                flush=True,
            )
            sleep(delay)
    return returncode


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--attempts", type=int, default=DEFAULT_ATTEMPTS)
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY_SECONDS)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("a command is required after --")
    return run_with_retry(command, args.attempts, max(0.0, args.delay))


if __name__ == "__main__":
    sys.exit(main())
