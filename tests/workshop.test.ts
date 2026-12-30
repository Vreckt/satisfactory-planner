import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { GenerateError } from '../src/generate.ts';
import { freeRects, handmade, rebuild, turnFactory } from '../src/workshop.ts';
import { doorsOf, isLift } from '../src/links.ts';
import { dryPipes, placePumps } from '../src/pumps.ts';
import { powerOf } from '../src/recipes.ts';
import { recipeFor } from '../src/factory.ts';
import { newStock } from '../src/stocks.ts';
import { apply, line, plant } from './workshop-tools.ts';

const E = M.emptyPlan();
const screws = (floor = 0, rate = 320) => line('vis', floor, [['IronScrew', rate]], { choices: { IronRod: 'ext' } });
const plates = (floor: number, id = 'plaques', rate = 10) => line(id, floor, [['IronPlateReinforced', rate]], { choices: { IronPlate: 'ext', IronScrew: 'ext' }, avail: { IronScrew: { from: 'vis' } } });
const itemsOf = (p: M.Plan, id: string) => JSON.stringify(p.factory!.lines.find((l) => l.id === id)!.ids.map((i) => p.items[i] ?? p.lines[i]));

test('rectangles libres : les plus grands, sans recouvrir ce qui est pris', () => {
  const land = { x0: 0, z0: 0, x1: 80, z1: 80 };
  assert.deepEqual(freeRects(land, []), [land]);
  const r = freeRects(land, [{ x0: 0, z0: 0, x1: 40, z1: 40 }]);
  assert.deepEqual(r.map((k) => [k.x0, k.z0, k.x1, k.z1]).sort(), [[0, 40, 80, 80], [40, 0, 80, 80]]);
  assert.deepEqual(freeRects(land, [land]), []);
});

test('liaisons : même étage, montée, descente, saut d\'étage occupé, plusieurs clients', () => {
  apply(E, { factory: plant(16, 16), lines: [screws(), plates(0)] });
  apply(E, { factory: plant(12, 12, 2), lines: [screws(), plates(1)] });
  apply(E, { factory: plant(12, 12, 2), lines: [screws(1), plates(0)] });
  apply(E, { factory: plant(12, 12, 3), lines: [screws(), plates(2), line('milieu', 1, [['IronPlateReinforced', 10], ['Rotor', 3]], { choices: { IronIngot: 'ext' } })] });
  // Deux départs de 160 vis pour trois clients : l'un d'eux est servi par les deux.
  const p = apply(E, { factory: plant(14, 14, 3), lines: [screws(), plates(1), plates(1, 'plaques 2'), line('rotor', 2, [['Rotor', 3]], { choices: { IronRod: 'ext', IronScrew: 'ext' }, avail: { IronScrew: { from: 'vis' } } })] }).plan;
  assert.ok(p.factory!.links.some((i) => p.items[i]?.t === 'merger') && p.factory!.links.some((i) => p.items[i]?.t.startsWith('splitter')));
});

test('liaison d\'un sous-produit liquide entre étages', () => {
  const o = apply(E, { factory: plant(12, 16, 2, { height: 40 }), lines: [line('petrole', 0, [['Plastic', 40]]),
    line('carburant', 1, [['LiquidFuel', 13]], { choices: { LiquidFuel: 'ResidualFuel', HeavyOilResidue: 'ext' }, avail: { HeavyOilResidue: { from: 'petrole' } } })] });
  assert.ok(Object.values(o.plan.items).some((i) => i.t === 'riser'));
});

