import { FOUNDATION } from './catalog.ts';
import { analyse, boxOf, defOf, insert, isBuildingEnd, isSlab, missingFoundations, overlap, remove, rot, transform, union, withNewIds, type Box, type Clip, type End, type Factory, type Plan, type Production, type Side, type Stock, type V3 } from './model.ts';
import { planFactory, type FactoryPlan } from './factory.ts';
import { GenerateError } from './generate.ts';
import { goodName } from './recipes.ts';
import { collected, demandOn, doorsOf, floorY, heightOf, isLift, ownerOf, relink, unlink } from './links.ts';
import { attach, layAsked, layMade, supplyOf } from './stocks.ts';
import { placePumps } from './pumps.ts';

/*
 * Usine à étages : pose, remplace ou retire des lignes de production sans toucher aux autres.
 * Chaque ligne est implantée par `planFactory` dans un rectangle libre de son étage, puis les liaisons et le sol sont refaits.
 */

/** Espace laissé entre deux lignes. */
const GAP = 2;
export interface Change { /** Lignes ajoutées ou modifiées. */ lines?: Production[]; /** Lignes retirées. */ drop?: string[]; /** Étage à vider : lignes, éléments posés à la main et, au rez-de-chaussée, stocks. */ empty?: number; /** Stocks du rez-de-chaussée : la liste complète, sans quoi ils ne changent pas. */ stocks?: Stock[]; /** Nouveau terrain, étages, sol, règles de liaison. */ factory?: Partial<Omit<Factory, 'lines' | 'slabs' | 'links' | 'stocks'>>; /** Refait toutes les lignes, pour les ranger au mieux. */ all?: boolean }
export type Placed = Omit<FactoryPlan, 'clip'>;
export interface Outcome { plan: Plan; placed: Record<string, Placed>; /** Lignes refaites sans avoir été demandées. */ also: string[]; notes: string[] }

export const floorName = (i: number) => (i ? `Étage ${i}` : 'Rez-de-chaussée');
export const newFactory = (): Factory => ({ w: 16, l: 16, x: 0, y: 0, z: 0, floors: 1, height: 20, collect: false, outside: true, slab: 'used', stocks: [], lines: [], slabs: [], links: [] });
export const newLine = (f: Factory, floor: number, id: string): Production => {
  const last = f.lines[f.lines.length - 1];
  let n = f.lines.length + 1;
  while (f.lines.some((l) => l.name === `Ligne ${n}`)) n++;
  return { id, name: `Ligne ${n}`, floor, goods: [{ good: 'IronPlateReinforced', rate: 10 }], avail: {}, choices: {}, belt: last?.belt ?? 'belt3', pipe: last?.pipe ?? 'pipe1',
    priority: false, shrink: true, shards: last?.shards ?? '', enter: last?.enter ?? '', leave: last?.leave ?? '', ids: [] };
};
/** Lignes dont `id` dépend, directement ou non. */
export function suppliersOf(f: Factory, id: string, seen = new Set<string>()): Set<string> {
  for (const a of Object.values(f.lines.find((l) => l.id === id)?.avail ?? {})) if (a.from && !seen.has(a.from)) { seen.add(a.from); suppliersOf(f, a.from, seen); }
  return seen;
}
/** Ce qu'une ligne produit réellement, sous-produits compris. */
export function madeBy(plan: Plan, p: Pick<Production, 'ids'>): Map<string, number> {
  const out = new Map<string, number>();
  for (const id of p.ids) { const io = plan.items[id]?.io; if (io?.way === 'out') out.set(io.g, (out.get(io.g) ?? 0) + io.q); }
  return out;
}

