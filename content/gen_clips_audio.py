#!/usr/bin/env python3
"""Fabrique la bande son des clips média (musiques de synthèse + voix off) et leur minutage.

Sorties : work/<CLIP>.wav et work/timeline.json (utilisé par le rendu image).
"""
import json, os, wave
import numpy as np
from scipy.signal import lfilter, butter

HERE = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.join(HERE, "work")
SR = 48000
rng = np.random.default_rng(7)


def note(n):  # numéro MIDI -> Hz
    return 440.0 * 2 ** ((n - 69) / 12)


def tt(dur):
    return np.arange(int(dur * SR)) / SR


def pluck(f, dur=1.2, bright=6, decay=4.0):
    t = tt(dur); y = np.zeros_like(t)
    for k in range(1, bright + 1):
        y += np.sin(2 * np.pi * f * k * t) / k ** 1.3 * np.exp(-t * decay * (1 + 0.6 * k))
    a = int(0.004 * SR); y[:a] *= np.linspace(0, 1, a)
    return y


def bell(f, dur=2.5):
    t = tt(dur); y = np.zeros_like(t)
    for r, a, d in [(1, 1, 1.6), (2.76, 0.45, 2.6), (5.4, 0.25, 4.0), (8.9, 0.12, 6.0)]:
        y += a * np.sin(2 * np.pi * f * r * t) * np.exp(-t * d)
    a = int(0.003 * SR); y[:a] *= np.linspace(0, 1, a)
    return y


def pad(freqs, dur, attack=0.8, release=1.2, harm=5):
    t = tt(dur); y = np.zeros_like(t)
    for f in freqs:
        for det in (-0.004, 0, 0.004):
            ph = rng.uniform(0, 6.28)
            for k in range(1, harm + 1):
                y += np.sin(2 * np.pi * f * (1 + det) * k * t + ph * k) / k ** 1.8
    env = np.minimum(1, t / attack) * np.minimum(1, (dur - t) / release)
    return y * env / (len(freqs) * 3)


def bass(f, dur):
    t = tt(dur)
    y = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t)
    return y * np.minimum(1, t / 0.01) * np.exp(-t * 2.2)


def kick():
    t = tt(0.32)
    return np.sin(2 * np.pi * (48 * t + 110 * (1 - np.exp(-t * 28)) / 28)) * np.exp(-t * 11)


def hat(dur=0.06):
    t = tt(dur); n = rng.standard_normal(len(t))
    b, a = butter(2, 7000 / (SR / 2), "high")
    return lfilter(b, a, n) * np.exp(-t * 70)


def riser(dur):
    t = tt(dur); n = rng.standard_normal(len(t))
    out = np.zeros_like(n)
    # balayage : bruit filtré passe-bande de plus en plus aigu (par blocs)
    step = 2400
    for i in range(0, len(n), step):
        fc = 300 + 5000 * (i / len(n)) ** 2
        b, a = butter(2, [fc * 0.7 / (SR / 2), min(0.95, fc * 1.4 / (SR / 2))], "band")
        out[i:i + step] = lfilter(b, a, n[max(0, i - step):i + step])[-len(n[i:i + step]):]
    return out * (t / dur) ** 2


class Mix:
    def __init__(self, dur):
        self.n = int(dur * SR); self.b = np.zeros((self.n, 2))

    def add(self, sig, t, gain=1.0, pan=0.0):
        i = int(t * SR)
        if i >= self.n:
            return
        s = sig[: self.n - i] * gain
        self.b[i:i + len(s), 0] += s * (1 - max(0, pan))
        self.b[i:i + len(s), 1] += s * (1 + min(0, pan))

    def reverb(self, wet=0.22):
        out = np.zeros_like(self.b)
        for ch in range(2):
            x = self.b[:, ch]; y = np.zeros_like(x)
            for d, g in [(1557 + ch * 23, 0.80), (1617 + ch * 17, 0.79), (1491 + ch * 29, 0.81), (1422 + ch * 11, 0.78)]:
                a = np.zeros(d + 1); a[0] = 1; a[d] = -g
                y += lfilter([1], a, x)
            for d in (225, 556):
                bb = np.zeros(d + 1); bb[0] = -0.5; bb[d] = 1
                aa = np.zeros(d + 1); aa[0] = 1; aa[d] = -0.5
                y = lfilter(bb, aa, y)
            out[:, ch] = y / 4
        self.b = self.b + wet * out

    def fade(self, t_in=0.0, t_out=0.0):
        if t_in:
            k = int(t_in * SR); self.b[:k] *= np.linspace(0, 1, k)[:, None]
        if t_out:
            k = int(t_out * SR); self.b[-k:] *= np.linspace(1, 0, k)[:, None]

    def norm(self, peak_db=-3.0):
        p = np.abs(self.b).max()
        if p > 0:
            self.b *= 10 ** (peak_db / 20) / p
        return self


