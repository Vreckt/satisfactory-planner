import { BUILDINGS, FOUNDATION, LINES } from './catalog.ts';
import { analyse, boxOf, emptyPlan, insert, rot, transform, union, withNewIds, type Box, type Clip, type Door, type End, type Rules as Asked, type Side, type Site, type V3 } from './model.ts';
import { analyseFlow } from './flow.ts';
import { baseOf, builder, doorFor, draftId, heightAt, isWet, typeFor } from './builder.ts';
import { foldable, layouts, pitchOf, shareAll, type Inlet, type Layout } from './compact.ts';
import { chain, EXTERNAL, GenerateError, makersOf, defaultChoice, MAX_MACHINES, walk, type Step } from './generate.ts';
import { goodName, MAX_SHARDS, powerOf, shardsFor } from './recipes.ts';

/*
 * Usine complète : plusieurs produits, sur un terrain et avec des ressources limités.
 *  1. `ration` ramène les quantités à ce que les ressources permettent ;
 *  2. `arrange` répartit les produits en blocs côte à côte. Dans un bloc, étapes et apports identiques sont communs.
 *     Une ressource utile à plusieurs blocs arrive par une seule entrée, puis une ligne en hauteur la distribue au-dessus d'eux.
 *     Si une chaîne est trop longue pour le terrain, elle est coupée : un composant est fabriqué dans son propre bloc,
 *     à gauche de ceux qui l'utilisent, et leur arrive par la même distribution ;
 *  3. si c'est permis, `boosts` ajoute des éclats de charge là où ils libèrent le plus de place ;
 *  4. si le terrain est encore trop petit, `planFactory` cherche la plus grande production qui tient.
 */

export interface Want { good: string; rate: number }
export interface Source { good: string; need: number; entries: number; limit?: number }
export interface FactoryPlan {
  clip: Clip;
  /** Emprise réelle, le coin du terrain étant en (0, 0). */
  w: number; l: number; blocks: number;
  /** Quantité demandée, quantité retenue, et ce qui l'a limitée. */
  goods: { good: string; asked: number; rate: number; why: string[] }[];
  sources: Source[];
  steps: { good: string; recipe: string; machines: number; rate: number }[];
  by: [string, number][];
  machines: number; power: number; shards: number;
}
type Rules = Pick<Asked, 'choices' | 'belt' | 'pipe' | 'avail' | 'priority' | 'shrink' | 'shardMax' | 'enter' | 'leave'> & Pick<Site, 'doors' | 'borders'> & { /** Éclats permis par machine, objet par objet. */ boost?: Record<string, number> };

const capOf = (o: Rules) => (g: string) => LINES.get(isWet(g) ? o.pipe : o.belt)!.rate!;

/** Chaîne d'un produit fini. Il est toujours fabriqué, même si ses autres usages sont importés. */
/** Recette d'un produit voulu : celle choisie, sinon celle par défaut. Il est toujours fabriqué, même si l'objet arrive de l'extérieur comme composant. */
export function recipeFor(good: string, choices: Rules['choices']): string | undefined {
  const own = choices[good] ?? defaultChoice(good), d = defaultChoice(good);
  return own !== EXTERNAL ? own : d !== EXTERNAL ? d : makersOf(good)[0]?.id;
}
function chainOf(good: string, rate: number, o: Rules): Step {
  const own = recipeFor(good, o.choices);
  if (!own) throw new GenerateError(`${goodName(good)} ne peut pas être fabriqué.`);
  return chain(good, rate, { choices: { ...o.choices, [good]: own }, boost: o.boost });
}
const isSource = (s: Step) => !s.recipe && !s.deliver;
/** Ressources consommées par une ou plusieurs chaînes. */
export function needs(roots: Step[]): Map<string, number> {
  const out = new Map<string, number>(), seen = new Set<Step>();
  for (const r of roots) walk(r, (s) => { if (isSource(s)) out.set(s.good, (out.get(s.good) ?? 0) + s.rate); }, seen);
  return out;
}
/** Ingrédients nécessaires aux quantités demandées, matières premières en dernier. */
export function outline(site: Asked): { good: string; recipe?: string; rate: number }[] {
  const out = new Map<string, { good: string; recipe?: string; rate: number }>();
  for (const w of site.goods) {
    if (!(w.rate > 0)) continue;
    const root = chainOf(w.good, w.rate, site);
    walk(root, (s) => {
      if (s === root) return;
      const k = out.get(s.good) ?? { good: s.good, recipe: s.recipe?.id, rate: 0 };
      k.recipe ??= s.recipe?.id; k.rate += s.rate; out.set(s.good, k);
    });
  }
  return [...out.values()].sort((a, b) => Number(!a.recipe) - Number(!b.recipe) || goodName(a.good).localeCompare(goodName(b.good), 'fr'));
}
/** Quantité disponible d'une ressource : débit fourni, et capacité des entrées autorisées. */
export function limitOf(good: string, o: Rules): number {
  const a = o.avail[good];
  return Math.min(a?.q ?? Infinity, a?.n ? a.n * capOf(o)(good) : Infinity);
}

