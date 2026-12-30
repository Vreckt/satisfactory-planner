import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import * as M from '../src/model.ts';
import { BUILDINGS } from '../src/catalog.ts';
import { BUILDS } from '../src/blueprint.data.ts';
import { DESIGNERS, fileName, frameBox, makeBlueprint, packBlueprint, zoneOf, type Designer } from '../src/blueprint.ts';
import { recipesFor } from '../src/recipes.ts';
import { apply, line, plant } from './workshop-tools.ts';

/* Lecture écrite à part de l'export, d'après de vrais blueprints du jeu. */
class Reader {
  at = 0; b: Buffer;
  constructor(b: Uint8Array) { this.b = Buffer.from(b); }
  i32() { this.at += 4; return this.b.readInt32LE(this.at - 4); }
  u8() { return this.b[this.at++]; }
  f32() { this.at += 4; return this.b.readFloatLE(this.at - 4); }
  f64() { this.at += 8; return this.b.readDoubleLE(this.at - 8); }
  long() { this.at += 8; return Number(this.b.readBigInt64LE(this.at - 8)); }
  str(): string {
    const n = this.i32(), len = n < 0 ? -2 * n : n, s = this.b.subarray(this.at, this.at + len);
    assert.ok(this.at + len <= this.b.length, 'chaîne hors du fichier');
    this.at += len;
    return n < 0 ? s.toString('utf16le').slice(0, -1) : s.toString('latin1').slice(0, -1);
  }
  ref() { this.str(); return this.str().replace('Persistent_Level:PersistentLevel.', ''); }
  tag(): string { const n = this.str(), k = this.i32(); return k ? `${n}<${Array.from({ length: k }, () => this.tag()).join()}>` : n; }
  props() {
    const out: { name: string; type: string; index: number; r: Reader }[] = [];
    for (;;) {
      const name = this.str();
      if (name === 'None') return out;
      const type = this.tag(), size = this.i32(), flags = this.u8(), index = flags & 1 ? this.i32() : 0;
      out.push({ name, type, index, r: new Reader(this.b.subarray(this.at, this.at + size)) });
      this.at += size; assert.ok(this.at <= this.b.length, `${name} dépasse du bloc`);
    }
  }
}
type V = [number, number, number];
interface Thing { cls: string; name: string; parent?: string; turn: number[]; pos: V; kids: string[]; props: ReturnType<Reader['props']>; r: Reader }

function read(file: Uint8Array) {
  const r = new Reader(file), version = [r.i32(), r.i32(), r.i32()], dims = [r.i32(), r.i32(), r.i32()];
  const cost = Array.from({ length: r.i32() }, () => [r.ref(), r.i32()] as const), recipes = Array.from({ length: r.i32() }, () => r.ref());
  const magic = r.b.indexOf(Buffer.from('c1832a9e22222222', 'hex')), parts: Buffer[] = [];
  for (r.at = magic; r.at < r.b.length;) {
    assert.equal(r.b.toString('hex', r.at, r.at + 8), 'c1832a9e22222222'); r.at += 8;
    assert.equal(r.long(), 131072); assert.equal(r.u8(), 3);
    const [z, n, z2, n2] = [r.long(), r.long(), r.long(), r.long()];
    assert.deepEqual([z, n], [z2, n2]);
    const part = inflateSync(r.b.subarray(r.at, r.at + z)); assert.equal(part.length, n);
    parts.push(part); r.at += z;
  }
  const b = new Reader(Buffer.concat(parts)); assert.equal(b.i32(), b.b.length - 4);
  const size = b.i32(), start = b.at, things: Thing[] = Array.from({ length: b.i32() }, () => {
    const actor = b.i32(), cls = b.str(), name = b.ref(); b.i32();
    if (!actor) return { cls, name, parent: b.str().split('PersistentLevel.')[1], turn: [], pos: [0, 0, 0] as V, kids: [], props: [], r: b };
    b.i32();
    const turn = [b.f32(), b.f32(), b.f32(), b.f32()], pos: V = [b.f32(), b.f32(), b.f32()];
    assert.deepEqual([b.f32(), b.f32(), b.f32(), b.i32()], [1, 1, 1, 0]);
    return { cls, name, turn, pos, kids: [], props: [], r: b };
  });
  assert.equal(b.at, start + size, 'taille des en-têtes');
  assert.equal(b.i32(), b.b.length - b.at, 'taille des données'); assert.equal(b.i32(), things.length);
  for (const t of things) {
    const n = b.i32(), d = new Reader(b.b.subarray(b.at, b.at + n)); b.at += n;
    if (!t.parent) { d.ref(); t.kids = Array.from({ length: d.i32() }, () => d.ref()); }
    assert.equal(d.u8(), 0); t.props = d.props(); t.r = d;
  }
  assert.equal(b.at, b.b.length, 'octets en trop');
  return { version, dims, cost, recipes, things, byName: new Map(things.map((t) => [t.name, t])) };
}
type File = ReturnType<typeof read>;
const prop = (t: Thing, name: string) => t.props.find((p) => p.name === name);
/** Rotation d'un vecteur par un quaternion. */
function spin([x, y, z, w]: number[], [a, b, c]: V): V {
  const [tx, ty, tz] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
  return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx];
}
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
/** Position d'un connecteur dans le jeu, en centimètres. */
function socket(f: File, name: string): V {
  const a = f.byName.get(name.split('.')[0])!, n = name.split('.')[1], spline = prop(a, 'mSplineData'), top = prop(a, 'mTopTransform');
  if (spline) {
    const pts = Array.from({ length: spline.r.i32() }, () => { const p = spline.r.props().find((k) => k.name === 'Location')!.r; return [p.f64(), p.f64(), p.f64()] as V; });
    spline.r.at = 0;
    return add(a.pos, n.endsWith('0') ? pts[0] : pts[pts.length - 1]);
  }
  if (top) {
    if (n.endsWith('0')) return a.pos;
    const p = top.r.props().find((k) => k.name === 'Translation')!.r; top.r.at = 0;
    return add(a.pos, [p.f64(), p.f64(), p.f64()]);
  }
  if (a.cls.includes('PipelinePump')) return a.pos; // comme dans les sauvegardes du jeu : les tuyaux se rejoignent au centre
  const b = [...BUILDS.values()].find((k) => k.c === a.cls && k.p)!, q = b.p!.find((k) => k[0] === n)!;
  return add(a.pos, spin(a.turn, [q[1], q[2], q[3]]));
}

