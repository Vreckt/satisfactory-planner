import { BUILDINGS } from './catalog.ts';
import { boxOf, union, type Box, type Clip, type Door, type End, type Item, type V3 } from './model.ts';
import { goodName, SHARD_BOOST } from './recipes.ts';
import { baseOf, builder, doorFor, draftId, heightAt, isWet, typeFor } from './builder.ts';
import type { Step } from './generate.ts';

/* ---------- Mise en commun ---------- */

/** Effectif et cadence pour produire `rate`, à `per` par machine, avec au plus `boost` éclats de charge dans chacune. */
export function staffing(rate: number, per: number, boost = 0) {
  const top = 1 + boost * SHARD_BOOST, n = Math.max(1, Math.ceil(rate / (per * top) - 1e-6));
  return { n, clock: Math.min(top, Math.max(0.01, Math.ceil((rate / (n * per)) * 1e6 - 1e-6) / 1e6)) };
}

/**
 * Réunit les étapes identiques d'une chaîne : un seul atelier, ou un seul apport, par objet, qui sert tous ses consommateurs.
 * Un atelier n'est dédoublé que si une ligne (`cap`) ne suffit pas à le servir ou à l'évacuer.
 * Le résultat n'est plus un arbre : une même étape peut figurer dans les `inputs` de plusieurs autres.
 */
export function share(root: Step, cap: (g: string) => number): Step {
  return shareAll([root], cap)[0];
}
/**
 * Même chose pour plusieurs produits. Un produit fini a son propre atelier, même s'il sert aussi d'ingrédient : sinon son stockage,
 * qui accepte tout, priverait les autres consommateurs. `room` limite le nombre de machines par atelier ; un produit
 * qui dépasse une ligne ou cette limite est dédoublé, et le résultat contient alors plus d'étapes que `roots`.
 */
export function shareAll(roots: Step[], cap: (g: string) => number, room: (s: Step) => number = () => Infinity): Step[] {
  interface Kind { step: Step; height: number; max: number; kids: Kind[]; asks: { rate: number; give: (s: Step) => void }[] }
  const kinds = new Map<string, Kind>();
  const visit = (s: Step, prefix = ''): [string, Kind] => {
    const kids = s.inputs.map((i) => visit(i)), key = `${prefix}${s.good}:${s.recipe?.id ?? ''}(${kids.map(([k]) => k).join()})`;
    let kind = kinds.get(key);
    if (!kind) {
      const per = s.recipe?.out.find(([g]) => g === s.good)![1] ?? 1, need = new Map(s.recipe?.in);
      const max = Math.min(cap(s.good), s.recipe ? room(s) * per * (1 + (s.boost ?? 0) * SHARD_BOOST) : Infinity, ...(s.recipe?.out ?? []).map(([g, q]) => (cap(g) * per) / q),
        ...s.inputs.map((i, k) => (kids[k][1].max * per) / need.get(i.good)!));
      kind = { step: s, height: 1 + Math.max(0, ...kids.map(([, k]) => k.height)), max, kids: kids.map(([, k]) => k), asks: [] };
      kinds.set(key, kind);
    }
    return [key, kind];
  };
  const result: Step[] = [];
  for (const root of roots) {
    const kind = visit(root, '#')[1], parts = Math.ceil(root.rate / kind.max - 1e-6);
    for (let i = 0; i < parts; i++) kind.asks.push({ rate: root.rate / parts, give: (s) => { result.push(s); } });
  }
  // Une étape est toujours plus haute que ses ingrédients : toutes les demandes sont connues quand on la traite.
  for (const { step, max, kids, asks } of [...kinds.values()].sort((a, b) => b.height - a.height)) {
    const groups: { rate: number; asks: typeof asks }[] = [];
    for (const a of [...asks].sort((p, q) => q.rate - p.rate)) {
      const g = groups.find((k) => k.rate + a.rate <= max + 1e-6);
      if (g) { g.rate += a.rate; g.asks.push(a); } else groups.push({ rate: a.rate, asks: [a] });
    }
    for (const { rate, asks: served } of groups) {
      const recipe = step.recipe, made: Step = { good: step.good, rate, recipe, boost: step.boost, n: 0, clock: 1, inputs: [], by: [] };
      if (recipe) {
        Object.assign(made, staffing(rate, recipe.out.find(([g]) => g === step.good)![1], step.boost));
        const k = made.n * made.clock, need = new Map(recipe.in);
        made.by = recipe.out.filter(([g]) => g !== step.good).map(([g, q]) => [g, q * k]);
        kids.forEach((kid, i) => kid.asks.push({ rate: need.get(kid.step.good)! * k, give: (s) => { made.inputs[i] = s; } }));
      }
      for (const a of served) a.give(made);
    }
  }
  return result;
}

