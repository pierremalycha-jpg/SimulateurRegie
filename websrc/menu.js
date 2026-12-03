// Menu principal de RégieSim : écran d'accueil, choix de l'émission, guide « Comment ça marche », à propos.
// Il se pose par-dessus la régie (qui continue de tourner derrière : les sorties SDI ne sont jamais coupées
// par le menu). Les actions passent par les mêmes appels que la régie (/api/show, /api/foot) et réutilisent
// ses fenêtres (Réglages, Quitter) : rien de nouveau côté simulateur.

const FEED = { cam1: 'CAM 1', cam2: 'CAM 2', cam3: 'CAM 3', media: 'MÉDIA' };
const FEEDCOL = { cam1: '#ffd23f', cam2: '#3fd9c4', cam3: '#ff7ad1', media: '#58b7ff' };
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur
const MINUTES = [5, 8, 10, 15, 20];

// durée lisible : « 4 min 35 s »
const dur = (s) => { s = Math.round(s); const m = Math.floor(s / 60), r = s % 60; return m ? `${m} min${r ? ' ' + String(r).padStart(2, '0') + ' s' : ''}` : `${r} s`; };

// présentation d'une émission (le simulateur ne donne que l'identifiant, le titre, la durée et le genre)
function describe(sc, st) {
  const [head, ...rest] = sc.title.split(' — ');
  let sub = rest.join(' — ');
  if (sc.kind === 'foot') {
    sub = sub.replace(/\s*\(.*\)\s*$/, '');
    const mins = (st.foot && st.foot.minutes) || 8;
    return { kind: 'foot', badge: 'Football', img: 'menu/carte-foot.jpg', title: head, sub,
      chips: [`Match de ${mins} min`, '4 caméras', 'Ralentis', 'Imprévisible'],
      desc: 'Match fictif tiré au sort : personne ne connaît les actions à l\'avance. Quatre cadreurs automatiques, ralentis sur la CAM 3, score et chrono incrustés, deux commentateurs.' };
  }
  if (sc.id === 'ETOILES') {
    return { kind: 'plateau', badge: 'Plateau', img: 'menu/carte-plateau.jpg', title: head, sub,
      chips: [dur(sc.duration), '3 caméras + média', 'Conducteur écrit'],
      desc: 'Magazine en plateau : Claire reçoit Marc. Générique, reportage, publicité et générique de fin arrivent sur le MÉDIA. À vous de choisir le bon plan au bon moment, au fil du conducteur.' };
  }
  return { kind: 'plateau', badge: 'Plateau', img: 'menu/carte-plateau.jpg', title: head, sub,
    chips: [dur(sc.duration), '3 caméras + média'],
    desc: 'Émission de plateau ajoutée dans le dossier « medias » : trois caméras, des médias et un conducteur.' };
}