/** Exporte, relit et vérifie tout ce qui doit être vrai de n'importe quel blueprint. */
async function check(plan: M.Plan, mk: Designer, x: number, y: number, z: number) {
  const { paths } = M.analyse(plan), zone = zoneOf(plan, paths, frameBox(mk, x, y, z)), before = JSON.stringify(plan);
  const made = makeBlueprint(plan, paths, zone, mk, 'Essai é'), f = read(await packBlueprint(made)), n = DESIGNERS[mk].n;
  assert.equal(JSON.stringify(plan), before, 'plan modifié');
  assert.deepEqual([f.version[0], ...f.dims], [2, n, n, n]);
  assert.equal(f.byName.size, f.things.length, 'nom en double');
  assert.ok(f.cost.every(([p, q]) => p.startsWith('/Game/') && Number.isInteger(q) && q > 0));
  const half = n * 400 + 5; let joined = 0;
  for (const t of f.things) {
    if (!t.parent) {
      assert.ok(t.pos.every(Number.isFinite) && Math.abs(t.pos[0]) <= half && Math.abs(t.pos[1]) <= half && t.pos[2] >= -5 && t.pos[2] <= 2 * half, `${t.name} hors du concepteur`);
      assert.ok(Math.abs(Math.hypot(...t.turn) - 1) < 1e-5);
      assert.ok(t.kids.every((k) => f.byName.get(k)?.parent === t.name), `${t.name} : composant absent`);
      assert.ok(f.recipes.includes(prop(t, 'mBuiltWithRecipe')!.r.ref()));
    }
    const links = t.props.filter((p) => p.name === 'mConnectedComponent').map((p) => p.r.ref());
    assert.ok(links.length <= 1, `${t.name} raccordé deux fois`);
    if (!links.length) continue;
    const other = f.byName.get(links[0]), back = other?.props.find((p) => p.name === 'mConnectedComponent');
    if (back) back.r.at = 0;
    assert.equal(back?.r.ref(), t.name, `${t.name} : raccordement à sens unique`); back!.r.at = 0;
    const [p, q] = [socket(f, t.name), socket(f, links[0])], gap = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    assert.ok(gap < 1, `${t.name} et ${links[0]} : ${gap.toFixed(1)} cm d'écart`);
    joined++;
  }
  return { zone, f, joined };
}
const build = () => {
  const p = M.emptyPlan();
  const put = (id: string, t: string, x: number, y: number, z: number, r = 0, more: Partial<M.Item> = {}) => { p.items[id] = { id, t, x, y, z, r, ...more }; };
  const tie = (id: string, t: string, a: string, pa: number, b: string, pb: number) => { p.lines[id] = { id, t, a: { b: a, port: pa }, b: { b, port: pb }, pts: [] }; };
  return { p, put, tie };
};

test('cadre : ce qui est dedans, ce qui dépasse, ce qui est ignoré', () => {
  const { p, put, tie } = build();
  put('a', 'container', 8, 0, 8); put('b', 'container', 8, 0, 24); put('c', 'container', 32, 0, 8);
  put('sol', 'foundation4', 4, 0, 4); put('haut', 'smelter', 16, 40, 16); put('hub', 'hub', 20, 0, 90);
  tie('l', 'belt1', 'a', 1, 'b', 0);
  const { paths } = M.analyse(p), z = zoneOf(p, paths, frameBox('mk1', 0, 0, 0));
  assert.deepEqual([z.items.map((i) => i.id), z.lines.map((l) => l.id), z.cut, z.refused.size], [['a', 'b'], ['l'], ['c'], 0]);
  assert.deepEqual(zoneOf(p, paths, frameBox('mk2', 0, 0, 0)).cut, []);
  assert.deepEqual([...zoneOf(p, paths, frameBox('mk2', 0, 0, 70)).refused.values()], [1]);
  // Ce que l'affichage masque n'est pas pris.
  assert.deepEqual(zoneOf(p, paths, frameBox('mk1', 0, 0, 0), (id) => id !== 'b').items.map((i) => i.id), ['a']);
});

