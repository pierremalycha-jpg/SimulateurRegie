// Essai de bout en bout du repli automatique des personnages : le simulateur est lancé avec un faux CasparCG
// (tools/faux_caspar.js) qui joue les pages caméra SANS carte graphique. L'agent « Ressources » doit alors
// revenir de lui-même aux personnages simplifiés, sauf si l'enseignant a imposé « Réalistes » dans les Réglages.
//   ./build.sh puis node tools/test_repli.js
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..'), HTTP = 8093, AMCP = 5293, base = `http://127.0.0.1:${HTTP}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regiesim-repli-'));
fs.symlinkSync(path.join(ROOT, 'build', 'medias'), path.join(dir, 'medias'));
fs.mkdirSync(path.join(dir, 'casparcg'));
fs.writeFileSync(path.join(dir, 'casparcg', 'casparcg'), `#!/bin/bash\nexec node ${path.join(ROOT, 'tools', 'faux_caspar.js')} "$@"\n`, { mode: 0o755 });
const config = (people) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ http_port: HTTP, listen: '127.0.0.1', amcp_port: AMCP, video_mode: '1080i5000',
  outputs: [{ feed: 'cam1', device: 1 }, { feed: 'cam2', device: 3 }, { feed: 'cam3', device: 2 }, { feed: 'media', device: 4 }], embedded_audio: true, voice_output: 'media',
  open_browser: false, enable_gpu: true, quality: 'auto', auto_tier: 3, buffer_depth: 6, foot_minutes: 8, scripte: true, scripte_volume: 80, scripte_replays: true, people, config_version: 8 }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async () => (await fetch(base + '/api/state')).json();
let failed = 0; const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok   ' : 'ÉCHEC'} ${name}${detail ? ' — ' + detail : ''}`); };
let sim = null;
const start = () => { sim = spawn(path.join(ROOT, 'build', 'regiesim-linux'), [], { env: { ...process.env, REGIESIM_DIR: dir, REGIESIM_NOBROWSER: '1' }, stdio: 'ignore' }); };
// Arrêt propre : le simulateur ferme lui-même son CasparCG (il lui laisse quelques secondes) ; on attend qu'il ait
// fini, et que le port AMCP soit libre, avant de relancer. On ne le tue qu'en dernier recours.
const portFree = (port) => new Promise((res) => { const k = require('net').connect(port, '127.0.0.1'); k.on('connect', () => { k.destroy(); res(false); }); k.on('error', () => res(true)); });
const stopSim = async () => {
  if (!sim) return; const child = sim; sim = null;
  const gone = new Promise((res) => child.on('exit', res));
  try { await fetch(base + '/api/quit'); } catch (e) { /* déjà arrêté */ }
  await Promise.race([gone, sleep(15000)]);
  try { child.kill('SIGKILL'); } catch (e) { /* fini */ }
  for (let i = 0; i < 20 && !(await portFree(AMCP)); i++) await sleep(500);
};
const waitFor = async (what, secs, fn) => { const t0 = Date.now(); for (;;) { let s = null; try { s = await state(); } catch (e) { /* pas encore lancé */ } if (s && fn(s)) return s; if (Date.now() - t0 > secs * 1000) return null; await sleep(1000); } };

(async () => {
  // ----- 1. réglage automatique -----
  config('auto'); start();
  let s = await waitFor('CasparCG prêt', 60, (x) => x.caspar.state === 'ready');
  check('faux CasparCG prêt, 4 sorties actives', !!s, s ? s.caspar.message : 'pas prêt en 60 s');
  if (s) check('au départ : personnages réalistes (réglage automatique)', s.render.people === 'real' && s.render.people_auto);
  s = await waitFor('mesures', 40, (x) => Object.keys(x.camfps || {}).length >= 3 && x.render.gpu);
  check('les 3 pages caméra envoient leurs mesures', !!s, s ? `${JSON.stringify(s.camfps)} — ${s.render.gpu}` : '');
  const t0 = Date.now();
  s = await waitFor('repli', 60, (x) => x.render.people === 'simple');
  check('rendu sans carte graphique : l\'agent Ressources revient aux personnages simplifiés', !!s && s.render.people_fallback === true, s ? `en ${Math.round((Date.now() - t0) / 1000)} s — ${s.agents.res.actions[0] || ''}` : 'toujours réalistes après 60 s');
  if (s) check('le repli est mémorisé dans config.json', JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).people_auto_simple === true);
  await sleep(14000); s = await state();
  check('pas d\'allers-retours : toujours simplifiés 14 s plus tard, une seule action', s.render.people === 'simple' && s.agents.res.actions.filter((a) => a.includes('personnages simplifiés')).length === 1, s.agents.res.summary);
  check('le Journal garde la trace de l\'intervention', (await (await fetch(base + '/api/log')).text()).includes('[Agent Ressources]'));
  await stopSim();

  // ----- 1 bis. le repli ne vaut que pour la séance : au lancement suivant, les réalistes sont réessayés -----
  start();
  s = await waitFor('état', 30, (x) => !!x.render);
  check('lancement suivant : les personnages réalistes ont de nouveau leur chance', !!s && s.render.people === 'real', s ? '' : 'pas de réponse');
  await stopSim();

  // ----- 2. « Réalistes » imposé dans les Réglages : l'agent n'y touche pas -----
  config('real'); start();
  s = await waitFor('CasparCG prêt', 60, (x) => x.caspar.state === 'ready');
  check('second lancement : faux CasparCG prêt', !!s);
  s = await waitFor('mesures', 40, (x) => Object.keys(x.camfps || {}).length >= 3);
  check('second lancement : les 3 pages caméra envoient leurs mesures', !!s);
  await sleep(34000); s = await state();
  check('« Réalistes » imposé : l\'agent surveille (il n\'est pas en veille) mais ne change rien, même sans carte graphique',
    s.render.people === 'real' && !s.render.people_auto && !s.agents.res.summary.includes('En veille') && !s.agents.res.actions.some((a) => a.includes('simplifiés')), s.agents.res.summary);
  await stopSim();
  check('aucun faux CasparCG ne reste en marche après l\'essai', await portFree(AMCP));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} échec(s).` : '\nRepli automatique vérifié de bout en bout.');
  process.exit(failed ? 1 : 0);
})().catch(async (e) => { console.error(e); await stopSim(); process.exit(1); });
