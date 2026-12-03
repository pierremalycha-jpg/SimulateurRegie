// Garde-fou du rendu du plateau : les personnages réalistes ne doivent ni alourdir ni fausser l'image.
// Simulateur lancé à côté (voir CLAUDE.md), puis :
//   node tools/check_plateau.js [http://127.0.0.1:8090]
// Le rendu se fait ici SANS carte graphique (le pire cas, bien plus lent qu'un vrai PC) : les durées servent à
// comparer les personnages réalistes aux personnages simplifiés dans la même passe, pas à prédire la régie.
// Contrôles (chacun affiche OK ou À REVOIR ; le programme sort en erreur s'il y a un « À REVOIR ») :
//   1. poids des personnages réalistes : ceux qu'une page charge pour une émission (2 avatars), et le total embarqué
//      dans l'exécutable (web/avatars, 4 avatars depuis la 2.1) ;
//   2. géométrie : pas plus de triangles ni de commandes de dessin que les personnages simplifiés ;
//   3. part du processeur dans la page (identique sur un vrai PC) ;
//   4. image exacte : après 30 s d'émission en redessin partiel, aucun pixel ne diffère d'un redessin complet ;
//   5. coût d'une image en rendu logiciel : simplifiés dans le budget, réalistes au plus 2 fois les simplifiés
//      (au-delà, l'agent « Ressources » du simulateur reviendrait de toute façon aux simplifiés) ;
//   6. durée du précalcul du décor (reflets du sol, halos lumineux) : version soignée et version rapide.
const { chromium } = require('playwright'), fs = require('fs'), path = require('path');
const base = process.argv[2] || 'http://127.0.0.1:8090', ROOT = path.join(__dirname, '..');
const LIMITS = { avatarsKo: 5000, embedKo: 8000, cpuMs: 0.6, softRatio: 2.0, budgetMs: 40, bakeMs: 2500, draftMs: 320 };
let bad = 0; const verdict = (ok, text) => { if (!ok) bad++; console.log(`${ok ? 'OK       ' : 'À REVOIR '} ${text}`); };