/* ---------- Implantation resserrée ---------- */

/*
 * Mêmes principes que l'implantation simple (rangées alignées à droite sur x = 0, liaisons dans des couloirs à droite), avec :
 *  - un couloir par étape, piqué par un répartiteur devant chaque rangée consommatrice. Une étape posée plus tôt a un couloir
 *    plus extérieur : aucune sortie ne croise un couloir. Une entrée passe au sol si rien ne la sépare de sa rangée, sinon au-dessus ;
 *  - des rangées pliées : deux rangs de machines face à face de part et d'autre d'une seule distribution ;
 *  - des écarts calculés au plus juste, en gardant 2 m de ligne visible devant chaque connecteur.
 */
const GAP = 5;
interface Net { raised?: boolean; x: number; z: number; end: End; pts: V3[]; left: number; users: number[] }

/** Étapes dans l'ordre de pose, ingrédients d'abord. `order` choisit le premier ingrédient posé. */
function sequence(roots: Step[], order: number, fed: Set<string>): Step[] {
  const out: Step[] = [], seen = new Set<Step>(), size = new Map<Step, number>();
  const count = (s: Step): number => size.get(s) ?? (size.set(s, 1 + s.inputs.reduce((n, i) => n + count(i), 0)), size.get(s)!);
  roots.forEach(count);
  const arrange = (list: Step[]) => {
    const kids = [...list];
    if (order === 1) kids.reverse(); else if (order > 1) kids.sort((a, b) => (count(b) - count(a)) * (order === 2 ? 1 : -1));
    return kids;
  };
  const visit = (s: Step) => {
    if (seen.has(s)) return;
    seen.add(s);
    arrange(s.inputs).forEach(visit);
    out.push(s);
  };
  // Les apports venus du haut occupent les couloirs extérieurs : ils sont placés avant toute rangée.
  const top = (s: Step) => { if (!s.recipe && !s.deliver && fed.has(s.good)) visit(s); s.inputs.forEach(top); };
  if (fed.size) roots.forEach(top);
  arrange(roots).forEach(visit);
  return out;
}

type Pick = { port: number; x: number };
/** Connecteur de chaque ingrédient, pour une machine normale et pour celle qui lui fait face ; `up` absent : impossible de plier. */
function inputPorts(s: Step): { low: Pick[]; up: Pick[] | null } {
  const ports = BUILDINGS.get(s.recipe!.m)!.ports.map((p, port) => ({ p, port })).filter(({ p }) => p.f === 'in');
  const taken = { belt: 0, pipe: 0 };
  const low = s.inputs.map((i) => {
    const m = isWet(i.good) ? 'pipe' : 'belt', { p, port } = ports.filter((k) => k.p.m === m)[taken[m]++];
    return { port, x: p.x };
  });
  const up = low.map(({ port, x }) => {
    const m = BUILDINGS.get(s.recipe!.m)!.ports[port].m, twin = ports.find((k) => k.p.m === m && Math.abs(k.p.x + x) < 1e-6);
    return twin && { port: twin.port, x };
  });
  return { low, up: up.every((k) => !!k) ? (up as Pick[]) : null };
}
export const pitchOf = (s: Step) => Math.max(6, Math.ceil(BUILDINGS.get(s.recipe!.m)!.w));
export const foldable = (s: Step) => !!s.recipe && s.n > 1 && !s.by.length && !!inputPorts(s).up;

/** Arrivée (ou départ) par le haut : la ligne `line` a une extrémité libre, à raccorder. */
export interface Inlet { line: string; good: string; rate: number }
export interface Layout { clip: Clip; area: number; box: Box; inlets: Inlet[]; outlet?: Inlet; /** Lignes à prolonger tout droit jusqu'au mur du bas. */ exits: { line: string; good: string; rate: number }[] }

