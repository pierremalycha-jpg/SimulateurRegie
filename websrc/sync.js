// Synchronisation avec le serveur du simulateur (événements SSE) et calcul du temps d'émission.
let offset = 0; // horloge serveur - horloge locale (ms)
let offsetSet = false;
const sameMachine = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);

export function connect(onState, onStatus) {
  let es;
  const open = () => {
    es = new EventSource('/api/events');
    es.onmessage = (ev) => {
      const s = JSON.parse(ev.data);
      // Sur le PC du simulateur, les deux horloges sont la même : pas de correction (et donc pas de
      // saut d'animation). À distance, chaque mesure vaut « écart réel - délai réseau » : on garde la
      // plus grande, c'est la plus proche de l'écart réel.
      if (s.serverNow && !sameMachine) { const d = s.serverNow - Date.now(); offset = offsetSet ? Math.max(offset, d) : d; offsetSet = true; }
      onState(s);
    };
    es.onopen = () => onStatus && onStatus(true);
    es.onerror = () => { onStatus && onStatus(false); es.close(); setTimeout(open, 1000); };
  };
  open();
}

export function serverNow() { return Date.now() + offset; }

// Horloge d'image : heure du serveur à l'instant de l'image en cours de calcul, avançant par pas d'une trame
// (20 ms). On part de l'horodatage de requestAnimationFrame (régulier), et non de l'heure à laquelle
// le script s'exécute (irrégulière) : le mouvement reste fluide même si le navigateur prend du retard.
let clk = null, bias = 0;
export function frameClock(ts, period = 20) {
  const real = Date.now() - (performance.now() - ts) + offset; // heure réelle de cette image
  // Départ (et recalage après un gros écart) sur une grille commune aux 3 caméras. On mémorise l'écart
  // entre cette grille et la phase propre de la page : les images suivantes tombent alors en plein milieu
  // d'un pas (marge d'une demi-trame de chaque côté), au lieu de risquer d'osciller entre deux pas.
  if (clk === null || Math.abs(real + bias - clk) > 3 * period) { clk = Math.round(real / period) * period; bias = clk - real; return clk; }
  // on avance d'un nombre entier de pas : un par image tant que le navigateur tient la cadence, 2 ou plus
  // s'il a manqué des images, aucun s'il est appelé plus vite que la cadence vidéo (écran à 60 Hz)
  // Seuils larges (0,25 et 1,75 pas) plutôt qu'un arrondi : si l'horloge du navigateur dérive lentement
  // par rapport à la grille, il y a une seule correction nette de temps en temps, jamais d'oscillation.
  const n = (real + bias - clk) / period;
  clk += (n < 0.25 ? 0 : n > 1.75 ? Math.round(n) : 1) * period;
  return clk;
}

// Renvoie { t, live } : t = position dans l'émission (s), live = l'émission est en cours (lecture)
export function showTime(state, nowMs) {
  const sh = state.show;
  if (!sh) return { t: 0, live: false };
  if (sh.status === 'playing') return { t: ((nowMs || serverNow()) - sh.epoch0) / 1000, live: true };
  return { t: sh.t || 0, live: false };
}

export async function post(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(await r.text());
  return r.json().catch(() => ({}));
}
