import { BUILDINGS, FOUNDATION, LINES, PIPE_Y, PORT_Y } from './catalog.ts';
import { analyse, boxOf, defOf, isBuildingEnd, isSlab, lineBoxes, outside, overlap, portWorld, rot, route, uid, type Box, type Clip, type Dir, type End, type Factory, type Item, type Line, type Plan, type Production, type Stock, type V3 } from './model.ts';
import { doorFor, isWet, typeFor } from './builder.ts';
import { maze } from './maze.ts';
import { goodName } from './recipes.ts';

/*
 * Liaisons entre lignes de production, au même étage ou non.
 * Un départ et une arrivée sont des passages de sol (`Item.io`). Une liaison remplace chacun par un convoyeur vertical (ou un tuyau)
 * de même emprise et de même identifiant : les lignes qui y sont raccordées ne changent pas. Entre les deux, un convoyeur passe en hauteur,
 * au-dessus des machines d'un étage. Plusieurs clients : un répartiteur devant chacun, sauf le dernier.
 * Un client servi par plusieurs départs a un groupeur devant lui.
 * Les stocks du rez-de-chaussée (stocks.ts) sont reliés de la même façon : ceux d'entrée comme une ligne qui fournit, ceux de sortie comme
 * un client de plus, servi par le trop-plein d'un répartiteur intelligent. Faute de passage à l'intérieur, une liaison sort par un mur,
 * longe la façade et rentre à l'étage voulu.
 */

/** Hauteur, au-dessus du sol d'un étage, d'une ligne posée en `level`. */
export const floorY = (f: Factory, floor: number) => f.y + (floor ? (f.ground ?? f.height) + (floor - 1) * f.height : 0);
export const heightOf = (f: Factory, floor: number) => (floor ? f.height : f.ground ?? f.height);
/** Ligne ou stock : ce qui possède des arrivées et des départs. */
export type Owner = Pick<Production, 'id' | 'name' | 'floor' | 'ids'>;
export const stockName = (s: Stock) => `Stock de ${goodName(s.good)}`;
export const ownerOf = (s: Stock): Owner => ({ id: s.id, name: stockName(s), floor: 0, ids: s.ids });
export const isLift = (it: Item) => defOf(it).shape === 'lift';
/** Largeur, hors du terrain, où une liaison peut longer la façade. */
const FACADE = 10;
/** Recherches de chemin (maze.ts) permises pour une hauteur donnée. */
const MAZES = 60;
/** Recherches permises par essai et en tout, pour que le calcul reste court ; un nombre, pas une durée : le résultat ne dépend pas de l'ordinateur. */
const EFFORT = 1000, ALL_EFFORT = 2500;
let spent = 0;
const LOW = 6, STEP = 3, MAX_LIFT = 51, MIN_LIFT = BUILDINGS.get('lift')!.h;

/** Retire les liaisons : chaque passage redevient une arrivée ou un départ ordinaire. */
export function unlink(plan: Plan) {
  const f = plan.factory!;
  for (const id of f.links) { delete plan.items[id]; delete plan.lines[id]; }
  f.links = [];
  for (const p of [...f.lines, ...f.stocks.map(ownerOf)]) for (const id of p.ids) {
    const it = plan.items[id], line = f.lines.includes(p as Production);
    if (!it?.io || !isLift(it)) continue;
    const { h: _h, down: _down, turnIn: _in, turnOut: _out, pump: _pump, ...rest } = it, { g, q, way } = it.io;
    plan.items[id] = { ...rest, t: doorFor(g, 'floor'), y: floorY(f, p.floor), ...(way === 'in' && line && { src: { g, q } }) };
  }
}

export const doorsOf = (plan: Plan, p: Pick<Owner, 'ids'>, way: 'in' | 'out', g?: string) =>
  p.ids.map((id) => plan.items[id]).filter((i) => i?.io?.way === way && (i.t.startsWith('floor') || isLift(i)) && (!g || i.io.g === g));
/** Quantité que les autres lignes prennent à `p`. */
export function demandOn(plan: Plan, p: Pick<Owner, 'id'>, g: string, except = ''): number {
  return plan.factory!.lines.filter((k) => k.id !== except && k.avail[g]?.from === p.id).reduce((n, k) => n + doorsOf(plan, k, 'in', g).reduce((s, i) => s + i.io!.q, 0), 0);
}

/** Groupeur commun à plusieurs départs, posé avec le premier. */
interface Hub { item?: Item; H: number; free: number[] }
interface Port { it: Item; floor: number; /** Part servie. */ q: number; hub?: Hub; /** Stock de produits : ne reçoit que le surplus. */ spare?: boolean }
interface Head { end: End; p: V3; dir: Dir }
/** Où amener la ligne : `items[0]` la reçoit, par le côté de son choix (ou un connecteur libre du groupeur) ; `then` : ce qui reste à relier ensuite. */
interface Goal { to: Port; items: Item[]; then: { from: Head; to: Head }[] }

