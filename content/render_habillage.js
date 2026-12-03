// Monte GÉNÉRIQUE, GÉNÉRIQUE_FIN, PUB et REPORTAGE à partir des vidéos, musiques et voix générées avec Higgsfield
// (dossier content/higgsfield/, voir higgsfield/SOURCES.md) et de l'habillage dessiné par habillage.html.
// Les durées restent celles de la version 1.2 (12 s, 11 s, 16,71 s, 50,72 s) : la chronologie de l'émission ne change pas.
// Depuis la 2.1 : les six clips de l'émission « Hors Champ » (HC_*), habillés par habillage_horschamp.html ; leurs
// sources sont dans higgsfield/horschamp/ (plans vidéo posés à un instant donné, images fixes dessinées par la page).
// Usage : node content/render_habillage.js <dossier_sortie> [CLIP ...]
//         node content/render_habillage.js --still CLIP t fichier.png [CLIP t fichier.png ...]   (images de contrôle)
const { chromium } = require('playwright');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
const HERE = __dirname, HF = path.join(HERE, 'higgsfield'), WORK = path.join(HERE, 'work');
const LUFS = -19;   // même niveau que les autres clips et les voix de l'émission
const HC = 'habillage_horschamp.html', HC_IMG = path.join(HF, 'horschamp'); // émission « Hors Champ »