function layout(steps: Step[], folded: Set<Step>, fed: Set<string>, exit: (g: string) => Door): Omit<Layout, 'area' | 'box'> {
  const { clip, add, link, toward } = builder(draftId);
  const users = steps.map((s) => steps.flatMap((c, i) => (c.inputs.includes(s) ? [i] : [])));
  const lastUse = users.map((u) => u[u.length - 1] ?? -1);
  /** Position d'une étape dans la suite, et ingrédients dans l'ordre des hauteurs de distribution. */
  const index = new Map(steps.map((s, i) => [s, i]));
  const levels = steps.map((s, c) => {
    const ins = s.inputs.map((step, k) => ({ step, k, i: index.get(step)! }));
    // Au sol : seulement si tous les couloirs plus proches s'arrêtent à cette rangée.
    const free = ins.filter(({ i }) => steps.every((_, j) => j <= i || j >= c || lastUse[j] <= c))
      .sort((a, b) => Number(isWet(a.step.good)) - Number(isWet(b.step.good)) || lastUse[b.i] - lastUse[a.i] || a.i - b.i)[0];
    const rest = ins.filter((k) => k !== free).sort((a, b) => Number(isWet(a.step.good)) - Number(isWet(b.step.good)) || a.k - b.k);
    return [...(free ? [{ ...free, level: 0 }] : []), ...rest.map((k, n) => ({ ...k, level: n + 1 }))];
  });

  // Couloirs, du plus proche au plus extérieur. Un piquage en hauteur a besoin de place à côté du couloir.
  const laneX: number[] = [], right: number[] = [];
  for (let i = steps.length - 2; i >= 0; i--) {
    const shared = users[i].length > 1;
    const raised = users[i].slice(0, -1).some((c) => levels[c].find((k) => k.i === i)!.level > 0);
    let from = 1;
    for (let j = i + 1; j < lastUse[i]; j++) from = Math.max(from, right[j]);
    laneX[i] = from + (shared ? 2 : 1);
    right[i] = steps[i].deliver ? 0 : laneX[i] + (raised ? 5 : shared ? 2 : 1);
  }

  const nets: Net[] = [];
  let outlet: Inlet | undefined;
  /** Sorties vers le mur du bas : la dernière descend tout droit, les autres passent à gauche du bloc. */
  const leaving: { end: End; pts: V3[]; z: number; good: string; rate: number; straight?: number }[] = [];
  let bottom = 0;
  steps.forEach((s, c) => {
    const wetOut = isWet(s.good), ground = baseOf(wetOut);
    const open = (end: End, y: number, z: number, pts: V3[]) => {
      // La dernière étape n'a pas de couloir : sa sortie va droit au stockage final.
      if (c === steps.length - 1) { nets[c] = { x: 0, z, end, pts, left: s.rate, users: [] }; return; }
      const x = laneX[c], raised = y !== ground;
      nets[c] = { raised, x, z: raised ? z + 4 : z, end, pts: [...pts, [x, y, z], ...(raised ? [[x, ground, z + 4] as V3] : [])], left: s.rate, users: users[c] };
    };
    if (s.up) {
      // Dernière étape du bloc : plus aucun couloir n'est ouvert, la sortie remonte à l'extérieur de tous.
      const net = nets[c - 1], x = Math.max(...right.slice(0, c)) + 2, type = typeFor(s.good, s.rate);
      link(type, net.end, { p: [x, ground, 0] }, [...net.pts, [x, ground, net.z], [x, ground, 1]]);
      outlet = { line: clip.lines[clip.lines.length - 1].id, good: s.good, rate: s.rate };
      return;
    }
    if (s.deliver) {
      const leave = exit(s.good);
      // Le produit vient de la rangée juste au-dessus : aucun couloir à franchir.
      if (leave === 'floor') {
        // Le passage prend la place du couloir, au bout de la rangée. Une sortie en hauteur redescend d'abord.
        const net = nets[c - 1], z = net.raised ? net.z + 3 : net.z;
        const hole = add(doorFor(s.good, leave), net.x, 0, z, net.raised ? 0 : 3, { label: goodName(s.good).slice(0, 40), io: { g: s.good, q: s.rate, way: 'out' } });
        link(typeFor(s.good, s.rate), net.end, { b: hole.id, port: 0 }, net.raised ? net.pts : net.pts.slice(0, -1));
        bottom = Math.max(bottom, z + 1);
        return;
      }
      if (leave === 'wall') {
        const net = nets[c - 1], last = c === steps.length - 1, z = last ? net.z : Math.ceil(Math.max(bottom + 1, net.z + 4));
        leaving.push({ end: net.end, pts: last ? net.pts : [...net.pts, [net.x, ground, z]], z, good: s.good, rate: s.rate, ...(last && { straight: net.x }) });
        bottom = Math.max(bottom, z + 1);
        return;
      }
      const net = nets[c - 1], half = wetOut ? 3 : 2.5, z = Math.ceil(Math.max(bottom + half, net.z + GAP));
      const store = add(wetOut ? 'buffer' : 'container', wetOut ? -4 : -6, 0, z, 1, { label: goodName(s.good).slice(0, 40), io: { g: s.good, q: s.rate, way: 'out' } });
      link(typeFor(s.good, s.rate), net.end, { b: store.id, port: 0 }, [...net.pts, [net.x, ground, z]]);
      bottom = z + half;
      return;
    }
    if (!s.recipe && fed.has(s.good)) {
      open({ p: [laneX[c], ground, bottom] }, ground, bottom, []);
      nets[c].pts = [];
      return;
    }
    if (!s.recipe) {
      const half = wetOut ? 3 : 2.5, z = Math.ceil(bottom + half);
      const store = add(wetOut ? 'buffer' : 'container', wetOut ? -4 : -6, 0, z, 3, { src: { g: s.good, q: s.rate } });
      bottom = z + half;
      open({ b: store.id, port: 1 }, ground, z, []);
      return;
    }

    const def = BUILDINGS.get(s.recipe.m)!, pitch = pitchOf(s), fold = folded.has(s), ports = inputPorts(s);
    const feed = levels[c].some((k) => k.level) ? 8 : 4;
    const hasBelt = s.recipe.out.some(([g]) => !isWet(g)), raisedOut = hasBelt && s.recipe.out.some(([g]) => isWet(g));
    const gather = raisedOut ? 6 : 4;
    // Distribution : après la rangée précédente, et assez loin du départ de chaque couloir pour s'y raccorder.
    let zIn = fold ? bottom + 2 + gather + def.l + feed : bottom + GAP - 2;
    for (const { i, level } of levels[c]) zIn = Math.max(zIn, nets[i].z + (!level ? GAP : lastUse[i] === c ? 7 : 10));
    zIn = Math.ceil(zIn);
    const zUp = zIn - feed - def.l - gather, zOut = zIn + feed + def.l + gather;
    bottom = zOut + 2;

    const columns = fold ? Math.ceil(s.n / 2) : s.n;
    const set = { rec: s.recipe.id, ...(s.clock !== 1 && { clock: s.clock }) };
    const cx = (i: number) => -Math.ceil(def.w / 2) - i * pitch;
    const low = Array.from({ length: columns }, (_, i) => add(def.id, cx(i), 0, zIn + feed + def.l / 2, 0, set));
    const up = Array.from({ length: s.n - columns }, (_, i) => add(def.id, cx(i), 0, zIn - feed - def.l / 2, 2, set));

    for (const { step, k, i, level } of levels[c]) {
      const wet = isWet(step.good), y = heightAt(level, wet), y0 = baseOf(wet), net = nets[i];
      const need = new Map(s.recipe.in).get(step.good)! * s.n * s.clock, main = typeFor(step.good, need), single = typeFor(step.good, need / s.n);
      let { end, pts } = net, x = net.x, trunk = typeFor(step.good, net.left);
      if (lastUse[i] !== c) {
        // Piquage : le couloir continue tout droit.
        const tap = add(wet ? 'junction' : 'splitter', x, 0, level ? zIn - 6 : zIn, 0);
        link(trunk, end, toward(tap, 0, -1), pts);
        net.end = toward(tap, 0, 1); net.pts = []; net.left -= need;
        end = toward(tap, level ? 1 : -1, 0); pts = []; trunk = main;
        if (level) { x += 4; pts = [[x, y0, zIn - 6]]; }
      } else pts = [...pts, ...(level && !wet ? [] : [[x, y0, level ? zIn - 6 : zIn] as V3])];
      if (level && wet) pts = [...pts, [x, y, zIn - 2], [x, y, zIn]];
      else if (level) {
        const lift = add('lift', x, 0, zIn - 3, 0, { h: y + 1 });
        link(trunk, end, { b: lift.id, port: 0 }, pts);
        end = { b: lift.id, port: 1 }; pts = [[x, y, zIn]]; trunk = main;
      }

      /** Descend jusqu'à une machine, du côté `side` de la distribution. */
      const serve = (type: string, from: End, m: Item, side: 1 | -1, px: number, before: V3[]) => {
        const to = { b: m.id, port: (side === 1 ? ports.low : ports.up!)[k].port };
        if (!level || wet) { link(type, from, to, before); return; }
        const lift = add('lift', px, 0, zIn + 5 * side, side === 1 ? 0 : 2, { h: y + 1, down: true });
        link(type, from, { b: lift.id, port: 0 }, before);
        link(type, { b: lift.id, port: 1 }, to);
      };
      for (let j = 0; j < columns; j++) {
        const px = low[j].x + ports.low[k].x;
        if (j === columns - 1 && !up[j]) {
          serve(j ? single : trunk, end, low[j], 1, px, [...pts, [px, y, zIn], ...(wet ? [[px, y, zIn + 2] as V3] : [])]);
          break;
        }
        const split = add(wet ? 'junction' : 'splitter', px, y - y0, zIn, 1);
        link(j ? main : trunk, end, toward(split, 1, 0), pts);
        serve(single, toward(split, 0, 1), low[j], 1, px, []);
        if (up[j]) serve(single, toward(split, 0, -1), up[j], -1, px, []);
        end = toward(split, -1, 0); pts = [];
      }
    }

    /** Regroupe un objet vers la droite, ou vers la gauche pour un sous-produit. Rangée pliée : tour par la gauche. */
    const collect = (g: string, total: number, dir: 1 | -1) => {
      const wet = isWet(g), y = heightAt(wet && hasBelt ? 1 : 0, wet), main = typeFor(g, total), single = typeFor(g, total / s.n);
      const port = def.ports.findIndex((p) => p.f === 'out' && p.m === (wet ? 'pipe' : 'belt')), dx = def.ports[port].x;
      const around = low[columns - 1].x - Math.ceil(def.w / 2) - 2;
      const stops = [...up.map((m) => ({ m, upper: true })), ...(dir === 1 ? [...low].reverse() : low).map((m) => ({ m, upper: false }))];
      let end!: End, pts: V3[] = [];
      stops.forEach(({ m, upper }, j) => {
        const px = m.x + (upper ? -dx : dx), z = upper ? zUp : zOut, heading = upper ? -1 : dir;
        if (j && !upper && stops[j - 1].upper) pts = [...pts, [around, y, zUp], [around, y, zOut]];
        if (!j) { end = { b: m.id, port }; pts = [[px, y, z]]; return; }
        const join = add(wet ? 'junction' : 'merger', px, y - baseOf(wet), z, heading === 1 ? 3 : 1);
        link(j > 1 ? main : single, end, toward(join, -heading, 0), pts);
        link(single, { b: m.id, port }, toward(join, 0, upper ? 1 : -1));
        end = toward(join, heading, 0); pts = [];
      });
      return { end, y, pts };
    };
    for (const [g, q] of s.by) {
      const h = collect(g, q, -1), left = Math.floor(low[columns - 1].x - def.w / 2), leave = exit(g);
      if (leave === 'wall') { leaving.push({ end: h.end, pts: h.pts, z: zOut, good: g, rate: q }); continue; }
      if (leave === 'floor') {
        const hole = add(doorFor(g, leave), left - 4, 0, zOut, 1, { label: `${goodName(g)} (surplus)`.slice(0, 40), io: { g, q, way: 'out' } });
        link(typeFor(g, q), h.end, { b: hole.id, port: 0 }, h.pts);
        continue;
      }
      const store = add(isWet(g) ? 'buffer' : 'container', left - (isWet(g) ? 6 : 8), 0, zOut, 1, { label: `${goodName(g)} (surplus)`.slice(0, 40), io: { g, q, way: 'out' } });
      link(typeFor(g, q), h.end, { b: store.id, port: 0 }, h.pts);
      bottom = Math.max(bottom, zOut + (isWet(g) ? 3 : 2.5));
    }
    const h = collect(s.good, s.rate, 1);
    open(h.end, h.y, zOut, h.pts);
  });

  // Couloirs de gauche emboîtés : la sortie la plus haute prend le plus extérieur.
  const exits: Layout['exits'] = [], side = leaving.length ? Math.floor(footprint(clip).x0) - 2 : 0;
  leaving.sort((a, b) => b.z - a.z).filter((k) => k.straight === undefined).forEach((k, i) => { k.pts = [...k.pts, [side - 2 * i, baseOf(isWet(k.good)), k.z]]; });
  for (const { end, pts, good, rate, straight } of leaving) {
    const x = straight ?? pts[pts.length - 1][0], y = baseOf(isWet(good));
    link(typeFor(good, rate), end, { p: [x, y, bottom + 2] }, [...pts, [x, y, bottom + 1]]);
    exits.push({ line: clip.lines[clip.lines.length - 1].id, good, rate });
  }

  const root = steps[steps.length - 1];
  if (root.deliver) {
    const inlets = steps.flatMap((s, i) => {
      if (s.recipe || s.deliver || !fed.has(s.good)) return [];
      const line = clip.lines.find((l) => 'p' in l.a && l.a.p[0] === laneX[i])!;
      return [{ line: line.id, good: s.good, rate: s.rate }];
    });
    return { clip, inlets, outlet, exits };
  }
  const out = nets[steps.length - 1], wet = isWet(root.good);
  const store = add(wet ? 'buffer' : 'container', wet ? 6 : 8, 0, out.z, 3, { label: goodName(root.good).slice(0, 40) });
  link(typeFor(root.good, root.rate), out.end, { b: store.id, port: 0 }, out.pts);
  return { clip, inlets: [], exits };
}

