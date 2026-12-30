import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { analyseFlow } from '../src/flow.ts';
import { shardsFor, STORES } from '../src/recipes.ts';
import { limitOf, planFactory } from '../src/factory.ts';

export const site = (w: number, l: number, goods: [string, number][], more: Partial<M.Site> = {}): M.Site =>
  ({ w, l, x: 0, y: 0, z: 0, goods: goods.map(([good, rate]) => ({ good, rate })), avail: {}, choices: {}, belt: 'belt3', pipe: 'pipe1', priority: false, shrink: true, shards: '', enter: '', leave: '', ids: [], ...more });
export const TWO: [string, number][] = [['IronPlateReinforced', 10], ['Rotor', 5]];

/** Génère, puis vérifie tout ce que le résultat annonce. */
export function ok(s: M.Site) {
  const r = planFactory(s), plan = M.emptyPlan();
  M.insert(plan, r.clip);
  const geo = M.analyse(plan), flow = analyseFlow(plan), name = JSON.stringify(s.goods) + `${s.w}×${s.l}`;
  assert.deepEqual([...geo.problems, ...flow.problems].map((p) => p.text).slice(0, 4), [], name);
  const box = M.union([...r.clip.items.map(M.boxOf), ...Object.values(geo.paths).flat().map(([x, y, z]) => ({ x0: x, x1: x, y0: y, y1: y, z0: z, z1: z }))])!;
  assert.ok(box.x0 >= 0 && box.z0 >= 0 && box.x1 <= s.w * 8 && box.z1 <= s.l * 8, `${name} : dépasse du terrain`);
  // Arrivées et départs du genre demandé ; un trou mural est sur un bord du terrain, tourné vers l'intérieur.
  for (const i of r.clip.items) if (STORES.has(i.t)) {
    const door = i.src ? s.enter : s.leave;
    assert.ok(door ? i.t.startsWith(door) : ['container', 'buffer'].includes(i.t), `${name} : ${i.t}`);
    if (door === 'wall') {
      const f = M.portWorld(i, i.src ? 0 : 1), p = [f.p[0], f.p[2]], edge = f.dir!.x ? p[0] - (f.dir!.x > 0 ? s.w * 8 : 0) : p[1] - (f.dir!.z > 0 ? s.l * 8 : 0);
      assert.ok(Math.abs(edge) < 1e-6, `${name} : trou mural à ${edge} m du bord`);
    }
  }
  // Ce qui arrive réellement dans les stockages de sortie.
  for (const g of r.goods) {
    let got = 0;
    for (const i of r.clip.items) if (!i.src && STORES.has(i.t))
      for (const l of r.clip.lines) if ('b' in l.b && l.b.b === i.id) got += flow.lines[l.id].goods.get(g.good) ?? 0;
    assert.ok(got >= g.rate * 0.998, `${name} : ${g.good} ${got} au lieu de ${g.rate}`);
    assert.ok(g.rate <= g.asked + 1e-9 && (g.rate > g.asked - 1e-6 || g.why.length), name);
  }
  const shards = r.clip.items.reduce((n, i) => n + shardsFor(i.clock), 0);
  assert.equal(shards, r.shards, name);
  assert.equal(r.clip.items.filter((i) => i.rec).length, r.machines, name);
  assert.ok(shards <= (s.shards ? s.shardMax ?? Infinity : 0), `${name} : ${shards} éclats`);
  for (const c of r.sources) {
    assert.ok(c.need <= limitOf(c.good, s) * 1.001, `${name} : trop de ${c.good}`);
    assert.ok(c.entries <= (s.avail[c.good]?.n ?? Infinity), name);
  }
  return r;
}
