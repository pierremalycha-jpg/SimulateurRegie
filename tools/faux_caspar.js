// Faux CasparCG pour les essais sans Windows ni carte SDI : il répond aux commandes AMCP du simulateur et joue
// les pages caméra ([HTML]) dans Chromium, en rendu logiciel (sans carte graphique : le pire cas).
// Il se lance comme le vrai : « casparcg regiesim.config », depuis le dossier où le simulateur écrit sa
// configuration. tools/test_repli.js prépare un dossier d'essai complet et s'en sert.
const net = require('net'), fs = require('fs');
const { chromium } = require('playwright');
const conf = fs.existsSync(process.argv[2] || '') ? fs.readFileSync(process.argv[2], 'utf8') : '';
const port = +((/<tcp>\s*<port>(\d+)<\/port>/.exec(conf) || [])[1] || 5250);
const t0 = Date.now(), pages = {};
let browser = null;
const ready = chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] }).then((b) => { browser = b; });

async function play(key, url) {
  await ready;
  if (pages[key]) await pages[key].close().catch(() => {});
  const p = pages[key] = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  p.goto(url).catch(() => {});
}
async function stop(key) { if (pages[key]) { await pages[key].close().catch(() => {}); delete pages[key]; } }

function answer(cmd) {
  const verb = cmd.split(/\s+/)[0].toUpperCase();
  let m;
  if (verb === 'KILL') { setTimeout(quit, 50); return '202 KILL OK'; } // le simulateur demande l'arrêt
  if (verb === 'VERSION') return '201 VERSION OK\r\n2.5.1 faux CasparCG (essais)';
  if (verb === 'INFO') { // un canal avec sa sortie DeckLink et le son muet de la couche 5, qui avance en temps réel
    const t = ((Date.now() - t0) / 1000 % 20).toFixed(3);
    return `201 INFO OK\r\n<channel><output><consumers><consumer><type>decklink</type></consumer></consumers></output><stage><layer><layer_5><foreground><file><time>${t}</time></file></foreground></layer_5></layer></stage></channel>`;
  }
  if ((m = /^PLAY\s+(\d+-\d+)\s+\[HTML\]\s+"([^"]+)"/i.exec(cmd))) play(m[1], m[2]);
  else if ((m = /^(?:STOP|CLEAR)\s+(\d+-\d+)/i.exec(cmd))) stop(m[1]);
  return `202 ${verb} OK`;
}

net.createServer((sock) => {
  let buf = '';
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      const m = /^REQ (\S+) (.*)$/.exec(line);
      if (m) sock.write(`RES ${m[1]} ${answer(m[2])}\r\n`); else if (line.trim()) sock.write(answer(line) + '\r\n');
    }
  });
  sock.on('error', () => {});
}).listen(port, '127.0.0.1');
async function quit() { if (browser) await browser.close().catch(() => {}); process.exit(0); }
process.on('SIGTERM', quit); process.on('SIGINT', quit);
// le simulateur a disparu sans prévenir (essai interrompu) : on ne reste pas à tourner pour rien
const parent = process.ppid; setInterval(() => { if (process.ppid !== parent) quit(); }, 2000);
