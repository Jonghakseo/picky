"""An original 15-bar score and Foley for the paper desk. Run via studio/desk.sh.

120 bpm, 48 kHz stereo. The opening three-note phrase comes back as the three
reminders, the three folders and the logo. No samples or voice service needed.
"""
import sys
import wave

import numpy as np

RATE = 48000
TAU = 2 * np.pi
mix = np.zeros((30 * RATE, 2))
rng = np.random.default_rng(208)


def times(length):
    return np.arange(round(length * RATE)) / RATE


def put(at, samples, level=1, pan=0):
    start = round(at * RATE)
    size = min(len(samples), len(mix) - start)
    envelope = np.ones(size)
    envelope[:40] = np.linspace(0, 1, 40)
    envelope[-220:] = np.linspace(1, 0, 220)
    sound = samples[:size] * level * envelope
    mix[start:start + size] += sound[:, None] * np.sqrt([1 - pan, 1 + pan])


def noise(t, low, high):
    # Smooth spectral shoulders keep the paper swishes and hats soft.
    f = np.fft.rfftfreq(len(t), 1 / RATE)
    band = np.exp(-(f / high) ** 4) * (1 - np.exp(-(f / low) ** 4))
    x = np.fft.irfft(np.fft.rfft(rng.normal(size=len(t))) * band, n=len(t))
    return x / np.std(x)


def note(at, pitch, volume, length=0.6, pan=0, voice='bell'):
    t = times(length)
    phase = TAU * 440 * 2 ** ((pitch - 69) / 12) * t
    if voice == 'bass':
        # Short, round, muted bass guitar with a little finger attack.
        phase += 0.55 * (1 - np.exp(-130 * t))
        tone = np.sin(phase) + 0.39 * np.sin(2 * phase) + 0.18 * np.sin(3 * phase)
        out = np.tanh(tone) * np.exp(-t * 2.1) * (1 - np.exp(-260 * t))
        out *= np.minimum(1, (length - t) / 0.05)
    elif voice == 'keys':
        tone = np.sin(phase + 0.33 * np.sin(phase * 2.002) * np.exp(-11 * t))
        out = (tone + 0.6 * np.sin(phase * 0.998)) * np.exp(-t * 4.2 / length)
        out *= 1 - np.exp(-120 * t)
    else:
        core = np.sin(phase + 0.37 * np.exp(-28 * t) * np.sin(phase * 3.97))
        out = (core + 0.24 * np.sin(phase * 2.01) * np.exp(-10 * t)) * np.exp(-4.7 * t / length)
        out += np.sin(phase * 4.05) * np.exp(-60 * t) * 0.13
        put(at + 0.157, out, volume * 0.135, -pan)
    put(at, out, volume, pan)


def kick(at, gain=1):
    t = times(0.32)
    put(at, np.sin(TAU * (54 * t + 2.9 * (1 - np.exp(-56 * t)))) * np.exp(-16 * t), 0.69 * gain)
    put(at, noise(t, 1100, 4000) * np.exp(-310 * t), 0.06 * gain)


def rim(at, gain=1):
    t = times(0.16)
    put(at, noise(t, 780, 7600) * np.exp(-33 * t), 0.12 * gain, 0.13)
    for f in (365, 515, 997):
        put(at, np.sin(TAU * f * t) * np.exp(-43 * t), 0.084 * gain, -0.18)


def whoosh(at, duration, level, direction=1):
    t = times(duration)
    u = t / duration
    for j in range(2):
        swish = noise(t, 85, 650 + 2300 * j) * np.sin(np.pi * u) ** 4
        put(at, swish * (u if j else 1 - u), level / (j + 1), direction * (j - 0.5))


def scrawl(at, duration, pan):
    t = times(duration)
    pressure = np.sin(np.pi * t / duration) ** 0.5 * (1.1 + np.cos(15 * t))
    grit = noise(t, 1200, 6400) * (1 + 0.26 * np.cos(t * 630))
    put(at, (grit + 0.33 * noise(t, 240, 970)) * pressure, 0.038, pan)


def pop(at, pitch, pan=0, level=0.32):
    t = times(0.14)
    glide = pitch * (t - 0.022 * (1 - np.exp(-38 * t)))
    put(at, np.sin(TAU * glide) * np.exp(-32 * t), level, pan)


