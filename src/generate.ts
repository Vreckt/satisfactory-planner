import { BUILDINGS, LINES } from './catalog.ts';
import { analyse, emptyPlan, insert, transform, withNewIds, type Clip, type End, type V3 } from './model.ts';
import { analyseFlow } from './flow.ts';
import { baseOf, builder, heightAt, typeFor } from './builder.ts';
import { footprint, layouts, share, staffing } from './compact.ts';
import { GOODS, goodName, powerOf, RECIPES, shardsFor, type Recipe } from './recipes.ts';

/** Valeur de choix : l'objet arrive de l'extérieur au lieu d'être fabriqué. */
export const EXTERNAL = 'ext';
export interface Options {
  good: string; rate: number;
  /** Objet -> identifiant de recette, ou EXTERNAL. */
  choices: Record<string, string>;
  belt: string; pipe: string;
  /** Regroupe les étapes et apports identiques, et cherche l'implantation la plus petite. */
  compact?: boolean;
  /** Éclats de charge permis par machine (0 à 3), pour tous les objets ou objet par objet. */
  boost?: number | Record<string, number>;
}
export interface Step {
  good: string; rate: number;
  /** Absent : apport extérieur. */
  recipe?: Recipe; /** Livraison d'un produit fini, déjà fabriqué par l'unique entrée de `inputs` (factory.ts). */ deliver?: boolean; /** Livraison vers d'autres blocs, par le haut, au lieu d'un stockage. */ up?: boolean; /** Éclats permis par machine ; `clock` dit combien servent vraiment. */ boost?: number; n: number; clock: number; inputs: Step[]; by: [string, number][];
}
export class GenerateError extends Error {}
export const MAX_MACHINES = 600;

/* ---------- Chaîne de production ---------- */

const RAW = new Set(['OreIron', 'OreCopper', 'Stone', 'Coal', 'OreGold', 'RawQuartz', 'Sulfur', 'OreBauxite', 'OreUranium', 'SAM', 'Water', 'LiquidOil', 'NitrogenGas']);

/** Recettes pouvant fournir un objet sans en consommer ; celles dont il est le produit principal d'abord. */
export function makersOf(good: string): Recipe[] {
  return [...RECIPES.values()].filter((r) => r.in.length && !r.id.startsWith('burn_') && r.out.some(([g]) => g === good) && !r.in.some(([g]) => g === good))
    .sort((a, b) => Number(a.out[0][0] !== good) - Number(b.out[0][0] !== good) || Number(a.alt) - Number(b.alt));
}
export function defaultChoice(good: string): string {
  if (RAW.has(good)) return EXTERNAL;
  const list = makersOf(good).filter((r) => !r.alt && r.out[0][0] === good && r.m !== 'converter' && !r.name.startsWith('Unpackage'));
  return (list.find((r) => r.name === GOODS.get(good)!.en) ?? list[0])?.id ?? EXTERNAL;
}
export const targets = () => [...GOODS.values()].filter((g) => !RAW.has(g.id) && makersOf(g.id).length)
  .sort((a, b) => a.fr.localeCompare(b.fr, 'fr'));

export function chain(good: string, rate: number, o: Pick<Options, 'choices' | 'boost'>, above: string[] = []): Step {
  const id = o.choices[good] ?? defaultChoice(good), recipe = RECIPES.get(id);
  const out = recipe?.out.find(([g]) => g === good);
  // Un objet nécessaire à sa propre fabrication est fourni de l'extérieur.
  if (!recipe || !out || above.includes(good)) return { good, rate, n: 0, clock: 1, inputs: [], by: [] };
  const boost = (typeof o.boost === 'object' ? o.boost[good] : o.boost) ?? 0;
  const { n, clock } = staffing(rate, out[1], boost), k = n * clock;
  return {
    good, rate, recipe, boost, n, clock,
    // Solides d'abord : leur distribution se fait au sol tant que possible.
    inputs: [...recipe.in].sort(([a], [b]) => Number(GOODS.get(a)!.fluid) - Number(GOODS.get(b)!.fluid))
      .map(([g, q]) => chain(g, q * k, o, [...above, good])),
    by: recipe.out.filter(([g]) => g !== good).map(([g, q]) => [g, q * k]),
  };
}
/** Parcourt chaque étape une fois, ingrédients d'abord, même si elle sert plusieurs autres étapes. */
export function walk(s: Step, f: (s: Step) => void, seen = new Set<Step>()) {
  if (seen.has(s)) return;
  seen.add(s);
  s.inputs.forEach((i) => walk(i, f, seen)); f(s);
}

