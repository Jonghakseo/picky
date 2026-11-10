#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["librosa", "numpy", "soundfile", "scipy", "pyloudnorm"]
# ///
"""Cut the film's music beds out of the chosen track, on bar lines.

    tools/launch-video/audio/cut.py            # every edit in cuts.json
    tools/launch-video/audio/cut.py 60s-v1

Writes build/launch-video/music/<track>-<edit>.wav (48 kHz) and an mp3 beside
it, then checks what can be measured: that kicks after a splice still sit on
the film's beat grid, that the splice has no click, and the loudness.
Whether a cut sounds right is for a person to judge.

A piece plays `length` seconds of the source from `from`, placed at `at` in
the film. Where two pieces meet, the join is a 22 ms equal-power crossfade
that ends 8 ms before the bar line, so the incoming kick keeps its attack.
`ring` lets the next downbeat sound for that long after the piece, and `fade`
is the fade-out that follows.
"""
from __future__ import annotations

import json
import subprocess
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
import librosa  # noqa: E402
import numpy as np  # noqa: E402
import pyloudnorm  # noqa: E402
import scipy.signal as sg  # noqa: E402
import soundfile as sf  # noqa: E402

HERE = Path(__file__).parent
PROJECT = HERE.parent
ROOT = Path(subprocess.check_output(["git", "rev-parse", "--show-toplevel"], cwd=HERE, text=True).strip())
OUT = ROOT / "build/launch-video/music"
SR = 48000
LEAD, GUARD, EDGE = 0.030, 0.008, 0.008  # crossfade start and end before a bar line; fade at a bare edge
# The decoded mp3 overshoots full scale by about 2 dB in its loud bars. The bed
# is levelled again in the final mix, so leave room here instead of clipping.
HEADROOM = 10 ** (-3 / 20)


def render(source: np.ndarray, edit: dict) -> np.ndarray:
    out = np.zeros((2, int(edit["length"] * SR)))
    pieces = edit["pieces"]
    for index, piece in enumerate(pieces):
        ring, fade = piece.get("ring", 0.0), piece.get("fade", 0.0)
        joins_previous = index > 0 and abs(pieces[index - 1]["at"] + pieces[index - 1]["length"] - piece["at"]) < 1e-6
        joins_next = index + 1 < len(pieces) and abs(piece["at"] + piece["length"] - pieces[index + 1]["at"]) < 1e-6
        lead = LEAD if joins_previous else EDGE
        tail = -GUARD if joins_next else ring + fade
        start = piece["at"] - lead
        clip = source[:, int((piece["from"] - lead) * SR) : int((piece["from"] + piece["length"] + tail) * SR)].copy()
        gain = np.ones(clip.shape[1])
        rise = int(((LEAD - GUARD) if joins_previous else EDGE) * SR)
        gain[:rise] = np.sin(np.linspace(0, np.pi / 2, rise))
        if joins_next:
            fall = int((LEAD - GUARD) * SR)
            gain[-fall:] = np.cos(np.linspace(0, np.pi / 2, fall))
        elif fade > 0:
            fall = int(fade * SR)
            gain[-fall:] = np.linspace(1, 0, fall) ** 2
        offset = int(start * SR)
        span = min(clip.shape[1], out.shape[1] - offset)
        out[:, offset : offset + span] += (clip * gain)[:, :span]
    return out


def kick_offsets(audio: np.ndarray, beats: np.ndarray) -> np.ndarray:
    """How far the low-end attack nearest each expected beat is from that beat, in seconds."""
    mono = audio.mean(axis=0)
    b, a = sg.butter(4, 180 / (SR / 2), "low")
    envelope = np.abs(sg.hilbert(sg.filtfilt(b, a, mono)))
    rise = np.clip(np.diff(envelope, prepend=envelope[0]), 0, None)
    window = sg.windows.hann(int(0.004 * SR))
    rise = np.convolve(rise, window / window.sum(), "same")
    found = []
    for beat in beats:
        lo, hi = int((beat - 0.06) * SR), int((beat + 0.06) * SR)
        if lo < 0 or hi > len(rise):
            continue
        peak = lo + int(np.argmax(rise[lo:hi]))
        if rise[peak] > 0.25 * rise.max():
            found.append(peak / SR - beat)
    return np.array(found)


def check(name: str, audio: np.ndarray, edit: dict, beat: float) -> None:
    pieces = edit["pieces"]
    meter = pyloudnorm.Meter(SR)
    body = audio[:, int(pieces[0]["at"] * SR) : int((pieces[-1]["at"] + pieces[-1]["length"]) * SR)]
    print(f"{name}: {edit['length']} s, music {pieces[0]['at']:.2f} to {pieces[-1]['at'] + pieces[-1]['length']:.2f} s, "
          f"{meter.integrated_loudness(body.T):.1f} LUFS while playing, peak {20 * np.log10(np.abs(audio).max()):.1f} dBFS")
    for index, piece in enumerate(pieces):
        beats = piece["at"] + beat * np.arange(int(round(piece["length"] / beat)))
        offsets = kick_offsets(audio, beats)
        if len(offsets):
            print(f"   piece {index + 1} at {piece['at']:.2f} s: {len(offsets)} kicks, {offsets.mean() * 1000:+.1f} ms from the film's beat grid (sd {offsets.std() * 1000:.1f} ms)")
        if index > 0 and abs(pieces[index - 1]["at"] + pieces[index - 1]["length"] - piece["at"]) < 1e-6:
            join = int(piece["at"] * SR)
            step = np.abs(np.diff(audio[:, join - int(0.04 * SR) : join + int(0.01 * SR)], axis=1)).max()
            usual = np.percentile(np.abs(np.diff(audio[:, join - SR : join], axis=1)), 99.9)
            print(f"   splice at {piece['at']:.2f} s: largest sample step {step:.3f}, against {usual:.3f} in the second before it")


def main(wanted: list[str]) -> None:
    cuts = json.loads((HERE / "cuts.json").read_text())
    source, _ = librosa.load(PROJECT / cuts["source"], sr=SR, mono=False)
    OUT.mkdir(parents=True, exist_ok=True)
    stem = Path(cuts["source"]).stem.split("-", 1)[1].rsplit("-", 1)[0]
    for name, edit in cuts["edits"].items():
        if wanted and name not in wanted:
            continue
        audio = render(source, edit) * HEADROOM
        wav = OUT / f"{stem}-{name}.wav"
        sf.write(wav, audio.T, SR, subtype="PCM_24")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(wav), "-b:a", "320k", str(wav.with_suffix(".mp3"))], check=True)
        check(name, audio, edit, 60 / cuts["bpm"])
        print(f"   {wav.relative_to(ROOT)}")


if __name__ == "__main__":
    main(sys.argv[1:])