/** Ce que l'utilisateur a posé lui-même sur le terrain à cet étage, fondations comprises ; mêmes limites de hauteur que l'affichage d'un étage. */
export function handmade(plan: Plan, floor: number): Set<string> {
  const f = plan.factory!, y0 = floor ? floorY(f, floor) : -Infinity, y1 = floor < f.floors - 1 ? floorY(f, floor + 1) : Infinity;
  const known = new Set([...f.lines.flatMap((l) => l.ids), ...f.stocks.flatMap((s) => s.ids), ...f.slabs, ...f.links]);
  const on = (x: number, y: number, z: number) => x >= f.x && x <= f.x + f.w * FOUNDATION && z >= f.z && z <= f.z + f.l * FOUNDATION && y >= y0 - 0.01 && y < y1 - 0.01;
  const held = (e: End) => { if (!isBuildingEnd(e)) return on(...e.p); const i = plan.items[e.b]; return !!i && on(i.x, i.y, i.z); };
  return new Set([...Object.values(plan.items).filter((i) => on(i.x, i.y, i.z)), ...Object.values(plan.lines).filter((l) => held(l.a) && held(l.b))].map((k) => k.id).filter((id) => !known.has(id)));
}

/** Place occupée par une ligne, au sol. */
export function areaOfLine(plan: Plan, p: Production): Box | null {
  const boxes = p.ids.map((id) => plan.items[id]).filter(Boolean).map(boxOf);
  for (const id of p.ids) for (const [x, y, z] of plan.lines[id]?.pts ?? []) boxes.push({ x0: x - 1, x1: x + 1, y0: y, y1: y, z0: z - 1, z1: z + 1 });
  return union(boxes);
}

type Rect = { x0: number; z0: number; x1: number; z1: number };
const size = (r: Rect) => (r.x1 - r.x0) * (r.z1 - r.z0);
/** Rectangles libres les plus grands possibles de `land`, du plus grand au plus petit. */
export function freeRects(land: Rect, taken: Rect[]): Rect[] {
  const boxes = taken.map((b) => ({ x0: Math.max(land.x0, Math.floor(b.x0)), x1: Math.min(land.x1, Math.ceil(b.x1)), z0: Math.max(land.z0, Math.floor(b.z0)), z1: Math.min(land.z1, Math.ceil(b.z1)) })).filter((b) => b.x0 < b.x1 && b.z0 < b.z1);
  const out: Rect[] = [];
  for (const x0 of new Set([land.x0, ...boxes.map((b) => b.x1)])) for (const x1 of new Set([land.x1, ...boxes.map((b) => b.x0)])) {
    if (x1 - x0 < FOUNDATION) continue;
    let z = land.z0;
    const add = (to: number) => { if (to - z >= FOUNDATION) out.push({ x0, x1, z0: z, z1: to }); };
    for (const b of boxes.filter((k) => k.x0 < x1 && k.x1 > x0).sort((a, b) => a.z0 - b.z0)) { add(b.z0); z = Math.max(z, b.z1); }
    add(land.z1);
  }
  return out.filter((r, i) => !out.some((o, j) => j !== i && o.x0 <= r.x0 && o.x1 >= r.x1 && o.z0 <= r.z0 && o.z1 >= r.z1 && (size(o) > size(r) || j < i))).sort((a, b) => size(b) - size(a));
}

