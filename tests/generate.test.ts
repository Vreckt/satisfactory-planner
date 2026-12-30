import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { analyseFlow } from '../src/flow.ts';
import { areaOf, footprint, layouts } from '../src/compact.ts';
import { EXTERNAL, generate, GenerateError, makersOf, planChain, tally, targets, type Options } from '../src/generate.ts';

const opts = (good: string, rate: number, choices: Record<string, string> = {}): Options => ({ good, rate, choices, belt: 'belt6', pipe: 'pipe2' });
/** Génère, puis passe l'usine aux contrôles de l'éditeur. */
function check(o: Options) {
  const plan = M.emptyPlan();
  M.insert(plan, generate(o));
  const geo = M.analyse(plan).problems.map((p) => p.text), r = analyseFlow(plan);
  const b = r.balance.get(o.good)!;
  return { plan, problems: [...geo, ...r.problems.map((p) => p.text)], net: b.made - b.used };
}
const ok = (o: Options) => {
  const r = check(o), id = `${o.good} ${o.rate} ${JSON.stringify(o.choices)}`;
  assert.deepEqual(r.problems.slice(0, 4), [], id);
  assert.ok(Math.abs(r.net / o.rate - 1) < 0.002 || r.net > o.rate, `${id} : ${r.net}`);
  return r;
};

test('plaque renforcée : effectifs exacts', () => {
  const { step, copies } = planChain(opts('IronPlateReinforced', 20));
  const t = Object.fromEntries(tally(step, copies).steps.map((s) => [s.good, s]));
  assert.equal(t.IronPlateReinforced.machines, 4);
  assert.equal(t.IronPlate.machines, 6);
  assert.equal(t.IronScrew.machines, 6);
  assert.ok(Math.abs(t.OreIron.rate - 240) < 0.01);
  ok(opts('IronPlateReinforced', 20));
});

test('tous les produits, recettes par défaut, sans aucun problème', () => {
  let done = 0;
  for (const g of targets()) for (const rate of [1, 25]) {
    const o = opts(g.id, rate);
    if (!planChainOk(o)) continue;
    ok(o); done++;
  }
  assert.ok(done > 120, String(done));
});

test('chaque recette, isolée, en une et plusieurs machines', () => {
  let done = 0;
  for (const g of targets()) for (const r of makersOf(g.id)) {
    const choices: Record<string, string> = Object.fromEntries(r.in.map(([i]) => [i, EXTERNAL]));
    choices[g.id] = r.id;
    const per = r.out.find(([i]) => i === g.id)![1];
    for (const n of [0.4, 1, 2, 5.5]) { ok(opts(g.id, per * n, choices)); done++; }
  }
  assert.ok(done > 900, String(done));
});

test('convoyeurs lents : plusieurs lignes en parallèle, capacité respectée', () => {
  const o = { ...opts('IronPlateReinforced', 20), belt: 'belt1', pipe: 'pipe1' };
  assert.ok(planChain(o).copies > 1);
  const { plan } = ok(o);
  assert.ok(Object.values(plan.lines).every((l) => l.t === 'belt1'));
});

test('éclats de charge : moins de machines, même production', () => {
  for (const [good, rate] of [['IronPlateReinforced', 20], ['Motor', 10], ['Plastic', 100]] as const) {
    const count = (boost: number) => { const { step, copies } = planChain({ ...opts(good, rate), boost }), t = tally(step, copies); return { n: t.steps.reduce((s, k) => s + k.machines, 0), shards: t.shards, power: t.power }; };
    assert.equal(count(0).shards, 0);
    assert.ok(count(3).n < count(1).n && count(1).n < count(0).n, good);
    assert.ok(count(3).shards > 0 && count(3).power > count(0).power, good);
    for (const boost of [1, 2, 3]) for (const compact of [false, true])
      assert.ok(Object.values(ok({ ...opts(good, rate), boost, compact }).plan.items).every((i) => (i.clock ?? 1) <= 1 + boost / 2), good);
  }
});