test('modifier, ajouter ou supprimer une ligne ne touche pas aux autres', () => {
  const p = apply(E, { factory: plant(16, 16, 2), lines: [screws(), plates(1), line('cable', 0, [['Cable', 30]])] }).plan;
  const q = apply(p, { lines: [plates(1, 'plaques', 15)] }).plan;
  assert.equal(itemsOf(q, 'cable'), itemsOf(p, 'cable'));
  assert.notEqual(itemsOf(q, 'plaques'), itemsOf(p, 'plaques'));
  // La même modification deux fois : la ligne reste où elle est.
  const seat = (k: M.Plan) => M.union(doorsOf(k, k.factory!.lines[1], 'out').map(M.boxOf));
  assert.deepEqual(seat(apply(q, { lines: [plates(1, 'plaques', 15)] }).plan), seat(q));
  const r = apply(q, { drop: ['vis'] }).plan;
  assert.deepEqual([r.factory!.lines.map((l) => l.id), r.factory!.links, r.factory!.lines[0].avail.IronScrew.from], [['plaques', 'cable'], [], undefined]);
  // L'arrivée redevient un passage de sol alimenté de l'extérieur.
  assert.ok(doorsOf(r, r.factory!.lines[0], 'in', 'IronScrew').every((i) => i.t === 'floor-belt' && i.src?.g === 'IronScrew'));
});

test('ce que l\'utilisateur a posé est conservé et contourné', () => {
  const p = M.emptyPlan();
  p.items.moi = { id: 'moi', t: 'container', x: 20, y: 0, z: 20, r: 0 };
  const q = apply(p, { factory: plant(16, 16), lines: [line('cable', 0, [['Cable', 30]])] }).plan;
  assert.deepEqual(q.items.moi, p.items.moi);
  assert.deepEqual(apply(q, { drop: ['cable'] }).plan.items.moi, p.items.moi);
});

test('vider un étage : lignes, éléments posés à la main et stocks, sans toucher au reste', () => {
  const p = M.emptyPlan(), box = (id: string, x: number, y: number) => { p.items[id] = { id, t: 'container', x, y, z: 100, r: 0 }; };
  box('bas', 20, 0); box('haut', 20, 20); box('dehors', 300, 20); box('haut2', 20, 20); p.items.haut2.z = 116;
  p.lines.tapis = { id: 'tapis', t: 'belt1', a: { b: 'haut', port: 1 }, b: { b: 'haut2', port: 0 }, pts: [] };
  const q = apply(p, { factory: plant(16, 16, 2), stocks: [newStock('in', 'OreIron', 'fer')], lines: [screws(), plates(1), line('cable', 0, [['Cable', 30]])] }).plan;
  // Un convoyeur aux deux bouts libres compte aussi, à son étage seulement.
  const free = structuredClone(q);
  free.lines.libre = { id: 'libre', t: 'belt1', a: { p: [40, 21, 100] }, b: { p: [60, 21, 100] }, pts: [] };
  assert.deepEqual([[...handmade(free, 0)], [...handmade(free, 1)].sort()], [['bas'], ['haut', 'haut2', 'libre', 'tapis']]);
  for (const r of [0, 1]) {
    const s = r ? turnFactory(q, r) : q, up = apply(s, { empty: 1 }).plan, down = apply(s, { empty: 0 }).plan;
    assert.deepEqual(up.factory!.lines.map((l) => l.id), ['vis', 'cable']);
    assert.deepEqual([!!up.items.bas, !!up.items.haut, !!up.items.dehors, !!up.lines.tapis], [true, false, true, false]);
    assert.equal(up.factory!.stocks.length, 1);
    // Le sol est refait sous « dehors », et nulle part ailleurs.
    assert.deepEqual(Object.values(up.items).filter((i) => i.id !== 'dehors' && i.y >= 20 && Math.abs(i.x - up.items.dehors.x) + Math.abs(i.z - up.items.dehors.z) > 16), []);
    assert.deepEqual(down.factory!.lines.map((l) => [l.id, l.avail.IronScrew.from]), [['plaques', undefined]]);
    assert.deepEqual([!!down.items.bas, !!down.items.haut, !!down.lines.tapis, down.factory!.stocks.length], [false, true, true, 0]);
    // Un étage vidé se remplit à nouveau.
    assert.equal(apply(up, { lines: [plates(1)] }).plan.factory!.lines.length, 3);
  }
  // Produits rangés au rez-de-chaussée : ceux des autres étages y gardent un conteneur.
  const c = apply(E, { factory: plant(16, 16, 2, { collect: true }), lines: [screws(), line('cable', 1, [['Cable', 30]])] }).plan;
  assert.deepEqual(apply(c, { empty: 0 }).plan.factory!.stocks.map((k) => k.good), ['Cable']);
  // Une usine d'un seul étage se vide aussi.
  assert.deepEqual(apply(apply(E, { factory: plant(16, 16), lines: [screws()] }).plan, { empty: 0 }).plan.items, {});
});