/** Implante une ligne déjà inscrite dans l'usine, à la place des éléments qu'elle avait ; `was` : son emplacement précédent. */
function place(plan: Plan, p: Production, was: Box | null): Placed {
  const f = plan.factory!, y = floorY(f, p.floor), roof = p.floor < f.floors - 1 ? y + heightOf(f, p.floor) - 1 : Infinity;
  const land: Rect = { x0: f.x, z0: f.z, x1: f.x + f.w * FOUNDATION, z1: f.z + f.l * FOUNDATION };
  const others = f.lines.filter((k) => k !== p && k.floor === p.floor).map((k) => areaOfLine(plan, k)).filter((b): b is Box => !!b);
  // Ce que l'utilisateur a posé lui-même à cet étage.
  const known = new Set([...f.lines.flatMap((k) => k.ids), ...f.stocks.flatMap((s) => s.ids), ...f.slabs]);
  const manual = Object.values(plan.items).filter((i) => !known.has(i.id) && !isSlab(i)).map(boxOf).filter((b) => b.y1 > y + 0.05 && b.y0 < Math.min(roof, y + heightOf(f, p.floor)) - 0.05);
  // Les stocks, un par un : les lignes du rez-de-chaussée se glissent entre eux.
  if (p.floor === 0) others.push(...f.stocks.map((s) => union(s.ids.map((id) => plan.items[id]).filter(Boolean).map(boxOf))).filter((b): b is Box => !!b));
  const wide = (b: Box): Box => ({ ...b, x0: b.x0 - GAP, x1: b.x1 + GAP, z0: b.z0 - GAP, z1: b.z1 + GAP });
  const taken = [...others, ...(manual.length > 40 ? [union(manual)!] : manual)].map(wide);

  let rects: Rect[];
  if (p.zone) {
    const { x, z, w, l } = p.zone, r = { x0: f.x + x * FOUNDATION, z0: f.z + z * FOUNDATION, x1: f.x + (x + w) * FOUNDATION, z1: f.z + (z + l) * FOUNDATION };
    if (r.x0 < land.x0 || r.z0 < land.z0 || r.x1 > land.x1 || r.z1 > land.z1) throw new GenerateError(`${p.name} : l'emplacement choisi dépasse du terrain (${(f.r ?? 0) % 2 ? `${f.l} × ${f.w}` : `${f.w} × ${f.l}`} fondations).`);
    const flat = (k: Rect): Box => ({ ...k, y0: 0, y1: 1 });
    if ([...others, ...manual].some((b) => overlap(flat(b), flat(r)))) throw new GenerateError(`${p.name} : l'emplacement choisi est déjà occupé en partie.`);
    rects = [r];
  } else {
    rects = freeRects(land, taken);
    // D'abord là où elle était, pour ne pas la déplacer sans raison.
    if (was) { const x = (was.x0 + was.x1) / 2, z = (was.z0 + was.z1) / 2, at = (r: Rect) => Number(x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1); rects.sort((a, b) => at(b) - at(a) || size(b) - size(a)); }
    rects = rects.slice(0, 5);
  }
  if (!rects.length) throw new GenerateError(`${p.name} : il ne reste plus de place, ${floorName(p.floor).toLowerCase()}.`);

  // Objets reliés : arrivée et départ par le sol, et pas plus que ce que la ligne d'origine fournit encore.
  const avail = structuredClone(p.avail);
  for (const [g, a] of Object.entries(avail)) {
    const stock = f.stocks.find((s) => s.id === a.from), from = stock ? ownerOf(stock) : f.lines.find((k) => k.id === a.from);
    if (!from) continue;
    const left = Math.max(0, (madeBy(plan, from).get(g) ?? 0) - demandOn(plan, from, g, p.id));
    a.door = 'floor'; a.q = Math.min(a.q ?? Infinity, left);
  }
  const doors = Object.fromEntries(f.lines.flatMap((k) => Object.entries(k.avail)).filter(([, a]) => a.from === p.id).map(([g]) => [g, 'floor' as const]));

  // Ce qui descend au stock part par le sol, sous-produits compris.
  const goods = p.goods.map((g) => (collected(f, p, g.good) ? { ...g, door: 'floor' as const } : g));
  for (const s of f.stocks) if (s.way === 'out' && collected(f, p, s.good)) doors[s.good] = 'floor';
  const leave = f.collect ? 'floor' : p.leave;

  let best: { plan: FactoryPlan; rect: Rect; score: number } | null = null, error: Error | null = null;
  for (const rect of rects) {
    const borders: Side[] = [...(rect.z0 === land.z0 ? ['n' as const] : []), ...(rect.x1 === land.x1 ? ['e' as const] : []), ...(rect.z1 === land.z1 ? ['s' as const] : []), ...(rect.x0 === land.x0 ? ['w' as const] : [])];
    try {
      const made = planFactory({ ...p, goods, leave, avail, doors, borders, w: (rect.x1 - rect.x0) / FOUNDATION, l: (rect.z1 - rect.z0) / FOUNDATION });
      const high = Math.max(...made.clip.items.map((i) => boxOf(i).y1));
      if (y + high > roof + 1e-6) {
        const tall = made.clip.items.reduce((a, b) => (boxOf(b).y1 > boxOf(a).y1 ? b : a));
        throw new GenerateError(`${p.name} : l'étage est trop bas. Il faut au moins ${Math.ceil((high + 1) / 4) * 4} m (${defOf(tall).name}). Augmentez la hauteur dans les réglages de l'usine, ou mettez cette ligne au dernier étage.`);
      }
      const score = made.goods.reduce((n, g) => n + g.rate / g.asked, 0);
      if (!best || score > best.score + 1e-6) best = { plan: made, rect, score };
      if (made.goods.every((g) => g.rate >= g.asked - 1e-6 || !g.why.includes('place'))) break;
    } catch (e) { if (!(e instanceof GenerateError)) throw e; error ??= e; }
  }
  if (!best) throw error!.message.startsWith(p.name) ? error! : new GenerateError(`${p.name} : ${error!.message}`);
  const { clip, ...rest } = best.plan;
  insert(plan, transform(withNewIds(clip), 0, 0, 0, best.rect.x0, y, best.rect.z0));
  return rest;
}
/** Comme `place`, en inscrivant les éléments posés. */
function put(plan: Plan, p: Production, was: Box | null): Placed {
  const before = new Set([...Object.keys(plan.items), ...Object.keys(plan.lines)]), placed = place(plan, p, was);
  p.ids = [...Object.keys(plan.items), ...Object.keys(plan.lines)].filter((id) => !before.has(id));
  return placed;
}

