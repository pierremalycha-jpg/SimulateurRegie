#!/usr/bin/env python3
"""Prépare les voix d'un scénario et construit le fichier scenario.json.

Depuis la version 1.4, les voix viennent de Higgsfield (Eleven v4) : un fichier par réplique dans
higgsfield/voix/ (L001.mp3 … pour le plateau, REPORTAGE_R1.mp3 … pour les clips), voir higgsfield/SOURCES.md.
S'il manque un fichier, la réplique est synthétisée avec Piper (hors ligne, voix d'origine).

Usage : python gen_voices.py scenario_etoiles.json ../build/medias [mode] [CLIP ...]
  mode all (défaut) : voix des clips + voix du plateau + chronologie
       clips [CLIP …] : voix des clips seulement (work/<CLIP>_<id>.wav et work/clipvo.json, autres clips conservés)
       plateau        : voix du plateau + chronologie
       timeline       : chronologie seule (garde les voix et durées déjà présentes dans scenario.json)
Les durées des clips média sont lues dans work/clips.json si présent (sinon valeurs provisoires).

Depuis la 2.1 (émission « Hors Champ ») : « voice_prefix » (fichiers HC_L001.mp3 … pour ne pas mélanger les émissions),
« set », « cams » et « duplex » recopiés tels quels dans scenario.json, et « image » sur une réplique : une image pleine
(sommaire) passe sur la caméra du duplex à partir de cette réplique, jusqu'à l'image suivante ou la fin de la rubrique.
"""
import json, os, sys, wave, subprocess
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
HF_VOIX = os.path.join(HERE, "higgsfield", "voix")
VOICES = {
    "siwis":   ("fr_FR-siwis-medium", None, 1.02),
    "tom":     ("fr_FR-tom-medium", None, 1.0),
    "pierre":  ("fr_FR-upmc-medium", 1, 1.0),
    "jessica": ("fr_FR-upmc-medium", 0, 1.05),
    "nadia":   ("fr_FR-mls-medium", 24, 0.8),
}
SR = 48000
_loaded = {}


def piper_raw(voice, text):
    """Voix Piper (hors ligne), rééchantillonnée à 48 kHz."""
    from piper import PiperVoice, SynthesisConfig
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
    return np.frombuffer(p.stdout, dtype=np.float32).copy()


def hf_raw(path):
    """Voix Higgsfield (mp3 téléchargé), décodée en mono 48 kHz."""
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(p.stdout, dtype=np.float32).copy()


LUFS = -19.0


def lufs(y):
    """Niveau intégré (EBU R128) d'un signal mono 48 kHz, mesuré par ffmpeg."""
    p = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                        "-af", "ebur128", "-f", "null", "-"], input=y.astype(np.float32).tobytes(), capture_output=True, check=True)
    return float(p.stderr.decode().split("Summary:")[-1].split("I:")[1].split("LUFS")[0])


