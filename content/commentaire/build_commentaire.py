#!/usr/bin/env python3
"""Prépare les commentaires du football pour CasparCG.

Entrée : content/higgsfield/commentaire/<id>.mp3 (générés avec Higgsfield, voir content/higgsfield/SOURCES.md)
         et content/commentaire/phrases.json (texte, type d'action, équipe).
Sortie : build/medias/COMMENTAIRE/<id>.wav (48 kHz stéréo, silences coupés, -17 LUFS : un peu au-dessus de la
         rumeur du stade) et build/medias/COMMENTAIRE/commentaire.json (lu par le simulateur, avec les durées).

Usage : python3 content/commentaire/build_commentaire.py      (depuis la racine du dépôt ; il faut ffmpeg)
"""
import json, os, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "content", "higgsfield", "commentaire")
OUT = os.path.join(ROOT, "build", "medias", "COMMENTAIRE")


def duration(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                       capture_output=True, text=True, check=True)
    return round(float(r.stdout.strip()), 2)


def main():
    phrases = json.load(open(os.path.join(ROOT, "content", "commentaire", "phrases.json"), encoding="utf-8"))["phrases"]
    os.makedirs(OUT, exist_ok=True)
    bank = []
    for p in phrases:
        src = os.path.join(SRC, p["id"] + ".mp3")
        if not os.path.exists(src):
            print("manquant :", src, file=sys.stderr)
            continue
        dst = os.path.join(OUT, p["id"] + ".wav")
        filt = ("silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.05,"
                "areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.15,areverse,"
                "loudnorm=I=-17:TP=-2:LRA=11,aresample=48000")
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-af", filt, "-ac", "2", "-ar", "48000",
                        "-c:a", "pcm_s16le", dst], check=True)
        bank.append({"id": p["id"], "k": p["k"], "team": p.get("team", -1), "voice": p["v"], "text": p["t"],
                     "dur": duration(dst)})
    with open(os.path.join(OUT, "commentaire.json"), "w", encoding="utf-8") as f:
        json.dump(bank, f, ensure_ascii=False, indent=1)
    print(f"{len(bank)} commentaires prêts dans {OUT}")


if __name__ == "__main__":
    main()
