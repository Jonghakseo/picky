#!/usr/bin/env python3
"""Judges the screenshots of scripts/vm-theme-e2e/run.sh: writes measurements.json and exits 1 unless every check holds.

The checks count colors over the whole display instead of reading fixed places, because the Hub window does
not open at the same size and place in every run of a fresh guest.
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops

out = Path(sys.argv[1])
names = ["01-before", "02-colors", "03-reset", "04-refused", "05-restart", "06-restart-hub"]
images = {name: Image.open(out / f"{name}.png").convert("RGB") for name in names}
size = images[names[0]].size
assert all(image.size == size for image in images.values()), "the shots differ in size"

# The dark values of theme.json, and the background of logo.svg. None of them is on a fresh guest's screen.
THEME = {"canvas": (58, 12, 163), "surface": (86, 11, 173), "logo": (0, 229, 204)}
# Below the menu bar, whose clock changes by itself.
SCREEN = (0, 50, size[0], size[1])
# Two shots of an unchanged screen differ by a step of one channel in a few dozen pixels (rounded corners, a
# switch), and by a few hundred where the pointer or a banner moved (81 to 294 in three runs). A theme moved
# 800,000 pixels and more, and its own colors are counted exactly, so the tolerance only has to tell those apart.
NOISE = 3
TOLERATED = 5000


def color_counts(name: str) -> dict[tuple[int, int, int], int]:
    """How many pixels each exact color has in a shot."""
    image = images[name]
    return {color: number for number, color in image.getcolors(maxcolors=image.width * image.height)}


def changed(first: str, second: str, box: tuple[int, int, int, int]) -> int:
    """Pixels inside `box` where some channel differs by more than the noise between two shots."""
    difference = ImageChops.difference(images[first], images[second]).crop(box)
    mask = difference.point(lambda value: 255 if value > NOISE else 0).convert("L")
    return sum(mask.histogram()[1:])


counts = {name: {key: color_counts(name).get(color, 0) for key, color in THEME.items()} for name in names}
result = {
    "display": list(size),
    "noisePerChannel": NOISE,
    "toleratedChangedPixels": TOLERATED,
    "themeColorPixels": counts,
    "changedByTheme": changed("01-before", "02-colors", SCREEN),
    "changedAfterReset": changed("01-before", "03-reset", SCREEN),
    "changedByRefusedTheme": changed("03-reset", "04-refused", SCREEN),
    # Not judged: the Picky menu bar icon is not on screen in every run of a fresh guest.
    "menuBarChangedByTheme": changed("01-before", "02-colors", (0, 0, size[0] - 350, 50)),
}
checks = {
    # The theme's colors are on screen where there were none.
    "colors": all(counts["01-before"][key] == 0 and counts["02-colors"][key] > 1000 for key in ("canvas", "surface")),
    # The Hub logo is the theme's picture.
    "image": counts["01-before"]["logo"] == 0 and counts["02-colors"]["logo"] > 1000,
    # Reset: none of the theme's colors is left and the screen is the one of the first shot.
    "reset": all(value == 0 for value in counts["03-reset"].values()) and result["changedAfterReset"] <= TOLERATED,
    # A refused theme changes nothing.
    "refused": all(value == 0 for value in counts["04-refused"].values()) and result["changedByRefusedTheme"] <= TOLERATED,
    # After a restart the saved theme is drawn without applying it again.
    "restart": counts["05-restart"]["canvas"] > 1000 and counts["06-restart-hub"]["logo"] > 1000,
}
result["checks"] = checks
(out / "measurements.json").write_text(json.dumps(result, indent=2) + "\n")
for name, passed in checks.items():
    print(f"{name}: {'PASS' if passed else 'FAIL'}")
sys.exit(0 if all(checks.values()) else 1)