/** Part de chaque produit que les ressources permettent, et ressources en cause. */
export function ration(wants: Want[], o: Rules): { part: number; why: string[] }[] {
  const use = wants.map((w) => needs([chainOf(w.good, w.rate, o)]));
  const left = new Map<string, number>();
  for (const u of use) for (const g of u.keys()) left.set(g, limitOf(g, o));
  const out = wants.map(() => ({ part: 0, why: [] as string[] }));
  if (o.priority) {
    use.forEach((u, i) => {
      const part = Math.min(1, ...[...u].map(([g, q]) => left.get(g)! / q));
      out[i] = { part, why: part < 1 - 1e-9 ? [...u].filter(([g, q]) => left.get(g)! / q <= part + 1e-9).map(([g]) => g) : [] };
      for (const [g, q] of u) left.set(g, Math.max(0, left.get(g)! - q * part));
    });
    return out;
  }
  // Toutes les parts montent ensemble ; seuls les produits qui dépendent d'une ressource épuisée s'arrêtent.
  const open = new Set(wants.keys());
  for (let part = 0; open.size;) {
    const total = new Map<string, number>();
    for (const i of open) for (const [g, q] of use[i]) total.set(g, (total.get(g) ?? 0) + q);
    const step = Math.min(1 - part, ...[...total].map(([g, q]) => left.get(g)! / q));
    part += step;
    for (const [g, q] of total) left.set(g, Math.max(0, left.get(g)! - q * step));
    const dry = [...total].filter(([g, q]) => left.get(g)! <= 1e-9 * q).map(([g]) => g);
    for (const i of [...open]) {
      const why = part < 1 - 1e-9 ? dry.filter((g) => use[i].has(g)) : [];
      out[i] = { part, why };
      if (why.length || part >= 1 - 1e-9) open.delete(i);
    }
  }
  return out;
}

/* ---------- Implantation sur le terrain ---------- */

const GAP = 3, BUS = 8, MAX_BLOCKS = 4, TRIES = 6;
/** Implantation d'un bloc, et les livraisons dont elle est issue. */
type Choice = Layout & { roots: Step[]; /** Ressources communes à plusieurs blocs ; les autres arrivent directement. */ fed: Set<string> };
interface Bus { good: string; rate: number; from?: { block: number; outlet: Inlet }; taps: { block: number; inlet: Inlet }[] }
interface Found { clip: Clip; w: number; l: number; blocks: number; roots: Step[] }
const wide = (b: Box) => Math.ceil(b.x1) - Math.floor(b.x0), long = (b: Box) => Math.ceil(b.z1) - Math.floor(b.z0);

/** Regroupe les arrivées d'une même ressource : une entrée tant qu'une seule ligne suffit. */
function buses(picked: Choice[], cap: (g: string) => number): Bus[] {
  const out: Bus[] = [];
  const all = picked.flatMap((l, block) => l.inlets.filter((k) => l.fed.has(k.good)).map((inlet) => ({ block, inlet }))).sort((a, b) => b.inlet.rate - a.inlet.rate);
  for (const t of all) {
    const bus = out.find((b) => b.good === t.inlet.good && b.rate + t.inlet.rate <= cap(b.good) + 1e-6 && b.taps.every((k) => k.block !== t.block));
    if (bus) { bus.rate += t.inlet.rate; bus.taps.push(t); } else out.push({ good: t.inlet.good, rate: t.inlet.rate, taps: [t] });
  }
  picked.forEach(({ outlet }, block) => { const bus = outlet && out.find((b) => b.good === outlet.good); if (bus) bus.from = { block, outlet }; });
  return out;
}

/** Double d'un bloc, à identifiants et étapes distincts : deux blocs identiques viennent de la même implantation. */
function twin(k: Choice, n: number): Choice {
  const id = (s: string) => `${s}/${n}`, end = (e: End): End => ('b' in e ? { ...e, b: id(e.b) } : e);
  return {
    ...k, roots: structuredClone(k.roots), inlets: k.inlets.map((i) => ({ ...i, line: id(i.line) })), outlet: k.outlet && { ...k.outlet, line: id(k.outlet.line) }, exits: k.exits.map((e) => ({ ...e, line: id(e.line) })),
    clip: { items: k.clip.items.map((i) => ({ ...i, id: id(i.id) })), lines: k.clip.lines.map((l) => ({ ...l, id: id(l.id), a: end(l.a), b: end(l.b) })) },
  };
}

