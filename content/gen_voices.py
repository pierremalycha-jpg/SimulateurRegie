#!/usr/bin/env python3
"""Synthétise les voix d'un scénario (Piper, hors ligne) et construit le fichier scenario.json.

Usage : python gen_voices.py scenario_etoiles.json ../build/medias
Les durées des clips média sont lues dans work/clips.json si présent (sinon valeurs provisoires).
"""
import json, os, sys, wave, subprocess
import numpy as np
from piper import PiperVoice, SynthesisConfig

HERE = os.path.dirname(os.path.abspath(__file__))
VOICES = {
    "siwis":   ("fr_FR-siwis-medium", None, 1.02),
    "tom":     ("fr_FR-tom-medium", None, 1.0),
    "pierre":  ("fr_FR-upmc-medium", 1, 1.0),
    "jessica": ("fr_FR-upmc-medium", 0, 1.05),
    "nadia":   ("fr_FR-mls-medium", 24, 0.8),
}
SR = 48000
_loaded = {}


def synth(voice, text):
    model, spk, ls = VOICES[voice]
    if model not in _loaded:
        _loaded[model] = PiperVoice.load(os.path.join(HERE, "voices", model + ".onnx"))
    v = _loaded[model]
    cfg = SynthesisConfig(speaker_id=spk, length_scale=ls)
    pcm = np.concatenate([np.frombuffer(c.audio_int16_bytes, dtype=np.int16) for c in v.synthesize(text, cfg)])
    x = pcm.astype(np.float32) / 32768.0
    sr = v.config.sample_rate
    # rééchantillonnage 48 kHz via ffmpeg (qualité soxr si dispo)
    p = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "-",
                        "-ar", str(SR), "-f", "f32le", "-"], input=x.tobytes(), capture_output=True, check=True)
    y = np.frombuffer(p.stdout, dtype=np.float32).copy()
    # coupe les silences de début / fin
    a = np.abs(y)
    idx = np.where(a > 0.01)[0]
    if len(idx):
        s = max(0, idx[0] - int(0.03 * SR)); e = min(len(y), idx[-1] + int(0.12 * SR))
        y = y[s:e]
    # normalisation : RMS voisé vers -22,5 dBFS, crête limitée à -2 dBFS
    fr = int(0.02 * SR)
    n = len(y) // fr
    rms = np.sqrt((y[: n * fr].reshape(n, fr) ** 2).mean(axis=1) + 1e-12)
    voiced = rms[rms > 0.02]
    level = np.sqrt((voiced ** 2).mean()) if len(voiced) else 0.05
    g = (10 ** (-22.5 / 20)) / level
    y = y * g
    pk = np.abs(y).max()
    lim = 10 ** (-2 / 20)
    if pk > lim:
        y = np.tanh(y / lim * 1.2) / np.tanh(1.2) * lim if pk < 1.6 * lim else y * (lim / pk)
    # fondus courts
    f = int(0.008 * SR)
    y[:f] *= np.linspace(0, 1, f); y[-f:] *= np.linspace(1, 0, f)
    return y


def envelope(y):
    """Enveloppe d'amplitude à 50 Hz, quantifiée 0-9 (une lettre par tranche de 20 ms)."""
    fr = int(0.02 * SR)
    n = len(y) // fr
    rms = np.sqrt((y[: n * fr].reshape(n, fr) ** 2).mean(axis=1))
    e = np.clip(rms / 0.16, 0, 1) ** 0.7
    return "".join(str(int(round(v * 9))) for v in e)


def write_wav(path, y):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pcm = (np.clip(y, -1, 1) * 32767).astype(np.int16)
    st = np.stack([pcm, pcm], axis=1)
    with wave.open(path, "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(st.tobytes())


def main():
    src, out = sys.argv[1], sys.argv[2]
    mode = sys.argv[3] if len(sys.argv) > 3 else "all"  # all | clips | timeline
    sc = json.load(open(src, encoding="utf-8"))
    sid = sc["id"]
    work = os.path.join(HERE, "work"); os.makedirs(work, exist_ok=True)

    # 1) voix des clips (reportage, pub) -> work/
    clipvo = {}
    for clip, c in (sc.get("clips", {}).items() if mode in ("all", "clips") else []):
        for v in c["voices"]:
            y = synth(v["voice"], v["text"])
            write_wav(os.path.join(work, f"{clip}_{v['id']}.wav"), y)
            clipvo.setdefault(clip, []).append({"id": v["id"], "dur": round(len(y) / SR, 3), "text": v["text"], "env": envelope(y)})
            print("clip", clip, v["id"], round(len(y) / SR, 2))
    if clipvo:
        json.dump(clipvo, open(os.path.join(work, "clipvo.json"), "w"), ensure_ascii=False, indent=1)
    if mode == "clips":
        return
    old = {}
    mp = os.path.join(out, sid, "scenario.json")
    if mode == "timeline" and os.path.exists(mp):
        old = {i["id"]: i for i in json.load(open(mp, encoding="utf-8"))["items"] if i["type"] == "line"}

    cpath = os.path.join(work, "clips.json")
    clipdur = json.load(open(cpath)) if os.path.exists(cpath) else {}

    # 2) voix du plateau + chronologie
    t = 0.0
    items, sections, n = [], [], 0
    cur = None
    for s in sc["sequence"]:
        ty = s["type"]
        if ty == "wait":
            cur = {"kind": "wait", "title": s["title"], "source": s.get("source", ""), "notes": s.get("notes", ""), "start": round(t, 3)}
            sections.append(cur); t += s["dur"]; cur["dur"] = s["dur"]
        elif ty == "media":
            d = clipdur.get(s["clip"], 15.0)
            t += 0.7 if items else 0
            cur = {"kind": "media", "title": s["title"], "source": "MÉDIA", "notes": s.get("notes", ""), "start": round(t, 3), "dur": d, "clip": s["clip"]}
            sections.append(cur)
            items.append({"type": "media", "clip": s["clip"], "start": round(t, 3), "dur": d, "title": s["title"]})
            t += d + 0.9
        elif ty == "section":
            cur = {"kind": "plateau", "title": s["title"], "source": s.get("source", ""), "notes": s.get("notes", ""), "start": round(t, 3), "dur": 0}
            sections.append(cur)
        elif ty == "line":
            n += 1
            lid = f"L{n:03d}"
            voice = sc["people"][s["who"]]["voice"]
            if lid in old:
                d, env = old[lid]["dur"], old[lid]["env"]
            else:
                y = synth(voice, s["text"])
                write_wav(os.path.join(out, sid, lid + ".wav"), y)
                d, env = len(y) / SR, envelope(y)
            prev_line = items and items[-1]["type"] == "line"
            if prev_line:
                t += s.get("gap", 0.45)
            items.append({"type": "line", "id": lid, "who": s["who"], "look": s.get("look", "other"), "text": s["text"],
                          "start": round(t, 3), "dur": round(d, 3), "env": env})
            t += d
            cur["dur"] = round(t - cur["start"], 3)
            print(lid, s["who"], round(d, 2))
    total = round(t + 1.0, 3)
    man = {"id": sid, "title": sc["title"], "show": sc["show"], "people": sc["people"], "duration": total,
           "sections": sections, "items": items}
    os.makedirs(os.path.join(out, sid), exist_ok=True)
    json.dump(man, open(os.path.join(out, sid, "scenario.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("durée totale", total, "s ;", n, "répliques")


if __name__ == "__main__":
    main()