def synth(key, voice, text):
    """Réplique prête à l'emploi : fichier Higgsfield higgsfield/voix/<key>.mp3 s'il existe, sinon Piper."""
    path = os.path.join(HF_VOIX, key + ".mp3")
    hf = os.path.exists(path)
    if hf:
        y = hf_raw(path)
    else:
        print("  (pas de voix Higgsfield pour", key, ": Piper)")
        y = piper_raw(voice, text)
    # coupe les silences de début / fin
    a = np.abs(y)
    idx = np.where(a > 0.01)[0]
    if len(idx):
        s = max(0, idx[0] - int(0.03 * SR)); e = min(len(y), idx[-1] + int(0.12 * SR))
        y = y[s:e]
    if hf:
        # voix Higgsfield : -19 LUFS mesurés sur le fichier stéréo final (comme les clips média),
        # soit -22 LUFS en mono ; seules les crêtes au-dessus de -6 dBFS sont arrondies, jusqu'à -2 dBFS au plus
        y = y * 10 ** ((LUFS - 3.0 - lufs(y)) / 20)
        knee, lim = 10 ** (-6 / 20), 10 ** (-2 / 20)
        a = np.abs(y)
        over = a > knee
        y[over] = np.sign(y[over]) * (knee + (lim - knee) * np.tanh((a[over] - knee) / (lim - knee)))
    else:
        # voix Piper : RMS voisé vers -22,5 dBFS
        fr = int(0.02 * SR)
        n = len(y) // fr
        rms = np.sqrt((y[: n * fr].reshape(n, fr) ** 2).mean(axis=1) + 1e-12)
        voiced = rms[rms > 0.02]
        level = np.sqrt((voiced ** 2).mean()) if len(voiced) else 0.05
        y = y * (10 ** (-22.5 / 20)) / level
    # crête limitée à -2 dBFS (voix Piper)
    pk = np.abs(y).max()
    lim = 10 ** (-2 / 20)
    if pk > lim and not hf:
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
    mode = sys.argv[3] if len(sys.argv) > 3 else "all"  # all | clips | plateau | timeline
    only = set(sys.argv[4:])  # mode clips : limiter à ces clips
    sc = json.load(open(src, encoding="utf-8"))
    sid = sc["id"]
    work = os.path.join(HERE, "work"); os.makedirs(work, exist_ok=True)

    # 1) voix des clips (reportage, pub) -> work/
    cvpath = os.path.join(work, "clipvo.json")
    clipvo, done = (json.load(open(cvpath, encoding="utf-8")) if os.path.exists(cvpath) else {}), False
    for clip, c in (sc.get("clips", {}).items() if mode in ("all", "clips") else []):
        if only and clip not in only:
            continue
        clipvo[clip], done = [], True
        for v in c["voices"]:
            y = synth(f"{clip}_{v['id']}", v["voice"], v["text"])
            write_wav(os.path.join(work, f"{clip}_{v['id']}.wav"), y)
            clipvo[clip].append({"id": v["id"], "dur": round(len(y) / SR, 3), "text": v["text"], "env": envelope(y)})
            print("clip", clip, v["id"], round(len(y) / SR, 2))
    if done:
        json.dump(clipvo, open(cvpath, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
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
                y = synth(sc.get("voice_prefix", "") + lid, voice, s["text"])
                write_wav(os.path.join(out, sid, lid + ".wav"), y)
                d, env = len(y) / SR, envelope(y)
            prev_line = items and items[-1]["type"] == "line"
            if prev_line:
                t += s.get("gap", 0.45)
            if s.get("image"):
                # image du sommaire : à l'antenne un peu avant la phrase qui l'annonce (le temps de la voir arriver)
                items.append({"type": "image", "file": s["image"], "start": round(max(cur["start"], t - 0.4), 3), "dur": 0, "sec": len(sections) - 1})
            items.append({"type": "line", "id": lid, "who": s["who"], "look": s.get("look", "other"), "text": s["text"],
                          "start": round(t, 3), "dur": round(d, 3), "env": env})
            t += d
            cur["dur"] = round(t - cur["start"], 3)
            print(lid, s["who"], round(d, 2))
    total = round(t + 1.0, 3)
    # images du sommaire : chacune reste jusqu'à la suivante, la dernière jusqu'à la fin de sa rubrique
    imgs = [i for i in items if i["type"] == "image"]
    for k, im in enumerate(imgs):
        se = sections[im.pop("sec")]
        end = se["start"] + se["dur"] + 0.6
        if k + 1 < len(imgs) and imgs[k + 1]["start"] < end:
            end = imgs[k + 1]["start"]
        im["dur"] = round(end - im["start"], 3)
    man = {"id": sid, "title": sc["title"], "show": sc["show"], "people": sc["people"], "duration": total,
           "sections": sections, "items": items}
    for k in ("set", "cams", "duplex"):
        if k in sc:
            man[k] = sc[k]
    os.makedirs(os.path.join(out, sid), exist_ok=True)
    json.dump(man, open(os.path.join(out, sid, "scenario.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("durée totale", total, "s ;", n, "répliques")


if __name__ == "__main__":
    main()
