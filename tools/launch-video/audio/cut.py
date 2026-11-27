#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["librosa", "numpy", "soundfile", "scipy", "pyloudnorm"]
# ///
"""Cut the film's music beds out of the chosen track, on bar lines.

    tools/launch-video/audio/cut.py            # every edit in cuts.json
    tools/launch-video/audio/cut.py --map cuts-close-up.json   # another track's map (the feature films' bed)

A map may give `tempo`, the BPM its edits are played at when that is not the track's
own. The edit is cut at the track's tempo, on its bar lines, and then stretched as a
whole with Rubber Band (the `rubberband` command, pitch kept), so the splices stay where
they were made. Times in the map are always the track's own.
    tools/launch-video/audio/cut.py 60s-v1

Writes build/launch-video/music/<track>-<edit>.wav (48 kHz) and an mp3 beside
it, then checks what can be measured: that kicks after a splice still sit on
the film's beat grid, that the splice has no click, and the loudness.
Whether a cut sounds right is for a person to judge.

A piece plays `length` seconds of the source from `from`, placed at `at` in
the film. Where two pieces meet, the join is a 25 ms equal-power crossfade
that ends 35 ms before the bar line, so only the incoming section's kick sounds.
`fadeIn` and `fade` are the fades at a piece's open ends. Music stops the way
the track itself ends: a bed cut off mid-phrase sounds like a fault, however
short the fade (tried on 2026-11-10 and rejected).
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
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
# The crossfade starts 60 ms and ends 35 ms before a bar line. This track's
# kicks land up to 25 ms either side of its grid, differently in each section;
# a later crossfade let the outgoing section's early kick sound just before the
# incoming one. Ending the old section well before the bar line leaves one kick.
LEAD, GUARD, EDGE = 0.060, 0.035, 0.008
# The decoded mp3 overshoots full scale by about 2 dB in its loud bars. The bed
# is levelled again in the final mix, so leave room here instead of clipping.
HEADROOM = 10 ** (-3 / 20)


def render(source: np.ndarray, edit: dict) -> np.ndarray:
    out = np.zeros((2, int(edit["length"] * SR)))
    pieces = edit["pieces"]
    for index, piece in enumerate(pieces):
        joins_previous = index > 0 and abs(pieces[index - 1]["at"] + pieces[index - 1]["length"] - piece["at"]) < 1e-6
        joins_next = index + 1 < len(pieces) and abs(piece["at"] + piece["length"] - pieces[index + 1]["at"]) < 1e-6
        lead = LEAD if joins_previous else 0.0
        tail = -GUARD if joins_next else 0.0
        first = max(0, int((piece["from"] - lead) * SR))
        clip = source[:, first : int((piece["from"] + piece["length"] + tail) * SR)].copy()
        gain = np.ones(clip.shape[1])
        rise = int(((LEAD - GUARD) if joins_previous else piece.get("fadeIn", EDGE)) * SR)
        gain[:rise] = np.sin(np.linspace(0, np.pi / 2, rise)) if joins_previous else np.linspace(0, 1, rise) ** 2
        offset = int((piece["at"] - lead) * SR)
        span = min(clip.shape[1], out.shape[1] - offset)
        if joins_next:
            fall = int((LEAD - GUARD) * SR)
            gain[-fall:] = np.cos(np.linspace(0, np.pi / 2, fall))
        else:
            fall = min(span, int(piece.get("fade", EDGE) * SR))
            gain[span - fall : span] = np.linspace(1, 0, fall) ** 2
        out[:, offset : offset + span] += (clip * gain)[:, :span]
    return out


def at_tempo(audio: np.ndarray, edit: dict, rate: float) -> tuple[np.ndarray, dict]:
    """The edit played `rate` times faster with its pitch kept, and its pieces' times at that speed."""
    with tempfile.TemporaryDirectory() as work:
        before, after = Path(work) / "before.wav", Path(work) / "after.wav"
        sf.write(before, audio.T, SR, subtype="PCM_24")
        # -3 is Rubber Band's finer engine; it keeps drum attacks sharper than the default one.
        subprocess.run(["rubberband", "-q", "-3", "--tempo", f"{rate:.8f}", str(before), str(after)], check=True)
        stretched, _ = sf.read(after, always_2d=True)
    played = {**edit, "length": edit["length"] / rate,
              "pieces": [{**piece, "at": piece["at"] / rate, "length": piece["length"] / rate} for piece in edit["pieces"]]}
    return stretched.T, played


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
            steps = np.abs(np.diff(audio, axis=1)).max(axis=0)
            inside = steps[join - int(LEAD * SR) : join - int(GUARD * SR)].max()
            usual = np.percentile(steps[join - SR : join - int(LEAD * SR)], 99.9)
            print(f"   splice at {piece['at']:.2f} s: largest sample step inside the crossfade {inside:.3f}, against {usual:.3f} in the second before it")


def main(wanted: list[str]) -> None:
    name = "cuts.json"
    if "--map" in wanted:
        at = wanted.index("--map")
        name, wanted = wanted[at + 1], wanted[:at] + wanted[at + 2 :]
    cuts = json.loads((HERE / name).read_text())
    source, _ = librosa.load(PROJECT / cuts["source"], sr=SR, mono=False)
    OUT.mkdir(parents=True, exist_ok=True)
    stem = Path(cuts["source"]).stem.split("-", 1)[1].rsplit("-", 1)[0]
    for name, edit in cuts["edits"].items():
        if wanted and name not in wanted:
            continue
        audio = render(source, edit) * HEADROOM
        tempo = cuts.get("tempo", cuts["bpm"])
        if tempo != cuts["bpm"]:
            audio, edit = at_tempo(audio, edit, tempo / cuts["bpm"])
        wav = OUT / f"{stem}-{name}.wav"
        sf.write(wav, audio.T, SR, subtype="PCM_24")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(wav), "-b:a", "320k", str(wav.with_suffix(".mp3"))], check=True)
        check(name, audio, edit, 60 / tempo)
        print(f"   {wav.relative_to(ROOT)}")


if __name__ == "__main__":
    main(sys.argv[1:])
