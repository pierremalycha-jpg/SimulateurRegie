// Rend les clips média image par image (25 i/s) et les encode en MP4 H.264 + AAC avec ffmpeg.
// Usage : node render_clips.js <dossier_sortie> [CLIP ...]   |   node render_clips.js --still CLIP t fichier.jpg
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const HERE = __dirname, tl = JSON.parse(fs.readFileSync(path.join(HERE, 'work/timeline.json')));
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
  p.on('pageerror', (e) => { console.log('PAGEERR', e.message); });
  await p.goto('file://' + path.join(HERE, 'clips.html'));
  await p.evaluate((t) => window.setTimeline(t), tl);
  await p.evaluate(() => document.fonts.ready);
  if (process.argv[2] === '--still') {
    for (let i = 3; i + 2 < process.argv.length; i += 3) {
      await p.evaluate(([c, t]) => window.renderFrame(c, t), [process.argv[i], +process.argv[i + 1]]);
      await p.screenshot({ path: process.argv[i + 2], type: 'jpeg', quality: 80 });
    }
    await b.close(); return;
  }
  const out = process.argv[2], clips = process.argv.length > 3 ? process.argv.slice(3) : Object.keys(tl);
  fs.mkdirSync(out, { recursive: true });
  for (const clip of clips) {
    const dur = tl[clip].dur, n = Math.round(dur * 25);
    const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', '25', '-c:v', 'mjpeg', '-i', '-', '-i', path.join(HERE, 'work', clip + '.wav'),
      '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-profile:v', 'high', '-g', '12', '-bf', '2',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-r', '25',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', String(n / 25), '-movflags', '+faststart', path.join(out, clip + '.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res) => ff.on('close', res));
    for (let i = 0; i < n; i++) {
      const url = await p.evaluate(([c, t]) => window.renderFrame(c, t, 0.93), [clip, i / 25]);
      const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    }
    ff.stdin.end(); await done; console.log(clip, n, 'images');
  }
  await b.close();
})();