test('chaque bâtiment, dans les quatre sens', async () => {
  for (const id of BUILDS.keys()) {
    if (!BUILDINGS.has(id)) continue;
    for (let r = 0; r < 4; r++) {
      const { p, put } = build(), rec = recipesFor(id).find((k) => !k.id.startsWith('burn'))?.id;
      put('x', id, 20, 0, 20, r, rec ? { rec } : {});
      const { zone, f } = await check(p, 'mk2', 0, 0, 0);
      if (!zone.items.length) continue; // fondation, ou plus grand que le concepteur
      assert.ok(f.things.some((t) => t.cls === BUILDS.get(id)!.c), id);
      const at = BUILDS.get(id)!.p ?? [];
      // Les connecteurs du jeu tombent sur ceux du plan.
      M.portsOf(p.items.x).forEach((_, i) => {
        const w = M.portWorld(p.items.x, i).p, g = socket(f, `${f.things.find((t) => !t.parent)!.name}.${at[i][0]}`);
        const gap = Math.hypot(w[0] - 20 - g[0] / 100, w[2] - 20 - g[1] / 100);
        assert.ok(gap < (id.startsWith('pump') ? 2.5 : 1.1), `${id} r=${r} connecteur ${i} : ${gap.toFixed(2)} m`);
      });
    }
  }
});

test('ascenseur, tuyau vertical avec pompe, câbles', async () => {
  for (let r = 0; r < 4; r++) {
    const { p, put, tie } = build(), at = (x: number, z: number) => M.rot(x, z, r);
    const spot = (id: string, t: string, x: number, y: number, z: number, more: Partial<M.Item> = {}) => put(id, t, at(x, z)[0], y, at(x, z)[1], r, more);
    spot('c', 'container', -11, 0, -8); spot('l', 'lift', -11, 0, 0, { h: 12 }); spot('d', 'container', -11, 10, 10);
    tie('1', 'belt3', 'c', 1, 'l', 0); tie('2', 'belt4', 'l', 1, 'd', 0);
    spot('t', 'buffer', 2, 0, -10); spot('r', 'riser', 2, 0, 0, { h: 14, pump: { t: 'pump1', at: 6 } }); spot('u', 'buffer', 2, 12, 10);
    tie('3', 'pipe1', 't', 1, 'r', 0); tie('4', 'pipe2', 'r', 1, 'u', 0);
    spot('p', 'pole1', -4, 0, -4); spot('q', 'pole2', -4, 0, 6); tie('5', 'power', 'p', -1, 'q', -1);
    const { zone, f, joined } = await check(p, 'mk1', -16, 0, -16);
    assert.deepEqual([zone.items.length, zone.lines.length, zone.cut], [8, 5, []]);
    assert.equal(joined, 2 * 10); // 4 par le convoyeur, 6 par le tuyau et sa pompe
    assert.ok(f.things.some((t) => t.cls.includes('ConveyorLiftMk4')) && f.things.some((t) => t.cls.includes('PipelinePump')));
    const wire = f.things.find((t) => t.cls.includes('PowerLine'))!;
    assert.equal(wire.r.i32(), 0);
    const ends = [wire.r.ref(), wire.r.ref()];
    for (const e of ends) { const w = prop(f.byName.get(e)!, 'mWires')!.r; assert.deepEqual([w.i32(), w.ref()], [1, wire.name]); }
  }
});

test('usine générée à deux étages, découpée en cadres', async () => {
  const { plan } = apply(M.emptyPlan(), { factory: plant(12, 12, 2), lines: [line('vis', 0, [['IronScrew', 320]], { choices: { IronRod: 'ext' } }),
    line('plaques', 1, [['IronPlateReinforced', 10]], { choices: { IronPlate: 'ext', IronScrew: 'ext' }, avail: { IronScrew: { from: 'vis' } } })] });
  let joined = 0, items = 0;
  for (const mk of ['mk1', 'mk2'] as const) for (let x = 0; x < 96; x += 24) for (let z = 0; z < 96; z += 24) {
    const o = await check(plan, mk, x, 0, z); joined += o.joined; items += o.zone.items.length;
  }
  assert.ok(items > 40 && joined > 80, `${items} éléments, ${joined} raccordements`);
});

test('noms de fichier', () => {
  assert.equal(fileName(' Acier : étage 1/2. '), 'Acier étage 1 2');
  assert.equal(fileName('..\\..\\x'), '.. .. x');
  assert.equal(fileName('con'), 'con usine');
  assert.equal(fileName('***'), '');
});