// video : morceaux [fichier, début, fin] mis bout à bout à partir de vstart (noir avant / après)
// audio : { f, at (position dans le clip), from, to, vol, fin, fout, duck (baissé sous la voix) }
const CLIPS = {
  GENERIQUE: {
    dur: 12.0, vstart: 0, video: [['bg_generique.mp4', 0, 12.0]],
    // on saute 1 s de montée presque muette : l'impact tombe à 7,9 s, avec le titre
    audio: [{ f: 'music_generique.mp3', at: 0, from: 1.0, to: 12.04, fout: 0.4 }],
  },
  GENERIQUE_FIN: {
    dur: 11.0, vstart: 0, video: [['bg_generique_fin.mp4', 0, 11.0]],
    audio: [{ f: 'music_fin.mp3', at: 0, from: 0, to: 11.0, fout: 0.8 }],
  },
  PUB: {
    // carton PUBLICITÉ 0 → 2 s, spot 2 → 14,71 s, carton 14,71 → 16,71 s ; coupes du spot calées sur la voix off
    dur: 16.71, vstart: 2.0, video: [['bg_pub.mp4', 0.39, 4.24], ['bg_pub.mp4', 4.24, 8.16], ['bg_pub.mp4', 8.16, 13.10]],
    audio: [
      { f: 'jingle_pub.mp3', at: 0, from: 0, to: 2.0, fout: 0.35 },
      { f: 'music_pub.mp3', at: 2.0, from: 0.75, to: 13.46, vol: 0.8, fin: 0.2, fout: 0.5, duck: true },
      { f: 'vo_P1.mp3', at: 3.3, vo: true },
      { f: 'vo_P2.mp3', at: 8.8, vo: true },
      { f: 'vo_P3.mp3', at: 11.75, vo: true },
      { f: 'jingle_pub.mp3', at: 14.71, from: 0, to: 2.0, fout: 0.35 },
    ],
  },
  REPORTAGE: {
    // « Les veilleurs de la nuit » : 5 plans MAGI-2 coupés sur des images entières (coupes à 10,16 / 17,84 / 30,00 / 42,48 s),
    // voix off et interview aux mêmes instants qu'en version 1.4 : la durée (50,72 s) et la chronologie ne changent pas.
    // Le plan d'interview est synchronisé (lèvres) sur la réplique REPORTAGE_ITW, posée à 18,32 s (elle commence à 0,48 s dans rep_itw.mp4).
    dur: 50.71, vstart: 0,
    video: [['rep_montagne.mp4', 0, 10.16], ['rep_coupole.mp4', 0, 7.68], ['rep_itw.mp4', 0, 12.16],
      ['rep_vallee.mp4', 0, 12.48], ['rep_ciel.mp4', 0, 8.24]],
    audio: [
      { f: 'music_reportage.mp3', at: 0, from: 0, to: 50.72, vol: 0.45, fin: 0.3, fout: 1.5, duck: true },
      // voix déjà préparées par gen_voices.py (silences coupés, niveau) à partir de higgsfield/voix/
      { f: '../work/REPORTAGE_R1.wav', at: 1.3, vo: true },
      { f: '../work/REPORTAGE_R2.wav', at: 10.579, vo: true },
      { f: '../work/REPORTAGE_ITW.wav', at: 18.32, vo: true },
      { f: '../work/REPORTAGE_R3.wav', at: 30.504, vo: true },
      { f: '../work/REPORTAGE_R4.wav', at: 43.17, vo: true },
    ],
  },

  // ---------- émission « Hors Champ » (2.1) ----------
  // place : plans vidéo [fichier, début, fin, instant dans le clip] posés sur du noir ; les images fixes sont dessinées
  // par la page (habillage_horschamp.html). Voix préparées par gen_voices.py (scenario_horschamp.json, mode clips).
  HC_GENERIQUE: {
    dur: 12.0, page: HC, place: [['horschamp/v_gen_cote.mp4', 0, 6.04, 0]],
    audio: [{ f: 'horschamp/music_theme.mp3', at: 0, from: 0, to: 12.0, fout: 0.6 }],
  },
  HC_GENERIQUE_FIN: {
    dur: 12.0, page: HC, place: [],
    audio: [{ f: 'horschamp/music_theme.mp3', at: 0, from: 18.0, to: 30.0, fin: 0.2, fout: 0.4 }],
  },
  HC_PUB_1: {
    // carton PUBLICITÉ 0 → 2 s, spot « Amarre » 2 → 13,5 s, carton 13,5 → 15,5 s
    dur: 15.5, page: HC, place: [['horschamp/v_pub1.mp4', 0, 6.04, 2.0]],
    audio: [
      { f: 'horschamp/music_theme.mp3', at: 0, from: 8.0, to: 10.0, fin: 0.05, fout: 0.4 },
      { f: 'horschamp/music_pub1.mp3', at: 2.0, from: 1.56, to: 13.06, vol: 0.8, fin: 0.1, fout: 0.3, duck: true },
      { f: '../work/HC_PUB_1_P1.wav', at: 2.6, vo: true },
      { f: '../work/HC_PUB_1_P2.wav', at: 8.6, vo: true },
      { f: 'horschamp/music_theme.mp3', at: 13.5, from: 8.0, to: 10.0, fin: 0.05, fout: 0.4 },
    ],
  },
  HC_PUB_2: {
    // carton PUBLICITÉ 0 → 2 s, spot « Vent d'Ouest » 2 → 13,5 s, carton 13,5 → 15,5 s
    dur: 15.5, page: HC, place: [],
    audio: [
      { f: 'horschamp/music_theme.mp3', at: 0, from: 8.0, to: 10.0, fin: 0.05, fout: 0.4 },
      { f: 'horschamp/music_pub2.mp3', at: 2.0, from: 0, to: 11.5, vol: 0.8, fout: 0.8, duck: true },
      { f: '../work/HC_PUB_2_P1.wav', at: 2.7, vo: true },
      { f: '../work/HC_PUB_2_P2.wav', at: 8.8, vo: true },
      { f: 'horschamp/music_theme.mp3', at: 13.5, from: 8.0, to: 10.0, fin: 0.05, fout: 0.4 },
    ],
  },
  HC_REPORTAGE_1: {
    // « Les gardiens de la dune » : bénévoles (vidéo) / mains / plantation / interview (vidéo, puis insert) / ganivelles / dune
    dur: 34.6, page: HC, place: [['horschamp/v_r1_plantation.mp4', 0, 6.04, 0], ['horschamp/v_r1_itw.mp4', 0, 6.04, 14.24]],
    audio: [
      { f: 'horschamp/music_rep1.mp3', at: 0, from: 0, to: 34.6, vol: 0.45, fin: 0.3, fout: 1.5, duck: true },
      { f: '../work/HC_REPORTAGE_1_R1.wav', at: 0.7, vo: true },
      { f: '../work/HC_REPORTAGE_1_R2.wav', at: 6.7, vo: true },
      { f: '../work/HC_REPORTAGE_1_ITW.wav', at: 14.6, vo: true },
      { f: '../work/HC_REPORTAGE_1_R3.wav', at: 23.75, vo: true },
    ],
  },
  HC_REPORTAGE_2: {
    // « Le charpentier des flots » : atelier (vidéo) / mains / coque / interview (vidéo, puis insert) / l'Hirondelle au port
    dur: 30.6, page: HC, place: [['horschamp/v_r2_atelier.mp4', 0, 6.04, 0], ['horschamp/v_r2_itw.mp4', 0, 4.2, 14.4]],
    audio: [
      { f: 'horschamp/music_rep2.mp3', at: 0, from: 0, to: 30.6, vol: 0.45, fin: 0.3, fout: 1.5, duck: true },
      { f: '../work/HC_REPORTAGE_2_R1.wav', at: 0.8, vo: true },
      { f: '../work/HC_REPORTAGE_2_R2.wav', at: 6.3, vo: true },
      { f: '../work/HC_REPORTAGE_2_ITW.wav', at: 14.8, vo: true },
      { f: '../work/HC_REPORTAGE_2_R3.wav', at: 24.1, vo: true },
    ],
  },
};