interface Net { good: string; from: Port; to: Port[]; left: number; line?: Production }
/** Répartit les clients entre les départs de chaque ligne et de chaque stock d'entrée ; avec ce qui reste à chaque départ. */
function share(plan: Plan): { nets: Net[]; notes: string[] } {
  const f = plan.factory!, nets: Net[] = [], notes: string[] = [];
  for (const a of [...f.lines, ...f.stocks.filter((s) => s.way === 'in').map(ownerOf)]) {
    const line = f.lines.find((l) => l === a), own = line ? doorsOf(plan, a, 'out').map((i) => i.io!.g) : [];
    const goods = new Set([...f.lines.flatMap((b) => Object.entries(b.avail).filter(([, k]) => k.from === a.id).map(([g]) => g)), ...own]);
    for (const g of goods) {
      const users = f.lines.filter((b) => b.avail[g]?.from === a.id);
      const outs = doorsOf(plan, a, 'out', g).map((it): Net => ({ good: g, from: { it, floor: a.floor, q: 0 }, to: [], left: it.io!.q, line }));
      const ins = users.flatMap((b) => doorsOf(plan, b, 'in', g).map((it) => ({ it, floor: b.floor, q: it.io!.q }))).sort((x, y) => y.it.io!.q - x.it.io!.q);
      nets.push(...outs);
      if (!ins.length) continue;
      if (!outs.length) { notes.push(`${a.name} n'a pas de départ de ${goodName(g)} à relier.`); continue; }
      for (const to of ins) {
        const enough = outs.filter((k) => k.left >= to.q - 1e-3).sort((x, y) => x.left - y.left)[0];
        if (enough) { enough.to.push(to); enough.left -= to.q; continue; }
        // Aucun départ ne suffit seul : on en réunit jusqu'à trois.
        const some = outs.filter((k) => k.left > 0.01).sort((x, y) => y.left - x.left).slice(0, 3), hub: Hub | undefined = some.length > 1 ? { H: 0, free: [] } : undefined;
        let need = to.q;
        for (const k of some.length ? some : [outs[0]]) {
          if (need <= 1e-3) break;
          const q = some.length ? Math.min(need, k.left) : need;
          k.to.push({ ...to, q, hub }); k.left -= q; need -= q;
        }
        if (!line && need > 0.01) notes.push(`${a.name} : une arrivée a besoin de plus de trois conteneurs à la fois. Choisissez moins de conteneurs, avec un convoyeur plus rapide.`);
      }
    }
  }
  return { nets, notes };
}
/** Ce produit de la ligne `p` descend-il au stock ? Un départ choisi par l'utilisateur est respecté. */
export const collected = (f: Factory, p: Production, g: string) =>
  p.goods.find((k) => k.good === g)?.door === undefined && (f.collect || f.stocks.some((s) => s.way === 'out' && s.good === g));
const capOf = (id: string) => LINES.get(id)!.rate!;
/** Départs à ramener au stock, groupés par conteneur : un groupeur en réunit jusqu'à trois du même étage. */
function toStock(f: Factory, nets: Net[]): Map<string, Net[][]> {
  const out = new Map<string, { group: Net[]; left: number }[]>();
  for (const n of [...nets].sort((a, b) => b.left - a.left)) {
    // Une jonction ne trie pas un surplus de liquide : seul un départ entier descend.
    if (!n.line || n.left < 0.01 || (n.to.length && isWet(n.good)) || !collected(f, n.line, n.good)) continue;
    const s = f.stocks.find((k) => k.way === 'out' && k.good === n.good && !k.auto), cap = capOf(s?.line ?? (isWet(n.good) ? n.line.pipe : n.line.belt));
    const all = out.get(n.good) ?? [], bin = all.find((b) => b.left >= n.left - 1e-3 && b.group.length < 3 && b.group[0].from.floor === n.from.floor);
    if (bin) { bin.group.push(n); bin.left -= n.left; } else all.push({ group: [n], left: cap - n.left });
    out.set(n.good, all);
  }
  return new Map([...out].map(([g, all]) => [g, all.map((b) => b.group)]));
}
/** Pour chaque produit à ranger : quantité par conteneur, et convoyeur suffisant. */
export function stockNeeds(plan: Plan): Map<string, { loads: number[]; line: string }> {
  return new Map([...toStock(plan.factory!, share(plan).nets)].map(([g, bins]) => {
    const loads = bins.map((b) => b.reduce((n, k) => n + k.left, 0));
    return [g, { loads, line: typeFor(g, Math.max(...loads)) }];
  }));
}

