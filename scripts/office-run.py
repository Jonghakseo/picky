"""Copied into each optional Office skill before signing. Never install into the caller's Python."""
import fcntl
import hashlib
import os
from pathlib import Path
import platform
import re
import shutil
import time
import subprocess
import sys


def prune(cache, current):
    # The skill-wide setup lock serializes creation and eviction. Running scripts
    # inherit a shared lock on their marker, even across delayed imports.
    cutoff = time.time() - 30 * 86400
    for folder in cache.iterdir():
        if folder == current or not re.fullmatch('[0-9a-f]{20}', folder.name) or folder.is_symlink():
            continue
        marker = folder / '.ready'
        try:
            if marker.is_symlink() or not marker.is_file() or marker.stat().st_mtime >= cutoff:
                continue
            with marker.open('rb') as lease:
                fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                shutil.rmtree(folder)
                folder.with_suffix('.lock').unlink(missing_ok=True)
        except OSError:
            # Busy or inaccessible caches can wait until the next run.
            continue


def environment(skill):
    requirements = skill / 'requirements.txt'
    key = hashlib.sha256(requirements.read_bytes() + sys.version.encode() + platform.machine().encode()).hexdigest()[:20]
    cache = Path.home() / 'Library/Caches/Picky/office' / skill.name
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder = cache / key
    python = folder / 'bin/python'
    ready = folder / '.ready'
    with (cache / '.setup.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not (ready.is_file() and python.is_file()):
            # A venv embeds absolute paths. Build in place; interrupted builds lack the marker.
            if folder.exists():
                shutil.rmtree(folder)
            def run(*command):
                subprocess.run(command, check=True, stdout=sys.stderr, pass_fds=(lock.fileno(),),
                               env={**os.environ, 'PIP_CONFIG_FILE': os.devnull})
            run(sys.executable, '-I', '-m', 'venv', folder)
            run(python, '-I', '-m', 'pip', '--isolated', '--disable-pip-version-check', 'install',
                '--only-binary=:all:', '--require-hashes', '--no-deps', '-r', requirements)
            run(python, '-I', '-m', 'pip', '--isolated', 'check')
        ready.touch()
        lease = os.open(ready, os.O_RDONLY)
        fcntl.flock(lease, fcntl.LOCK_SH)
        os.set_inheritable(lease, True)
        prune(cache, folder)
    return python


if __name__ == '__main__':
    if sys.version_info < (3, 11):
        sys.exit('Run with Python 3.11 or later, with venv and pip available.')
    skill = Path(__file__).absolute().parent
    args = sys.argv[1:]
    script = skill / 'scripts/main.py'
    if args[:1] == ['--python']:
        if len(args) < 2 or not Path(args[1]).is_file():
            sys.exit('Expected --python SCRIPT [ARGS...]')
        script, args = Path(args[1]).absolute(), args[2:]
    try:
        python = environment(skill)
    except (OSError, subprocess.CalledProcessError) as error:
        sys.exit(f'Could not prepare {skill.name}. Check Python, PyPI access and disk space, then retry: {error}')
    os.execv(python, [python, '-I', script, *args])
