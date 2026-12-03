// Essai de l'interface dans Chromium (sans CasparCG : mode démonstration), simulateur lancé à côté :
//   REGIESIM_DIR=<dossier avec medias/> REGIESIM_NOBROWSER=1 build/regiesim-linux &
//   node tools/test_interface.js [http://127.0.0.1:8090] [dossier des captures]
// Vérifie surtout la scripte : les annonces sont bien jouées par la page (balises audio), au bon instant de
// l'émission, et jamais demandées à CasparCG ; puis le décompte affiché, les confirmations, les raccourcis,
// les réglages refusés et le rapport zip. Ce test ne dit rien du son réellement entendu sur le PC de la régie.
const { chromium } = require('playwright');
const base = process.argv[2] || 'http://127.0.0.1:8090', shots = process.argv[3] || '';
const api = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async (r) => { if (!r.ok) throw new Error(await r.text()); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, n = 0;
const check = (name, cond, detail = '') => { n++; if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'ÉCHEC'} ${name}${detail ? ' — ' + detail : ''}`); };

(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ viewport: { width: 1920, height: 1080 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // on note chaque lecture audio demandée par la page, avec l'instant de l'émission (état du serveur)
  await p.addInitScript(() => {
    window.__plays = [];
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { window.__plays.push({ src: this.currentSrc || this.src, at: Date.now(), vol: this.volume }); return orig.call(this); };
  });
  const shot = async (name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png` }); };
  const plays = async () => p.evaluate(() => window.__plays.filter((x) => x.src.includes('/annonces/')).map((x) => ({ id: x.src.split('/').pop().replace('.mp3', ''), at: x.at, vol: x.vol })));
  const state = async () => (await fetch(base + '/api/state')).json();
  const text = (sel) => p.locator(sel).innerText();

  await api('/api/show', { action: 'stop' }); await api('/api/show', { action: 'scenario', id: 'ETOILES' });
  await api('/api/scripte', { on: true, volume: 80, replays: true });
  await p.goto(base + '/'); await p.waitForTimeout(2500);
  check('version 2.1 servie', (await state()).version === '2.1');
  // ----- menu principal (2.1) : il s'ouvre au lancement, par-dessus la régie -----
  check('menu principal ouvert au lancement', await p.locator('#home').isVisible() && (await p.locator('#home').getAttribute('data-view')) === 'main');
  check('logo du BTS chargé', await p.evaluate(() => { const i = document.querySelector('.home-logo'); return i.complete && i.naturalWidth > 0; }));
  check('menu : « Nouvelle séance » en premier, éclairé', await p.evaluate(() => document.activeElement && document.activeElement.id === 'homeNew'));
  await p.keyboard.press('Space'); await p.waitForTimeout(300);
  check('barre d\'espace dans le menu : l\'émission ne part pas derrière', (await state()).show.status === 'idle');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300); // (la barre d'espace a validé « Nouvelle séance » : retour au menu)
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  check('flèche bas + Entrée : « Comment ça marche »', (await p.locator('#home').getAttribute('data-view')) === 'guide');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400);
  check('guide : flèche droite = étape suivante, câblage réel affiché', (await text('#guideStep')) === '2 / 6' && (await p.locator('#guideSdi li').count()) === 4, await text('#guideStep'));
  await shot('0-guide');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  check('Échap : retour au menu', (await p.locator('#home').getAttribute('data-view')) === 'main');
  await p.click('#homeNew'); await p.waitForTimeout(500);
  check('choix de l\'émission : une carte par scénario', (await p.locator('#homeCards .card').count()) === (await state()).scenarios.length);
  await shot('0-emissions');
  await p.click('#homeCards .card[data-id="ETOILES"] .pill-btn'); await p.waitForTimeout(700);
  check('« Entrer en régie » : menu fermé, régie visible', !(await p.locator('#home').isVisible()) && await p.locator('#btnPlay').isVisible());
  check('personnages réalistes demandés par défaut (réglage automatique)', (await state()).render.people === 'real' && (await state()).render.people_auto === true);
  await p.waitForFunction(() => document.querySelector('#sPeople') && true); await p.waitForTimeout(1500);
  check('décompte à l\'arrêt : « Prêt »', (await text('#cdLabel')).startsWith('Prêt'), await text('#cdLabel'));
  await shot('1-attente');

  // ----- lancement : 5-4-3-2-1-top avant le générique -----
  await p.click('#btnPlay'); await p.waitForTimeout(6600);
  let st = await state(), pl = await plays();
  const ids = pl.map((x) => x.id);
  check('lancement : la scripte dit cinq, quatre, trois, deux, un, top', ids.join(' ') === 'n5 n4 n3 n2 n1 top', ids.join(' '));
  const lateness = pl.map((x, i) => (x.at - st.show.epoch0) / 1000 - i);
  check('chaque chiffre tombe sur sa seconde (à 0,15 s près)', lateness.every((d) => d > -0.02 && d < 0.15), lateness.map((d) => d.toFixed(2)).join(' '));
  check('volume appliqué (80 %)', pl.every((x) => Math.abs(x.vol - 0.8) < 0.01));
  check('métronome de la scripte dans un worker (insensible au ralentissement des pages en arrière-plan)', await p.evaluate(() => document.documentElement.dataset.scripteClock) === 'worker');
  check('décompte affiché pendant le générique : fin du média', (await text('#cdLabel')).toUpperCase().includes('FIN DU MÉDIA'), await text('#cdLabel') + ' ' + await text('#cdTime'));
  check('temps restant affiché', /reste 04:2\d/.test(await text('#tcLeft')), await text('#tcLeft'));
  check('titre de l\'onglet', (await p.title()).startsWith('▶ 00:0'), await p.title());

  // ----- avant le reportage : phrase, puis décompte ; bandeau rouge sous 5 s -----
  await p.evaluate(() => { window.__plays = []; });
  await api('/api/show', { action: 'seek', t: 93.9 }); await p.waitForTimeout(7300);
  pl = await plays(); st = await state();
  check('« Reportage dans dix secondes » puis le décompte', pl.map((x) => x.id).slice(0, 3).join(' ') === 'rep_in10 n5 n4', pl.map((x) => x.id).join(' '));
  check('sous-titre de la scripte à l\'écran', /«.+»/.test(await text('#scripteSays')), await text('#scripteSays'));
  check('bandeau de décompte : reportage, rouge sous 5 s', (await text('#cdLabel')).toUpperCase().startsWith('REPORTAGE') && (await p.locator('#cd').getAttribute('class')).includes('now'), await p.locator('#cd').getAttribute('class'));
  check('séquence en cours : temps restant dans le conducteur', /reste 00:0\d/.test(await text('#cond .sec.cur .remain')), await text('#cond .sec.cur .remain'));
  await shot('2-avant-reportage');

  // ----- scripte coupée (touche S) : plus rien n'est dit -----
  await p.keyboard.press('s'); await p.waitForTimeout(400);
  check('touche S : scripte coupée dans les réglages', (await state()).config.scripte === false);
  await p.evaluate(() => { window.__plays = []; });
  await api('/api/show', { action: 'seek', t: 144 }); await p.waitForTimeout(3000);
  check('scripte coupée : aucune annonce', (await plays()).length === 0, JSON.stringify(await plays()));
  await p.keyboard.press('s'); await p.waitForTimeout(400);
  check('touche S : scripte remise', (await state()).config.scripte === true);

  // ----- pause / reprise à la barre d'espace, même après un clic sur une case -----
  await p.click('#ckIdent'); await p.keyboard.press('Space'); await p.waitForTimeout(400);
  st = await state();
  check('Espace met en pause sans recocher la case qui a le focus', st.show.status === 'paused' && st.overlay.ident === true, st.show.status + ' ident=' + st.overlay.ident);
  await p.click('#ckIdent');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400);
  const t1 = (await state()).show.t;
  await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(400);
  const t2 = (await state()).show.t;
  check('flèches : séquence suivante puis précédente', t1 > 155 && t1 < 157 && t2 > 103 && t2 < 105, `${t1.toFixed(1)} puis ${t2.toFixed(1)}`);

  // clavier français : la touche « 1 » du haut envoie « & » sans Maj ; c'est sa position qui compte
  await p.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '&', code: 'Digit1', bubbles: true })));
  check('touche 1 d\'un clavier français (« & ») : CAM 1 sélectionnée', await p.locator('.mon[data-cam="1"]').evaluate((e) => e.classList.contains('sel')));
  await p.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '3', code: 'Numpad3', bubbles: true })));
  check('pavé numérique : CAM 3 sélectionnée', await p.locator('.mon[data-cam="3"]').evaluate((e) => e.classList.contains('sel')));

  // ----- remise à zéro en cours d'émission : confirmation -----
  await p.keyboard.press('Space'); await p.waitForTimeout(400);
  await p.click('#btnStop'); await p.waitForTimeout(300);
  check('remise à zéro en lecture : une confirmation est demandée', await p.locator('#dlgConfirm').evaluate((d) => d.open));
  await p.click('#confirmNo'); await p.waitForTimeout(300);
  check('« Annuler » : l\'émission continue', (await state()).show.status === 'playing');
  await p.click('#btnStop'); await p.click('#confirmYes'); await p.waitForTimeout(400);
  check('« Remettre à zéro » : émission arrêtée', (await state()).show.status === 'idle');
  check('pas de « fin de l\'émission » sur une remise à zéro', !(await plays()).some((x) => x.id === 'show_end'));

  // ----- fin naturelle de l'émission -----
  await p.evaluate(() => { window.__plays = []; });
  await p.click('#btnPlay'); await api('/api/show', { action: 'seek', t: 271.5 }); await p.waitForTimeout(5200);
  pl = await plays();
  check('fin de l\'émission : « top » de fin du générique puis « Fin de l\'émission »', pl.map((x) => x.id).join(' ').endsWith('n1 top show_end'), pl.map((x) => x.id).join(' '));

  // ----- bouton Tester -----
  await p.evaluate(() => { window.__plays = []; }); await p.click('#btnScripteTest'); await p.waitForTimeout(300);
  check('bouton « Tester »', (await plays()).map((x) => x.id).join() === 'test');

  // ----- réglages : deux flux sur le même connecteur -----
  await p.click('#btnSettings'); await p.waitForTimeout(300); await shot('3-reglages');
  await p.selectOption('#sOutputs select[data-i="1"]', '1'); await p.click('#sSave'); await p.waitForTimeout(300);
  check('réglages refusés : message dans la fenêtre, qui reste ouverte', await p.locator('#dlgSettings').evaluate((d) => d.open) && (await text('#sError')).includes('même connecteur'), await text('#sError'));
  check('réglages refusés : rien n\'est enregistré', (await state()).config.outputs[1].device === 3);
  await p.keyboard.press('Escape');

  // ----- football -----
  await api('/api/show', { action: 'scenario', id: 'FOOT' }); await p.waitForTimeout(3500);
  await p.selectOption('#scenario', 'FOOT'); await p.waitForTimeout(300);
  check('après le choix d\'une émission, le clavier revient au déroulé', await p.evaluate(() => document.activeElement.id !== 'scenario'));
  check('football : 4e moniteur et lecteur média masqué', await p.locator('.mon[data-cam="4"]').isVisible() && !(await p.locator('#mediaPanel').isVisible()));
  check('football à l\'arrêt : décompte « Prêt — coup d\'envoi »', (await text('#cdLabel')).includes('coup d\'envoi'), await text('#cdLabel'));

  // ----- football : annonce du coup d'envoi et des ralentis -----
  const sc = await (await fetch(base + '/api/scenario?id=FOOT')).json(), m = sc.foot, r0 = m.replays[0];
  await p.evaluate(() => { window.__plays = []; });
  await p.click('#btnPlay'); await api('/api/show', { action: 'seek', t: m.pre - 10.5 }); await p.waitForTimeout(2500);
  check('football : « Le coup d\'envoi dans dix secondes »', (await plays()).map((x) => x.id).join() === 'ko_in10', JSON.stringify((await plays()).map((x) => x.id)));
  check('football : décompte du coup d\'envoi', (await text('#cdLabel')).toUpperCase().includes('COUP D\'ENVOI'), await text('#cdLabel') + ' ' + await text('#cdTime'));
  if (r0) {
    await p.evaluate(() => { window.__plays = []; });
    await api('/api/show', { action: 'seek', t: r0.start - 4.6 }); await p.waitForTimeout(2600);
    check('football : « Ralenti prêt sur la trois » 4 s avant', (await plays()).map((x) => x.id).join() === 'replay_ready', JSON.stringify((await plays()).map((x) => x.id)));
    check('football : bandeau « Ralenti prêt »', (await text('#cdLabel')).toUpperCase().includes('RALENTI PRÊT'), await text('#cdLabel'));
    await p.waitForTimeout(3200);
    check('football : bandeau rouge pendant le ralenti', (await p.locator('#cd').getAttribute('class')).includes('replay'), await text('#cdLabel'));
    await shot('4-football-ralenti');
    // case décochée : les ralentis ne sont plus annoncés
    await p.click('#ckScripteReplays'); await p.waitForTimeout(500);
    await p.evaluate(() => { window.__plays = []; });
    await api('/api/show', { action: 'seek', t: r0.start - 4.6 }); await p.waitForTimeout(2600);
    check('football : ralentis non annoncés si la case est décochée', (await plays()).length === 0, JSON.stringify((await plays()).map((x) => x.id)));
    await p.click('#ckScripteReplays');
  }
  // remise à zéro du football (nouveau tirage) puis changement d'émission aussitôt : l'écran doit suivre
  await api('/api/show', { action: 'stop' }); await api('/api/show', { action: 'scenario', id: 'ETOILES' }); await p.waitForTimeout(2500);
  check('retour au plateau juste après une remise à zéro du football', (await text('#btnPlay')).includes('émission') && await p.locator('#monMedia').isVisible() && (await text('#tcTotal')).includes('04:35'), await text('#btnPlay') + ' ' + await text('#tcTotal'));

  // ----- journal : rapport zip -----
  await p.click('#btnLog'); await p.waitForTimeout(400);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#btnReport')]);
  const file = await dl.path(), buf = require('fs').readFileSync(file);
  check('rapport : fichier zip téléchargé', /^RegieSim-rapport-\d{4}-\d\d-\d\d-\d{4}\.zip$/.test(dl.suggestedFilename()) && buf.slice(0, 2).toString() === 'PK', dl.suggestedFilename() + ` (${buf.length} octets)`);
  check('rapport : contient le journal et l\'état', buf.includes('journal.txt') && buf.includes('etat.json') && buf.includes('LISEZ-MOI.txt'));
  await p.waitForTimeout(300); await shot('5-journal');
  // (un message est « au premier plan » s'il est dans la couche supérieure du navigateur, ouverte après la fenêtre)
  const over = await p.evaluate(() => !!document.querySelector('#toasts .toast') && document.querySelector('#toasts').matches(':popover-open'));
  check('message « rapport enregistré » affiché par-dessus la fenêtre du Journal', over);
  await p.keyboard.press('Escape');
  await p.keyboard.press('?'); await p.waitForTimeout(300);
  check('touche ? : aide-mémoire', await p.locator('#dlgHelp').evaluate((d) => d.open)); await shot('6-aide');
  await p.keyboard.press('Escape');

  // ----- retour au menu depuis la régie, choix du football par le menu -----
  await p.click('#btnMenu'); await p.waitForTimeout(500);
  check('bouton « menu » : menu ouvert, « Reprendre la régie » proposé', await p.locator('#home').isVisible() && await p.locator('#homeResume').isVisible());
  await p.click('#homeNew'); await p.waitForTimeout(400);
  await p.click('#homeCards .card[data-id="FOOT"] .seg button:nth-child(1)'); await p.click('#homeCards .card[data-id="FOOT"] .pill-btn'); await p.waitForTimeout(1500);
  st = await state();
  check('menu : football choisi, durée 5 min appliquée', st.show.scenario === 'FOOT' && st.foot.minutes === 5, `${st.show.scenario} ${st.foot.minutes} min`);
  await api('/api/foot', { minutes: 8 }); await api('/api/show', { action: 'scenario', id: 'ETOILES' });

  check('aucune erreur dans la page', errors.length === 0, errors.slice(0, 3).join(' | '));
  await b.close();
  console.log(`\n${n - failed}/${n} vérifications réussies.`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