const doorIn = (o: Rules, g: string): Door => o.avail[g]?.door ?? o.enter, doorOut = (o: Rules, g: string): Door => o.doors?.[g] ?? o.leave;
/** Place prise au-dessus des blocs par les arrivées directes. */
const doorDepth = (o: Rules, goods: Iterable<string>) => Math.max(0, ...[...goods].map((g) => ({ '': 0, wall: 1, floor: 2 })[doorIn(o, g)]));
const SIDES: Record<Side, [number, number]> = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
/** Côté où se retrouve `s` après `r` quarts de tour. */
function turned(s: Side, r: number): Side {
  const [x, z] = rot(...SIDES[s], r);
  return (Object.keys(SIDES) as Side[]).find((k) => SIDES[k][0] === x && SIDES[k][1] === z)!;
}
/** Débit d'un apport, arrondi au-dessus. */
const srcOf = (g: string, rate: number) => { const q = Math.ceil(rate * 1000 - 1e-6) / 1000; return { src: { g, q }, io: { g, q, way: 'in' as const } }; };
/**
 * Pose les blocs côte à côte, et les entrées communes au-dessus, chacune sur sa ligne.
 * Trous muraux : le mur du haut est en z = -`top`, celui du bas `deep` plus loin, celui de gauche en x = 0.
 */
function assemble(picked: Choice[], o: Rules, deep: number): { clip: Clip; top: number; walls: Set<Side> } {
  const cap = capOf(o);
  const { clip, add, link, toward } = builder(draftId), list = buses(picked, cap);
  // Les blocs commencent en z = 0 ; un trou mural fait 1 m d'épaisseur, un passage de sol 2 m.
  const top = list.length ? BUS * list.length + 2 : doorDepth(o, picked.flatMap((p) => p.inlets.map((k) => k.good))), walls = new Set<Side>();
  const START = list.some((b) => !doorIn(o, b.good)) ? 20 : list.some((b) => isWet(b.good)) ? 15 : 11;
  let x = 0;
  picked.forEach((p, i) => {
    let dx = x - Math.floor(p.box.x0);
    if (!i && list.length && p.inlets.length) {
      // Place pour l'entrée et sa montée à gauche du premier piquage.
      const first = Math.min(...p.inlets.map((k) => (p.clip.lines.find((l) => l.id === k.line)!.a as { p: V3 }).p[0]));
      dx += Math.max(0, START - (first + dx));
    }
    const moved = transform(p.clip, 0, 0, 0, dx, 0, -Math.min(0, Math.floor(p.box.z0)));
    x = Math.ceil(p.box.x1) + dx + GAP;
    clip.items.push(...moved.items); clip.lines.push(...moved.lines);
  });
  const lines = new Map(clip.lines.map((l) => [l.id, l]));
  for (const p of picked) for (const k of p.inlets) if (!p.fed.has(k.good)) {
    // Arrivée propre à un bloc, juste devant son couloir. Depuis le mur, elle passe sous les entrées communes.
    const line = lines.get(k.line)!, [x, , z] = (line.a as { p: V3 }).p, door = doorIn(o, k.good) || 'floor';
    if (door === 'wall') walls.add('n');
    line.a = { b: add(doorFor(k.good, door), x, 0, door === 'wall' ? -top + 0.5 : z - 1, 0, srcOf(k.good, k.rate)).id, port: 1 };
  }
  for (const { line: id, good, rate } of picked.flatMap((p) => p.exits)) {
    walls.add('s');
    const line = lines.get(id)!, x = (line.b as { p: V3 }).p[0];
    line.b = { b: add(doorFor(good, 'wall'), x, 0, deep - top - 0.5, 0, { label: goodName(good).slice(0, 40), io: { g: good, q: rate, way: 'out' } }).id, port: 0 };
  }
  list.forEach((bus, k) => {
    const wet = isWet(bus.good), y0 = baseOf(wet), y = heightAt(1, wet), z = -BUS * (list.length - k) + 1;
    const door = doorIn(o, bus.good);
    let end: End, pts: V3[] = [], left = bus.rate;
    if (bus.from) {
      const line = lines.get(bus.from.outlet.line)!, x = (line.b as { p: V3 }).p[0];
      if (wet) {
        const join = add('junction', x, y - y0, z, 0);
        line.b = toward(join, 0, 1); line.pts.push([x, y0, z + 6], [x, y, z + 3]);
        end = toward(join, 1, 0);
      } else {
        const up = add('lift', x, 0, z + 5, 2, { h: y + 1 });
        line.b = { b: up.id, port: 0 };
        end = { b: up.id, port: 1 }; pts = [[x, y, z]];
      }
    } else {
      const type = door ? doorFor(bus.good, door) : wet ? 'buffer' : 'container', { src } = srcOf(bus.good, bus.rate);
      if (door === 'wall') walls.add('w');
      end = { b: add(type, door ? (door === 'wall' ? 0.5 : 1) : wet ? 3 : 6, 0, z, 3, door ? srcOf(bus.good, bus.rate) : { src }).id, port: 1 };
    }
    if (bus.from) { /* déjà en hauteur */ } else if (wet) pts = door ? [[4, y0, z], [9, y, z]] : [[9, y0, z], [14, y, z]];
    else {
      const up = add('lift', door ? 5 : 14, 0, z, 3, { h: y + 1 });
      link(typeFor(bus.good, left), end, { b: up.id, port: 0 });
      end = { b: up.id, port: 1 };
    }
    const taps = bus.taps.map(({ inlet }) => ({ inlet, line: lines.get(inlet.line)! }))
      .map((t) => ({ ...t, x: (t.line.a as { p: V3 }).p[0] })).sort((a, b) => a.x - b.x);
    taps.forEach(({ inlet, line, x }, i) => {
      const last = i === taps.length - 1;
      let from = end, before = [...pts, [x, y, z] as V3];
      if (!last) {
        const split = add(wet ? 'junction' : 'splitter', x, y - y0, z, 3);
        link(typeFor(bus.good, left), end, toward(split, -1, 0), pts);
        from = toward(split, 0, 1); end = toward(split, 1, 0); pts = []; before = [];
      }
      left -= inlet.rate;
      if (wet) { line.a = from; line.pts = [...before, [x, y, z + 3], [x, y0, z + 6], ...line.pts]; return; }
      const down = add('lift', x, 0, z + 5, 0, { h: y + 1, down: true });
      link(typeFor(bus.good, inlet.rate), from, { b: down.id, port: 0 }, before);
      line.a = { b: down.id, port: 1 };
    });
  });
  return { clip, top, walls };
}

