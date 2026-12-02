// Banc de mesure du football (et du plateau, pour comparer), sur rendu logiciel : le pire cas.
// Le simulateur doit tourner (REGIESIM_DIR=… REGIESIM_NOBROWSER=1 build/regiesim-linux) ; le banc choisit
// lui-même le scénario.
//   node tools/benchfoot.js                    mesures par défaut (caméras 1 à 4, niveaux de détail 0 à 3, plateau)
//   node tools/benchfoot.js "id=1&t=100&tier=3&detail=0" …   mesures choisies (FOOT)
const { chromium } = require('playwright');
const BASE = process.env.REGIESIM_URL || 'http://127.0.0.1:8090';
const choose = (id) => fetch(BASE + '/api/show', { method: 'POST', body: JSON.stringify({ action: 'scenario', id }) });
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const open = async (url) => { const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', (e) => console.log('ERR', e.message)); await p.goto(url); await p.waitForFunction('window.__ready === true', null, { timeout: 90000 }); await p.waitForTimeout(3000); return p; };
  let runs = process.argv.slice(2).map((r) => ['FOOT', r]);
  if (!runs.length) {
    for (const id of [1, 2, 3, 4]) for (const d of [0, 1, 2, 3]) runs.push(['FOOT', `id=${id}&t=100&tier=3&detail=${d}`]);
    runs.push(['ETOILES', 'id=1&t=24&tier=3'], ['ETOILES', 'id=2&t=24&tier=3']);
  }
  let cur = '';
  for (const [sc, r] of runs) {
    if (sc !== cur) { await choose(sc); cur = sc; }
    const p = await open(`${BASE}/cam.html?${r}`);
    const res = await p.evaluate(() => window.__bench(30)); await p.close();
    console.log(sc.padEnd(8), r.padEnd(30), `${res.frame.toFixed(1)} ms/image`, `${res.calls} draws ${res.tris} tris`, res.foot ? 'foot' : 'plateau');
  }
  await b.close();
})();
