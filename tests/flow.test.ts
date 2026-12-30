import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { analyseFlow, fittingLine } from '../src/flow.ts';
import { goodName, powerOf, RECIPES } from '../src/recipes.ts';

type S = Partial<M.Item>;
/** nodes : id -> [type, réglages] ; links : "a.port>b.port:type". */
function plan(nodes: Record<string, [string, S?]>, links: string[]): M.Plan {
  const p = M.emptyPlan();
  Object.entries(nodes).forEach(([id, [t, s]], i) => (p.items[id] = { id, t, x: i * 100, y: 0, z: 0, r: 0, ...s }));
  links.forEach((l, i) => {
    const [, a, ap, b, bp, t] = l.match(/(\w+)\.(\d)>(\w+)\.(\d):(\w+)/)!;
    p.lines[`l${i}`] = { id: `l${i}`, t, a: { b: a, port: +ap }, b: { b, port: +bp }, pts: [] };
  });
  return p;
}
const near = (a: number, b: number, msg = '') => assert.ok(Math.abs(a - b) < 0.02, `${msg} ${a} ≠ ${b}`);
const src = (g: string, q: number): [string, S] => ['container', { src: { g, q } }];
const texts = (r: ReturnType<typeof analyseFlow>) => r.problems.map((p) => p.text).join(' | ');

test('recettes de référence', () => {
  assert.deepEqual(RECIPES.get('IngotIron')!.in, [['OreIron', 30]]);
  assert.deepEqual(RECIPES.get('burn_coal_Coal')!.in, [['Coal', 15], ['Water', 45]]);
});

test("l'exemple tourne à 100 %", () => {
  const r = analyseFlow(M.examplePlan());
  assert.equal(texts(r), '');
  for (const m of Object.values(r.machines)) near(m.eff, 1);
  near(r.balance.get('IronIngot')!.made, 120); near(r.balance.get('OreIron')!.ext, 120);
});

test("l'exemple en Mk.1 sature et bride la production ; l'adaptation corrige", () => {
  const p = M.examplePlan();
  for (const l of Object.values(p.lines)) l.t = 'belt1';
  let r = analyseFlow(p);
  near(r.balance.get('IronIngot')!.made, 60);
  assert.ok(r.saturated.size > 0 && texts(r).includes('120/min nécessaires'));
  for (const id of r.saturated) p.lines[id].t = fittingLine('belt', r.lines[id].ideal);
  r = analyseFlow(p);
  assert.equal(texts(r), ''); near(r.balance.get('IronIngot')!.made, 120);
});

test('répartiteur : parts égales, le refus de l’un profite aux autres', () => {
  const p = plan({ s: src('OreIron', 60), k: ['splitter'], a: ['smelter', { rec: 'IngotIron', clock: 0.5 }], b: ['container'], c: ['container'] },
    ['s.1>k.0:belt1', 'k.1>a.0:belt1', 'k.2>b.0:belt1', 'k.3>c.0:belt1']);
  const r = analyseFlow(p);
  near(r.lines.l1.total, 15); near(r.lines.l2.total, 22.5); near(r.lines.l3.total, 22.5);
});

test('groupeur : partage équitable et conservation quand la sortie sature', () => {
  const p = plan({ a: src('IronPlate', 60), b: src('IronPlate', 10), c: src('IronPlate', 60), m: ['merger'], o: ['container'] },
    ['a.1>m.0:belt1', 'b.1>m.1:belt1', 'c.1>m.2:belt1', 'm.3>o.0:belt1']);
  const r = analyseFlow(p);
  near(r.lines.l0.total + r.lines.l1.total + r.lines.l2.total, 60, 'conservation');
  near(r.lines.l1.total, 10); near(r.lines.l3.total, 60); near(r.lines.l3.ideal, 130);
});

test('mélange de deux objets sur une sortie saturée : rien ne se perd', () => {
  const p = plan({ a: src('IronPlate', 60), b: src('IronRod', 60), m: ['merger'], o: ['container'] }, ['a.1>m.0:belt1', 'b.1>m.1:belt1', 'm.3>o.0:belt1']);
  const r = analyseFlow(p);
  near(r.lines.l0.total + r.lines.l1.total, r.lines.l2.total); near(r.lines.l2.total, 60);
});

