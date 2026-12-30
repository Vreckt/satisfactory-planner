import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-ignore module JavaScript, sans types
import { safe, serve } from '../desktop/pont.mjs';

const b64 = (first: number) => { const b = Buffer.alloc(80); b.writeInt32LE(first); return b.toString('base64'); };
const good = { session: 'Partie é', name: 'Vis 1', sbp: b64(2), cfg: b64(6) };

test('pont : écrit dans la partie choisie, jamais ailleurs ni par-dessus sans accord', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sfp-')), folder = join(root, 'blueprints');
  await mkdir(join(folder, 'Partie é'), { recursive: true });
  await writeFile(join(folder, 'Partie é', 'Ancien.sbp'), 'x');
  const s = await serve(folder), at = `http://127.0.0.1:${s.port}`;
  t.after(async () => { s.server.closeAllConnections(); s.server.close(); await rm(root, { recursive: true, force: true }); });
  const call = async (path: string, body?: unknown, origin = 'null', token = s.token) => {
    const r = await fetch(`${at}${path}?jeton=${token}`, { method: body ? 'POST' : 'GET', headers: { origin }, body: body ? JSON.stringify(body) : undefined });
    return { code: r.status, body: await r.json(), cors: r.headers.get('access-control-allow-origin') };
  };

  const list = await call('/parties');
  assert.deepEqual([list.code, list.cors, list.body.sessions.map((k: { name: string; plans: string[] }) => [k.name, k.plans])], [200, 'null', [['Partie é', ['Ancien']]]]);
  assert.equal((await call('/parties', undefined, 'null', 'faux')).code, 403);
  assert.equal((await call('/parties', undefined, 'https://exemple.fr')).code, 403);
  // Un nom de domaine détourné vers cet ordinateur est refusé.
  assert.equal(await new Promise((ok) => request({ port: s.port, host: '127.0.0.1', path: `/parties?jeton=${s.token}`, headers: { host: 'pirate.test', origin: 'null' } }, (r) => { r.resume(); ok(r.statusCode); }).end()), 403);

  for (const bad of [{ name: '../x' }, { name: 'a\\b' }, { name: 'con' }, { name: '' }, { name: 'x.' }, { session: '..' }, { session: 'Autre' }, { sbp: 'AAAA' }, { cfg: b64(2) }])
    assert.equal((await call('/blueprint', { ...good, ...bad })).code, 400, JSON.stringify(bad));
  assert.equal((await call('/blueprint', { ...good, name: 'ancien' })).code, 409);
  assert.equal(await readFile(join(folder, 'Partie é', 'Ancien.sbp'), 'utf8'), 'x');

  assert.equal((await call('/blueprint', good)).code, 200);
  assert.equal((await call('/blueprint', good)).code, 409);
  assert.equal((await call('/blueprint', { ...good, replace: true })).code, 200);
  assert.deepEqual((await readdir(join(folder, 'Partie é'))).sort(), ['Ancien.sbp', 'Vis 1.sbp', 'Vis 1.sbpcfg']);
  assert.deepEqual(await readdir(root), ['blueprints']);
});

test('pont : s\'arrête quand la dernière fenêtre est fermée', async (t) => {
  let stopped = 0;
  const s = await serve(join(tmpdir(), 'sfp-absent'), { idle: () => stopped++, wait: 150 }), stop = new AbortController();
  t.after(() => { s.server.closeAllConnections(); s.server.close(); });
  await fetch(`http://127.0.0.1:${s.port}/vie?jeton=${s.token}`, { headers: { origin: 'null' }, signal: stop.signal });
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  await wait(400); assert.equal(stopped, 0);
  stop.abort(); await wait(400); assert.equal(stopped, 1);
});

test('noms acceptés', () => {
  assert.ok(safe('Acier étage 1') && safe('.. .. x'));
  assert.ok(!safe('..') && !safe('a/b') && !safe('nul.sbp') && !safe('x'.repeat(61)));
});