/* ----- Orientation ----- */

type Land = Pick<Factory, 'x' | 'z' | 'w' | 'l'>;
type Zone = NonNullable<Production['zone']>;
const SIDES: Side[] = ['n', 'e', 's', 'w'];
const turnSide = (s: Side, r: number) => SIDES[(SIDES.indexOf(s) + r) % 4];
/** Terrain tourné autour de l'origine du plan. */
function turnLand({ x, z, w, l }: Land, r: number): Land {
  const a = rot(x, z, r), b = rot(x + w * FOUNDATION, z + l * FOUNDATION, r);
  return { x: Math.min(a[0], b[0]) + 0, z: Math.min(a[1], b[1]) + 0, w: r % 2 ? l : w, l: r % 2 ? w : l };
}
/** Emplacement choisi, dans un terrain de `w` × `l` fondations que l'on tourne. */
function turnZone(k: Zone, w: number, l: number, r: number): Zone {
  for (let i = 0; i < r; i++) { k = { x: l - k.z - k.l, z: k.x, w: k.l, l: k.w }; [w, l] = [l, w]; }
  return k;
}
/** Tourne le plan (ou seulement `ids`) et le terrain autour de l'origine, puis amène le coin du terrain en `to`. */
function turnPlan(source: Plan, r: number, ids?: Set<string>, to?: { x: number; z: number }): Plan {
  const plan = structuredClone(source), f = plan.factory!, land = turnLand(f, r), dx = to ? to.x - land.x : 0, dz = to ? to.z - land.z : 0;
  const { paths } = analyse(source), inside = (k: { id: string }) => !ids || ids.has(k.id), spin = (c: Clip) => transform(c, r, 0, 0, dx, 0, dz);
  const lines = Object.values(plan.lines).filter(inside);
  insert(plan, spin({ items: Object.values(plan.items).filter(inside), lines }));
  for (const l of f.lines) if (l.zone) l.zone = turnZone(l.zone, f.w, f.l, r);
  for (const s of f.stocks) s.side = turnSide(s.side, r);
  Object.assign(f, land, to);
  // À longueur égale, `route` ne choisit pas toujours le même virage une fois tourné : ces lignes-là gardent leurs virages par écrit.
  const now = analyse(plan).paths, same = (a: V3[], b: V3[]) => a.length === b.length && a.every((p, i) => p.every((v, k) => Math.abs(v - b[i][k]) < 1e-6));
  for (const l of spin({ items: [], lines: lines.map((k) => ({ ...k, pts: paths[k.id] })) }).lines) if (!same(l.pts, now[l.id])) plan.lines[l.id].pts = l.pts.slice(1, -1);
  return plan;
}

