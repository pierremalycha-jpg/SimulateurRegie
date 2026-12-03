// Banc de mesure du moteur 3D, sur un rendu purement logiciel (aucune carte graphique) : c'est le pire cas,
// plus lent que n'importe quel PC réel. Il sert à comparer les versions entre elles et à repérer une régression.
//
//   node tools/bench.js            mesure le moteur actuel (web/)
//   node tools/bench.js <dossier>  mesure aussi une version de référence (dossier contenant cam.html et dist/)
//
// Deux mesures : (1) coût d'une image pour une caméra seule, niveau par niveau ; (2) essai réaliste : les 3
// caméras en même temps, comme dans CasparCG, avec la part d'images arrivées en retard.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.glb': 'model/gltf-binary', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
// Personnages du plateau : 'simple' (stylisés) et 'real' (avatars Rocketbox). Les deux sont mesurés dans la même
// passe, pour que la comparaison ne dépende pas de la machine d'essai. --people=simple ou --people=real : un seul.
const PEOPLE = (process.argv.find((a) => a.startsWith('--people=')) || '').slice(9) ? [process.argv.find((a) => a.startsWith('--people=')).slice(9)] : ['simple', 'real'];
const LABEL = { simple: 'stylisés', real: 'réalistes' };
const SCALE = [1, 1, 1, 1, 2 / 3, 0.5], DIV = [1, 1, 2, 2, 2, 2], NAME = ['1080p 50 i/s lissé', '1080p 50 i/s', '1080p 25 i/s lissé', '1080p 25 i/s', '720p 25 i/s', '540p 25 i/s'];

function serve(dirs) {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      const u = new URL(req.url, 'http://x');
      if (u.pathname === '/api/scenario') { rsp.writeHead(200, { 'Content-Type': 'application/json' }); return fs.createReadStream(path.join(ROOT, 'build/medias/ETOILES/scenario.json')).pipe(rsp); }
      const [, eng, ...rest] = u.pathname.split('/');
      const f = dirs[eng] && path.join(dirs[eng], rest.join('/'));
      if (!f || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); return rsp.end(); }
      rsp.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(rsp);
    });
    srv.listen(0, '127.0.0.1', () => res(srv));
  });
}
// cadence naturelle : images produites par seconde quand la page tourne librement, et part des images en retard
const NATURAL = ([secs, period]) => new Promise((res) => {
  let n = 0, late = 0, last = 0; const t0 = performance.now();
  const f = (ts) => { n++; if (last && ts - last > period * 1.5) late++; last = ts; if (performance.now() - t0 < secs * 1000) requestAnimationFrame(f); else res({ fps: n * 1000 / (performance.now() - t0), late: 100 * late / n }); };
  requestAnimationFrame(f);
});

(async () => {
  const refDir = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const dirs = { new: path.join(ROOT, 'web') }; if (refDir) dirs.ref = path.resolve(refDir);
  const srv = await serve(dirs), base = `http://127.0.0.1:${srv.address().port}`;
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const open = async (eng, id, tier, people = 'simple') => { const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', (e) => console.log('ERREUR', eng, e.message));
    await p.goto(`${base}/${eng}/cam.html?id=${id}&t=24&tier=${tier}&people=${people}`); await p.waitForFunction('window.__ready === true', null, { timeout: 90000 }); await p.waitForTimeout(2500); return p; };
  const out = { single: [], triple: [] };

  console.log('1) Une caméra seule — coût d\'une image (rendu logiciel)');
  for (const tier of [0, 1, 2, 3, 4, 5]) for (const id of [1, 2]) for (const people of PEOPLE) {
    const p = await open('new', id, tier, people); const r = await p.evaluate(() => window.__bench(40));
    const real = await p.evaluate(() => !!window.__studio.real); await p.close();
    if (real !== (people === 'real')) console.log(`   ATTENTION : personnages ${LABEL[people]} demandés, mais ce ne sont pas eux qui sont à l'image`);
    const budget = 20 * DIV[tier];
    out.single.push({ tier, cam: id, people, ms: +r.frame.toFixed(1), budget, bake: +r.bake.toFixed(0), calls: r.calls, tris: r.tris });
    console.log(`   niveau ${tier} (${NAME[tier]}) cam ${id}, personnages ${LABEL[people]} : ${r.frame.toFixed(1)} ms/image pour un budget de ${budget} ms · précalcul du décor ${r.bake.toFixed(0)} ms · ${r.calls} commandes de dessin, ${r.tris} triangles`);
  }
  if (dirs.ref) for (const [tier, label] of [[0, 'meilleure qualité'], [6, 'niveau le plus léger']]) for (const id of [1, 2]) {
    const p = await open('ref', id, tier); const r = await p.evaluate(NATURAL, [6, 20]); await p.close();
    out.single.push({ ref: true, tier, cam: id, ms: +(1000 / r.fps).toFixed(1) });
    console.log(`   RÉFÉRENCE ${label} cam ${id} : ${(1000 / r.fps).toFixed(0)} ms/image (${r.fps.toFixed(1)} images/s)`);
  }

  console.log('2) Les 3 caméras en même temps — cadence obtenue');
  const triple = async (eng, tier, label, people = 'simple') => {
    const pages = []; for (const id of [1, 2, 3]) pages.push(await open(eng, id, tier, people));
    const rs = await Promise.all(pages.map((p) => p.evaluate(NATURAL, [8, 1000 / 60])));
    for (const p of pages) await p.close();
    // le navigateur d'essai cadence à 60 Hz ; aux niveaux à demi-cadence, une image sur deux seulement est calculée
    const div = eng === 'new' ? DIV[tier] : (tier >= 4 ? 2 : 1), fps = Math.min(...rs.map((r) => r.fps)) / div, late = Math.max(...rs.map((r) => r.late));
    out.triple.push({ eng, tier, people, fps: +fps.toFixed(1), late: +late.toFixed(0), target: 50 / div });
    console.log(`   ${label} : ${fps.toFixed(1)} images/s par caméra (cible ${50 / div}), ${late.toFixed(0)} % d'images en retard`);
  };
  for (const tier of [1, 2, 3, 4, 5]) for (const people of PEOPLE) await triple('new', tier, `niveau ${tier} (${NAME[tier]}), personnages ${LABEL[people]}`, people);
  if (dirs.ref) { await triple('ref', 0, 'RÉFÉRENCE meilleure qualité'); await triple('ref', 6, 'RÉFÉRENCE niveau le plus léger'); }
  fs.writeFileSync(path.join(ROOT, 'build', 'bench.json'), JSON.stringify(out, null, 1));
  await b.close(); srv.close();
})();
