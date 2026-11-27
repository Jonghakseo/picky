#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Record the feature films' narration with ElevenLabs, one file per line.

    audio/narrate.py --estimate                       # characters to pay for, no request
    audio/narrate.py --voice <voice id> --name han a  # film a, kept under the name "han"
    audio/narrate.py --voice <voice id> --name han    # every film

The lines are src/features/script.json. Each one becomes
public/audio/narration/<lang>/<name>/<film>-<line>.mp3 (git-ignored) and an entry in
index.json beside it: the text, its hash, the length in seconds, and the time each
character is spoken. A line whose text, voice, and model are unchanged is not recorded
again. The voice gets a line's `tts` when it has one (Latin words spelled in Hangul) and
its `vo` otherwise.

The key is read from ELEVENLABS_API_KEY and never printed. Eleven v4 is reached through
the Text to Dialogue API. Whether a take sounds right is for a person to judge.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
PROJECT = HERE.parent
SCRIPT = PROJECT / "src/features/script.json"
API = "https://api.elevenlabs.io"
MODEL = "eleven_v4"
SEED = 7


def spoken_lines(lang: str, films: list[str]) -> list[tuple[str, str, str]]:
    script = json.loads(SCRIPT.read_text(encoding="utf-8"))["films"]
    unknown = [film for film in films if film not in script]
    if unknown:
        raise SystemExit(f"No film named {', '.join(unknown)} in {SCRIPT.name}. There are: {', '.join(script)}.")
    lines = []
    for film in films or list(script):
        for line in script[film]["lines"]:
            text = line.get("tts", {}).get(lang) or line.get("vo", {}).get(lang)
            if text:
                lines.append((film, line["id"], text))
    return lines


def text_hash(text: str, voice: str) -> str:
    return hashlib.sha256(f"{MODEL}|{SEED}|{voice}|{text}".encode()).hexdigest()[:16]


def synthesize(text: str, voice: str, key: str) -> dict:
    body = json.dumps({"inputs": [{"text": text, "voice_id": voice}], "model_id": MODEL, "seed": SEED}).encode()
    request = urllib.request.Request(
        # 128 kbps is the best mp3 the plans below Creator may ask for (403 otherwise).
        f"{API}/v1/text-to-dialogue/with-timestamps?output_format=mp3_44100_128",
        data=body,
        headers={"xi-api-key": key, "Content-Type": "application/json"},
    )
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:400]
            if error.code in (429, 500, 502, 503) and attempt < 3:
                time.sleep(3 * (attempt + 1))
                continue
            raise SystemExit(f"ElevenLabs answered {error.code}: {detail}")
    raise SystemExit("ElevenLabs did not answer.")


def seconds(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return round(float(out.strip()), 3)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("films", nargs="*", help="film ids from script.json (default: all)")
    parser.add_argument("--lang", default="ko")
    parser.add_argument("--voice", help="ElevenLabs voice id")
    parser.add_argument("--name", help="folder name for this voice's takes")
    parser.add_argument("--estimate", action="store_true", help="count the characters and stop")
    args = parser.parse_args()

    lines = spoken_lines(args.lang, args.films)
    if args.estimate:
        print(f"{len(lines)} lines, {sum(len(text) for _, _, text in lines)} characters")
        return
    if not args.voice or not args.name:
        raise SystemExit("Give --voice <voice id> and --name <folder name>.")
    key = os.environ.get("ELEVENLABS_API_KEY")
    if not key:
        raise SystemExit("ELEVENLABS_API_KEY is not set.")

    out = PROJECT / "public/audio/narration" / args.lang / args.name
    out.mkdir(parents=True, exist_ok=True)
    index_path = out / "index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"voice": args.voice, "model": MODEL, "lines": {}}
    index["voice"], index["model"] = args.voice, MODEL
    spent = 0
    for film, line_id, text in lines:
        name = f"{film}-{line_id}"
        mp3 = out / f"{name}.mp3"
        digest = text_hash(text, args.voice)
        if index["lines"].get(name, {}).get("hash") == digest and mp3.exists():
            continue
        answer = synthesize(text, args.voice, key)
        mp3.write_bytes(base64.b64decode(answer["audio_base64"]))
        alignment = answer.get("alignment") or {}
        index["lines"][name] = {
            "text": text,
            "hash": digest,
            "seconds": seconds(mp3),
            "characters": alignment.get("characters"),
            "starts": alignment.get("character_start_times_seconds"),
            "ends": alignment.get("character_end_times_seconds"),
        }
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
        spent += len(text)
        print(f"{name}  {index['lines'][name]['seconds']:.2f}s  {text}")
    print(f"{args.name}: {len(lines)} lines in {out.relative_to(PROJECT)}, {spent} characters recorded now")


if __name__ == "__main__":
    main()