/** Fait pivoter toute l'usine de `r` quarts de tour sur place, avec ce que l'utilisateur a posé sur son terrain. Rien n'est refait. */
export function turnFactory(source: Plan, r: number): Plan {
  const f = source.factory!, x1 = f.x + f.w * FOUNDATION, z1 = f.z + f.l * FOUNDATION;
  const on = (x: number, z: number) => x >= f.x && x <= x1 && z >= f.z && z <= z1;
  const ids = new Set([...f.lines.flatMap((l) => l.ids), ...f.stocks.flatMap((s) => s.ids), ...f.slabs, ...f.links]);
  for (const i of Object.values(source.items)) if (on(i.x, i.z)) ids.add(i.id);
  const held = (e: End) => (isBuildingEnd(e) ? ids.has(e.b) : on(e.p[0], e.p[2]));
  for (const l of Object.values(source.lines)) if (held(l.a) && held(l.b)) ids.add(l.id);
  // Même centre, à une demi-fondation près pour rester sur la trame ; `trunc` : quatre quarts de tour ramènent au départ.
  const d = r % 2 ? Math.trunc((f.w - f.l) / 2) * FOUNDATION : 0;
  const plan = turnPlan(source, r, ids, { x: f.x + d, z: f.z - d }), turn = ((f.r ?? 0) + r) % 4;
  // Une ligne restée accrochée à l'extérieur : son ancien tracé n'a plus de sens.
  for (const l of Object.values(plan.lines)) if (!ids.has(l.id) && [l.a, l.b].some((e) => isBuildingEnd(e) && ids.has(e.b))) l.pts = [];
  if (turn) plan.factory!.r = turn; else delete plan.factory!.r;
  return plan;
}

/**
 * Applique une modification à l'usine ; le plan reçu n'est pas changé. Lève une erreur lisible si une ligne ne peut pas être posée.
 * Une usine pivotée est remise droite le temps du calcul : ce qui est refait garde ainsi son orientation.
 */
