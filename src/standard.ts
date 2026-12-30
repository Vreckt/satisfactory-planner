import { BUILDINGS, FOUNDATION, LINES } from './catalog.ts';
import { boxOf, emptyPlan, insert, STOREY, transform, uid, union, type Plan, type Production } from './model.ts';
import { chain, EXTERNAL, GenerateError, MAX_MACHINES, targets, walk } from './generate.ts';
import { recipeFor } from './factory.ts';
import { GOODS, goodName, RECIPES } from './recipes.ts';
import { newFactory, newLine, rebuild, reply, type Change, type Outcome, type Reply } from './workshop.ts';

/*
 * Usines standard : un produit, une taille, et tout le reste est décidé ici, toujours de la même façon.
 *  - quantité : un nombre entier de machines finales, choisi pour que toutes les étapes tournent au plus près de 100 % ;
 *  - terrain : le plus petit dont les côtés sont des multiples de `MODULE` fondations ;
 *  - ressources par les murs du haut ou de gauche, produits par celui du bas ;
 *  - étages identiques, un module par étage.
 */

/** Trame du terrain, en fondations : 32 m, le côté du concepteur de plans Mk.1. */
export const MODULE = 4;
const MAX_SIDE = 40;
/** Terrains revérifiés juste en dessous de celui que donne la dichotomie. */
const NEAR = 4;
/** Ce que le module reçoit : minerais, lingots, ou directement les ingrédients du produit. */
export type Origin = 'raw' | 'ingots' | 'parts';
export interface Standard { good: string; origin: Origin; /** Nombre de machines qui fabriquent le produit fini. */ n: number; copies: number; belt: string; pipe: string }
export interface Size { n: number; rate: number; machines: number; /** Part de la capacité des machines réellement utilisée, de 0 à 1. */ fill: number }

export const isIngot = (g: string) => goodName(g).startsWith('Lingot');

export function choicesOf(good: string, origin: Origin): Record<string, string> {
  const own = recipeFor(good, {});
  if (!own) throw new GenerateError(`${goodName(good)} ne peut pas être fabriqué.`);
  const away = origin === 'raw' ? [] : origin === 'ingots' ? targets().map((g) => g.id).filter(isIngot) : RECIPES.get(own)!.in.map(([g]) => g);
  return { ...Object.fromEntries(away.map((g) => [g, EXTERNAL])), [good]: own };
}

/** Machines et débits pour une seule machine finale, en fractions : tout le reste en est un multiple. */
function unit(good: string, origin: Origin) {
  const choices = choicesOf(good, origin), per = RECIPES.get(choices[good])!.out.find(([g]) => g === good)![1], K = 1000;
  const machines = new Map<string, number>(), flows = new Map<string, number>([[good, per]]);
  // Pour mille machines : la cadence minimale de 1 % ne fausse alors plus rien.
  walk(chain(good, per * K, { choices }), (s) => {
    if (s.recipe) machines.set(s.good, (machines.get(s.good) ?? 0) + s.rate / K / s.recipe.out.find(([g]) => g === s.good)![1]);
    else flows.set(s.good, (flows.get(s.good) ?? 0) + s.rate / K);
  });
  return { per, machines: [...machines.values()], flows: [...flows] };
}

/** Une à trois tailles : pour chacune, la quantité qui laisse le moins de machines tourner au ralenti. */
export function sizesOf(o: Pick<Standard, 'good' | 'origin' | 'belt' | 'pipe'>): Size[] {
  const u = unit(o.good, o.origin);
  const at = (n: number): Size => {
    const used = u.machines.reduce((a, m) => a + m * n, 0), machines = u.machines.reduce((a, m) => a + Math.max(1, Math.ceil(m * n - 1e-4)), 0);
    return { n, rate: Math.round(u.per * n * 1e4) / 1e4, machines, fill: Math.min(1, used / machines) };
  };
  /** Chaque ressource, et le produit, tiennent sur une seule ligne. */
  const single = (n: number) => u.flows.every(([g, q]) => q * n <= LINES.get(GOODS.get(g)!.fluid ? o.pipe : o.belt)!.rate! + 1e-6);
  const least = at(1).machines, out: Size[] = [];
  if (least > MAX_MACHINES) throw new GenerateError(`Cette usine demanderait au moins ${least} machines (maximum ${MAX_MACHINES}). Faites venir les lingots ou les ingrédients de l'extérieur.`);
  let n = 1;
  for (const top of [Math.max(10, least), Math.max(25, least * 1.5), Math.max(50, least * 2)]) {
    const list: Size[] = [];
    for (; at(n).machines <= Math.min(top, MAX_MACHINES); n++) list.push(at(n));
    const plain = list.filter((s) => single(s.n));
    // À remplissage égal, la plus grande : c'est elle qui distingue les trois tailles.
    // Une seule machine dépasse déjà une ligne : la plus petite quantité, qui a le plus de chances de tenir.
    const best = plain.length ? plain.reduce((a, b) => (a.fill > b.fill + 1e-3 ? a : b)) : out.length ? null : list[0];
    if (best) out.push(best);
  }
  return out;
}