test('assembleuse : bridée par l’ingrédient le plus rare', () => {
  const r0 = RECIPES.get('IronPlateReinforced')!; // 30 plaques + 60 vis -> 5
  const p = plan({ a: src('IronPlate', 30), b: src('IronScrew', 15), x: ['assembler', { rec: r0.id }], o: ['container'] },
    ['a.1>x.0:belt1', 'b.1>x.1:belt1', 'x.2>o.0:belt1']);
  const r = analyseFlow(p);
  near(r.machines.x.eff, 0.25); near(r.lines.l2.total, 1.25);
  assert.ok(texts(r).includes(`manque ${goodName('IronScrew')}`));
});

test('mauvais objet signalé, y compris via un convoyeur mélangé', () => {
  const p = plan({ a: src('IronIngot', 30), b: src('CopperIngot', 30), m: ['merger'], x: ['constructor', { rec: 'IronPlate' }] },
    ['a.1>m.0:belt1', 'b.1>m.1:belt1', 'm.3>x.0:belt1']);
  assert.ok(texts(analyseFlow(p)).includes('inutile à sa recette : ' + goodName('CopperIngot')));
});

test('foreuse, pureté, cadence, chaîne fluide et sous-produit non évacué', () => {
  const p = plan({
    d: ['miner1', { rec: 'ext_miner1_OreIron', purity: 2 }], o: ['container'],
    w: ['oil', { purity: 0.5, clock: 0.5 }], x: ['refinery', { rec: 'Plastic' }], c: ['container'],
  }, ['d.0>o.0:belt2', 'w.0>x.1:pipe1', 'x.2>c.0:belt1']);
  const r = analyseFlow(p);
  near(r.lines.l0.total, 120); near(r.lines.l1.total, 30); near(r.lines.l2.total, 20);
  assert.ok(texts(r).includes(`${goodName('HeavyOilResidue')} non évacué`));
});

test('boucle : converge sans créer de matière', () => {
  const p = plan({ a: src('IronPlate', 60), m: ['merger'], k: ['splitter'], o: ['container'] },
    ['a.1>m.0:belt1', 'm.3>k.0:belt1', 'k.1>o.0:belt1', 'k.2>m.1:belt1']);
  const r = analyseFlow(p);
  assert.ok(r.lines.l2.total <= 60.02 && r.lines.l2.total <= r.lines.l0.total + 0.02, JSON.stringify([r.lines.l0.total, r.lines.l2.total]));
});

test('passage mural : transmet entre deux lignes, stocke ou fournit en bout de ligne', () => {
  const p = plan({ a: src('IronPlate', 100), k: ['splitter'], w: ['wall-belt'], m: ['assembler', { rec: 'IronPlateReinforced' }], o: ['floor-belt'], s: ['wall-belt', { src: { g: 'IronScrew', q: 60 } }] },
    ['a.1>k.0:belt2', 'k.1>w.0:belt2', 'w.1>m.0:belt1', 'k.2>o.0:belt2', 's.1>m.1:belt1']);
  const r = analyseFlow(p);
  // L'assembleuse ne prend que 30 plaques : le passage traversé n'absorbe pas le reste.
  near(r.lines.l1.total, 30); near(r.lines.l3.total, 70); near(r.machines.m.eff, 1);
});

test('puissance et import des réglages', () => {
  near(powerOf({ t: 'constructor', clock: 2.5 }), 4 * 2.5 ** 1.321928); near(powerOf({ t: 'coal', clock: 0.5 }), -37.5);
  const p = plan({ a: ['constructor', { rec: 'IngotIron', clock: 9 }], b: ['container', { src: { g: 'Water', q: 5 } }], c: ['constructor', { rec: 'IronRod' }] }, []);
  const q = M.parsePlan(JSON.stringify(p));
  assert.deepEqual([q.items.a.rec, q.items.a.clock, q.items.b.src, q.items.c.rec], [undefined, undefined, undefined, 'IronRod']);
});
