#!/usr/bin/env python3
"""Writes a probe theme that gives every recorded color token its own color.

  scripts/theme-gallery/distinct-theme.py <output.json> [--only-keys <file with one key per line>]

Under this theme every pixel says which token drew it. Render the galleries with it before and after
a change to the tokens (scripts/theme-gallery/run.sh --theme): if the two renders are equal, every
call site still draws the same token at the same opacity, which is what "a theme written before the
change draws the same" means. The theme reads badly on purpose and would not pass
`picky ui-theme-apply`; the gallery applies it without those checks.

Only the colors Picky gives a value of its own are set (`tokens` of
contracts/ui-theme/default-palette.json). The ones that follow another token are left out, as in a
theme written before they had a key, so the probe also shows that they still follow.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def distinct(number: int) -> str:
    """One of 216 colors, far enough from its neighbours to survive antialiasing."""
    def channel(place: int) -> int:
        return 32 + (number // place % 6) * 36
    return "#%02X%02X%02X" % (channel(36), channel(6), channel(1))


def main() -> int:
    arguments = sys.argv[1:]
    if not arguments:
        print(__doc__, file=sys.stderr)
        return 64
    output = Path(arguments[0])
    recorded = json.loads((ROOT / "contracts/ui-theme/default-palette.json").read_text())["tokens"]
    keys = list(recorded)
    if "--only-keys" in arguments:
        wanted = set(Path(arguments[arguments.index("--only-keys") + 1]).read_text().split())
        keys = [key for key in keys if key in wanted]
    # Start past the dark end: the first colors would be near black and hide on dark surfaces.
    colors = {key: distinct(7 + 5 * index) for index, key in enumerate(keys)}
    assert len(set(colors.values())) == len(colors), "two tokens share a color"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({"schemaVersion": 1, "name": "Distinct probe", "colors": colors}, indent=2) + "\n")
    print(f"{len(colors)} colors written to {output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
