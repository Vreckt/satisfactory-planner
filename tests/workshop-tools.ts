import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { analyseFlow } from '../src/flow.ts';
import { rebuild, type Change, type Outcome } from '../src/workshop.ts';
import { dryPipes } from '../src/pumps.ts';
import { doorsOf, floorY, isLift } from '../src/links.ts';

export const line = (id: string, floor: number, goods: [string, number][], more: Partial<M.Production> = {}): M.Production =>
  ({ id, name: id, floor, goods: goods.map(([good, rate]) => ({ good, rate })), avail: {}, choices: {}, belt: 'belt3', pipe: 'pipe1', priority: false, shrink: true, shards: '', enter: 'floor', leave: 'floor', ids: [], ...more });
export const plant = (w: number, l: number, floors = 1, more: Partial<M.Factory> = {}): NonNullable<Change['factory']> => ({ w, l, x: 0, y: 0, z: 0, floors, height: 20, slab: 'used', ...more });

/** Applique la modification, puis vérifie toute l'usine. */
export function apply(plan: M.Plan, change: Change, linked = true) {
  const before = JSON.stringify(plan), out = rebuild(plan, change);
  assert.equal(JSON.stringify(plan), before, 'plan reçu modifié');
  return check(out, linked);
}
/** Vérifie toute une usine. */
export function check(out: Outcome, linked = true) {
  const p = out.plan, f = p.factory!;
  const geo = M.analyse(p), flow = analyseFlow(p), texts = [...geo.problems, ...flow.problems].map((k) => k.text);
  assert.deepEqual(texts.slice(0, 4), []);
  if (linked) {
    assert.deepEqual(out.notes, []);
    assert.deepEqual(dryPipes(p).filter((l) => f.links.includes(l.id)), [], 'liaison sans pression');
  }
  const ids = [...f.lines.flatMap((l) => l.ids), ...f.stocks.flatMap((k) => k.ids)];
  assert.equal(new Set([...ids, ...f.slabs, ...f.links]).size, ids.length + f.slabs.length + f.links.length, 'élément inscrit deux fois');
  assert.ok([...ids, ...f.slabs, ...f.links].every((i) => p.items[i] || p.lines[i]), 'élément absent');
  const land = { x0: f.x, x1: f.x + f.w * 8, z0: f.z, z1: f.z + f.l * 8 };
  for (const l of f.lines) for (const id of l.ids) if (p.items[id] && !isLift(p.items[id])) {
    const b = M.boxOf(p.items[id]);
    assert.ok(b.x0 >= land.x0 && b.x1 <= land.x1 && b.z0 >= land.z0 && b.z1 <= land.z1, `${l.name} dépasse du terrain`);
    assert.ok(b.y0 >= floorY(f, l.floor) - 0.01 && (l.floor === f.floors - 1 || b.y1 <= floorY(f, l.floor + 1) - 0.99), `${l.name} dépasse de son étage`);
  }
  // Chaque stock de produits reçoit ce qui lui est promis.
  if (linked) for (const k of f.stocks) if (k.way === 'out') for (const d of doorsOf(p, k, 'in')) if (k.auto) {
    const got = Object.values(p.lines).filter((l) => 'b' in l.b && l.b.b === d.id).reduce((n, l) => n + (flow.lines[l.id].goods.get(k.good) ?? 0), 0);
    assert.ok(isLift(d) && got >= d.io!.q * 0.998, `stock de ${k.good} : ${got} au lieu de ${d.io!.q}`);
  }
  // Une liaison apporte vraiment ce que la ligne consomme.
  if (linked) for (const l of f.lines) for (const [g, a] of Object.entries(l.avail)) if (a.from) {
    const doors = doorsOf(p, l, 'in', g);
    assert.ok(doors.length > 0, `${l.name} : pas d'arrivée de ${g}`);
    for (const d of doors) {
      assert.ok(isLift(d) && !d.src, `${l.name} : ${g} non relié`);
      const got = Object.values(p.lines).filter((k) => 'b' in k.b && k.b.b === d.id).reduce((n, k) => n + (flow.lines[k.id].goods.get(g) ?? 0), 0);
      assert.ok(got >= d.io!.q * 0.998, `${l.name} : ${g} ${got} au lieu de ${d.io!.q}`);
    }
  }
  assert.deepEqual(JSON.parse(JSON.stringify(M.parsePlan(JSON.stringify(p)))), JSON.parse(JSON.stringify(p)), 'enregistrement infidèle');
  return out;
}
