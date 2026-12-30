import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { outline, planFactory, ration } from '../src/factory.ts';
import { EXTERNAL, GenerateError } from '../src/generate.ts';
import { ok, site, TWO } from './factory-tools.ts';

test('deux lignes, une seule entrée de minerai : elle est partagée', () => {
  const r = ok(site(15, 20, TWO, { avail: { OreIron: { n: 1 } } }));
  assert.deepEqual(r.goods.map((g) => g.rate), [10, 5]);
  assert.equal(r.clip.items.filter((i) => i.src).length, 1);
});

test('ressource insuffisante : partage équitable, ou premiers produits d\'abord', () => {
  const fair = ok(site(15, 20, TWO, { avail: { OreIron: { q: 100, n: 1 } } }));
  assert.ok(Math.abs(fair.goods[0].rate / 10 - fair.goods[1].rate / 5) < 0.01);
  assert.deepEqual(fair.goods[0].why, ['Minerai de fer']);
  const first = ok(site(15, 20, TWO, { avail: { OreIron: { q: 150, n: 1 } }, priority: true }));
  assert.equal(first.goods[0].rate, 10); assert.ok(first.goods[1].rate < 5);
  assert.throws(() => planFactory(site(15, 20, TWO, { avail: { OreIron: { q: 100 } }, shrink: false })), GenerateError);
});

test('un produit qui n\'utilise pas la ressource manquante n\'est pas réduit', () => {
  const s = site(20, 20, [['IronPlate', 40], ['Cable', 30]], { avail: { OreIron: { q: 30 } } });
  assert.deepEqual(ration(s.goods, s).map((r) => r.part < 1), [true, false]);
  assert.equal(ok(s).goods[1].rate, 30);
});

test('le terrain commande la forme : large, long, carré, trop petit', () => {
  for (const [w, l] of [[12, 20], [25, 10], [15, 15]]) assert.deepEqual(ok(site(w, l, TWO)).goods.map((g) => g.rate), [10, 5]);
  const small = ok(site(12, 12, [['IronPlateReinforced', 20]]));
  assert.ok(small.goods[0].rate < 20); assert.deepEqual(small.goods[0].why, ['place']);
  assert.throws(() => planFactory(site(12, 12, [['IronPlateReinforced', 20]], { shrink: false })), GenerateError);
  assert.throws(() => planFactory(site(3, 3, TWO)), GenerateError);
});

test('éclats de charge : seulement si la place manque, dans la limite disponible', () => {
  const goods: [string, number][] = [['IronPlateReinforced', 20]];
  const without = ok(site(12, 12, goods)), auto = ok(site(12, 12, goods, { shards: 'auto' }));
  assert.ok(without.goods[0].rate < 20); assert.equal(auto.goods[0].rate, 20); assert.ok(auto.shards > 0);
  assert.equal(ok(site(20, 25, goods, { shards: 'auto' })).shards, 0);
  const few = ok(site(12, 12, goods, { shards: 'auto', shardMax: 10 }));
  assert.ok(few.shards <= 10 && few.goods[0].rate > without.goods[0].rate);
  const all = ok(site(20, 25, goods, { shards: 'max' }));
  assert.ok(all.machines < ok(site(20, 25, goods)).machines && all.shards > 0);
  assert.equal(ok(site(20, 25, goods, { shards: 'max', shardMax: 0 })).shards, 0);
  // La ressource reste la limite : les éclats n'y changent rien.
  assert.deepEqual(ok(site(20, 25, goods, { shards: 'max', avail: { OreIron: { q: 60 } } })).goods[0].why, ['Minerai de fer']);
});

test('arrivées et départs par le mur ou par le sol : moins de place, mêmes quantités', () => {
  const goods: [string, number][] = [['IronPlateReinforced', 40]], more = { belt: 'belt4', shards: 'max' as const, choices: { IronPlate: EXTERNAL, IronScrew: EXTERNAL } };
  assert.throws(() => planFactory(site(6, 6, goods, { ...more, shrink: false })), GenerateError);
  for (const [enter, leave] of [['floor', 'floor'], ['wall', 'wall'], ['floor', 'wall'], ['wall', 'floor']] as const) {
    // `ok` contrôle le genre des passages, et que les trous muraux sont sur les bords du terrain.
    assert.equal(ok(site(6, 6, goods, { ...more, enter, leave })).goods[0].rate, 40);
    for (const [w, l] of [[12, 20], [25, 10]]) {
      const r = ok(site(w, l, TWO, { enter, leave, avail: { OreIron: { n: 1 } } }));
      assert.deepEqual(r.goods.map((g) => g.rate), [10, 5]);
    }
    ok(site(14, 20, [['Plastic', 40], ['Rubber', 40]], { enter, leave }));
    ok(site(25, 25, [['Motor', 5], ['ModularFrame', 2]], { enter, leave }));
  }
});