def read_wav(path):
    w = wave.open(path)
    y = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).reshape(-1, 2).astype(np.float64) / 32768
    return y[:, 0]


def save(name, m_music, voices, music_gain, duck=0.35):
    """Mixe musique + voix (la musique baisse sous la voix) et écrit work/<name>.wav."""
    n = m_music.n
    music = m_music.b * music_gain
    vo = np.zeros((n, 2)); gate = np.zeros(n)
    for path, t in voices:
        y = read_wav(path); i = int(t * SR); y = y[: n - i]
        vo[i:i + len(y)] += y[:, None]
        gate[max(0, i - 4800):i + len(y) + 9600] = 1
    if voices:
        k = int(0.25 * SR); gate = np.convolve(gate, np.ones(k) / k, "same")
        music *= (1 - gate * (1 - duck))[:, None]
    out = music + vo * 0.95
    p = np.abs(out).max()
    if p > 0.89:
        out *= 0.89 / p
    pcm = (out * 32767).astype(np.int16)
    with wave.open(os.path.join(WORK, name + ".wav"), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())


# ---------- musiques ----------
def music_generique(dur, ending=False):
    m = Mix(dur); bpm = 112; beat = 60 / bpm
    prog = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]  # Am F C G
    bar = 0; t = 0.0
    end_hit = dur - (3.2 if not ending else 2.6)
    while t < end_hit - 0.01:
        ch = prog[bar % 4]
        m.add(pad([note(n) for n in ch] + [note(ch[0] + 12)], beat * 4 + 0.6, 0.25, 0.6), t, 0.5)
        for i in range(4):
            if t + i * beat >= end_hit: break
            m.add(kick(), t + i * beat, 0.85 if bar > 0 or ending else 0.0)
            m.add(hat(), t + i * beat + beat / 2, 0.16, 0.3)
            m.add(bass(note(ch[0] - 12), beat * 0.9), t + i * beat, 0.5)
        arp = [ch[0] + 12, ch[1] + 12, ch[2] + 12, ch[1] + 12, ch[0] + 24, ch[2] + 12, ch[1] + 12, ch[2] + 12]
        for i, n in enumerate(arp):
            if t + i * beat / 2 >= end_hit: break
            m.add(pluck(note(n), 0.9, 7, 3.2), t + i * beat / 2, 0.3, -0.4 if i % 2 else 0.4)
        mel = [[76, 0], [79, 1.5], [81, 2.5]] if bar % 2 == 0 else [[84, 0], [83, 1], [79, 2], [76, 3]]
        for n, b in mel:
            if t + b * beat < end_hit: m.add(bell(note(n), 1.8), t + b * beat, 0.2, 0.15)
        t += beat * 4; bar += 1
    m.add(riser(1.6), max(0, end_hit - 1.6), 0.18)
    # accord final tenu
    for n in (45, 57, 60, 64, 69, 72, 76):
        m.add(pad([note(n)], dur - end_hit, 0.02, 2.2 if not ending else 2.4, 6), end_hit, 0.5)
        m.add(bell(note(n + 12), 3.0), end_hit, 0.12, 0.2)
    m.add(kick(), end_hit, 1.0)
    m.reverb(0.25); m.fade(0.05, 0.9 if not ending else 1.6)
    return m.norm(-3)


def music_pub(dur):
    m = Mix(dur); beat = 60 / 92
    prog = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]]
    t = 0.0; bar = 0
    while t < dur - 1.5:
        ch = prog[bar % 4]
        m.add(pad([note(n + 12) for n in ch], beat * 4 + 0.5, 0.5, 0.8, 3), t, 0.28)
        pat = [ch[0], ch[2], ch[1] + 12, ch[2], ch[0] + 12, ch[2], ch[1] + 12, ch[2]]
        for i, n in enumerate(pat):
            m.add(pluck(note(n + 12), 1.1, 5, 2.6), t + i * beat / 2, 0.34, 0.3 * (-1) ** i)
        m.add(bass(note(ch[0] - 12), beat * 3.5), t, 0.3)
        t += beat * 4; bar += 1
    m.reverb(0.3); m.fade(0.2, 1.2)
    return m.norm(-3)


