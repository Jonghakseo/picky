#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Sound-only previews of the feature films: the narration laid on the music's bars.

    audio/preview.py --name han            # every film, the takes recorded as "han"
    audio/preview.py --name jennie a       # film a only

Needs the takes from audio/narrate.py and the bed from
`audio/cut.py --map cuts-close-up.json`. Writes
build/launch-video/review/feature-films/<film>-<name>.mp3 and cues-<name>.json, the
second each line's start in seconds.

A line starts on the bar script.json gives it. When the line before it is still being
spoken there, it moves to the next bar line that leaves a breath. Words the user says or
presses are not spoken: they wait for the line before them and hold one bar. The films'
timelines must place their lines by the same rule, so the picture and this preview agree.

The mix is for choosing a voice and hearing the rhythm, not a master: the bed is held
under the voice by a fixed amount and dips further while a line is spoken.
"""
from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
PROJECT = HERE.parent
ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=HERE, text=True).strip())
OUT = ROOT / "build/launch-video/review/feature-films"
MAP = json.loads((HERE / "cuts-close-up.json").read_text())
BED = ROOT / "build/launch-video/music/close-up-24bar.wav"
BAR = 240 / MAP["bpm"]
BREATH = 0.25  # the least silence between two lines
VOICE_LUFS, BED_LUFS = -16.0, -23.0


def bar_start(bar: int) -> float:
    return (bar - 1) * BAR


def place(film: dict, takes: dict, film_id: str, lang: str) -> list[dict]:
    cues, free_at = [], 0.0
    for line in film["lines"]:
        start = bar_start(line["bar"])
        take = takes.get(f"{film_id}-{line['id']}")
        spoken = bool(line.get("tts", {}).get(lang) or line.get("vo", {}).get(lang))
        if spoken and not take:
            raise SystemExit(f"No take for {film_id}-{line['id']}. Run audio/narrate.py first.")
        if spoken:
            bar = line["bar"]
            while bar_start(bar) < free_at:
                bar += 1
            start = bar_start(bar)
            free_at = start + take["seconds"] + BREATH
            cues.append({"id": line["id"], "bar": bar, "planned": line["bar"], "start": round(start, 3), "seconds": take["seconds"], "text": take["text"]})
        else:
            # What the user says or presses is shown, not spoken: it waits for the line before it and holds one bar.
            words = line.get("say", line.get("do", {})).get(lang)
            bar = line["bar"]
            while words and bar_start(bar) < free_at - BREATH:
                bar += 1
            if words:
                free_at = max(free_at, bar_start(bar) + BAR)
            cues.append({"id": line["id"], "bar": bar, "planned": line["bar"], "start": round(bar_start(bar), 3), "seconds": 0, "text": words})
    return cues


def loudness(path: Path) -> float:
    err = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    return float(err.rsplit("I:", 1)[1].split("LUFS")[0])


def mix(cues: list[dict], takes_dir: Path, film_id: str, out: Path, length: float) -> None:
    spoken = [cue for cue in cues if cue["seconds"]]
    inputs, graph = [], []
    for n, cue in enumerate(spoken):
        inputs += ["-i", str(takes_dir / f"{film_id}-{cue['id']}.mp3")]
        graph.append(f"[{n}:a]aresample=48000,adelay={int(cue['start'] * 1000)}:all=1[v{n}]")
    voices = "".join(f"[v{n}]" for n in range(len(spoken)))
    bed_gain = BED_LUFS - loudness(BED)
    graph += [
        f"{voices}amix=inputs={len(spoken)}:normalize=0,apad=whole_dur={length},loudnorm=I={VOICE_LUFS}:TP=-1.5:LRA=11,asplit=2[voice][key]",
        f"[{len(spoken)}:a]volume={bed_gain:.2f}dB[bed]",
        "[bed][key]sidechaincompress=threshold=0.02:ratio=5:attack=15:release=400[ducked]",
        "[voice][ducked]amix=inputs=2:normalize=0,alimiter=limit=0.89[out]",
    ]
    subprocess.run(["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *inputs, "-i", str(BED), "-filter_complex", ";".join(graph),
                    "-map", "[out]", "-t", str(length), "-c:a", "libmp3lame", "-b:a", "192k", str(out)], check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("films", nargs="*")
    parser.add_argument("--name", required=True, help="the voice's folder under public/audio/narration/<lang>/")
    parser.add_argument("--lang", default="ko")
    args = parser.parse_args()

    if not BED.exists():
        raise SystemExit(f"No bed at {BED.relative_to(ROOT)}. Run audio/cut.py --map cuts-close-up.json first.")
    script = json.loads((PROJECT / "src/features/script.json").read_text(encoding="utf-8"))["films"]
    takes_dir = PROJECT / "public/audio/narration" / args.lang / args.name
    index = takes_dir / "index.json"
    if not index.exists():
        raise SystemExit(f"No takes named {args.name}. Run audio/narrate.py --name {args.name} first.")
    takes = json.loads(index.read_text(encoding="utf-8"))["lines"]
    length = MAP["edits"]["24bar"]["length"]
    OUT.mkdir(parents=True, exist_ok=True)
    sheet_path = OUT / f"cues-{args.name}.json"
    sheet = json.loads(sheet_path.read_text(encoding="utf-8")) if sheet_path.exists() else {}
    for film_id in args.films or list(script):
        if not any(key.startswith(f"{film_id}-") for key in takes):
            continue
        cues = place(script[film_id], takes, film_id, args.lang)
        out = OUT / f"{film_id}-{args.name}.mp3"
        mix(cues, takes_dir, film_id, out, length)
        sheet[film_id] = cues
        print(f"{film_id} ({args.name}): {out.relative_to(ROOT)}")
        for cue in cues:
            moved = f"  (planned bar {cue['planned']})" if cue["bar"] != cue["planned"] else ""
            print(f"   bar {cue['bar']:2d}  {cue['start']:5.2f}s  {cue['seconds']:4.2f}s  {cue['text'] or ''}{moved}")
    sheet_path.write_text(json.dumps(sheet, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