(async () => {
  const dir = path.join(ROOT, 'web', 'avatars'), files = fs.readdirSync(dir), size = (f) => fs.statSync(path.join(dir, f)).size / 1024;
  const CAST = { 'Plein Cadre': ['claire', 'marc'], 'Hors Champ': ['julien', 'lea'] };
  for (const [show, names] of Object.entries(CAST)) {
    const ko = files.filter((f) => names.some((n) => f.startsWith(n + '.') || f.startsWith(n + '_'))).reduce((a, f) => a + size(f), 0);
    verdict(ko <= LIMITS.avatarsKo, `poids des personnages réalistes chargés pour ${show} : ${Math.round(ko)} Ko (limite ${LIMITS.avatarsKo} Ko)`);
  }
  const all = files.reduce((a, f) => a + size(f), 0);
  verdict(all <= LIMITS.embedKo, `poids de tous les personnages réalistes embarqués : ${Math.round(all)} Ko (limite ${LIMITS.embedKo} Ko)`);
  const cur = await (await fetch(base + '/api/state')).json();
  console.log(`         (émission à l'essai : ${cur.show.scenario}, décor ${cur.layout.set})`);

  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const errors = [];
  const run = async (id, people) => {
    const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${base}/cam.html?id=${id}&t=24&tier=3&people=${people}`); await p.waitForFunction('window.__ready === true', null, { timeout: 90000 }); await p.waitForTimeout(1500);
    const real = await p.evaluate(() => !!window.__studio.real);
    // trois passes, on garde la plus rapide : sur une machine d'essai partagée, une passe isolée peut être ralentie
    let bench = null; for (let k = 0; k < 3; k++) { const r = await p.evaluate(() => window.__bench(40)); if (!bench || r.frame < bench.frame) bench = r; }
    await p.evaluate(() => window.__cpu(100)); let cpu = 1e9; for (let k = 0; k < 4; k++) cpu = Math.min(cpu, await p.evaluate(() => window.__cpu(250)));
    await p.evaluate(() => window.__cpu(750)); // 30 s d'émission (gestes, regards, paroles) en redessin partiel
    const check = await p.evaluate(() => window.__check());
    // précalcul du décor : version soignée puis version rapide (deux passes chacune, la plus courte), puis remise au propre
    const bake = await p.evaluate(() => { window.__bake(false); const full = Math.min(window.__bake(false), window.__bake(false)), draft = Math.min(window.__bake(true), window.__bake(true)); window.__bake(false); return { full, draft }; });
    await p.close(); return { real, ms: bench.frame, calls: bench.calls, tris: bench.tris, cpu, diff: check.diff, bake };
  };
  const R = {};
  for (const id of [1, 2, 3]) { R[id] = { simple: await run(id, 'simple'), real: await run(id, 'real') };
    console.log(`         CAM ${id} : simplifiés ${R[id].simple.ms.toFixed(1)} ms/image, réalistes ${R[id].real.ms.toFixed(1)} ms/image (rendu logiciel) · processeur ${R[id].simple.cpu.toFixed(2)} / ${R[id].real.cpu.toFixed(2)} ms`); }
  await b.close();

  verdict([1, 2, 3].every((id) => R[id].real.real && !R[id].simple.real), 'les personnages demandés sont bien ceux qui sont à l\'image (réalistes chargés, simplifiés sinon)');
  verdict([1, 2, 3].every((id) => R[id].real.tris <= R[id].simple.tris * 1.1 && R[id].real.calls <= R[id].simple.calls),
    'géométrie (réalistes contre simplifiés) : ' + [1, 2, 3].map((id) => `CAM ${id} ${R[id].real.tris} triangles en ${R[id].real.calls} commandes contre ${R[id].simple.tris} en ${R[id].simple.calls}`).join(' · '));
  const cpu = Math.max(...[1, 2, 3].map((id) => R[id].real.cpu));
  verdict(cpu <= LIMITS.cpuMs, `part du processeur avec les personnages réalistes : ${cpu.toFixed(2)} ms par image au plus (limite ${LIMITS.cpuMs} ms, budget d'une image 40 ms)`);
  for (const k of ['simple', 'real']) { const d = [1, 2, 3].map((id) => R[id][k].diff);
    verdict(d.every((v) => v === 0), `image exacte après 30 s en redessin partiel, personnages ${k === 'real' ? 'réalistes' : 'simplifiés'} : ${d.join(' / ')} pixel(s) différent(s) sur les CAM 1 / 2 / 3`); }
  const worstS = Math.max(...[1, 2, 3].map((id) => R[id].simple.ms)), ratio = Math.max(...[1, 2, 3].map((id) => R[id].real.ms / R[id].simple.ms));
  verdict(worstS <= LIMITS.budgetMs, `rendu logiciel, personnages simplifiés : ${worstS.toFixed(1)} ms par image au plus (budget ${LIMITS.budgetMs} ms)`);
  verdict(ratio <= LIMITS.softRatio, `rendu logiciel, personnages réalistes : ${ratio.toFixed(2)} fois le coût des simplifiés au plus (limite ${LIMITS.softRatio})`);
  // Le décor (reflets du sol, halos, matières) n'est calculé qu'au précalcul : il ne doit pas le rendre trop long,
  // et la version rapide (pendant qu'on déplace une caméra, 5 fois par seconde) doit rester de l'ordre de 200 à 300 ms sur ce banc.
  const full = Math.max(...[1, 2, 3].map((id) => R[id].real.bake.full)), draft = Math.max(...[1, 2, 3].map((id) => R[id].real.bake.draft));
  verdict(full <= LIMITS.bakeMs, `précalcul soigné du décor (reflets, halos) : ${Math.round(full)} ms au plus en rendu logiciel (limite ${LIMITS.bakeMs} ms ; il n'a lieu qu'après un déplacement de caméra)`);
  verdict(draft <= LIMITS.draftMs, `précalcul rapide pendant un déplacement de caméra : ${Math.round(draft)} ms au plus (limite ${LIMITS.draftMs} ms)`);
  verdict(errors.length === 0, 'aucune erreur dans les pages caméra' + (errors.length ? ' : ' + errors.slice(0, 2).join(' | ') : ''));
  fs.writeFileSync(path.join(ROOT, 'build', 'check_plateau.json'), JSON.stringify(R, null, 1));
  console.log(bad ? `\n${bad} point(s) à revoir.` : '\nTout est dans les limites.');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
