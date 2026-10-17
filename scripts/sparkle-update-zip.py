#!/usr/bin/env python3
"""Create and check the Sparkle update zip.

Sparkle 2 extracts the zip with `ditto -x -k` and installs the first item named
`<App>.app` that a deep directory walk meets. A zip made with
`ditto --sequesterRsrc` on a Mac whose files carry extended attributes (for
example `com.apple.provenance` on locally built files) also stores a
`__MACOSX/<App>.app/...` tree of AppleDouble files. Extraction leaves an empty
`__MACOSX/<App>.app` directory that the walk can reach first, and the install
fails. 0.17.0 (build 2188) shipped such a zip.

`create` zips the app without resource forks, extended attributes, or ACLs and
then runs `verify`. `verify` rejects any zip whose entries are not all inside a
single top-level `<App>.app/`, or that holds AppleDouble/`__MACOSX` entries.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import zipfile
from pathlib import Path, PurePosixPath


def zip_problems(zip_path: Path, app_name: str) -> list[str]:
    bundle = f"{app_name}.app"
    problems: list[str] = []
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
    if not names:
        return ["zip is empty"]
    outside = sorted({PurePosixPath(n).parts[0] for n in names if PurePosixPath(n).parts[0] != bundle})
    if outside:
        problems.append(f"top-level entries other than {bundle}/: {', '.join(outside)}")
    metadata = [n for n in names if any(p == "__MACOSX" or p.startswith("._") for p in PurePosixPath(n).parts)]
    if metadata:
        problems.append(f"{len(metadata)} AppleDouble/__MACOSX entries (first: {metadata[0]})")
    if f"{bundle}/Contents/Info.plist" not in names:
        problems.append(f"missing {bundle}/Contents/Info.plist")
    return problems


def verify(zip_path: Path, app_name: str) -> int:
    problems = zip_problems(zip_path, app_name)
    if problems:
        for problem in problems:
            print(f"sparkle-update-zip: {zip_path.name}: {problem}", file=sys.stderr)
        return 1
    print(f"sparkle-update-zip: {zip_path.name}: ok")
    return 0


def create(app: Path, output: Path) -> int:
    if not (app / "Contents/Info.plist").is_file():
        print(f"sparkle-update-zip: not an app bundle: {app}", file=sys.stderr)
        return 1
    output = output.resolve()
    output.unlink(missing_ok=True)
    subprocess.run(
        ["/usr/bin/ditto", "-c", "-k", "--norsrc", "--noextattr", "--noacl", "--keepParent", app.name, str(output)],
        cwd=app.parent,
        check=True,
    )
    return verify(output, app.stem)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    create_parser = commands.add_parser("create", help="zip an app bundle for Sparkle and verify it")
    create_parser.add_argument("--app", type=Path, required=True)
    create_parser.add_argument("--output", type=Path, required=True)
    verify_parser = commands.add_parser("verify", help="check an existing update zip")
    verify_parser.add_argument("zip", type=Path)
    verify_parser.add_argument("--app-name", default="Picky")
    args = parser.parse_args(argv)
    if args.command == "create":
        return create(args.app, args.output)
    return verify(args.zip, args.app_name)


if __name__ == "__main__":
    sys.exit(main())