test('réglages de l\'usine : hauteur, terrain, étages, sol', () => {
  const p = apply(E, { factory: plant(12, 12, 2), lines: [screws(), plates(1)] }).plan;
  assert.equal(doorsOf(apply(p, { factory: plant(12, 12, 2, { height: 28 }) }).plan, p.factory!.lines[1], 'out')[0].y, 28);
  assert.equal(apply(p, { factory: plant(12, 12, 3, { slab: 'full' }) }).plan.factory!.slabs.length, 12 * 12 * 3);
  assert.equal(apply(p, { factory: plant(12, 12, 2, { slab: '' }) }).plan.factory!.slabs.length, 0);
  apply(p, { all: true });
  assert.throws(() => rebuild(p, { factory: plant(12, 12, 1) }), GenerateError);
  assert.throws(() => rebuild(p, { factory: plant(3, 3, 2) }), GenerateError);
  assert.throws(() => rebuild(E, { factory: plant(16, 16, 2, { height: 12 }), lines: [line('huile', 0, [['Plastic', 20]])] }), /trop bas/);
});

test('emplacement choisi, murs, manque de la ligne d\'origine, boucle', () => {
  const p = apply(E, { factory: plant(20, 20), lines: [{ ...screws(), enter: 'wall', leave: '' }, { ...plates(0), zone: { x: 10, z: 0, w: 10, l: 20 }, enter: 'wall', leave: 'wall' }] }).plan;
  assert.ok(M.union(p.factory!.lines[1].ids.map((i) => p.items[i]).filter(Boolean).map(M.boxOf))!.x0 >= 80);
  assert.throws(() => rebuild(p, { lines: [{ ...line('autre', 0, [['Cable', 10]]), zone: { x: 0, z: 0, w: 20, l: 20 } }] }), /occupé/);
  // 60 vis pour 120 demandées : la moitié de la production.
  const low = apply(E, { factory: plant(16, 16), lines: [screws(0, 60), plates(0)] });
  assert.equal(low.placed.plaques.goods[0].rate, 5);
  const loop = { ...line('vis', 0, [['IronScrew', 100]]), choices: { IronRod: 'ext' }, avail: { IronRod: { from: 'plaques' } } };
  assert.throws(() => rebuild(p, { lines: [loop] }), /boucle/);
});

test('usine enregistrée avant les étages : reprise comme une ligne modifiable', () => {
  const p = apply(E, { factory: plant(14, 14), lines: [line('a', 0, [['Cable', 30]])] }).plan, f = p.factory!, a = f.lines[0];
  const old = { name: p.name, items: p.items, lines: p.lines, site: { ...a, w: 14, l: 14, x: 0, y: 0, z: 0, ids: [...a.ids, ...f.slabs] } };
  const q = M.parsePlan(JSON.stringify(old));
  assert.deepEqual([q.factory!.lines.length, q.factory!.lines[0].goods, q.factory!.slabs.length, q.factory!.lines[0].ids.length], [1, [{ good: 'Cable', rate: 30 }], f.slabs.length, a.ids.length]);
  apply(q, { lines: [{ ...q.factory!.lines[0], goods: [{ good: 'Cable', rate: 60 }] }] });
});