/** Surface de machines d'une chaîne, pour équilibrer les blocs. */
function weight(s: Step) {
  let n = 0;
  walk(s, (k) => { if (k.recipe) { const d = BUILDINGS.get(k.recipe.m)!; n += k.n * d.w * (d.l + 15); } });
  return n;
}
/** Répartit les produits en `count` blocs de surface voisine ; un gros produit est partagé s'il y a moins de produits que de blocs. */
function partition(wants: Want[], count: number, o: Rules): Want[][] {
  const jobs = wants.map((w) => ({ ...w, parts: 1, size: weight(chainOf(w.good, w.rate, o)) }));
  while (jobs.reduce((n, j) => n + j.parts, 0) < count) jobs.reduce((a, b) => (b.size / b.parts > a.size / a.parts ? b : a)).parts++;
  const bins = Array.from({ length: count }, () => ({ size: 0, wants: [] as Want[] }));
  for (const j of jobs.flatMap((j) => Array.from({ length: j.parts }, () => ({ good: j.good, rate: j.rate / j.parts, size: j.size / j.parts }))).sort((a, b) => b.size - a.size)) {
    const bin = bins.reduce((a, b) => (b.size < a.size ? b : a));
    bin.size += j.size;
    const same = bin.wants.find((w) => w.good === j.good);
    if (same) same.rate += j.rate; else bin.wants.push({ good: j.good, rate: j.rate });
  }
  return bins.map((b) => b.wants);
}

/** Étapes d'un bloc : ateliers communs, puis une livraison par atelier de produit fini. `room` : longueur maximale d'une rangée. */
function stepsOf(wants: Want[], o: Rules, room: number): Step[] {
  const perRow = (s: Step) => Math.max(1, Math.floor(room / pitchOf(s))) * (foldable({ ...s, n: 2 }) ? 2 : 1);
  return shareAll(wants.map((w) => chainOf(w.good, w.rate, o)), capOf(o), perRow)
    .map((s) => ({ good: s.good, rate: s.rate, deliver: true, n: 0, clock: 1, inputs: [s], by: [] }));
}
const machinesOf = (roots: Step[]) => { let n = 0; const seen = new Set<Step>(); for (const r of roots) walk(r, (s) => { n += s.n; }, seen); return n; };

const shardsIn = (roots: Step[]) => { let n = 0; const seen = new Set<Step>(); for (const r of roots) walk(r, (s) => { n += s.n * shardsFor(s.clock); }, seen); return n; };
/**
 * Éclats à permettre par machine, objet par objet, pour au plus `budget` éclats : d'abord là où chacun libère le plus de surface.
 * `used` : nombre d'éclats que cela demande.
 */
