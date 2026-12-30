import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.ts';
import { BUILDINGS, insetOf } from '../src/catalog.ts';
import { PASSAGES } from '../src/recipes.ts';

const item = (id: string, t: string, x: number, z: number, r = 0, y = 0): M.Item => ({ id, t, x, y, z, r });
const planOf = (...items: M.Item[]) => ({ ...M.emptyPlan(), items: Object.fromEntries(items.map((i) => [i.id, i])) });
const orthogonal = (p: M.V3[]) => p.every((k, i) => !i || Math.abs(k[0] - p[i - 1][0]) < 1e-6 || Math.abs(k[2] - p[i - 1][2]) < 1e-6);
const reverses = (p: M.V3[]) => p.some((k, i) => i > 1 && ((k[0] - p[i - 1][0]) * (p[i - 1][0] - p[i - 2][0]) + (k[2] - p[i - 1][2]) * (p[i - 1][2] - p[i - 2][2])) < -1e-6);

test('connecteurs dans l’emprise, à moins de 7 m de leur face', () => {
  for (const d of BUILDINGS.values()) for (const p of d.ports) {
    assert.ok(Math.abs(p.x) <= d.w / 2 && Math.abs(p.z) <= d.l / 2 && p.y <= d.h, d.id);
    const inset = insetOf(p, d.w, d.l);
    assert.ok(inset >= 0 && inset <= 7, `${d.id} ${inset}`);
  }
});

test('emprise tournée', () => {
  const b = M.boxOf(item('a', 'assembler', 0, 0, 1));
  assert.deepEqual([b.x1 - b.x0, b.z1 - b.z0], [16, 9]);
});

test('collisions : contact autorisé, chevauchement signalé, machine posée sur fondation', () => {
  assert.equal(M.analyse(planOf(item('a', 'constructor', 0, 0), item('b', 'constructor', 8, 0))).bad.size, 0);
  assert.equal(M.analyse(planOf(item('a', 'constructor', 0, 0), item('b', 'constructor', 7, 0))).bad.size, 2);
  assert.equal(M.analyse(planOf(item('a', 'constructor', 4, 4), item('f', 'foundation4', 4, 4))).bad.size, 0);
  // Une raffinerie (30 m) perce un plancher situé à 12 m ; un ascenseur a le droit.
  assert.equal(M.analyse(planOf(item('a', 'refinery', 4, 4), item('f', 'foundation1', 4, 4, 0, 12))).bad.size, 2);
  assert.equal(M.analyse(planOf({ ...item('a', 'lift', 4, 4), h: 20 }, item('f', 'foundation1', 4, 4, 0, 12))).bad.size, 0);
});

test('convoyeur : orthogonal, sans demi-tour, quelle que soit la disposition', () => {
  for (const [x, z] of [[0, 30], [20, 30], [20, 0], [-25, -30], [0, -30], [3, 13]])
    for (let r = 0; r < 4; r++) {
      const plan = planOf(item('a', 'constructor', 0, 0), item('b', 'constructor', x, z, r));
      const p = M.route(plan, { t: 'belt1', a: { b: 'a', port: 1 }, b: { b: 'b', port: 0 }, pts: [] }, []);
      assert.ok(orthogonal(p), `ortho ${x},${z},${r}`);
      if (z !== 13) assert.ok(!reverses(p), `demi-tour ${x},${z},${r} ${JSON.stringify(p)}`);
      assert.deepEqual(p[0], M.portWorld(plan.items.a, 1).p);
      assert.deepEqual(p.at(-1), M.portWorld(plan.items.b, 0).p);
    }
});

test('pente excessive signalée', () => {
  const plan = planOf();
  plan.lines.l = { id: 'l', t: 'belt1', a: { p: [0, 1, 0] }, b: { p: [4, 9, 0] }, pts: [] };
  assert.ok(M.analyse(plan).problems.some((p) => p.text.includes('pente')));
});

test('quatre rotations = identité, copie avec nouveaux identifiants', () => {
  const plan = M.examplePlan();
  let clip = M.extract(plan, new Set(Object.keys(plan.items)));
  const before = JSON.stringify(clip.items.map((i) => [i.x, i.z, i.r]));
  for (let i = 0; i < 4; i++) clip = M.transform(clip, 1, 8, 8, 0, 0, 0);
  assert.equal(JSON.stringify(clip.items.map((i) => [i.x + 0, i.z + 0, i.r])), before);
  const copy = M.withNewIds(clip), ids = new Set(copy.items.map((i) => i.id));
  assert.equal(copy.lines.length, Object.keys(plan.lines).length);
  for (const l of copy.lines) for (const e of [l.a, l.b]) assert.ok(M.isBuildingEnd(e) && ids.has(e.b));
});

test("l'exemple est sans problème et survit à l'export", () => {
  const plan = M.examplePlan();
  assert.deepEqual(M.analyse(plan).problems, []);
  assert.deepEqual(M.parsePlan(JSON.stringify(plan)), plan);
  assert.equal(M.missingFoundations(plan, M.analyse(plan), 0, 'foundation1').length, 0);
});

test('supprimer un bâtiment supprime ses lignes ; import invalide rejeté', () => {
  const plan = M.examplePlan(), n = Object.keys(plan.lines).length;
  M.remove(plan, new Set(['f0']));
  assert.equal(Object.keys(plan.lines).length, n - 2);
  assert.throws(() => M.parsePlan('{"a":1}'));
});

test('connecteurs relevés dans le jeu', () => {
  const at = (id: string) => BUILDINGS.get(id)!.ports.map((p) => [p.f, p.x, p.y, p.z]);
  assert.deepEqual(at('constructor'), [['in', 0, 1, -3], ['out', 0, 1, 3]]);
  assert.deepEqual(at('foundry')[2], ['out', -2, 1, 2.5]);
  assert.deepEqual(at('coal'), [['in', -2, 1, -11.5], ['in', 2, 1.75, -11.92]]);
  // Toutes les positions viennent du jeu ; l'ordre des connecteurs, enregistré dans les plans, ne doit pas changer.
  assert.deepEqual([...BUILDINGS.values()].filter((d) => d.ports.length && !d.measured && !PASSAGES.has(d.id)).map((d) => d.id), []);
  const order = (id: string) => BUILDINGS.get(id)!.ports.map((p) => `${p.m}:${p.f}`).join(' ');
  assert.equal(order('accelerator'), 'belt:in belt:in pipe:in belt:out');
  assert.equal(order('nuclear'), 'belt:in pipe:in belt:out');
  assert.equal(order('truck-fluid'), 'pipe:in pipe:in pipe:out pipe:out belt:in');
  assert.deepEqual(at('packager'), [['in', 0, 1, -3], ['in', 0, 3.75, -3.8], ['out', 0, 1, 3], ['out', 0, 3.75, 3.5]]);
  // La ligne part du connecteur et ne tourne qu'après avoir franchi la face (z = 5).
  const p = M.route(planOf(item('a', 'constructor', 0, 0)), { t: 'belt1', a: { b: 'a', port: 1 }, b: { p: [20, 1, 20] }, pts: [] }, []);
  assert.deepEqual(p[0], [0, 1, 3]);
  assert.ok(p[1][0] === 0 && p[1][2] >= 7);
});
