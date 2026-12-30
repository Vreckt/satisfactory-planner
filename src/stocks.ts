import { BUILDINGS, FOUNDATION, LINES } from './catalog.ts';
import { doorFor, isWet } from './builder.ts';
import { outline } from './factory.ts';
import { GenerateError } from './generate.ts';
import { demandOn, floorY, heightOf, stockNeeds } from './links.ts';
import { analyse, boxOf, insert, isSlab, lineBoxes, outside, overlap, remove, transform, uid, type Box, type Clip, type Factory, type Item, type Plan, type Production, type Side, type Stock } from './model.ts';
import { goodName } from './recipes.ts';

/*
 * Stocks du rez-de-chaussée. Chaque conteneur est rangé contre un côté du terrain, ouvert vers l'extérieur, avec un passage devant lui,
 * du côté intérieur. links.ts relie ensuite ces passages aux lignes de production, comme ceux de n'importe quelle ligne.
 */

const SIDES: Side[] = ['n', 'e', 's', 'w'], MARGIN = 1;
export const SIDE_NAMES: Record<Side, string> = { n: 'en haut', e: 'à droite', s: 'en bas', w: 'à gauche' };
export const capOf = (s: Stock) => LINES.get(s.line)!.rate!;
/** Conteneurs d'un arrivage : ce que chacun apporte par minute. */
export function loadsOf(s: Stock): number[] {
  const n = Math.max(s.n ?? 1, s.q ? Math.ceil(s.q / capOf(s) - 1e-6) : 1);
  return Array.from({ length: n }, () => (s.q ? s.q / n : capOf(s)));
}
export const supplyOf = (s: Stock) => loadsOf(s).reduce((a, b) => a + b, 0);
export const newStock = (way: Stock['way'], good: string, id = uid()): Stock => ({ id, way, good, line: isWet(good) ? 'pipe1' : 'belt3', t: isWet(good) ? 'buffer' : 'container', side: way === 'in' ? 'n' : 's', ids: [] });

/** Prend dans le stock ce qu'une ligne fait venir de l'extérieur, sauf refus (`apart`) ; vrai si une liaison est ajoutée. */
export function attach(f: Factory, p: Production): boolean {
  let parts: ReturnType<typeof outline> = [], added = false;
  try { parts = outline(p); } catch { return false; }
  for (const k of parts) {
    const s = !k.recipe && f.stocks.find((o) => o.way === 'in' && o.good === k.good), a = p.avail[k.good];
    if (!s || a?.from || a?.apart) continue;
    p.avail[k.good] = { ...a, from: s.id }; added = true;
  }
  return added;
}

/** Un conteneur, son passage et leur convoyeur, non tournés : l'extérieur est à l'arrière pour une arrivée, à l'avant pour un départ. */
function unit(s: Stock): Clip {
  const { l } = BUILDINGS.get(s.t)!, into = s.way === 'in', label = goodName(s.good).slice(0, 40);
  const box: Item = { id: uid(), t: s.t, x: 0, y: 0, z: 0, r: 0, label }, door: Item = { id: uid(), t: doorFor(s.good, 'floor'), x: 0, y: 0, z: (into ? 1 : -1) * (l / 2 + 4), r: 0, label, io: { g: s.good, q: 1, way: into ? 'out' : 'in' } };
  const [a, b] = into ? [box, door] : [door, box];
  return { items: [box, door], lines: [{ id: uid(), t: s.line, a: { b: a.id, port: 1 }, b: { b: b.id, port: 0 }, pts: [] }] };
}

/** Volumes pris au rez-de-chaussée. */
function taken(plan: Plan): Box[] {
  const f = plan.factory!, y = f.y, top = f.floors > 1 ? y + heightOf(f, 0) - 1 : Infinity, { paths } = analyse(plan);
  return [...Object.values(plan.items).filter((i) => !isSlab(i)).map(boxOf), ...Object.values(plan.lines).flatMap((l) => lineBoxes(outside(plan, l, paths[l.id])))].filter((b) => b.y1 > y + 0.05 && b.y0 < top);
}

/** Place libre pour un conteneur : le long du côté choisi, puis en retrait, puis le long des autres côtés. */
function seat(plan: Plan, s: Stock, busy: Box[]): Clip | null {
  const f = plan.factory!, W = f.w * FOUNDATION, L = f.l * FOUNDATION, clip = unit(s), { w, l } = BUILDINGS.get(s.t)!, wide = Math.max(w, 3), deep = l + 5;
  for (const side of [s.side, ...SIDES.filter((k) => k !== s.side)]) {
    // Le dos d'un conteneur d'arrivée regarde dehors ; pour un départ, c'est l'avant.
    const r = (SIDES.indexOf(side) + (s.way === 'in' ? 0 : 2)) % 4, level = side === 'n' || side === 's', [run, depth] = level ? [W, L] : [L, W];
    for (let back = MARGIN; back + deep <= depth - MARGIN; back += deep + MARGIN) for (let at = MARGIN; at + wide <= run - MARGIN; at++) {
      const far = side === 'e' || side === 's', a = far ? depth - back - deep : back;
      const box: Box = level ? { x0: at, x1: at + wide, z0: a, z1: a + deep, y0: 0, y1: 1 } : { x0: a, x1: a + deep, z0: at, z1: at + wide, y0: 0, y1: 1 };
      const room = { x0: f.x + box.x0 - 0.95, x1: f.x + box.x1 + 0.95, z0: f.z + box.z0 - 0.95, z1: f.z + box.z1 + 0.95, y0: 0, y1: 1 };
      if (busy.some((b) => overlap({ ...b, y0: 0, y1: 1 }, room))) continue;
      const mid = at + wide / 2, edge = far ? depth - back - l / 2 : back + l / 2, [x, z] = level ? [mid, edge] : [edge, mid];
      return transform(clip, r, 0, 0, f.x + x, floorY(f, 0), f.z + z);
    }
  }
  return null;
}