const oil = (floors: number, from: number, to: number, height: number) => apply(E, { factory: plant(12, 16, floors, { height }), lines: [line('petrole', from, [['Plastic', 40]]),
  line('carburant', to, [['LiquidFuel', 13]], { choices: { LiquidFuel: 'ResidualFuel', HeavyOilResidue: 'ext' }, avail: { HeavyOilResidue: { from: 'petrole' } } })] }).plan;
const pumps = (p: M.Plan) => Object.values(p.items).filter((i) => i.pump);

test('pompes : posées sur les colonnes montantes, au plus juste, hors des planchers', () => {
  const p = oil(2, 0, 1, 40), [one] = pumps(p);
  assert.equal(pumps(p).length, 1);
  // Colonne de 37 m au rez-de-chaussée : 20 m ne suffisent pas.
  assert.deepEqual([one.t, one.y, one.pump, powerOf(one)], ['riser', 0, { t: 'pump2', at: 2.5 }, 8]);
  // Sans elle, le liquide n'arrive pas ; la reposer donne le même résultat.
  const bare = structuredClone(p);
  for (const i of pumps(bare)) delete i.pump;
  assert.ok(dryPipes(bare).length > 0);
  assert.deepEqual([placePumps(bare), bare], [[], p]);
  // Plus de 50 m à monter : une seconde pompe prend le relais.
  const tall = oil(3, 0, 2, 40), at = pumps(tall);
  assert.ok(at.length >= 2);
  for (const i of at) for (let f = 0; f < 3; f++) {
    const y0 = i.y + i.pump!.at, y1 = y0 + (i.pump!.t === 'pump1' ? 4 : 5);
    assert.ok(y1 <= f * 40 - 1 || y0 >= f * 40, 'pompe dans un plancher');
  }
});

test('pompes : retirées avec la liaison, conservées à la lecture, invalides ignorées', () => {
  const p = oil(2, 0, 1, 40);
  assert.equal(pumps(apply(p, { drop: ['carburant'] }).plan).length, 0);
  const id = pumps(p)[0].id, read = (pump: unknown) => M.parsePlan(JSON.stringify({ ...p, items: { ...p.items, [id]: { ...p.items[id], pump } } })).items[id].pump;
  assert.deepEqual(read({ t: 'pump1', at: 4 }), { t: 'pump1', at: 4 });
  assert.deepEqual([read({ t: 'riser', at: 4 }), read({ t: 'pump1', at: 'x' }), read(3), read(null)], [undefined, undefined, undefined, undefined]);
});

test('recette du produit final : choisie, gardée, modifiable', () => {
  const madeBy = (p: M.Plan) => [...new Set(Object.values(p.items).map((i) => i.rec).filter(Boolean))];
  const fuel = (choices: Record<string, string>) => line('a', 0, [['LiquidFuel', 20]], { choices });
  const p = apply(E, { factory: plant(16, 16), lines: [fuel({ LiquidFuel: 'ResidualFuel', HeavyOilResidue: 'ext' })] }).plan;
  assert.deepEqual(madeBy(p), ['ResidualFuel']);
  assert.equal(M.parsePlan(JSON.stringify(p)).factory!.lines[0].choices.LiquidFuel, 'ResidualFuel');
  assert.ok(!madeBy(apply(p, { lines: [fuel({})] }).plan).includes('ResidualFuel'));
  // Un produit voulu est toujours fabriqué, même marqué « extérieur ».
  assert.equal(recipeFor('LiquidFuel', { LiquidFuel: 'ext' }), recipeFor('LiquidFuel', {}));
});

const pile = (way: 'in' | 'out', good: string, more: Partial<M.Stock> = {}): M.Stock => ({ ...newStock(way, good, `${way}-${good}`), ...more });
const stockOf = (p: M.Plan, id: string) => p.factory!.stocks.find((s) => s.id === id || s.good === id)!;
const madeOf = (o: ReturnType<typeof apply>, id: string) => o.placed[id].goods.map((g) => g.rate);

