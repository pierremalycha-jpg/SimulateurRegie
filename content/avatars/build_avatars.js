// Fabrique les personnages réalistes du plateau à partir de la bibliothèque Microsoft Rocketbox (licence MIT).
//
//   node content/avatars/build_avatars.js [dossier d'un clone de github.com/microsoft/Microsoft-Rocketbox] [nom,nom…]
//   (le second argument limite le travail à ces personnages, par exemple « julien,lea » ; les autres restent tels quels)
//
// Entrée : content/avatars/src/<avatar>_facial.fbx (copiés du dépôt Rocketbox, voir SOURCES.md) ; si un clone
//          du dépôt est indiqué, les textures (TGA 2048x2048, 12 Mo chacune, non gardées ici) sont refaites aussi.
// Sortie : web/avatars/<nom>.glb (maillage, squelette, 8 formes du visage), <nom>_body.jpg, <nom>_head.jpg,
//          <nom>_hair.webp (cheveux et cils, avec transparence) et avatars.json. Le dossier web/ est embarqué
//          dans l'exécutable : rien à copier dans « medias » sur le PC de la régie.
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const HERE = __dirname, ROOT = path.join(HERE, '..', '..'), OUT = path.join(ROOT, 'web', 'avatars'), SRC = path.join(HERE, 'src');
const TEX = 1024; // côté des textures livrées (les originales font 2048) : 4 fois moins de mémoire graphique
const AVATARS = [
  { name: 'claire', rb: 'Professions/Business_Female_02', fbx: 'Business_Female_02_facial.fbx', tex: 'f015', drop: ['glasses'] },
  { name: 'marc', rb: 'Adults/Male_Adult_05', fbx: 'Male_Adult_05_facial.fbx', tex: 'm009', drop: [] },
  // émission « Hors Champ » (2.1) : le présentateur, et la correspondante en duplex
  { name: 'julien', rb: 'Professions/Business_Male_02', fbx: 'Business_Male_02_facial.fbx', tex: 'm008', drop: [] },
  { name: 'lea', rb: 'Adults/Female_Adult_04', fbx: 'Female_Adult_04_facial.fbx', tex: 'f004', drop: [] },
];
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' });

// Texture des cheveux et des cils (avec transparence). Dans l'original, la couleur des zones transparentes est
// noire : au filtrage, ce noir bave sur le bord des mèches (cheveux blonds cernés de noir, cils en pâtés). On
// étale donc la couleur des mèches dans les zones transparentes voisines avant de réduire l'image, et on garde
// une transparence d'au moins 1/255 partout pour que l'encodeur WebP n'efface pas ces couleurs.
function hairTexture(src, dst) {
  const N = 2048, raw = execFileSync('ffmpeg', ['-v', 'error', '-i', src, '-vf', `scale=${N}:${N}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: N * N * 4 + 1024 });
  const px = new Uint8Array(raw.buffer, raw.byteOffset, N * N * 4), known = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) known[i] = px[i * 4 + 3] >= 24 ? 1 : 0;
  let front = []; for (let i = 0; i < N * N; i++) if (known[i]) front.push(i);
  for (let pass = 0; pass < 96 && front.length; pass++) { // 96 passes : la couleur gagne 96 pixels autour des mèches
    const next = [], add = new Map();
    for (const i of front) { const x = i % N, y = (i / N) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue; const j = ny * N + nx; if (known[j]) continue;
        let c = add.get(j); if (!c) add.set(j, (c = [0, 0, 0, 0])); c[0] += px[i * 4]; c[1] += px[i * 4 + 1]; c[2] += px[i * 4 + 2]; c[3]++; } }
    for (const [j, c] of add) { px[j * 4] = c[0] / c[3]; px[j * 4 + 1] = c[1] / c[3]; px[j * 4 + 2] = c[2] / c[3]; known[j] = 1; next.push(j); }
    front = next;
  }
  let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < N * N; i++) if (px[i * 4 + 3] >= 128) { r += px[i * 4]; g += px[i * 4 + 1]; b += px[i * 4 + 2]; n++; }
  for (let i = 0; i < N * N; i++) { if (!known[i] && n) { px[i * 4] = r / n; px[i * 4 + 1] = g / n; px[i * 4 + 2] = b / n; } if (px[i * 4 + 3] < 1) px[i * 4 + 3] = 1; }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${N}x${N}`, '-i', '-', '-vf', `scale=${TEX}:${TEX}:flags=lanczos`, '-c:v', 'libwebp', '-quality', '88', dst], { input: Buffer.from(px.buffer, px.byteOffset, px.length) });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const rocketbox = process.argv[2] && process.argv[2] !== '-' ? process.argv[2] : null;
  const only = process.argv[3] ? process.argv[3].split(',') : null, todo = AVATARS.filter((a) => !only || only.includes(a.name));
  if (rocketbox) for (const a of todo) {
    const t = (n) => path.join(rocketbox, 'Assets', 'Avatars', a.rb, 'Textures', `${a.tex}_${n}.tga`);
    ff(['-i', t('body_color'), '-vf', `scale=${TEX}:${TEX}:flags=lanczos`, '-q:v', '3', path.join(OUT, a.name + '_body.jpg')]);
    ff(['-i', t('head_color'), '-vf', `scale=${TEX}:${TEX}:flags=lanczos`, '-q:v', '3', path.join(OUT, a.name + '_head.jpg')]);
    hairTexture(t('opacity_color'), path.join(OUT, a.name + '_hair.webp'));
  }
  const bundle = path.join(require('os').tmpdir(), 'rb_convert.js');
  execFileSync('npx', ['esbuild', path.join(HERE, 'convert_page.js'), '--bundle', '--format=iife', '--outfile=' + bundle, '--log-level=warning'], { cwd: ROOT, stdio: 'inherit' });
  const srv = http.createServer((q, r) => {
    const f = q.url === '/p.js' ? bundle : q.url.startsWith('/src/') ? path.join(SRC, path.basename(q.url)) : null;
    if (f && fs.existsSync(f)) return fs.createReadStream(f).pipe(r);
    r.setHeader('Content-Type', 'text/html'); r.end('<script src="/p.js"></script>');
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const b = await chromium.launch(), p = await b.newPage(); p.on('pageerror', (e) => { console.error('ERREUR', e.message); process.exitCode = 1; });
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  const mpath = path.join(OUT, 'avatars.json'), manifest = fs.existsSync(mpath) ? JSON.parse(fs.readFileSync(mpath, 'utf8')) : {};
  for (const a of todo) {
    const r = await p.evaluate(([u, d]) => window.convert(u, d), ['/src/' + a.fbx, a.drop]);
    fs.writeFileSync(path.join(OUT, a.name + '.glb'), Buffer.from(r.b64, 'base64'));
    manifest[a.name] = { source: 'Microsoft Rocketbox — ' + a.rb, triangles: r.info.tris, sommets: r.info.verts, os: r.info.bones, pieces: r.info.kinds };
    console.log(a.name, JSON.stringify(r.info));
  }
  fs.writeFileSync(mpath, JSON.stringify(manifest, null, 1));
  await b.close(); srv.close();
  let total = 0; for (const f of fs.readdirSync(OUT)) { const s = fs.statSync(path.join(OUT, f)).size; total += s; console.log(String(Math.round(s / 1024)).padStart(6) + ' Ko  ' + f); }
  console.log(String(Math.round(total / 1024)).padStart(6) + ' Ko  au total');
})();
