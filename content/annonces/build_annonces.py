#!/usr/bin/env python3
"""Prépare les annonces de la « scripte » (voix d'ordres jouée par l'ordinateur, jamais dans le SDI).

Entrée : content/higgsfield/annonces/<id>.mp3 (générés avec Higgsfield, voir content/higgsfield/SOURCES.md)
         et content/annonces/phrases.json (texte de chaque annonce).
Sortie : web/annonces/<id>.mp3 (mono 44,1 kHz, silences coupés, même niveau pour toutes : -16 LUFS) et
         web/annonces/annonces.json (durées et textes, lu par l'interface). Le dossier web/ est embarqué dans
         l'exécutable : il n'y a rien à copier dans « medias » sur le PC de la régie.
         La prise « count » (« Cinq. Quatre. Trois. Deux. Un. Top ! ») est découpée en n5, n4, n3, n2, n1, top.

Usage : python3 content/annonces/build_annonces.py      (depuis la racine du dépôt ; il faut ffmpeg)
"""
import json, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "content", "higgsfield", "annonces")
OUT = os.path.join(ROOT, "web", "annonces")
TARGET = -16.0  # LUFS : un peu plus fort que le programme (-19), pour passer au-dessus du son de la régie
PEAK = -1.5     # dBTP : crête maximale après mise à niveau
TRIM = ("silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.02,"
        "areverse,silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.08,areverse")


def run(args, **kw):
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostdin"] + args, capture_output=True, text=True, **kw)


def loudness(path, extra=""):
    """Niveau intégré (LUFS) et crête vraie (dBTP) d'un fichier, après le filtre « extra »."""
    af = (extra + "," if extra else "") + "loudnorm=print_format=json"
    r = run(["-i", path, "-af", af, "-f", "null", "-"])
    j = json.loads(re.search(r"\{[^{}]*\}", r.stderr, re.S).group(0))
    return float(j["input_i"]), float(j["input_tp"])


def gain_for(i, tp):
    return round(min(TARGET - i, PEAK - tp), 2)


def duration(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                       capture_output=True, text=True, check=True)
    return round(float(r.stdout.strip()), 2)


def encode(src, dst, af):
    r = run(["-y", "-i", src, "-af", af, "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", dst])
    if r.returncode != 0:
        sys.exit(r.stderr)


def speech_segments(path):
    """Passages parlés d'une prise : [(début, fin)], d'après les silences qui les séparent."""
    r = run(["-i", path, "-af", "silencedetect=noise=-38dB:d=0.25", "-f", "null", "-"])
    total = duration(path)
    starts = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", r.stderr)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", r.stderr)]
    segs, pos = [], 0.0
    for s, e in zip(starts, ends + [total] * (len(starts) - len(ends))):
        if s - pos > 0.08:
            segs.append((pos, s))
        pos = e
    if total - pos > 0.08:
        segs.append((pos, total))
    return segs


def main():
    phrases = json.load(open(os.path.join(ROOT, "content", "annonces", "phrases.json"), encoding="utf-8"))["phrases"]
    os.makedirs(OUT, exist_ok=True)
    for f in os.listdir(OUT):
        if f.endswith(".mp3"):
            os.remove(os.path.join(OUT, f))
    bank = {}
    for p in phrases:
        src = os.path.join(SRC, p["id"] + ".mp3")
        if not os.path.exists(src):
            sys.exit("manquant : " + src)
        if "split" in p:
            segs = speech_segments(src)
            if len(segs) != len(p["split"]):
                sys.exit(f"{p['id']} : {len(segs)} mots trouvés au lieu de {len(p['split'])} ({segs})")
            g = gain_for(*loudness(src, TRIM))  # un seul réglage de niveau pour tout le décompte
            words = [w.strip(" .!?") for w in p["t"].split(". ")]
            for (a, b), pid, word in zip(segs, p["split"], words):
                a, b = max(0, a - 0.015), b + 0.06
                dst = os.path.join(OUT, pid + ".mp3")
                fade = max(0.0, b - a - 0.05)
                encode(src, dst, f"atrim={a:.3f}:{b:.3f},asetpts=PTS-STARTPTS,volume={g}dB,afade=t=out:st={fade:.3f}:d=0.05")
                bank[pid] = {"dur": duration(dst), "text": word.capitalize() + (" !" if pid == "top" else "")}
            continue
        g = gain_for(*loudness(src, TRIM))
        dst = os.path.join(OUT, p["id"] + ".mp3")
        encode(src, dst, f"{TRIM},volume={g}dB")
        bank[p["id"]] = {"dur": duration(dst), "text": p["t"]}
    with open(os.path.join(OUT, "annonces.json"), "w", encoding="utf-8") as f:
        json.dump(bank, f, ensure_ascii=False, indent=1)
    size = sum(os.path.getsize(os.path.join(OUT, f)) for f in os.listdir(OUT))
    print(f"{len(bank)} annonces prêtes dans {OUT} ({size // 1024} Ko)")


if __name__ == "__main__":
    main()