test('stocks : les lignes des étages s\'y servent, et leurs produits y redescendent', () => {
  const iron = line('plaques', 1, [['IronPlate', 40]], { enter: '', leave: '' }), copper = line('cables', 2, [['Cable', 30]], { enter: 'wall', leave: '' });
  const o = apply(E, { factory: plant(14, 14, 3, { collect: true }), stocks: [pile('in', 'OreIron', { q: 60 }), pile('in', 'OreCopper', { q: 60 })], lines: [iron, copper] }), f = o.plan.factory!;
  assert.deepEqual(f.lines.map((l) => Object.values(l.avail).map((a) => a.from)), [['in-OreIron'], ['in-OreCopper']]);
  assert.deepEqual(f.stocks.map((s) => [s.way, s.good, !!s.auto, s.ids.length]), [['in', 'OreIron', false, 3], ['in', 'OreCopper', false, 3], ['out', 'IronPlate', true, 3], ['out', 'Cable', true, 3]]);
  // Les conteneurs sont au rez-de-chaussée, au bord : arrivages en haut, produits en bas.
  const box = (g: string) => M.boxOf(o.plan.items[stockOf(o.plan, g).ids[0]]);
  assert.deepEqual([box('OreIron').z0, box('IronPlate').z1, box('Cable').y0], [1, 14 * 8 - 1, 0]);
  // Une ligne en moins : son stock de produits disparaît, les autres ne bougent pas.
  const less = apply(o.plan, { drop: ['cables'] }).plan;
  assert.deepEqual(less.factory!.stocks.map((s) => s.good), ['OreIron', 'OreCopper', 'IronPlate']);
  assert.deepEqual(less.items[stockOf(less, 'OreIron').ids[0]], o.plan.items[stockOf(o.plan, 'OreIron').ids[0]]);
});

test('stocks : la quantité disponible limite les lignes, et se partage', () => {
  const plate = (id: string, floor: number) => line(id, floor, [['IronPlate', 40]]), F = plant(14, 14, 3);
  const p = apply(E, { factory: F, stocks: [pile('in', 'OreIron', { q: 90 })], lines: [plate('a', 1)] });
  assert.deepEqual(madeOf(p, 'a'), [40]);
  // 60 minerais sur 90 sont pris : il en reste 30 pour la seconde ligne.
  const q = apply(p.plan, { lines: [plate('b', 2)] });
  assert.deepEqual(madeOf(q, 'b'), [20]);
  // Arrivage augmenté : la ligne bridée est refaite. Diminué : tout le monde s'adapte.
  assert.deepEqual(madeOf(apply(q.plan, { stocks: [{ ...stockOf(q.plan, 'OreIron'), q: 120 }] }), 'b'), [40]);
  const low = apply(q.plan, { stocks: [{ ...stockOf(q.plan, 'OreIron'), q: 75 }] });
  assert.ok(low.plan.factory!.lines.flatMap((l) => l.ids.map((i) => low.plan.items[i]?.io)).reduce((n, io) => n + (io?.way === 'in' ? io.q : 0), 0) <= 75.1);
  // Stock retiré : les lignes sont de nouveau servies de l'extérieur.
  const none = apply(q.plan, { stocks: [] }).plan;
  assert.ok(none.factory!.lines.every((l) => !l.avail.OreIron?.from && doorsOf(none, l, 'in', 'OreIron').every((i) => i.src)));
});

