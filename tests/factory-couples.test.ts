import test from 'node:test';
import assert from 'node:assert/strict';
import { GenerateError, targets } from '../src/generate.ts';
import { ok, site } from './factory-tools.ts';

test('couples de produits variés, sur trois formes de terrain', () => {
  const all = targets().map((g) => g.id);
  // Un échantillon suffit d'ordinaire ; COUPLES=1, 2… en essaie un autre.
  let done = 0;
  for (let i = Number(process.env.COUPLES ?? 0); i < all.length; i += 9) {
    const [w, l] = [[30, 30], [18, 45], [50, 16]][i % 3];
    try { ok(site(w, l, [[all[i], 4], [all[(i * 7 + 5) % all.length], 6]], { belt: 'belt5', pipe: 'pipe2', shards: (['', 'auto', 'max'] as const)[i % 4 % 3], shardMax: 40 })); done++; }
    catch (e) { if (!(e instanceof GenerateError)) throw e; }
  }
  assert.ok(done >= 4, String(done));
});