/** Donne à un stock autant de conteneurs que de `loads`, sans déplacer ceux qui y sont déjà ; faux si la place manque. */
export function lay(plan: Plan, s: Stock, loads: number[], line = s.line): boolean {
  const f = plan.factory!, units: string[][] = [];
  for (let i = 0; i + 2 < s.ids.length; i += 3) units.push(s.ids.slice(i, i + 3));
  const whole = ([box, door, l]: string[]) => plan.items[box]?.t === s.t && plan.items[door]?.io?.g === s.good && !!plan.lines[l];
  const keep = units.filter(whole).slice(0, loads.length);
  for (const u of units) if (!keep.includes(u)) remove(plan, new Set(u));
  let ok = true;
  if (keep.length < loads.length) {
    const top = BUILDINGS.get(s.t)!.h;
    if (f.floors > 1 && top > heightOf(f, 0) - 6) throw new GenerateError(`Le rez-de-chaussée est trop bas pour « ${BUILDINGS.get(s.t)!.name} » et les convoyeurs au-dessus : il faut au moins ${top + 6} m.`);
    const busy = taken(plan);
    while (ok && keep.length < loads.length) {
      const clip = seat(plan, s, busy);
      if (!clip) { ok = false; break; }
      insert(plan, clip);
      keep.push([clip.items[0].id, clip.items[1].id, clip.lines[0].id]);
      busy.push(...clip.items.map(boxOf), ...lineBoxes(outside(plan, clip.lines[0], analyse({ name: '', items: Object.fromEntries(clip.items.map((i) => [i.id, i])), lines: { [clip.lines[0].id]: clip.lines[0] } }).paths[clip.lines[0].id])));
    }
  }
  keep.forEach(([box, door, l], i) => {
    const q = Math.floor(loads[i] * 1000 + 1e-6) / 1000;
    plan.items[door].io!.q = q; plan.lines[l].t = line;
    if (s.way === 'in') plan.items[box].src = { g: s.good, q };
  });
  s.ids = keep.flat();
  return ok;
}

/** Arrivages, et stocks de produits voulus par l'utilisateur : posés avant les lignes, qui les contournent. */
export function layAsked(plan: Plan) {
  for (const s of plan.factory!.stocks) if (!s.auto) {
    // Le nombre de conteneurs d'un produit est ajusté une fois les lignes connues.
    const loads = s.way === 'in' ? loadsOf(s) : Array.from({ length: Math.max(s.n ?? 1, Math.floor(s.ids.length / 3)) }, () => capOf(s));
    if (!lay(plan, s, loads)) throw new GenerateError(`Plus de place au rez-de-chaussée pour ranger ${goodName(s.good)}. Agrandissez le terrain, ou déplacez une ligne à l'étage.`);
  }
}

/** Ajuste les stocks de produits à ce que les lignes laissent ; crée ceux qui manquent, retire ceux qui ne servent plus. */
export function layMade(plan: Plan): string[] {
  const f = plan.factory!, needs = stockNeeds(plan), notes: string[] = [];
  for (const s of f.stocks.filter((k) => k.auto && !needs.has(k.good))) remove(plan, new Set(s.ids));
  f.stocks = f.stocks.filter((s) => !s.auto || needs.has(s.good));
  for (const [good, { loads, line }] of needs) {
    let s = f.stocks.find((k) => k.way === 'out' && k.good === good);
    if (!s) f.stocks.push(s = { ...newStock('out', good), auto: true });
    if (s.auto) s.line = line;
    const count = Math.max(loads.length, s.auto ? 1 : s.n ?? 1);
    if (!lay(plan, s, Array.from({ length: count }, (_, i) => loads[i] ?? capOf(s)), s.line)) notes.push(`Plus de place au rez-de-chaussée pour ranger ${goodName(good)} : agrandissez le terrain.`);
  }
  for (const s of f.stocks) if (s.way === 'out' && !needs.has(s.good)) lay(plan, s, Array.from({ length: s.n ?? 1 }, () => capOf(s)));
  return notes;
}

/** Ce que les lignes prennent dans un stock, ou y déposent, par minute. */
export function useOf(plan: Plan, s: Stock): number {
  return s.way === 'in' ? demandOn(plan, s, s.good) : (stockNeeds(plan).get(s.good)?.loads ?? []).reduce((a, b) => a + b, 0);
}