test('stocks : refus, plusieurs conteneurs, surplus d\'un produit partagé', () => {
  const far = apply(E, { factory: plant(14, 14, 2), stocks: [pile('in', 'OreIron')], lines: [line('a', 1, [['IronRod', 30]], { avail: { OreIron: { apart: true } } })] }).plan;
  assert.equal(far.factory!.lines[0].avail.OreIron.from, undefined);
  const two = apply(E, { factory: plant(14, 14, 2), stocks: [pile('in', 'OreIron', { q: 100, n: 2, t: 'container2', side: 'w' })], lines: [line('a', 1, [['IronRod', 80]])] }).plan;
  assert.deepEqual([stockOf(two, 'OreIron').ids.length, two.items[stockOf(two, 'OreIron').ids[0]].r], [6, 3]);
  // 160 vis pour 120 : la ligne cliente est servie d'abord, le stock reçoit les 40 restantes.
  const o = apply(E, { factory: plant(14, 14, 3, { collect: true }), lines: [screws(1, 160), plates(2)] }), p = o.plan;
  const gate = p.factory!.links.map((i) => p.items[i]).filter((i) => i?.t === 'splitter-smart');
  assert.deepEqual([gate.length, [1, 2, 3].includes(gate[0].over!), doorsOf(p, stockOf(p, 'IronScrew'), 'in')[0].io!.q], [1, true, 40]);
  // Un départ choisi par l'utilisateur est respecté.
  const own = apply(E, { factory: plant(14, 14, 2, { collect: true }), lines: [{ ...line('a', 1, [['IronRod', 30]]), goods: [{ good: 'IronRod', rate: 30, door: '' }] }] }).plan;
  assert.equal(own.factory!.stocks.length, 0);
});

test('stocks : hauteur du rez-de-chaussée, terrain déplacé ou trop petit', () => {
  const p = apply(E, { factory: plant(14, 14, 2, { collect: true, ground: 16 }), stocks: [pile('in', 'OreIron')], lines: [line('a', 1, [['IronRod', 30]])] }).plan;
  assert.equal(M.boxOf(doorsOf(p, p.factory!.lines[0], 'out')[0]).y0 < 16, true);
  apply(p, { factory: plant(14, 14, 2, { collect: true, ground: 24, x: 16, z: -8 }) });
  assert.throws(() => rebuild(p, { factory: { ground: 8 } }), /rez-de-chaussée est trop bas/);
  assert.throws(() => rebuild(E, { factory: plant(2, 2, 2), stocks: ['OreIron', 'OreCopper', 'Coal', 'Stone'].map((g) => pile('in', g)) }), /Plus de place au rez-de-chaussée/);
});

test('liaison par la façade : trou mural s\'il a la place, rien si c\'est interdit', () => {
  // L'étage du milieu est plein : le minerai ne peut monter que dehors.
  const full = M.emptyPlan();
  full.items.mur = { id: 'mur', t: 'zone', x: 56, y: 20, z: 56, r: 0, w: 110, l: 110, h: 12 };
  const change = (outside: boolean) => ({ factory: plant(14, 14, 3, { outside }), stocks: [pile('in', 'OreIron')], lines: [line('a', 2, [['IronRod', 30]])] });
  const p = apply(full, change(true)).plan, links = p.factory!.links.map((i) => p.items[i]).filter(Boolean);
  assert.ok(links.some((i) => i.t === 'wall-belt') && links.some((i) => isLift(i) && (i.x < 0 || i.z < 0 || i.x > 112 || i.z > 112)));
  assert.ok(rebuild(full, change(false)).notes.some((n) => n.includes('Liaison impossible')));
});

/** Tracés, dans l'ordre des lignes, arrondis pour la comparaison. */
const drawn = (p: M.Plan) => { const { paths } = M.analyse(p); return Object.keys(p.lines).map((id) => paths[id].map((k) => k.map((v) => Math.round(v * 1000) / 1000 + 0))); };