# Root and close voicings, two seconds per bar. Break just before the inbox cuts in.
changes = [(36, (55, 59, 62, 64)), (40, (55, 59, 62, 67)), (41, (57, 60, 64, 67)),
           (43, (57, 60, 62, 65)), (36, (55, 59, 62, 64)), (45, (55, 60, 64, 67)),
           (38, (53, 57, 60, 64)), (43, (53, 57, 59, 62)), (40, (55, 59, 62, 67)),
           (45, (55, 59, 60, 64)), (38, (53, 57, 60, 64)), (43, (53, 57, 59, 64)),
           (41, (57, 60, 64, 67)), (43, (55, 57, 60, 65)), (36, (55, 60, 62, 64, 67))]
for i, (bass, chord) in enumerate(changes):
    bar = 2 * i
    quiet = i in (0, 8, 9, 10, 11, 12)
    level = 0.65 if quiet else 1
    stops = i in (7, 14)
    for offset in ([0] if stops or i == 0 else [0, 0.77, 1.39]):
        for j, key in enumerate(chord):
            note(bar + offset + j * 0.009, key, 0.061 * level, 1.7 if stops else 0.88,
                 -0.5 + j * 0.25, 'keys')
    line = [(0, 0, 0.67)] if stops or i == 0 else [(0, 0, 0.44), (0.765, 7, 0.21), (1.02, 12, 0.22), (1.52, 7, 0.31)]
    for offset, step, length in line:
        note(bar + offset, bass + step, 0.48 * level, length, 0, 'bass')
    kick(bar, level)
    if not stops and i != 0:
        kick(bar + 1.26, 0.67 * level)
        rim(bar + 0.51, level)
        rim(bar + 1.51, level)
        for k in range(8):
            t = times(0.12)
            put(bar + k * 0.25 + (k % 2) * 0.013, noise(t, 5700, 11400) * np.exp(-53 * t),
                (0.042 if k % 2 else 0.018) * level, -0.35 + (k % 2) * 0.62)

for at, notes in [(0, (76, 79, 83)), (2, (79, 83, 86)), (3.25, (83, 79, 76)),
                  (5, (81, 79, 76)), (8.54, (79, 76, 72)), (10, (72, 76, 79)),
                  (11.02, (83, 79, 76)), (14, (74, 77, 79)), (19, (76, 79, 83)),
                  (21.52, (69, 72, 76)), (24, (76, 79, 81)), (26, (74, 79, 83))]:
    for j, pitch in enumerate(notes):
        note(at + [0, 0.265, 0.385][j], pitch, 0.18 - 0.03 * j, 0.53, -0.3 + j * 0.27)
for at, pitch in ((6.98, 74), (7.48, 77), (7.98, 81), (8.31, 84), (12.55, 74), (12.93, 77), (13.31, 81),
                  (13.55, 86), (15.5, 86), (15.64, 79), (27.68, 76), (27.84, 79), (28, 84)):
    note(at, pitch, 0.24, 1.34, 0.23)

scrawl(0.42, 0.9, -0.47)
scrawl(5, 0.73, -0.46)
scrawl(17.88, 0.35, -0.5)
scrawl(18.4, 0.58, -0.4)
scrawl(26.84, 0.81, 0.07)
for at in (4.15, 9.5, 16.18, 25.53):
    whoosh(at, 0.69, 0.13, -1)
for at in (6.59, 7.09, 7.59):
    whoosh(at, 0.42, 0.055)
for j in range(24):
    pop(9.8 + j * 0.017, 290 + j * 12, -0.51 + j / 24, 0.081)
    pop(11.56 + j * 0.076, 355 + (j % 6) * 63, j / 24 - 0.5, 0.122)
for at in (1.85, 2.55, 6.24, 8.3, 13.5, 15.5, 16.95, 17.37, 17.79, 19.01, 21.5, 22.18, 26.06, 26.3, 27.63):
    pop(at, 628, 0.36 if at < 15 or at >= 19 else -0.45)
for i in range(21):
    rim(22.36 + i * 0.064 + rng.uniform(-0.013, 0.013), rng.uniform(0.1, 0.31))

# Short stereo room tail. Soft saturation leaves headroom for the AAC encode.
for lag, amount in ((0.029, 0.105), (0.047, 0.08), (0.093, 0.057), (0.131, 0.042)):
    k = round(lag * RATE)
    mix[k:] += mix[:-k, ::-1] * amount
mix[-24000:] *= np.linspace(1, 0, 24000)[:, None]
with wave.open(sys.argv[1], 'wb') as output:
    output.setparams((2, 2, RATE, 0, 'NONE', ''))
    output.writeframes((np.tanh(mix * 1.33) * 25600).astype('<i2').tobytes())