test('deux blocs identiques : identifiants distincts, tout est compté deux fois', () => {
  const choices = { IronPlate: EXTERNAL, IronScrew: EXTERNAL }, goods: [string, number][] = [['IronPlateReinforced', 50]];
  for (const more of [{ shardMax: 16 }, {}]) {
    const r = ok(site(10, 11, goods, { belt: 'belt4', choices, shards: 'auto', ...more }));
    assert.ok(r.blocks > 1);
    assert.equal(r.machines, r.clip.items.filter((i) => i.rec).length);
  }
});

test('composants importés, et produit qui sert aussi d\'ingrédient', () => {
  const r = ok(site(20, 20, TWO, { choices: { IronIngot: EXTERNAL }, avail: { IronIngot: { q: 120, n: 1 } } }));
  assert.deepEqual(r.sources.map((s) => s.good), ['IronIngot']);
  ok(site(20, 25, [['IronPlate', 20], ['IronPlateReinforced', 10], ['IronRod', 15]], { avail: { OreIron: { n: 1 } } }));
  assert.ok(outline(site(20, 20, TWO)).some((s) => s.good === 'OreIron' && !s.recipe));
});

test('fluides partagés, chaînes coupées en blocs', () => {
  const r = ok(site(12, 14, [['Plastic', 40], ['Rubber', 40]], { avail: { LiquidOil: { n: 1 } } }));
  assert.equal(r.clip.items.filter((i) => i.src).length, 1);
  assert.ok(ok(site(25, 25, [['Motor', 5], ['ModularFrame', 2]])).blocks > 1);
});

test('réglages gardés avec le plan, valeurs invalides ignorées', () => {
  const { w, l, x, y, z, ids, ...rules } = site(10, 12, TWO, { avail: { OreIron: { q: 60, n: 1, door: 'wall' } }, shards: 'auto', shardMax: 12, enter: 'wall', leave: 'floor' }) as M.Site & M.Production & { x: number; y: number; z: number };
  const factory: M.Factory = { w, l, x, y, z, floors: 2, height: 24, ground: 12, collect: true, outside: false, slab: 'full', stocks: [{ id: 's', way: 'in', good: 'OreIron', q: 60, n: 2, line: 'belt4', t: 'container2', side: 'w', ids: [] }], lines: [{ ...rules, id: 'a', name: 'Vis', floor: 1, zone: { x: 0, z: 0, w: 4, l: 5 }, ids }], slabs: [], links: [] };
  const plan = { ...M.emptyPlan(), factory }, read = (f: unknown) => M.parsePlan(JSON.stringify({ ...plan, factory: f })).factory;
  assert.deepEqual(read(factory), factory);
  const bad = read({ ...factory, floors: 0, height: -3, lines: [{ ...factory.lines[0], floor: 9, goods: [{ good: 'nimporte', rate: 1 }], belt: 'pipe1', avail: { OreIron: { q: -1, n: 0, from: 'absente' } } }, 3] })!;
  assert.deepEqual([bad.floors, bad.height, bad.lines.length, bad.lines[0].floor, bad.lines[0].goods, bad.lines[0].belt, bad.lines[0].avail], [1, 8, 1, 0, [], 'belt3', { OreIron: {} }]);
  // Stock sans objet connu, en double, ou de mauvais type.
  assert.deepEqual(read({ ...factory, stocks: [{ id: 'a', way: 'in', good: 'Water', q: -1, line: 'belt1', t: 'container', side: 'x' }, { id: 'b', way: 'in', good: 'Water' }, { id: 'c', way: 'in', good: 'rien' }, null] })!.stocks,
    [{ id: 'a', way: 'in', good: 'Water', line: 'pipe1', t: 'buffer', side: 'n', ids: [] }]);
  assert.equal(read({ w: 'x' }), undefined);
});