export function boosts(wants: Want[], o: Rules, budget: number): { boost: Record<string, number>; used: number } {
  const levels = Array.from({ length: MAX_SHARDS + 1 }, (_, level) => {
    const out = new Map<string, { area: number; shards: number }>(), seen = new Set<Step>();
    // Même niveau partout : les quantités ne changent pas, seuls les effectifs changent.
    const all = Object.fromEntries([...inner(wants, o)].map((g) => [g, level]));
    for (const r of stepsOf(wants, { ...o, boost: all }, Infinity)) walk(r, (s) => {
      if (!s.recipe) return;
      const d = BUILDINGS.get(s.recipe.m)!, k = out.get(s.good) ?? { area: 0, shards: 0 };
      k.area += s.n * d.w * (d.l + 10); k.shards += s.n * shardsFor(s.clock); out.set(s.good, k);
    }, seen);
    return out;
  });
  const boost: Record<string, number> = {};
  let used = 0;
  for (;;) {
    let best: { good: string; level: number; cost: number; value: number } | null = null;
    for (const good of levels[0].keys()) {
      const now = levels[boost[good] ?? 0].get(good)!;
      for (let level = (boost[good] ?? 0) + 1; level <= MAX_SHARDS; level++) {
        const next = levels[level].get(good)!, cost = next.shards - now.shards, gain = now.area - next.area;
        if (gain <= 0 || used + cost > budget) continue;
        const value = gain / Math.max(cost, 0.01);
        if (!best || value > best.value) best = { good, level, cost, value };
      }
    }
    if (!best) return { boost, used };
    boost[best.good] = best.level; used += best.cost;
  }
}
/** Objets fabriqués, à toutes les étapes. */
function inner(wants: Want[], o: Rules): Set<string> {
  const out = new Set<string>();
  for (const k of wants) walk(chainOf(k.good, k.rate, o), (s) => { if (s.recipe) out.add(s.good); });
  return out;
}

/** Découpage de l'usine : produits de chaque bloc. Un bloc `up` fabrique un composant pour les blocs suivants. */
interface Cut { parts: { wants: Want[]; up: boolean; fed: Set<string>; id: string }[]; rules: Rules; fed: Set<string>; cuts: string[] }

/** Sort les composants `cuts` des chaînes, chacun dans son bloc, et répartit les produits en `count` blocs. */
function cutting(wants: Want[], count: number, cuts: string[], o: Rules): Cut | null {
  const rules: Rules = { ...o, choices: { ...o.choices, ...Object.fromEntries(cuts.map((g) => [g, EXTERNAL])) } };
  const own = (g: string) => ({ ...rules, choices: { ...rules.choices, [g]: o.choices[g] ?? defaultChoice(g) } });
  const parts = partition(wants, count, rules).map((w) => ({ wants: w, up: false }));
  const demand = parts.map((p) => needs(p.wants.map((k) => chainOf(k.good, k.rate, rules))));
  // Un composant est traité quand tous ceux qui l'utilisent le sont : sa demande est alors complète.
  const todo = new Set(cuts), uses = new Map(cuts.map((g) => [g, needs([chainOf(g, 1, own(g))])]));
  while (todo.size) {
    const g = [...todo].find((k) => [...todo].every((other) => other === k || !uses.get(other)!.has(k)));
    if (!g) return null;
    todo.delete(g);
    const rate = demand.reduce((n, d) => n + (d.get(g) ?? 0), 0);
    if (!rate || rate > capOf(o)(g)) return null;
    parts.unshift({ wants: [{ good: g, rate }], up: true });
    demand.unshift(needs([chainOf(g, rate, own(g))]));
  }
  const seen = new Map<string, number>();
  for (const d of demand) for (const g of d.keys()) seen.set(g, (seen.get(g) ?? 0) + 1);
  const fed = new Set([...seen].filter(([g, n]) => n > 1 || cuts.includes(g)).map(([g]) => g));
  return { rules, cuts, fed, parts: parts.map((p, i) => {
    const mine = [...demand[i].keys()].filter((g) => fed.has(g)).sort();
    return { ...p, fed: new Set(mine), id: JSON.stringify([p, mine, mine.filter((g) => cuts.includes(g))]) };
  }) };
}

/** Garde les implantations dont aucune autre n'est à la fois plus étroite et plus courte. */
function front(all: Choice[]): Choice[] {
  const out: Choice[] = [];
  let best = Infinity;
  for (const k of [...all].sort((a, b) => wide(a.box) - wide(b.box) || long(a.box) - long(b.box)))
    if (long(k.box) < best) { best = long(k.box); out.push(k); }
  return out;
}

interface Option { area: number; picked: Choice[]; turn: boolean }
const MAX_CUTS = 5;
/** Effort maximal d'une recherche, en éléments posés à l'essai : borne la durée tout en restant reproductible. */
const EFFORT = 400_000;