/** Emprise au sol, lignes comprises. */
export function footprint(c: Clip): Box {
  return union([...c.items.map(boxOf), ...c.lines.flatMap((l) => l.pts.map(([x, y, z]) => ({ x0: x - 1, x1: x + 1, y0: y, y1: y, z0: z - 1, z1: z + 1 })))])!;
}
export const areaOf = (b: Box) => (b.x1 - b.x0) * (b.z1 - b.z0);

/**
 * Implantations possibles d'une chaîne mise en commun, ou de plusieurs livraisons (`deliver`), de la plus petite à la plus grande.
 * Les apports de `fed` ne sont pas posés : leur ligne arrive par le haut. `quick` : moins d'essais, pour les recherches répétées.
 * `leave` : les livraisons vont à un passage de sol, ou au mur du bas (`exits`), au lieu d'un conteneur.
 * Les identifiants sont provisoires : passer par `withNewIds` avant d'ajouter à un plan de l'utilisateur.
 */
export function layouts(root: Step | Step[], fed = new Set<string>(), quick = false, leave: (g: string) => Door = () => ''): Layout[] {
  const out: Layout[] = [], tried = new Set<string>();
  for (let order = 0; order < 4; order += quick ? 2 : 1) {
    const steps = sequence(Array.isArray(root) ? root : [root], order, fed), key = steps.map((s) => s.good).join();
    if (tried.has(key)) continue;
    tried.add(key);
    // Plier une rangée ne sert que si elle dépasse les autres : on plie de la plus longue à la plus courte.
    const long = steps.filter(foldable).sort((a, b) => b.n * pitchOf(b) - a.n * pitchOf(a));
    const jump = quick ? Math.max(1, Math.ceil(long.length / 3)) : 1;
    for (let k = 0; k < long.length + jump; k += jump) {
      const made = layout(steps, new Set(long.slice(0, k)), fed, leave), box = footprint(made.clip);
      out.push({ ...made, box, area: areaOf(box) });
    }
  }
  return out.sort((a, b) => a.area - b.area);
}