/** Refait toutes les liaisons ; renvoie ce qui n'a pas pu être relié. Plusieurs essais : les liaisons qui échouent passent en premier. */
export function relink(plan: Plan): string[] {
  const urgent: string[] = [];
  let best = { round: 0, fails: Infinity, urgent }, total = 0;
  for (let round = 0; round < 6 && total < ALL_EFFORT; round++) {
    spent = 0;
    const { notes, failed } = attempt(plan, urgent, round);
    if (!failed.length) return notes;
    total += spent;
    if (failed.length < best.fails) best = { round, fails: failed.length, urgent: [...urgent] };
    for (const k of failed) if (!urgent.includes(k)) urgent.unshift(k);
  }
  spent = 0;
  return attempt(plan, best.urgent, best.round, true).notes;
}
function attempt(plan: Plan, urgent: string[], round: number, last = false): { notes: string[]; failed: string[] } {
  unlink(plan);
  const f = plan.factory!, notes: string[] = [], failed: string[] = [];
  const shared = share(plan);
  notes.push(...shared.notes);
  for (const [g, bins] of toStock(f, shared.nets)) {
    const s = f.stocks.find((k) => k.way === 'out' && k.good === g), doors = s ? doorsOf(plan, s, 'in', g) : [];
    bins.forEach((group, i) => {
      const it = doors[i], hub: Hub | undefined = group.length > 1 ? { H: 0, free: [] } : undefined;
      if (it) for (const n of group) n.to.push({ it, floor: 0, q: n.left, hub, spare: n.to.length > 0 });
    });
  }
  const nets = shared.nets.filter((n) => n.to.length);
  if (!nets.length) return { notes, failed };

  // Tout ce qui est déjà posé, sauf les passages à relier.
  const mine = new Set(nets.flatMap((n) => [n.from, ...n.to].map((k) => k.it.id))), { paths } = analyse(plan);
  const solid = Object.values(plan.items).filter((i) => !mine.has(i.id)).map((i): Solid => ({ slab: isSlab(i), box: boxOf(i), id: i.id }));
  const wires = Object.values(plan.lines).map((l) => ({ l, boxes: lineBoxes(outside(plan, l, paths[l.id])) }))
    .flatMap(({ l, boxes }) => boxes.map((box) => ({ box, ends: [l.a, l.b].filter(isBuildingEnd).map((e) => e.b) })));
  // Tant qu'un passage n'est pas relié, on garde libre sa montée au-dessus d'un conteneur, ou sa descente sous le plancher d'un étage.
  const stocked = new Set(f.stocks.flatMap((s) => s.ids)), ceiling = f.floors > 1 ? floorY(f, 1) - 1 : f.y + 24;
  const drop = (id: string): Box => { const b = boxOf(plan.items[id]); return b.y0 > f.y + 5 ? { ...b, y0: b.y0 - 5 } : b; };
  const hung = round % 2 ? [] : [...mine].filter((id) => !stocked.has(id)).map(drop);
  const holdOf = (id: string): Box => {
    if (!stocked.has(id)) return round % 2 ? boxOf(plan.items[id]) : drop(id);
    const b = boxOf(plan.items[id]), tall = { ...b, y1: Math.max(b.y1, ceiling) };
    return hung.some((h) => overlap(h, tall)) ? { ...tall, y1: Math.max(b.y1, ceiling - 5) } : tall;
  };
  const waiting = new Map([...mine].map((id) => [id, holdOf(id)]));

  const rank = (n: (typeof nets)[number]) => { const i = urgent.indexOf(n.from.it.id); return i < 0 ? urgent.length : i; };
  // Les départs qui partagent un groupeur se suivent, de proche en proche : un groupeur n'a qu'une hauteur.
  const kin = (n: Net) => {
    const list = [n];
    for (const k of list) for (const o of nets) if (!list.includes(o) && o.to.some((t) => t.hub && k.to.some((u) => u.hub === t.hub))) list.push(o);
    return list;
  };
  const queue: Net[] = [];
  for (const n of [...nets].sort((a, b) => rank(a) - rank(b) || a.to.length - b.to.length)) if (!queue.includes(n)) queue.push(...kin(n));
  for (const net of queue) {
    for (const k of [net.from, ...net.to]) waiting.delete(k.it.id);
    const blocks = [...solid, ...[...waiting.values()].map((box) => ({ slab: false, box }))];
    const attach = (to: Port[]) => connect(f, { ...net, to }, blocks, wires, round, 0) ?? (f.outside ? pierce(f, connect(f, { ...net, to }, blocks, wires, round, FACADE), blocks, wires) : null);
    let clip = attach(net.to);
    if (!clip && last && net.to.length > 1) {
      // Tous les clients à la fois, c'est impossible : on en relie le plus possible.
      let some: Port[] = [];
      for (const k of net.to) { const more = attach([...some, k]); if (more) { clip = more; some = [...some, k]; } }
      const left = net.to.filter((k) => !some.includes(k)), who = (k: Port) => [...f.lines, ...f.stocks.map(ownerOf)].find((o) => o.ids.includes(k.it.id))?.name;
      for (const k of left) if (!k.hub?.item) waiting.set(k.it.id, holdOf(k.it.id));
      if (clip) notes.push(`Liaison impossible pour ${goodName(net.good)} vers ${[...new Set(left.map(who))].join(', ')} : pas de passage libre. Déplacez une ligne, ou augmentez la hauteur des étages.`);
    }
    if (!clip) {
      failed.push(net.from.it.id);
      const pile = f.stocks.find((s) => s.ids.includes(net.from.it.id));
      for (const k of [net.from, ...net.to]) if (!k.hub?.item) waiting.set(k.it.id, holdOf(k.it.id));
      notes.push(`Liaison impossible pour ${goodName(net.good)} : pas de passage libre. ${pile && pile.ids.length > 3 ? 'Rangez cet arrivage dans moins de conteneurs, avec un convoyeur plus rapide, déplacez' : 'Déplacez'} une ligne, ou augmentez la hauteur des étages.`);
      continue;
    }
    for (const i of clip.items) {
      if (plan.items[i.id] && !mine.has(i.id)) continue; // groupeur déjà posé
      if (!mine.has(i.id)) f.links.push(i.id); plan.items[i.id] = i; solid.push({ slab: false, box: boxOf(i), id: i.id });
    }
    for (const l of clip.lines) {
      f.links.push(l.id); plan.lines[l.id] = l;
      const ends = [l.a, l.b].filter(isBuildingEnd).map((e) => e.b);
      for (const box of lineBoxes(outside(plan, l, route(plan, l, solid.filter((s) => !s.slab).map((s) => s.box))))) wires.push({ box, ends });
    }
  }
  return { notes, failed };
}