function ff(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) { console.error(r.stderr); throw new Error('ffmpeg a échoué'); }
  return r.stderr;
}

// ---------- son ----------
function mixAudio(name, C) {
  const ins = [], parts = [], music = [], voices = [];
  C.audio.forEach((a, i) => {
    ins.push('-i', path.join(HF, a.f));
    let f = `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`;
    if (a.to !== undefined) f += `,atrim=${a.from}:${a.to},asetpts=PTS-STARTPTS`;
    const len = a.to !== undefined ? a.to - a.from : null;
    if (a.fin) f += `,afade=t=in:d=${a.fin}`;
    if (a.fout && len) f += `,afade=t=out:st=${(len - a.fout).toFixed(3)}:d=${a.fout}`;
    if (a.vol) f += `,volume=${a.vol}`;
    const ms = Math.round(a.at * 1000);
    f += `,adelay=${ms}|${ms},apad=whole_dur=${C.dur}[a${i}]`;
    parts.push(f);
    if (a.vo) voices.push(`[a${i}]`); else if (a.duck) music.push(`[a${i}]`); else parts.push(`[a${i}]anull[s${i}]`);
  });
  const others = C.audio.map((a, i) => (!a.vo && !a.duck ? `[s${i}]` : null)).filter(Boolean);
  let mixIn = [...others];
  if (voices.length) {
    parts.push(`${voices.join('')}amix=inputs=${voices.length}:normalize=0,asplit=2[vo1][vo2]`);
    mixIn.push('[vo1]');
    if (music.length) {
      parts.push(`${music.join('')}amix=inputs=${music.length}:normalize=0[mus]`);
      parts.push('[mus][vo2]sidechaincompress=threshold=0.02:ratio=5:attack=25:release=450:makeup=1[musd]');
      mixIn.push('[musd]');
    } else parts.push('[vo2]anullsink');
  } else mixIn.push(...music);
  parts.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0,atrim=0:${C.dur}[mix]`);
  const raw = path.join(WORK, `hf_${name}_brut.wav`), out = path.join(WORK, `hf_${name}.wav`);
  ff([...ins, '-filter_complex', parts.join(';'), '-map', '[mix]', '-ar', '48000', '-c:a', 'pcm_s16le', raw]);
  // niveau : intégré ramené à LUFS, crêtes limitées à -3 dBFS
  const m = ff(['-nostats', '-i', raw, '-af', 'ebur128', '-f', 'null', '-']);
  const I = parseFloat(m.match(/I:\s+(-?[\d.]+) LUFS/g).pop().match(/-?[\d.]+/)[0]);
  ff(['-i', raw, '-af', `volume=${(LUFS - I).toFixed(2)}dB,alimiter=limit=0.63:attack=3:release=60:level=false`, '-ar', '48000', '-c:a', 'pcm_s16le', out]);
  fs.unlinkSync(raw);
  console.log(name, 'son', I.toFixed(1), 'LUFS →', LUFS);
  return out;
}

// ---------- image ----------
function bgFilter(C) {
  if (C.place) { // plans posés à un instant donné sur un fond noir
    const v = [], g = [`color=c=black:s=1920x1080:r=25:d=${C.dur},format=yuv420p[b0]`];
    C.place.forEach(([f, a, b, at], i) => {
      v.push('-i', path.join(HF, f));
      g.push(`[${i}:v]trim=${a}:${b},setpts=PTS-STARTPTS+${at}/TB,fps=25,scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p[v${i}]`);
      g.push(`[b${i}][v${i}]overlay=eof_action=pass:repeatlast=0[b${i + 1}]`);
    });
    g.push(`[b${C.place.length}]trim=0:${C.dur},setpts=PTS-STARTPTS[bg]`);
    return { inputs: v, graph: g.join(';'), n: C.place.length };
  }
  const v = [], segs = [];
  C.video.forEach(([f, a, b], i) => {
    v.push('-i', path.join(HF, f));
    segs.push(`[${i}:v]trim=${a}:${b},setpts=PTS-STARTPTS,fps=25,scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p[v${i}]`);
  });
  const n = C.video.length;
  let g = segs.join(';') + ';' + C.video.map((_, i) => `[v${i}]`).join('') + `concat=n=${n}:v=1:a=0[cat]`;
  g += `;[cat]tpad=start_duration=${C.vstart}:stop_mode=add:stop_duration=${C.dur}:color=black,trim=0:${C.dur},setpts=PTS-STARTPTS[bg]`;
  return { inputs: v, graph: g, n };
}

(async () => {
  const b = await chromium.launch();
  // une page par fichier d'habillage, ouverte à la demande
  const pages = {};
  const page = async (C) => {
    const f = C.page || 'habillage.html';
    if (pages[f]) return pages[f];
    const p = pages[f] = await b.newPage({ viewport: { width: 1920, height: 1080 } });
    p.on('pageerror', (e) => console.log('ERREUR PAGE', e.message));
    await p.goto('file://' + path.join(HERE, f));
    await p.evaluate(() => document.fonts.ready);
    if (f === HC) { // images fixes de Hors Champ, passées en adresses data: (une image file:// rendrait le canevas illisible)
      const imgs = {};
      for (const n of fs.readdirSync(HC_IMG)) if (n.endsWith('.jpg')) imgs[n.slice(0, -4)] = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(HC_IMG, n)).toString('base64');
      console.log('images chargées :', await p.evaluate((m) => window.loadImages(m), imgs));
    }
    return p;
  };
  if (process.argv[2] === '--still') {   // image de contrôle : fond vidéo + habillage à l'instant t
    for (let i = 3; i + 2 < process.argv.length; i += 3) {
      const [clip, t, out] = [process.argv[i], +process.argv[i + 1], process.argv[i + 2]];
      const p = await page(CLIPS[clip]);
      const png = out + '.over.png';
      const url = await p.evaluate(([c, t]) => window.renderFrame(c, t), [clip, t]);
      fs.writeFileSync(png, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
      const B = bgFilter(CLIPS[clip]);
      ff([...B.inputs, '-i', png, '-filter_complex', `${B.graph};[bg]trim=start=${t},setpts=PTS-STARTPTS[b2];[b2][${B.n}:v]overlay=format=auto`, '-frames:v', '1', out]);
      fs.unlinkSync(png);
    }
    await b.close(); return;
  }
  const out = process.argv[2], clips = process.argv.length > 3 ? process.argv.slice(3) : Object.keys(CLIPS);
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(WORK, { recursive: true });
  for (const clip of clips) {
    const C = CLIPS[clip], n = Math.round(C.dur * 25), p = await page(C);
    const wav = mixAudio(clip, C), B = bgFilter(C);
    const args = ['-hide_banner', '-y', '-v', 'error', ...B.inputs,
      '-f', 'image2pipe', '-framerate', '25', '-c:v', 'png', '-i', '-', '-i', wav,
      '-filter_complex', `${B.graph};[bg][${B.n}:v]overlay=format=auto:eof_action=pass,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]`,
      '-map', '[v]', '-map', `${B.n + 1}:a`,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-profile:v', 'high', '-g', '12', '-bf', '2',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-r', '25',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', String(n / 25), '-movflags', '+faststart', path.join(out, clip + '.mp4')];
    const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res) => proc.on('close', res));
    for (let i = 0; i < n; i++) {
      const url = await p.evaluate(([c, t]) => window.renderFrame(c, t), [clip, i / 25]);
      const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      if (!proc.stdin.write(buf)) await new Promise((r) => proc.stdin.once('drain', r));
    }
    proc.stdin.end();
    const code = await done; if (code !== 0) throw new Error(clip + ' : ffmpeg a échoué');
    console.log(clip, n, 'images');
  }
  await b.close();
})();