test('pivoter l\'usine : mêmes tracés, aucun problème, quatre quarts de tour ramènent au départ', () => {
  const stocks = [newStock('in', 'IronRod')];
  const p = apply(E, { factory: plant(15, 12, 2, { x: 16, z: -24, collect: true }), stocks, lines: [screws(), { ...plates(1), zone: { x: 1, z: 2, w: 12, l: 9 } }] }).plan;
  p.items.moi = { id: 'moi', t: 'container', x: 500, y: 0, z: 20, r: 0 };
  let q = p;
  for (let i = 1; i <= 4; i++) {
    q = turnFactory(q, 1);
    assert.deepEqual(M.analyse(q).problems, []);
    assert.deepEqual(q.items.moi, p.items.moi);
    assert.equal(q.factory!.r, i % 4 || undefined);
    // Refaire les liaisons d'une usine pivotée ne pose pas de problème.
    apply(q, {});
  }
  assert.deepEqual(drawn(q), drawn(p));
  assert.deepEqual([q.factory!.x, q.factory!.z, q.factory!.w, q.factory!.l, q.factory!.lines[1].zone, q.factory!.stocks.map((s) => s.side)],
    [p.factory!.x, p.factory!.z, p.factory!.w, p.factory!.l, p.factory!.lines[1].zone, p.factory!.stocks.map((s) => s.side)]);
  const half = turnFactory(p, 2);
  assert.deepEqual([half.factory!.w, half.factory!.lines[1].zone, half.factory!.stocks[0].side], [15, { x: 2, z: 1, w: 12, l: 9 }, 's']);
  assert.deepEqual(drawn(turnFactory(half, 2)), drawn(p));
});

test('usine pivotée : une ligne modifiée garde l\'orientation, les autres ne bougent pas', () => {
  const wall = (rate: number) => line('cable', 0, [['Cable', rate]], { enter: 'wall', leave: 'wall' });
  const p = apply(E, { factory: plant(16, 12, 2), lines: [wall(30), line('vis', 1, [['IronScrew', 100]])] }).plan;
  const out = (k: M.Plan) => k.factory!.lines[0].ids.map((i) => k.items[i]).filter((i) => i?.io?.way === 'out').map((i) => i.r);
  for (const r of [1, 2, 3]) {
    const q = turnFactory(p, r), again = apply(q, { lines: [{ ...q.factory!.lines[0], goods: [{ good: 'Cable', rate: 60 }] }] }).plan;
    assert.deepEqual([...new Set(out(again))], [...new Set(out(q))], 'sorties du mauvais côté');
    assert.equal(itemsOf(again, 'vis'), itemsOf(q, 'vis'));
    // Agrandir le terrain ne déplace pas ce qui est posé.
    const f = q.factory!, big = apply(q, { factory: { w: f.w + 3, l: f.l + 2 } }).plan;
    assert.deepEqual([big.factory!.x, big.factory!.z, big.factory!.w, big.factory!.l], [f.x, f.z, f.w + 3, f.l + 2]);
    assert.equal(itemsOf(big, 'vis'), itemsOf(q, 'vis'));
    // Emplacement choisi, compté depuis le coin visible.
    const zone = { x: 0, z: 0, w: 8, l: 8 }, put = apply(big, { lines: [{ ...big.factory!.lines[1], zone }] }).plan, box = M.union(put.factory!.lines[1].ids.map((i) => put.items[i]).filter(Boolean).map(M.boxOf))!;
    assert.deepEqual(put.factory!.lines[1].zone, zone);
    assert.ok(box.x0 >= f.x && box.z0 >= f.z && box.x1 <= f.x + 64 && box.z1 <= f.z + 64, 'hors de l\'emplacement choisi');
  }
});

test('pivoter l\'usine : liquides, pompes et façade', () => {
  const p = apply(E, { factory: plant(12, 16, 2, { height: 40 }), lines: [line('petrole', 0, [['Plastic', 40]]),
    line('carburant', 1, [['LiquidFuel', 13]], { choices: { LiquidFuel: 'ResidualFuel', HeavyOilResidue: 'ext' }, avail: { HeavyOilResidue: { from: 'petrole' } } })] }).plan;
  for (const r of [1, 2, 3]) {
    const q = turnFactory(p, r);
    assert.deepEqual(M.analyse(q).problems, []);
    assert.equal(dryPipes(q).length, dryPipes(p).length);
    apply(q, {});
  }
});
