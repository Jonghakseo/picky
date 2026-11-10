#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "soundfile", "scipy"]
# ///
"""Synthesise the film's sound effects into public/audio/sfx/.

Every effect is made here from sine waves and filtered noise, so there is no
sample to license. Picky's real alarm chime is the macOS system sound "Glass";
the film uses its own two-note chime instead of Apple's file.
"""
from pathlib import Path

import numpy as np
import scipy.signal as sg
import soundfile as sf

SR = 48000
OUT = Path(__file__).parent.parent / "public/audio/sfx"
rng = np.random.default_rng(7)


def t(seconds: float) -> np.ndarray:
    return np.arange(int(seconds * SR)) / SR


def decay(seconds: float, rate: float) -> np.ndarray:
    return np.exp(-t(seconds) * rate)


def noise(seconds: float, low: float, high: float) -> np.ndarray:
    b, a = sg.butter(2, [low / (SR / 2), min(high, SR / 2 - 100) / (SR / 2)], "band")
    return sg.lfilter(b, a, rng.standard_normal(int(seconds * SR)))


def tone(seconds: float, hz, rate: float) -> np.ndarray:
    return np.sin(2 * np.pi * np.cumsum(np.broadcast_to(hz, t(seconds).shape)) / SR) * decay(seconds, rate)


def place(length: float, *parts: tuple[float, np.ndarray]) -> np.ndarray:
    out = np.zeros(int(length * SR))
    for at, part in parts:
        start = int(at * SR)
        out[start : start + len(part)] += part[: len(out) - start]
    return out


def save(name: str, audio: np.ndarray, peak: float) -> None:
    audio = audio / np.abs(audio).max() * peak
    fade = int(0.004 * SR)
    audio[:fade] *= np.linspace(0, 1, fade)
    audio[-fade:] *= np.linspace(1, 0, fade)
    OUT.mkdir(parents=True, exist_ok=True)
    sf.write(OUT / f"{name}.wav", np.stack([audio, audio], axis=1), SR, subtype="PCM_24")


# The screenshot: a mechanical double click.
save("shutter", place(0.3, (0.0, noise(0.05, 1500, 9000) * decay(0.05, 90)), (0.075, noise(0.09, 700, 6000) * decay(0.09, 55))), 0.7)
# Something dropped into a box.
save("thud", tone(0.28, np.linspace(150, 55, int(0.28 * SR)), 16) + 0.25 * noise(0.28, 200, 1500) * decay(0.28, 60), 0.75)
# One keystroke.
save("key", noise(0.035, 2200, 7500) * decay(0.035, 140) + 0.4 * tone(0.035, 190, 120), 0.4)
# The long explanation being typed: 1.75 s of uneven keystrokes.
stroke = noise(0.035, 2200, 7500) * decay(0.035, 140) + 0.4 * tone(0.035, 190, 120)
moments = np.cumsum(rng.uniform(0.07, 0.15, 16))
save("typing", place(1.85, *[(float(m), stroke * rng.uniform(0.6, 1.0)) for m in moments if m < 1.75]), 0.4)
# A held key going down: lower and rounder than a keystroke.
save("press", tone(0.12, np.linspace(260, 140, int(0.12 * SR)), 40) + 0.3 * noise(0.12, 900, 4000) * decay(0.12, 90), 0.6)
# A cut that moves: air, rising then falling.
sweep = noise(0.42, 300, 9000) * np.sin(np.pi * t(0.42) / 0.42) ** 2
save("whip", sg.lfilter(*sg.butter(1, 0.25), sweep) + 0.6 * sweep * np.linspace(0.2, 1, len(sweep)), 0.45)
# Picky answers: a soft two-note rise.
save("answer", place(0.6, (0.0, tone(0.45, 784, 9)), (0.09, tone(0.5, 1175, 8))) , 0.5)
# A small confirmation: something appeared.
save("tick", tone(0.09, 1568, 45) + 0.5 * tone(0.09, 2349, 60), 0.32)
# Work finished.
save("done", place(0.9, (0.0, tone(0.5, 659, 7)), (0.1, tone(0.6, 988, 6)), (0.2, tone(0.7, 1319, 5))), 0.5)
# The alarm: a bright glassy pair, twice.
bell = tone(0.9, 1397, 5) + 0.5 * tone(0.9, 2794, 8) + 0.25 * tone(0.9, 4190, 12)
save("alarm", place(1.6, (0.0, bell), (0.22, tone(0.9, 1047, 5) + 0.4 * tone(0.9, 2093, 8))), 0.6)
# The end card: a low hit with a long tail.
save("logo", tone(2.2, np.linspace(70, 46, int(2.2 * SR)), 1.6) + 0.5 * tone(2.2, 138, 2.5) + 0.2 * noise(2.2, 120, 900) * decay(2.2, 14), 0.8)
print("\n".join(sorted(p.name for p in OUT.glob("*.wav"))))