/** Meilleure implantation tenant dans `w` × `l`, contrôles compris ; `size` : la plus petite en un seul bloc, sans tenir compte du terrain. */
function arrange(wants: Want[], o: Rules, w: number, l: number): { found: Found | null; size: [number, number]; entries: boolean } {
  const cap = capOf(o), memo = new Map<string, Choice[]>();
  const sources = [...needs(wants.map((k) => chainOf(k.good, k.rate, o))).keys()], toWall = o.leave === 'wall' || Object.values(o.doors ?? {}).includes('wall');
  let size: [number, number] = [Infinity, Infinity], entries = false, work = 0;

  /** Implantations possibles d'un découpage ; `over` : rapport au terrain de la moins encombrante (1 ou moins : elle tient). */
  const explore = (cut: Cut): { over: number; options: Option[] } => {
    const pool = ({ wants: p, up, fed, id: part }: Cut['parts'][number], room: number): Choice[] => {
      const id = `${room} ${part}`;
      let all = memo.get(id);
      if (!all) {
        const roots = stepsOf(p, cut.rules, room).map((s) => ({ ...s, up }));
        // Un composant repart par une seule ligne : son atelier final ne peut pas être dédoublé.
        const made = up && roots.length > 1 ? [] : layouts(roots, new Set([...fed, ...[...needs(roots).keys()].filter((g) => doorIn(o, g))]), cut.parts.length > 1 || work > EFFORT / 4, (g) => doorOut(o, g));
        for (const k of made) work += k.clip.items.length;
        all = front(made.map((k) => ({ ...k, roots, fed })));
        memo.set(id, all);
      }
      return all;
    };
    const n = cut.parts.length, options: Option[] = [];
    let over = Infinity;
    for (const turn of [false, true]) {
      const [W, L] = turn ? [l, w] : [w, l], share = (W - GAP * (n - 1)) / n;
      const rooms = [...new Set([Infinity, share, share - 12, share * 0.6].map((r) => Math.max(8, Math.floor(r / 8) * 8)))];
      const pools = cut.parts.map((p) => rooms.flatMap((r) => pool(p, r)));
      if (pools.some((p) => !p.length)) continue;
      if (n === 1) for (const k of pools[0]) if (wide(k.box) * long(k.box) < size[0] * size[1]) size = [wide(k.box), long(k.box)];
      const top = (cut.fed.size ? 0 : doorDepth(o, sources)) + (toWall ? 2 : 0) + (!cut.fed.size ? 0 : 2 + BUS * [...cut.fed].reduce((s, g) =>
        s + Math.max(1, Math.ceil(pools.reduce((q, p) => q + p[0].inlets.filter((k) => k.good === g).reduce((v, k) => v + k.rate, 0), 0) / cap(g) - 1e-6)), 0));
      // Longueur visée : chaque bloc prend l'implantation la plus étroite qui la respecte.
      const lengths = [...new Set(pools.flat().map((k) => long(k.box)))].sort((a, b) => a - b);
      for (const max of lengths.filter((_, i) => i % Math.ceil(lengths.length / 24) === 0)) {
        const picked = pools.map((p) => p.reduce<Choice | null>((a, b) => (long(b.box) > max || (a && wide(a.box) <= wide(b.box)) ? a : b), null));
        if (picked.some((k) => !k)) continue;
        const width = picked.reduce((s, k) => s + wide(k!.box) + GAP, -GAP), length = Math.max(...picked.map((k) => long(k!.box))) + top;
        const ratio = Math.max(width / W, length / L);
        over = Math.min(over, ratio);
        if (ratio <= 1) options.push({ area: width * length, picked: picked as Choice[], turn });
      }
    }
    return { over, options };
  };

  /** Pose et contrôle les meilleures options. */
  const settle = (options: Option[]): Found | null => {
    options.sort((a, b) => a.area - b.area);
    let tries = 0, last = '';
    for (const { picked: chosen, turn, area } of options) {
      const id = `${area} ${chosen.length} ${turn}`;
      if (id === last) continue;
      last = id;
      const picked = chosen.map((k, i) => (chosen.indexOf(k) < i ? twin(k, i) : k));
      let { clip, top, walls } = assemble(picked, o, turn ? w : l);
      const count = new Map<string, number>();
      for (const i of clip.items) if (i.src) count.set(i.src.g, (count.get(i.src.g) ?? 0) + 1);
      if ([...count].some(([g, n]) => n > (o.avail[g]?.n ?? Infinity))) { entries = true; continue; }
      // Des rangées raccourcies peuvent demander un peu plus d'éclats que prévu.
      if (shardsIn(picked.flatMap((k) => k.roots)) > (o.shardMax ?? Infinity)) continue;
      if (tries++ >= TRIES) break;
      // Avec des trous muraux, les murs de l'implantation doivent tomber sur les bords du terrain.
      if (walls.size) {
        const r = (turn ? [3, 1] : [0, 2]).find((k) => [...walls].every((s) => !o.borders || o.borders.includes(turned(s, k))));
        if (r === undefined) continue;
        const [W, L] = turn ? [l, w] : [w, l], a = rot(0, -top, r), b = rot(W, L - top, r);
        clip = transform(clip, r, 0, 0, -Math.min(a[0], b[0]), 0, -Math.min(a[1], b[1]));
      }
      else if (turn) clip = transform(clip, 1, 0, 0, 0, 0, 0);
      const plan = emptyPlan();
      insert(plan, clip);
      const geo = analyse(plan);
      const box = union([...clip.items.map(boxOf), ...Object.values(geo.paths).flat().map(([x, y, z]) => ({ x0: x - 1, x1: x + 1, y0: y, y1: y, z0: z - 1, z1: z + 1 }))])!;
      if (walls.size && (box.x0 < 0 || box.z0 < 0 || box.x1 > w || box.z1 > l)) continue;
      if (wide(box) > w || long(box) > l || geo.problems.length || analyseFlow(plan).problems.length) continue;
      return { clip: walls.size ? clip : transform(clip, 0, 0, 0, -Math.floor(box.x0), 0, -Math.floor(box.z0)), w: wide(box), l: long(box), blocks: picked.length, roots: picked.flatMap((k) => k.roots) };
    }
    return null;
  };

  // D'abord sans couper aucune chaîne : c'est le plus simple à construire.
  const whole = explore(cutting(wants, 1, [], o)!), plain = [whole];
  // Inutile de chercher si les machines seules dépassent la surface du terrain.
  let floor = 0;
  for (const r of stepsOf(wants, o, Infinity)) walk(r, (s) => { if (s.recipe) { const d = BUILDINGS.get(s.recipe.m)!; floor += s.n * d.w * d.l; } });
  if (floor > w * l) return { found: null, size, entries };
  for (let n = 2; n <= MAX_BLOCKS && work < EFFORT; n++) plain.push(explore(cutting(wants, n, [], o)!));
  let found = settle(plain.flatMap((p) => p.options));
  if (found) return { found, size, entries };
  // Puis en coupant, un composant à la fois : celui qui rapproche le plus du terrain.
  const candidates = inner(wants, o);
  // Une coupe élargit d'abord l'usine avant de la raccourcir : on accepte deux coupes de suite sans progrès.
  let stuck = 0;
  for (let cuts: string[] = [], best = Math.min(...plain.map((p) => p.over)); cuts.length < MAX_CUTS && stuck < 2 && work < EFFORT;) {
    const next = [...candidates].filter((g) => !cuts.includes(g)).flatMap((g) => {
      const tried = [1, 2, 3].flatMap((n) => { if (work > EFFORT) return []; const cut = cutting(wants, n, [...cuts, g], o); return cut ? [explore(cut)] : []; });
      return tried.length ? [{ g, over: Math.min(...tried.map((k) => k.over)), options: tried.flatMap((k) => k.options) }] : [];
    });
    found = settle(next.flatMap((k) => k.options));
    if (found) break;
    const pick = next.reduce<(typeof next)[number] | null>((a, b) => (a && a.over <= b.over ? a : b), null);
    if (!pick) break;
    if (pick.over < best) { best = pick.over; stuck = 0; } else stuck++;
    cuts = [...cuts, pick.g];
  }
  return { found, size, entries };
}