test('composant extérieur, demandes impossibles', () => {
  const { step } = planChain(opts('Computer', 5, { CircuitBoard: EXTERNAL, Cable: EXTERNAL, Plastic: EXTERNAL }));
  assert.ok(step.inputs.every((i) => !i.recipe));
  assert.throws(() => planChain(opts('IronPlate', 0)), GenerateError);
  assert.throws(() => planChain(opts('IronPlate', 1e6)), GenerateError);
});

test('étape remplacée par une entrée : lingots, puis barres', () => {
  const made = (choices: Record<string, string>) => {
    const { step, copies } = planChain(opts('IronPlateReinforced', 20, choices));
    return Object.fromEntries(tally(step, copies).steps.map((s) => [s.good, s.machines]));
  };
  const noIngot = made({ IronIngot: EXTERNAL });
  assert.equal(noIngot.IronIngot, 0); assert.equal(noIngot.OreIron, undefined); assert.ok(noIngot.IronRod > 0);
  const neither = made({ IronIngot: EXTERNAL, IronRod: EXTERNAL });
  assert.equal(neither.IronRod, 0); assert.ok(neither.IronScrew > 0);
  for (const compact of [false, true]) ok({ ...opts('IronPlateReinforced', 20, { IronIngot: EXTERNAL, IronRod: EXTERNAL }), compact });
});

/** Les implantations proposées doivent être valides d'elles-mêmes : le repli sur l'implantation simple masquerait un défaut. */
function okCompact(o: Options) {
  const { step } = planChain({ ...o, compact: true });
  const plan = M.emptyPlan();
  M.insert(plan, layouts(step)[0].clip);
  const texts = [...M.analyse(plan).problems, ...analyseFlow(plan).problems].map((p) => p.text);
  assert.deepEqual(texts.slice(0, 4), [], `${o.good} ${o.rate} ${JSON.stringify(o.choices)}`);
  ok({ ...o, compact: true });
}

test('optimisé : tous les produits, sans aucun problème', () => {
  let done = 0;
  for (const g of targets()) for (const rate of [1, 25]) {
    const o = opts(g.id, rate);
    if (!planChainOk(o)) continue;
    okCompact(o); done++;
  }
  assert.ok(done > 120, String(done));
});

test('optimisé : chaque recette, isolée', () => {
  for (const g of targets()) for (const r of makersOf(g.id)) {
    const choices: Record<string, string> = Object.fromEntries(r.in.map(([i]) => [i, EXTERNAL]));
    choices[g.id] = r.id;
    for (const n of [0.4, 2, 5.5]) okCompact(opts(g.id, r.out.find(([i]) => i === g.id)![1] * n, choices));
  }
});

test('optimisé : une seule entrée par objet, moins de place, capacité respectée', () => {
  for (const [good, rate] of [['IronPlateReinforced', 20], ['Motor', 10], ['Computer', 5], ['ModularFrameHeavy', 2]] as const) {
    const o = opts(good, rate), before = generate(o), after = generate({ ...o, compact: true });
    const goods = after.items.flatMap((i) => (i.src ? [i.src.g] : []));
    assert.equal(new Set(goods).size, goods.length, good);
    assert.ok(areaOf(footprint(after)) < 0.8 * areaOf(footprint(before)), good);
  }
  const slow = { ...opts('IronPlateReinforced', 20), belt: 'belt1', pipe: 'pipe1', compact: true };
  assert.ok(Object.values(ok(slow).plan.lines).every((l) => l.t === 'belt1'));
  for (const good of ['Motor', 'Computer']) okCompact({ ...opts(good, 5), belt: 'belt2', pipe: 'pipe1' });
});

function planChainOk(o: Options) {
  try { planChain(o); return true; } catch (e) { if (e instanceof GenerateError) return false; throw e; }
}