/** Terrains standard, du plus petit au plus grand ; à surface égale, le plus carré. */
const lands = (() => {
  const out: [number, number][] = [];
  for (let w = MODULE; w <= MAX_SIDE; w += MODULE) for (let l = MODULE; l <= MAX_SIDE; l += MODULE) if (Math.max(w, l) <= 2 * Math.min(w, l)) out.push([w, l]);
  return out.sort((a, b) => a[0] * a[1] - b[0] * b[1] || Math.abs(a[0] - a[1]) - Math.abs(b[0] - b[1]) || a[0] - b[0]);
})();

/** Usine complète, dans un plan neuf. */
export function standardPlan(o: Standard): Outcome {
  if (!(o.n >= 1) || !(o.copies >= 1)) throw new GenerateError('Indiquez une taille et un nombre d\'étages.');
  const u = unit(o.good, o.origin), choices = choicesOf(o.good, o.origin);
  const line: Production = { ...newLine(newFactory(), 0, uid()), name: goodName(o.good).slice(0, 40), goods: [{ good: o.good, rate: Math.round(u.per * o.n * 1e4) / 1e4 }], choices, belt: o.belt, pipe: o.pipe, shrink: false, enter: 'wall', leave: 'wall' };
  // Aucune implantation n'est plus petite que ses machines : inutile d'essayer ces terrains.
  let floor = 0;
  walk(chain(o.good, line.goods[0].rate, { choices }), (s) => { if (s.recipe) { const d = BUILDINGS.get(s.recipe.m)!; floor += Math.floor(s.n * s.clock + 1e-6) * d.w * d.l; } });
  const fits = lands.filter(([w, l]) => w * l * FOUNDATION ** 2 >= floor), tried = new Map<number, Outcome | string>();
  const attempt = (i: number): Outcome | null => {
    if (!tried.has(i)) {
      const [w, l] = fits[i];
      try { tried.set(i, rebuild(emptyPlan(), { factory: { w, l }, lines: [line] })); }
      catch (e) { if (!(e instanceof GenerateError)) throw e; tried.set(i, e.message); }
    }
    const r = tried.get(i)!;
    return typeof r === 'string' ? null : r;
  };
  // Le plus grand d'abord : s'il ne suffit pas, aucun ne suffira. Puis par dichotomie, bien plus rapide que de tout essayer.
  let hi = fits.length - 1, lo = -1;
  if (hi < 0 || !attempt(hi)) throw new GenerateError(`${goodName(o.good)} : cette usine ne tient pas sur un terrain standard, même de ${MAX_SIDE} × ${MAX_SIDE} fondations. Choisissez une taille plus petite, un convoyeur plus rapide, ou faites venir les lingots ou les ingrédients.`);
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (attempt(mid)) hi = mid; else lo = mid; }
  // Un terrain un peu plus petit, mais d'une autre forme, convient parfois.
  for (let i = hi - 1, end = Math.max(0, hi - NEAR); i >= end; i--) if (attempt(i)) hi = i;
  const out = attempt(hi)!;
  const name = `${goodName(o.good)} ${line.goods[0].rate * o.copies}/min`.replace('.', ',');
  out.plan.name = name;
  return o.copies > 1 ? { ...stack(out, line.id, o.copies), also: [] } : out;
}

/** Travail confié à la tâche de fond : modifier une usine, ou en créer une standard. */
export type Job = { plan: Plan; change: Change } | { standard: Standard };
export function answerJob(job: Job): Reply {
  if (!('standard' in job)) return reply(job.plan, job.change);
  try { return standardPlan(job.standard); } catch (e) { if (!(e instanceof GenerateError)) console.error(e); return { error: (e as Error).message }; }
}

/** Empile des copies exactes du module, une par étage. */
function stack(one: Outcome, id: string, copies: number): Outcome {
  const plan: Plan = structuredClone(one.plan), f = plan.factory!, first = f.lines.find((l) => l.id === id)!, placed = { ...one.placed };
  const items = first.ids.map((i) => plan.items[i]).filter(Boolean), lines = first.ids.map((i) => plan.lines[i]).filter(Boolean);
  const top = union(items.map(boxOf))!.y1 - f.y;
  // Un mètre libre sous le plafond, et des murs de 4 m.
  f.height = Math.max(STOREY, Math.ceil((top + 1) / 4) * 4); f.floors = copies;
  first.name = `${first.name.slice(0, 36)} 1`;
  for (let i = 1; i < copies; i++) {
    const names = new Map(first.ids.map((k) => [k, uid()])), end = <T extends object>(e: T): T => ('b' in e ? { ...e, b: names.get(e.b as string)! } : e);
    const clip = transform({ items, lines }, 0, 0, 0, 0, i * f.height, 0);
    insert(plan, { items: clip.items.map((k) => ({ ...k, id: names.get(k.id)! })), lines: clip.lines.map((k) => ({ ...k, id: names.get(k.id)!, a: end(k.a), b: end(k.b) })) });
    const l: Production = { ...structuredClone(first), id: uid(), name: `${first.name.slice(0, -2)} ${i + 1}`, floor: i, ids: [...names.values()] };
    f.lines.push(l); placed[l.id] = one.placed[id];
  }
  // Sans ligne à refaire : seulement le sol des nouveaux étages.
  const out = rebuild(plan, {});
  return { ...out, placed };
}
