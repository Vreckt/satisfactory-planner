import test from 'node:test';
import assert from 'node:assert/strict';
import { choicesOf, MODULE, sizesOf, standardPlan, type Origin, type Standard } from '../src/standard.ts';
import { GenerateError, targets } from '../src/generate.ts';
import { rebuild } from '../src/workshop.ts';
import { check } from './workshop-tools.ts';

const on = { belt: 'belt3', pipe: 'pipe1' };
const make = (good: string, origin: Origin, n: number, more: Partial<Standard> = {}) => check(standardPlan({ good, origin, n, copies: 1, ...on, ...more }));

test('tailles : une à trois, croissantes, pour chaque produit', () => {
  // 2 machines finales, 3 pour les plaques, 3 pour les vis, 2 pour les tiges, 4 fonderies : toutes à 100 %.
  const middle = sizesOf({ good: 'IronPlateReinforced', origin: 'raw', ...on })[1];
  assert.deepEqual([middle.rate, middle.machines, Math.round(middle.fill * 100)], [middle.n * 5, middle.n * 7, 100]);
  for (const g of targets()) for (const origin of ['raw', 'ingots', 'parts'] as const) {
    let sizes;
    try { sizes = sizesOf({ good: g.id, origin, ...on }); } catch (e) { assert.ok(e instanceof GenerateError, `${g.fr} : ${(e as Error).message}`); continue; }
    assert.ok(sizes.length >= 1 && sizes.length <= 3, g.fr);
    assert.ok(sizes.every((s, i) => s.n >= 1 && s.rate > 0 && s.fill > 0 && s.fill <= 1 && (!i || (s.n > sizes[i - 1].n && s.machines > sizes[i - 1].machines))), g.fr);
  }
});

test('origine : lingots ou ingrédients reçus au lieu d\'être fabriqués', () => {
  const got = (origin: Origin) => Object.values(make('IronPlateReinforced', origin, 2).placed)[0].sources.map((s) => s.good).sort();
  assert.deepEqual([got('raw'), got('ingots'), got('parts')], [['OreIron'], ['IronIngot'], ['IronPlate', 'IronScrew']]);
  // Un lingot reste fabriqué quand c'est lui que l'on demande.
  assert.notEqual(choicesOf('IronIngot', 'ingots').IronIngot, 'ext');
});

test('format : terrain sur la trame, passages muraux, même résultat à chaque fois', () => {
  const o = { good: 'Rotor', origin: 'raw' as const, n: 2, copies: 1, ...on }, a = check(standardPlan(o)), b = standardPlan(o), f = a.plan.factory!;
  assert.deepEqual([f.w % MODULE, f.l % MODULE, f.floors], [0, 0, 1]);
  const io = Object.values(a.plan.items).filter((i) => i.io || i.src);
  assert.ok(io.length >= 2 && io.every((i) => i.t.startsWith('wall-')));
  const shape = (p: typeof a.plan) => Object.values(p.items).map((i) => [i.t, i.x, i.y, i.z, i.r].join()).sort();
  assert.deepEqual(shape(b.plan), shape(a.plan));
});

test('étages identiques : copies exactes, encore modifiables', () => {
  const o = make('IronPlateReinforced', 'ingots', 2, { copies: 3 }), f = o.plan.factory!;
  assert.deepEqual([f.floors, f.lines.map((l) => l.floor), new Set(f.lines.map((l) => l.id)).size, Object.keys(o.placed).length], [3, [0, 1, 2], 3, 3]);
  const shape = (i: number) => f.lines[i].ids.map((id) => o.plan.items[id]).filter(Boolean).map((k) => [k.t, k.x, k.y - i * f.height, k.z, k.r].join()).sort();
  assert.deepEqual([shape(1), shape(2)], [shape(0), shape(0)]);
  const next = check(rebuild(o.plan, { lines: [{ ...f.lines[1], goods: [{ good: 'IronPlateReinforced', rate: 5 }] }] }));
  assert.deepEqual(next.plan.factory!.lines[0].ids, f.lines[0].ids);
  // Une raffinerie demande des étages plus hauts.
  assert.ok(make('Plastic', 'raw', 2, { copies: 2 }).plan.factory!.height > 20);
});

/* Échantillon ; `STANDARD=1` à `8` pour tous les autres produits. */
const part = Number(process.env.STANDARD ?? 0), origins: Origin[] = ['raw', 'ingots', 'parts'];
const cases = targets().flatMap((g) => origins.map((origin) => ({ g, origin })));
const chosen = part ? cases.filter((_, i) => i % 8 === part - 1) : cases.filter((_, i) => i % 25 === 2);
test(`usines standard de ${chosen.length} produits`, () => {
  const failed: string[] = [], refused: string[] = [];
  for (const { g, origin } of chosen) {
    let sizes;
    try { sizes = sizesOf({ good: g.id, origin, ...on }); } catch { continue; }
    try { make(g.id, origin, sizes[0].n); } catch (e) {
      // Trop grande pour un terrain standard : un refus clair, permis seulement quand presque tout est fabriqué sur place.
      if (e instanceof GenerateError && /terrain standard/.test(e.message) && (origin !== 'parts' || g.id === 'Diamond')) refused.push(g.id);
      else failed.push(`${g.id} ${origin} ${sizes[0].machines} machines : ${(e as Error).message.slice(0, 200)}`);
    }
  }
  assert.deepEqual(failed, []);
  assert.ok(refused.length <= chosen.length / 5, `trop de refus : ${refused.join(', ')}`);
});
