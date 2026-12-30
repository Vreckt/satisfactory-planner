/* Ouvre le planificateur dans Edge, et enregistre ses blueprints dans le dossier du jeu.
   Une page web n'a pas le droit d'écrire dans AppData : ce petit serveur le fait pour elle.
   Il n'écoute que sur cet ordinateur, exige un jeton tiré au hasard, et n'écrit que des blueprints, dans le dossier d'une partie existante.

   node pont.mjs ouvrir <Edge>   lance le serveur en tâche de fond et rend la main (raccourci)
   node pont.mjs servir <Edge>   le serveur, puis la fenêtre d'Edge ; s'arrête une fois la fenêtre fermée
   node pont.mjs                 le serveur seul, pour les essais (SFP_BLUEPRINTS : autre dossier) */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), LOCAL = process.env.LOCALAPPDATA ?? '';
export const FOLDER = join(LOCAL, 'FactoryGame', 'Saved', 'SaveGames', 'blueprints');
/** Pages acceptées : le fichier local (origine « null ») et le serveur de développement. */
const ORIGINS = new Set(['null', 'http://localhost:5173']);
const LIMIT = 40 << 20;

const names = async (dir) => (await readdir(dir)).filter((f) => /\.sbp$/i.test(f)).map((f) => f.slice(0, -4));
async function sessions(folder) {
  const list = await readdir(folder, { withFileTypes: true }).catch(() => []), out = [];
  for (const d of list) if (d.isDirectory()) {
    const dir = join(folder, d.name), files = await readdir(dir).catch(() => []);
    const dates = await Promise.all([dir, ...files.map((f) => join(dir, f))].map((f) => stat(f).then((s) => s.mtimeMs, () => 0)));
    out.push({ name: d.name, date: Math.max(...dates), plans: await names(dir).catch(() => []) });
  }
  return out.sort((a, b) => b.date - a.date);
}
/** Nom de fichier simple : ni chemin, ni caractère ou nom réservé par Windows. */
export const safe = (n) => typeof n === 'string' && n.length > 0 && n.length <= 60 && n === n.trim() && !/[<>:"/\\|?*\x00-\x1f]|\.$/.test(n) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n);

class Refused extends Error { constructor(code, text) { super(text); this.code = code; } }
async function save(folder, { session, name, replace, sbp, cfg }) {
  if (!safe(name)) throw new Refused(400, 'Nom de blueprint refusé.');
  if (!(await sessions(folder)).some((s) => s.name === session)) throw new Refused(400, 'Partie introuvable.');
  const [plan, config] = [sbp, cfg].map((b) => Buffer.from(String(b ?? ''), 'base64'));
  if (plan.length < 64 || plan.readInt32LE(0) !== 2 || config.length < 16 || config.readInt32LE(0) !== 6) throw new Refused(400, 'Contenu de blueprint refusé.');
  const dir = join(folder, session), exists = (await names(dir)).some((n) => n.toLowerCase() === name.toLowerCase());
  if (exists && replace !== true) throw new Refused(409, 'Un blueprint porte déjà ce nom.');
  // Fichiers complets d'abord, mis en place ensuite : un arrêt en cours de route n'abîme pas l'ancien.
  const files = [[`${name}.sbpcfg`, config], [`${name}.sbp`, plan]].map(([f, data]) => ({ to: join(dir, f), tmp: join(dir, `${f}.${process.pid}.tmp`), data }));
  try {
    for (const f of files) await writeFile(f.tmp, f.data);
    for (const f of files) await rename(f.tmp, f.to);
  } finally { for (const f of files) await rm(f.tmp, { force: true }); }
  return { file: files[1].to };
}

/** Démarre le serveur. `idle` : appelé quand plus aucune fenêtre n'est reliée depuis `wait` ms. */
export async function serve(folder, { idle, wait = 60000 } = {}) {
  const token = randomBytes(24).toString('hex'), windows = new Set();
  let timer, port = 0;
  const rest = () => { clearTimeout(timer); if (idle && !windows.size) timer = setTimeout(idle, wait); };
  const allowed = (given) => { const a = Buffer.from(given ?? ''), b = Buffer.from(token); return a.length === b.length && timingSafeEqual(a, b); };
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin, url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (ORIGINS.has(origin)) for (const [k, v] of [['origin', origin], ['headers', 'content-type'], ['methods', 'GET, POST'], ['private-network', 'true']]) res.setHeader(`access-control-allow-${k}`, v);
    try {
      if (req.headers.host !== `127.0.0.1:${port}` || !ORIGINS.has(origin)) throw new Refused(403, 'Accès refusé.');
      if (req.method === 'OPTIONS') { res.writeHead(204); return void res.end(); }
      if (!allowed(url.searchParams.get('jeton'))) throw new Refused(403, 'Accès refusé.');
      const route = `${req.method} ${url.pathname}`;
      if (route === 'GET /vie') {
        // Connexion gardée ouverte par la page : sa fermeture dit que la fenêtre n'est plus là.
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write(': relié\n\n');
        windows.add(res); clearTimeout(timer); res.on('close', () => { windows.delete(res); rest(); });
      } else if (route === 'GET /parties') send(200, { folder, sessions: await sessions(folder) });
      else if (route === 'POST /blueprint') {
        const parts = []; let size = 0;
        for await (const c of req) { size += c.length; if (size > LIMIT) throw new Refused(413, 'Blueprint trop volumineux.'); parts.push(c); }
        let body; try { body = JSON.parse(Buffer.concat(parts).toString()); } catch { throw new Refused(400, 'Demande illisible.'); }
        send(200, await save(folder, body ?? {}));
      } else throw new Refused(404, 'Adresse inconnue.');
    } catch (e) { if (res.headersSent) res.end(); else send(e.code >= 400 ? e.code : 500, { error: e instanceof Refused ? e.message : `Écriture impossible : ${e.message}` }); }
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  port = server.address().port; rest();
  return { server, port, token, hash: `#pont=${port}.${token}` };
}

function openEdge(edge, hash) {
  const page = pathToFileURL(join(HERE, '..', 'dist', 'index.html')).href;
  const p = spawn(edge, [`--app=${page}${hash}`, `--user-data-dir=${join(LOCAL, 'PlanificateurSatisfactory', 'profil')}`, '--window-size=1440,900',
    '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--disable-background-mode'], { detached: true, stdio: 'ignore' });
  p.on('error', () => process.exit(1)); p.unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, edge] = process.argv.slice(2);
  if (mode === 'ouvrir') spawn(process.execPath, [fileURLToPath(import.meta.url), 'servir', edge], { detached: true, windowsHide: true, stdio: 'ignore', cwd: HERE }).unref();
  else if (mode === 'servir') {
    // Sans serveur, l'outil s'ouvre quand même : seul l'enregistrement direct manque.
    const s = await serve(FOLDER, { idle: () => process.exit(0) }).catch(() => null);
    openEdge(edge, s?.hash ?? '');
  } else {
    const folder = process.env.SFP_BLUEPRINTS || FOLDER, s = await serve(folder);
    console.log(`${folder}\n${s.hash}`);
  }
}