def jingle_pub(dur=2.0):
    m = Mix(dur)
    for i, n in enumerate([72, 76, 79, 84]):
        m.add(bell(note(n), 1.6), 0.12 + i * 0.14, 0.5, -0.3 + i * 0.2)
    m.add(pad([note(60), note(64), note(67)], dur - 0.1, 0.05, 0.8, 4), 0.1, 0.35)
    m.reverb(0.3); m.fade(0.02, 0.5)
    return m.norm(-5)


def music_reportage(dur):
    m = Mix(dur)
    prog = [[50, 57, 62, 65], [46, 53, 58, 62], [41, 53, 57, 60], [48, 55, 60, 64]]  # Dm Bb F C
    t = 0.0; bar = 0; L = 6.0
    while t < dur:
        ch = prog[bar % 4]
        m.add(pad([note(n) for n in ch], L + 1.5, 2.0, 2.5, 4), t, 0.5)
        for i, n in enumerate([ch[2] + 12, ch[3] + 12, ch[1] + 24]):
            m.add(bell(note(n), 3.5), t + 1.0 + i * 1.7, 0.1, 0.4 * (-1) ** (i + bar))
        t += L; bar += 1
    m.reverb(0.35); m.fade(1.5, 2.5)
    return m.norm(-3)


def main():
    vo = json.load(open(os.path.join(WORK, "clipvo.json")))
    tl = {}

    # GÉNÉRIQUE début / fin
    tl["GENERIQUE"] = {"dur": 12.0}
    save("GENERIQUE", music_generique(12.0), [], 0.8)
    tl["GENERIQUE_FIN"] = {"dur": 11.0}
    save("GENERIQUE_FIN", music_generique(11.0, ending=True), [], 0.8)

    # PUB : jingle, spot, jingle
    p = {v["id"]: v for v in vo["PUB"]}
    t1 = 2.0 + 0.9; t2 = t1 + p["P1"]["dur"] + 0.9; t3 = t2 + p["P2"]["dur"] + 1.3
    ad_end = t3 + p["P3"]["dur"] + 1.6
    dur = round(ad_end + 2.0, 2)
    m = Mix(dur)
    j = jingle_pub(2.0)
    m.b[: j.n] += j.b
    ad = music_pub(ad_end - 2.0)
    m.b[int(2.0 * SR): int(2.0 * SR) + ad.n] += ad.b * 0.8
    m.b[int(ad_end * SR): int(ad_end * SR) + j.n] += j.b[: m.n - int(ad_end * SR)]
    tl["PUB"] = {"dur": dur, "ad_start": 2.0, "ad_end": round(ad_end, 3), "vo": {"P1": round(t1, 3), "P2": round(t2, 3), "P3": round(t3, 3)},
                 "vodur": {k: p[k]["dur"] for k in p}}
    save("PUB", m, [(os.path.join(WORK, f"PUB_{k}.wav"), t) for k, t in (("P1", t1), ("P2", t2), ("P3", t3))], 0.6, duck=0.45)

    # REPORTAGE : 5 plans calés sur la voix off
    r = {v["id"]: v for v in vo["REPORTAGE"]}
    shots, voices, t = [], [], 0.0
    for name, vid, lead, tail in (("montagne", "R1", 1.3, 0.7), ("coupole", "R2", 0.4, 0.6), ("itw", "ITW", 0.5, 0.6), ("vallee", "R3", 0.5, 0.7), ("ciel", "R4", 0.7, 3.0)):
        d = lead + r[vid]["dur"] + tail
        shots.append({"name": name, "start": round(t, 3), "dur": round(d, 3), "vo": round(t + lead, 3), "vodur": r[vid]["dur"]})
        voices.append((os.path.join(WORK, f"REPORTAGE_{vid}.wav"), t + lead))
        t += d
    dur = round(t, 2)
    tl["REPORTAGE"] = {"dur": dur, "shots": shots, "itw_env": r["ITW"]["env"]}
    save("REPORTAGE", music_reportage(dur), voices, 0.5, duck=0.3)

    json.dump(tl, open(os.path.join(WORK, "timeline.json"), "w"), ensure_ascii=False, indent=1)
    json.dump({k: v["dur"] for k, v in tl.items()}, open(os.path.join(WORK, "clips.json"), "w"), indent=1)
    for k, v in tl.items():
        print(k, v["dur"])


if __name__ == "__main__":
    main()