/** Chaîne pour une ligne, et nombre de lignes identiques en parallèle pour respecter la capacité des convoyeurs. */
export function planChain(o: Options): { step: Step; copies: number } {
  if (!(o.rate > 0) || !Number.isFinite(o.rate)) throw new GenerateError('Indiquez une quantité supérieure à 0.');
  const cap = (g: string) => LINES.get(GOODS.get(g)!.fluid ? o.pipe : o.belt)!.rate!;
  for (let copies = 1; ;) {
    const step = chain(o.good, o.rate / copies, o, []);
    if (!step.recipe) throw new GenerateError('Choisissez une recette pour ce produit.');
    let load = 0;
    walk(step, (s) => {
      load = Math.max(load, s.rate / cap(s.good), ...s.by.map(([g, q]) => q / cap(g)));
      for (const i of s.inputs) load = Math.max(load, i.rate / cap(i.good));
    });
    if (load > 1 + 1e-6) { copies = Math.max(copies + 1, Math.ceil(copies * load - 1e-6)); continue; }
    const plan = o.compact ? share(step, cap) : step;
    let machines = 0;
    walk(plan, (s) => { machines += s.n; });
    if (machines * copies > MAX_MACHINES)
      throw new GenerateError(`Cette usine demanderait ${machines * copies} machines (maximum ${MAX_MACHINES}). Réduisez la quantité ou faites venir des composants de l'extérieur.`);
    return { step: plan, copies };
  }
}

export interface Tally { good: string; recipe?: Recipe; machines: number; rate: number; rows: number }
export function tally(step: Step, copies: number) {
  const steps = new Map<string, Tally>(), by = new Map<string, number>();
  let power = 0, shards = 0;
  walk(step, (s) => {
    const t = steps.get(s.good + !!s.recipe) ?? { good: s.good, recipe: s.recipe, machines: 0, rate: 0, rows: 0 };
    t.machines += s.n * copies; t.rate += s.rate * copies; t.rows++;
    steps.set(s.good + !!s.recipe, t);
    for (const [g, q] of s.by) by.set(g, (by.get(g) ?? 0) + q * copies);
    shards += shardsFor(s.clock) * s.n * copies;
    if (s.recipe) power += powerOf({ t: s.recipe.m, rec: s.recipe.id, clock: s.clock }) * s.n * copies;
  });
  return { steps: [...steps.values()].reverse(), by: [...by], power, shards };
}

/* ---------- Implantation ---------- */

/*
 * Une rangée de machines par étape, alignées à droite sur x = 0, empilées en z dans l'ordre ingrédients -> produit.
 * Chaque ingrédient a sa ligne de distribution derrière la rangée, superposées en hauteur (`heightAt`).
 * Les liaisons entre rangées passent à droite, dans des couloirs : les intervalles étant emboîtés,
 * donner un couloir plus extérieur aux liaisons englobantes suffit à éviter tout croisement.
 */
const FEED = 8, COLLECT = 6, ROW_GAP = 10, LANE0 = 5, LANE = 3;
interface Head { end: End; y: number; z: number; pts: V3[] }

