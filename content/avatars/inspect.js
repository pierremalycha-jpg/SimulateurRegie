// node content/avatars/inspect.js <fichier.fbx> : affiche la structure d'un avatar Rocketbox.
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const file = path.resolve(process.argv[2]), here = __dirname, out = path.join(require('os').tmpdir(), 'rb_inspect.js');
execFileSync('npx', ['esbuild', path.join(here, 'inspect_page.js'), '--bundle', '--format=iife', '--outfile=' + out, '--log-level=warning'], { cwd: path.join(here, '..', '..'), stdio: 'inherit' });
const srv = http.createServer((q, r) => { if (q.url === '/a.fbx') return fs.createReadStream(file).pipe(r); if (q.url === '/p.js') return fs.createReadStream(out).pipe(r); r.setHeader('Content-Type', 'text/html'); r.end('<script src="/p.js"></script>'); });
srv.listen(0, '127.0.0.1', async () => {
  const b = await chromium.launch(), p = await b.newPage(); p.on('pageerror', (e) => console.log('ERREUR', e.message));
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  const r = await p.evaluate(() => window.inspect('/a.fbx'));
  console.log(JSON.stringify(r, null, 1)); await b.close(); srv.close();
});