/** Usine complète tenant sur le terrain, coin en (0, 0) au niveau 0. */
export function planFactory(asked: Site): FactoryPlan {
  const site: Site = { ...asked, doors: { ...Object.fromEntries(asked.goods.flatMap((g) => (g.door === undefined ? [] : [[g.good, g.door]]))), ...asked.doors } };
  const w = site.w * FOUNDATION, l = site.l * FOUNDATION;
  const wants: Want[] = [];
  for (const g of site.goods) {
    if (!(g.rate > 0) || !Number.isFinite(g.rate)) throw new GenerateError(`Indiquez une quantité supérieure à 0 pour ${goodName(g.good)}.`);
    const same = wants.find((k) => k.good === g.good);
    if (same) same.rate += g.rate; else wants.push({ good: g.good, rate: g.rate });
  }
  if (!wants.length) throw new GenerateError('Ajoutez au moins un produit.');
  if (!(w > 0) || !(l > 0)) throw new GenerateError('Indiquez la taille du terrain.');

  const rations = ration(wants, site), short = rations.filter((r) => r.why.length);
  if (short.length && !site.shrink)
    throw new GenerateError(`Ressources insuffisantes : ${[...new Set(short.flatMap((r) => r.why))].map(goodName).join(', ')}.`);
  /** Quantités pour une part `t` de ce que les ressources permettent. Avec priorité, les derniers produits cèdent d'abord. */
  const at = (t: number): Want[] => wants.map((k, i) => {
    const part = rations[i].part * (site.priority ? Math.max(0, Math.min(1, t * wants.length - i)) : t);
    return { good: k.good, rate: part >= 1 ? k.rate : Math.floor(k.rate * part * 100 + 1e-6) / 100 };
  }).filter((k) => k.rate > 0);
  interface Try { found: Found | null; size: [number, number] | null; entries: boolean; list: Want[]; machines?: number }
  /** Essaie la part `t` avec, tour à tour, chaque fraction `use` des éclats utiles. */
  const attempt = (t: number, use: number[]): Try => {
    const list = at(t), max = site.shardMax ?? Infinity;
    let last: Try = { found: null, size: null, entries: false, list };
    if (!list.length) return last;
    const top = site.shards ? boosts(list, site, max).used : 0;
    for (const budget of new Set(top ? use.map((k) => Math.floor(k * top)) : [0])) {
      const rules: Rules = { ...site, boost: budget ? boosts(list, site, budget).boost : {} };
      const n = machinesOf(stepsOf(list, rules, Infinity));
      const next: Try = n > MAX_MACHINES ? { found: null, size: null, entries: false, list, machines: n } : { ...arrange(list, rules, w, l), list };
      if (next.found) return next;
      // L'échec le plus proche du but sert au message.
      if (!last.size || (next.size && next.size[0] * next.size[1] < last.size[0] * last.size[1])) last = next;
    }
    return last;
  };
  // « Si la place manque » : d'abord sans éclat, puis de plus en plus.
  const full = attempt(1, site.shards === 'auto' ? [0, 0.25, 0.5, 0.75, 1] : [1, 0.8, 0.5, 0.25, 0]);
  if (!full.list.length) throw new GenerateError(`Aucune production possible : il manque ${[...new Set(short.flatMap((r) => r.why))].map(goodName).join(', ')}.`);
  let best = full;
  const limit = full.machines ? `${MAX_MACHINES} machines au maximum` : full.entries && !full.size ? "nombre d'entrées" : full.entries ? "nombre d'entrées ou place" : 'place';
  if (!full.found) {
    const need = full.machines ? `Cette usine demanderait ${full.machines} machines (maximum ${MAX_MACHINES}).`
      : `Le terrain (${w} × ${l} m) est trop petit${full.entries ? ", ou le nombre d'entrées trop faible" : ''}. D'un seul tenant, il faudrait environ ${full.size![0]} × ${full.size![1]} m.`;
    if (!site.shrink) throw new GenerateError(need);
    let lo = 0, hi = 1;
    for (let i = 0; i < 6; i++) {
      const t = (lo + hi) / 2, r = attempt(t, site.shardMax === undefined ? [1] : [1, 0.7]);
      if (r.found) { best = r; lo = t; } else hi = t;
    }
    if (best.found && site.shards === 'auto') {
      // La même production tient peut-être avec moins d'éclats.
      const less = attempt(lo, [0, 0.25, 0.5, 0.75]);
      if (less.found && shardsIn(less.found.roots) < shardsIn(best.found.roots)) best = less;
    }
    if (!best.found) throw new GenerateError(`${need} Même une production très réduite n'y tient pas : agrandissez le terrain ou importez des composants.`);
  }

  const { clip, blocks, roots, ...dims } = best.found!, seen = new Set<Step>();
  const steps = new Map<string, FactoryPlan['steps'][number]>(), by = new Map<string, number>();
  let power = 0;
  for (const r of roots) walk(r, (s) => {
    if (!s.recipe) return;
    const k = steps.get(s.good + s.recipe.id) ?? { good: s.good, recipe: s.recipe.id, machines: 0, rate: 0 };
    k.machines += s.n; k.rate += s.rate; steps.set(s.good + s.recipe.id, k);
    for (const [g, q] of s.by) by.set(g, (by.get(g) ?? 0) + q);
    power += powerOf({ t: s.recipe.m, rec: s.recipe.id, clock: s.clock }) * s.n;
  }, seen);
  const need = needs(roots);
  return {
    clip: withNewIds(clip), ...dims, blocks, power, shards: shardsIn(roots), by: [...by], steps: [...steps.values()], machines: [...steps.values()].reduce((n, k) => n + k.machines, 0),
    goods: wants.map((k, i) => {
      const rate = best.list.find((b) => b.good === k.good)?.rate ?? 0, allowed = full.list.find((b) => b.good === k.good)?.rate ?? 0;
      return { good: k.good, asked: k.rate, rate, why: [...rations[i].why.map(goodName), ...(rate < allowed ? [limit] : [])] };
    }),
    sources: [...need].filter(([g]) => clip.items.some((i) => i.src?.g === g)).map(([good, q]) => {
      const max = limitOf(good, site);
      return { good, need: q, entries: clip.items.filter((i) => i.src?.g === good).length, ...(max < Infinity && { limit: max }) };
    }),
  };
}

export type Answer = { plan: FactoryPlan } | { error: string };
export function answer(site: Site): Answer {
  try { return { plan: planFactory(site) }; } catch (e) { return { error: (e as Error).message }; }
}