export function rebuild(source: Plan, change: Change): Outcome {
  const old = source.factory, r = old?.r ?? 0;
  if (!old || !r) return build(source, change);
  const back = 4 - r, next: Land = { x: old.x, z: old.z, w: old.w, l: old.l }, asked = change.factory;
  for (const k of ['x', 'z', 'w', 'l'] as const) next[k] = asked?.[k] ?? next[k];
  // Les emplacements sont comptés depuis le coin visible du terrain, à sa nouvelle taille.
  const straight = (l: Production): Production => (l.zone ? { ...l, zone: turnZone(l.zone, next.w, next.l, back) } : l);
  const plan = turnPlan(source, back), [dx, dz] = rot(next.x - old.x, next.z - old.z, back);
  plan.factory!.lines.forEach((l, i) => { l.zone = straight(old.lines[i]).zone; if (!l.zone) delete l.zone; });
  const out = build(plan, {
    ...change, ...(change.lines && { lines: change.lines.map(straight) }), ...(change.stocks && { stocks: change.stocks.map((s) => ({ ...s, side: turnSide(s.side, back) })) }),
    ...(asked && { factory: { ...asked, ...turnLand(next, back) } }),
  }, { dx, dz });
  const placed = Object.fromEntries(Object.entries(out.placed).map(([id, p]) => [id, r % 2 ? { ...p, w: p.l, l: p.w } : p]));
  return { ...out, placed, plan: turnPlan(out.plan, r) };
}
/** `move` : déplacement de ce qui est déjà posé quand le terrain change ; par défaut, celui de son coin. */
function build(source: Plan, change: Change, move?: { dx: number; dz: number }): Outcome {
  const plan = structuredClone(source), notes: string[] = [], also: string[] = [];
  plan.factory ??= newFactory();
  const old = plan.factory, seat = new Map<string, Box | null>();
  if (change.empty !== undefined) {
    const floor = change.empty;
    remove(plan, handmade(plan, floor));
    change = { ...change, drop: [...change.drop ?? [], ...old.lines.filter((l) => l.floor === floor).map((l) => l.id)], ...(!floor && { stocks: [] }) };
  }
  unlink(plan);
  remove(plan, new Set(old.slabs)); old.slabs = [];
  const clear = (l: Production) => { remove(plan, new Set(l.ids)); l.ids = []; };

  for (const id of change.drop ?? []) {
    const l = old.lines.find((k) => k.id === id);
    if (!l) continue;
    clear(l); old.lines = old.lines.filter((k) => k !== l);
    for (const k of old.lines) for (const a of Object.values(k.avail)) if (a.from === id) delete a.from;
  }
  const todo = new Set<string>(change.lines?.map((l) => l.id)), kept = new Set(change.stocks?.map((s) => s.id));
  if (change.stocks) {
    const had = new Map(old.stocks.map((s) => [s.id, s]));
    for (const s of old.stocks) if (!kept.has(s.id)) remove(plan, new Set(s.ids));
    old.stocks = change.stocks.map((s) => {
      const was = had.get(s.id), same = was && was.good === s.good && was.way === s.way && was.side === s.side && was.t === s.t;
      if (was && !same) remove(plan, new Set(was.ids));
      return { ...structuredClone(s), ids: same ? was.ids : [] };
    });
  }
  // Un stock retiré, ou qui contient désormais autre chose, n'alimente plus rien.
  for (const k of [...old.lines, ...change.lines ?? []]) for (const [g, a] of Object.entries(k.avail)) if (a.from && !old.lines.some((l) => l.id === a.from) && !change.lines?.some((l) => l.id === a.from) && !old.stocks.some((s) => s.id === a.from && s.way === 'in' && s.good === g)) delete a.from;
  let f: Factory = old;
  if (change.factory) {
    f = plan.factory = { ...old, ...change.factory };
    const { dx, dz } = move ?? { dx: f.x - old.x, dz: f.z - old.z };
    const lost = old.lines.filter((l) => l.floor >= f.floors && !todo.has(l.id));
    if (lost.length) throw new GenerateError(`${lost.map((l) => l.name).join(', ')} : cet étage n'existerait plus. Déplacez ou supprimez d'abord ce qu'il contient.`);
    for (const s of f.stocks) insert(plan, transform({ items: s.ids.map((id) => plan.items[id]).filter(Boolean), lines: s.ids.map((id) => plan.lines[id]).filter(Boolean) }, 0, 0, 0, dx, f.y - old.y, dz));
    for (const l of f.lines) {
      const by = floorY(f, l.floor) - floorY(old, l.floor);
      const items = l.ids.map((id) => plan.items[id]).filter(Boolean);
      insert(plan, transform({ items, lines: l.ids.map((id) => plan.lines[id]).filter(Boolean) }, 0, 0, 0, dx, by, dz));
      const box = areaOfLine(plan, l), out = box && (box.x0 < f.x || box.z0 < f.z || box.x1 > f.x + f.w * FOUNDATION || box.z1 > f.z + f.l * FOUNDATION);
      const resized = f.w !== old.w || f.l !== old.l, low = box && l.floor < f.floors - 1 && box.y1 > floorY(f, l.floor + 1) - 1;
      // Ce qui ne tient plus, ou qui touchait un mur déplacé, est refait.
      if (out || low || (resized && items.some((i) => i.t.startsWith('wall-')))) { todo.add(l.id); if (!change.all) also.push(l.name); }
    }
  }
  for (const l of f.lines) seat.set(l.id, areaOfLine(plan, l));
  for (const l of change.lines ?? []) {
    const i = f.lines.findIndex((k) => k.id === l.id), next = { ...structuredClone(l), ids: i < 0 ? [] : f.lines[i].ids };
    if (next.floor >= f.floors) throw new GenerateError(`${next.name} : cet étage n'existe pas.`);
    if (i < 0) f.lines.push(next); else { if (f.lines[i].floor !== next.floor) seat.set(l.id, null); f.lines[i] = next; }
    // Une ligne rangée ailleurs par l'utilisateur garde son emplacement choisi.
  }
  for (const l of f.lines) attach(f, l);
  if (change.all) for (const l of f.lines) { todo.add(l.id); seat.set(l.id, null); }
  // Un objet désormais relié doit partir par le sol.
  for (const l of f.lines) for (const [g, a] of Object.entries(l.avail)) {
    const line = f.lines.find((k) => k.id === a.from), from = a.from && line;
    if (!line && a.from && l.ids.length && doorsOf(plan, l, 'in', g).length === 0) todo.add(l.id);
    if (from && !todo.has(from.id) && !doorsOf(plan, from, 'out', g).length) { todo.add(from.id); also.push(from.name); }
    if (from && !todo.has(l.id) && doorsOf(plan, l, 'in', g).length === 0 && l.ids.length) todo.add(l.id);
  }
  // Un produit qui descend désormais au stock part par le sol ; s'il n'y descend plus, il reprend son départ choisi.
  const redone = (l: Production) => { if (!todo.has(l.id)) { todo.add(l.id); if (!change.all) also.push(l.name); } };
  const ruled = change.stocks || (change.factory && f.collect !== old.collect);
  for (const l of f.lines) for (const it of l.ids.map((id) => plan.items[id])) if (it?.io?.way === 'out') {
    const g = it.io.g, low = it.t.startsWith('floor') || isLift(it), down = collected(f, l, g) || f.lines.some((k) => k.avail[g]?.from === l.id);
    if (down ? !low : ruled && low && (l.goods.find((k) => k.good === g)?.door ?? l.leave) !== 'floor') redone(l);
  }
  // Un arrivage modifié : les lignes qu'il ne suffit plus à nourrir, ou qu'il bridait, sont refaites.
  for (const s of f.stocks) if (s.way === 'in') {
    const users = f.lines.filter((l) => l.avail[s.good]?.from === s.id), supply = supplyOf(s), over = demandOn(plan, s, s.good) > supply + 0.01 * users.length + 0.01;
    for (const l of users) if (over || (change.stocks && describe(plan, l).some((g) => (g.rate ?? 0) < g.asked - 0.01))) redone(l);
  }
  for (const l of f.lines) if (suppliersOf(f, l.id).has(l.id)) throw new GenerateError(`${l.name} : les liaisons forment une boucle.`);

  const list = f.lines.filter((l) => todo.has(l.id)), depth = (l: Production) => suppliersOf(f, l.id).size, bulk = (l: Production) => { const b = areaOfLine(plan, l); return b ? size(b) : 0; };
  // Les fournisseurs d'abord ; à rang égal, les plus grandes lignes.
  const sizes = new Map(list.map((l) => [l.id, bulk(l)]));
  list.sort((a, b) => depth(a) - depth(b) || sizes.get(b.id)! - sizes.get(a.id)!);
  list.forEach(clear);
  // Les conteneurs du rez-de-chaussée suivent le terrain ; ceux qui n'y tiennent plus sont rangés à nouveau.
  for (const s of f.stocks) {
    const items = s.ids.map((id) => plan.items[id]).filter(Boolean), box = union(items.map(boxOf));
    if (change.all || (box && (box.x0 < f.x || box.z0 < f.z || box.x1 > f.x + f.w * FOUNDATION || box.z1 > f.z + f.l * FOUNDATION || (f.floors > 1 && box.y1 > floorY(f, 1) - 6)))) { remove(plan, new Set(s.ids)); s.ids = []; }
  }
  layAsked(plan);
  const placed: Record<string, Placed> = {};
  for (const l of list) placed[l.id] = put(plan, l, seat.get(l.id) ?? null);

  notes.push(...layMade(plan), ...relink(plan));
  pave(plan);
  // En dernier : le tracé des tuyaux, donc leur altitude, dépend de tout ce qui est posé.
  notes.push(...placePumps(plan));
  return { plan, placed, also: [...new Set(also)], notes };
}

/** Refait le sol de chaque étage. */
function pave(plan: Plan) {
  const f = plan.factory!;
  if (!f.slab) return;
  const analysis = analyse(plan);
  for (let i = 0; i < f.floors; i++) {
    const y = floorY(f, i), t = 'foundation1';
    const add = missingFoundations(plan, analysis, y, t, f.slab === 'full' ? { x0: f.x, x1: f.x + f.w * FOUNDATION, z0: f.z, z1: f.z + f.l * FOUNDATION, y0: y, y1: y + 1 } : undefined);
    for (const s of add) { plan.items[s.id] = s; f.slabs.push(s.id); }
  }
}

export type Reply = Outcome | { error: string };
export const isError = (r: Reply): r is { error: string } => 'error' in r;
export function reply(plan: Plan, change: Change): Reply {
  try { return rebuild(plan, change); } catch (e) { if (!(e instanceof GenerateError)) console.error(e); return { error: (e as Error).message }; }
}
export const describe = (plan: Plan, p: Production) => {
  const made = madeBy(plan, p);
  return p.goods.map((g) => ({ good: g.good, name: goodName(g.good), asked: g.rate, rate: made.get(g.good) }));
};