type Solid = { slab: boolean; box: Box; id?: string };
type Wire = { box: Box; ends: string[] };

const landOf = (f: Factory): Box => ({ x0: f.x, x1: f.x + f.w * FOUNDATION, z0: f.z, z1: f.z + f.l * FOUNDATION, y0: -Infinity, y1: Infinity });
/** Pose un trou mural là où une liaison franchit la façade tout droit, s'il a la place. */
function pierce(f: Factory, clip: Clip | null, solid: Solid[], wires: Wire[]): Clip | null {
  if (!clip) return null;
  const { x0, x1, z0, z1 } = landOf(f), world = { items: Object.fromEntries(clip.items.map((i) => [i.id, i])) }, items = [...clip.items], lines: Line[] = [];
  const strung = clip.lines.map((l) => ({ id: l.id, boxes: lineBoxes(outside(world, l, route(world, l, []))) }));
  for (const whole of clip.lines) {
    let l = whole, from = 0;
    const path = route(world, whole, []), wet = whole.t.startsWith('pipe');
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], along = a[2] === b[2] ? 0 : 2, walls = along ? [z0, z1] : [x0, x1];
      const at = walls.find((w) => (a[along] - w) * (b[along] - w) < 0), across = a[2 - along], [m0, m1] = along ? [x0, x1] : [z0, z1];
      if (at === undefined || across < m0 || across > m1) continue;
      // Il faut un bout droit de chaque côté, plus long devant un bâtiment que devant un virage.
      if (Math.abs(a[along] - at) < (i === 1 ? 5.5 : 2.6) || Math.abs(b[along] - at) < (i === path.length - 1 ? 5.5 : 2.6)) continue;
      const s = Math.sign(b[along] - a[along]), r = [0, 1, 2, 3].find((k) => { const [x, z] = rot(0, 1, k); return along ? z === s : x === s; })!;
      const it: Item = { id: uid(), t: doorFor(wet ? 'Water' : 'IronPlate', 'wall'), x: along ? across : at, y: a[1] - (wet ? PIPE_Y : PORT_Y), z: along ? at : across, r }, box = boxOf(it);
      if (solid.some((k) => !k.slab && overlap(k.box, box)) || wires.some((k) => overlap(k.box, box)) || items.some((k) => overlap(boxOf(k), box))
        || strung.some((k) => k.id !== whole.id && k.boxes.some((c) => overlap(c, box)))) continue;
      items.push(it);
      lines.push({ id: uid(), t: l.t, a: l.a, b: { b: it.id, port: 0 }, pts: path.slice(from + 1, i) });
      l = { ...l, a: { b: it.id, port: 1 }, pts: path.slice(i, -1) }; from = i - 1;
    }
    lines.push(l);
  }
  return { items, lines };
}