function layout(root: Step): Clip {
  const { clip, add, link, toward } = builder();
  let last = -ROW_GAP;

  /** Pose une étape et ses ingrédients ; renvoie sa sortie et le couloir le plus extérieur utilisé. */
  function place(s: Step): Head & { lanes: number } {
    const fluid = GOODS.get(s.good)!.fluid;
    if (!s.recipe) {
      last += 7;
      const store = add(fluid ? 'buffer' : 'container', fluid ? -4 : -6, 0, last, 3, { src: { g: s.good, q: s.rate } });
      return { end: { b: store.id, port: 1 }, y: baseOf(fluid), z: last, pts: [], lanes: -1 };
    }
    const heads = s.inputs.map(place);
    const lane: number[] = [];
    let lanes = -1;
    for (let j = heads.length - 1; j >= 0; j--) { lane[j] = lanes + 1; lanes = Math.max(lane[j], heads[j].lanes); }

    const def = BUILDINGS.get(s.recipe.m)!, pitch = Math.ceil(def.w) + 1;
    const zIn = last + ROW_GAP, zMachine = zIn + FEED + def.l / 2, zOut = zIn + FEED + def.l + COLLECT;
    last = zOut;
    // Machines de droite à gauche.
    const machines = Array.from({ length: s.n }, (_, i) =>
      add(def.id, -Math.ceil(def.w / 2) - i * pitch, 0, zMachine, 0, { rec: s.recipe!.id, ...(s.clock !== 1 && { clock: s.clock }) }));
    const ports = (f: 'in' | 'out', g: string) => def.ports.map((p, i) => ({ p, i })).filter(({ p }) => p.f === f && p.m === (GOODS.get(g)!.fluid ? 'pipe' : 'belt'));

    const taken = { belt: 0, pipe: 0 };
    s.inputs.forEach((input, k) => {
      const wet = GOODS.get(input.good)!.fluid, y = heightAt(k, wet), x = LANE0 + LANE * lane[k];
      const port = ports('in', input.good)[taken[wet ? 'pipe' : 'belt']++];
      const main = typeFor(input.good, input.rate), feed = typeFor(input.good, input.rate / s.n);
      let { end, pts } = heads[k];
      // Rejoindre le couloir dès la sortie de la rangée, sans longer les rangées suivantes.
      if (pts.length) pts = [...pts, [x, heads[k].y, heads[k].z]];
      if (wet) pts = [...pts, [x, heads[k].y, zIn - 8], [x, y, zIn - 4]];
      else if (k) {
        const lift = add('lift', x, 0, zIn - 4, 0, { h: y + 1 });
        link(main, end, { b: lift.id, port: 0 }, pts);
        end = { b: lift.id, port: 1 }; pts = [];
      } else pts = [...pts, [x, y, zIn - 5]];

      machines.forEach((m, i) => {
        const px = m.x + port.p.x, final = i === s.n - 1;
        let type = feed;
        if (final) { pts = [...pts, [px, y, zIn], ...(wet ? [[px, y, zIn + 2] as V3] : [])]; if (s.n === 1) type = main; }
        else {
          const split = add(wet ? 'junction' : 'splitter', px, y - baseOf(wet), zIn, 1);
          link(main, end, toward(split, 1, 0), pts);
          end = toward(split, 0, 1); pts = [];
          if (!wet && k) end = drop(end, px, y, type);
          link(type, end, { b: m.id, port: port.i });
          end = toward(split, -1, 0);
          return;
        }
        if (!wet && k) { end = drop(end, px, y, type, pts); pts = []; }
        link(type, end, { b: m.id, port: port.i }, pts);
      });
    });
    /** Ascenseur descendant vers une machine. */
    function drop(from: End, x: number, y: number, type: string, pts: V3[] = []): End {
      const lift = add('lift', x, 0, zIn + 5, 0, { h: y + 1, down: true });
      link(type, from, { b: lift.id, port: 0 }, pts);
      return { b: lift.id, port: 1 };
    }

    const hasBelt = s.recipe.out.some(([g]) => !GOODS.get(g)!.fluid);
    /** Regroupe la production d'un objet vers la droite (dir = 1) ou la gauche (-1). */
    const collect = (g: string, total: number, dir: 1 | -1): Head => {
      const wet = GOODS.get(g)!.fluid, y = heightAt(wet && hasBelt ? 1 : 0, wet);
      const port = ports('out', g)[0], order = dir === 1 ? [...machines].reverse() : machines;
      const main = typeFor(g, total), single = typeFor(g, total / s.n);
      let end: End = { b: order[0].id, port: port.i }, pts: V3[] = [[order[0].x + port.p.x, y, zOut]];
      order.slice(1).forEach((m, i) => {
        const join = add(wet ? 'junction' : 'merger', m.x + port.p.x, y - baseOf(wet), zOut, dir === 1 ? 3 : 1);
        link(i ? main : single, end, toward(join, -dir, 0), pts);
        link(single, { b: m.id, port: port.i }, toward(join, 0, -1));
        end = toward(join, dir, 0); pts = [];
      });
      return { end, y, z: zOut, pts };
    };
    for (const [g, q] of s.by) {
      const h = collect(g, q, -1), left = machines[s.n - 1].x - def.w / 2;
      const store = add(GOODS.get(g)!.fluid ? 'buffer' : 'container', Math.floor(left) - 14, 0, zOut, 1, { label: `${goodName(g)} (surplus)`.slice(0, 40) });
      link(typeFor(g, q), h.end, { b: store.id, port: 0 }, h.pts);
    }
    return { ...collect(s.good, s.rate, 1), lanes };
  }

  const head = place(root), wet = GOODS.get(root.good)!.fluid;
  const store = add(wet ? 'buffer' : 'container', 12, 0, head.z, 3, { label: goodName(root.good).slice(0, 40) });
  link(typeFor(root.good, root.rate), head.end, { b: store.id, port: 0 }, head.pts);
  return clip;
}

/** Implantation resserrée la plus petite qui passe tous les contrôles ; à défaut, l'implantation simple. */
function tight(step: Step): Clip {
  for (const { clip } of layouts(step).slice(0, 8)) {
    const plan = emptyPlan();
    insert(plan, clip);
    if (!analyse(plan).problems.length && !analyseFlow(plan).problems.length) return clip;
  }
  return layout(step);
}

/** Usine complète, posée au niveau 0. */
export function generate(o: Options): Clip {
  const { step, copies } = planChain(o);
  const out: Clip = { items: [], lines: [] };
  // Toutes les lignes parallèles sont identiques : la recherche n'est faite qu'une fois.
  const model = o.compact ? tight(step) : null;
  let x = 0;
  for (let i = 0; i < copies; i++) {
    const c = model ? withNewIds(model) : layout(step);
    let lo: number, hi: number;
    if (model) { const b = footprint(c); lo = b.x0; hi = b.x1 + 1; }
    else {
      const xs = [...c.items.map((k) => k.x), ...c.lines.flatMap((l) => l.pts.map((p) => p[0]))];
      // Marge : demi-largeur de la plus grande machine, plus un passage.
      lo = Math.min(...xs) - 14; hi = Math.max(...xs) + 14;
    }
    const moved = transform(c, 0, 0, 0, Math.ceil(x - lo), 0, 0);
    x += Math.ceil(hi - lo);
    out.items.push(...moved.items); out.lines.push(...moved.lines);
  }
  return out;
}
