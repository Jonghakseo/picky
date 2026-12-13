"""Copied into each optional Office skill before signing. Never install into the caller's Python."""
import fcntl
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys


def environment(skill):
    requirements = skill / 'requirements.txt'
    key = hashlib.sha256(requirements.read_bytes() + sys.version.encode() + platform.machine().encode()).hexdigest()[:20]
    cache = Path.home() / 'Library/Caches/Picky/office' / skill.name
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder = cache / key
    python = folder / 'bin/python'
    ready = folder / '.ready'
    with (cache / (key + '.lock')).open('a') as lock:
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
                '--only-binary=:all:', '--no-deps', '-r', requirements)
            run(python, '-I', '-m', 'pip', '--isolated', 'check')
            ready.touch()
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