function connect(f: Factory, net: Net, solid: Solid[], wires: Wire[], round: number, beyond: number): Clip | null {
  const wet = isWet(net.good), floors = [net.from, ...net.to].map((k) => k.floor), lo = Math.min(...floors), hi = Math.max(...floors);
  const inner = landOf(f), land: Box = { ...inner, x0: inner.x0 - beyond, x1: inner.x1 + beyond, z0: inner.z0 - beyond, z1: inner.z1 + beyond };
  let tries = 0, mazes = 0;

  const liftFits = (h: number) => h >= MIN_LIFT && h <= MAX_LIFT;
  /** Passage transformé en colonne, raccordée à une ligne de hauteur `H`. */
  const column = (k: Port, H: number): Item | null => {
    const y = floorY(f, k.floor), below = H < y, out = k.it.io!.way === 'out', h = below ? y + 3 - H : H - y + 1;
    if (!liftFits(h)) return null;
    const { src: _src, ...rest } = k.it, down = below === out;
    return { ...rest, t: wet ? 'riser' : 'lift', y: below ? H - 1 : y, h, ...(down && { down }) };
  };
  const head = (it: Item, port: number, into = !port): Head => { const w = portWorld(it, port); return { end: { b: it.id, port }, p: w.p, dir: into ? { x: -w.dir!.x, z: -w.dir!.z } : w.dir! }; };
  const join = wet ? { t: 'junction', out: 1, ins: [0, 2, 3] } : { t: 'merger', out: 3, ins: [0, 1, 2] };
  const turns = (it: Item, k: 'turnIn' | 'turnOut') => [0, 1, 3, 2].map((t): Item => ({ ...it, [k]: t || undefined }));
  /** Façons d'entrer dans un objectif : l'élément, tourné au besoin, et le connecteur à prendre. */
  const ways = (g: Goal): { it: Item; at: Head }[] => {
    const [it] = g.items, hub = g.to.hub;
    if (it.t === join.t) return (hub!.item ? hub!.free : join.ins).map((k) => ({ it, at: head(it, k, true) }));
    return turns(it, 'turnIn').map((k) => ({ it: k, at: head(k, 0) }));
  };
  const swap = (items: Item[], it: Item) => items.map((i) => (i.id === it.id ? it : i));
  const clear = (it: Item, made: Item[], strung: Wire[]) => {
    const b = boxOf(it), lift = isLift(it);
    return b.x0 >= land.x0 && b.x1 <= land.x1 && b.z0 >= land.z0 && b.z1 <= land.z1 && !solid.some((s) => !(s.slab && lift) && overlap(s.box, b))
      && !made.some((m) => overlap(boxOf(m), b)) && ![...wires, ...strung].some((w) => !w.ends.includes(it.id) && overlap(w.box, b));
  };

  /** Ligne de `a` à `b`, sans rien traverser ; quelques détours sont essayés. */
  const string = (type: string, a: Head, b: Head, items: Item[], strung: Wire[]): { line: Line; wires: Wire[] } | null => {
    const world = { items: Object.fromEntries(items.map((i) => [i.id, i])) }, near: Box = {
      x0: Math.min(a.p[0], b.p[0]) - 20, x1: Math.max(a.p[0], b.p[0]) + 20, z0: Math.min(a.p[2], b.p[2]) - 20, z1: Math.max(a.p[2], b.p[2]) + 20, y0: Math.min(a.p[1], b.p[1]) - 0.5, y1: Math.max(a.p[1], b.p[1]) + 0.5 };
    const ids = [a.end, b.end].filter(isBuildingEnd).map((e) => e.b);
    const hard = solid.filter((s) => overlap(s.box, near) && !(s.id && ids.includes(s.id))).map((s) => s.box), cables = [...wires, ...strung].filter((w) => overlap(w.box, near));
    const own = items.map((i) => ({ id: i.id, box: boxOf(i) })).filter((i) => overlap(i.box, near));
    const avoid = [...hard, ...cables.map((c) => c.box), ...own.map((i) => i.box)];
    const side = (h: Head, ahead: number, k: number): V3 => [h.p[0] + h.dir.x * ahead - h.dir.z * k, h.p[1], h.p[2] + h.dir.z * ahead + h.dir.x * k];
    const off = [0, 6, -6, 12, -12], first = off.map((k) => side(a, 4, k)), last = off.map((k) => side(b, -4, k));
    const test = (pts: V3[]): { line: Line; wires: Wire[] } | null => {
      const line: Line = { id: uid(), t: type, a: a.end, b: b.end, pts };
      // Tous les virages sont enregistrés : le tracé ne dépend plus de ce qui l'entoure.
      line.pts = route(world, line, avoid).slice(1, -1);
      let path = [a.p, ...line.pts, b.p], still = 0;
      const free = (boxes: Box[]) => boxes.every((k) => k.x0 >= land.x0 && k.x1 <= land.x1 && k.z0 >= land.z0 && k.z1 <= land.z1 && !hard.some((s) => overlap(s, k))
        && !own.some((i) => !ids.includes(i.id) && overlap(i.box, k)) && !cables.some((c) => overlap(c.box, k)));
      if (!free(lineBoxes(outside(world, line, path)))) return null;
      // Un tracé qui dépend encore des obstacles changerait à l'affichage : on le refait jusqu'à ce qu'il ne bouge plus.
      for (let k = 0; k < 6 && still < 2; k++) {
        const next = route(world, line, k % 2 ? [] : [...hard, ...own.map((i) => i.box)]);
        still = JSON.stringify(next) === JSON.stringify(path) ? still + 1 : 0;
        path = next; line.pts = path.slice(1, -1);
      }
      if (still < 2) return null;
      const back = path.some((p, i) => i > 1 && (p[0] - path[i - 1][0]) * (path[i - 1][0] - path[i - 2][0]) + (p[2] - path[i - 1][2]) * (path[i - 1][2] - path[i - 2][2]) < -1e-6);
      if (back) return null;
      const boxes = lineBoxes(outside(world, line, path));
      return free(boxes) ? { line, wires: boxes.map((box) => ({ box, ends: ids })) } : null;
    };
    const plain = test([]);
    if (plain) return plain;
    if (mazes++ < MAZES && spent++ < EFFORT && Math.abs(a.p[1] - b.p[1]) < 0.01) {
      const flat = { ...land, y0: a.p[1] - 0.4, y1: a.p[1] + 0.4 };
      const pts = maze(a, b, [...solid.map((s) => s.box), ...wires.map((w) => w.box), ...strung.map((w) => w.box), ...items.map(boxOf)].filter((k) => overlap(k, flat)), land);
      const found = pts && test(pts);
      if (found || !pts) return found;
    }
    for (const pts of [...first.slice(1).map((p) => [p]), ...last.slice(1).map((p) => [p]), ...first.flatMap((p) => last.map((q) => [p, q]))] as V3[][]) {
      if (tries++ > 1500 || spent > EFFORT) return null;
      const done = test(pts);
      if (done) return done;
    }
    return null;
  };

  // Devant un groupeur, le partage entre départs n'est pas fixé : la ligne peut prendre tout ce que le départ donne.
  const most = net.from.it.io!.q, rate = (k: Goal) => (k.to.hub ? Math.min(most, k.to.it.io!.q) : k.to.q);
  // D'abord les clients que ce départ sert seul, puis ceux qu'il aide à servir, et le stock en dernier.
  const rank = (k: Goal) => (k.to.spare ? 2 : k.to.hub ? 1 : 0);

  /**
   * Autre façon de relier `start` aux objectifs, quand `run` échoue : une première ligne, puis chaque client se branche,
   * par un répartiteur, sur n'importe quel bout droit de ce qui est déjà posé.
   */
  const tree = (start: Head, goals: Goal[], base: Item[], H: number): Clip | null => {
    interface Wired { line: Line; wires: Wire[]; /** Ce que la ligne alimente. */ feeds: Goal[]; leg?: boolean }
    let items = base, all: Wired[] = [];
    const wiresOf = (list: Wired[]) => list.flatMap((k) => k.wires);
    /** Ligne vers un objectif, et ce qui la suit. */
    const reach = (g: Goal, at: Head, stuff: Item[], list: Wired[]): { items: Item[]; made: Wired[] } | null => {
      for (const { it, at: entry } of ways(g)) {
        const now = swap(stuff, it), made: Wired[] = [];
        for (const leg of [{ from: at, to: entry }, ...g.then]) {
          const s = string(typeFor(net.good, g.to.it.io!.q), leg.from, leg.to, now, wiresOf([...list, ...made]));
          if (!s) break;
          made.push({ ...s, feeds: [g], leg: leg.from !== at });
        }
        if (made.length === g.then.length + 1) return { items: now, made };
      }
      return null;
    };
    const far = (g: Goal) => Math.hypot(g.items[0].x - start.p[0], g.items[0].z - start.p[2]);
    for (const g of [...goals].sort((a, b) => rank(a) - rank(b) || far(b) - far(a))) {
      if (!all.length) { const r = reach(g, start, items, []); if (!r) return null; items = r.items; all = r.made; continue; }
      const world = { items: Object.fromEntries(items.map((i) => [i.id, i])) }, taps: { on: Wired; path: V3[]; i: number; p: V3; dir: Dir }[] = [];
      for (const on of all) if (!on.leg) {
        const path = route(world, on.line, []);
        for (let i = 1; i < path.length; i++) {
          const a = path[i - 1], b = path[i], long = Math.abs(b[0] - a[0]) + Math.abs(b[2] - a[2]), dir = { x: Math.sign(b[0] - a[0]), z: Math.sign(b[2] - a[2]) };
          for (let d = i === 1 ? 5 : 4; d <= long - (i === path.length - 1 ? 5 : 4); d += 3) taps.push({ on, path, i, p: [a[0] + dir.x * d, H, a[2] + dir.z * d], dir });
        }
      }
      const { x, z } = g.items[0], near = (t: V3) => Math.abs(t[0] - x) + Math.abs(t[2] - z);
      let tried = 0, done = false;
      for (const { on, path, i, p, dir } of taps.sort((a, b) => near(a.p) - near(b.p))) {
        const r = [0, 1, 2, 3].find((k) => { const [u, v] = rot(0, 1, k); return u === dir.x && v === dir.z; })!, mine = rank(g), smart = !wet && on.feeds.some((k) => rank(k) < mine);
        const split: Item = { id: uid(), t: wet ? 'junction' : smart ? 'splitter-smart' : 'splitter', x: p[0], y: H - 1, z: p[2], r }, rest = all.filter((k) => k !== on);
        if (!clear(split, items, wiresOf(rest))) continue;
        if (++tried > 8) break;
        const now = [...items, split], w2 = { items: { ...world.items, [split.id]: split } };
        const half = (a: End, b: End, pts: V3[]): Wired => {
          const line: Line = { id: uid(), t: on.line.t, a, b, pts };
          return { line, feeds: on.feeds, wires: lineBoxes(outside(w2, line, route(w2, line, []))).map((box) => ({ box, ends: [a, b].filter(isBuildingEnd).map((e) => e.b) })) };
        };
        const up = half(on.line.a, { b: split.id, port: 0 }, path.slice(1, i)), down = half({ b: split.id, port: 1 }, on.line.b, path.slice(i, -1));
        for (const port of [2, 3]) {
          const got = reach(g, head(split, port), now, [...rest, up, down]);
          if (!got) continue;
          items = smart ? swap(got.items, { ...split, over: port }) : got.items;
          up.feeds = [...on.feeds, g];
          // Tout ce qui est en amont porte aussi ce client.
          for (let at = on.line.a; isBuildingEnd(at);) { const id: string = at.b, before = rest.find((k) => isBuildingEnd(k.line.b) && k.line.b.b === id); if (!before) break; before.feeds = [...before.feeds, g]; at = before.line.a; }
          all = [...rest, up, down, ...got.made]; done = true;
          break;
        }
        if (done) break;
      }
      if (!done) return null;
    }
    for (const k of all) if (!k.leg) k.line.t = typeFor(net.good, Math.min(most, k.feeds.reduce((n, g) => n + rate(g), 0)));
    return { items, lines: all.map((k) => k.line) };
  };

  /** Relie `start` à tous les objectifs, un répartiteur devant chacun sauf le dernier. */
  const run = (start: Head, goals: Goal[], base: Item[], H: number): Clip | null => {
    const step = (from: Head, left: Goal[], items: Item[], lines: Line[], strung: Wire[]): Clip | null => {
      const finish = (g: Goal, at: Head, stuff: Item[], ls: Line[], ws: Wire[]): { items: Item[]; lines: Line[]; ws: Wire[] } | null => {
        for (const { it: goal, at: entry } of ways(g)) {
          const now = swap(stuff, goal);
          let l = ls, w = ws, ok = true;
          for (const leg of [{ from: at, to: entry }, ...g.then]) {
            const s = string(typeFor(net.good, leg.from === at ? rate(g) : g.to.it.io!.q), leg.from, leg.to, now, w);
            if (!s) { ok = false; break; }
            l = [...l, s.line]; w = [...w, ...s.wires];
          }
          if (ok) return { items: now, lines: l, ws: w };
        }
        return null;
      };
      if (left.length === 1) { const r = finish(left[0], from, items, lines, strung); return r && { items: r.items, lines: r.lines }; }
      const order = [...left].sort((a, b) => Math.hypot(a.items[0].x - from.p[0], a.items[0].z - from.p[2]) - Math.hypot(b.items[0].x - from.p[0], b.items[0].z - from.p[2]));
      for (const g of left.length > 3 ? order.slice(0, 2) : order) for (const { at } of ways(g)) for (const d of [6, 9]) {
        const { p, dir } = at, r = [0, 1, 2, 3].find((k) => { const [x, z] = rot(0, 1, k); return x === dir.x && z === dir.z; })!;
        // D'abord les clients que ce départ sert seul, puis ceux qu'il aide à servir, et le stock en dernier.
        const others = left.filter((k) => k !== g), mine = rank(g), ranks = others.map(rank), first = ranks.every((k) => k >= mine), spare = !wet && ranks.some((k) => k !== mine);
        if (spare && !first && !ranks.every((k) => k <= mine)) continue;
        const split: Item = { id: uid(), t: wet ? 'junction' : spare ? 'splitter-smart' : 'splitter', x: p[0] - dir.x * d, y: H - 1, z: p[2] - dir.z * d, r };
        if (!clear(split, items, strung)) continue;
        const now = [...items, split], sum = Math.min(most, left.reduce((n, k) => n + rate(k), 0)), into = string(typeFor(net.good, sum), from, head(split, 0), now, strung);
        if (!into) continue;
        const done = finish(g, head(split, 1), now, [...lines, into.line], [...strung, ...into.wires]);
        if (!done) continue;
        for (const port of [2, 3]) {
          // Le stock ne prend que ce que les clients laissent.
          const rest = step(head(split, port), others, spare ? swap(done.items, { ...split, over: first ? port : 1 }) : done.items, done.lines, done.ws);
          if (rest) return rest;
        }
      }
      return null;
    };
    return step(start, goals, base, [], []);
  };

  const layers = (s: number): number[] => {
    const y = floorY(f, s), top = s < f.floors - 1 ? y + heightOf(f, s) - 4 : Infinity, out: number[] = [];
    // Dernier étage : d'abord juste au-dessus de ce qui s'y trouve.
    const crest = Math.ceil(Math.max(y + LOW, ...solid.filter((k) => k.box.y0 < y + 40 && k.box.y1 > y).map((k) => k.box.y1 + 2)));
    if (top < Infinity) for (let H = top; H >= y + LOW; H -= STEP) out.push(H); else { for (let H = Math.min(crest, y + 40); H <= y + 49; H += STEP) out.push(H); for (let H = Math.min(crest, y + 40) - STEP; H >= y + LOW; H -= STEP) out.push(H); }
    // À chaque nouvel essai, on commence à une autre hauteur.
    const from = round % Math.max(1, Math.min(4, out.length));
    return [...out.slice(from), ...out.slice(0, from)];
  };
  const storeys = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  if (hi > lo) storeys.pop();
  for (const s of [...storeys, ...(hi > lo ? [hi] : [])]) for (const H of layers(s)) {
    tries = mazes = 0;
    const start = column(net.from, H);
    if (!start || !clear(start, [], [])) continue;
    const goals: Goal[] = [], items = [start];
    for (const to of net.to) {
      if (to.hub) {
        const g = to.hub.item ? (to.hub.H === H ? { to, items: [to.hub.item], then: [] } : null) : gather(to, H, s, items);
        if (!g) break;
        goals.push(g); items.push(...g.items);
        continue;
      }
      const end = column(to, H);
      if (end && clear(end, items, [])) { goals.push({ to, items: [end], then: [] }); items.push(end); continue; }
      // Trop loin, ou un étage intermédiaire est occupé au même endroit : une colonne ailleurs, puis une seconde ligne en hauteur.
      const g = shaft(to, H, s, items);
      if (!g) break;
      goals.push(g); items.push(...g.items);
    }
    if (goals.length < net.to.length) continue;
    for (const way of goals.length > 1 ? [run, tree] : [run]) for (const from of turns(start, 'turnOut')) {
      if (way === tree) mazes = Math.min(mazes, MAZES - 20);
      const clip = way(head(from, 1), goals, swap(items, from), H);
      if (!clip) continue;
      // Connecteurs encore libres des groupeurs, pour les départs suivants.
      for (const { hub } of net.to) if (hub) {
        const used = new Set(clip.lines.flatMap((l) => (isBuildingEnd(l.b) ? [`${l.b.b}:${l.b.port}`] : [])));
        const g = goals.find((k) => k.to.hub === hub)!;
        hub.free = (hub.item ? hub.free : join.ins).filter((k) => !used.has(`${g.items[0].id}:${k}`));
        hub.item = g.items[0]; hub.H = H;
      }
      return clip;
    }
  }
  return null;

  /** Arrivée précédée d'un groupeur : colonne directe, ou gaine vers un autre étage. */
  function gather(to: Port, H: number, s: number, made: Item[]): Goal | null {
    const end = column(to, H), direct = end && clear(end, made, []), far = direct ? null : shaft(to, H, s, made);
    if (!direct && !far) return null;
    const [first, ...others] = far ? far.items : [end!];
    for (const e of turns(first, 'turnIn')) for (const d of [6, 9]) {
      const last = head(e, 0), r = [0, 1, 2, 3].find((k) => { const [x, z] = rot(0, 1, k); return x === last.dir.x && z === last.dir.z; })!;
      const it: Item = { id: uid(), t: join.t, x: last.p[0] - last.dir.x * d, y: H - 1, z: last.p[2] - last.dir.z * d, r }, from = head(it, join.out, false), now = [e, ...others];
      if (clear(it, [...made, ...now], []) && string(typeFor(net.good, to.it.io!.q), from, last, [...made, ...now, it], [])) return { to, items: [it, ...now], then: [{ from, to: last }, ...(far?.then ?? [])] };
    }
    return null;
  }
  /** Colonne d'arrivée à un autre étage, précédée d'une ou deux gaines. */
  function shaft(to: Port, H: number, s: number, made: Item[]): Goal | null {
    const near = to.floor > s ? to.floor - 1 : to.floor;
    if (near === s) return null;
    for (const H2 of layers(near).slice(0, 2)) {
      const end = column(to, H2);
      if (!end || !clear(end, made, [])) continue;
      const goal: Goal = { to, items: [end], then: [] };
      if (liftFits(Math.abs(H2 - H) + 2)) { const g = feed(goal, H, H2, made); if (g) return g; continue; }
      // Trop haut pour un seul convoyeur vertical : un relais à mi-chemin.
      const half = Math.round((s + near) / 2);
      if (half !== s && half !== near) for (const H1 of layers(half).slice(0, 2)) {
        if (!liftFits(Math.abs(H2 - H1) + 2) || !liftFits(Math.abs(H1 - H) + 2)) continue;
        const g = feed(goal, H1, H2, made), all = g && feed(g, H, H1, made);
        if (all) return all;
      }
    }
    return null;
  }
  /** Ajoute devant `goal`, à la hauteur `H2`, une gaine partant de la hauteur `H`. */
  function feed(goal: Goal, H: number, H2: number, made: Item[]): Goal | null {
    const [end, ...others] = goal.items, h = Math.abs(H2 - H) + 2, spots: [number, number][] = [];
    if (!beyond) for (let x = land.x0 + 4; x < land.x1; x += 4) for (let z = land.z0 + 4; z < land.z1; z += 4) spots.push([x, z]);
    // À l'extérieur : le long de la façade, où rien ne gêne d'un étage à l'autre.
    else for (const k of [4, 8]) {
      for (let x = inner.x0 + 4; x < inner.x1; x += 4) spots.push([x, inner.z0 - k], [x, inner.z1 + k]);
      for (let z = inner.z0 + 4; z < inner.z1; z += 4) spots.push([inner.x0 - k, z], [inner.x1 + k, z]);
    }
    spots.sort((a, b) => Math.hypot(a[0] - end.x, a[1] - end.z) - Math.hypot(b[0] - end.x, b[1] - end.z));
    let left = 6;
    for (const [x, z] of spots) {
      if (Math.hypot(x - end.x, z - end.z) < 8) continue;
      const via: Item = { id: uid(), t: wet ? 'riser' : 'lift', x, y: Math.min(H, H2) - 1, z, r: end.r, h, ...(H2 < H && { down: true }) };
      if (!clear(via, [...made, ...goal.items], [])) continue;
      for (const v of turns(via, 'turnOut')) for (const e of turns(end, 'turnIn')) {
        const from = head(v, 1), last = head(e, 0), items = [v, e, ...others];
        if (string(typeFor(net.good, goal.to.it.io!.q), from, last, [...made, ...items], [])) return { to: goal.to, items, then: [{ from, to: last }, ...goal.then] };
      }
      if (!--left) break;
    }
    return null;
  }
}