export function createMenu({ el, send, ask, getState, onToggle }) {
  const $ = (s) => document.querySelector(s);
  const home = $('#home');
  let view = 'main', entered = false, slide = 0, firstState = true, cardsKey = '', footPick = 0;
  const slides = [...document.querySelectorAll('#slides .slide')];

  const isOpen = () => home.classList.contains('open') && !home.classList.contains('closing');

  function show(v, focus = true) {
    view = v; home.dataset.view = v;
    if (v === 'guide') goSlide(slide, false);
    if (v === 'scenarios') drawCards(getState(), true);
    if (focus) requestAnimationFrame(() => {
      const target = v === 'main' ? firstMenuItem()
        : v === 'scenarios' ? (home.querySelector('.card.cur .pill-btn') || home.querySelector('.card .pill-btn'))
        : v === 'guide' ? $('#guideNext') : home.querySelector(`.hv[data-v="${v}"] .back`);
      if (target) target.focus({ preventScroll: true });
    });
  }
  function open(v = 'main') {
    home.classList.remove('closing'); home.classList.add('open');
    show(v); onToggle(true);
  }
  function close() {
    if (!isOpen()) return;
    entered = true; drawResume(getState());
    home.classList.add('closing'); onToggle(false);
    const done = () => { home.classList.remove('open', 'closing'); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) done(); else setTimeout(done, 300);
    if (document.activeElement && home.contains(document.activeElement)) document.activeElement.blur();
  }

  // ---------- menu principal ----------
  const menuItems = () => [...home.querySelectorAll('#homeMenu button')].filter((b) => !b.hidden);
  const firstMenuItem = () => menuItems()[0];
  function hint(b) { $('#homeHint').textContent = (b && b.dataset.hint) || ''; }
  for (const b of home.querySelectorAll('#homeMenu button')) {
    b.addEventListener('mouseenter', () => b.focus({ preventScroll: true })); // un seul élément éclairé, souris ou clavier
    b.addEventListener('focus', () => hint(b));
  }
  home.addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]'); if (!b) return;
    const go = b.dataset.go;
    if (go === 'resume') close();
    else if (go === 'settings') { if (getState()) $('#btnSettings').click(); }
    else if (go === 'quit') $('#btnQuit').click();
    else show(go);
  });
  function drawResume(st) {
    const r = $('#homeResume'), can = !!(st && st.show.scenario) && (entered || st.show.status !== 'idle');
    r.hidden = !can;
    if (can) {
      const sc = st.scenarios.find((x) => x.id === st.show.scenario);
      const name = sc ? sc.title.split(' — ')[0] : '';
      $('#homeResumeSub').textContent = st.show.status === 'playing' ? `${name} — émission en cours` : st.show.status === 'paused' ? `${name} — en pause` : name;
    }
  }

  // ---------- choix de l'émission ----------
  function drawCards(st, force) {
    const box = $('#homeCards'); if (!st) return;
    const key = JSON.stringify([st.scenarios, st.show.scenario, st.show.status, st.foot && st.foot.minutes, footPick]);
    if (!force && key === cardsKey) return;
    if (box.contains(document.activeElement) && !force) return; // ne pas reconstruire sous le pointeur clavier
    cardsKey = key; box.textContent = '';
    for (const sc of st.scenarios) {
      const d = describe(sc, st), cur = st.show.scenario === sc.id, live = cur && st.show.status !== 'idle';
      const img = el('div', { class: 'card-img' }, el('img', { src: d.img, alt: '' }), el('span', { class: 'badge', text: d.badge }),
        live ? el('span', { class: 'badge live', text: st.show.status === 'paused' ? 'En pause' : 'En cours' }) : null);
      const body = el('div', { class: 'card-body' },
        el('h3', { text: d.title }), d.sub ? el('p', { class: 'sub', text: d.sub }) : null,
        el('ul', { class: 'chips' }, ...d.chips.map((c) => el('li', { text: c }))),
        el('p', { class: 'desc', text: d.desc }));
      if (d.kind === 'foot') {
        const now = footPick || (st.foot && st.foot.minutes) || 8;
        const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Durée du match' },
          ...MINUTES.map((m) => el('button', { type: 'button', 'aria-pressed': String(m === now), text: `${m} min`, onclick: () => { footPick = m; drawCards(getState(), true); home.querySelector(`.seg button:nth-child(${MINUTES.indexOf(m) + 1})`).focus(); } })));
        body.append(el('div', { class: 'opt' }, el('span', { text: 'Durée du match' }), seg));
      }
      const cta = el('button', { type: 'button', class: 'pill-btn', 'data-id': sc.id, text: live ? 'Reprendre la régie' : 'Entrer en régie', onclick: () => enter(sc.id) });
      body.append(el('div', { class: 'go' }, cta, cur && !live ? el('small', { text: 'Émission déjà chargée' }) : null));
      box.append(el('article', { class: 'card' + (cur ? ' cur' : ''), 'data-id': sc.id }, img, body));
    }
  }
  async function enter(id) {
    const st = getState(); if (!st) return;
    const same = st.show.scenario === id;
    if (!same && st.show.status !== 'idle' && !(await ask('Une émission est en cours ou en pause. Changer d\'émission la remet à zéro.', 'Changer d\'émission'))) return;
    if (!same && !(await send('/api/show', { action: 'scenario', id }))) return;
    const sc = st.scenarios.find((x) => x.id === id);
    if (sc && sc.kind === 'foot' && footPick && st.foot && footPick !== st.foot.minutes) {
      // même match en cours : changer la durée en tire un nouveau (même règle que dans la régie)
      if (same && st.show.status !== 'idle' && !(await ask('Changer la durée tire un nouveau match : celui en cours s\'arrête.', 'Changer la durée'))) { footPick = 0; return; }
      await send('/api/foot', { minutes: footPick });
    }
    footPick = 0; close();
  }

  // ---------- guide ----------
  const dots = $('#guideDots');
  slides.forEach((s, i) => dots.append(el('button', { type: 'button', role: 'tab', 'aria-label': `Étape ${i + 1} : ${s.dataset.title}`, onclick: () => goSlide(i) })));
  function goSlide(i, focus = true) {
    slide = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach((s, k) => { s.classList.toggle('cur', k === slide); s.classList.toggle('past', k < slide); s.setAttribute('aria-hidden', String(k !== slide)); });
    [...dots.children].forEach((d, k) => d.setAttribute('aria-selected', String(k === slide)));
    $('#guideTitle').textContent = slides[slide].dataset.title;
    $('#guideStep').textContent = `${slide + 1} / ${slides.length}`;
    $('#guidePrev').disabled = slide === 0;
    const last = slide === slides.length - 1;
    $('#guideNext').textContent = last ? 'Choisir une émission' : 'Suivant';
    if (focus && document.activeElement === document.body) $('#guideNext').focus({ preventScroll: true });
  }
  $('#guidePrev').addEventListener('click', () => goSlide(slide - 1));
  $('#guideNext').addEventListener('click', () => { if (slide === slides.length - 1) show('scenarios'); else goSlide(slide + 1); });
  function drawSdi(st) {
    const box = $('#guideSdi'); if (!st || !st.config) return;
    const k = JSON.stringify(st.config.outputs); if (box.dataset.k === k) return; box.dataset.k = k; box.textContent = '';
    const outs = [...st.config.outputs].sort((a, b) => (SDI[a.device] || 9 + a.device) - (SDI[b.device] || 9 + b.device));
    for (const o of outs) {
      const n = SDI[o.device];
      box.append(el('li', { class: o.device > 0 ? '' : 'off' }, el('span', { class: 'bnc' }),
        el('span', { class: 'n', text: o.device > 0 ? (n ? `SDI ${n}` : `DeckLink ${o.device}`) : '—' }),
        el('span', { class: 'f', style: `color:${FEEDCOL[o.feed] || '#fff'}`, text: FEED[o.feed] || o.feed }),
        el('span', { class: 'd', text: o.device > 0 ? `DeckLink ${o.device}` : 'désactivée' })));
    }
  }

  // ---------- clavier ----------
  document.addEventListener('keydown', (e) => {
    if (!isOpen() || e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (view !== 'main') show('main'); else if (!$('#homeResume').hidden) close();
      return;
    }
    const keys = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 };
    if (!(e.key in keys)) return;
    const d = keys[e.key], vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (view === 'main' && vertical) {
      e.preventDefault(); const it = menuItems(); let i = it.indexOf(document.activeElement);
      i = i < 0 ? (d > 0 ? 0 : it.length - 1) : (i + d + it.length) % it.length;
      it[i].focus();
    } else if (view === 'guide' && !vertical) { e.preventDefault(); goSlide(slide + d); }
    else if (view === 'scenarios') {
      if (e.target.closest && e.target.closest('.seg') && !vertical) { // flèches dans le choix de durée : durée voisine
        e.preventDefault(); const st = getState(), cur = footPick || (st && st.foot && st.foot.minutes) || 8;
        const j = Math.max(0, Math.min(MINUTES.length - 1, MINUTES.indexOf(cur) + d)); footPick = MINUTES[j];
        drawCards(st, true); home.querySelector(`.seg button:nth-child(${j + 1})`).focus(); return;
      }
      e.preventDefault(); const it = [...home.querySelectorAll('#homeCards .card .pill-btn')], i = it.indexOf(document.activeElement);
      if (it.length) it[(Math.max(0, i) + d + it.length) % it.length].focus();
    }
  });

  // ---------- état du simulateur ----------
  function update(st) {
    if (firstState) {
      firstState = false;
      // page rechargée pendant une émission (reconnexion) : on reste sur la régie
      if (st.show.status !== 'idle') { entered = true; home.classList.remove('open', 'closing'); onToggle(false); }
    }
    drawResume(st); drawSdi(st);
    $('#aboutVersion').textContent = st.version || '';
    if (isOpen() && view === 'scenarios') drawCards(st, false);
    const c = st.caspar, okOuts = (c.outputs || []).filter((o) => o.ok).length;
    const label = { ready: 'CasparCG prêt', starting: 'CasparCG démarre…', absent: 'Mode démonstration (sans SDI)', stopped: 'CasparCG arrêté', error: 'CasparCG en erreur' }[c.state] || c.state;
    const allOk = c.outputs && c.outputs.length === 4 && c.outputs.every((o) => o.ok || o.device <= 0);
    const hs = $('#homeStatus');
    hs.className = 'hstatus ' + (c.state === 'ready' && allOk ? 'ok' : c.state === 'ready' || c.state === 'starting' || c.state === 'absent' ? 'wait' : 'bad');
    hs.lastChild.textContent = `${label} · RégieSim ${st.version}`; hs.title = c.message || '';
    const outs = $('#homeOuts'), k = JSON.stringify(c.outputs || []);
    if (outs.dataset.k !== k) {
      outs.dataset.k = k; outs.textContent = '';
      if (c.state === 'ready' || c.state === 'starting') for (const o of c.outputs || []) outs.append(el('span', { class: o.ok ? 'ok' : o.device > 0 && o.msg !== 'en attente' ? 'bad' : '', text: `${FEED[o.feed] || o.feed} → ${SDI[o.device] ? 'SDI ' + SDI[o.device] : '—'}`, title: o.msg || '' }));
      outs.title = okOuts ? `${okOuts} sortie(s) sur 4 en service` : '';
    }
  }
  function offline() {
    const hs = $('#homeStatus'); hs.className = 'hstatus bad'; hs.lastChild.textContent = 'Simulateur déconnecté : relancer RegieSim.exe';
  }

  goSlide(0, false); hint(null);
  if (/[?&]regie\b/.test(location.search)) { entered = true; home.classList.remove('open'); }
  else { onToggle(true); requestAnimationFrame(() => { const f = firstMenuItem(); if (f && isOpen()) f.focus({ preventScroll: true }); }); }
  return { open, close, isOpen, update, offline };
}
