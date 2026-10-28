#!/usr/bin/env python3
"""Turn the rendered scenes into publishable files. Dry by default.

    python3 tools/product-content/export.py           # build the export tree and check it
    python3 tools/product-content/export.py --apply   # then copy it into the repository
    python3 tools/product-content/export.py --keep-missing --apply   # after render.sh --skip-dev

Reads build/product-content/<lang>/{screenshots,guides} (or $PICKY_PRODUCT_CONTENT_OUT) and writes
build/product-content/export/ with the same layout as the repository:

    assets/screenshots/<lang>/<id>.jpg           1920x1200 JPEG, one per id in assets/screenshots/copy.json
    picky-day/public/images[/ko]/<id>.jpg        the ids the site ships or Landing.astro uses (en at the root, ko under ko/)
    Picky/Resources/HubGuides/native-guide-*.png the steps marked in tools/product-content/guide-scenes.json

--apply copies those files over their repository counterparts. It never edits copy.json, docs/guides,
hub-guides.json or any source, and never commits. Run python3 tools/hub-guides/catalog.py --check next.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(os.environ.get("PICKY_PRODUCT_CONTENT_OUT", ROOT / "build/product-content")).resolve()
EXPORT = OUT / "export"
LANGS = ("ko", "en")
JPEG_SIZE = (1920, 1200)


def fail(message):
    raise SystemExit(f"export: {message}")


def sips_size(path):
    out = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)], check=True, capture_output=True, text=True).stdout
    values = {line.split(":")[0].strip(): int(line.split(":")[1]) for line in out.splitlines() if ":" in line and "pixel" in line}
    return values["pixelWidth"], values["pixelHeight"]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apply", action="store_true", help="copy the export tree into the repository")
    parser.add_argument("--keep-missing", action="store_true",
                        help="skip screenshots that were not rendered (render.sh --skip-dev) and keep their committed files")
    args = parser.parse_args()

    copy = json.loads((ROOT / "assets/screenshots/copy.json").read_text())
    scenes = json.loads((ROOT / "tools/product-content/guide-scenes.json").read_text())["guides"]
    catalog = {entry["id"]: entry for entry in json.loads((ROOT / "Picky/Resources/hub-guides.json").read_text())}
    # The images the site already ships, plus any the landing page references, so a new
    # landing image is exported the first time instead of only after a manual copy.
    landing = (ROOT / "picky-day/src/components/Landing.astro").read_text()
    site_ids = {p.stem for p in (ROOT / "picky-day/public/images").glob("*.jpg")}
    site_ids |= {image_id for image_id in copy if f"{image_id}.jpg" in landing}

    shutil.rmtree(EXPORT, ignore_errors=True)
    records = []

    def record(source, target):
        records.append({"from": str(source.relative_to(OUT)), "to": str(target.relative_to(EXPORT)),
                        "bytes": target.stat().st_size, "sha256": hashlib.sha256(target.read_bytes()).hexdigest()})

    for lang in LANGS:
        images = EXPORT / "assets/screenshots" / lang
        images.mkdir(parents=True, exist_ok=True)
        for image_id in copy:
            source = OUT / lang / "screenshots" / f"{image_id}.png"
            if not source.is_file():
                if args.keep_missing:
                    print(f"kept the committed {lang}/{image_id}.jpg; {source.name} was not rendered")
                    continue
                fail(f"missing {source}; run tools/product-content/render.sh")
            target = images / f"{image_id}.jpg"
            subprocess.run(["sips", "-Z", str(JPEG_SIZE[0]), "-s", "format", "jpeg", "-s", "formatOptions", "85", str(source), "--out", str(target)],
                           check=True, stdout=subprocess.DEVNULL)
            if sips_size(target) != JPEG_SIZE:
                fail(f"{target.name} is {sips_size(target)}, expected {JPEG_SIZE}")
            record(source, target)
            if image_id in site_ids:
                site = EXPORT / "picky-day/public/images" / ("ko" if lang == "ko" else "") / target.name
                site.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, site)
                record(source, site)

    media = EXPORT / "Picky/Resources/HubGuides"
    media.mkdir(parents=True, exist_ok=True)
    for guide_id, steps in scenes.items():
        entry = catalog.get(guide_id) or fail(f"{guide_id} is in guide-scenes.json but not in Picky/Resources/hub-guides.json")
        if len(entry["steps"]) != len(steps):
            fail(f"{guide_id}: {len(steps)} scenes but {len(entry['steps'])} catalog steps")
        for index, scene in enumerate(steps, 1):
            for lang in LANGS:
                name = f"native-guide-{guide_id}-{index}-{lang}.png"
                actual = entry["steps"][index - 1]["media"][lang]
                if scene is None:
                    if actual.startswith("native-guide-"):
                        fail(f"{guide_id} step {index} ({lang}): catalog names {actual} but guide-scenes.json leaves it to hub-guides")
                    continue
                if actual != name:
                    fail(f"{guide_id} step {index} ({lang}): catalog names {actual}, expected {name}")
                source = OUT / lang / "guides" / name
                if not source.is_file():
                    fail(f"missing {source}; run tools/product-content/render.sh (full, not --hub-only)")
                shutil.copy2(source, media / name)
                record(source, media / name)

    (EXPORT / "manifest.json").write_text(json.dumps({"files": records}, ensure_ascii=False, indent=2) + "\n")
    print(f"Export tree ready: {EXPORT} ({len(records)} files)")

    if not args.apply:
        print("Nothing applied. Review the images, then rerun with --apply.")
        return
    for record_ in records:
        source = EXPORT / record_["to"]
        target = ROOT / record_["to"]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    print(f"Applied {len(records)} files to the repository. Next: python3 tools/hub-guides/catalog.py --check")


if __name__ == "__main__":
    sys.exit(main())
